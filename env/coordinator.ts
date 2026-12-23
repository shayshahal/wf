// env/coordinator.ts — the Inbox threads a round starts go under Shay's Plannotator Inbox coordinator, by themselves.
//
// Shay runs rounds as T3 subagents and made one Inbox chat their coordinator (2026-12-14). A round's threads belong
// to the round's own session, and only the coordinator's session may run `plannotator inbox coordinator adopt`, so a
// script adopted them after the fact (~/work/jx-race-audit/open-questions.py, run on every round notice). Shay chose
// to have wf do it as it posts (2026-12-14):
//   - a send that starts a thread (a question, T1, T2, the merge card) records it in a ledger (trackRoundThread,
//     plugged into the Inbox adapter's onThread);
//   - a detached `wf coordinator drain` adopts it, sets its status line, rewrites the line when the round's step or
//     wait changes (seams.roundChanged, from writeState), and marks it done once the round is merged or reaped.
// The verbs run AS the coordinator's session (`--session` from the config): wf acts for that session, as Shay asked,
// and only with adopt, status and done. Nothing else goes out in its name.
// Never in a round's way: the round's process only writes the ledger and starts the drain. A call the Inbox refuses
// or rate-limits (10 adopts and 10 dones a minute per coordinator, 6 status lines a minute per thread:
// COORDINATOR_AGENT_RATES, Plannotator 0.29.31) is logged and tried again later, never thrown. Adopted threads never
// count toward the coordinator's open-thread or daily-start caps (those are for `start` and `send`).
// Without ~/.config/wf/coordinator.json ({ "session": "<host>:<id>", "thread": "msg_…" }) nothing happens.
// Once the round's PR is published (state.pr_handoff), the drain also attaches it to each thread (`plannotator inbox
// pulls add`), so the coordinator lists the thread In review rather than Stuck while the PR is open: an open PR
// outranks an agent the Inbox thinks ended (coordinator-groups.ts, 0.29.31; Shay, 2026-12-14). Only an agent in the
// thread may change its PRs (`not_in_thread`), so this call runs as the session that posted the thread, recorded when
// it was posted. It only adds: a PR closed unmerged stays on the thread.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { seams } from '../src/seams.ts';
import { readState } from '../src/round/state.ts';
import { plannotatorBin } from './adapters/plannotator.ts';

/** The coordinator: its chat's own agent session (`pi:01a2…`) and its chat's thread. */
export type CoordinatorConfig = { session: string; thread: string };

/** Where the config, the ledger and the log are. The environment names others, so a selfcheck never touches Shay's. */
export type CoordinatorPlace = { config: string; dir: string };
export function coordinatorPlace(env: NodeJS.ProcessEnv = process.env, home = homedir()): CoordinatorPlace {
	return {
		config: env.WF_COORDINATOR_CONFIG || join(home, '.config', 'wf', 'coordinator.json'),
		dir: env.WF_COORDINATOR_DIR || join(home, '.local', 'state', 'wf', 'coordinator'),
	};
}

/** One round thread wf looks after for the coordinator. Times are ISO. */
export type ThreadEntry = {
	thread: string;
	/** The round's worktree, as worktreeKey writes it. */
	worktree: string;
	/** The round's name (state.round) when the thread was posted: a later round in the same checkout is another. */
	round: string | null;
	added: string;
	/** The Inbox session that posted the thread (`t3:<thread>`, `pi:<id>`): the one that may attach the round's PR. */
	poster?: string | null;
	/** The round's PR wf attached to the thread, as owner/repo#N. */
	pr?: string;
	/** A PR wf could not attach and no longer tries to, and why; the coordinator's own calls go on. */
	pr_skipped?: { ref: string; why: string };
	adopted?: string;
	/** The status line the coordinator shows now, as wf last set it. */
	line?: string;
	done?: string;
	/** No call before this: rate-limited, or backing off after a failure. */
	retry_at?: string;
	failures?: number;
	last_error?: string;
	/** wf no longer looks after it, and why (released by hand, a refusal that will not change, too many failures). */
	ended?: { at: string; why: string };
};

// ── pure

/** The config file's text as a config, or why it is not one. */
export function parseConfig(text: string): CoordinatorConfig | { why: string } {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (e) {
		return { why: `not JSON (${e instanceof Error ? e.message : String(e)})` };
	}
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { why: 'not a JSON object' };
	const { session, thread } = raw as Record<string, unknown>;
	if (typeof session !== 'string' || !/^[a-z0-9-]+:\S+$/.test(session)) return { why: 'session: the coordinator chat\'s own agent session, as <host>:<id> (pi:01a2…)' };
	if (typeof thread !== 'string' || !/^msg_[0-9A-Za-z]+$/.test(thread)) return { why: 'thread: the coordinator chat\'s thread id (msg_…)' };
	return { session, thread };
}

/** A worktree path as the ledger keys it: one spelling for git's C:/… and resolve's C:\…. */
export function worktreeKey(path: string, platform: NodeJS.Platform = process.platform): string {
	const p = resolve(path).replace(/\\/g, '/');
	return platform === 'win32' ? p.toLowerCase() : p;
}

/** The round in a worktree now: its name, step and wait; gone (no round record: reaped); or unreadable. */
export type RoundNow =
	| { kind: 'live'; round: string | null; step: string | null; waiting: string | null; pr?: string | null }
	| { kind: 'gone' }
	| { kind: 'unreadable'; why: string };

export function roundNow(worktree: string): RoundNow {
	try {
		const s = readState(worktree);
		return s ? { kind: 'live', round: s.round ?? null, step: s.step ?? null, waiting: s.waiting_on ?? null, pr: pullRef(s.pr_handoff?.url ?? s.delivery?.url ?? null) } : { kind: 'gone' };
	} catch (e) {
		return { kind: 'unreadable', why: e instanceof Error ? e.message : String(e) };
	}
}

/** A GitHub PR url (DeliveryReceipt.url) as the Inbox's ref, owner/repo#N; null for anything else. */
export function pullRef(url: string | null): string | null {
	const m = url ? /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)$/.exec(url) : null;
	return m ? `${m[1]}/${m[2]}#${m[3]}` : null;
}

/** The Inbox session a send from this environment is filed under: the T3 thread first, as inboxSessionEnv names it. */
export function posterSession(env: NodeJS.ProcessEnv): string | null {
	const t3 = env.T3CODE_THREAD_ID?.trim();
	if (t3) return `t3:${t3}`;
	const tag = env.PLANNOTATOR_SESSION_TAG?.trim();
	if (tag && tag.includes(':')) return tag;
	const pi = env.PI_SESSION_ID?.trim();
	if (pi) return `pi:${pi}`;
	const codex = env.CODEX_THREAD_ID?.trim();
	return codex ? `codex:${codex}` : null;
}

// The Inbox cuts a status line at 120 characters (COORDINATOR_CAPS.status_line).
const LINE_MAX = 120;
const clip = (line: string) => (line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1)}…` : line);

/**
 * What the coordinator should show for the thread: the status line, and whether its work is finished. The line is
 * the one open-questions.py wrote, so the coordinator's list reads the same before and after the move. null: the
 * round's record cannot be read now, so nothing changes.
 */
export type Wanted = { line: string; done: boolean; pr?: string | null };
export function wantedOf(e: ThreadEntry, now: RoundNow): Wanted | null {
	if (now.kind === 'unreadable') return null;
	const name = e.round ?? (now.kind === 'live' ? now.round : null) ?? 'round';
	if (now.kind === 'gone' || (e.round !== null && now.round !== null && now.round !== e.round)) return { line: clip(`${name}: reaped; nothing waits on you`), done: true };
	if (now.step === 'merged') return { line: clip(`${name}: merged; nothing waits on you`), done: true };
	return { line: clip(`${name}: step ${now.step ?? 'not set'}; ${now.waiting === 'user' ? 'waits on you' : 'nothing waits on you'}`), done: false, pr: now.pr ?? null };
}

/** One call wf runs: the coordinator's three verbs, and attaching the round's PR as the thread's own poster. */
export type CoordinatorCall =
	| { verb: 'adopt' | 'done'; thread: string }
	| { verb: 'status'; thread: string; line: string }
	| { verb: 'pulls'; thread: string; ref: string; session: string };

/**
 * The next call for a thread: adopt it, then set its line, then mark it done once finished. `unadopted`: the round
 * finished before the thread was ever adopted, so there is nothing to show the person. null: nothing to do now.
 */
export function nextCall(e: ThreadEntry, wanted: Wanted | null, now: number): CoordinatorCall | 'unadopted' | null {
	if (e.done || e.ended || !wanted) return null;
	if (e.retry_at && Date.parse(e.retry_at) > now) return null;
	if (!e.adopted) return wanted.done ? 'unadopted' : { verb: 'adopt', thread: e.thread };
	// The PR, while the work is open: once merged or reaped the thread is done, and the PR would change nothing.
	// A thread recorded before wf kept its poster has no one who may attach it.
	if (!wanted.done && wanted.pr && e.poster && e.pr !== wanted.pr && e.pr_skipped?.ref !== wanted.pr) return { verb: 'pulls', thread: e.thread, ref: wanted.pr, session: e.poster };
	if (e.line !== wanted.line) return { verb: 'status', thread: e.thread, line: wanted.line };
	return wanted.done ? { verb: 'done', thread: e.thread } : null;
}

/** What one `plannotator inbox coordinator` run printed. `error`: it did not run, or ran out of time. */
export type CallResult = { status: number | null; stdout: string; stderr: string; error?: string };
export type CallOutcome =
	| { kind: 'ok' }
	| { kind: 'later'; afterS: number; why: string }
	| { kind: 'retry'; why: string }
	| { kind: 'stop'; why: string };

// Refusals that the same call will meet again (inbox-coordinator-run.ts, coordinator.ts addRefusal, 0.29.31).
// thread_not_managed on status or done: the thread left the coordinator's list (the person or the coordinator
// released it), and wf does not take it back.
// not_in_thread: the session that posted is not an agent of the thread (any longer) and may not change its PRs
// (inbox-mcp-pulls.ts changePullsAsAgent).
const FINAL_CODES = new Set(['thread_not_found', 'ghost_thread', 'already_coordinator', 'not_looked_after', 'thread_held', 'thread_not_managed', 'validation_error', 'coordinator_ended', 'coordinator_not_found', 'invalid_session', 'not_in_thread']);

/** What a run means for the thread. The CLI refuses with `<code>: <message>` on stderr and exits 1; 2 is bad usage. */
export function outcomeOf(r: CallResult): CallOutcome {
	if (r.error) return { kind: 'retry', why: r.error };
	if (r.status === 0) return { kind: 'ok' };
	const said = (r.stderr.trim() || r.stdout.trim()).split('\n')[0]?.trim() ?? '';
	const code = /^([a-z][a-z0-9_]*): /.exec(said)?.[1] ?? null;
	if (code === 'rate_limited') {
		// "Too many in a minute. It works again in 12 s." (inbox-coordinator-agent.ts); a minute when it does not say.
		const m = /in (\d+) (s|min|h)\b/.exec(said);
		const seconds = m ? Number(m[1]) * (m[2] === 'h' ? 3600 : m[2] === 'min' ? 60 : 1) : 60;
		return { kind: 'later', afterS: seconds + 1, why: said };
	}
	if (r.status === 2 || (code !== null && FINAL_CODES.has(code))) return { kind: 'stop', why: said || `exit ${String(r.status)}` };
	return { kind: 'retry', why: said || `exit ${String(r.status)}` };
}

/** After this many failed tries in a row, wf stops looking after the thread and says so in the log. */
export const MAX_FAILURES = 8;

/** The entry after a call. A failure backs off 1, 2, 4 … minutes (at most an hour) and ends after MAX_FAILURES. */
// A PR that cannot be attached ends only the PR's attempt: the coordinator's adopt, status and done go on.
export function applied(e: ThreadEntry, call: CoordinatorCall, o: CallOutcome, now: number): ThreadEntry {
	const at = new Date(now).toISOString();
	const settled: ThreadEntry = { ...e };
	delete settled.retry_at;
	delete settled.last_error;
	delete settled.failures;
	if (o.kind === 'ok') {
		if (call.verb === 'adopt') return { ...settled, adopted: at };
		if (call.verb === 'status') return { ...settled, line: call.line };
		if (call.verb === 'pulls') return { ...settled, pr: call.ref };
		return { ...settled, done: at };
	}
	if (o.kind === 'later') return { ...e, retry_at: new Date(now + o.afterS * 1000).toISOString(), last_error: o.why };
	if (o.kind === 'stop') return call.verb === 'pulls' ? { ...settled, pr_skipped: { ref: call.ref, why: o.why } } : { ...e, ended: { at, why: `${call.verb}: ${o.why}` } };
	const failures = (e.failures ?? 0) + 1;
	if (failures >= MAX_FAILURES && call.verb === 'pulls') return { ...settled, pr_skipped: { ref: call.ref, why: `failed ${failures} times; last: ${o.why}` } };
	if (failures >= MAX_FAILURES) return { ...e, failures, last_error: o.why, ended: { at, why: `${call.verb} failed ${failures} times; last: ${o.why}` } };
	return { ...e, failures, last_error: o.why, retry_at: new Date(now + Math.min(2 ** (failures - 1), 60) * 60_000).toISOString() };
}

// The variables the Plannotator CLI reads a shell's own session from (SESSION_VARIABLES, apps/hook/server/
// inbox-call-command.ts, 0.29.31). With one of them set, `--session <coordinator>` is refused as session_mismatch
// ("Do not drop --session…"; measured from a T3 thread, 2026-12-14), and a round's shell always names its own.
export const SESSION_VARIABLES = ['PLANNOTATOR_SESSION_TAG', 'T3CODE_THREAD_ID', 'PI_SESSION_ID', 'CODEX_THREAD_ID', 'QWEN_CODE_SESSION_ID', 'PLANNOTATOR_VIBE_SESSION', 'DSH_SESSION_ID', 'DSH_PLANNOTATOR_SESSION_ID', 'DSH_PLANNOTATOR_SESSION_FOR'];

/** The environment of a coordinator call: no variable names a session, so `--session` alone says who acts. */
export function coordinatorEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const out = { ...env };
	for (const name of SESSION_VARIABLES) delete out[name];
	return out;
}

/** The CLI's arguments for a call: a coordinator verb as the coordinator's session, a PR as the thread's poster. */
export function callArgs(call: CoordinatorCall, session: string): string[] {
	if (call.verb === 'pulls') return ['inbox', 'pulls', 'add', '--session', call.session, call.thread, call.ref];
	return ['inbox', 'coordinator', call.verb, call.thread, ...(call.verb === 'status' ? [call.line] : []), '--session', session];
}

// ── files: the ledger, its lock, the log

const LEDGER = 'threads.json';
const LOG = 'coordinator.log';
const LOG_MAX = 512 * 1024;
// A finished entry stays a month, for `wf coordinator` and the log to agree.
const KEEP_MS = 30 * 24 * 60 * 60_000;

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Append a line to the log. Never throws: the log is how a failure is seen, not a reason to fail. */
export function log(dir: string, line: string): void {
	try {
		mkdirSync(dir, { recursive: true });
		const file = join(dir, LOG);
		if (existsSync(file) && statSync(file).size > LOG_MAX) renameSync(file, `${file}.1`);
		appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
	} catch {
		// No log to write to: nothing else can be said, and the round goes on.
	}
}

/** The config, or null when there is none (the feature is off) or it is malformed (logged). */
export function readConfig(place: CoordinatorPlace): CoordinatorConfig | null {
	let text: string;
	try {
		text = readFileSync(place.config, 'utf8');
	} catch {
		return null; // no config: wf keeps no coordinator on this machine
	}
	const parsed = parseConfig(text);
	if ('why' in parsed) {
		log(place.dir, `config ${place.config}: ${parsed.why}; nothing is adopted until it is fixed`);
		return null;
	}
	return parsed;
}

export function readLedger(dir: string): ThreadEntry[] {
	let text: string;
	try {
		text = readFileSync(join(dir, LEDGER), 'utf8');
	} catch {
		return []; // no ledger yet: no thread tracked
	}
	try {
		const raw = JSON.parse(text) as { threads?: unknown };
		return Array.isArray(raw.threads) ? (raw.threads as ThreadEntry[]).filter((t) => typeof t?.thread === 'string' && typeof t.worktree === 'string') : [];
	} catch (e) {
		// Kept aside, not overwritten: the next write starts a new ledger, and the old one can still be read.
		const aside = join(dir, `${LEDGER}.corrupt-${Date.now()}`);
		try { renameSync(join(dir, LEDGER), aside); } catch { /* another process moved it first */ }
		log(dir, `ledger was not JSON (${e instanceof Error ? e.message : String(e)}); kept as ${aside}`);
		return [];
	}
}

/**
 * Run `fn` holding the lock folder `lock`. A lock older than `staleMs` is one a dead process left. null when another
 * holds it past `waitMs`.
 */
function withLock<T>(lock: string, o: { staleMs: number; waitMs: number }, fn: () => T): T | null {
	const deadline = Date.now() + o.waitMs;
	for (;;) {
		try {
			mkdirSync(lock);
			break;
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
			let age = 0;
			try { age = Date.now() - statSync(lock).mtimeMs; } catch { /* let go of between the two calls: try again */ }
			if (age > o.staleMs) {
				rmSync(lock, { recursive: true, force: true });
				continue;
			}
			if (Date.now() >= deadline) return null;
			sleepSync(15 + Math.floor(Math.random() * 20));
		}
	}
	try {
		return fn();
	} finally {
		rmSync(lock, { recursive: true, force: true });
	}
}

/** Rewrite the ledger under its lock. The threads after, or null when the lock stayed busy (logged). */
export function updateLedger(dir: string, fn: (threads: ThreadEntry[]) => ThreadEntry[], now = Date.now()): ThreadEntry[] | null {
	mkdirSync(dir, { recursive: true });
	const result = withLock(join(dir, `${LEDGER}.lock`), { staleMs: 30_000, waitMs: 5_000 }, () => {
		const next = fn(readLedger(dir)).filter((t) => !(t.done ?? t.ended?.at) || now - Date.parse((t.done ?? t.ended?.at)!) < KEEP_MS);
		const temp = join(dir, `${LEDGER}.${process.pid}.tmp`);
		writeFileSync(temp, `${JSON.stringify({ threads: next }, null, 1)}\n`);
		// Windows refuses the rename while a reader holds the file open, for a moment (state.ts replaceStateFile).
		for (let tries = 0; ; tries++) {
			try {
				renameSync(temp, join(dir, LEDGER));
				break;
			} catch (e) {
				const code = (e as NodeJS.ErrnoException).code;
				if ((code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') || tries >= 100) {
					rmSync(temp, { force: true });
					throw e;
				}
				sleepSync(10);
			}
		}
		return next;
	});
	if (result === null) log(dir, 'ledger busy for 5 s; this change was not written');
	return result;
}

// ── the round's side: record, and start the drain

/** How the round's process reaches the drain. Replaceable, so a selfcheck runs no process of its own. */
export type Hooks = { place: CoordinatorPlace; kick: (place: CoordinatorPlace) => void; warn?: (line: string) => void };
const realHooks = (): Hooks => ({ place: coordinatorPlace(), kick: kickDrain });

/**
 * Start `wf coordinator drain` detached, with no session variable: it outlives this command, and the round never
 * waits for it. It runs from the coordinator's folder, outside every round, with the entry that runs now.
 */
export function kickDrain(place: CoordinatorPlace): void {
	mkdirSync(place.dir, { recursive: true });
	const child = spawn(process.execPath, [seams.entry, 'coordinator', 'drain'], {
		cwd: place.dir,
		detached: true,
		stdio: 'ignore',
		windowsHide: true,
		env: { ...coordinatorEnv(process.env), WF_COORDINATOR_CONFIG: place.config, WF_COORDINATOR_DIR: place.dir },
	});
	child.on('error', (e) => log(place.dir, `could not start the drain: ${e.message}`));
	child.unref();
}

/** The Inbox adapter's onThread: a round's send started `thread`. Record it and start the drain. Never throws. */
export function trackRoundThread(o: { worktree: string; thread: string }, hooks: Hooks = realHooks()): void {
	try {
		const config = readConfig(hooks.place);
		if (!config || o.thread === config.thread) return;
		// A thread no session the Inbox knows posted (a round run from Pi Roam: no T3 thread, no pi session in its
		// shell) has no agent the coordinator could follow: adopting it failed `not_a_coordinator` and was retried until
		// the round ended (JX-1879, 2026-12-21). That round's own harness follows it instead (Pi Roam's wf bridge).
		const poster = posterSession(process.env);
		if (poster === null) {
			log(hooks.place.dir, `skip ${o.thread}: posted by no session the Inbox knows (a round run outside T3 and pi); not the coordinator's`);
			return;
		}
		let round: string | null = null;
		try { round = readState(o.worktree)?.round ?? null; } catch { /* an unreadable record: the drain reads it again */ }
		const at = new Date().toISOString();
		const trouble = coordinatorTrouble(readLedger(hooks.place.dir));
		if (trouble) (hooks.warn ?? console.error)(trouble);
		const entry: ThreadEntry = { thread: o.thread, worktree: worktreeKey(o.worktree), round, added: at, poster };
		const written = updateLedger(hooks.place.dir, (threads) => threads.some((t) => t.thread === o.thread) ? threads : [...threads, entry]);
		if (written === null) return;
		hooks.kick(hooks.place);
	} catch (e) {
		log(hooks.place.dir, `track ${o.thread}: ${e instanceof Error ? e.message : String(e)}`);
	}
}

/** seams.roundChanged: the round at `worktree` moved (step, wait, reaped). Start the drain if it has threads here. */
export function coordinatorRoundChanged(worktree: string, hooks: Hooks = realHooks()): void {
	try {
		if (!readConfig(hooks.place)) return;
		const key = worktreeKey(worktree);
		if (readLedger(hooks.place.dir).some((t) => t.worktree === key && !t.done && !t.ended)) hooks.kick(hooks.place);
	} catch (e) {
		log(hooks.place.dir, `round changed at ${worktree}: ${e instanceof Error ? e.message : String(e)}`);
	}
}

// ── the drain

/** A drain lives at most this long, sleeping through rate limits; whatever is left waits for the next start. */
export const DRAIN_LIFETIME_MS = 10 * 60_000;

export type DrainDeps = {
	config: CoordinatorConfig;
	dir: string;
	call: (c: CoordinatorCall) => CallResult | Promise<CallResult>;
	round?: (worktree: string) => RoundNow;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	lifetimeMs?: number;
};

const describe = (c: CoordinatorCall) => (c.verb === 'status' ? `status ${c.thread} "${c.line}"` : c.verb === 'pulls' ? `pulls add ${c.ref} to ${c.thread} as ${c.session}` : `${c.verb} ${c.thread}`);

/** One look at every open thread: at most one call each. How many calls, and when the next delayed one is due. */
async function pass(d: DrainDeps, now: () => number): Promise<{ calls: number; wakeAt: number | null }> {
	const round = d.round ?? roundNow;
	let calls = 0;
	let wakeAt: number | null = null;
	for (const e of readLedger(d.dir)) {
		if (e.done || e.ended) continue;
		const wanted = wantedOf(e, round(e.worktree));
		const t = now();
		if (wanted && e.retry_at && Date.parse(e.retry_at) > t) {
			wakeAt = Math.min(wakeAt ?? Infinity, Date.parse(e.retry_at));
			continue;
		}
		const call = nextCall(e, wanted, t);
		if (call === null) continue;
		if (call === 'unadopted') {
			updateLedger(d.dir, (ts) => ts.map((x) => (x.thread === e.thread ? { ...x, ended: { at: new Date(t).toISOString(), why: 'the round finished before the thread was adopted' } } : x)));
			log(d.dir, `${e.thread} (${e.round ?? '?'}): the round finished before it was adopted; left alone`);
			continue;
		}
		let result: CallResult;
		try {
			result = await d.call(call);
		} catch (err) {
			result = { status: null, stdout: '', stderr: '', error: err instanceof Error ? err.message : String(err) };
		}
		calls++;
		const outcome = outcomeOf(result);
		const after = now();
		const written = updateLedger(d.dir, (ts) => ts.map((x) => (x.thread === e.thread ? applied(x, call, outcome, after) : x)));
		const entry = written?.find((x) => x.thread === e.thread);
		const said = outcome.kind === 'ok' ? 'ok'
			: call.verb === 'pulls' && entry?.pr_skipped?.ref === call.ref ? `PR left off the thread: ${entry.pr_skipped.why}`
			: outcome.kind === 'stop' ? `refused, left alone: ${outcome.why}`
			: entry?.ended ? `gave up: ${entry.ended.why}`
			: `${outcome.why}; again after ${entry?.retry_at ?? '?'}`;
		log(d.dir, `${describe(call)} (${e.round ?? '?'}): ${said}`);
		if (entry?.retry_at && !entry.ended) wakeAt = Math.min(wakeAt ?? Infinity, Date.parse(entry.retry_at));
	}
	return { calls, wakeAt };
}

/** Whether a thread has a call to make now. */
function due(d: DrainDeps, now: number): boolean {
	const round = d.round ?? roundNow;
	return readLedger(d.dir).some((e) => !e.done && !e.ended && nextCall(e, wantedOf(e, round(e.worktree)), now) !== null);
}

// The drain lock: a folder with its holder's pid. A holder that died is seen by its pid; a pid reused past the
// drain's lifetime is seen by age.
function takeDrainLock(dir: string, lifetimeMs: number): (() => void) | null {
	const lock = join(dir, 'drain.lock');
	const owner = join(lock, 'owner.json');
	mkdirSync(dir, { recursive: true });
	for (let tries = 0; tries < 2; tries++) {
		try {
			mkdirSync(lock);
			writeFileSync(owner, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
			return () => rmSync(lock, { recursive: true, force: true });
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
			let holder: { pid?: number; at?: string } = {};
			try { holder = JSON.parse(readFileSync(owner, 'utf8')) as typeof holder; } catch { /* written in a moment, or never: the age decides */ }
			let alive = false;
			if (typeof holder.pid === 'number') {
				try { process.kill(holder.pid, 0); alive = true; } catch (k) { alive = (k as NodeJS.ErrnoException).code === 'EPERM'; }
			}
			let age = 0;
			try { age = Date.now() - statSync(lock).mtimeMs; } catch { /* let go of between the two calls */ }
			const stale = age > lifetimeMs + 5 * 60_000 || (typeof holder.pid === 'number' ? !alive : age > 30_000);
			if (!stale) return null;
			rmSync(lock, { recursive: true, force: true });
		}
	}
	return null;
}

/**
 * Bring every open thread to what its round says, one call at a time, until nothing is due. A rate limit or a failure
 * puts the thread off (applied) and the drain sleeps until it is due, within its lifetime. One drain at a time: a
 * second one leaves at once, and the first looks again after it lets go of the lock, so what the second was started
 * for is not lost.
 */
export async function drain(d: DrainDeps): Promise<{ calls: number }> {
	const now = d.now ?? Date.now;
	const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	const lifetime = d.lifetimeMs ?? DRAIN_LIFETIME_MS;
	const until = now() + lifetime;
	let calls = 0;
	for (let turn = 0; turn < 5; turn++) {
		const release = takeDrainLock(d.dir, lifetime);
		if (!release) return { calls };
		try {
			for (let round = 0; round < 200; round++) {
				const p = await pass(d, now);
				calls += p.calls;
				if (p.calls) continue;
				if (p.wakeAt === null || p.wakeAt > until) break;
				await sleep(Math.max(0, p.wakeAt - now()));
			}
		} finally {
			release();
		}
		if (now() >= until || !due(d, now())) return { calls };
	}
	return { calls };
}

/** Run the Plannotator CLI, with no session of this shell's own. */
export function runPlannotator(dir: string): (args: string[]) => CallResult {
	return (args) => {
		const bin = plannotatorBin();
		if (!bin) return { status: null, stdout: '', stderr: '', error: 'plannotator is not installed or not on PATH' };
		const r = spawnSync(bin, args, { cwd: dir, env: coordinatorEnv(process.env), encoding: 'utf8', timeout: 60_000, windowsHide: true });
		return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ...(r.error ? { error: r.error.message } : {}) };
	};
}

const NOT_COORDINATOR = 'not_a_coordinator';

/**
 * Pure: the sessions Plannotator lists as agents of the coordinator's chat (`plannotator inbox agents list --json`),
 * the last seen first, as `<host>:<id>`.
 */
export function chatSessions(agentsJson: string, chat: string): string[] {
	let raw: unknown;
	try { raw = JSON.parse(agentsJson); } catch { return []; /* no JSON is no list: the caller says none was found */ }
	const agents = (raw as { agents?: unknown } | null)?.agents ?? raw;
	if (!Array.isArray(agents)) return [];
	return (agents as { id?: unknown; host?: unknown; thread?: { id?: unknown } | null; last_seen_at?: unknown }[])
		.filter((a) => typeof a?.id === 'string' && typeof a.host === 'string' && a.thread?.id === chat)
		.sort((a, b) => String(b.last_seen_at ?? '').localeCompare(String(a.last_seen_at ?? '')))
		.map((a) => `${String(a.host)}:${String(a.id)}`);
}

/** Write the session the config names, keeping whatever else the file holds. */
export function saveCoordinatorSession(place: CoordinatorPlace, session: string): void {
	const raw = JSON.parse(readFileSync(place.config, 'utf8')) as Record<string, unknown>;
	const temp = `${place.config}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify({ ...raw, session }, null, 2)}\n`);
	renameSync(temp, place.config);
}

/**
 * Run one call as the coordinator's session. That session changes: a new session in the coordinator's chat takes over,
 * and the one the config names is refused `not_a_coordinator` from then on (three sessions in nine days; from
 * 2026-12-17 to 12-23 every round's thread was refused, and only the log said so). On that refusal wf asks the Inbox
 * which sessions are in the chat, takes the one the Inbox accepts as its coordinator (`coordinator list`, read only),
 * saves it in the config and makes the call again. It looks once per drain.
 */
export function coordinatorCall(config: CoordinatorConfig, place: CoordinatorPlace, run: (args: string[]) => CallResult = runPlannotator(place.dir)): (c: CoordinatorCall) => CallResult {
	let session = config.session;
	let looked = false;
	return (c) => {
		const first = run(callArgs(c, session));
		// A PR is attached as the thread's poster: its refusal says nothing of the coordinator.
		if (looked || c.verb === 'pulls' || first.status === 0 || !first.stderr.trim().startsWith(`${NOT_COORDINATOR}:`)) return first;
		looked = true;
		const listed = run(['inbox', 'agents', 'list', '--json']);
		const found = chatSessions(listed.status === 0 ? listed.stdout : '', config.thread)
			.find((s) => s !== session && run(['inbox', 'coordinator', 'list', '--session', s]).status === 0);
		if (!found) {
			log(place.dir, `no session of the chat ${config.thread} is the coordinator now (the config names ${session}); threads wait until one is`);
			return first;
		}
		log(place.dir, `the coordinator's session is ${found} now, not ${session}; saved in ${place.config}`);
		session = found;
		try { saveCoordinatorSession(place, found); } catch (e) { log(place.dir, `could not save it: ${e instanceof Error ? e.message : String(e)}`); }
		return run(callArgs(c, session));
	};
}

/** Pure: what to tell the round when the Inbox refused wf as the coordinator the last time it tried, or null. */
export function coordinatorTrouble(threads: readonly ThreadEntry[]): string | null {
	const last = threads.at(-1);
	const why = last?.ended?.why ?? last?.last_error ?? '';
	if (last?.adopted || !why.includes(NOT_COORDINATOR)) return null;
	return 'wf: round threads are not reaching the person\'s Inbox coordinator: no session it knows runs that chat. Tell the person (`wf coordinator` lists the threads); the round goes on.';
}

// ── wf coordinator

const USAGE = 'usage: wf coordinator (what wf looks after for the Inbox coordinator) · wf coordinator drain (bring it up to date now; wf starts it by itself)';

/** Pure: one ledger line for `wf coordinator`. */
export function entryLine(e: ThreadEntry): string {
	const state = e.ended ? `left alone: ${e.ended.why}` : e.done ? 'done' : e.adopted ? 'adopted' : 'not adopted yet';
	const later = !e.ended && !e.done && e.retry_at ? ` · next try ${e.retry_at}${e.last_error ? ` (${e.last_error})` : ''}` : '';
	const pr = e.pr ? ` · PR ${e.pr}` : e.pr_skipped ? ` · PR ${e.pr_skipped.ref} not attached: ${e.pr_skipped.why}` : '';
	return `${e.thread} · ${e.round ?? '?'} · ${state}${e.line ? ` · line: ${e.line}` : ''}${pr}${later}`;
}

export async function runCoordinator(argv: string[]): Promise<void> {
	const place = coordinatorPlace();
	const config = readConfig(place);
	if (argv[0] === 'drain') {
		if (!config) {
			console.log(`wf coordinator: no coordinator in ${place.config}; nothing to do`);
			return;
		}
		const { calls } = await drain({ config, dir: place.dir, call: coordinatorCall(config, place) });
		console.log(`wf coordinator: ${calls} call${calls === 1 ? '' : 's'}; log: ${join(place.dir, LOG)}`);
		return;
	}
	if (argv.length) {
		console.error(`wf coordinator: unknown ${argv.join(' ')}\n${USAGE}`);
		process.exitCode = 2;
		return;
	}
	console.log(config ? `coordinator: thread ${config.thread}, session ${config.session} (${place.config})` : `coordinator: none (${place.config} is missing or malformed; see ${join(place.dir, LOG)})`);
	const threads = readLedger(place.dir);
	const trouble = config && coordinatorTrouble(threads);
	if (trouble) console.log(trouble);
	console.log(threads.length ? threads.map(entryLine).join('\n') : 'no round thread tracked');
	console.log(`log: ${join(place.dir, LOG)}`);
}
