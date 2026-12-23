#!/usr/bin/env node
// wf review <round> [--base dev] — T2: skeleton REVIEW.md, inbox or browser diff review, fold → REVIEW.md.
// wf review <round> --done — verdict → step implement (changes-requested) | pr (approved).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { refuseCaller } from '../refusal.ts';
import { CLASSIFY } from '../paths.ts';
import { dirtyFiles } from '../dirty-files.ts';
import { baseBranch, prBaseOf, ticketChanges } from '../project.ts';
import { hostOfThread, mainAgentThread, agentT2Rule, approvalSectionSha, personApprovalRound, INBOX_NEEDED, inboxReplyGap, inboxReviewGap, inboxReviewInput, t2ApprovalGap } from './agent-t2.ts';
import { wfEntryCommand } from '../paths.ts';
import { ensureServers } from '../worktrees/serve.ts';
import { excludeWfFolder, resolveWorktree } from '../worktrees/worktree.ts';
import { roundWorkspaceGap } from '../worktrees/session-workspace.ts';
import { appendDatedSection, replacementCharWarning, approvalBinding, approvalContentGap, beforeAfterLines, captionFor, devUrlsFor, inboxReviewSection, lastField, needsFreshReviewHeader, proofPairs, readVerdict, renderHeader, renderSkeleton, reviewScopeBinding, scopedApprovalGap, verdictReviewSection } from './review-format.ts';
import { approvalIdentity, approvalPaperworkExcluded, trackerNotePath } from './content-identity.ts';
import { foreignApprovalGap } from './foreign-paperwork.ts';
import { diffSizeLine } from './diff-size.ts';
import type { ContentIdentity } from './content-identity.ts';
import { seams } from '../seams.ts';
import { manualCheck } from './check.ts';
import { agreementPath, ASSESSMENT_FILE, CHECKPOINT_REVIEW_FILE, REVIEW_FILE, verificationCases } from '../round/agreement.ts';
import { readState as readRoundState, roundFile, stepHistory, writeState } from '../round/state.ts';
import { correctionGate } from '../round/corrections.ts';
import { deliveredCommandGap } from '../round/delivered-round.ts';
import type { State, T2Approval } from '../round/state.ts';
import type { InboxReviewVerdict } from '../seams.ts';
import { runStep } from '../round/step.ts';
import { nextAction, snapshotOf } from '../round/next.ts';
import { isMounted, isRecordsAside } from '../round/records.ts';

const usage: () => never = () => {
  console.error('usage: wf review <round> [--checkpoint [--base <ref>]] | wf review <round> --done');
  refuseCaller();
};
const inWorktree = async (worktree: string, round: string, step: string, buildReason?: State['build_reason'], t2Approval?: T2Approval) => {
  const prev = process.cwd();
  process.chdir(worktree);
  try {
    await runStep([step, '--waiting-on', 'user', '--round', round], { buildReason, t2Approval });
  } finally {
    process.chdir(prev);
  }
};
// No state.json is a worktree wf did not make, and T2 goes on without it. One that does not parse is
// a broken round: it used to read as {}, and the header went out with no base and no round folder.
const readState = (worktree: string): State => readRoundState(worktree) ?? {};
// A diff git cannot take stops T2: it used to read as no files, and the header listed nothing to review.
const changedFiles = (worktree: string, base: string): string[] => {
  try {
    return execFileSync('git', ['-C', worktree, 'diff', '--name-only', `${base}...HEAD`], { encoding: 'utf8' }).split('\n').map((s) => s.trim()).filter(Boolean);
  } catch (e) {
    console.error(`wf review: git diff ${base}...HEAD failed in ${worktree}: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
};
// The committed diff an inbox review sends, exactly as `git diff <base>...HEAD` prints it. Its sha binds
// the person's verdict: --done refuses an approval once the same command prints another diff.
const reviewPatch = (worktree: string, base: string): string => {
  try {
    return execFileSync('git', ['-C', worktree, 'diff', `${base}...HEAD`], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  } catch (e) {
    console.error(`wf review: git diff ${base}...HEAD failed in ${worktree}: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
};
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
// Quote every external line so the person's words cannot inject a verdict or identity field.
const quoted = (text: string) => text.split(/\r?\n/).map((line) => `> ${line}`).join('\n');
const classify = (worktree: string, base: string): string => {
  try {
    return JSON.parse(execFileSync('node', [CLASSIFY, '--base', base, '--json'], { cwd: worktree, encoding: 'utf8' })).class;
  } catch {
    return '—'; // classify.ts not installed yet (Task 1 worktree) — header says so
  }
};

// The worktree and HEAD identities of the implementation, read through the round's folder; a git that
// cannot read the tree is refused, not approved blind (#106).
const currentIdentity = (worktree: string): ContentIdentity => {
  const folder = readState(worktree).folder ?? null;
  try {
    return approvalIdentity(worktree, folder, trackerNotePath(folder));
  } catch (e) {
    console.error(`wf review: could not read the implementation: ${(e as Error).message}`);
    process.exit(2);
  }
};

// Pure: the product/test files changed but not committed. The review screen diffs the committed
// branch, so uncommitted product was never shown to T2; approving it would bind a verdict to bytes
// nobody saw (#106 review, 2026-10-09). The round folder's own evidence is allowed: it is read as
// files, not through the diff.
function dirtyProduct(worktree: string, folder: string | null, notePath: string | null): string[] {
  const dirty = dirtyFiles(worktree);
  return dirty.filter((p) => !approvalPaperworkExcluded(p, folder, notePath) && !(folder && (p === folder || p.startsWith(`${folder}/`))) && !isRecordsAside(p));
}

// Pure: the files T2 is shown. The round folder's ASSESSMENT.md is read as a file, not through the
// diff; a diff git cannot take already stopped T2 above.
export function reviewFiles(diff: string[], assessment: string, onDisk: boolean) {
  return onDisk && !diff.includes(assessment) ? [assessment, ...diff] : diff;
}

// Pure: the files T2 is shown as changed. With the records mounted (records.ts) the round folder is the
// records repository's, not the product's, so its assessment is no changed file: the header names it
// apart (#275 live smoke 2, note 5: bug-reports/<round>/ASSESSMENT.md was listed among the product's files).
export function t2FileList(diff: string[], assessments: { rel: string; onDisk: boolean }[], recordsMounted: boolean): string[] {
  return recordsMounted ? diff : assessments.reduce((files, a) => reviewFiles(files, a.rel, a.onDisk), diff);
}

// The round's before/after pictures for T2: the header lines that name each pair's files and caption, and
// the picture files themselves (for a native handoff). Empty when the round has none. A checkpoint shows the
// round's whole proof set, same as the final review; wf does not track per-chunk picture ownership.
function beforeAfterOf(worktree: string, assessmentFiles: string[]) {
  const folder = readState(worktree).folder;
  const proof = folder ? join(worktree, folder, 'proof') : null;
  const assessments = assessmentFiles.map((name) => folder ? join(worktree, folder, name) : null).map((f) => f && existsSync(f) ? readFileSync(f, 'utf8') : '');
  const names = proof && existsSync(proof) ? readdirSync(proof) : [];
  const pairs = proofPairs(names);
  if (!proof || !pairs.length) return { lines: [] as string[], files: [] as string[] };
  // Both are round-owned absolute paths: joining the agreement to worktree again lost its caption,
  // and the bare assessment name read a root-level decoy instead of the round's assessment (#114).
  const agreement = agreementPath(worktree, readState(worktree).class ?? null, folder);
  const texts = [existsSync(agreement) ? readFileSync(agreement, 'utf8') : '', ...assessments];
  const pictures = pairs.flatMap((p) => [p.before, p.after]).filter((n): n is string => !!n);
  const captions = Object.fromEntries(pictures.map((n) => [n, captionFor(n, texts)]));
  return { lines: beforeAfterLines({ pairs, captions, dir: proof }), files: pictures.map((n) => join(proof, n)) };
}

// The header's assessment line: the round's assessment verdict, read from ASSESSMENT.md.
function assessmentFor(worktree: string, assessmentFile: string): string[] {
  const folder = readState(worktree).folder ?? '';
  const file = [folder, assessmentFile].filter(Boolean).join('/');
  if (!existsSync(join(worktree, file))) return [`assessment: no ${file} yet — the assessment phase writes it before T2`];
  const text = readFileSync(join(worktree, file), 'utf8');
  const verdict = /^Verdict:[ \t]*(\w+)/m.exec(text)?.[1] ?? 'unknown';
  return [`assessment: ${verdict} (${file})`];
}

// The cases whose proof is a person looking (check cell `manual: …`, prompts/agree.md.in): T2 reads each
// as a `manual:` line beside the diff. The whole agreement's cases. `wf check` no longer gates the
// build; the independent reviewer and the person own sufficiency.
function manualFor(worktree: string): string[] {
  const state = readState(worktree);
  const folder = state.folder;
  const agreement = folder && agreementPath(worktree, state.class ?? null, folder);
  if (!agreement || !existsSync(agreement)) return [];
  return verificationCases(readFileSync(agreement, 'utf8')).flatMap((c) => {
    const text = manualCheck(c.check);
    return text ? [`manual: case ${c.n} — ${text}`] : [];
  });
}

// The review a round asks for. The default is the final review: the whole round from its own base,
// against the independent final assessment. `--checkpoint` is a person-chosen review of a named diff
// (the agent owns when one happens), appended to its own file and bound `scope: checkpoint`; its
// verdict — approved or changes-requested — only ever returns the round to build, never to pr.
// Pure, so the routing is checked without a repo.
export type ReviewTarget =
  | { kind: 'final' | 'checkpoint'; reviewFile: string; assessmentFiles: string[]; base: string; expectedBase: string; scope: string | null };

export function reviewTarget(roundBase: string, checkpoint: boolean, checkpointBase?: string | null): ReviewTarget {
  if (checkpoint) {
    const base = checkpointBase ?? roundBase;
    return { kind: 'checkpoint', reviewFile: CHECKPOINT_REVIEW_FILE, assessmentFiles: [], base, expectedBase: base, scope: 'checkpoint' };
  }
  return { kind: 'final', reviewFile: REVIEW_FILE, assessmentFiles: [ASSESSMENT_FILE], base: roundBase, expectedBase: roundBase, scope: null };
}

export async function runReview(argv: string[], { stack = ensureServers }: { stack?: typeof ensureServers } = {}) {
  const round = argv.find((a) => !a.startsWith('-'));
  if (!round) usage();
  const { path: worktree } = resolveWorktree(round);
  const workspaceGap = await roundWorkspaceGap(worktree);
  if (workspaceGap) {
    console.error(`wf review: ${workspaceGap}`);
    process.exit(2);
  }
  const state = readState(worktree);
  if (state.folder) excludeWfFolder(worktree);
  // --base names a checkpoint's own range; the final review always covers the round's base.
  const bi = argv.indexOf('--base');
  const checkpoint = argv.includes('--checkpoint');
  if (!checkpoint && bi !== -1) {
    console.error('wf review: the final review covers the round base and takes no --base; use `wf review <round> --checkpoint [--base <ref>]` for a bounded checkpoint review');
    process.exit(2);
  }
  const target = reviewTarget(state.base ?? baseBranch, checkpoint, bi !== -1 ? argv[bi + 1] ?? null : null);
  if (argv.includes('--done')) return runReviewDone(worktree, round, target);
  // A review in the chat (WF_NO_OPEN=1) from a host's subagent is refused before it moves the round or
  // writes a header, where --done would refuse its approval anyway (agent-t2.ts t2ApprovalGap): a
  // checkpoint (the person's Inbox reply only: #275 re-review L1), a base that keeps the person's T2, a
  // round that records no thread of its own (re-review M2), or a caller that runs or ran the round (review 5).
  // The caller is the thread T3 says its credentials belong to, not the environment's (re-review 2, M2).
  const chatInSubagent = process.env.WF_NO_OPEN === '1' ? seams.subagentRound : null;
  const agentT2 = agentT2Rule(state.base);
  const t3 = isT3Round(state);
  if (chatInSubagent) {
    const caller = checkpoint || !agentT2 || !state.round_thread ? null : await chatInSubagent.confirmedThread();
    const why = checkpoint ? 'checkpoint'
      : !agentT2 ? 'person-base'
      : !state.round_thread ? 'no-round-thread'
      : caller === null ? 'unconfirmed'
      : caller === state.round_thread || (state.former_round_threads ?? []).includes(caller) || (state.builder_threads ?? []).includes(caller) ? 'own'
      : mainAgentThread(caller) ? 'main-agent'
      : null;
    if (why) {
      console.error(`wf review: ${chatInSubagent.t2Refusal({ wf: wfEntryCommand(seams.entry), branch: round, base: prBaseOf(state.base), agentT2, why })}`);
      process.exit(2);
    }
  } else if (t3 && process.env.WF_NO_OPEN === '1') {
    // A T3 round reviewed in the chat from outside a T3 subagent: --done records no such verdict (M1).
    console.error(`wf review: ${state.round_thread ? `this round runs in ${hostOfThread(state.round_thread)} (its thread ${state.round_thread})` : state.t3 ? 'this round runs as a host\'s subagent (made from one)' : 'this round was made --inbox-only'}, so wf records its ${checkpoint ? 'checkpoint' : 'T2'} verdict only from the person's Inbox reply${checkpoint ? '' : ', or from a T2 agent in its own thread where the project allows one'}: run \`wf review ${round}${checkpoint ? ' --checkpoint' : ''}\` without WF_NO_OPEN`);
    process.exit(2);
  }
  // A T3 round's verdict is recorded only from the person's Inbox reply (or a T2 agent above): with the
  // Inbox's code review off or unreachable there is no route, and nothing is opened that --done would
  // refuse (#275 re-review 2, M1). No environment switch bypasses it.
  if (t3 && process.env.WF_NO_OPEN !== '1' && !inboxOn()) {
    console.error(`wf review: ${INBOX_NEEDED} Turn it on, then run wf review ${round}${checkpoint ? ' --checkpoint' : ''} again.`);
    process.exit(2);
  }
  const base = target.base;
  // The stored class is the asserted one (B/C never downgrade); the measurement is only a fallback.
  const klass = state.class ?? classify(worktree, base);
  // With the records mounted (records.ts), the round folder is the records repository's, not the product's:
  // its assessment is not a changed file, and the header names it apart (#275 live smoke 2, note 5).
  const files = t2FileList(changedFiles(worktree, base), target.assessmentFiles.map((name) => {
    const rel = [state.folder, name].filter(Boolean).join('/');
    return { rel, onDisk: existsSync(join(worktree, rel)) };
  }), isMounted(worktree));
  // T2 sees the committed diff, so uncommitted product cannot be approved: it was never shown. Refuse
  // before the stack is started, so a dirty tree does not wait on servers it will not use (#106 review).
  const folder = state.folder ?? null;
  const notePath = trackerNotePath(folder);
  // Another round's approval record here is not product to commit: it came from that round, most
  // likely through the shared `git stash` stack (foreign-paperwork.ts, 2026-11-19).
  const foreign = foreignApprovalGap(worktree, folder, base);
  if (foreign) {
    console.error(`wf review: ${foreign}`);
    process.exit(2);
  }
  const uncommitted = dirtyProduct(worktree, folder, notePath);
  if (uncommitted.length) {
    console.error(`wf review: ${uncommitted.join(', ')} changed but not committed — the review screen shows the committed branch, so T2 cannot approve it; commit it, then run wf review ${round} again`);
    process.exit(2);
  }
  // The tickets are read again before the person is asked to judge: JX-810 (2026-10-12) reached T2, and
  // the post after it, on requirements rewritten mid-round. Unreadable (no credentials, tracker down) is
  // said and T2 goes on: wf post refuses to post unchecked, so the gate itself is still there.
  try {
    const changed = await ticketChanges(readState(worktree));
    if (changed) {
      console.error(`wf review: ${changed}`);
      process.exit(2);
    }
  } catch (e) {
    /* T2 goes on unchecked, said: wf post fails closed on the same trouble */
    console.error(`wf review: tickets not checked for changes (${(e as Error).message}); wf post checks again`);
  }
  // A checkpoint is a person-chosen side review: it does not move the step (the agent owns when it
  // happens). The final review parks the round on the person.
  if (!checkpoint) await inWorktree(worktree, round, 'review');
  // T2 opens the round's pages: the stack is started for it, since nothing serves a worktree from its
  // creation (2026-10-04, serve.ts). A stack that will not start leaves the diff to review, and says so.
  try { console.log(await stack(worktree, { wait: true })); } catch (e) { /* the diff is still reviewable: the line says why there are no pages */ console.error((e as Error).message); }
  const shots = beforeAfterOf(worktree, target.assessmentFiles);
  const beforeAfter = shots.lines;
  if (beforeAfter.length) console.log(beforeAfter.join('\n'));
  const assessment = target.assessmentFiles.flatMap((name) => assessmentFor(worktree, name));
  const manual = manualFor(worktree);
  // The identities the verdict is bound to, computed once at open and printed in every header this run
  // writes. T2 computes them again at --done; a change since makes the approval stale (content-identity.ts).
  const identity = currentIdentity(worktree);
  const contentSha = identity.worktree;
  const headSha = identity.head;
  // `wf ticket` changes are in every header this run writes (#276 review M1).
  const headerFields = { ticketChanges: readState(worktree).ticket_changes, round, klass, base, contentSha, headSha, scope: target.scope, urls: devUrlsFor(worktree), files, beforeAfter, assessment, manual };
  const header = () => renderHeader(headerFields);
  const file = roundFile(worktree, target.reviewFile);
  const previous = existsSync(file) ? readFileSync(file, 'utf8') : null;
  // First review: the skeleton. Re-opened after the implementation moved (no review screen to append
  // its own header): a fresh dated header with the new shas, so the person writes the verdict under
  // it. Both shas are compared (needsFreshReviewHeader): a commit that changed only HEAD, with the
  // worktree restored, must still force a fresh header, or a valid new review cannot recover a stale
  // HEAD (#106 final review). A checkpoint's range may change without changing either identity;
  // its requested base must still be the one the native handoff tells the person to review.
  const previousBinding = previous === null ? null : { contentSha: lastField(previous, 'content-sha'), headSha: lastField(previous, 'head-sha') };
  // A review the person is asked for in the chat instead (WF_NO_OPEN=1) gets its own section: the inbox
  // review's section waits on the inbox reply and takes no hand-written verdict.
  const pendingInbox = previous !== null && inboxReviewSection(previous) !== null;
  const inbox = seams.reviewInbox && process.env.WF_NO_OPEN !== '1' && inboxOn() ? seams.reviewInbox : null;
  if (previous === null || readVerdict(previous) !== null || (needsFreshReviewHeader(previousBinding, contentSha, headSha) || lastField(previous, 'base') !== base) || (pendingInbox && !inbox)) {
    appendDatedSection(file, renderSkeleton(headerFields));
  }
  const size = diffSizeLine(worktree, base);
  console.log(`review comparison: ${base}...HEAD (merge-base; committed changes only)${size ? `\n${size}` : ''}`);
  // The T2 agent's steps take the place of the person's presentation (plugin/t3-round.ts).
  if (chatInSubagent && agentT2 && !checkpoint) {
    console.log(chatInSubagent.t2AgentSteps({ wf: wfEntryCommand(seams.entry), branch: round, base: prBaseOf(state.base), file, agentT2 }));
    return;
  }
  if (inbox) {
    const rerun = `wf review ${round}${checkpoint ? ` --checkpoint${bi !== -1 ? ` --base ${base}` : ''}` : ''}`;
    const urls = devUrlsFor(worktree);
    const body = [
      checkpoint
        ? `Checkpoint review of \`${round}\`. Approve lets the build go on; it never approves delivery.`
        : `T2 review of \`${round}\`. Approve approves this round for delivery: wf opens its pull request.`,
      `Comparison: \`${base}...HEAD\` (committed changes only).`,
      ...(size ? [`Size: ${size.slice('size: '.length)}. Production code and tests apart: a large production diff for a small ask is a reason to look closer.`] : []),
      ...[...assessment, ...manual].map((line) => `- ${line}`),
      ...(urls ? ['', 'Pages:', '```', urls, '```'] : []),
      ...shots.files.map((picture) => `![${basename(picture)}](${picture.replace(/\\/g, '/')})`),
    ].join('\n');
    return sendInboxReview({ inbox, worktree, round, file, header, base, contentSha, headSha, subject: `${checkpoint ? 'Checkpoint review' : 'T2 review'}: ${round}`, body, rerun });
  }
  if (seams.reviewUI?.diffGuidance) console.log(seams.reviewUI.diffGuidance);
  if (seams.presentation) {
    console.log(seams.presentation.guidance);
    console.log(seams.presentation.reviewHandoff({ kind: 'review', worktree, document: file, pages: shots.files, reviewFile: file, base, diffType: 'merge-base' }));
    return;
  }
  if (seams.reviewUI?.reviewDiff && seams.reviewUI.available() && process.env.WF_NO_OPEN !== '1') {
    const result = seams.reviewUI.reviewDiff({ worktree, base });
    if (result.kind === 'error') {
      console.error(`wf review: ${result.message}`);
      process.exit(2);
    }
    if (result.kind === 'feedback') {
      const now = currentIdentity(worktree);
      if (now.worktree !== contentSha || now.head !== headSha) {
        console.error(`wf review: implementation changed while the review was open — no verdict recorded; re-run wf review ${round}`);
        process.exit(2);
      }
      const feedback = quoted(result.message);
      appendDatedSection(file, `${header()}UI decision (unbound): ${result.decision}\n\n${feedback}\n\nverdict: pending (verify the shown comparison and obtain the person's ruling on this identity)\n`);
      console.log(`review feedback: ${file}\n${result.message}\nThe UI result has no verified submitted snapshot. Keep the verdict pending until the person rules on this record's comparison and implementation identities.`);
      return;
    }
    // A new dismissal must supersede any older approval, even on the same implementation.
    appendDatedSection(file, `${header()}verdict: dismissed\n`);
  }
  // Without a configured diff UI, or after dismissal, the person can rule in the chat.
  console.log(`review file: ${file}
  The proof is above. The person gives the comments and the verdict in the chat; write both into this file (round skill, T2)`);
}

// T2 in the person's inbox: wf sends the committed diff it computed, with the guide the agent wrote, and
// records the sent message beside the identity header. The person's Approve or Send feedback is read by
// --done from their reply to that message only, so the verdict is bound to the diff that was shown.
async function sendInboxReview(o: { inbox: NonNullable<typeof seams.reviewInbox>; worktree: string; round: string; file: string; header: () => string; base: string; contentSha: string; headSha: string; subject: string; body: string; rerun: string }) {
  const { inbox, worktree, round, file } = o;
  const patch = reviewPatch(worktree, o.base);
  const patchSha = sha256(patch);
  const sent = existsSync(file) ? inboxReviewSection(readFileSync(file, 'utf8')) : null;
  if (sent && !sent.verdict && sent.patchSha === patchSha && sent.contentSha === o.contentSha && sent.headSha === o.headSha) {
    console.log(`review already sent to the person's Inbox: ${sent.url}\nIts verdict comes from their reply there. After they answer, run wf review ${round} --done.`);
    return;
  }
  const dir = join(worktree, '.wf', 'review');
  mkdirSync(dir, { recursive: true });
  const patchFile = join(dir, 'diff.patch');
  const guideFile = join(dir, 'guide.json');
  writeFileSync(patchFile, patch);
  if (!existsSync(guideFile)) {
    console.log(inbox.guideHandoff({ patchFile, guideFile, rerun: o.rerun }));
    return;
  }
  let guide: unknown;
  try {
    guide = JSON.parse(readFileSync(guideFile, 'utf8'));
  } catch (e) {
    console.error(`wf review: ${guideFile} is not JSON (${(e as Error).message}); fix it, then run ${o.rerun}`);
    process.exit(2);
  }
  let result: { ref: string; url: string; notice?: string };
  try {
    // The key makes a retried send answer with the first message instead of posting the review twice.
    result = await inbox.send({ worktree, thread: `wf review ${round}`, subject: o.subject, body: o.body, guide, patch, key: `wf-review-${sha256(`${patchSha}\n${JSON.stringify(guide)}\n${o.subject}`).slice(0, 32)}` });
  } catch (e) {
    console.error(`wf review: ${(e as Error).message}\nNothing was sent. Fix the guide and run ${o.rerun} again${isT3Round(readState(worktree)) ? '' : `, or review in the chat: WF_NO_OPEN=1 ${o.rerun}`}`);
    process.exit(2);
  }
  appendDatedSection(file, `${o.header()}inbox-review: ${result.ref}\ninbox-url: ${result.url}\npatch-sha: ${patchSha}\n\nverdict: pending (from the person's reply to the Inbox review; run wf review ${round} --done)\n`);
  // A sent guide is spent: the next review (after changes) needs a guide for its own diff.
  renameSync(guideFile, join(dir, `guide.${result.ref}.json`));
  console.log(`review sent to the person's Inbox: ${result.url}\nTheir Approve or Send feedback comes back as their reply. Then run wf review ${round} --done.`);
  // The verdict is the person's reply: a send that could not promise it wakes this session says so once.
  if (result.notice) console.error(result.notice);
}

// A T3 round: run from a T3 subagent, or one that records it runs in T3 (its round thread, or `t3: true`
// from wf new in a T3 subagent), whatever this environment says (#275 re-review M1, re-review 2 M3).
// `wf new --inbox-only` gives a round of another harness the same rules (state.approvals).
const isT3Round = (state: State): boolean => Boolean(seams.subagentRound) || personApprovalRound(state);

// Whether the person's Inbox takes code reviews here; asked once per command.
let inboxOnMemo: boolean | null = null;
const inboxOn = (): boolean => (inboxOnMemo ??= Boolean(seams.reviewInbox?.available()));

// The hash the Inbox stores for review `ref` if it was sent with the guide wf kept for it and the diff
// now (agent-t2.ts inboxReviewInput), or null when wf kept no guide for it.
function sentInputOf(worktree: string, ref: string, base: string): string | null {
  const file = join(worktree, '.wf', 'review', `guide.${ref}.json`);
  if (!existsSync(file)) return null;
  try { return inboxReviewInput(JSON.parse(readFileSync(file, 'utf8')), reviewPatch(worktree, base)); } catch { /* an unreadable guide is no guide: the caller says wf kept none */ return null; }
}

// --done on an inbox review: the verdict is the person's reply to the sent review, written into its own
// section. A hand-written verdict there is refused; an approval of a diff that has since changed too.
// Returns the reply it recorded now, or null when it recorded none.
async function importInboxVerdict(worktree: string, round: string, target: ReviewTarget, file: string): Promise<InboxReviewVerdict | null> {
  const sent = inboxReviewSection(readFileSync(file, 'utf8'));
  if (!sent || sent.verdictReply) return null;
  if (sent.verdict) {
    console.error(`wf review --done: this review was sent to the person's Inbox, so its verdict comes from their reply there, not from ${file}. Remove the hand-written verdict line${isT3Round(readState(worktree)) ? '' : `, or review in the chat: WF_NO_OPEN=1 wf review ${round}${target.kind === 'checkpoint' ? ' --checkpoint' : ''}`}`);
    process.exit(2);
  }
  if (!seams.reviewInbox) {
    console.error(`wf review --done: this review was sent to the person's Inbox, and this wf entry cannot read it; run the entry that made the round`);
    process.exit(2);
  }
  let found: Awaited<ReturnType<NonNullable<typeof seams.reviewInbox>['verdict']>>;
  try {
    found = await seams.reviewInbox.verdict({ worktree, ref: sent.ref });
  } catch (e) {
    console.error(`wf review --done: ${(e as Error).message}`);
    process.exit(2);
  }
  if (!found) {
    console.error(`wf review --done: no verdict yet: the person has not approved or sent feedback on the Inbox review ${sent.url ?? sent.ref}`);
    process.exit(2);
  }
  if (found.verdict === 'approved' && sha256(reviewPatch(worktree, target.base)) !== sent.patchSha) {
    console.error(`wf review --done: the person approved the diff that was sent, but \`git diff ${target.base}...HEAD\` is different now (new commits, or the base moved); re-run wf review ${round}${target.kind === 'checkpoint' ? ' --checkpoint' : ''}`);
    process.exit(2);
  }
  // Bound to what the Inbox stores with the review, not to REVIEW.md's lines (re-review 2, H1).
  const bound = inboxReviewGap({ ref: sent.ref, round, reviewed: found.reviewed, sentInput: sentInputOf(worktree, sent.ref, target.base), approved: found.verdict === 'approved' });
  if (bound) {
    console.error(`wf review --done: ${bound}; re-run wf review ${round}${target.kind === 'checkpoint' ? ' --checkpoint' : ''}`);
    process.exit(2);
  }
  appendFileSync(file, `\ninbox-verdict: ${found.reply}\n\n${quoted(found.text)}\n\nverdict: ${found.verdict}\n`);
  console.log(`The person's reply to the Inbox review (${found.verdict}):\n${found.text}`);
  return found;
}

// Whether the approval's section is the person's Inbox reply: only one wf recorded under the review it sent
// (`inbox-review:`), read again from the Inbox now (agent-t2.ts inboxReplyGap). A section with no
// `inbox-verdict:` line is not; one whose line the Inbox does not bear out is refused (#275 re-review H1).
async function personsInboxApproval(worktree: string, round: string, target: ReviewTarget, section: string, imported: InboxReviewVerdict | null): Promise<boolean> {
  const recorded = lastField(section, 'inbox-verdict');
  const ref = lastField(section, 'inbox-review');
  if (!recorded || !ref) return false;
  let reread: InboxReviewVerdict | null = imported?.reply === recorded ? imported : null;
  if (!reread) {
    if (!seams.reviewInbox) {
      console.error(`wf review --done: this approval names the person's Inbox reply ${recorded}, and this wf entry cannot read the Inbox to check it; run the entry that made the round`);
      process.exit(2);
    }
    try {
      reread = await seams.reviewInbox.verdict({ worktree, ref });
    } catch (e) {
      console.error(`wf review --done: the person's Inbox reply ${recorded} was not checked: ${(e as Error).message}`);
      process.exit(2);
    }
  }
  const gap = inboxReplyGap(section, reread, { round, sentInput: sentInputOf(worktree, ref, target.base) });
  if (gap) {
    console.error(`wf review --done: the recorded Inbox verdict is not the person's reply: ${gap}. Re-run wf review ${round}${target.kind === 'checkpoint' ? ' --checkpoint' : ''}`);
    process.exit(2);
  }
  return true;
}

async function runReviewDone(worktree: string, round: string, target: ReviewTarget) {
  const currentState = readState(worktree);
  const pending = correctionGate(currentState);
  if (pending || currentState.merge_attempt || currentState.step === 'held') {
    console.error(`wf review --done: ${pending ?? (currentState.merge_attempt ? 'merge outcome needs reconciliation through wf deliver' : 'the round is held')}`);
    process.exit(2);
  }
  const file = roundFile(worktree, target.reviewFile);
  if (!existsSync(file)) {
    console.error(`no ${file} — run wf review ${round}${target.kind === 'checkpoint' ? ' --checkpoint' : ''} first`);
    process.exit(2);
  }
  const imported = await importInboxVerdict(worktree, round, target, file);
  const text = readFileSync(file, 'utf8');
  const lost = replacementCharWarning(file, text);
  if (lost) console.error(`wf review --done: ${lost}; fix it, then run wf review ${round}${target.kind === 'checkpoint' ? ' --checkpoint' : ''} --done again`);
  // The review must be of the diff this target names: the header base and (with the adapter) the base
  // plannotator actually showed must equal it — a checkpoint's own range, or the round base for the
  // final review.
  for (const [key, shown] of [['base', lastField(text, 'base')], ['reviewed', lastField(text, 'reviewed')]]) {
    if (shown && shown !== target.expectedBase) {
      console.error(`wf review --done: ${key}: ${shown} but this review is of ${target.expectedBase} — that verdict is about a different diff; re-run wf review ${round}${target.kind === 'checkpoint' ? ' --checkpoint' : ''}`);
      process.exit(2);
    }
  }
  const verdict = readVerdict(text);
  if (!verdict) {
    console.error(`no verdict yet — set the verdict: line in ${file} to one of: approved | changes-requested | dismissed`);
    process.exit(2);
  }
  // An approval is only for the implementation it judged: changes-requested and dismissed need no
  // binding, but advancing on a stale approval is the #106 hole (2026-10-09). A checkpoint's review is
  // bound to its own `scope:` — an approval of a chunk is not the final review, or the reverse.
  // What --done checked, recorded with the step it alone takes: deliver requires it in a T3 round (re-review 3, H1).
  let t2Approval: T2Approval | null = null;
  if (verdict === 'approved') {
    // Who may approve: an agent only on the project's agentT2Bases, and in a T3 round only the person's
    // Inbox reply elsewhere, checked against the Inbox (agent-t2.ts; #275 review 1, re-review H1). A round
    // that records its thread is a T3 round whatever this environment says (re-review M1).
    // Outside a T3 round no rule asks whether it is the person's, so the Inbox is not read again (re-review 2, L1).
    const t3 = isT3Round(currentState);
    const section = verdictReviewSection(text);
    const fromPerson = t3 && await personsInboxApproval(worktree, round, target, section, imported);
    // T3's confirmation costs a call (about 1.6 s): only where an agent may approve (re-review 3, L1).
    const caller = t3 && !fromPerson && target.kind !== 'checkpoint' && agentT2Rule(currentState.base) && seams.subagentRound ? await seams.subagentRound.confirmedThread() : null;
    const who = t2ApprovalGap({ text, base: currentState.base, branch: round, checkpoint: target.kind === 'checkpoint', fromPerson, t3, caller, roundThread: currentState.round_thread ?? null, formerRoundThreads: currentState.former_round_threads ?? [], builderThreads: currentState.builder_threads ?? [] });
    if (who) {
      console.error(`wf review --done: ${who}`);
      process.exit(2);
    }
    const content_sha = approvalBinding(text).contentSha;
    const review_sha = approvalSectionSha(text);
    t2Approval = !t3 ? { by: 'chat', content_sha, review_sha }
      : fromPerson ? { by: 'inbox', ref: lastField(section, 'inbox-review') ?? '', content_sha, review_sha }
      : { by: 'agent', thread: caller ?? '', content_sha, review_sha };
    const current = currentIdentity(worktree);
    const gap = target.scope ? scopedApprovalGap(text, current, target.scope) : approvalContentGap(text, current);
    if (gap) {
      console.error(`wf review --done: ${gap}`);
      process.exit(2);
    }
  }
  if (target.kind === 'checkpoint') {
    // A checkpoint approval, like a checkpoint's changes-requested, returns the round to build. It is
    // never delivery: the checkpoint path never writes `pr`, and a copied verdict cannot authorize the
    // final review (deliver.ts refuses a scoped REVIEW.md).
    if (verdict !== 'approved' && verdict !== 'changes-requested') {
      console.error(`review was dismissed — re-run wf review ${round} --checkpoint`);
      process.exit(2);
    }
    const since = new Date().toISOString();
    writeState(worktree, (current) => {
      const delivered = deliveredCommandGap(current, ['review']);
      if (delivered || current.merge_attempt || current.step === 'held' || correctionGate(current)) throw new Error(`wf review --done: ${delivered ?? correctionGate(current) ?? 'round activity changed during review completion; run wf next'}`);
      return {
        step: 'build', repairs: 0, since, waiting_on: current.questions?.[0]?.to ?? null,
        build_reason: { kind: 'work', text: `checkpoint review: ${verdict === 'approved' ? 'approved' : 'changes requested'} (${CHECKPOINT_REVIEW_FILE})` },
        history: stepHistory(current.history, 'build', since),
      };
    });
    console.log(`checkpoint ${verdict === 'approved' ? 'approved' : 'changes requested'}: back to build — a checkpoint approval never permits delivery`);
    return;
  }
  if (verdict === 'approved') {
    // A checkpoint verdict copied into REVIEW.md still carries `scope: checkpoint`; the final review is
    // the unscoped one, and only it reaches `pr`.
    const boundScope = reviewScopeBinding(text).scope;
    if (boundScope) {
      console.error(`wf review --done: REVIEW.md's verdict is scoped ${boundScope} — only the final review (no scope) approves delivery; run wf review ${round}`);
      process.exit(2);
    }
    const decision = nextAction({ ...snapshotOf(worktree), step: 'assess' });
    if (!decision.say.startsWith('review: T2')) {
      console.error(`wf review --done: ${decision.say} — finish the assessment before delivery approval`);
      process.exit(2);
    }
    await inWorktree(worktree, round, 'pr', undefined, t2Approval ?? undefined);
  } else if (verdict === 'changes-requested') {
    await inWorktree(worktree, round, 'build', { kind: 'work', text: `T2 requested changes (${REVIEW_FILE})` });
  } else {
    console.error(`review was dismissed — re-run wf review ${round}`);
    process.exit(2);
  }
}
