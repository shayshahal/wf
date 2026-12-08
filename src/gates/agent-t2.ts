// agent-t2.ts — whether an independent agent may do a round's final T2 instead of the person.
// The project names the bases where it may (project.ts agentT2Bases); on every other base T2 stays the
// person's (2026-12-08, Shay: a round in a T3 subagent starts its own T2 agent where the project allows one).
// wf cannot tell which context wrote a verdict, so what it enforces is the record: an approval that says an
// agent gave it (`t2-by: agent`) is refused off those bases, and in a T3 subagent an approval that did not
// come from the person's Inbox reply is refused off them too (t2ApprovalGap; #275 review, finding 1).
import { agentT2Bases, prBaseOf } from '../project.ts';
import { lastField, verdictReviewSection } from './review-format.ts';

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
 * Pure: why `wf review --done` may not record this approval, or null. `text` is the review file after the
 * Inbox reply (if any) was folded in; the section of its last verdict is the one read. `subagent`: the calling T3
 * subagent's thread and the thread that runs the round (state.round_thread), or null outside one.
 * - a checkpoint review is the person's: never an agent's, and in a subagent only their Inbox reply
 * - a final T2 by an agent (`t2-by: agent`) only on an agentT2Bases base
 * - in a subagent, a final T2 that is not the person's Inbox reply: only on such a base, only with the
 *   agent's `t2-by:` line, and never from the session that runs the round
 */
export function t2ApprovalGap(o: { text: string; base: string | null | undefined; branch: string; checkpoint: boolean; subagent: { thread: string; roundThread: string | null } | null; bases?: readonly string[] }): string | null {
	const section = verdictReviewSection(o.text);
	const byAgent = AGENT_T2_LINE.test(section);
	const fromInbox = lastField(section, 'inbox-verdict') !== null;
	const base = prBaseOf(o.base);
	const send = `\`wf review ${o.branch}${o.checkpoint ? ' --checkpoint' : ''}\` without WF_NO_OPEN sends it to the person's Inbox`;
	if (o.checkpoint) {
		if (byAgent) return `a checkpoint review is the person's; an agent's approval (t2-by: agent) is not recorded — ${send}`;
		if (o.subagent && !fromInbox) return `in a T3 subagent a checkpoint approval comes only from the person's Inbox reply — ${send}`;
		return null;
	}
	const rule = agentT2Rule(o.base, o.bases);
	if (byAgent && !rule) return `T2 on ${base} is the person's: no agentT2Bases entry lets an agent approve it, so this approval (t2-by: agent) is not recorded — ${send}`;
	if (!o.subagent || fromInbox) return null;
	if (!rule) return `in a T3 subagent, T2 on ${base} comes only from the person's Inbox reply — ${send}`;
	if (o.subagent.roundThread && o.subagent.thread === o.subagent.roundThread) return `this session runs the round, so it cannot approve its own T2: start a fresh T2 agent (wf next says how), or ${send}`;
	if (!byAgent) return `an agent's T2 approval names its agent: write the \`t2-by: agent <thread>, project rule agentT2Bases ${rule}\` line above the verdict, as \`WF_NO_OPEN=1 wf review ${o.branch}\` printed`;
	return null;
}
