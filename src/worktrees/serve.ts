#!/usr/bin/env node
// serve.ts — wf serve: start this worktree's stack (the project's serve) in the background, unless it
// is running already. Nothing starts a stack when the worktree is made: the phases that use one start
// it (ensureServers): research and validate's briefs, `wf check` before the repro or a task that drives
// the app, and `wf review`. Until 2026-10-04 every worktree served from `wf new` on; Shay: "too much".
// The pid is in .wf/serve.pid for `wf reap`; the servers' output in .wf/logs/dev.log, and what
// happens before they start (a missing dependency) in .wf/logs/serve.log.
//   wf serve               start it, detached
//   wf serve --wait        start it, and return once it answers
//   wf serve --foreground  run it here until it dies (what the detached process runs)
//   wf serve --stop        release the recorded server tree, preserving the worktree and database
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readlinkSync, unlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { acquireProcessLock } from '../process-lock.ts';
import { ownedProcessTree, parseProcessIdentities } from '../process-tree.ts';
import type { ProcessIdentity, ProcessKillFailure } from '../process-tree.ts';
import { connect } from 'node:net';
import { defaultVerificationRequirements, parseVerificationProfile, prepareServe, probeVerificationEndpoint, serve, serverDirectUrls, stackUrls, verificationEndpoints, waitForVerificationReady } from '../project.ts';
import type { VerificationProfile, VerificationRequirements } from '../project.ts';
import { seams } from '../seams.ts';
import { realProbeStack } from '../round/status.ts';
import { PROCESS_CWD_PS } from '../process-cwd.ts';
import { claimRoundPort, roundPort } from './port-claim.ts';
import { slugForBranch, urlLines } from './worktree.ts';
import { identities, killFailureText, processInventory, staleServeLeftovers } from './worktree-processes.ts';

export const pidFile = (worktree: string) => join(worktree, '.wf', 'serve.pid');

// Every git call in this file runs hidden. The detached `serve --foreground` has no console, and
// on Windows each console program it starts without windowsHide opens one of its own: its two
// `git rev-parse` calls, before the hidden hop, flashed two Windows Terminal windows titled git.exe
// at every `wf serve` start (recorded by a WinEvent hook, 2026-12-20).
export const serveGitOptions = { encoding: 'utf8', stdio: 'pipe', windowsHide: true } as const;

// Serialize starts and stops; a crashed lock is recoverable only with a known, absent creator.
function reserveServerOwnership(worktree: string): () => void {
	mkdirSync(join(worktree, '.wf'), { recursive: true });
	const lock = acquireProcessLock(join(worktree, '.wf', 'serve.lock'));
	if (lock.kind === 'refused') throw new Error(lock.why);
	return lock.release;
}

// The pid `wf serve` recorded for this worktree, or null.
export function servePid(worktree: string) {
	const file = pidFile(worktree);
	const pid = existsSync(file) ? Number(readFileSync(file, 'utf8').trim()) : NaN;
	return Number.isInteger(pid) && pid > 0 ? pid : null;
}

const alive = (pid: number) => {
	try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

/** A stop refuses unknown process ownership instead of trusting a possibly recycled PID. `leftovers`: the recorded root had exited, and this many processes it left were stopped. */
export type ServerStopResult = { readonly kind: 'stopped'; readonly pid: number; readonly leftovers?: number } | { readonly kind: 'absent' } | { readonly kind: 'refused'; readonly why: string };

// Only the recorded foreground entry is a server owner; agents and the shared proxy are not.
// Releasing an idle stack must not end other work in the same worktree (2026-10-14).
function serverProcessOwner(worktree: string, pid: number): 'owned' | 'gone' | 'other' | 'unknown' {
	if (!alive(pid)) return 'gone';
	if (process.platform === 'win32') {
		const path = worktree.replace(/\\/g, '/').replace(/\/+$/, '').replace(/'/g, "''");
		const entry = seams.entry.replace(/\\/g, '/').replace(/'/g, "''");
		const script = String.raw`$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue';
try {
  ${PROCESS_CWD_PS}
  $p = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}'
  if (!$p) { 'gone'; exit }
  $cwd = WfCwdOf $p.ProcessId
  if (!$cwd) { 'unknown'; exit }
  $command = $p.CommandLine.Replace([char]92, [char]47)
  $node = '^(?:"[^"]+"|\S+)\s+'
  $entry = $node + '"?' + [regex]::Escape('${entry}') + '"?\s+serve\s+--foreground(\s|$)'
  $legacy = $node + '(?:"[^"]*/wf[.]mjs"|[^\s"]*/wf[.]mjs)\s+serve\s+--foreground(\s|$)'
  $foreground = $command -match $entry -or $command -match $legacy
  if ($p.Name -eq 'node.exe' -and $foreground -and $cwd.Replace([char]92, [char]47).TrimEnd('/') -eq '${path}') { 'owned' } else { 'other' }
} catch { 'unknown'; exit 1 }`;
		const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true, timeout: 20_000 });
		const owner = result.stdout?.trim();
		return result.status === 0 && (owner === 'owned' || owner === 'gone' || owner === 'other') ? owner : 'unknown';
	}
	const command = spawnSync('ps', ['-p', String(pid), '-o', 'args='], { encoding: 'utf8', timeout: 5000 });
	if (command.status !== 0) return alive(pid) ? 'unknown' : 'gone';
	let cwd: string;
	try {
		if (process.platform === 'linux') cwd = readlinkSync(`/proc/${pid}/cwd`);
		else {
			const result = spawnSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 5000 });
			const path = result.stdout?.split('\n').find((line) => line.startsWith('n'))?.slice(1);
			if (result.status !== 0 || !path) return 'unknown';
			cwd = path;
		}
	} catch { return 'unknown'; /* unreadable cwd cannot authorize ending a process */ }
	const entry = seams.entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const node = String.raw`^(?:"[^"]+"|\S+)\s+`;
	const foreground = new RegExp(`${node}"?${entry}"?\\s+serve\\s+--foreground(\\s|$)`).test(command.stdout) || new RegExp(`${node}(?:"[^"]*/wf[.]mjs"|[^\\s"]*/wf[.]mjs)\\s+serve\\s+--foreground(\\s|$)`).test(command.stdout);
	return foreground && cwd.replace(/\/+$/, '') === worktree.replace(/\/+$/, '') ? 'owned' : 'other';
}

function serverAddressAlive(url: URL): Promise<'present' | 'absent' | 'unknown'> {
	return new Promise((resolve) => {
		const socket = connect({ host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)) });
		const done = (up: 'present' | 'absent' | 'unknown') => { socket.destroy(); resolve(up); };
		socket.setTimeout(250);
		socket.once('connect', () => done('present'));
		socket.once('error', (error) => done('code' in error && error.code === 'ECONNREFUSED' ? 'absent' : 'unknown'));
		socket.once('timeout', () => done('unknown'));
	});
}

/** Stop the recorded server tree and await closed addresses; preserve checkout, database and other work. */
export async function stopWorktreeServers(worktree: string, expectedToken?: string): Promise<ServerStopResult> {
	let release: (() => void) | undefined;
	try {
		if (!existsSync(pidFile(worktree)) && !existsSync(join(worktree, '.wf', 'serve-owner.json'))) return { kind: 'absent' };
		release = reserveServerOwnership(worktree);
		let pid = servePid(worktree);
		const record = join(worktree, '.wf', 'serve-owner.json');
		const pidBytes = existsSync(pidFile(worktree)) ? readFileSync(pidFile(worktree), 'utf8') : null;
		if (pid === null && pidBytes !== null) return { kind: 'refused', why: 'wf serve: invalid serve.pid; ownership retained' };
		// Only a process created after this moment can be a child the kill raced; an older process under a
		// dead owner's pid was started by whoever had that pid later (2026-12-21: a pi-roam supervisor whose
		// parent had reused a stopped vite's pid held every stop as "still running").
		const stopBegan = Date.now();
		const snapshot = seams.processes.snapshot();
		if (snapshot.kind === 'unknown') return { kind: 'refused', why: 'wf serve: process inventory unavailable; ownership retained' };
		const original = existsSync(record) ? readFileSync(record, 'utf8') : null;
		let owners;
		// Set when the recorded root is gone: what its stack left, the only processes this stop may end.
		let leftovers: ProcessIdentity[] | undefined;
		let token: string = randomUUID();
		let profile: VerificationProfile | undefined;
		// Set when the record is a stop that already signalled its tree and did not finish.
		let resumedRelease = false;
		if (original !== null) {
			const raw: unknown = JSON.parse(original);
			if (typeof raw !== 'object' || raw === null || !('token' in raw) || typeof raw.token !== 'string' || !('processes' in raw)) return { kind: 'refused', why: 'wf serve: malformed ownership record; retained for recovery' };
			token = raw.token;
			resumedRelease = 'state' in raw && raw.state === 'releasing';
			if ('verificationProfile' in raw) {
				const parsed = parseVerificationProfile(raw.verificationProfile);
				if (parsed.kind === 'invalid') return { kind: 'refused', why: parsed.why };
				profile = parsed.profile;
			}
			if (expectedToken !== undefined && token !== expectedToken) return { kind: 'refused', why: 'wf serve: stop handle belongs to an older run; replacement retained' };
			owners = parseProcessIdentities(raw.processes);
			if (!owners?.length || pid !== null && owners[0].pid !== pid) return { kind: 'refused', why: 'wf serve: ownership record does not match serve.pid; retained for recovery' };
			// Release can end between its two unlinks. Only a saved releasing identity can
			// complete that operation without serve.pid; running/partial starts remain refused.
			if (pid === null && (!('state' in raw) || raw.state !== 'releasing')) return { kind: 'refused', why: 'wf serve: partial startup ownership requires inspection; retained for recovery' };
			pid ??= owners[0].pid;
			// The root is gone (or its pid is another process now): the stack stopped by itself or was killed.
			// This refused until 2026-11-22, when fix/jx-1085's stack exited 3 s after it started and every
			// stop, deliver and reap refused until the orchestrator inspected by hand. wf inspects now: what
			// the stack may have left in the worktree is stopped (worktree-processes.ts), and the round's
			// ports must be closed before the record goes (the wait below).
			const root = owners[0];
			if ((!('state' in raw) || raw.state !== 'releasing') && !snapshot.processes.some((p) => p.pid === root.pid && p.born === root.born)) {
				const seen = processInventory();
				if (seen.kind === 'unknown') return { kind: 'refused', why: `wf serve: the recorded server ${root.pid} is gone and the process list could not be read to find what it left; ownership retained` };
				leftovers = identities(staleServeLeftovers(worktree, root, seen.processes));
			}
		} else {
			if (pid === null) return { kind: 'absent' };
			if (expectedToken !== undefined) return { kind: 'refused', why: 'wf serve: stop handle ownership is missing; retained for recovery' };
			// Legacy adoption is deliberately narrow: a missing root cannot authorize its orphans.
			if (serverProcessOwner(worktree, pid) !== 'owned') return { kind: 'refused', why: `wf serve: PID ${pid} is not a verified foreground server in this worktree; ownership retained` };
			const root = snapshot.processes.find((p) => p.pid === pid);
			if (!root) return { kind: 'refused', why: 'wf serve: server disappeared during ownership probe; retained for recovery' };
			owners = [root];
		}
		const reusedIn = (processes: readonly ProcessIdentity[]) => (owner: ProcessIdentity) => processes.some((p) => p.pid === owner.pid && p.born !== owner.born);
		// A resumed release has signalled its tree already, so a member whose pid now belongs to another
		// process has exited. Windows reuses pids within minutes: refusing on any reuse wedged every retry
		// of a release whose first stop timed out (2026-12-20, 29 recorded pids). Such a member is neither
		// killed nor waited on; the round's closed ports below still decide the stop.
		if (!leftovers && !resumedRelease && owners.some(reusedIn(snapshot.processes))) return { kind: 'refused', why: 'wf serve: reused PID; ownership retained and no process stopped' };
		// A gone root stays in the releasing record, so an interrupted release resumes as one, but it is
		// neither killed nor waited on: its pid may be another process's now.
		const recorded = leftovers ? [owners[0], ...leftovers] : ownedProcessTree(owners, snapshot.processes);
		owners = leftovers ?? (resumedRelease ? recorded.filter((owner) => !reusedIn(snapshot.processes)(owner)) : recorded);
		const pidUnchanged = () => (existsSync(pidFile(worktree)) ? readFileSync(pidFile(worktree), 'utf8') : null) === pidBytes;
		if (!pidUnchanged() || (existsSync(record) ? readFileSync(record, 'utf8') : null) !== original) return { kind: 'refused', why: 'wf serve: ownership changed during stop; retry' };
		const releasing = JSON.stringify({ token, state: 'releasing', processes: recorded, ...(profile ? { verificationProfile: profile } : {}) });
		writeFileSync(record, releasing);
		let failure: ProcessKillFailure | undefined;
		if (!seams.processes.kill(owners, (f) => { failure = f; })) return { kind: 'refused', why: `wf serve: could not stop owned processes (${failure ? killFailureText(failure) : 'no detail'}; pids ${owners.map((o) => o.pid).join(', ')}); ownership retained for retry` };
		const branch = execFileSync('git', ['-C', worktree, 'rev-parse', '--abbrev-ref', 'HEAD'], serveGitOptions).trim();
		const urls = serverDirectUrls(roundPort(worktree, branch), profile).flatMap((value) => { const url = new URL(value); if (url.hostname !== 'localhost') return [url]; const ipv4 = new URL(value); ipv4.hostname = '127.0.0.1'; const ipv6 = new URL(value); ipv6.hostname = '[::1]'; return [ipv4, ipv6]; });
		const until = Date.now() + 3000;
		while (true) {
			if (!pidUnchanged() || readFileSync(record, 'utf8') !== releasing) return { kind: 'refused', why: 'wf serve: ownership changed during shutdown; replacement retained' };
			const remaining = seams.processes.snapshot();
			if (remaining.kind === 'unknown') return { kind: 'refused', why: 'wf serve: shutdown probe unavailable; ownership retained' };
			const live = owners.filter((owner) => !reusedIn(remaining.processes)(owner));
			const running = remaining.processes.filter((p) => live.some((owner) => p.pid === owner.pid && p.born === owner.born || p.parent === owner.pid && Date.parse(p.born) >= Math.max(Date.parse(owner.born), stopBegan)));
			const probes = await Promise.all(urls.map(serverAddressAlive));
			if (!running.length && probes.every((probe) => probe === 'absent')) break;
			if (Date.now() >= until) {
				const answering = urls.filter((_, i) => probes[i] !== 'absent').map((url) => url.host);
				return { kind: 'refused', why: `wf serve: descendant or endpoint shutdown not confirmed (${[running.length ? `still running: pids ${running.map((p) => p.pid).join(', ')}` : '', answering.length ? `still answering: ${answering.join(', ')}` : ''].filter(Boolean).join('; ')}); ownership retained for retry` };
			}
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		if (pidBytes !== null) unlinkSync(pidFile(worktree));
		unlinkSync(record);
		return leftovers ? { kind: 'stopped', pid, leftovers: leftovers.length } : { kind: 'stopped', pid };
	} catch (error) {
		// Say what failed: the bare message hid three refusals in a row (2026-12-21).
		const cause = error instanceof Error ? error.message.split(/\r?\n/)[0].slice(0, 200) : 'unknown error';
		return { kind: 'refused', why: `wf serve: could not verify shutdown or update ownership (${cause}); inspect .wf/serve-owner.json and retry` };
	} finally { release?.(); }
}

/** Start the persistent default stack; detached output cannot keep the calling terminal open. */
export function startServers(worktree: string): number {
	return startOwnedServers(worktree).pid;
}

// Keep the exact launch token inside the acquisition operation: reading it back after startup could
// accidentally adopt a replacement owner's receipt (#146, temporary verification servers).
function startOwnedServers(worktree: string, profile?: VerificationProfile, launchEnv?: NodeJS.ProcessEnv): { pid: number; token: string } {
	prepareServe(worktree);
	const release = reserveServerOwnership(worktree);
	try {
		if (existsSync(pidFile(worktree)) || existsSync(join(worktree, '.wf', 'serve-owner.json'))) throw new Error('wf serve: existing ownership must be released before starting another stack');
		mkdirSync(join(worktree, '.wf', 'logs'), { recursive: true });
		const fd = openSync(join(worktree, '.wf', 'logs', 'serve.log'), 'a');
		const token = randomUUID();
		const selected = profile ? { verificationProfile: profile } : {};
		writeFileSync(join(worktree, '.wf', 'serve-owner.json'), JSON.stringify({ token, state: 'starting', processes: [], ...selected }));
		const child = spawn(process.execPath, [seams.entry, 'serve', '--foreground', ...(profile ? ['--verification-profile', profile] : [])], { cwd: worktree, env: launchEnv, detached: true, stdio: ['ignore', fd, fd], windowsHide: true });
		closeSync(fd);
		child.once('error', () => appendFileSync(join(worktree, '.wf', 'logs', 'serve.log'), 'wf serve: foreground launch failed; ownership retained\n'));
		child.unref();
		if (!child.pid) throw new Error('wf serve: server process did not start');
		writeFileSync(pidFile(worktree), String(child.pid));
		const snapshot = seams.processes.snapshot();
		const root = snapshot.kind === 'known' ? snapshot.processes.find((p) => p.pid === child.pid) : null;
		if (!root) throw new Error('wf serve: startup ownership was not established; launch reference retained and no stack authorized');
		writeFileSync(join(worktree, '.wf', 'serve-owner.json'), JSON.stringify({ token, state: 'running', processes: [root], ...selected }));
		return { pid: child.pid, token };
	} finally { release(); }
}

/** A verification lease releases only its own temporary servers; borrowed means no release authority, including persistent startup. */
export type VerificationServers =
	| ({ readonly kind: 'acquired'; readonly release: () => Promise<string | null>; readonly signal?: AbortSignal } & (
		| { readonly disposition: 'none' | 'borrowed' }
		| { readonly disposition: 'owned'; readonly ownershipToken: string }
	))
	| { readonly kind: 'refused'; readonly why: string };

/** Acquire the project's declared verification dependencies; unknown ownership never grants a kill. */
export async function acquireVerificationServers(worktree: string, env: Record<string, string>, requirements: VerificationRequirements = defaultVerificationRequirements, { stack = ensureServers, ready = waitForVerificationReady, launchEnv }: { stack?: typeof ensureServers; ready?: typeof waitForVerificationReady; launchEnv?: NodeJS.ProcessEnv } = {}): Promise<VerificationServers> {
	if (requirements.kind === 'none') return { kind: 'acquired', disposition: 'none', release: async () => null };
	if (!requirements.temporary) {
		try {
			await stack(worktree, { wait: true });
			await ready(worktree, env, { profile: requirements.profile });
			return { kind: 'acquired', disposition: 'borrowed', release: async () => null };
		} catch (error) { return { kind: 'refused', why: error instanceof Error ? error.message : String(error) }; }
	}
	const controller = new AbortController();
	const cancel = () => controller.abort();
	process.on('SIGINT', cancel); process.on('SIGTERM', cancel);
	let token: string | undefined;
	let releasing: Promise<string | null> | undefined;
	const release = () => releasing ??= (async () => {
		try {
			if (token === undefined) return null;
			const stopped = await stopWorktreeServers(worktree, token);
			return stopped.kind === 'refused' ? stopped.why : null;
		} finally {
			process.off('SIGINT', cancel); process.off('SIGTERM', cancel);
		}
	})();
	try {
		// Parse configuration before any startup. Borrowing is read-only, but a recorded unknown
		// owner still requires inspection instead of being replaced (#146, scoped startup).
		const endpoints = verificationEndpoints(env, requirements.profile);
		const record = join(worktree, '.wf', 'serve-owner.json');
		const pid = servePid(worktree);
		if (existsSync(record) || existsSync(pidFile(worktree))) {
			if (!pid || serverProcessOwner(worktree, pid) !== 'owned') throw new Error('wf verification: existing server ownership is unresolved; inspect before retrying');
			if (existsSync(record)) {
				const raw: unknown = JSON.parse(readFileSync(record, 'utf8'));
				const owners = typeof raw === 'object' && raw !== null && 'state' in raw && raw.state === 'running' && 'token' in raw && typeof raw.token === 'string' && raw.token.length > 0 && 'processes' in raw ? parseProcessIdentities(raw.processes) : null;
				if (typeof raw === 'object' && raw !== null && 'verificationProfile' in raw) {
					const parsed = parseVerificationProfile(raw.verificationProfile);
					if (parsed.kind === 'invalid') throw new Error(parsed.why);
				}
				const snapshot = seams.processes.snapshot();
				if (!owners?.length || owners[0].pid !== pid || snapshot.kind === 'unknown' || !snapshot.processes.some((owner) => owner.pid === pid && owner.born === owners[0].born)) throw new Error('wf verification: existing server identity is unavailable or changed; ownership retained');
			}
		}
		const answering = (await Promise.all(endpoints.map((endpoint) => probeVerificationEndpoint(endpoint, 2000, controller.signal)))).every((why) => why === null);
		if (!answering) {
			if (!pid && !existsSync(record)) token = startOwnedServers(worktree, requirements.profile, launchEnv).token;
			await ready(worktree, env, { profile: requirements.profile, signal: controller.signal });
		}
		if (controller.signal.aborted) throw new Error('wf verification: cancelled before execution');
		return token === undefined
			? { kind: 'acquired', disposition: 'borrowed', release, signal: controller.signal }
			: { kind: 'acquired', disposition: 'owned', ownershipToken: token, release, signal: controller.signal };
	} catch (error) {
		const cleanup = await release();
		return { kind: 'refused', why: `${error instanceof Error ? error.message : String(error)}${cleanup ? `; temporary server release unconfirmed: ${cleanup}` : ''}` };
	}
}

// Pure: on Windows, the detached process re-runs itself once with windowsHide, or null. A detached
// process has no console, and each console program it starts opens a window of its own:
// concurrently's three cmd.exe opened three Windows Terminal windows at TJEW-670.11's wf new
// (2026-09-28). The hop's console has no window, and the servers under it share it.
// Pipes, not inherited stdio: libuv asks for CREATE_NO_WINDOW only when no stdio is inherited. With
// 'inherit' the hop got a console with SW_HIDE, and Windows Terminal (the default terminal) still
// flashed a window for it at every wf new and wf serve (the console watcher, 2026-09-28 17:34:20).
export function hiddenHop(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, profile?: VerificationProfile): { args: string[]; options: { stdio: ['ignore', 'pipe', 'pipe']; windowsHide: boolean; env: NodeJS.ProcessEnv } } | null {
	if (platform !== 'win32' || env.WF_SERVE_HIDDEN) return null;
	return { args: [seams.entry, 'serve', '--foreground', ...(profile ? ['--verification-profile', profile] : [])], options: { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...env, WF_SERVE_HIDDEN: '1' } } };
}

// Starts the worktree's stack unless it answers or is starting already; returns what it did, for the
// caller to print. `wait`: until the stack answers (a cold start takes ~20-40 s), for a caller that
// drives the app next; throws after `timeoutMs`, naming the logs.
export async function ensureServers(worktree: string, { wait = false, timeoutMs = 180_000 }: { wait?: boolean; timeoutMs?: number } = {}): Promise<string> {
	const branch = execFileSync('git', ['-C', worktree, 'rev-parse', '--abbrev-ref', 'HEAD'], serveGitOptions).trim();
	const slug = slugForBranch(branch);
	const pid = servePid(worktree);
	const logs = join(worktree, '.wf', 'logs');
	// A stack of this round's own may hold its ports; anything else holding one moves the round (port-claim.ts).
	const ownStack = pid !== null && alive(pid);
	let port = roundPort(worktree, branch);
	if (!ownStack) {
		const claim = await claimRoundPort({ worktree, branch, slug });
		port = claim.port;
		if (claim.line) console.log(claim.line);
	}
	const urls = urlLines(stackUrls({ slug, port }));
	if (await realProbeStack(port)) return `wf serve: the stack answers already\n${urls}`;
	if (pid && serverProcessOwner(worktree, pid) !== 'owned' || !pid && existsSync(join(worktree, '.wf', 'serve-owner.json'))) {
		throw new Error('wf serve: previous ownership is unresolved; run wf serve --stop and inspect its recovery record before restarting');
	}
	const said = pid && alive(pid) ? `wf serve: started already (pid ${pid}), not answering yet: see ${logs}` : `wf serve: starting (pid ${startServers(worktree)}; logs in ${logs})\n${urls}`;
	if (!wait) return said;
	const recorded: unknown = JSON.parse(readFileSync(join(worktree, '.wf', 'serve-owner.json'), 'utf8'));
	const expectedToken = typeof recorded === 'object' && recorded !== null && 'token' in recorded && typeof recorded.token === 'string' ? recorded.token : undefined;
	const t0 = Date.now();
	let cancelled = false;
	const cancel = () => { cancelled = true; };
	process.on('SIGINT', cancel); process.on('SIGTERM', cancel);
	try {
		while (cancelled || !(await realProbeStack(port))) {
			if (cancelled || Date.now() - t0 > timeoutMs) {
				const stopped = await stopWorktreeServers(worktree, expectedToken);
				throw new Error(`wf serve: ${cancelled ? 'startup cancelled' : `the stack did not answer within ${timeoutMs / 1000} s`}: see ${logs}; ${stopped.kind === 'refused' ? stopped.why : 'owned startup released'}`);
			}
			await new Promise((r) => setTimeout(r, 2000));
		}
		return `${said}\nwf serve: the stack answers (${((Date.now() - t0) / 1000).toFixed(0)} s)`;
	} finally { process.off('SIGINT', cancel); process.off('SIGTERM', cancel); }

}

export async function runServe(argv: string[]) {
	const profileAt = argv.indexOf('--verification-profile');
	const parsed = parseVerificationProfile(profileAt < 0 ? undefined : argv[profileAt + 1] ?? null);
	if (parsed.kind === 'invalid') { console.error(parsed.why); process.exitCode = 1; return; }
	if (profileAt >= 0 && !argv.includes('--foreground')) { console.error('wf serve: verification profiles belong to owned foreground startup'); process.exitCode = 1; return; }
	const git = (...args: string[]) => execFileSync('git', args, serveGitOptions).trim();
	const worktree = git('rev-parse', '--show-toplevel');
	if (argv.includes('--stop')) {
		const stopped = await stopWorktreeServers(worktree);
		if (stopped.kind === 'refused') { console.error(stopped.why); process.exitCode = 1; }
		else console.log(stopped.kind === 'absent' ? 'wf serve: no recorded server running' : stopped.leftovers === undefined ? `wf serve: stopped server tree ${stopped.pid}` : `wf serve: the recorded server ${stopped.pid} had exited; stopped ${stopped.leftovers} process(es) it left and released its record`);
		return;
	}
	const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
	const slug = slugForBranch(branch);
	const port = roundPort(worktree, branch);
	if (argv.includes('--foreground')) {
		// The detached owner must be durably identified before it can acquire any server children.
		if (!process.env.WF_SERVE_HIDDEN) {
			const until = Date.now() + 20_000;
			let recorded = false;
			while (Date.now() < until) {
				try {
					const raw: unknown = JSON.parse(readFileSync(join(worktree, '.wf', 'serve-owner.json'), 'utf8'));
					if (typeof raw === 'object' && raw !== null && 'state' in raw && raw.state === 'running' && 'processes' in raw) {
						const owners = parseProcessIdentities(raw.processes);
						if (owners?.[0]?.pid === process.pid) { recorded = true; break; }
					}
				} catch { /* parent has not published the acquisition yet; no children may start */ }
				await new Promise((done) => setTimeout(done, 25));
			}
			if (!recorded) { console.error('wf serve: foreground ownership was not recorded; no stack started'); process.exitCode = 1; return; }
		}
		const hop = hiddenHop(process.platform, process.env, profileAt < 0 ? undefined : parsed.profile);
		if (hop) {
			const child = spawn(process.execPath, hop.args, hop.options);
			child.stdout.pipe(process.stdout);
			child.stderr.pipe(process.stderr);
			child.on('exit', (code) => process.exit(code ?? 1));
			return;
		}
		return serve({ worktree, slug, port, profile: parsed.profile });
	}
	// A refusal (the project's prepareServe, unresolved ownership) is the answer, not a crash's stack trace.
	try { console.log(await ensureServers(worktree, { wait: argv.includes('--wait') })); } catch (e) { console.error((e as Error).message); process.exitCode = 1; }
}
