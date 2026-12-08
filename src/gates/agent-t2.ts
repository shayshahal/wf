// agent-t2.ts — whether an independent agent may do a round's final T2 instead of the person.
// The project names the bases where it may (project.ts agentT2Bases); on every other base T2 stays the
// person's (2026-12-08, Shay: a round in a T3 subagent starts its own T2 agent where the project allows one).
// wf cannot tell which context wrote a verdict, so what it enforces is the record and the Inbox: an approval
// that says an agent gave it (`t2-by: agent`) is refused off those bases, and in a T3 round an approval that
// is not the person's Inbox reply (read again from the Inbox at --done) is refused off them too, and on them
// from the round's own thread (t2ApprovalGap; #275 review 1, re-review H1, M1, M2).
import { agentT2Bases, prBaseOf } from '../project.ts';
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

/**
 * Pure: why the `inbox-verdict:` line in a verdict's section is not the person's reply, or null when it is.
 * It is only where wf wrote it: in the section of a review sent to the Inbox (`inbox-review: <ref>`), and
 * only when the reply wf reads again for that ref is the one recorded, with the same verdict, on the diff
 * that was sent (#275 re-review H1: a hand-written `inbox-verdict:` line passed as the person's).
 * `reread`: the Inbox's answer for the section's ref now (null: no verdict there); `patchSha`: the
 * sha256 of the round's diff now.
 */
export function inboxReplyGap(section: string, reread: { reply: string; verdict: string } | null, patchSha: string): string | null {
	const recorded = lastField(section, 'inbox-verdict');
	const ref = lastField(section, 'inbox-review');
	if (!recorded) return 'no `inbox-verdict:` line';
	if (!ref) return 'its `inbox-verdict:` line is not in the section of a review sent to the Inbox (no `inbox-review:` line), so wf did not write it';
	if (!reread) return `the Inbox has no verdict on review ${ref}`;
	if (reread.reply !== recorded) return `the Inbox's reply to review ${ref} is ${reread.reply}, not the recorded ${recorded}`;
	const verdict = readVerdict(section);
	if (reread.verdict !== verdict) return `the person's reply to review ${ref} says ${reread.verdict}, not the recorded ${verdict ?? 'none'}`;
	const sent = lastField(section, 'patch-sha');
	if (reread.verdict === 'approved' && sent !== patchSha) return `the person approved the diff that was sent (patch-sha ${sent ?? 'none'}), and the diff is different now`;
	return null;
}

/**
 * Pure: why `wf review --done` may not record this approval, or null. `text` is the review file after the
 * Inbox reply (if any) was folded in; the section of its last verdict is the one read.
 * - `fromPerson`: the section's verdict is the person's Inbox reply, checked against the Inbox
 *   (inboxReplyGap); a line in the file is never taken for it.
 * - `caller`: the calling session's T3 thread, or null where the environment names none.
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
export function t2ApprovalGap(o: { text: string; base: string | null | undefined; branch: string; checkpoint: boolean; fromPerson: boolean; caller: string | null; roundThread: string | null; formerRoundThreads?: readonly string[]; bases?: readonly string[] }): string | null {
	const section = verdictReviewSection(o.text);
	const byAgent = AGENT_T2_LINE.test(section);
	const base = prBaseOf(o.base);
	const t3 = o.caller !== null || o.roundThread !== null;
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
	if (!o.caller) return `no T3 thread in this environment (T3CODE_THREAD_ID), so wf cannot tell who approves this round's T2: run \`wf review ${o.branch} --done\` in the T2 agent's own session, or ${send}`;
	if (o.caller === o.roundThread || (o.formerRoundThreads ?? []).includes(o.caller)) return `this session runs the round${o.caller === o.roundThread ? '' : ' (it did before)'}, so it cannot approve its own T2: start a fresh T2 agent (wf next says how), or ${send}`;
	if (!byAgent) return `an agent's T2 approval names its agent: write the \`t2-by: agent <thread>, project rule agentT2Bases ${rule}\` line above the verdict, as \`WF_NO_OPEN=1 wf review ${o.branch}\` printed${forged}`;
	return null;
}
