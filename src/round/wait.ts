// wait.ts — `wf wait <log> [--until <regex>] [--timeout <minutes>] [--lines <n>]`: wait for a run that
// writes to <log> (a test suite, a check, a build started in the background) to end, and say how it
// ended: its exit status, the counts of its last summary line (`1 failed, 41 passed`) and its last lines.
//
// Why (tooling audit 30.11–17.12, §5 item 2): rounds' agents spent 91 agent-hours in sleep-and-check
// loops on background runs. 137 sleeps were 10 minutes or longer (`sleep 1790` the longest), and 47 of
// them went on after the run had already ended: up to 30 minutes of delay each. `wf wait` returns the
// moment the run writes its end line, and returns at once when the run had already ended.
//
// The end line: by default `[exit <code>]`, which the run writes itself when started as
// `(<command>; echo "[exit $?]") > <log> 2>&1 &`. That works for any command and carries its exit
// status. `--until <regex>` names another end line (a runner's summary, a server's ready line); a first
// capture group of digits in it is read as the exit status.
//
// Reading only: wf wait starts, stops and signals nothing, and needs no round (run.ts lets it run in any
// checkout). Without a pid it cannot tell a killed run from a slow one: a run that died without its end
// line waits until --timeout, and the timeout message says how long ago the log last grew.
import { closeSync, openSync, readSync, statSync } from 'node:fs';

/** The default end line: `[exit <code>]`, written by `(<command>; echo "[exit $?]") > <log> 2>&1`. */
export const WAIT_EXIT_LINE = /^\[exit (\d+)\]\s*$/;
/** `wf wait`'s own exit code when the run did not end in time: the code `timeout(1)` uses. */
export const WAIT_TIMED_OUT = 124;
/** `wf wait`'s own exit code for arguments it cannot use. */
export const WAIT_USAGE = 2;
const DEFAULT_TIMEOUT_MINUTES = 30;
const DEFAULT_LINES = 15;
// The counts can sit above the last lines (a runner that prints its summary, then a coverage table).
const KEPT_LINES = 200;

export const WAIT_USAGE_TEXT = `usage: wf wait <log> [--until <regex>] [--timeout <minutes>] [--lines <n>]
  Waits until <log> has a line that matches the end line, then prints how the run ended.
  Start the run so that it writes its exit status as its last line:
    (<command>; echo "[exit $?]") > <log> 2>&1 &
  --until <regex>      another end line; a first capture group of digits is the exit status
  --timeout <minutes>  give up after this time (default ${DEFAULT_TIMEOUT_MINUTES}); keep it under your tool-call limit
  --lines <n>          last lines of the log to print (default ${DEFAULT_LINES})
  Exit code: the run's exit status when the end line has one, else 0; ${WAIT_TIMED_OUT} when the run did not end in time.`;

export type WaitArgs = { log: string; until: RegExp; timeoutMs: number; lines: number };
export type ParsedWaitArgs = { ok: true; args: WaitArgs } | { ok: false; error: string };

/** Pure: `wf wait`'s arguments, or what is wrong with them. */
export function parseWaitArgs(argv: string[]): ParsedWaitArgs {
	const positional: string[] = [];
	let until = WAIT_EXIT_LINE;
	let timeoutMs = DEFAULT_TIMEOUT_MINUTES * 60_000;
	let lines = DEFAULT_LINES;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (!['--until', '--timeout', '--lines'].includes(arg)) {
			if (arg.startsWith('--')) return { ok: false, error: `unknown option ${arg}` };
			positional.push(arg);
			continue;
		}
		const value = argv[++i];
		if (value === undefined) return { ok: false, error: `${arg} needs a value` };
		if (arg === '--until') {
			try { until = new RegExp(value); } catch (e) { return { ok: false, error: `--until is not a regular expression: ${e instanceof Error ? e.message : String(e)}` }; }
		} else if (arg === '--timeout') {
			const minutes = Number(value);
			if (!Number.isFinite(minutes) || minutes <= 0) return { ok: false, error: `--timeout takes minutes above 0, not ${value}` };
			timeoutMs = Math.round(minutes * 60_000);
		} else {
			const n = Number(value);
			if (!Number.isInteger(n) || n < 0) return { ok: false, error: `--lines takes a whole number, not ${value}` };
			lines = n;
		}
	}
	if (positional.length !== 1) return { ok: false, error: positional.length ? `one log only, not ${positional.join(' ')}` : 'name the log the run writes to' };
	return { ok: true, args: { log: positional[0], until, timeoutMs, lines } };
}

// Colour codes and cursor moves that runners write to a terminal-like log.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
/** Pure: a log line as a person reads it: no colour codes, no carriage-return progress before the last. */
export const plainLine = (line: string): string => {
	const text = line.replace(ANSI, '').replace(/\r+$/, '');
	return text.slice(text.lastIndexOf('\r') + 1);
};

/** Pure: the exit status in an end line that matched `until` (its first capture group, if digits). */
export function endStatus(line: string, until: RegExp): { exit: number | null } | null {
	const m = until.exec(line);
	if (!m) return null;
	return { exit: m[1] !== undefined && /^\d+$/.test(m[1]) ? Number(m[1]) : null };
}

const COUNT = /(\d+)\s+(passed|failed|errors?|skipped|xfailed|xpassed|flaky|todo|pending|deselected)\b/gi;
/** Pure: the counts of the last test-summary line among `lines` (`1 failed, 41 passed`), or null. */
export function countsOf(lines: string[]): string | null {
	for (let i = lines.length - 1; i >= 0; i--) {
		const found = [...lines[i].matchAll(COUNT)].map((m) => `${m[1]} ${m[2].toLowerCase()}`);
		if (found.some((f) => / (passed|failed)$/.test(f))) return found.join(', ');
	}
	return null;
}

/** Reads a growing log in steps: only the bytes added since the last read, as complete lines. */
export class LogReader {
	readonly path: string;
	private offset = 0;
	private partial = '';
	private decoder: TextDecoder | null = null;
	private kept: string[] = [];
	exists = false;
	/** When the log last grew (or first appeared), in ms since the epoch; null before it appears. */
	grewAt: number | null = null;

	constructor(path: string) { this.path = path; }

	/** The complete lines added since the last call. A log that shrank was written again: read it from the start. */
	read(now: number): string[] {
		let size: number;
		try { size = statSync(this.path).size; } catch (e) {
			// Not there (yet): the run may not have opened it. Anything else is the caller's to see.
			if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
			throw e;
		}
		if (!this.exists) { this.exists = true; this.grewAt = now; }
		if (size < this.offset) { this.offset = 0; this.partial = ''; this.decoder = null; this.kept = []; }
		if (size === this.offset) return [];
		const bytes = Buffer.alloc(size - this.offset);
		const fd = openSync(this.path, 'r');
		let got: number;
		try { got = readSync(fd, bytes, 0, bytes.length, this.offset); } finally { closeSync(fd); }
		if (got === 0) return [];
		this.grewAt = now;
		const chunk = bytes.subarray(0, got);
		if (!this.decoder) {
			// PowerShell's `>` writes UTF-16LE with a byte-order mark; everything else here writes UTF-8.
			this.decoder = new TextDecoder(chunk[0] === 0xff && chunk[1] === 0xfe ? 'utf-16le' : 'utf-8');
		}
		this.offset += got;
		const text = this.partial + this.decoder.decode(chunk, { stream: true });
		const parts = text.split('\n');
		this.partial = parts.pop() ?? '';
		const lines = parts.map(plainLine);
		this.kept = [...this.kept, ...lines].slice(-KEPT_LINES);
		return lines;
	}

	/** The last lines read, the unfinished last line included. */
	tail(): string[] {
		const unfinished = plainLine(this.partial);
		return unfinished ? [...this.kept, unfinished] : [...this.kept];
	}
}

export type WaitResult =
	| { kind: 'ended'; exit: number | null; line: string; waitedMs: number; tail: string[] }
	| { kind: 'timeout'; seen: boolean; waitedMs: number; quietMs: number | null; tail: string[] };

/** Wait for `args.until` in `args.log`, polling every `pollMs`. Returns at once when the log already has it. */
export async function waitForRun(args: WaitArgs, opts: { pollMs?: number; now?: () => number } = {}): Promise<WaitResult> {
	const pollMs = opts.pollMs ?? 2000;
	const now = opts.now ?? Date.now;
	const reader = new LogReader(args.log);
	const start = now();
	for (;;) {
		for (const line of reader.read(now())) {
			const end = endStatus(line, args.until);
			if (end) return { kind: 'ended', exit: end.exit, line, waitedMs: now() - start, tail: reader.tail() };
		}
		const waitedMs = now() - start;
		if (waitedMs >= args.timeoutMs) {
			return { kind: 'timeout', seen: reader.exists, waitedMs, quietMs: reader.grewAt === null ? null : now() - reader.grewAt, tail: reader.tail() };
		}
		await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, args.timeoutMs - waitedMs)));
	}
}

/** Pure: a duration as a person reads it: `45s`, `12m 3s`, `1h 2m`. */
export function duration(ms: number): string {
	const s = Math.round(ms / 1000);
	if (s < 60) return `${s}s`;
	if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
	return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** Pure: what `wf wait` prints for a result. */
export function waitReport(result: WaitResult, args: WaitArgs): string {
	const out: string[] = [];
	if (result.kind === 'ended') {
		const status = result.exit === null ? `matched: ${result.line.trim()}` : `exit ${result.exit}`;
		const when = result.waitedMs < 1000 ? 'had already ended' : `ended after ${duration(result.waitedMs)} of waiting`;
		out.push(`wf wait: the run ${when} (${status})`);
	} else if (!result.seen) {
		out.push(`wf wait: no log at ${args.log} after ${duration(result.waitedMs)}. Check that the run started and writes there.`);
	} else {
		const quiet = result.quietMs === null ? '' : `; the log last grew ${duration(result.quietMs)} ago`;
		out.push(`wf wait: no end line (${args.until.source}) in ${args.log} after ${duration(result.waitedMs)}${quiet}.`);
		out.push('Still running, or it stopped without its end line. Run wf wait again, or read the log.');
	}
	const counts = countsOf(result.tail);
	if (counts) out.push(`counts: ${counts}`);
	const last = args.lines ? result.tail.slice(-args.lines) : [];
	if (last.length) out.push(`--- last ${last.length} lines of ${args.log} ---`, ...last);
	return out.join('\n');
}

/** Pure: `wf wait`'s own exit code: the run's status when known, 0 for an end line without one, 124 on timeout. */
export const waitExitCode = (result: WaitResult): number =>
	result.kind === 'timeout' ? WAIT_TIMED_OUT : (result.exit ?? 0);

export async function runWait(argv: string[]) {
	const parsed = parseWaitArgs(argv);
	if (!parsed.ok) {
		console.error(`wf wait: ${parsed.error}\n${WAIT_USAGE_TEXT}`);
		process.exitCode = WAIT_USAGE;
		return;
	}
	const result = await waitForRun(parsed.args);
	console.log(waitReport(result, parsed.args));
	process.exitCode = waitExitCode(result);
}
