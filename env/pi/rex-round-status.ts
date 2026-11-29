// Pi extension: show on the Rex tab when the wf round in this session's checkout needs Shay (#259).
//
// Why a Pi extension: `wf next` runs inside Pi's bash tool, whose output Pi captures, so wf itself cannot
// write to the pane (measured 2026-11-28, PR #264). Pi owns the pane's output for as long as it runs, so
// it reports a second Program Status record (OSC 7501) with id `wf` beside Pi's own root record. Rex keeps
// a `blocked` record while the program that wrote it runs and drops it when Pi exits or a shell prompt
// returns; that lifetime was the chosen trade (Inbox, 2026-11-28: "Pi extension" over a watcher process).
//
// The record comes from the round's durable state (<checkout>/.wf/state.json), read the way
// `wf status --all` groups rounds (src/round/status.ts): `held`, `waiting on you` (waiting_on === 'user'),
// or running. Running rounds report nothing of their own; Pi's root record already says it works. The
// message names the round and its step only, never question text.
//
// Installed by a one-line loader, ~/.pi/agent/extensions/wf-rex-round-status.ts, that re-exports this
// file from the installed copy (~/.local/share/wf), so it updates with wf.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** What the wf record on the Rex tab says; null clears it. */
export type RoundBadge = { readonly state: 'blocked' | 'idle'; readonly kind?: 'question' | 'permission'; readonly message: string };

const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Pure: the badge for a parsed `.wf/state.json`, or null when the round needs nothing from Shay. */
export function roundBadge(state: unknown): RoundBadge | null {
	if (!record(state) || typeof state.step !== 'string') return null;
	const name = typeof state.id === 'string' ? state.id : typeof state.round === 'string' ? state.round : 'round';
	if (state.step === 'held') return { state: 'idle', message: `${name}: held` };
	if (state.waiting_on !== 'user') return null;
	// An open question needs a typed answer; any other wait (agreement, review, merge) is an approval.
	const asking = Array.isArray(state.questions) && state.questions.length > 0;
	return { state: 'blocked', kind: asking ? 'question' : 'permission', message: `${name}: waiting on you (${state.step})` };
}

/** Pure: the OSC 7501 report for the wf record (`id=wf`); a null badge clears only that record. */
export function formatRoundRecord(badge: RoundBadge | null): string {
	if (!badge) return '\x1b]7501;state=clear:id=wf\x1b\\';
	// Free text is base64 of one line without control characters (OSC 7501 Syntax).
	const msg = Buffer.from(badge.message.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 200), 'utf8').toString('base64');
	return `\x1b]7501;state=${badge.state}:id=wf:app=wf${badge.kind ? `:kind=${badge.kind}` : ''}:msg=${msg}\x1b\\`;
}

/** The round state of a checkout, or null when it holds no round or the file is unreadable mid-write. */
export function readRoundState(checkout: string): unknown {
	try { return JSON.parse(readFileSync(join(checkout, '.wf', 'state.json'), 'utf8')); }
	catch { return null; /* no round here, or a write in progress: the next poll reads it */ }
}

// The subset of Pi's ExtensionAPI this uses. Typed here: Pi's package is not a wf dependency.
type Ctx = { cwd: string; mode?: string };
type PiApi = { on: (event: string, handler: (event: unknown, ctx: Ctx) => unknown) => void };

const POLL_MS = 30_000;

export default function rexRoundStatus(pi: PiApi): void {
	if (!process.env.REX_BLOCK) return; // only a Rex terminal reads these records
	let checkout: string | null = null;
	let last: string | null = null;
	let timer: ReturnType<typeof setInterval> | null = null;
	const report = () => {
		if (!checkout) return;
		const sequence = formatRoundRecord(roundBadge(readRoundState(checkout)));
		if (sequence === last) return;
		// A clear before anything was shown is skipped: no record of ours exists yet.
		if (last === null && sequence === formatRoundRecord(null)) { last = sequence; return; }
		last = sequence;
		process.stdout.write(sequence);
	};
	pi.on('session_start', (_event, ctx) => {
		if (ctx.mode !== undefined && ctx.mode !== 'tui') return; // print and RPC modes do not own a pane
		const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: ctx.cwd, encoding: 'utf8', windowsHide: true });
		checkout = top.status === 0 ? top.stdout.trim() : null;
		if (!checkout) return;
		report();
		// Another session can answer or approve; the poll picks that up without a turn here.
		timer = setInterval(report, POLL_MS);
		timer.unref?.();
	});
	pi.on('agent_settled', () => report());
	pi.on('session_shutdown', () => {
		if (timer) clearInterval(timer);
		timer = null;
		if (last !== null && last !== formatRoundRecord(null)) process.stdout.write(formatRoundRecord(null));
		last = null;
		checkout = null;
	});
}
