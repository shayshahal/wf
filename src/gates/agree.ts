#!/usr/bin/env node
// agree.ts — wf agree <round> — T1: annotate the round agreement's agreed material (a markdown extract), fold →
// AGREEMENT-REVIEW.md. This is where the old `wf design` / SPEC.md T1 went (#110): the agreement is
// the one document T1 decides on, and T1 joins the build rather than gating a separate spec.
//
// Class B/C: the page renders `## Observed` + `## Agreed` — the agreed material whose sha T1 binds.
// Class A: the ticket's `## Intent`. Each block of the page carries its agreement line, so a comment
// folds onto the line it was made on. The sha in AGREEMENT-REVIEW.md is over the agreed material
// (agreement.ts), never the mutable `## Verification` working detail.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { refuseCaller } from '../refusal.ts';
import { openInEditor, opensWindows } from '../worktrees/editor.ts';
import { resolveWorktree } from '../worktrees/worktree.ts';
import { roundWorkspaceGap } from '../worktrees/session-workspace.ts';
import { agreementApprovalBinding, appendDatedSection, devUrlsFor, foldFeedbackLine, readVerdict, renderHeader, renderSkeleton, VERDICTS } from './review-format.ts';
import { agreementGap, agreementPath, agreementSha, AGREEMENT_REVIEW_FILE, consequential, concisenessGap, notAskedFor, notAskedForGap, section, t2WalkRecipeGap } from '../round/agreement.ts';
import { seams } from '../seams.ts';
import { readState, roundFile, writeState } from '../round/state.ts';
import type { Question, State } from '../round/state.ts';
import { runStep } from '../round/step.ts';
import { addQuestion } from '../round/ask.ts';
import { askEnvelope, refreshT1, syncAndShow } from '../round/inbox.ts';
import type { QuestionInbox } from '../seams.ts';
import { closeT1, isT1, short, t1Body, t1QuestionText, t1ShaOf, t1Source, t1State, t1Thread } from './agree-inbox.ts';

// The agreed material as one markdown section for the page: Observed + Agreed for a consequential
// round, Intent for an ordinary one.
export function agreedSection(text: string, klass: string | null): string {
	const body = text.replace(/\r\n/g, '\n');
	if (consequential(klass as 'A' | 'B' | 'C' | null)) {
		return [`## Observed`, (section(body, 'Observed') ?? '').trimEnd(), '', `## Agreed`, (section(body, 'Agreed') ?? '').trimEnd()].join('\n').trimEnd();
	}
	return `## Intent\n${(section(body, 'Intent') ?? '').trimEnd()}`;
}

// The 0-based line the agreed material starts at in the agreement: the page renders an extract, so
// every block needs the agreement's own line numbers.
export function agreedOffset(text: string, klass: string | null): number {
	const heading = consequential(klass as 'A' | 'B' | 'C' | null) ? '## Observed' : '## Intent';
	return Math.max(0, text.replace(/\r\n/g, '\n').split('\n').findIndex((l) => l.trimEnd() === heading));
}

/** Prepare T1, or record the person's explicit verdict against the material already shown. */
export async function runAgree(argv: string[]): Promise<void> {
	const usage = (): never => {
		console.error('usage: wf agree <round> [--verdict approved|changes-requested|dismissed --sha <agreement-sha> --note "<the person’s words>"]');
		return refuseCaller();
	};
	const [round, ...args] = argv;
	if (!round || round.startsWith('-')) usage();
	const flags = new Map<string, string>();
	for (let i = 0; i < args.length; i += 2) {
		const key = args[i], value = args[i + 1];
		if (!['--verdict', '--sha', '--note'].includes(key) || flags.has(key) || !value || value.startsWith('--')) usage();
		flags.set(key, value);
	}
	const verdict = flags.get('--verdict');
	const expectedSha = flags.get('--sha');
	const note = flags.get('--note')?.replace(/\s+/g, ' ').trim();
	if (args.length && (flags.size !== 3 || !VERDICTS.includes(verdict ?? '') || !expectedSha || !note)) usage();
	const { path: worktree } = resolveWorktree(round);
	const workspaceGap = await roundWorkspaceGap(worktree);
	if (workspaceGap) {
		console.error(`wf agree: ${workspaceGap}`);
		process.exit(2);
	}
	const state = readState(worktree);
	const klass = state?.class ?? 'A';
	const agreement = agreementPath(worktree, klass, state?.folder ?? null);
	if (!existsSync(agreement)) {
		console.error(`no ${agreement} yet — the working session writes it`);
		process.exit(2);
	}
	const text = readFileSync(agreement, 'utf8');
	const gap = agreementGap(text, klass, round) ?? (consequential(klass) ? notAskedForGap(text) ?? concisenessGap(text) : t2WalkRecipeGap(text));
	if (gap) {
		console.error(`wf agree: ${gap} — finish the agreement before T1`);
		process.exit(2);
	}
	const sha = agreementSha(worktree, klass, state?.folder ?? null);
	if (!sha) {
		console.error(`wf agree: no agreed material in ${agreement}`);
		process.exit(2);
	}
	const header = () => renderHeader({ round, klass, agreementSha: sha, urls: devUrlsFor(worktree) });
	const file = roundFile(worktree, AGREEMENT_REVIEW_FILE);
	if (verdict) {
		if (expectedSha !== sha) {
			console.error('wf agree: agreement sha changed — show the current material and obtain the person’s verdict again');
			process.exit(2);
		}
		if (!existsSync(file) || agreementApprovalBinding(readFileSync(file, 'utf8')).agreementSha !== sha) {
			console.error(`wf agree: no prepared review for this material — run wf agree ${round}, then show it to the person`);
			process.exit(2);
		}
	}
	const previous = process.cwd();
	process.chdir(worktree);
	try {
		await runStep(['agree', '--waiting-on', 'user', '--round', round]);
	} finally {
		process.chdir(previous);
	}
	if (verdict) {
		// Newlines in quoted feedback cannot inject a review header or a second verdict.
		appendDatedSection(file, `${header()}note — ${note}\nverdict: ${verdict}`);
		// The person ruled outside the Inbox: a T1 still open there is answered by this record.
		writeState(worktree, (s) => closeOpenT1(s, sha, `${verdict} (wf agree --verdict: ${note})`));
		console.log(`wf agree: recorded ${verdict} for agreement-sha ${sha} in ${file}`);
		return;
	}
	mkdirSync(join(worktree, '.wf'), { recursive: true });
	const material = agreedSection(text, klass);
	const toAnnotate = join(worktree, '.wf', 'AGREEMENT-T1.md');
	writeFileSync(toAnnotate, `${material}\n<!-- extracted from ${agreement.split(/[\\/]/).pop()} § the agreed material: what T1 decides. The rest of the agreement is working detail. Annotate here -->\n`);
	console.log(`agreement: ${toAnnotate}`);
	// JX-1367 (2026-10-18): an addition no source asked for was approved unseen inside `## Agreed`.
	// Name each one where the person reads first, so T1 decides it on its own.
	const unasked = consequential(klass) ? notAskedFor(text) : [];
	if (unasked.length) console.log([`not asked for — decide each at T1:`, ...unasked.map((item) => `  - ${item}`)].join('\n'));
	// The Inbox takes precedence, as T2's inbox review does (review.ts): the person sees T1 wherever the
	// round runs. `WF_NO_OPEN=1` keeps T1 in the session (the person is in the chat).
	if (seams.inbox && process.env.WF_NO_OPEN !== '1') {
		if (!existsSync(file) || agreementApprovalBinding(readFileSync(file, 'utf8')).agreementSha !== sha) {
			appendDatedSection(file, renderSkeleton({ round, klass, agreementSha: sha, urls: devUrlsFor(worktree) }));
		}
		return sendT1(seams.inbox, { worktree, round, sha, file, agreement: agreement.split(/[\\/]/).pop() ?? 'AGREEMENT.md', extract: toAnnotate, unasked });
	}
	if (seams.presentation) {
		// Native tools belong to the calling session. Prepare the bound record without inventing a verdict.
		appendDatedSection(file, renderSkeleton({ round, klass, agreementSha: sha, urls: devUrlsFor(worktree) }));
		console.log(seams.presentation.guidance);
		console.log(seams.presentation.reviewHandoff({ kind: 'agreement', worktree, document: toAnnotate, pages: [], reviewFile: file }));
		return;
	}
	// WF_NO_OPEN=1 keeps the external page shut too, as for T2 (review.ts): the person rules in the chat.
	if (seams.reviewUI?.available() && process.env.WF_NO_OPEN !== '1') {
		const line = seams.reviewUI.annotate({ worktree, file: toAnnotate, since: new Date().toISOString() });
		const feedback = line ? foldFeedbackLine(line) : 'verdict: dismissed';
		appendDatedSection(file, `${header()}${feedback}`);
		console.log(`wrote ${file}`);
		if (readVerdict(feedback) === 'dismissed') {
			console.log(`wf agree: review dismissed — no approval was recorded. Ask the person for their verdict, then record only what they actually said:\n  wf agree ${round} --verdict <approved|changes-requested|dismissed> --sha ${sha} --note "<the person’s words>"`);
		}
		return;
	}
	if (!existsSync(file) || agreementApprovalBinding(readFileSync(file, 'utf8')).agreementSha !== sha) {
		appendDatedSection(file, renderSkeleton({ round, klass, agreementSha: sha, urls: devUrlsFor(worktree) }));
	}
	console.log(`record the person's actual verdict:\n  wf agree ${round} --verdict <approved|changes-requested|dismissed> --sha ${sha} --note "<the person’s words>"`);
	if (!opensWindows()) {
		console.log(`to annotate: ${toAnnotate}
review file: ${file}
  Show the person this section using the available UI; write into the review file a \`note —\` line with what you showed them, verbatim, then their comments and the verdict they actually gave`);
		return;
	}
	if (!openInEditor([worktree, toAnnotate])) console.log(`fallback: no editor found — annotate by hand:\n  worktree: ${worktree}\n  agreement: ${toAnnotate}\n  review file: ${file}`);
	else console.log(`skeleton at ${file} — fill the comments + verdict: line`);
}

// Pure: the state with every open T1 question closed by a verdict recorded outside the Inbox: the one
// sent for this material is answered, one sent for other material is superseded.
export function closeOpenT1(state: State, sha: string, answer: string, now = new Date().toISOString()): State {
	let next: State = state;
	for (const q of (state.questions ?? []).filter(isT1)) {
		next = { ...next, ...closeT1(next, q.n, t1ShaOf(q) === sha ? { answer } : { withdrawn: `superseded: T1 recorded for agreement-sha ${short(sha)}` }, now) };
	}
	return next;
}

/**
 * Pure: the state with T1 asked for the agreed material `sha`, and the question. An open T1 for the
 * same material is reused (`reused`): a retried `wf agree` never asks twice, and sends one that is not
 * sent yet again under its key. Every other open T1 (older material, or a reply that picked neither
 * choice) is withdrawn as superseded, and the new message lands in the thread of the last one sent and
 * closes its card (`supersedes`), so the person never answers material that is gone.
 */
export function askT1(state: State, worktree: string, o: { sha: string; round: string; agreement: string; material: string; unasked: readonly string[] }, now = new Date().toISOString()): { state: State; question: Question; reused: boolean } {
	const open = (state.questions ?? []).filter(isT1);
	const same = open.find((q) => t1ShaOf(q) === o.sha && t1State(q, o.sha).kind !== 'no-verdict');
	if (same) return { state, question: same, reused: true };
	let next: State = state;
	for (const q of open) next = { ...next, ...closeT1(next, q.n, { withdrawn: `superseded: T1 asked again for agreement-sha ${short(o.sha)}` }, now) };
	const replaced = open.filter((q) => q.inbox).at(-1) ?? null;
	const added = addQuestion(next, { to: 'user', text: t1QuestionText(o.sha), source: t1Source(o.sha) }, now);
	const asked = added.questions.at(-1)!;
	const body = t1Body({ round: o.round, agreement: o.agreement, sha: o.sha, material: o.material, unasked: o.unasked, replaces: replaced ? t1ShaOf(replaced) : null });
	const envelope = askEnvelope(worktree, asked, { body, subject: `T1: ${o.round}`, ...(replaced?.inbox ? { replyTo: replaced.inbox.ref } : { thread: t1Thread(o.round) }), attachments: [o.material] });
	const question: Question = { ...asked, inbox_message: replaced?.inbox ? { ...envelope, supersedes: [replaced.inbox.ref] } : envelope };
	return { state: { ...added, questions: [...added.questions.slice(0, -1), question] }, question, reused: false };
}

// T1 in the person's Inbox: record the question, send it, and say where it is. A reply already in is
// read first, and may be T1's verdict.
async function sendT1(inbox: QuestionInbox, o: { worktree: string; round: string; sha: string; file: string; agreement: string; extract: string; unasked: readonly string[] }): Promise<void> {
	const { worktree, round, sha, file } = o;
	const read = await refreshT1(worktree, inbox);
	for (const error of read.errors) console.error(error);
	for (const folded of read.folded) console.log(folded.line);
	const decided = read.folded.find((f) => f.sha === sha);
	if (decided) {
		console.log(`T1 is decided: ${decided.verdict}. Run wf next.`);
		return;
	}
	// The material as sent, under its own sha: the attachment of a retried send is the same file.
	const dir = join(worktree, '.wf', 't1', short(sha));
	mkdirSync(dir, { recursive: true });
	const material = join(dir, 'AGREEMENT-T1.md');
	copyFileSync(o.extract, material);
	const asked = { question: null as Question | null, reused: false };
	writeState(worktree, (s) => {
		const result = askT1(s, worktree, { sha, round, agreement: o.agreement, material, unasked: o.unasked });
		Object.assign(asked, result);
		return result.state;
	});
	const q = asked.question as Question;
	if (q.inbox) {
		console.log(`T1 is already in the person's Inbox (q${q.n}, agreement-sha ${short(sha)}): ${q.inbox.url}\nTheir Approve or Changes requested is recorded when wf next or wf inbox reads their reply.`);
		return;
	}
	console.log(`T1 → the person's Inbox as q${q.n} (agreement-sha ${short(sha)})`);
	await syncAndShow(worktree, inbox, { asked: q.n });
	const sent = readState(worktree)?.questions?.find((x) => x.n === q.n)?.inbox;
	if (sent) console.log(`T1 sent to the person's Inbox: ${sent.url}\nTheir Approve or Changes requested comes back as their reply: wf next (or wf inbox) records it in ${file} as their verdict. Do not record T1 yourself, and do not show it again in the chat.`);
}
