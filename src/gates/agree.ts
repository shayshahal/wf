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
import { agreementGap, agreementPath, agreementSha, AGREEMENT_REVIEW_FILE, consequential, concisenessGap, decisions, notAskedFor, notAskedForGap, section, t2WalkRecipeGap } from '../round/agreement.ts';
import { seams } from '../seams.ts';
import { readState, roundFile, writeState } from '../round/state.ts';
import type { Question, State } from '../round/state.ts';
import { runStep } from '../round/step.ts';
import { addQuestion } from '../round/ask.ts';
import { askEnvelope, inboxFailureLine, refreshT1, sendInDoubt, sendNote, syncAndShow, syncInbox, t1FailureLine } from '../round/inbox.ts';
import type { QuestionInbox } from '../seams.ts';
import { closeT1, isT1, short, t1Body, t1QuestionText, t1ShaOf, t1Source, t1State, t1Thread, t1Verdict } from './agree-inbox.ts';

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
		// The person may have answered a T1 card since it was last read: their pick is recorded first, and a
		// verdict written here never lands over it (#review F1: Changes requested on sha A, then the material
		// edited to B and `--verdict approved --sha B`, and their words never reached AGREEMENT-REVIEW.md).
		if (seams.inbox) {
			const read = await refreshT1(worktree, seams.inbox);
			for (const error of read.errors) console.error(error);
			for (const folded of read.folded) console.log(folded.line);
			if (read.folded.length) {
				console.error(`wf agree: the person's reply to T1 was just recorded (above): read it in ${file}, then follow wf next. Nothing else was recorded`);
				process.exit(2);
			}
		}
		// As T2 (review.ts --done): a T1 in the Inbox gets its verdict from the person's reply there.
		const t1Gap = t1VerdictGap(readState(worktree) ?? {}, sha, round);
		if (t1Gap) {
			console.error(`wf agree: ${t1Gap}`);
			process.exit(2);
		}
	}
	const inbox = seams.inbox && process.env.WF_NO_OPEN !== '1' ? seams.inbox : null;
	if (!verdict && inbox) {
		// A reply already in is read first: it may be T1's verdict. An approval of this very material is
		// final: a second `wf agree` sends nothing and leaves the step alone (#review of feat/t1-inbox: it
		// sent a new T1 and moved the round back to agree).
		const read = await refreshT1(worktree, inbox);
		for (const error of read.errors) console.error(error);
		for (const folded of read.folded) console.log(folded.line);
		const binding = existsSync(file) ? agreementApprovalBinding(readFileSync(file, 'utf8')) : null;
		if (binding?.agreementSha === sha && binding.verdict === 'approved') {
			console.log(`T1 is approved for this agreed material (agreement-sha ${short(sha)}, ${file}): nothing sent. Run wf next.`);
			return;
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
		// The person ruled outside the Inbox: a T1 still open there is answered by this record, and its card
		// is closed, so the person is not left with a question nobody reads.
		// A card that could not be closed keeps its question open, so `wf next` says so and the same
		// command closes it on a retry.
		console.log(`wf agree: recorded ${verdict} for agreement-sha ${sha} in ${file}`);
		const sentCards = (readState(worktree)?.questions ?? []).filter((q) => isT1(q) && q.inbox).map((q) => q.inbox!.ref);
		const stillOpen = await closeT1Cards(worktree, sentCards, `T1 for \`${round}\` is recorded outside the Inbox: ${verdict}, for agreement-sha \`${short(sha)}\` ("${note}"). This T1 no longer waits on you.`);
		writeState(worktree, (s) => closeOpenT1(s, sha, `${verdict} (wf agree --verdict: ${note})`, undefined, stillOpen));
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
	if (inbox) {
		if (!existsSync(file) || agreementApprovalBinding(readFileSync(file, 'utf8')).agreementSha !== sha) {
			appendDatedSection(file, renderSkeleton({ round, klass, agreementSha: sha, urls: devUrlsFor(worktree) }));
		}
		return sendT1(inbox, { worktree, round, sha, file, agreement: agreement.split(/[\\/]/).pop() ?? 'AGREEMENT.md', extract: toAnnotate, unasked, decisions: consequential(klass) ? decisions(text) : [] });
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
// `keep`: the Inbox refs of cards that could not be closed; their questions stay open.
export function closeOpenT1(state: State, sha: string, answer: string, now = new Date().toISOString(), keep: readonly string[] = []): State {
	let next: State = state;
	for (const q of (state.questions ?? []).filter((x) => isT1(x) && !(x.inbox && keep.includes(x.inbox.ref)))) {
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
export function askT1(state: State, worktree: string, o: { sha: string; round: string; agreement: string; material: string; unasked: readonly string[]; decisions?: readonly string[] }, now = new Date().toISOString()): { state: State; question: Question; reused: boolean } {
	const open = (state.questions ?? []).filter(isT1);
	const same = open.find((q) => t1ShaOf(q) === o.sha && t1State(q, o.sha).kind !== 'no-verdict');
	if (same) return { state, question: same, reused: true };
	let next: State = state;
	for (const q of open) next = { ...next, ...closeT1(next, q.n, { withdrawn: `superseded: T1 asked again for agreement-sha ${short(o.sha)}` }, now) };
	const sentCards = open.filter((q) => q.inbox);
	const replaced = sentCards.at(-1) ?? null;
	const added = addQuestion(next, { to: 'user', text: t1QuestionText(o.sha), source: t1Source(o.sha) }, now);
	const asked = added.questions.at(-1)!;
	const body = t1Body({ round: o.round, agreement: o.agreement, sha: o.sha, material: o.material, unasked: o.unasked, decisions: o.decisions, replaces: replaced ? t1ShaOf(replaced) : null });
	const envelope = askEnvelope(worktree, asked, { body, subject: `T1: ${o.round}`, ...(replaced?.inbox ? { replyTo: replaced.inbox.ref } : { thread: t1Thread(o.round) }), attachments: [o.material] });
	const question: Question = { ...asked, inbox_message: replaced?.inbox ? { ...envelope, supersedes: sentCards.map((q) => q.inbox!.ref) } : envelope };
	return { state: { ...added, questions: [...added.questions.slice(0, -1), question] }, question, reused: false };
}

// T1 in the person's Inbox: record the question, send it, and say where it is. A reply already in is
// read first, and may be T1's verdict.
async function sendT1(inbox: QuestionInbox, o: { worktree: string; round: string; sha: string; file: string; agreement: string; extract: string; unasked: readonly string[]; decisions: readonly string[] }): Promise<void> {
	const { worktree, round, sha, file } = o;
	// A T1 this send replaces whose last send ended without an answer may be in the Inbox with no ref to
	// close its card by. Retry it first: under its key the Inbox answers with the message if it landed (and
	// it is then superseded below), or posts it once. Still unknown: nothing is replaced.
	const replacedInDoubt = () => (readState(worktree)?.questions ?? []).filter((q) => isT1(q) && !(t1ShaOf(q) === sha && t1State(q, sha).kind !== 'no-verdict') && sendInDoubt(q));
	if (replacedInDoubt().length) {
		const retried = await syncInbox(worktree, inbox);
		for (const notice of retried.notices) console.error(notice);
		const after = readState(worktree)?.questions ?? [];
		for (const f of retried.failures) console.error(after.some((q) => q.n === f.n && isT1(q)) ? t1FailureLine(f, `wf agree ${round}`) : inboxFailureLine(f));
		const left = replacedInDoubt();
		if (left.length) {
			console.error(`wf agree: ${left.map((q) => sendInDoubt(q)).join('; ')}. A new T1 would leave that card open: retry wf agree ${round} when the Inbox answers`);
			process.exit(2);
		}
	}
	// The material as sent, under its own sha: the attachment of a retried send is the same file.
	const dir = join(worktree, '.wf', 't1', short(sha));
	mkdirSync(dir, { recursive: true });
	const material = join(dir, 'AGREEMENT-T1.md');
	copyFileSync(o.extract, material);
	const asked = { question: null as Question | null, reused: false };
	writeState(worktree, (s) => {
		const result = askT1(s, worktree, { sha, round, agreement: o.agreement, material, unasked: o.unasked, decisions: o.decisions });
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

/**
 * Pure: why `wf agree --verdict` cannot record T1 for `sha`, or null. A T1 sent to the Inbox gets its
 * verdict from the person's reply there, as T2's inbox review does (review.ts --done): while any sent T1
 * card waits, whatever material it was sent for, or while a reply carries a pick not recorded, a verdict
 * written here would be the agent's, not the person's (#review F2: editing one word and WF_NO_OPEN=1
 * got past a check of the current sha only). Allowed once no answer is coming: T1 was not sent (the send
 * failed), or the reply picked neither choice. A send in doubt may be in the Inbox: retried first.
 */
export function t1VerdictGap(state: State, sha: string, round: string): string | null {
	for (const q of (state.questions ?? []).filter(isT1)) {
		const sent = t1ShaOf(q);
		const forThis = sent === sha;
		const reply = q.inbox?.reply;
		const pick = t1Verdict(reply);
		if (q.inbox && !reply) {
			return forThis
				? `T1 (q${q.n}) is in the person's Inbox (${q.inbox.url}) and they have not answered: the verdict comes from their reply there, recorded by wf next or wf inbox. --verdict records a ruling given elsewhere only once no answer is coming there (T1 was not sent, or the reply picked neither choice)`
				: `T1 (q${q.n}), sent for agreement-sha ${short(sent)}, still waits in the person's Inbox (${q.inbox.url}). Let them answer it, or send the current material with wf agree ${round} (WF_NO_OPEN unset), which closes that card`;
		}
		if (pick) {
			return t1State(q, sha).kind === 'record'
				? `the person's reply to T1 (q${q.n}) carries their verdict (${pick}) and is not recorded yet: wf inbox records it`
				: `the person's reply to T1 (q${q.n}) approves the material sent for agreement-sha ${short(sent)}, not this one: send the current material with wf agree ${round} (WF_NO_OPEN unset)`;
		}
		const doubt = !q.inbox ? sendInDoubt(q) : null;
		if (doubt) return `${doubt}. Retry it unchanged with wf inbox (or wf agree ${round} with WF_NO_OPEN unset) until wf says it was sent or not; a verdict given elsewhere is recorded only then`;
	}
	return null;
}

// Close the Inbox cards of T1 questions the round no longer reads: one note into each card's thread that
// supersedes it. Best effort, said: the verdict is already recorded.
// Returns the refs whose card is still open.
async function closeT1Cards(worktree: string, refs: readonly string[], body: string): Promise<string[]> {
	if (!refs.length) return [];
	if (!seams.inbox) {
		console.error(`wf agree: T1's card stays open in the person's Inbox (${refs.join(', ')}): this wf entry has no Inbox. Run the same command with the entry that made the round to close it`);
		process.exitCode = 2;
		return [...refs];
	}
	const open: string[] = [];
	for (const ref of refs) {
		try {
			await sendNote(worktree, seams.inbox, { replyTo: ref, body, supersedes: [ref] });
			console.log(`closed T1's card in the person's Inbox (${ref})`);
		} catch (e) {
			console.error(`wf agree: T1's card ${ref} stays open in the person's Inbox: ${(e as Error).message}. Run the same command again to close it (a retry sends the note once)`);
			process.exitCode = 2;
			open.push(ref);
		}
	}
	return open;
}
