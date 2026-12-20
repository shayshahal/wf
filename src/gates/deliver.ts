#!/usr/bin/env node
import { stopWorktreeServers } from '../worktrees/serve.ts';
// deliver.ts — wf deliver: after T2 approved (skills/round/SKILL.md). T2 is local and comes first: the
// approval permits publishing the PR; merge remains human-owned (Shay, 2026-10-20).
//   1. `wf check` with the agreement's verification case (the repro)
//   2. the PR: the round's own sections in the order a reviewer reads them, the commits, and
//      ASSESSMENT.md's verdict (the assess agent's check; a word heuristic
//      here printed "missing: loop" — TJEW-700). Not the agreement verbatim — see prBody.
//   3. leave the PR and branch open for human merge
//   4. the project's tracker note in the round folder (the round skill posts it last; wf never calls the
//      tracker), its path in .wf/state.json for `wf next`
//   5. retain step pr until a later invocation confirms human merge
// Before the push, a branch behind its base is rebased onto it (base-freshness.ts); after a confirmed
// merge, the project's full check runs on the merged base (merged-base.ts). Both 2026-11-02, #662.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { refuseCaller } from '../refusal.ts';
import { seams } from '../seams.ts';
import { deliverGap, mergedBaseCheck, prBaseOf, protectedFilesGap, roundFolderSubject, roundRecordSubject, roundsDir, isTicketless, runnerEnv, trackerIdsGap, trackerNote } from '../project.ts';
import { foreignMountChanges, isMounted, prRecordLine, publishRecord, recordCommitTrailers, recordsRepo, recordTrailer, slugOf } from '../round/records.ts';
import type { RecordsRepo } from '../round/records.ts';
import { agreementPath, agreementT2WalkLines, assessmentGap, ASSESSMENT_FILE, TICKET_FILE, verificationCases } from '../round/agreement.ts';
import { randomUUID } from 'node:crypto';
import { captureCorrection, correctionGate, outstandingCorrections } from '../round/corrections.ts';
import { openQuestionGate } from '../round/ask.ts';
import { acquireProcessLock } from '../process-lock.ts';
import { currentBranch, headSha } from '../git-head.ts';
import { readVerdict, ticketChangeText, approvalBinding, approvalContentGap, lastField, reviewScopeBinding } from './review-format.ts';
import { commitContentSha, headContentSha, roundEvidenceFile, trackerNotePath, worktreeContentSha } from './content-identity.ts';
import type { ContentIdentity } from './content-identity.ts';
import { approvedIdentity, carriedIdentity } from './approval-carry.ts';
import { freshenBase } from './base-freshness.ts';
import { ensureMergeCard } from './merge-card.ts';
import { foreignApprovalGap } from './foreign-paperwork.ts';
import { checkMergedBase } from './merged-base-check.ts';
import { mergedBaseLines } from './merged-base.ts';
import type { DeliveryReceipt } from '../round/delivered-round.ts';
import { readState, resolveRoundBase, roundOf, stepHistory, toplevelOf, writeState, WF_STATE_VERSION } from '../round/state.ts';
import { runStep } from '../round/step.ts';
import type { Gh, GhResult } from '../seams.ts';
import type { State } from '../round/state.ts';
import { approvalEditedGap, t2RecordGap } from './agent-t2.ts';

// GitHub refuses a PR body over 65,536 characters (JX-1221, 2026-10-08: PLAN.md 61,331 + VALIDATION.md
// 6,260 + commits, "Body is too long" at `gh pr create`). The budget keeps a margin under it; .length
// counts UTF-16 units, never fewer than GitHub's characters.
export const PR_BODY_BUDGET = 60000;
/** Durable merge attempt: reconcile remotely before retrying any mutation. */
export type MergeAttempt = { url: string; head: string; contentSha: string; correctionsSha: string; at: string };

// A definite unmerged answer releases the attempt, not an existing hold or unrelated activity.
function unmergedAttemptPatch(current: State): Partial<State> {
	const pending = outstandingCorrections(current);
	const route = pending.length && !current.delivery && ['pr', 'build', 'review', 'assess'].includes(current.step ?? '');
	const at = new Date().toISOString();
	return { merge_attempt: null, ...(route ? {
		step: 'build', since: at, correction_return_to: current.correction_return_to ?? 'pr',
		history: stepHistory(current.history, 'build', at),
		build_reason: { kind: 'work', text: pending.map((c) => `${c.id}: ${c.text}`).join('\n') },
	} : {}) };
}

// `record`: the round's record published to the records repository (records.ts), linked in place of the folder.
type PrSources = { ticketChanges?: { from: string; to: string; at: string }[]; ticket: string; agreement: string; commitLines: string[]; assessment: string; agreementPath: string; folder?: string; budget?: number; record?: { label: string; url: string } };

// The agreement owns the T2 walk bullet's plain/bold labels and continuation boundary.
const t2WalkOf = (text: string): string => agreementT2WalkLines(text).find((line) => /^open:/i.test(line)) ?? '';

// The `## <name>` sections of a round file, by name. A section runs to the next `## ` or the end.
function sectionsOf(text: string) {
	const out: Record<string, string> = {};
	for (const part of text.replace(/\r\n?/g, '\n').split(/^## /m).slice(1)) {
		const nl = part.indexOf('\n');
		out[part.slice(0, nl).trim()] = part.slice(nl + 1).trim();
	}
	return out;
}

const h1Of = (text: string) => /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? '';
const section = (name: string, text: string | undefined) => (text?.trim() ? `## ${name}\n\n${text.trim()}\n` : '');
const sub = (name: string, text: string) => (text.trim() ? `### ${name}\n\n${text.trim()}\n` : '');

// Pure: the PR title — the round's own title, TICKET.md's H1 (`# JX-1221 — דף משתמש …`). Never a
// commit subject: JX-1221's title came from commitLines.at(-1), the round's *first* commit — "split
// /users/[id] into a view-only detail page and a /users/[id]/edit page", a design T2 removed nine
// revisions later (Shay, 2026-10-08). The title is the one line everybody reads.
export function prTitle({ ticket, agreement, commitLines }: Pick<PrSources, 'ticket' | 'agreement' | 'commitLines'>) {
	return h1Of(ticket) || commitLines.at(0)?.replace(/^- \w+ /, '') || h1Of(agreement) || 'round';
}

// Pure: the pushed commits as the PR lists them — one row per commit, newest first. A commit is not a
// verification case (#112): no row is matched to a case, carries its check, or waits for a subject to
// appear under `## Verification`. The old rows joined a case's `message` to a commit *subject* to pair
// the agreed case with the pushed hash; the case and the commit are now independent lists.
export function commitRows(commitLines: string[]) {
	return commitLines
		.map((line) => /^- (\w+) (.+)$/.exec(line))
		.filter((m): m is RegExpExecArray => m !== null)
		.map((m) => `| ${m[1]} | ${m[2]} |`);
}

// Pure: the PR body — the round's own sections in the order a reviewer reads them, not the agreement
// verbatim. JX-1221's body was 46,275 characters: 41% of it the commit table's file lists, a preamble
// of 14 `Revision (…)` paragraphs, and `## Build` — the call stack, the one section that says how —
// the section the budget cut first, because it sits after the first `## ` and the preamble does not.
// Intent, the agreement's agreed material, UI evidence, the actual commits and verification cases, the T2 walk and
// ASSESSMENT.md's verdict are the reviewer's minimum and are never cut. The agreement's working notes
// (units, rulings, a repro) fold under `<details>`; over the budget they go first, then the
// assessment's detail, then the oldest commits — and the body says where the rest is.
// gh takes at most 50 --attach values per command ("--attach accepts at most 50 values per command",
// gh 2.103): JX-1266's 30 before/after pairs (60 images) stopped delivery before the PR existed.
export const GH_ATTACH_LIMIT = 50;

/**
 * Upload the UI images past the first gh call's GH_ATTACH_LIMIT, GH_ATTACH_LIMIT at a time. Each batch
 * edits the PR with the body it has now (the earlier batches' references already rewritten by gh), so
 * gh rewrites only this batch's references. Returns why it failed, or null.
 */
export function attachRemaining(prUrl: string, rest: string[], bodyFile: string, toplevel: string, gh: Gh): string | null {
	for (let i = 0; i < rest.length; i += GH_ATTACH_LIMIT) {
		const current = gh(['pr', 'view', prUrl, '--json', 'body', '--jq', '.body'], toplevel);
		if (current.status !== 0) return `gh pr view ${prUrl}: ${(current.stdout ?? '') + (current.stderr ?? '')}`.trimEnd();
		writeFileSync(bodyFile, current.stdout);
		const batch = rest.slice(i, i + GH_ATTACH_LIMIT);
		const edited = gh(['pr', 'edit', prUrl, '--body-file', bodyFile, ...batch.flatMap((a) => ['--attach', a])], toplevel);
		if (edited.status !== 0) return `gh pr edit ${prUrl} (${batch.length} images after the first ${GH_ATTACH_LIMIT + i}): ${(edited.stdout ?? '') + (edited.stderr ?? '')}`.trimEnd();
	}
	return null;
}

/**
 * The UI evidence's local images, for `gh --attach` (process/SHOW-ME.md#ui-changes-required-pr-images).
 * A `![alt](proof/x.png)` that names a file in the round folder is rewritten to a path from the repo
 * root and returned as `path#alt`; gh uploads it and rewrites the reference to the uploaded asset.
 * A URL, or a path with no file behind it, stays as written.
 */
export function localImageAttachments(body: string, toplevel: string, folder: string): { body: string; attach: string[] } {
	const attach: string[] = [];
	const rewritten = body.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (whole, alt: string, ref: string) => {
		if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(ref)) return whole;
		const fromRoot = join(folder, ref.replace(/^\.\//, '')).replace(/\\/g, '/');
		if (!existsSync(join(toplevel, fromRoot))) return whole;
		const spec = `./${fromRoot}`;
		if (!attach.some((a) => a.startsWith(`${spec}#`))) attach.push(`${spec}#${alt || fromRoot.split('/').pop()}`);
		return `![${alt}](${spec})`;
	});
	return { body: rewritten, attach };
}

/**
 * The round folder's changed files deliver commits, from `git status --porcelain -z --no-renames
 * --untracked-files=all -- <folder>`: the record (roundEvidenceFile is false), never REVIEW.md, the
 * checkpoint review or repro/.auth. A deleted record file is listed too: its deletion is committed.
 */
export function roundRecordChanges(porcelainZ: string, folder: string): string[] {
	const f = folder.replace(/\\/g, '/').replace(/\/$/, '');
	const paperwork = new Set([`${f}/REVIEW.md`, `${f}/CHECKPOINT-REVIEW.md`]);
	return [...new Set(porcelainZ.split('\0').filter((entry) => entry.length > 3).map((entry) => entry.slice(3)))]
		.filter((path) => path.startsWith(`${f}/`) && !paperwork.has(path) && !path.startsWith(`${f}/repro/.auth/`) && !roundEvidenceFile(path, f));
}

/**
 * Pure: what deliver says when `paths`, the round-folder files this branch adds or changes since its
 * base, include raw evidence; null when none do. A first publication is refused. A PR already open
 * (`published`) only gets a note: an older deliver committed the whole folder, so a round published
 * before 2026-12-06 carries evidence, and refusing would strand its repair or retry (#269 review: 9
 * of the 10 rounds then at step pr).
 */
export function committedEvidenceRefusal(paths: string[], folder: string, base: string, published = false): { refuse: boolean; text: string } | null {
	const evidence = paths.filter((path) => roundEvidenceFile(path, folder));
	if (!evidence.length) return null;
	const shown = evidence.slice(0, 5).join(', ') + (evidence.length > 5 ? ` and ${evidence.length - 5} more` : '');
	const what = `this branch commits ${evidence.length} file(s) of raw evidence under ${folder}/ (${shown}): wf commits only the round's record (the project's roundRecordFile), and a merge carries the rest into the base's history.`;
	const how = `take them out of the branch's commits and keep the files: rewrite the commits that added them (\`git rebase -i ${base}\`, then \`git rm -r --cached -- <file>\` in each), or at least untrack them in a new commit (\`git rm -r --cached -- <file>...\`, which leaves them in the history). Committed evidence is part of what T2 approved, so either needs a fresh \`wf review\` and T2`;
	return published
		? { refuse: false, text: `note: ${what} The PR was published with them and goes on as it is; to keep them off the base, ${how}` }
		: { refuse: true, text: `${what} Before the first publication, ${how}; nothing was published` };
}

/** What deliver says when this branch commits raw evidence in the round folder since `base` (committedEvidenceRefusal); null when it does not. */
export function committedEvidenceGap(toplevel: string, folder: string, base: string, published: boolean): { refuse: boolean; text: string } | null {
	let paths: string[];
	try {
		paths = execFileSync('git', ['-C', toplevel, 'diff', '--name-only', '-z', '--no-renames', '--diff-filter=AM', `${base}...HEAD`, '--', folder], { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).split('\0').filter(Boolean);
	} catch (error) {
		return { refuse: true, text: `could not list the round folder's files this branch commits since ${base} (${error instanceof Error ? error.message.split('\n')[0] : String(error)}); nothing was published` };
	}
	return committedEvidenceRefusal(paths, folder, base, published);
}

/** Why this branch touches the rounds folder since `base` (a project whose round folders live in a records repository), or null. */
export function roundsFolderGap(toplevel: string, base: string): string | null {
	let paths: string[];
	try {
		paths = execFileSync('git', ['-C', toplevel, 'diff', '--name-only', '-z', '--no-renames', `${base}...HEAD`, '--', `:(literal)${roundsDir}`], { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).split('\0').filter(Boolean);
	} catch (error) {
		return `could not list the branch's files under ${roundsDir}/ since ${base} (${error instanceof Error ? error.message.split('\n')[0] : String(error)}); nothing was published`;
	}
	if (!paths.length) return null;
	const shown = paths.slice(0, 5).join(', ') + (paths.length > 5 ? ` and ${paths.length - 5} more` : '');
	return `this branch changes ${paths.length} file(s) under ${roundsDir}/ since ${base} (${shown}), and this project's round folders live in their records repository, not in the product: take them out of the branch's commits (\`wf records move\` does it for a round started before the move); nothing was published`;
}

/**
 * Publish the round's record to its records repository and link it from the product with an empty
 * commit carrying `Round-Record: <repo>@<sha>:<slug>` (records.ts). Both are safe to repeat: the record is
 * compared with what the records branch already holds, and the trailer commit is made once per record
 * commit. Exits on a refusal, before the product is pushed. The receipt goes in state as `records`.
 */
function publishRoundRecord(o: { toplevel: string; folder: string; notePath: string | null; records: RecordsRepo; id: string; ids?: string[]; branch: string; base: string }): { records: RecordsRepo; sha: string; slug: string } {
	const slug = slugOf(o.folder);
	if (!slug) {
		console.error(`wf deliver: the round folder ${o.folder} is not under ${roundsDir}/, so it has no place in the records repository; nothing was published`);
		process.exit(2);
	}
	const f = o.folder.replace(/\\/g, '/').replace(/\/$/, '');
	const note = o.notePath?.replace(/\\/g, '/');
	const exclude = ['REVIEW.md', 'CHECKPOINT-REVIEW.md', ...(note?.startsWith(`${f}/`) ? [note.slice(f.length + 1)] : [])];
	const subject = roundRecordSubject({ id: o.id, ids: o.ids, slug });
	const result = publishRecord({ toplevel: o.toplevel, folder: o.folder, exclude, subject, trailers: recordCommitTrailers(o.branch) });
	if (result.kind === 'refused') {
		console.error(`wf deliver: ${result.why}`);
		process.exit(1);
	}
	writeState(o.toplevel, () => ({ records: { sha: result.sha, tree: result.tree } }));
	console.log(`wf deliver: round record ${slug} ${result.landed === 'now' ? 'pushed to' : 'already on'} ${o.records.repo} ${o.records.branch} at ${result.sha.slice(0, 12)}`);
	const trailer = recordTrailer(o.records, result.sha, slug);
	const carried = git(o.toplevel, ['log', '--format=%(trailers:key=Round-Record,valueonly)', `${o.base}..HEAD`]).split('\n').map((l) => l.trim()).filter(Boolean);
	if (!carried.includes(trailer.slice('Round-Record: '.length))) execFileSync('git', ['-C', o.toplevel, 'commit', '-q', '--allow-empty', '-m', subject, '-m', trailer]);
	return { records: o.records, sha: result.sha, slug };
}

/**
 * Raw evidence is not committed (roundEvidenceFile), so a PR body's link to it would lead nowhere.
 * Images are uploaded by `gh --attach` (localImageAttachments) and still show; a plain link
 * `[log](proof/run.txt)` to an existing evidence file gets one note under the body saying where the
 * file is instead.
 */
export function evidenceLinkNote(body: string, toplevel: string, folder: string): string {
	const linked = [...body.matchAll(/(?<!!)\[[^\]]*\]\(([^)\s]+)\)/g)]
		.map((m) => m[1])
		.filter((ref) => !/^[a-z][a-z0-9+.-]*:|^\/\/|^#/i.test(ref))
		.map((ref) => join(folder, ref.replace(/^\.\//, '')).replace(/\\/g, '/'))
		.filter((path) => roundEvidenceFile(path, folder) && existsSync(join(toplevel, path)));
	const files = [...new Set(linked)];
	if (!files.length) return body;
	return `${body.replace(/\n+$/, '')}\n\n> Not in the repository: ${files.map((f) => `\`${f}\``).join(', ')}. wf commits only the round's record; raw evidence stays in the round's worktree, and \`wf reap\` keeps a copy in ~/.cache/wf-reaped/ on the machine that ran the round.\n`;
}

/** Preserve the working document's UI evidence in the PR description, outside optional notes. */
export function prBody({ ticketChanges = [], ticket, agreement, commitLines, assessment, agreementPath: agreementFilePath, folder: roundFolder, budget = PR_BODY_BUDGET, record }: PrSources) {
	const folder = roundFolder ?? agreementFilePath.replace(/\/[^/]+$/, '');
	const A = sectionsOf(agreement);
	const K = sectionsOf(ticket);
	const V = sectionsOf(assessment);
	// ASSESSMENT.md's own first lines, minus its `# <round> — final assessment` title: the `Verdict:`
	// and `head:` the reviewer reads before anything else (prompts/assess.md.in).
	const verdict = assessment
		.replace(/\r\n?/g, '\n')
		.split(/^## /m)[0]
		.split('\n')
		.filter((l) => l.trim() && !l.startsWith('# '))
		.join('\n');
	// The agreed material a reviewer after the merge must be able to read: the agreement's own behavior
	// (Observed + Agreed for B/C, Intent for class A). Without this the PR body lost what the round was
	// agreed to do (#111.2, #113.5).
	// Class A has no agreement file: the ticket stands in for it, so its Intent is already the Intent
	// section above. The Agreement section then stays out rather than print the same text twice.
	const agreed = [A.Observed, A.Agreed].filter(Boolean).join('\n\n').trim();
	const fallback = (A.Intent ?? K.Intent ?? '').trim();
	const agreementBody = agreed || (fallback === (K.Intent ?? '').trim() ? '' : fallback);
	const t2Walk = A['T2 walk']?.trim() || t2WalkOf(agreement);
	// The assessment's own sections, in the template's order and by axis, so one cannot mask another:
	// the intent judgement, what was observed, consequential design, applicable standards, and the
	// reviewer's explanation of any agreement mismatch (#113.1, prompts/assess.md.in).
	const detail: Record<string, string> = {
		Intent: V.Intent ?? '',
		'Behavior and evidence': V['Behavior and evidence'] ?? '',
		Design: V.Design ?? '',
		Standards: V.Standards ?? '',
		Agreement: V.Agreement ?? '',
	};
	// The agreement's optional working notes — the units a large change lands in, the person's rulings,
	// and a check round's repro — folded: detail, not what a reviewer reads first.
	const notes = [['Decisions', A.Decisions], ['Repro', A.Repro]] as const;
	const notesText = notes.map(([name, text]) => section(name, text)).join('\n').trim();
	let notesBlock = notesText ? `<details>\n<summary>Working notes — ${notes.filter(([, text]) => text?.trim()).map(([name]) => name.toLowerCase()).join(', ')}</summary>\n\n${notesText}\n\n</details>\n` : '';
	const commits = commitRows(commitLines);
	// The agreement's verification cases beside the commits, but never joined to them (#112): the case
	// says what `wf check` proves, the commit says what landed. Neither names the other.
	const cases = verificationCases(agreement);
	const verificationBlock = cases.length
		? `## Verification\n\n| # | case | check |\n|---|---|---|\n${cases.map((c) => `| ${c.n} | ${c.message} | ${c.check || '—'} |`).join('\n')}\n`
		: '';
	let keep = commits.length;
	let cut = false;

	const commitsBlock = () => {
		const earlier = keep < commits.length ? [`| — | (${commits.length - keep} earlier commits in the branch) |`] : [];
		return `## Commits\n\n| commit | message |\n|---|---|\n${[...earlier, ...commits.slice(0, keep)].join('\n')}\n`;
	};
	const assessmentBlock = () => {
		const lines = Object.entries(detail)
			.filter(([, body]) => body.trim())
			.map(([name, body]) => sub(name, body));
		return [verdict, ...lines].filter((p) => p.trim()).length ? `## Assessment\n\n${[verdict, ...lines].filter((p) => p.trim()).join('\n\n')}\n` : '';
	};
	const assemble = () =>
		[
			cut ? (record ? `> Shortened: GitHub limits a PR body to 65,536 characters, so the round folder's own text stops here. The agreement, ASSESSMENT.md and the rest are in the round record: ${record.url}\n` : `> Shortened: GitHub limits a PR body to 65,536 characters, so the round folder's own text stops here. The agreement, ASSESSMENT.md and the rest are in the branch at \`${agreementFilePath}\`.\n`) : '',
			record ? `Round record: [${record.label}](${record.url})\n` : `Round folder: \`${folder}/\`\n`,
			// `wf ticket` changes, so a reviewer after the merge sees the ticket was corrected (#276 review M1).
			ticketChanges.length ? `Ticket changed during the round: ${ticketChanges.map(ticketChangeText).join('; ')}\n` : '',
			section('Intent', K.Intent),
			section('Agreement', agreementBody),
			section('UI evidence', A['UI evidence']),
			commitsBlock(),
			verificationBlock,
			section('T2 walk', t2Walk),
			assessmentBlock(),
			notesBlock,
		]
			.filter((b) => b.trim())
			.join('\n') + '\n';

	// Least read first, and only what can be spared: a reviewer's minimum is above this list.
	const cutOrder = ['Standards', 'Design', 'Behavior and evidence', 'Agreement', 'Intent'];
	const stages: Array<() => boolean> = [
		// The fold goes first: it is collapsed, and the agreement is in the same branch as this body.
		() => {
			if (!notesBlock) return false;
			notesBlock = '';
			return true;
		},
		// Then the assessment's detail, least consequential first: standards, design, the evidence, the
		// material line, and last the intent judgement.
		() => {
			const name = cutOrder.find((n) => detail[n].trim() && !detail[n].startsWith('(cut here'));
			if (!name) return false;
			detail[name] = `(cut here, in \`${folder}/ASSESSMENT.md\`)`;
			return true;
		},
		// Then the oldest commits, a quarter at a time, never the newest.
		() => {
			if (keep <= 1) return false;
			keep = Math.max(1, keep - Math.ceil(keep / 4));
			return true;
		},
	];
	let text = assemble();
	// One pass is the normal case: the fold, then the assessment's detail. A body that is still over
	// (a round with thousands of commits) takes the same stages again until a pass cuts nothing.
	for (let pass = 0; pass < 20 && text.length > budget; pass++) {
		let changed = false;
		for (const stage of stages) {
			if (text.length <= budget) break;
			if (!stage()) continue;
			cut = true;
			changed = true;
			text = assemble();
		}
		if (!changed) break;
	}
	// Still over with only the reviewer's minimum left: `gh pr create` refuses the body outright, so
	// the body stops here rather than fail the merge (JX-1221 hit "Body is too long" once already).
	if (text.length > budget) text = `${text.slice(0, budget)}\n(cut here, in the branch: \`${agreementFilePath}\`)\n`;
	return text;
}

// Pure: null when T2 approved the round (`wf review --done` moved it to step pr) and, when `current`
// is given, the worktree and HEAD still match the bytes REVIEW.md recorded. Else why deliver, which
// merges, may not run yet. A product/test/repro change after approval, committed or not, makes the
// verdict stale: deliver pushes HEAD, so a restored working tree is not enough (#106). The final review
// is the unscoped one; a checkpoint verdict copied into REVIEW.md carries `scope: checkpoint` and is
// refused here (a checkpoint can never authorize delivery).
// In a T3 round (`inT3Session`: a T3 subagent calls) the approval must also be the one `wf review --done`
// recorded, and still pass who-may-approve (agent-t2.ts t2RecordGap; #275 re-review 3, H1).
export function t2Gap(state: State | null, reviewText: string | null, current?: ContentIdentity, o: { inT3Session?: boolean } = {}) {
	const corrections = correctionGate(state);
	if (corrections) return corrections;
	if (state?.step !== 'pr' || readVerdict(reviewText ?? '') !== 'approved') return 'T2 has not approved this round. deliver publishes the PR, so it comes after `wf review <branch> --done` with verdict: approved';
	const boundScope = reviewScopeBinding(reviewText ?? '').scope;
	if (boundScope) return `REVIEW.md's verdict is scoped ${boundScope} — only the final review (no scope) approves delivery; a checkpoint approval does not authorize publishing`;
	// The binding is the same check `wf review --done` made; `current` absent is the pure verdict-only
	// arm a caller not at the delivery boundary uses.
	const content = current ? approvalContentGap(reviewText ?? '', current, state?.approval_carry) : null;
	if (content) return content;
	// Then the approval `wf review --done` recorded: REVIEW.md not edited since, and in a T3 round who approved.
	return approvalEditedGap(state, reviewText ?? '') ?? t2RecordGap(state, reviewText ?? '', { inT3Session: o.inT3Session ?? false });
}

// Pure: whether a failed push was the project's pre-push hook refusing it (not the network or auth).
export const hookRefused = (output: string) => /pre-push/i.test(output ?? '');

// A hook refusal is a system instruction, never a synthetic human review verdict (#150).
export function refusedPushInstruction(output: string) {
	// The lines that name a failure, not the tail: the hook's last 30 lines were svelte-kit and node
	// warnings, and the file fallow flagged was above them (bench, 2026-09-28).
	const all = output.replace(/\r\n/g, '\n').split('\n').filter((l) => l.trim());
	const named = all.filter((l) => /[\u2717\u2718]|\u{1F94A}|\berror\b|CRITICAL|^\s*(packages|verification|scripts|docs)\/|^\s+:\d+\s/u.test(l) && !/lefthook v\d/.test(l));
	const lines = (named.length ? named : all).slice(-30);
	return `The push was refused by the project's pre-push hook. Fix what the hook reports; wf check runs the same hook on the files you change:\n${lines.map((l) => `    ${l}`).join('\n')}`;
}

const git = (toplevel: string, args: string[]) => execFileSync('git', ['-C', toplevel, ...args], { encoding: 'utf8' }).trimEnd();

// Every value a git config key has, in order, or [] when it is unset. `--get-all`, not `--get`: a
// remote can name several urls, and git pushes to all of them (issue 108).
const gitConfigAll = (toplevel: string, key: string) =>
	(spawnSync('git', ['-C', toplevel, 'config', '--get-all', key], { encoding: 'utf8' }).stdout ?? '')
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean);

// Origin's push url(s) as git resolves them: `insteadOf`/`pushInsteadOf` rewrites applied, one line
// per value. An origin with no url exits nonzero and answers nothing.
const gitPushUrls = (toplevel: string) =>
	(spawnSync('git', ['-C', toplevel, 'remote', 'get-url', '--push', '--all', 'origin'], { encoding: 'utf8' }).stdout ?? '')
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean);

// ── the remote half: what a retry finds, and what it may do about it ─────────────────────────────
// `wf deliver` publishes on GitHub; the tracker note and the step are local and can be reached after the
// merge (issue 108). A retry asks the remote what its branch already has instead of trusting that a
// local step says everything: a PR that is already merged means only the note and the step are left,
// and a gh that cannot be asked is not proof there is no PR.

// The states gh reports for a PR deliver can act on: gh's `state` is OPEN, CLOSED or MERGED (a merged
// PR is reported MERGED, not CLOSED).
export type PrState = 'OPEN' | 'MERGED' | 'CLOSED';

// What the remote answered about a branch's PRs. `unknown` is not "none": it is a gh that failed or
// answered something unusable, from which no safe delivery decision can be made.
export type PrLookup =
	| { kind: 'none' }
	| { kind: 'found'; url: string; state: PrState; headRefOid: string | null; mergeability?: PrMergeability }
	| { kind: 'unknown'; why: string };

// A provider answer is usable only with the base commit it describes. Existing commit strings
// remain the owner's representation; this parser checks full OIDs before granting new authority.
type PrMergeability =
	| { readonly kind: 'mergeable' | 'conflicting'; readonly baseRefOid: string }
	| { readonly kind: 'unknown'; readonly why: string };

function parsePrMergeability(row: { mergeable?: unknown; baseRefOid?: unknown }): PrMergeability {
	if (typeof row.baseRefOid !== 'string' || !commitOid.test(row.baseRefOid)) return { kind: 'unknown', why: 'missing or invalid PR base commit' };
	if (row.mergeable === 'MERGEABLE') return { kind: 'mergeable', baseRefOid: row.baseRefOid };
	if (row.mergeable === 'CONFLICTING') return { kind: 'conflicting', baseRefOid: row.baseRefOid };
	return { kind: 'unknown', why: row.mergeable === 'UNKNOWN' ? 'GitHub is still computing PR mergeability' : 'missing or invalid PR mergeability' };
}

// What a delivery retry may do: create the PR (`deliver`), finish an open one (`resume`), finish the
// note and the step of an already merged one (`finish`), or stop (`refuse`).
export type DeliveryResume =
	| { do: 'deliver' }
	| { do: 'resume'; url: string }
	| { do: 'finish'; url: string }
	| { do: 'refuse'; why: string };

// What the remote's answer proves about a retained published candidate (#190): the merge landed a
// head this round produced, the same PR is still open, this round's own later commit is what the PR
// now carries (a push whose handoff write never landed), or the answer cannot settle it.
export type PublishedVerdict =
	| { kind: 'merged'; head: string }
	| { kind: 'open' }
	| { kind: 'superseded'; head: string }
	| { kind: 'refused'; why: string };

// Pure: the outcome a retained published handoff can read from the remote's answer. Only the same PR
// decides anything: another URL, a closed or absent PR, and a gh that could not answer all keep the
// candidate uncertain, because a merge cannot be inferred from absence. Two heads are this round's
// own — the published one and `headNow` — because a push whose handoff write was interrupted leaves
// the PR at a commit this worktree still holds; any third head is someone else's and settles nothing.
export function publishedDeliveryVerdict(lookup: PrLookup, handoff: DeliveryReceipt, headNow: string): PublishedVerdict {
	if (lookup.kind === 'unknown') return { kind: 'refused', why: `the remote could not be asked about published PR ${handoff.url} (${lookup.why})` };
	if (lookup.kind === 'none') return { kind: 'refused', why: `published PR ${handoff.url} was not found for this branch, so neither a merge nor an open candidate can be confirmed` };
	if (lookup.url !== handoff.url) return { kind: 'refused', why: `the branch's PR is ${lookup.url}, not the published candidate ${handoff.url}` };
	if (lookup.state === 'CLOSED') return { kind: 'refused', why: `published PR ${handoff.url} is CLOSED, not open or merged` };
	if (!lookup.headRefOid || (lookup.headRefOid !== handoff.head && lookup.headRefOid !== headNow)) {
		return { kind: 'refused', why: `published PR ${handoff.url} is at ${lookup.headRefOid ?? 'no commit'}, which is neither the published head ${handoff.head} nor this round's HEAD ${headNow}` };
	}
	if (lookup.state === 'MERGED') return { kind: 'merged', head: lookup.headRefOid };
	return lookup.headRefOid === handoff.head ? { kind: 'open' } : { kind: 'superseded', head: lookup.headRefOid };
}

// A GitHub head commit id: a full SHA-1. gh reports the 40-hex OID of the PR's head commit, and a
// value that is not one cannot prove which commit a merge landed.
const commitOid = /^[0-9a-f]{40}$/i;

// A repository deliver addresses, by owner and name. `gh` without `--repo` asks whichever repository
// it infers from the folder's remotes — not necessarily this round's origin (a second remote, a fork)
// — so a lookup or create that names no repository can read or write another project's PR. Only
// github.com is read; deliver's remote half is GitHub's, and any other host is unknown, not guessed.
export type GithubRepo = { owner: string; name: string };

// The path segments after `github.com` in a remote (`git@github.com:o/r.git`,
// `https://github.com/o/r.git`, `ssh://git@github.com/o/r.git`) or a PR url
// (`https://github.com/o/r/pull/1`), or null when the text addresses no github.com path.
function githubPath(text: string): string[] | null {
	const t = text.trim();
	const m =
		/^(?:[^@/\s]+@)?github\.com:(.+)$/i.exec(t) ??
		/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]+@)?github\.com\/(.+)$/i.exec(t);
	return m ? m[1]!.split(/[?#]/)[0]!.split('/').filter(Boolean) : null;
}

const sameRepo = (a: GithubRepo, b: GithubRepo) =>
	a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();

// Pure: origin's url as the GitHub repository it names, or null when it is not one deliver can pin.
// `git remote get-url` would answer the insteadOf-rewritten transport url; the configured url is the
// repository's identity, which is what gh needs to be told.
export function githubRepo(remoteUrl: string): GithubRepo | null {
	const parts = githubPath(remoteUrl);
	if (!parts || parts.length !== 2) return null;
	const name = parts[1]!.replace(/\.git$/i, '');
	return parts[0] && name ? { owner: parts[0], name } : null;
}

// Pure: the repository a PR url names (`https://github.com/o/r/pull/1`), or null when it names none.
export function githubPrRepo(prUrl: string): GithubRepo | null {
	const parts = githubPath(prUrl);
	if (!parts || parts.length !== 4 || parts[2] !== 'pull' || !/^\d+$/.test(parts[3]!)) return null;
	return { owner: parts[0]!, name: parts[1]! };
}

// Pure: a remote url with its credentials and query/fragment removed, for a refusal diagnostic. A
// token in userinfo (`https://user:token@host/...`) or a signed query must never reach the log
// (issue 108). `git@host:path` keeps only the host and path.
export function redactRemote(text: string): string {
	return text
		.trim()
		.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1')
		.replace(/^[^@/\s]+@(?=[^@/\s]+:)/, '')
		.replace(/[?#].*$/, '');
}

// What origin's configured urls and pushurls prove about where `git push origin` goes. `refuse`
// carries why, with credentials already redacted. `effectivePushUrls` is what git would actually push
// to (`git remote get-url --push --all origin`), which applies `insteadOf`/`pushInsteadOf` rewrites the
// configured values below never show.
export type OriginTarget = { kind: 'repo'; repo: GithubRepo } | { kind: 'refuse'; why: string };

// Pure: the single GitHub repository `git push origin` reaches. `git push` uses `pushurl` when it is
// set and otherwise every `url`, so a repository is returned only when every configured value names
// the same github.com repository. A fork `pushurl` beside an upstream `url` is the reported incident:
// the branch went to the fork while gh addressed origin (issue 108). A differing, multiple, or
// unreadable destination is refused before any mutation rather than guessed at. The configured urls
// are read, not `git remote get-url`, so a valid `insteadOf` transport remap keeps its GitHub identity.
// The effective push urls are then checked: a rewrite that lands on another github.com repository is
// refused, since gh would address origin while git pushed a different project. A rewrite to a
// non-GitHub transport (a local bare path, a proxy) is trusted and not proven — deliver cannot read
// it, and the controlled local transports the tests use must keep working.
export function originTarget(urls: string[], pushurls: string[], effectivePushUrls: string[] = []): OriginTarget {
	const values = [...urls, ...pushurls];
	if (!values.length) return { kind: 'refuse', why: 'origin has no url or pushurl configured' };
	const repos: GithubRepo[] = [];
	for (const value of values) {
		const repo = githubRepo(value);
		if (!repo) return { kind: 'refuse', why: `origin's remote ${JSON.stringify(redactRemote(value))} is not a github.com repository` };
		repos.push(repo);
	}
	const first = repos[0]!;
	const other = values.findIndex((_, i) => !sameRepo(repos[i]!, first));
	if (other >= 0) {
		return { kind: 'refuse', why: `origin's urls and pushurls name different repositories (${JSON.stringify(redactRemote(values[0]!))} and ${JSON.stringify(redactRemote(values[other]!))}); deliver cannot prove git push and gh address the same one` };
	}
	for (const value of effectivePushUrls) {
		const repo = githubRepo(value);
		if (repo && !sameRepo(repo, first)) {
			return { kind: 'refuse', why: `git's effective push url for origin is ${JSON.stringify(redactRemote(value))}, not ${first.owner}/${first.name} — a url rewrite sends the push to another github.com repository, so gh and git push would address different projects` };
		}
	}
	return { kind: 'repo', repo: first };
}

// Pure: a gh answer as a PrLookup. A failed gh, or an answer that is not a JSON array, is `unknown`:
// reading it as "no PR" would create a second PR for the same branch. A nonempty answer must be
// wholly readable and wholly this delivery's — one row without the url, state or head commit we asked
// for, for another base branch, or whose url names another repository, makes the whole answer
// unusable. Several rows are ambiguous (branch reuse puts an old merged PR beside a fresh open one),
// so only a lone PR is `found`; ranking them would pick a delivery that may not be this one (issue
// 108). `expected` is the head, base and repository the query was pinned to; without it the metadata
// is read as it comes.
export function prLookup(result: GhResult, expected?: { headRefName: string; baseRefName: string; repo?: GithubRepo }): PrLookup {
	if (result.status !== 0) {
		return { kind: 'unknown', why: `gh pr list exited ${result.status ?? 'null'}: ${(result.stderr || result.stdout).trim().slice(0, 300)}` };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(result.stdout);
	} catch {
		return { kind: 'unknown', why: `gh pr list did not answer JSON: ${result.stdout.trim().slice(0, 200)}` };
	}
	if (!Array.isArray(parsed)) return { kind: 'unknown', why: 'gh pr list did not answer a JSON array' };
	// An empty array is a real answer, and the only one that lets deliver create a PR.
	if (!parsed.length) return { kind: 'none' };
	const rows: Array<{ url: string; state: PrState; headRefOid: string | null; mergeability: PrMergeability }> = [];
	for (const p of parsed) {
		if (typeof p !== 'object' || p === null) return { kind: 'unknown', why: 'gh pr list answered a row that is not an object' };
		// SAFETY: the object check above establishes the record; every field used below is refined from unknown.
		const row = p as { url?: unknown; state?: unknown; headRefOid?: unknown; headRefName?: unknown; baseRefName?: unknown; isCrossRepository?: unknown; mergeable?: unknown; baseRefOid?: unknown };
		if (typeof row.url !== 'string' || !row.url.trim()) return { kind: 'unknown', why: 'gh pr list answered a row without a url' };
		if (typeof row.state !== 'string' || !['OPEN', 'MERGED', 'CLOSED'].includes(row.state)) return { kind: 'unknown', why: `gh pr list answered a PR in state ${JSON.stringify(row.state)}, which deliver cannot act on` };
		if (row.headRefOid !== undefined && row.headRefOid !== null && (typeof row.headRefOid !== 'string' || !commitOid.test(row.headRefOid))) {
			return { kind: 'unknown', why: `gh pr list answered a PR with head commit ${JSON.stringify(row.headRefOid)}, which is not a commit id` };
		}
		if (expected) {
			if (row.headRefName !== expected.headRefName) return { kind: 'unknown', why: `gh pr list answered a PR whose head is ${JSON.stringify(row.headRefName)}, not this branch ${expected.headRefName}` };
			if (row.baseRefName !== expected.baseRefName) return { kind: 'unknown', why: `gh pr list answered a PR whose base is ${JSON.stringify(row.baseRefName)}, not ${expected.baseRefName}` };
			if (row.isCrossRepository !== false) return { kind: 'unknown', why: 'gh pr list answered a PR from another repository, not this branch on origin' };
			if (expected.repo) {
				const got = githubPrRepo(row.url);
				if (!got || !sameRepo(got, expected.repo)) return { kind: 'unknown', why: `gh pr list answered a PR at ${row.url}, which is not a pull request in ${expected.repo.owner}/${expected.repo.name}` };
			}
		}
		// SAFETY: the closed state whitelist above checked the protocol string; TypeScript does not retain includes() refinement.
		rows.push({ url: row.url, state: row.state as PrState, headRefOid: typeof row.headRefOid === 'string' ? row.headRefOid : null, mergeability: parsePrMergeability(row) });
	}
	// Branch reuse is real: an old merged PR and a fresh open one on the same branch are two deliveries,
	// and picking the merged one would write this round's note over work it did not do. A lone PR is
	// this delivery; several are ambiguous, so deliver refuses rather than rank them (issue 108).
	if (rows.length > 1) return { kind: 'unknown', why: `gh pr list answered ${rows.length} PRs for this branch; which is this delivery's cannot be told` };
	const pr = rows[0];
	return { kind: 'found', url: pr.url, state: pr.state, headRefOid: pr.headRefOid, mergeability: pr.mergeability };
}

// Pure: what a delivery retry does with the remote's answer for its branch, at `head`. An `unknown`
// answer refuses — the remote could not be asked, and guessing costs a duplicate PR or merge. A
// merged PR without the head commit it landed refuses: that is no proof this delivery's commit is the
// one merged. A merged PR for another commit refuses: the merge is not this delivery's. A CLOSED PR
// refuses: the branch was abandoned short of a merge, and deliver will not revive it.
export function deliveryResume(lookup: PrLookup, head: string): DeliveryResume {
	if (lookup.kind === 'unknown') return { do: 'refuse', why: `the remote could not be asked about this branch's PR (${lookup.why}); fix the remote and run it again` };
	if (lookup.kind === 'none') return { do: 'deliver' };
	if (lookup.state === 'MERGED') {
		if (!lookup.headRefOid || !commitOid.test(lookup.headRefOid)) {
			return { do: 'refuse', why: `this branch's PR ${lookup.url} is merged but records no head commit, so the merge cannot be proven to be this commit (${head.slice(0, 12)}); nothing was changed` };
		}
		if (lookup.headRefOid !== head) {
			return { do: 'refuse', why: `this branch's PR ${lookup.url} merged ${lookup.headRefOid.slice(0, 12)}, but HEAD is ${head.slice(0, 12)} — the merge is not this commit; nothing was changed` };
		}
		return { do: 'finish', url: lookup.url };
	}
	if (lookup.state === 'OPEN') return { do: 'resume', url: lookup.url };
	return { do: 'refuse', why: `this branch's PR ${lookup.url} is ${lookup.state}, not open or merged — deliver will not merge it` };
}

// Pure: whether an existing note may stand as this delivery's finished one. Every id must have a
// `## <id>` heading with at least one body line under it: a heading alone is an interrupted section, a
// missing heading is another round's note, and neither may be kept as the finished note (issue 108). A
// posted heading keeps its id and gains " (posted)" (post.ts), so the id is the heading's first word.
export function noteComplete(text: string, ids: string[]): boolean {
	const hasBody = new Map<string, boolean>();
	let key: string | null = null;
	for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
		if (line.startsWith('## ')) {
			key = line.slice(3).trim().split(/\s+/)[0];
			hasBody.set(key, false);
		} else if (key && line.trim()) {
			hasBody.set(key, true);
		}
	}
	return ids.every((id) => hasBody.get(id) === true);
}

// Write a file so a crash never leaves a partial one: the text goes to a same-directory temp file
// (exclusive create), then replaces the target in one rename. The old truncate-and-write left a note
// deliver itself had cut off, which every retry then refused as another round's (issue 108). The temp
// is removed if the write or rename fails; the error still propagates.
function writeAtomic(path: string, text: string) {
	// The suffix is base36; `|| '0'` keeps it nonempty, so the temp always matches the exact
	// writer-temp rule content-identity.ts owns (Math.random() can be exactly 0, whose base36 is "0").
	const token = Math.random().toString(36).slice(2) || '0';
	const tmp = `${path}.${process.pid}.${token}.tmp`;
	try {
		writeFileSync(tmp, text, { flag: 'wx' });
		renameSync(tmp, path);
	} catch (error) {
		try { unlinkSync(tmp); } catch { /* the temp was never created, or is already gone */ }
		throw error;
	}
}

// Pure: what to do with a note file deliver finds at its own note path (issue 108).
//  - 'keep': a finished note — a person filled and posted it, or a previous run wrote it whole.
//  - 'replace': a strict prefix of the note deliver would write: this delivery's own write was
//    interrupted. Completing it can lose nothing a person wrote, and refusing would strand the round
//    forever.
//  - 'refuse': neither — another round's note, or text deliver cannot account for. Those sections may
//    be the only posted copy, so deliver refuses rather than risk dropping them.
// `noteComplete` alone cannot tell a truncated scaffold from a finished one when the truncation left
// one full section: the comparison with the note deliver would write is what does (issue 108).
export function existingNoteAction(text: string, noteText: string, ids: string[]): 'keep' | 'replace' | 'refuse' {
	if (text === noteText) return 'keep';
	if (noteText.startsWith(text)) return 'replace';
	return noteComplete(text, ids) ? 'keep' : 'refuse';
}

// The local half of a delivery whose remote half is done: the branch (if it is still there), the
// tracker note, its path in state, and `wf step merged` — deliver.ts's steps 4 and 5. Only what is
// unfinished is written: a note the round already filled, or posted, is kept, so a retry never
// duplicates a tracker update (issue 108). A note that exists but does not cover the round's ids is
// refused, not overwritten — those sections may be the only posted copy. A note that is a prefix of
// the one deliver would write is deliver's own interrupted write and is completed. A failed branch
// delete is ignored: the branch may already be gone, and the step and the note must still be finished.
async function finishDelivery({ toplevel, state, folder, ids, url, head, because, open = false, revalidate }: { toplevel: string; state: State | null; folder: string; ids: string[]; url: string; head: string; because: string; open?: boolean; revalidate?: (current: State) => void }) {
	const note = trackerNote({ ids, url });
	const rel = `${folder}/${note.file}`;
	// A ticketless round has no note: the path stays only as the identity exclusion, never written.
	const noteless = isTicketless(state, currentBranch(toplevel));
	const recorded = state?.note && existsSync(join(toplevel, state.note)) ? state.note : null;
	const existing = noteless ? null : recorded ?? (existsSync(join(toplevel, rel)) ? rel : null);
	let kept: string | null = noteless ? null : rel;
	if (existing) {
		const path = join(toplevel, existing);
		const text = readFileSync(path, 'utf8');
		// A file without a filled section for every id is another round's note, or deliver's own write cut
		// off mid-way. The first may hold a posted section and is refused; the second is a prefix of what
		// deliver would write and is completed.
		const action = existingNoteAction(text, note.text, ids);
		if (action === 'refuse') {
			console.error(`FAILED: ${existing} exists but is truncated or another round's note. deliver will not overwrite it: finish it by hand or move it aside, then run deliver again.`);
			process.exit(1);
		}
		// A prefix cannot hold a posted section: deliver wrote it and was cut off, so completing it is safe.
		if (action === 'replace') writeAtomic(path, note.text);
		kept = existing;
	} else if (!noteless) {
		writeAtomic(join(toplevel, rel), note.text);
	}
	if (open) {
		const contentSha = commitContentSha(toplevel, head, folder, rel, 'row');
		writeState(toplevel, (current) => {
			if (correctionGate(current) || openQuestionGate(current) || current.step !== 'pr') throw new Error('wf deliver: round changed before PR handoff; run wf next');
			return { ...(kept ? { note: kept } : {}), pr_handoff: { url, head, contentSha }, pr_repair: null };
		});
		console.log(`${url} remains open; ${kept ? `tracker note: ${kept}` : 'no tracker note (ticketless round)'}; run wf next`);
		const card = await ensureMergeCard(toplevel);
		if (card) console.log(card);
		const released = await stopWorktreeServers(toplevel);
		if (released.kind === 'refused') { console.error(released.why); process.exitCode = 1; }
		return;
	}
	// No effect on a lookup's stale claim: the note above is harmless to repeat, the branch delete is not.
	revalidate?.(readState(toplevel) ?? {});
	const branch = currentBranch(toplevel);
	// Not --delete-branch: gh would then check out the base branch in this worktree, and it is checked
	// out in the person's clone (deliver.ts, the merge). The delete is ignored: the branch may already
	// be gone.
	spawnSync('git', ['-C', toplevel, 'push', '-q', 'origin', '--delete', branch], { encoding: 'utf8' });
	// Bind the receipt to the remotely merged commit, never a concurrent local HEAD. A retry after
	// the receipt but before step merged reasserts this same identity from the remote (#129).
	const contentSha = commitContentSha(toplevel, head, folder, rel, 'row');
	writeState(toplevel, (current) => {
		revalidate?.(current);
		return { ...(kept ? { note: kept } : {}), delivery: { url, head, contentSha }, merge_attempt: null, pr_repair: null };
	});
	console.log(`${url} ${because}; ${kept ? `tracker note: ${kept}` : 'no tracker note (ticketless round)'}`);
	await completeDeliveryStep(toplevel);
}

// The receipt is already durable: completing local bookkeeping cannot authorize another merge.
async function completeDeliveryStep(toplevel: string) {
	await runStep(['merged']);
	if (outstandingCorrections(readState(toplevel)).length) console.error('wf deliver: merged with retained corrections; a fresh follow-up is required, not reopening this approval.');
	const released = await stopWorktreeServers(toplevel);
	if (released.kind === 'refused') { console.error(`wf deliver: merged, cleanup incomplete: ${released.why}; retry deliver`); process.exitCode = 1; }
	await checkMergedDelivery(toplevel);
}

// The full check of the base the merge landed on (merged-base.ts, 2026-11-02): detection only, once per
// delivered head, after the step is merged so an interrupted check never holds the bookkeeping back. Its
// result is recorded for `wf next`; it never changes the exit code — the merge is done.
async function checkMergedDelivery(toplevel: string) {
	const state = readState(toplevel);
	if (!state?.delivery || state.merged_base_check?.delivered === state.delivery.head) return;
	const result = await checkMergedBase({ toplevel, baseBranch: prBaseOf(state.base), delivered: state.delivery.head, spec: mergedBaseCheck, env: runnerEnv(process.env) });
	const lines = mergedBaseLines(result);
	for (const line of lines.out) console.log(line);
	for (const line of lines.err) console.error(line);
	writeState(toplevel, () => ({ merged_base_check: result }));
}

/** Serialize delivery requests, not instruction intake; only a dead creator's retry may reconcile. */
export async function runDeliver() {
	const toplevel = toplevelOf();
	// An OPEN query cannot settle another live delivery's in-flight merge (#150). Reuse the
	// identity-proven process lock, outside the content tree, without holding state.json locked.
	const lock = acquireProcessLock(git(toplevel, ['rev-parse', '--path-format=absolute', '--git-path', 'wf-deliver.lock']));
	if (lock.kind === 'refused') { console.error(`wf deliver: ${lock.why}`); process.exitCode = 2; return; }
	process.once('exit', lock.release);
	try { await runLockedDelivery(toplevel); }
	finally { process.removeListener('exit', lock.release); lock.release(); }
}

/** A published PR observation either reconciles its identity or preserves it for an explicit retry. */
export type PublishedReconciliationResult = { readonly kind: 'none' | 'open' | 'finished' } | { readonly kind: 'refused'; readonly why: string };

/** Refresh a published PR under delivery exclusion; never publish new work from a next-action query. */
export async function refreshPublishedDelivery(toplevel: string): Promise<PublishedReconciliationResult> {
	const lock = acquireProcessLock(git(toplevel, ['rev-parse', '--path-format=absolute', '--git-path', 'wf-deliver.lock']));
	if (lock.kind === 'refused') return { kind: 'refused', why: lock.why };
	process.once('exit', lock.release);
	try { return await reconcilePublishedDelivery(toplevel); }
	finally { process.removeListener('exit', lock.release); lock.release(); }
}

// A lookup is not a lease. Bind its answer to the exact round, candidate, instructions and local
// subject that were queried (#190); intake stays available while gh runs outside the state lock.
class PublishedReconciliationRefused extends Error {}

/**
 * Reconcile a retained published candidate against the remote before any repair or republish (#190).
 *
 * Intake never calls this: a human's instruction is retained without waiting for the network. This is
 * the independently callable seam `wf deliver` reaches from the same repository it pins every query to.
 * A lookup that cannot prove this exact candidate's outcome leaves the candidate, the instructions and
 * the round untouched and returns `refused` with a retry that names the remote. `merged` finishes the
 * delivery at the merged head, so published work is never rebuilt. Callers must already hold the
 * delivery process lock (`runDeliver` takes it); this function serializes only its own state writes.
 */
export async function reconcilePublishedDelivery(toplevel: string): Promise<PublishedReconciliationResult> {
	let state = readState(toplevel);
	if (!state?.pr_handoff || state.delivery) return { kind: 'none' };
	const candidate = state.pr_handoff;
	try {
		// A failed refresh must not leave an earlier OPEN answer authorizing repair. Clearing only removes
		// authority, so it needs no precondition: a concurrent writer cannot make it unsafe, and refusing
		// to clear would leave the stale answer standing exactly when the round is moving (#190 review).
		if (state.pr_repair) state = writeState(toplevel, () => ({ pr_repair: null }));
		const snapshot = state;
		let stateIdentity = JSON.stringify(state);
		const subject = () => JSON.stringify({
			head: headSha(toplevel), branch: currentBranch(toplevel),
			index: git(toplevel, ['write-tree']),
			worktree: worktreeContentSha(toplevel, snapshot.folder ?? null, trackerNotePath(snapshot.folder ?? null), 'approval'),
			urls: gitConfigAll(toplevel, 'remote.origin.url'), pushurls: gitConfigAll(toplevel, 'remote.origin.pushurl'), effective: gitPushUrls(toplevel),
		});
		const expectedSubject = subject();
		const revalidate = (current: State) => {
			if (JSON.stringify(current) !== stateIdentity || subject() !== expectedSubject) throw new PublishedReconciliationRefused('round, candidate, instructions or local subject changed during published PR lookup; retained identity, retry wf deliver before repair');
		};
		const branch = currentBranch(toplevel);
		const target = originTarget(gitConfigAll(toplevel, 'remote.origin.url'), gitConfigAll(toplevel, 'remote.origin.pushurl'), gitPushUrls(toplevel));
		if (target.kind === 'refuse') return { kind: 'refused', why: target.why };
		const repo = target.repo;
		const lookup = prLookup(seams.gh(['pr', 'list', '--repo', `${repo.owner}/${repo.name}`, '--head', branch, '--base', prBaseOf(state?.base), '--state', 'all', '--json', 'url,state,headRefOid,headRefName,baseRefName,isCrossRepository,mergeable,baseRefOid'], toplevel), { headRefName: branch, baseRefName: prBaseOf(state?.base), repo });
		const headNow = headSha(toplevel);
		const verdict = publishedDeliveryVerdict(lookup, candidate, headNow);
		if (verdict.kind === 'refused') return { kind: 'refused', why: `${verdict.why}; retain candidate and instructions, fix the remote and retry wf deliver` };
		revalidate(readState(toplevel) ?? {});
		if (verdict.kind === 'merged') {
			const { id, folder } = roundOf(state, toplevel);
			if (!id || !folder) return { kind: 'refused', why: 'published PR has no identified round/folder; restore its identity before reconciliation' };
			await finishDelivery({ toplevel, state, folder, ids: state.ids ?? [id], url: candidate.url, head: verdict.head, because: 'confirmed merged from published handoff', revalidate });
			return { kind: 'finished' };
		}
		// The PR already carries this round's own later head: stale bookkeeping from a push whose handoff
		// write was interrupted, not an ambiguous remote. Adopt it only when T2 approved the bytes it
		// carries — the same comparison the publication path makes before every mutation — so an
		// unreviewed commit is never announced as awaiting merge, and a round that pushed a repair and
		// then took one more instruction is not left refusing its own branch (#190 review 2/3).
		const superseded = verdict.kind === 'superseded';
		const mergeability = lookup.kind === 'found' ? lookup.mergeability : undefined;
		if (!mergeability || mergeability.kind === 'unknown') {
			const why = `published PR mergeability is unknown (${mergeability?.why ?? 'metadata unavailable'})`;
			if (lookup.kind !== 'found' || (lookup.headRefOid === headNow && !outstandingCorrections(state).length)) return { kind: 'refused', why: `${why}; retain candidate and instructions, retry wf next or wf deliver` };
			// OPEN identity settles repair authority even while GitHub computes mergeability. The old
			// remote head must not block publishing its newly reviewed replacement (#149 independent R1).
			console.error(`wf deliver: ${why}; continuing only scoped repair/replacement, not reporting this PR ready for human merge`);
		}
		// The old published head may still conflict while a locally repaired head awaits publication.
		// Its correction is history, not a reason to block shipping the freshly reviewed repair (#149).
		if (mergeability?.kind === 'conflicting' && lookup.kind === 'found' && lookup.headRefOid === headNow) {
			const base = prBaseOf(state.base);
			const result = captureCorrection(toplevel, {
				kind: 'system', author: 'wf published PR conflict', relay: null,
				source: `wf:published-conflict:${candidate.url}:${branch}:${base}:${headNow}:${mergeability.baseRefOid}`,
				text: `Published PR ${candidate.url} conflicts at head ${headNow} against ${base} (${mergeability.baseRefOid}). Integrate that base while preserving both sides' behavior; follow project-owned conflict resolution and regeneration guidance. Run current checks and fresh independent assessment, then obtain fresh T2 approval before republishing the changed subject. Merge remains human-owned.`,
				scope: `published PR ${candidate.url}; head ${headNow}; base ${base} at ${mergeability.baseRefOid}`,
				reason: 'GitHub confirmed CONFLICTING for this exact published candidate and observed base commit.',
			}, [], revalidate);
			if (result.kind === 'refused') return { kind: 'refused', why: result.reason };
			if (result.kind === 'recorded') {
				// Intake cannot route before pr_repair is granted. Account for exactly our guarded append,
				// including writeState's version fence; any other intervening write still fails revalidation.
				state = { ...state, wf_version: WF_STATE_VERSION, corrections: [...(state.corrections ?? []), result.correction] };
				stateIdentity = JSON.stringify(state);
			} else if ((result.correction.outcome.kind === 'addressed' || result.correction.outcome.kind === 'superseded') && !outstandingCorrections(state).length) {
				return { kind: 'refused', why: 'published PR still conflicts at the addressed conflict identity; retain history, finish the repair and obtain fresh approval before republishing; it is not ready for human merge' };
			}
		}
		const waiting = outstandingCorrections(state).length > 0;
		if (superseded) {
			const folder = state.folder ?? null;
			const reviewFile = folder ? join(toplevel, folder, 'REVIEW.md') : null;
			const binding = approvalBinding(reviewFile && existsSync(reviewFile) ? readFileSync(reviewFile, 'utf8') : '');
			const carried = folder ? commitContentSha(toplevel, verdict.head, folder, trackerNotePath(folder), 'approval') : null;
			// A push after deliver's rebase carries the rebased identity (approval-carry.ts).
			const rebased = carriedIdentity(binding, state.approval_carry);
			if (binding.verdict !== 'approved' || carried === null || (carried !== binding.headSha && carried !== binding.contentSha && carried !== rebased?.worktree && carried !== rebased?.head)) {
				return { kind: 'refused', why: `published PR ${candidate.url} carries ${verdict.head.slice(0, 12)}, which T2 has not approved; review that implementation, then retry wf deliver` };
			}
			writeState(toplevel, (current) => {
				revalidate(current);
				return { ...unmergedAttemptPatch(current), pr_handoff: { url: candidate.url, head: verdict.head, contentSha: commitContentSha(toplevel, verdict.head, folder ?? '', trackerNotePath(folder), 'row') }, pr_repair: { url: candidate.url, head: verdict.head } };
			});
		} else if (waiting) {
			writeState(toplevel, (current) => {
				revalidate(current);
				return { ...unmergedAttemptPatch(current), pr_repair: { url: candidate.url, head: candidate.head } };
			});
		}
		return waiting || superseded ? { kind: 'open' } : { kind: 'none' };
	} catch (error) {
		return { kind: 'refused', why: `published PR reconciliation failed: ${error instanceof Error ? error.message : String(error)}; candidate and instructions retained — retry wf deliver` };
	}
}

async function runLockedDelivery(toplevel: string) {
	let state = readState(toplevel);
	if (state?.merge_attempt) {
		const attempt = state.merge_attempt;
		const branch = currentBranch(toplevel);
		const target = originTarget(gitConfigAll(toplevel, 'remote.origin.url'), gitConfigAll(toplevel, 'remote.origin.pushurl'), gitPushUrls(toplevel));
		if (target.kind === 'refuse') { console.error(`wf deliver: ${target.why}; merge outcome remains uncertain`); process.exit(2); }
		const repo = target.repo;
		const lookup = prLookup(seams.gh(['pr', 'list', '--repo', `${repo.owner}/${repo.name}`, '--head', branch, '--base', prBaseOf(state?.base), '--state', 'all', '--json', 'url,state,headRefOid,headRefName,baseRefName,isCrossRepository,mergeable,baseRefOid'], toplevel), { headRefName: branch, baseRefName: prBaseOf(state?.base), repo });
		if (lookup.kind !== 'found' || lookup.url !== attempt.url || (lookup.state === 'MERGED' && lookup.headRefOid !== attempt.head)) {
			console.error('wf deliver: merge outcome remains uncertain; retain attempt and instructions, retry remote reconciliation'); process.exit(2);
		}
		if (lookup.state === 'MERGED') {
			const { id, folder } = roundOf(state, toplevel);
			if (!id || !folder) { console.error('wf deliver: merged attempt has no round identity'); process.exit(2); }
			await finishDelivery({ toplevel, state, folder, ids: state.ids ?? [id], url: attempt.url, head: attempt.head, because: 'confirmed merged after attempted delivery' });
			return;
		}
		state = writeState(toplevel, unmergedAttemptPatch);
	}
	// A crash after the confirmed receipt but before the separate step write leaves no attempt.
	// Recover that local-only boundary before pending-instruction/new-merge approval gates (#150).
	if (state?.delivery && state.step !== 'merged') {
		console.log(`${state.delivery.url} confirmed by the retained receipt; completing local delivery bookkeeping`);
		await completeDeliveryStep(toplevel);
		return;
	}
	// Published recovery precedes new-publication approval/correction gates: a human merge cannot
	// be undone by a late instruction changing the local route (#190).
	const published = await reconcilePublishedDelivery(toplevel);
	if (published.kind === 'refused') { console.error(`wf deliver: ${published.why}`); process.exitCode = 2; return; }
	if (published.kind === 'finished') return;
	state = readState(toplevel);
	if (published.kind === 'open' && outstandingCorrections(state).length) {
		console.log('wf deliver: published PR is OPEN at the expected head; corrections retained for ordinary scoped repair. Run wf next.');
		return;
	}
	// The step is the delivery's last write; once it is `merged` there is nothing left to finish. A
	// retry that never reached it is recovered above, from the receipt or remote attempt.
	if (state?.step === 'merged') {
		const released = await stopWorktreeServers(toplevel);
		if (released.kind === 'refused') { console.error(released.why); process.exitCode = 1; return; }
		console.error(`wf deliver: already merged${state.note ? ` (tracker note: ${state.note})` : ''}; \`wf next\` says what is left`);
		process.exit(2);
	}
	const gate = openQuestionGate(state);
	if (gate) {
		console.error(`wf deliver: ${gate}`);
		process.exit(2);
	}
	const { id, folder } = roundOf(state, toplevel);
	const branch = currentBranch(toplevel);
	const head = headSha(toplevel);
	const agreementFile = agreementPath(toplevel, state?.class ?? null, folder);
	if (!folder || !existsSync(agreementFile)) {
		console.error(`wf deliver: no agreement file in ${folder ?? 'the round folder'}`);
		process.exit(2);
	}
	// The id names the commit and the tracker note: without it they said docs(null) and `## null`.
	if (!id) {
		console.error('wf deliver: .wf/state.json has no id or round — run `wf step <step>` in this worktree first, or recreate the round with `wf new --id`');
		refuseCaller();
	}
	// A branch fallback can name a round but not its tracker note (#234). Keep this after
	// retained-delivery recovery: already-published effects must still be reconciled, not hidden.
	// A round with no ticket at all (a chore) has no tracker note to address, so there is nothing to refuse.
	const idsGap = isTicketless(state, branch) ? null : trackerIdsGap(state?.ids ?? [id]);
	if (idsGap) {
		console.error(`wf deliver: ${idsGap}; restore the round's ticket IDs in .wf/state.json, or recreate it with \`wf new --id <ticket>\` before delivery; nothing was published`);
		refuseCaller();
	}
	const reviewFile = join(toplevel, folder, 'REVIEW.md');
	const reviewText = existsSync(reviewFile) ? readFileSync(reviewFile, 'utf8') : null;
	const notePath = trackerNotePath(folder);
	// The bytes T2 approved (worktree and HEAD) and the ones on disk now. Every mutation boundary below
	// (the last check, the round-folder commit, the push hook) is compared against them: a task or hook
	// that rewrites a file, or a commit that carries code the restored worktree hides, cannot keep the
	// approval it desynchronized (#106, 2026-10-09).
	const identityNow = (): ContentIdentity => {
		try {
			return { worktree: worktreeContentSha(toplevel, folder, notePath, 'approval'), head: headContentSha(toplevel, folder, notePath, 'approval') };
		} catch (e) {
			console.error(`wf deliver: could not read the implementation the round approved: ${(e as Error).message}`);
			process.exit(2);
		}
	};
	const binding = approvalBinding(reviewText ?? '');
	// The bytes T2 approved (worktree and HEAD) re-asserted at every mutation boundary below (the last
	// check, the round-folder commit, the push hook, the merge). The worktree must still be the approved
	// bytes, and HEAD must carry them: either the approved HEAD (nothing committed since review) or the
	// approved worktree (deliver's round-folder commit, or a retry that already made one) — so exactly
	// the approved bytes are shipped (#106). Both are accepted at every boundary because a resumed
	// delivery meets HEAD == the approved worktree, not the reviewed HEAD (#108).
	const requireApprovedContent = (what: string) => {
		const current = readState(toplevel);
		const gate = correctionGate(current) ?? openQuestionGate(current);
		if (gate || current?.step !== 'pr') { console.error(`wf deliver: ${gate ?? 'round is no longer at pr'}`); process.exit(2); }
		const now = identityNow();
		// Or the identity deliver's own rebase carried the approval to: the same patch on the moved base.
		if (approvedIdentity(binding, current?.approval_carry, now)) return;
		const carried = carriedIdentity(binding, current?.approval_carry);
		console.error(`wf deliver: ${what} changed the implementation T2 approved (REVIEW.md worktree ${binding.contentSha ?? 'none'}, HEAD ${binding.headSha ?? 'none'}${carried ? `; carried by rebase to worktree ${carried.worktree}` : ''}; now worktree ${now.worktree}, HEAD ${now.head}) — the approval no longer covers it. Commit or revert the change, re-run \`wf check\`, and re-run \`wf review <round>\` + T2`);
		process.exit(2);
	};
	// Another round's approval record in this worktree or branch is refused as that, before T2's
	// identity reads it as a changed tree (foreign-paperwork.ts, 2026-11-19). A base that does not
	// resolve is refused below.
	const roundBase = resolveRoundBase(toplevel, state).base;
	const foreign = roundBase ? foreignApprovalGap(toplevel, folder, roundBase) : null;
	if (foreign) {
		console.error(`wf deliver: ${foreign}`);
		process.exit(2);
	}
	const t2 = t2Gap(state, reviewText, identityNow(), { inT3Session: Boolean(seams.subagentRound) });
	if (t2) {
		console.error(`wf deliver: ${t2}`);
		process.exit(2);
	}
	// The PR carries the assessment: it must be the completed final assessment, with a verdict.
	const assessmentFile = join(toplevel, folder, ASSESSMENT_FILE);
	const assessmentText = existsSync(assessmentFile) ? readFileSync(assessmentFile, 'utf8') : null;
	const vGap = assessmentGap(assessmentText);
	if (vGap) {
		console.error(`wf deliver: ${vGap}`);
		process.exit(2);
	}
	const agreementText = readFileSync(agreementFile, 'utf8');
	// The GitHub repository this delivery addresses: origin's own identity, from origin's configured
	// urls and pushurls, and the push urls git resolves those to. gh without --repo asks whatever
	// repository it infers from this folder, so a second remote or a fork could receive the branch or
	// answer about another project's PR; every lookup, create, edit and merge is pinned to this one
	// (issue 108). A push destination deliver cannot prove is the same repository refuses before any
	// mutation: it is unknown, not a default. A rewrite to a non-GitHub transport is trusted, not
	// proven (deliver cannot read it), so this is not a universal proof of where the push lands.
	const target = originTarget(gitConfigAll(toplevel, 'remote.origin.url'), gitConfigAll(toplevel, 'remote.origin.pushurl'), gitPushUrls(toplevel));
	if (target.kind === 'refuse') {
		console.error(`wf deliver: ${target.why}; nothing was changed`);
		process.exit(2);
	}
	const repo = target.repo;
	const repoName = `${repo.owner}/${repo.name}`;
	// What the remote already did for this branch (issue 108), read before any push: a retry after a
	// completed merge must not push the deleted branch back or merge again, and a gh that cannot be
	// asked must not be read as "no PR". The query is pinned to this repository, branch and base, and
	// the response's head, base and repository are checked against them, so a same-named branch from a
	// fork or a PR against another base or repository is not taken for this delivery's.
	const resume = deliveryResume(
		prLookup(seams.gh(['pr', 'list', '--repo', repoName, '--head', branch, '--base', prBaseOf(state?.base), '--state', 'all', '--json', 'url,state,headRefOid,headRefName,baseRefName,isCrossRepository,mergeable,baseRefOid'], toplevel), { headRefName: branch, baseRefName: prBaseOf(state?.base), repo }),
		head,
	);
	if (resume.do === 'refuse') {
		console.error(`wf deliver: ${resume.why}`);
		process.exit(2);
	}
	if (resume.do === 'finish') {
		await finishDelivery({ toplevel, state, folder, ids: state?.ids ?? [id], url: resume.url, head, because: 'was already merged' });
		return;
	}
	// The round's own base, not the project's base branch (O3, 2026-10-10): a round started with
	// `wf new --base main` in a project whose base branch is dev has a resolving state.base and may have
	// no origin/dev. Resolve it here, before the last check and the push, so an unresolvable base
	// refuses before anything leaves the machine; the commit list after the push reuses this resolved
	// commit rather than asking git for origin/<project baseBranch> — which failed after the push and
	// left the round stuck with a pushed branch and no PR.
	const { ref: baseRef, base: resolvedBase } = resolveRoundBase(toplevel, state);
	let base = resolvedBase;
	if (!base) {
		console.error(`wf deliver: the round's base \`${baseRef}\` does not resolve — fetch it, or start the round with \`wf new --base <ref>\``);
		process.exit(2);
	}
	// The project's protected oracle files (a mechanical rule, independent of any command): a fix/ or
	// feat/ branch must not carry them. A base the guard cannot resolve fails closed with one line.
	let protectedGap: string | null;
	try {
		protectedGap = protectedFilesGap(toplevel, baseRef);
	} catch (error) {
		protectedGap = error instanceof Error ? error.message : String(error);
	}
	if (protectedGap) {
		console.error(`wf deliver: ${protectedGap}`);
		process.exit(2);
	}
	// What else the project holds delivery for (JewelryX: its flow canaries, run by `wf canaries`), before
	// anything is committed or pushed.
	const projectGap = await deliverGap({ toplevel, folder, baseRef });
	if (projectGap) {
		console.error(`wf deliver: ${projectGap}`);
		process.exit(2);
	}

	// With a records repository (records.ts) the round folder is not the product's: a branch that touches
	// it is refused, as the project's CI refuses it, and the record is published there below.
	const records = recordsRepo();
	if (records) {
		const touched = roundsFolderGap(toplevel, base);
		if (touched) {
			console.error(`wf deliver: ${touched}`);
			process.exit(2);
		}
		const foreignInMount = isMounted(toplevel) ? foreignMountChanges(toplevel, folder) : `${roundsDir}/ is not the records mount here, so the round's record cannot be published; run \`wf records\` in this worktree (it takes the folder in), then wf deliver again`;
		if (foreignInMount) {
			console.error(`wf deliver: ${foreignInMount}; nothing was published`);
			process.exit(2);
		}
	}
	// Raw evidence this branch already commits is refused before a first publication: wf commits only
	// the round's record, and the PR would carry the rest into the base's history (2026-12-06). An open
	// PR, published by an older deliver that committed the whole folder, goes on with a note.
	const evidenceGap = records ? null : committedEvidenceGap(toplevel, folder, base, resume.do === 'resume');
	if (evidenceGap) {
		console.error(`wf deliver: ${evidenceGap.text}`);
		if (evidenceGap.refuse) process.exit(2);
	}

	// The round folder's record ships with the PR: the files the project calls record
	// (roundRecordFile: JewelryX's .md files, seals and repro sources). The rest of the folder is raw
	// evidence (run logs, captures, dumps, videos): it stays uncommitted in the worktree, and reap keeps a
	// copy. Committing the whole folder put 127 MB on dev for 446 rounds, 13.5% of it record (2026-12-06).
	// REVIEW.md and the tracker note are the round's own paperwork, read by nobody after it: they stay
	// uncommitted, and reap keeps them in ~/.cache/wf-reaped (Shay, 2026-09-27). A checkpoint review
	// (CHECKPOINT-REVIEW.md) is the same paperwork, and repro/.auth holds a live login.
	requireApprovedContent('before the round-folder commit');
	const recordPublished = records ? publishRoundRecord({ toplevel, folder, notePath, records, id, ids: state?.ids, branch, base }) : null;
	const record = records ? [] : roundRecordChanges(execFileSync('git', ['-C', toplevel, 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', folder], { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 }), folder);
	if (record.length) {
		// The paths go on stdin as literal pathspecs: a round folder named `r[1]` must not glob its sibling
		// `r1`, and a round's record can run past Windows' 32K command line. Pathspec, not a bare commit: a
		// product file staged for another purpose is not swept into the round-folder commit and pushed under
		// an approval that never covered it (#106 review).
		const input = record.map((path) => `:(literal)${path}\0`).join('');
		const fromStdin = ['--pathspec-from-file=-', '--pathspec-file-nul'];
		execFileSync('git', ['-C', toplevel, 'add', '-A', ...fromStdin], { input });
		execFileSync('git', ['-C', toplevel, 'commit', '-q', '-m', roundFolderSubject({ id, ids: state?.ids }), ...fromStdin], { input });
	}
	requireApprovedContent('the round-folder commit');
	// Never ship a branch behind its PR base (base-freshness.ts: #662 merged 31 minutes behind a dev
	// that had #657, 2026-11-02). Every publication, the open PR's repair too: a stale repair merges the
	// same way. A fetch that fails refuses — freshness unproven. A moved base is rebased onto here so the
	// pre-push hook checks the tree that will merge; only an identical patch keeps T2's approval.
	const freshness = freshenBase({ toplevel, baseBranch: prBaseOf(state?.base), branch, folder, notePath, bound: binding, previous: readState(toplevel)?.approval_carry });
	if (freshness.kind === 'refused') {
		console.error(`wf deliver: ${freshness.why}`);
		process.exit(2);
	}
	if (freshness.kind === 'carried') {
		const { carry } = freshness;
		writeState(toplevel, () => ({ approval_carry: carry }));
		console.log(freshness.line);
		requireApprovedContent('the rebase onto the moved base');
		base = freshness.tip;
	}
	// gh pr create cannot push without a terminal; push first (BJEW-603, the first real deliver). After a
	// rebase the remote branch, if any, is this round's own earlier push (freshenBase checked): replace
	// it, but only if it is still there as seen.
	const pushEvent = `wf:push-hook:${headSha(toplevel)}:${randomUUID()}`;
	const lease = freshness.lease !== null ? [`--force-with-lease=refs/heads/${branch}:${freshness.lease}`] : [];
	const pushed = spawnSync('git', ['-C', toplevel, 'push', '-q', '-u', ...lease, 'origin', 'HEAD'], { encoding: 'utf8' });
	if (pushed.status !== 0) {
		const output = (pushed.stdout ?? '') + (pushed.stderr ?? '');
		console.error(`FAILED: git push\n${output}`.trimEnd());
		if (hookRefused(output)) {
			const text = refusedPushInstruction(output);
			const result = captureCorrection(toplevel, { kind: 'system', author: 'wf deliver pre-push hook', source: pushEvent, relay: null, text, scope: 'the approved round implementation', reason: 'The project pre-push hook refused delivery.' });
			console.error(result.kind === 'refused' ? result.reason : 'wf deliver: pre-push failure retained as a system correction; REVIEW.md is unchanged. Run wf next.');
		}
		process.exit(1);
	}
	requireApprovedContent('the push hook');

	const commitLines = git(toplevel, ['log', '--format=- %h %s', `${base}..HEAD`]).split('\n').filter(Boolean);
	if (!commitLines.length) {
		console.error(`wf deliver: no commits since ${baseRef} — nothing to deliver`);
		process.exit(1);
	}
	const body = join(tmpdir(), `wf-pr-${Date.now()}.md`);
	// The assessment is the read-only final assessment (#113); first thing T2 reads.
	const assessment = existsSync(assessmentFile) ? readFileSync(assessmentFile, 'utf8') : '';
	const ticketPath = join(toplevel, folder, TICKET_FILE);
	const ticket = existsSync(ticketPath) ? readFileSync(ticketPath, 'utf8') : '';
	const rawBody = prBody({ ticketChanges: state?.ticket_changes, ticket, agreement: agreementText, commitLines, assessment, agreementPath: `${folder}/${agreementPath(toplevel, state?.class ?? null, folder).split(/[\\/]/).pop()}`, folder, ...(recordPublished ? { record: prRecordLine(recordPublished.records, recordPublished.sha, recordPublished.slug) } : {}) });
	const images = localImageAttachments(evidenceLinkNote(rawBody, toplevel, folder), toplevel, folder);
	const attachArgs = images.attach.slice(0, GH_ATTACH_LIMIT).flatMap((a) => ['--attach', a]);
	writeFileSync(body, images.body);
	const title = prTitle({ ticket, agreement: agreementText, commitLines });
	// An open PR is this delivery's own: edit its body, never create a second one (issue 108).
	const url = resume.do === 'resume' ? resume.url : null;
	requireApprovedContent('before PR create/edit');
	const pr = url
		? seams.gh(['pr', 'edit', url, '--body-file', body, ...attachArgs], toplevel)
		: seams.gh(['pr', 'create', '--repo', repoName, '--base', prBaseOf(state?.base), '--title', title, '--body-file', body, ...attachArgs], toplevel);
	if (pr.status !== 0) {
		console.error(`FAILED: gh pr ${url ? 'edit' : 'create'}\n${(pr.stdout ?? '') + (pr.stderr ?? '')}`.trimEnd());
		process.exit(1);
	}
	const prUrl = url ?? pr.stdout.trim().split('\n').at(-1) ?? '';
	// The PR the rest of deliver acts on must be in the repository origin names: a create that answers
	// with another repository's URL would otherwise be edited and merged here (issue 108).
	const prRepo = prUrl ? githubPrRepo(prUrl) : null;
	if (!prUrl || !prRepo || !sameRepo(prRepo, repo)) {
		console.error(`FAILED: gh answered PR url ${JSON.stringify(prUrl)}, which is not a pull request in ${repoName}`);
		process.exit(1);
	}
	const attachFailed = attachRemaining(prUrl, images.attach.slice(GH_ATTACH_LIMIT), body, toplevel, seams.gh);
	if (attachFailed) {
		console.error(`FAILED: uploading the UI evidence images past the first ${GH_ATTACH_LIMIT}: ${attachFailed}\nThe PR exists; run wf deliver again to edit it.`);
		process.exit(1);
	}
	// The paperwork commit above moved HEAD since the pre-push lookup, and a create or an OPEN PR can
	// record a different head than the branch now has (a force-push, or a stale PR answer). Read the PR
	// again at the commit the branch now carries, and refuse unless it is an open PR for this url whose
	// head is that commit before recording the open PR handoff.
	const headNow = headSha(toplevel);
	const fresh = prLookup(
		seams.gh(['pr', 'list', '--repo', repoName, '--head', branch, '--base', prBaseOf(state?.base), '--state', 'all', '--json', 'url,state,headRefOid,headRefName,baseRefName,isCrossRepository,mergeable,baseRefOid'], toplevel),
		{ headRefName: branch, baseRefName: prBaseOf(state?.base), repo },
	);
	if (fresh.kind === 'unknown') {
		console.error(`wf deliver: the remote could not be asked about PR ${prUrl} before the PR handoff (${fresh.why}); nothing was merged`);
		process.exit(1);
	}
	// A concurrent actor merged this exact commit: finish, as the pre-push lookup would have.
	if (fresh.kind === 'found' && fresh.state === 'MERGED' && fresh.headRefOid === headNow && fresh.url === prUrl) {
		await finishDelivery({ toplevel, state, folder, ids: state?.ids ?? [id], url: fresh.url, head: headNow, because: 'was already merged' });
		return;
	}
	if (fresh.kind !== 'found' || fresh.state !== 'OPEN' || fresh.url !== prUrl) {
		console.error(`wf deliver: PR ${prUrl} is no longer an open PR for ${branch} (${fresh.kind === 'found' ? fresh.state : fresh.kind}); nothing was merged`);
		process.exit(1);
	}
	if (fresh.headRefOid !== headNow) {
		console.error(`wf deliver: PR ${prUrl} is open at ${(fresh.headRefOid ?? 'no commit').slice(0, 12)}, but HEAD is ${headNow.slice(0, 12)} — it is not the commit this round pushed; nothing was merged`);
		process.exit(1);
	}
	// T2 publishes the approved PR; merging remains a separate human action.
	requireApprovedContent('the PR handoff');
	if (headSha(toplevel) !== headNow) {
		console.error('wf deliver: HEAD moved after the PR lookup; retry delivery');
		process.exit(1);
	}
	await finishDelivery({ toplevel, state, folder, ids: state?.ids ?? [id], url: prUrl, head: headNow, because: 'opened', open: true });
	if (fresh.mergeability?.kind !== 'mergeable') {
		const observed = await reconcilePublishedDelivery(toplevel);
		if (observed.kind === 'refused') { console.error(`wf deliver: ${observed.why}`); process.exitCode = 2; }
		else if (outstandingCorrections(readState(toplevel)).length) console.log('wf deliver: published conflict retained as a system correction; run wf next for scoped repair.');
	}
}

if (process.argv[1]?.endsWith('deliver.ts')) await runDeliver();
