// agree-inbox.ts — T1 in the person's Inbox: the question `wf agree` sends, and the fold of the
// person's reply into AGREEMENT-REVIEW.md.
//
// Before this (2026-12-07), `wf agree` only prepared T1 and `wf next` said `wait user: T1 … wf agree`.
// A round running as a subagent "showed" the material in its own child thread, which the person never
// sees, and stopped: JX-1891 and JX-1892 sat at T1 until the orchestrator noticed. A round that sent T1
// with `wf ask` got the person's Approve back as a question answer, and its agent had to relay it by hand
// (`wf inbox`, `wf decide`, `wf agree --verdict`). Now `wf agree` sends one approval question, bound to the
// agreed material's sha, recorded in state like any `wf ask` question (state.questions, `source` below),
// and the person's picked choice on its card is folded as their verdict: what `wf agree --verdict` would
// record, from their own reply. As T2's inbox review (review.ts), an approval of material that has changed
// since the send is not recorded: the round sends T1 again for the current material.
import { existsSync, readFileSync } from 'node:fs';
import { currentBranch } from '../git-head.ts';
import { agreementSha, AGREEMENT_REVIEW_FILE } from '../round/agreement.ts';
import { readState, roundFile, sendInDoubt, writeState } from '../round/state.ts';
import type { Question, QuestionReply, State } from '../round/state.ts';
import { appendDatedSection, devUrlsFor, renderHeader } from './review-format.ts';

// The `source` of a T1 question names the record its answer goes to and the material it is bound to, as
// an assessment ruling's names its report (agreement.ts assessmentRulingSource).
export const T1_SOURCE = `${AGREEMENT_REVIEW_FILE}#agreement-sha:`;
export const t1Source = (sha: string) => `${T1_SOURCE}${sha}`;
/** The agreement sha a T1 question was sent for, or null when the question is not T1. */
export const t1ShaOf = (q: Pick<Question, 'source'>): string | null => (q.source?.startsWith(T1_SOURCE) ? q.source.slice(T1_SOURCE.length) || null : null);
export const isT1 = (q: Pick<Question, 'source'>) => t1ShaOf(q) !== null;
export const short = (sha: string | null) => sha?.slice(0, 12) ?? 'none';

// The card's two choices. Their labels are what comes back as the person's pick.
export const T1_APPROVE = 'Approve';
export const T1_CHANGES = 'Changes requested';
export type T1Verdict = 'approved' | 'changes-requested';

/** The record's text for a T1 question: what `wf status` and `wf next` show beside q<n>. */
export const t1QuestionText = (sha: string) => `T1: approve the agreed material of the agreement (agreement-sha ${short(sha)})`;
export const t1Thread = (round: string) => `wf agree ${round}`.slice(0, 120);

/**
 * Pure: the Inbox message `wf agree` sends. `material` is the extract the person decides on, attached
 * beside the message; `unasked` the additions no source asked for (JX-1367: each decided at T1 on its own);
 * `replaces` the sha of a T1 this one replaces, when the material changed after it was sent.
 */
export function t1Body(o: { round: string; agreement: string; sha: string; material: string; unasked: readonly string[]; replaces: string | null; decisions?: readonly string[] }): string {
	const decided = o.decisions ?? [];
	const name = o.material.split(/[\\/]/).pop();
	return [
		`T1 for \`${o.round}\`: the agreed material of its ${o.agreement} is attached as [${name}](${o.material.replace(/\\/g, '/')}). Comment on its lines there, or say it in your reply.`,
		...(o.replaces === null ? [] : ['', o.replaces === o.sha
			? `This asks T1 again: your reply to the earlier one picked neither ${T1_APPROVE} nor ${T1_CHANGES}.`
			: `This replaces the T1 sent for agreement-sha \`${short(o.replaces)}\`: the agreed material changed since.`]),
		...(decided.length ? ['', 'Decisions, biggest first:', ...decided.map((d, i) => `${i + 1}. ${d}`), '', `Read down until you disagree. A reply of the number and the letter of an alternative (\`2B\`) asks for changes: it keeps the decisions above it, takes alternative B for that one, and leaves the ones below it as unread.`] : []),
		...(o.unasked.length ? ['', 'Not asked for by any source — decide each one here:', ...o.unasked.map((item) => `- ${item}`)] : []),
		'',
		':::question',
		`Approve the agreed material of \`${o.round}\`?`,
		'',
		`${T1_APPROVE} lets the round build on exactly this material (agreement-sha \`${short(o.sha)}\`); a later change to it comes back to you. ${T1_CHANGES} sends it back to a fresh agreement with your words.`,
		'',
		`- [ ] ${T1_APPROVE}`,
		`- [ ] ${T1_CHANGES}`,
		'',
		'Stakes: what the round builds',
		'Stopped: the round builds only on an approved agreement',
		':::',
	].join('\n');
}

/** Pure: the verdict the person picked on the T1 card, from their reply, or null when they picked neither. */
export function t1Verdict(reply: QuestionReply | undefined): T1Verdict | null {
	const picked = reply?.answers?.find((a) => a.selected.length === 1)?.selected[0];
	if (picked === T1_APPROVE) return 'approved';
	if (picked === T1_CHANGES) return 'changes-requested';
	// A `2B` reply (t1Body) asks for changes. Only a card pick approves; words never do.
	const words = [...(reply?.answers ?? []).flatMap((a) => a.selected), reply?.text ?? ''];
	return words.some((w) => DECISION_REPLY.test(w)) ? 'changes-requested' : null;
}

/** `2B`, `Other: 3c`, `Answer: 1B — shorter text`: the first decision the person disagrees with, and the alternative they want. */
export const DECISION_REPLY = /^\s*(?:(?:other|answer)\s*:\s*)?\d{1,2}[a-z]\b/im;

/**
 * Pure: what the T1 question `q` asks of the round now, given the agreed material's current sha.
 * `record`: fold the person's verdict, bound to the sha it was sent for. A changes-requested on
 * material that has changed since is still recorded: their words are the next agreement's input, and
 * the old sha binds no approval. An approval of changed material is `stale`, as T2's is (review.ts).
 */
export type T1State =
	| { kind: 'unsent' }
	| { kind: 'waiting' }
	| { kind: 'no-verdict' }
	| { kind: 'stale' }
	| { kind: 'record'; verdict: T1Verdict };
export function t1State(q: Question, currentSha: string | null): T1State {
	const sha = t1ShaOf(q);
	const verdict = t1Verdict(q.inbox?.reply);
	if (verdict === 'changes-requested') return { kind: 'record', verdict };
	if (sha !== currentSha) return { kind: 'stale' };
	if (!q.inbox) return { kind: 'unsent' };
	if (!q.inbox.reply) return { kind: 'waiting' };
	return verdict ? { kind: 'record', verdict } : { kind: 'no-verdict' };
}

// Quote every line of the reply so the person's words cannot inject a verdict or a header field.
const quoted = (text: string) => text.trim().split(/\r?\n/).map((line) => `> ${line}`.trimEnd()).join('\n');

/** Pure: the AGREEMENT-REVIEW.md section a folded reply adds: the T1 header, the reply, the verdict. */
export function t1Section(o: { header: string; ref: string; text: string; verdict: T1Verdict }): string {
	return `${o.header}inbox-reply: ${o.ref}\nnote — the person's reply to T1 in the Inbox, quoted below\n\n${quoted(o.text)}\n\nverdict: ${o.verdict}\n`;
}

/**
 * Pure: the state with T1 question n closed: `answer` moves it to `answered` (a verdict was recorded),
 * `withdrawn` to `withdrawn` with the reason (superseded by a newer T1). No change when n is not open:
 * another command closed it first.
 */
export function closeT1(state: State, n: number, how: { answer: string } | { withdrawn: string }, now = new Date().toISOString()): State {
	const open = state.questions ?? [];
	const question = open.find((q) => q.n === n && isT1(q));
	if (!question) return {};
	const questions = open.filter((q) => q !== question);
	const closed = 'answer' in how
		? { answered: [...(state.answered ?? []), { ...question, answer: how.answer, answered: now }] }
		: { withdrawn: [...(state.withdrawn ?? []), { ...question, withdrawn: now, reason: how.withdrawn }] };
	return { ...closed, questions, waiting_on: questions[0]?.to ?? null, since: now };
}

/**
 * Pure: the `wf next` line for an open T1 question. `wf` is the entry command, `branch` the round.
 * `inbox`: `wf agree` sends to the Inbox here (false under WF_NO_OPEN=1: T1 is shown in the chat).
 */
export function t1WaitLine(q: Question, currentSha: string | null, wf: string, branch: string, inbox = true): string {
	const sent = t1ShaOf(q);
	const state = t1State(q, currentSha);
	const record = `\`${wf} agree ${branch} --verdict <approved|changes-requested|dismissed> --sha ${currentSha ?? '<agreement-sha>'} --note "<their words>"\``;
	switch (state.kind) {
		case 'unsent': {
			// A send that ended without an answer may be in the Inbox: only a retry under its key settles it, and
			// --verdict waits for that. `wf inbox` retries it under WF_NO_OPEN=1 too (#review F3: the line sent
			// the agent to --verdict, which refused it, and back).
			const doubt = sendInDoubt(q);
			if (doubt) return `wait user: T1 (q${q.n}): ${doubt} — \`${wf} inbox\` retries it unchanged and says whether it was sent`;
			return inbox
				? `wait user: T1 on the agreement is recorded (q${q.n}) but not sent to the person yet — \`${wf} agree ${branch}\` sends it to their Inbox`
				: `wait user: T1 on the agreement is recorded (q${q.n}) but not sent, and WF_NO_OPEN=1 keeps it out of the Inbox: show T1 to the person in the chat, then record their verdict with ${record}`;
		}
		case 'waiting':
			return `wait user: T1 on the agreement is in the person's Inbox (q${q.n}, agreement-sha ${short(sent)}): ${q.inbox!.url} — their Approve or Changes requested is recorded when \`${wf} next\` or \`${wf} inbox\` reads their reply`;
		case 'stale':
			return `wait user: T1 (q${q.n}) was sent for agreement-sha ${short(sent)}, and the agreed material changed since (now ${short(currentSha)})${q.inbox?.reply ? '; the person\'s approval there is of the old material and is not recorded' : ''} — \`${wf} agree ${branch}\` sends the current material`;
		case 'no-verdict':
			return `wait user: the person replied to T1 (q${q.n}) without picking ${T1_APPROVE} or ${T1_CHANGES}: read it with \`${wf} inbox\`. Record what they decided with ${record}, or ask again with \`${wf} agree ${branch}\``;
		case 'record':
			return `wait user: the person's reply to T1 (q${q.n}) is ${state.verdict}, not recorded yet — \`${wf} inbox\` records it`;
	}
}

/** Pure: whether AGREEMENT-REVIEW.md already holds the fold of reply `ref`: its own `inbox-reply:` line,
 * at the start of a line, so the person's quoted words (`> inbox-reply: …`) never count. */
export function hasT1Section(text: string, ref: string): boolean {
	return text.replace(/\r\n/g, '\n').split('\n').some((line) => line.trimEnd() === `inbox-reply: ${ref}`);
}

/** One T1 verdict a fold recorded: the question, the sha it was bound to, the verdict, the line said. */
export type T1Folded = { n: number; sha: string; verdict: T1Verdict; line: string };

/**
 * Fold every open T1 question whose saved reply carries a verdict into AGREEMENT-REVIEW.md, and close
 * it. Idempotent: the section names the reply (`inbox-reply:`), so a fold interrupted after the write
 * closes the question without writing the section twice.
 */
export function foldT1Replies(worktree: string): T1Folded[] {
	const state = readState(worktree);
	if (!state) return [];
	const current = agreementSha(worktree, state.class ?? null, state.folder ?? null);
	const folded: T1Folded[] = [];
	for (const q of (state.questions ?? []).filter(isT1)) {
		const outcome = t1State(q, current);
		if (outcome.kind !== 'record' || !q.inbox?.reply) continue;
		const sha = t1ShaOf(q)!;
		const file = roundFile(worktree, AGREEMENT_REVIEW_FILE);
		const ref = q.inbox.reply.ref;
		if (!(existsSync(file) && hasT1Section(readFileSync(file, 'utf8'), ref))) {
			const header = renderHeader({ round: currentBranch(worktree), klass: state.class ?? 'A', agreementSha: sha, urls: devUrlsFor(worktree) });
			appendDatedSection(file, t1Section({ header, ref, text: q.inbox.reply.text, verdict: outcome.verdict }));
		}
		writeState(worktree, (s) => closeT1(s, q.n, { answer: `${outcome.verdict} (the person's Inbox reply ${ref})` }));
		folded.push({ n: q.n, sha, verdict: outcome.verdict, line: `T1 (q${q.n}): the person's Inbox reply is recorded as ${outcome.verdict} for agreement-sha ${short(sha)} in ${file}` });
	}
	return folded;
}
