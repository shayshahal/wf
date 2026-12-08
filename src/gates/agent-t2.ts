// agent-t2.ts — whether an independent agent may do a round's final T2 instead of the person.
// The project names the bases where it may (project.ts agentT2Bases); on every other base T2 stays the
// person's (2026-12-08, Shay: a round in a T3 subagent starts its own T2 agent where the project allows one).
// wf cannot tell which context wrote a verdict, so what it enforces is the record, the Inbox and T3: an
// approval that says an agent gave it (`t2-by: agent`) is refused off those bases, and in a T3 round an
// approval that is not the person's Inbox reply (read again from the Inbox at --done, bound to this round's
// review of its diff now) is refused off them too, and on them from a thread T3 does not confirm or that
// runs or ran the round (t2ApprovalGap; #275 review 1, re-reviews 1 and 2). It guards against an agent's
// mistake or shortcut, not a forgery of the round's files or environment (README, "What wf enforces").
import { createHash } from 'node:crypto';
import { agentT2Bases, prBaseOf } from '../project.ts';
import type { InboxReviewVerdict } from '../seams.ts';
import { lastField, readVerdict, verdictReviewSection } from './review-format.ts';

// Only `*` is special, and it stays inside one path segment: `refactor/*` is not `refactor/a/b`. Every
// other character is itself (#275 review L2: a copy of adopt.ts's glob let `*` cross `/` and `?` act as a
// regex quantifier).
const glob = (pattern: string) => new RegExp(`^${pattern.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`);

/** Pure: the project's agentT2Bases entry that lets an agent do T2 for a round on `roundBase`, or null. */
export function agentT2Rule(roundBase: string | null | undefined, bases: readonly string[] = agentT2Bases): string | null {
	const branch = prBaseOf(roundBase);
	return bases.find((pattern) => glob(pattern).test(branch)) ?? null;
}

/** The line an agent's T2 record carries (plugin/t3-round.ts asks the T2 agent to write it). */
export const AGENT_T2_LINE = /^t2-by:[ \t]*agent\b/m;

/** What a T3 round with no Inbox needs: the person turns it on (#275 re-review 2, M1). No other route is recorded. */
export const INBOX_NEEDED = "The person's Plannotator Inbox, with its code review on (Settings → Capabilities → Code review), is needed: in a T3 round wf records a T2 or checkpoint verdict only from it.";

/** Pure: the hash the Inbox stores for a review it was sent (Plannotator's guide.input_sha256, measured 2026-12-08). */
export const inboxReviewInput = (guide: unknown, patch: string): string => createHash('sha256').update(['guide', typeof guide === 'string' ? guide : JSON.stringify(guide ?? null), patch].join('\0')).digest('hex');

/**
 * Pure: why the Inbox's review `ref` is not this round's review of its diff now, or null when it is. Read
 * from what the Inbox stores with the review (InboxReviewVerdict.reviewed), never from REVIEW.md: its thread
 * is `wf review <round>`, and what was sent hashes to the guide wf sent with it and the diff now (#275
 * re-review 2, H1: a reply to an earlier diff of the round, or to another round, passed on REVIEW.md lines).
 * `sentInput`: inboxReviewInput of the guide wf kept for `ref` and the diff now, or null when wf kept none.
 * `approved`: the diff binding is the approval's; a request for changes on an earlier diff still stands.
 */
export function inboxReviewGap(o: { ref: string; round: string; reviewed: { threadName: string | null; inputSha256: string | null }; sentInput: string | null; approved: boolean }): string | null {
	const thread = `wf review ${o.round}`;
	if (o.reviewed.threadName !== thread) return `the Inbox files review ${o.ref} under ${o.reviewed.threadName === null ? 'no thread name' : `"${o.reviewed.threadName}"`}, not "${thread}": it is not this round's review`;
	if (!o.approved) return null;
	if (o.sentInput === null) return `wf kept no copy of the guide it sent with review ${o.ref} (.wf/review/guide.${o.ref}.json), so it cannot tell which diff the person approved`;
	if (o.reviewed.inputSha256 !== o.sentInput) return `the person approved review ${o.ref}, which is of another diff than this round's now (an earlier one, before new commits or a moved base)`;
	return null;
}

/**
 * Pure: why the `inbox-verdict:` line in a verdict's section is not the person's reply, or null when it is.
 * It is only where wf wrote it: in the section of a review sent to the Inbox (`inbox-review: <ref>`), and
 * only when the reply wf reads again for that ref is the one recorded, with the same verdict, and the
 * Inbox binds that review to this round and its diff now (inboxReviewGap; #275 re-review H1, re-review 2 H1).
 * `reread`: the Inbox's answer for the section's ref now (null: no verdict there).
 */
export function inboxReplyGap(section: string, reread: InboxReviewVerdict | null, o: { round: string; sentInput: string | null }): string | null {
	const recorded = lastField(section, 'inbox-verdict');
	const ref = lastField(section, 'inbox-review');
	if (!recorded) return 'no `inbox-verdict:` line';
	if (!ref) return 'its `inbox-verdict:` line is not in the section of a review sent to the Inbox (no `inbox-review:` line), so wf did not write it';
	if (!reread) return `the Inbox has no verdict on review ${ref}`;
	if (reread.reply !== recorded) return `the Inbox's reply to review ${ref} is ${reread.reply}, not the recorded ${recorded}`;
	const verdict = readVerdict(section);
	if (reread.verdict !== verdict) return `the person's reply to review ${ref} says ${reread.verdict}, not the recorded ${verdict ?? 'none'}`;
	return inboxReviewGap({ ref, round: o.round, reviewed: reread.reviewed, sentInput: o.sentInput, approved: reread.verdict === 'approved' });
}

/**
 * Pure: why `wf review --done` may not record this approval, or null. `text` is the review file after the
 * Inbox reply (if any) was folded in; the section of its last verdict is the one read.
 * - `fromPerson`: the section's verdict is the person's Inbox reply, checked against the Inbox
 *   (inboxReplyGap); a line in the file is never taken for it.
 * - `t3`: a T3 round (review.ts isT3Round: called from a T3 subagent, or the round records that it runs in
 *   T3), whatever the caller's environment says (#275 re-review M1, re-review 2 M3).
 * - `caller`: the calling session's T3 thread as T3 confirms it from the session's credentials, or null
 *   where it cannot (re-review 2, M2: the environment's thread id is not taken for it).
 * - `roundThreads`: the thread that runs the round (state.round_thread) and the ones that ran it before
 *   (state.former_round_threads, `wf claim`).
 * The rules:
 * - a checkpoint review is the person's: never an agent's, and in a T3 round only their Inbox reply
 * - a final T2 by an agent (`t2-by: agent`) only on an agentT2Bases base
 * - in a T3 round (a caller thread, or a recorded round thread whatever the environment says: #275
 *   re-review M1), a final T2 that is not the person's Inbox reply is an agent's: only on such a base, only
 *   where the round records its thread (M2), only from a named thread that never ran the round, and only
 *   with the agent's `t2-by:` line
 */
export function t2ApprovalGap(o: { text: string; base: string | null | undefined; branch: string; checkpoint: boolean; fromPerson: boolean; t3: boolean; caller: string | null; roundThread: string | null; formerRoundThreads?: readonly string[]; bases?: readonly string[] }): string | null {
	const section = verdictReviewSection(o.text);
	const byAgent = AGENT_T2_LINE.test(section);
	const base = prBaseOf(o.base);
	const t3 = o.t3 || o.caller !== null || o.roundThread !== null;
	const send = `\`wf review ${o.branch}${o.checkpoint ? ' --checkpoint' : ''}\` without WF_NO_OPEN sends it to the person's Inbox`;
	const forged = !o.fromPerson && lastField(section, 'inbox-verdict') !== null ? ' (its `inbox-verdict:` line is not a reply wf read from the Inbox)' : '';
	if (o.checkpoint) {
		if (byAgent) return `a checkpoint review is the person's; an agent's approval (t2-by: agent) is not recorded — ${send}`;
		if (t3 && !o.fromPerson) return `in a T3 round a checkpoint approval comes only from the person's Inbox reply${forged} — ${send}`;
		return null;
	}
	const rule = agentT2Rule(o.base, o.bases);
	if (byAgent && !rule) return `T2 on ${base} is the person's: no agentT2Bases entry lets an agent approve it, so this approval (t2-by: agent) is not recorded — ${send}`;
	if (o.fromPerson || (!t3 && !byAgent)) return null;
	if (!rule) return `in a T3 round, T2 on ${base} comes only from the person's Inbox reply${forged} — ${send}`;
	if (!o.roundThread) return `this round records no thread that runs it (state.round_thread), so wf cannot tell a T2 agent from the round itself: ${send}. A session that resumes the round claims it first with \`wf claim\``;
	if (!o.caller) return `T3 did not confirm which thread runs this command (no T3 credentials here, or T3 did not answer), so wf cannot tell who approves this round's T2: run \`wf review ${o.branch} --done\` in the T2 agent's own T3 session, or ${send}`;
	if (o.caller === o.roundThread || (o.formerRoundThreads ?? []).includes(o.caller)) return `this session runs the round${o.caller === o.roundThread ? '' : ' (it did before)'}, so it cannot approve its own T2: start a fresh T2 agent (wf next says how), or ${send}`;
	if (!byAgent) return `an agent's T2 approval names its agent: write the \`t2-by: agent <thread>, project rule agentT2Bases ${rule}\` line above the verdict, as \`WF_NO_OPEN=1 wf review ${o.branch}\` printed${forged}`;
	return null;
}
