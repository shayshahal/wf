// ticket.ts — `wf ticket`: say, correct or clear the round's tracker ticket ids after `wf new`. A round
// started with the wrong `--id` (2026-12-08: `--id JX-1934`, a ticket that does not exist) had no way to drop
// it, so it waited on a post wf could never make. `wf ticket JX-1 [JX-2 …]` sets the ids; `wf ticket none`
// marks the round ticketless (state.ticketless), whatever its branch names, so wf deliver writes no tracker
// note and wf post has nothing to post. Before delivery only: once wf deliver wrote the tracker note for
// the old ids, that note is the record.
import { currentBranch } from '../git-head.ts';
import { trackerIdsGap } from '../project.ts';
import { refuseCaller } from '../refusal.ts';
import { readState, toplevelOf, writeState } from './state.ts';
import type { State } from './state.ts';

type TicketFields = Pick<State, 'id' | 'ids' | 'ticketless'>;

/** Pure: the round's ticket fields after `wf ticket <argv>`, or why not. `none` clears them. */
export function ticketChange(state: Pick<State, 'id' | 'ids' | 'round' | 'note' | 'delivery' | 'step'>, argv: readonly string[], branch: string | null): { kind: 'set'; fields: TicketFields; said: string } | { kind: 'refused'; why: string } {
	if (state.note || state.delivery || state.step === 'merged') return { kind: 'refused', why: `wf deliver already wrote this round's tracker note${state.note ? ` (${state.note})` : ''} for ${(state.ids ?? [state.id]).join(', ')}; the ticket is settled with it` };
	if (argv.length === 1 && argv[0] === 'none') {
		return { kind: 'set', fields: { id: state.round ?? branch ?? state.id, ids: undefined, ticketless: true }, said: 'this round has no tracker ticket now: wf deliver writes no tracker note, and wf post has nothing to post' };
	}
	const gap = trackerIdsGap(argv);
	if (gap) return { kind: 'refused', why: `${gap} — give the ticket keys (wf ticket JX-1 [JX-2 …]), or wf ticket none for a round with no ticket` };
	return { kind: 'set', fields: { id: argv[0], ids: argv.length > 1 ? [...argv] : undefined, ticketless: undefined }, said: `this round's tracker ticket${argv.length > 1 ? 's are' : ' is'} ${argv.join(', ')} now` };
}

export function runTicket(argv: string[]): void {
	const toplevel = toplevelOf();
	const state = readState(toplevel);
	if (!state?.folder) {
		console.error('wf ticket: no round here — run it in the round\'s worktree');
		refuseCaller();
	}
	if (!argv.length) {
		console.log(state.ticketless ? 'wf ticket: none (this round has no tracker ticket)' : `wf ticket: ${(state.ids ?? [state.id]).join(', ')}`);
		return;
	}
	const change = ticketChange(state, argv, currentBranch(toplevel));
	if (change.kind === 'refused') {
		console.error(`wf ticket: ${change.why}`);
		process.exit(2);
	}
	writeState(toplevel, (current) => ({ ...current, ...change.fields }));
	console.log(`wf ticket: ${change.said}`);
}
