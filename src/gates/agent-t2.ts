// agent-t2.ts — whether an independent agent may do a round's final T2 instead of the person.
// The project names the bases where it may (project.ts agentT2Bases); on every other base T2 stays the
// person's. Only the guidance a round reads changes with it (plugin/t3-round.ts): wf cannot tell who
// wrote a verdict in REVIEW.md, so the rule is said, not enforced (2026-12-08, Shay: a round in a T3
// subagent starts its own T2 agent where the project allows one).
import { agentT2Bases, prBaseOf } from '../project.ts';

const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*')}$`);

/** Pure: the project's agentT2Bases entry that lets an agent do T2 for a round on `roundBase`, or null. */
export function agentT2Rule(roundBase: string | null | undefined, bases: readonly string[] = agentT2Bases): string | null {
	const branch = prBaseOf(roundBase);
	return bases.find((pattern) => glob(pattern).test(branch)) ?? null;
}
