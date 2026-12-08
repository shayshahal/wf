// ticket.ts — `wf ticket`: say, correct or clear the round's tracker ticket ids after `wf new`. A round
// started with the wrong `--id` (2026-12-08: `--id JX-1934`, a ticket that does not exist) had no way to drop
// it, so it waited on a post wf could never make. `wf ticket JX-1 [JX-2 …]` sets the ids; `wf ticket none`
// marks the round ticketless (state.ticketless), whatever its branch names, so wf deliver writes no tracker
// note and wf post has nothing to post. Each change is kept in state.ticket_changes, which REVIEW.md's header
// and the PR body show.
//
// When (#276 review M1, check F1/F3):
// - before T2 reviews (`wf review` writes the ticket into REVIEW.md's header and checks the ticket for
//   changes): any change;
// - while T2 reviews or has approved, before the PR opens: refused — the review is of the ticket it names;
// - once the PR is open or merged, while nothing has reached the tracker (no `(posted)` section, no
//   post_completion): `none`, or one key for one key. The unposted note is moved aside (none) or re-keyed,
//   and the PR's description line is printed. The JX-1934 round reached step pr with its note, PR, record
//   and approval set, on a ticket Jira answers 404 for, and only WF_FORCE_REAP=1 got past `wf post`;
// - once anything was posted, or while a merge is under way: refused.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { currentBranch } from '../git-head.ts';
import { TICKET_FILE } from './agreement.ts';
import { isTicketless, ticketRequiredGap, trackerIdsGap } from '../project.ts';
import { refuseCaller } from '../refusal.ts';
import { ticketChangeText } from '../gates/review-format.ts';
import { readState, toplevelOf, writeState } from './state.ts';
import type { State } from './state.ts';

type TicketState = Pick<State, 'id' | 'ids' | 'round' | 'step' | 'note' | 'delivery' | 'pr_handoff' | 'merge_attempt' | 'records' | 't2_approval' | 'ticketless' | 'ticket_changes' | 'post_completion'>;
type TicketFields = Pick<State, 'id' | 'ids' | 'ticketless' | 'ticket_changes'> & { note?: undefined };
/** What a change after the PR opened does to the unposted tracker note. */
export type NoteAction = { kind: 'aside' } | { kind: 'rekey'; from: string; to: string };
export type TicketOutcome =
	| { kind: 'set'; fields: TicketFields; said: string; note?: NoteAction; pr?: { url: string; line: string } }
	| { kind: 'refused'; why: string };

/** Pure: the round's ticket as `wf ticket` says it: its ids, or `none` when it has no ticket (by `wf ticket none` or by its name). */
export const ticketLabel = (state: Pick<State, 'id' | 'ids' | 'round' | 'ticketless'>, branch: string | null): string =>
	isTicketless(state, branch ?? undefined) ? 'none' : (state.ids ?? (state.id ? [state.id] : [])).join(', ');

/** Pure: a tracker note's `## <key>` sections and whether each is marked `(posted)`. */
export const noteSections = (text: string): { key: string; posted: boolean }[] =>
	[...text.replace(/\r\n?/g, '\n').matchAll(/^## (\S+)(.*)$/gm)].map((m) => ({ key: m[1], posted: m[2].includes('(posted)') }));

/** Pure: where in the round a ticket change falls: before T2, after the PR opened, or refused (why). */
function ticketWindow(state: TicketState, noteText: string | null): { kind: 'early' } | { kind: 'late'; url: string } | { kind: 'refused'; why: string } {
	if (state.merge_attempt && state.step !== 'merged') return { kind: 'refused', why: 'this round\'s merge is under way: run wf deliver to reconcile it first' };
	const posted = noteSections(noteText ?? '').filter((s) => s.posted).map((s) => s.key);
	if (posted.length) return { kind: 'refused', why: `the tracker already has this round's post (${state.note}: ${posted.join(', ')} marked posted)` };
	if (state.post_completion) return { kind: 'refused', why: 'wf post already completed this round on the tracker' };
	const url = state.delivery?.url ?? state.pr_handoff?.url;
	if (url) return { kind: 'late', url };
	if (state.step === 'merged') return { kind: 'refused', why: 'this round is merged with no delivery receipt: run wf deliver to reconcile it first' };
	if (state.note || state.records) return { kind: 'refused', why: 'wf deliver is part way (the tracker note or the round record is written, the PR is not open): run wf deliver to finish, then wf ticket' };
	if (state.step === 'review' || state.step === 'pr' || state.t2_approval) return { kind: 'refused', why: 'T2 reviews this round with the ticket REVIEW.md names: run wf ticket before wf review, or step back (wf step build), change it, and run wf review again' };
	return { kind: 'early' };
}

/**
 * Pure: the round's ticket fields after `wf ticket <argv>`, or why not. `none` clears them. `noteText` is
 * the round's tracker note (state.note), if it has one.
 */
export function ticketChange(state: TicketState, argv: readonly string[], branch: string | null, at = new Date().toISOString(), noteText: string | null = null): TicketOutcome {
	// A detached checkout's branch is `HEAD`, which names nothing (check F2).
	const onBranch = branch === 'HEAD' ? null : branch;
	const from = ticketLabel(state, onBranch);
	const window = ticketWindow(state, noteText);
	if (window.kind === 'refused') return { kind: 'refused', why: `${window.why}, so its ticket (${from === 'none' ? 'none: it has no tracker ticket' : from}) stays as it is` };
	const changes = (to: string) => [...(state.ticket_changes ?? []), { from, to, at }];
	const pr = (to: string) => (window.kind === 'late' ? { pr: { url: window.url, line: `Ticket changed during the round: ${changes(to).map(ticketChangeText).join('; ')}` } } : {});
	if (argv.length === 1 && argv[0] === 'none') {
		// The round's own name and the checkout's branch: either one on a branch that needs a key refuses.
		const required = ticketRequiredGap(state.round) ?? ticketRequiredGap(onBranch);
		if (required) return { kind: 'refused', why: required };
		return {
			kind: 'set',
			fields: { id: state.round ?? onBranch ?? state.id, ids: undefined, ticketless: true, ticket_changes: changes('none'), ...(state.note ? { note: undefined } : {}) },
			said: `this round has no tracker ticket now: ${window.kind === 'late' && state.note ? `its unposted tracker note is set aside, ` : ''}wf deliver writes no tracker note, and wf post has nothing to post`,
			...(window.kind === 'late' && state.note ? { note: { kind: 'aside' as const } } : {}),
			...pr('none'),
		};
	}
	const gap = trackerIdsGap(argv);
	if (gap) return { kind: 'refused', why: `${gap} — give the ticket keys (wf ticket JX-1 [JX-2 …]), or wf ticket none for a round with no ticket` };
	const fields = { id: argv[0], ids: argv.length > 1 ? [...argv] : undefined, ticketless: undefined, ticket_changes: changes(argv.join(', ')) };
	const said = `this round's tracker ticket${argv.length > 1 ? 's are' : ' is'} ${argv.join(', ')} now`;
	if (window.kind === 'early') return { kind: 'set', fields, said };
	// After the PR opened, the unposted note's one section is re-keyed: one ticket for one.
	const sections = noteSections(noteText ?? '');
	if (!state.note || sections.length !== 1 || argv.length !== 1 || from.includes(',') || sections[0].key !== from) {
		return { kind: 'refused', why: `the PR is open, so a ticket is corrected only one key for one, in the round's unposted tracker note${state.note ? '' : ' (this round has none)'}; wf ticket none drops the ticket instead` };
	}
	return { kind: 'set', fields, said: `${said}: the unposted tracker note's section is ${argv[0]} now`, note: { kind: 'rekey', from: sections[0].key, to: argv[0] }, ...pr(argv[0]) };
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
		const label = ticketLabel(state, branch === 'HEAD' ? null : branch);
		console.log(label !== 'none' ? `wf ticket: ${label}` : `wf ticket: none (this round has no tracker ticket${state.ticketless ? ': wf ticket none said so' : ': its id and branch name no ticket key'})`);
		return;
	}
	const notePath = state.note ? join(toplevel, state.note) : null;
	const noteText = notePath && existsSync(notePath) ? readFileSync(notePath, 'utf8') : null;
	const change = ticketChange(state, argv, branch, undefined, noteText);
	if (change.kind === 'refused') {
		console.error(`wf ticket: ${change.why}`);
		process.exit(2);
	}
	// The note first: a state that no longer names it, with the file still in the round folder, would let
	// wf deliver adopt it again.
	if (change.note && notePath && noteText !== null) {
		if (change.note.kind === 'aside') {
			// Into wf's own metadata, outside the round folder and its record: never posted, kept until reap.
			const aside = join(toplevel, '.wf', 'unposted-notes', `${at()}-${basename(notePath)}`);
			mkdirSync(join(toplevel, '.wf', 'unposted-notes'), { recursive: true });
			renameSync(notePath, aside);
			console.log(`wf ticket: the unposted tracker note ${state.note} is moved to ${aside.slice(toplevel.length + 1).replace(/\\/g, '/')}`);
		} else {
			writeFileSync(notePath, noteText.replace(new RegExp(`^## ${change.note.from}(?=\\s|$)`, 'm'), `## ${change.note.to}`));
		}
	}
	// writeState merges the patch over the state: `note: undefined` clears it (a deleted key would not).
	writeState(toplevel, () => change.fields);
	console.log(`wf ticket: ${change.said}`);
	if (change.pr) console.log(`wf ticket: PR ${change.pr.url} does not say this yet — add this line to its description:\n  ${change.pr.line}`);
	const ticketFile = join(toplevel, state.folder, TICKET_FILE);
	const heading = existsSync(ticketFile) ? ticketHeadingNote(readFileSync(ticketFile, 'utf8'), change.fields.ticketless ? [] : (change.fields.ids ?? [change.fields.id ?? ''])) : null;
	// Once the PR is open its title is set: the heading is said for the PR's title, and TICKET.md (in the
	// published record) is left alone.
	if (heading) console.error(`wf ticket: ${change.pr ? `${heading.replace(/: update it, since wf deliver titles the PR from it$/, '')}: the PR's title came from it, so retitle PR ${change.pr.url} if it names the old ticket (gh pr edit <n> --title …)` : heading}`);
}

const at = () => new Date().toISOString().replace(/[:.]/g, '-');
