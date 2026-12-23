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

export async function runClaim(argv: string[]): Promise<void> {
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
		console.error('wf claim: this session is not a host\'s subagent (T3: a delegated thread with T3\'s credentials; Pi Roam: a bash call the wf bridge plugin marked), so it has no thread to record; a round outside one needs no claim');
		refuseCaller();
	}
	// The thread T3 confirms from this session's credentials, never the environment's (#275 re-review 2, M2).
	const thread = await round.confirmedThread();
	if (!thread) {
		console.error(`wf claim: ${round.host} did not confirm which thread this is (it reads it from this session's ${round.host} credentials); nothing was claimed. Run wf claim again once ${round.host} answers`);
		process.exit(1);
	}
	const next = claimedThreads(state, thread);
	const wake = round.claimed?.(toplevel);
	if (wake) console.log(`wf claim: ${wake}`);
	if (!next) {
		console.log(`wf claim: this thread already runs the round (${thread})`);
		return;
	}
	writeState(toplevel, (current) => ({ ...current, ...claimedThreads(current, thread), t3: true }));
	console.log(`wf claim: this thread runs the round now (${thread})${state.round_thread ? `; it was ${state.round_thread}, which may no longer approve its T2` : ''}. Run wf next.`);
}

/**
 * Record the calling T3 thread as one that ran the round's build commands (`wf brief agree`, `wf brief
 * build`, a command-line `wf step` but classify) when it is not the thread recorded as running the round, and say how it claims
 * the round. A session resumed in a new thread that never ran `wf claim` builds as itself; recorded here, it
 * may not approve the round's T2 (#275 re-review 3, M1). Best-effort: the record never stops the command.
 * Returns the line to print, or null.
 */
export async function noteBuilderThread(toplevel: string): Promise<string | null> {
	const round = seams.subagentRound;
	if (!round) return null;
	const state = readState(toplevel);
	if (!state?.folder || (state.round_thread && round.thread === state.round_thread)) return null;
	const thread = (await round.confirmedThread()) ?? round.thread;
	if (thread === state.round_thread) return null;
	try {
		writeState(toplevel, (current) => ((current.builder_threads ?? []).includes(thread) ? current : { ...current, builder_threads: [...(current.builder_threads ?? []), thread] }));
	} catch { /* a lock held elsewhere: the line still says it */ }
	return round.unclaimed({ wf: 'wf', roundThread: state.round_thread ?? null, building: true });
}
