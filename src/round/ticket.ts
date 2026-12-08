// ticket.ts — `wf ticket`: say, correct or clear the round's tracker ticket ids after `wf new`. A round
// started with the wrong `--id` (2026-12-08: `--id JX-1934`, a ticket that does not exist) had no way to drop
// it, so it waited on a post wf could never make. `wf ticket JX-1 [JX-2 …]` sets the ids; `wf ticket none`
// marks the round ticketless (state.ticketless), whatever its branch names, so wf deliver writes no tracker
// note and wf post has nothing to post. Only before T2 approves: from step pr on, or once the PR, the merge,
// the round record or the tracker note exist, the ticket is settled (#276 review M1). Each change is kept in
// state.ticket_changes, which REVIEW.md's header and the PR body show.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { currentBranch } from '../git-head.ts';
import { TICKET_FILE } from './agreement.ts';
import { isTicketless, ticketRequiredGap, trackerIdsGap } from '../project.ts';
import { refuseCaller } from '../refusal.ts';
import { readState, toplevelOf, writeState } from './state.ts';
import type { State } from './state.ts';

type TicketState = Pick<State, 'id' | 'ids' | 'round' | 'step' | 'note' | 'delivery' | 'pr_handoff' | 'merge_attempt' | 'records' | 't2_approval' | 'ticketless' | 'ticket_changes'>;
type TicketFields = Pick<State, 'id' | 'ids' | 'ticketless' | 'ticket_changes'>;

/** Pure: the round's ticket as `wf ticket` says it: its ids, or `none` when it has no ticket (by `wf ticket none` or by its name). */
export const ticketLabel = (state: Pick<State, 'id' | 'ids' | 'round' | 'ticketless'>, branch: string | null): string =>
	isTicketless(state, branch ?? undefined) ? 'none' : (state.ids ?? (state.id ? [state.id] : [])).join(', ');

/** Pure: why the round's ticket can no longer change, or null. Said for what settled it. */
function settledGap(state: TicketState): string | null {
	if (state.note) return `wf deliver already wrote this round's tracker note (${state.note})`;
	if (state.delivery || state.step === 'merged') return 'this round is delivered';
	if (state.merge_attempt) return 'this round\'s merge is under way';
	if (state.pr_handoff) return `this round's PR is open (${state.pr_handoff.url})`;
	if (state.records) return 'this round\'s record is already published';
	if (state.step === 'pr' || state.t2_approval) return 'T2 already approved this round';
	return null;
}

/** Pure: the round's ticket fields after `wf ticket <argv>`, or why not. `none` clears them. */
export function ticketChange(state: TicketState, argv: readonly string[], branch: string | null, at = new Date().toISOString()): { kind: 'set'; fields: TicketFields; said: string } | { kind: 'refused'; why: string } {
	const settled = settledGap(state);
	const from = ticketLabel(state, branch);
	if (settled) return { kind: 'refused', why: `${settled}, so its ticket (${from === 'none' ? 'none: it has no tracker ticket' : from}) stays as it is` };
	const changes = (to: string) => [...(state.ticket_changes ?? []), { from, to, at }];
	if (argv.length === 1 && argv[0] === 'none') {
		const required = ticketRequiredGap(branch ?? state.round);
		if (required) return { kind: 'refused', why: required };
		return { kind: 'set', fields: { id: state.round ?? branch ?? state.id, ids: undefined, ticketless: true, ticket_changes: changes('none') }, said: 'this round has no tracker ticket now: wf deliver writes no tracker note, and wf post has nothing to post' };
	}
	const gap = trackerIdsGap(argv);
	if (gap) return { kind: 'refused', why: `${gap} — give the ticket keys (wf ticket JX-1 [JX-2 …]), or wf ticket none for a round with no ticket` };
	return { kind: 'set', fields: { id: argv[0], ids: argv.length > 1 ? [...argv] : undefined, ticketless: undefined, ticket_changes: changes(argv.join(', ')) }, said: `this round's tracker ticket${argv.length > 1 ? 's are' : ' is'} ${argv.join(', ')} now` };
}

/**
 * Pure: what to say when TICKET.md's heading still names a ticket the round no longer has, or null. wf
 * deliver titles the PR from that heading (prTitle), so it is said, not changed (#276 review L2).
 */
export function ticketHeadingNote(ticketText: string, ids: readonly string[]): string | null {
	const heading = ticketText.replace(/\r\n?/g, '\n').split('\n').find((line) => line.startsWith('# '));
	if (!heading) return null;
	const stale = [...new Set(heading.match(/\bJX-\d+\b/gi) ?? [])].filter((key) => !ids.some((id) => id.toUpperCase() === key.toUpperCase()));
	return stale.length ? `TICKET.md's heading still names ${stale.join(', ')} (${heading.trim()}): update it, since wf deliver titles the PR from it` : null;
}

export function runTicket(argv: string[]): void {
	const toplevel = toplevelOf();
	const state = readState(toplevel);
	if (!state?.folder) {
		console.error('wf ticket: no round here — run it in the round\'s worktree');
		refuseCaller();
	}
	const branch = currentBranch(toplevel);
	if (!argv.length) {
		const label = ticketLabel(state, branch);
		console.log(label !== 'none' ? `wf ticket: ${label}` : `wf ticket: none (this round has no tracker ticket${state.ticketless ? ': wf ticket none said so' : ': its id and branch name no ticket key'})`);
		return;
	}
	const change = ticketChange(state, argv, branch);
	if (change.kind === 'refused') {
		console.error(`wf ticket: ${change.why}`);
		process.exit(2);
	}
	writeState(toplevel, (current) => ({ ...current, ...change.fields }));
	console.log(`wf ticket: ${change.said}`);
	const ticketFile = join(toplevel, state.folder, TICKET_FILE);
	const heading = existsSync(ticketFile) ? ticketHeadingNote(readFileSync(ticketFile, 'utf8'), change.fields.ticketless ? [] : (change.fields.ids ?? [change.fields.id ?? ''])) : null;
	if (heading) console.error(`wf ticket: ${heading}`);
}
