// claim.ts — `wf claim`: the host thread that runs this command becomes the one that runs the round
// (state.round_thread). `wf new` records it when a subagent adopts its host checkout; a round made before
// that, or resumed in a new subagent thread, has none or another, and its session claims it (#275 re-review
// M2). The thread it replaces is kept in state.former_round_threads: a thread that ran the round never
// approves its T2 (agent-t2.ts), so handing the round to a child cannot free the round to approve itself.
import { refuseCaller } from '../refusal.ts';
import { seams } from '../seams.ts';
import { readState, toplevelOf, writeState } from './state.ts';
import type { State } from './state.ts';

/** Pure: the round-thread fields after `thread` claims the round, or null when it already runs it. */
export function claimedThreads(state: Pick<State, 'round_thread' | 'former_round_threads'>, thread: string): Pick<State, 'round_thread' | 'former_round_threads'> | null {
	if (state.round_thread === thread) return null;
	const former = [...new Set([...(state.former_round_threads ?? []), ...(state.round_thread ? [state.round_thread] : [])])].filter((t) => t !== thread);
	return { round_thread: thread, ...(former.length ? { former_round_threads: former } : {}) };
}

export function runClaim(argv: string[]): void {
	if (argv.length) {
		console.error('usage: wf claim    (in the round\'s worktree, from the host thread that runs the round)');
		refuseCaller();
	}
	const toplevel = toplevelOf();
	const state = readState(toplevel);
	if (!state?.folder) {
		console.error('wf claim: no round here — run it in the round\'s worktree');
		refuseCaller();
	}
	const round = seams.subagentRound;
	if (!round) {
		console.error('wf claim: this session is not a host\'s subagent (T3: a delegated thread with T3\'s credentials), so it has no thread to record; a round outside one needs no claim');
		refuseCaller();
	}
	const next = claimedThreads(state, round.thread);
	if (!next) {
		console.log(`wf claim: this thread already runs the round (${round.thread})`);
		return;
	}
	writeState(toplevel, (current) => ({ ...current, ...claimedThreads(current, round.thread) }));
	console.log(`wf claim: this thread runs the round now (${round.thread})${state.round_thread ? `; it was ${state.round_thread}, which may no longer approve its T2` : ''}. Run wf next.`);
}
