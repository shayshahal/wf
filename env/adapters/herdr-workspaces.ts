// Herdr adapter (Herdr app + herdr-core `hc`, 2026-12-12): open an existing wf-owned checkout in its own
// Herdr space, with a Pi agent that runs the round there, or a plain shell. Shay asked for it back after
// #272 removed the adapter for the old `herdr` CLI (gone from this machine); this one speaks `hc`.
// Existing-checkout integration only: worktrunk/Git keep allocation and cleanup, and closing a space is
// not `wf reap`.
//
// Why `hc` and not `herdr-app do space.new`: hc works while the window is closed (the space shows when it
// opens), keeps names unique among live terminals, and filters by label, so an open is found again and a
// lost reply is reconciled by discovery. A terminal labelled `herdr.space=<id>` shows in that space, and
// an id Herdr does not know becomes a new space (~/.config/herdr-app/AGENTS.md), so the agent and a shell
// for the same checkout share one space. `wf.checkout` and `wf.kind` are wf's own labels.
import { spawnSync } from 'node:child_process';
import type { Seams } from '../../src/seams.ts';
import { t3WorkspaceHandoff } from '../../src/plugin/t3code.ts';
import { registeredCheckout, roundAgentName, roundAgentPrompt } from './round-agent.ts';

type HerdrFailure = { readonly kind: 'refused' | 'uncertain'; readonly why: string };
export type HerdrKind = 'agent' | 'shell';
type HerdrTerminal = { readonly address: string; readonly name: string };
export type HerdrOpenResult = { readonly kind: 'opened'; readonly disposition: 'opened' | 'reused'; readonly path: string; readonly space: string; readonly terminal: HerdrTerminal; readonly what: HerdrKind } | HerdrFailure;

const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const refused = (why: string): HerdrFailure => ({ kind: 'refused', why });

/** Whether this process runs in a herdr-core terminal: hc gives each one its address in HC_TERMINAL_ID. */
export function insideHerdr(env: NodeJS.ProcessEnv): boolean {
	return Boolean(env.HC_TERMINAL_ID);
}

/** Pure: the Herdr space id, hc terminal name and labels for one checkout and kind. */
export function herdrTerminalFor(path: string, what: HerdrKind): { space: string; name: string; labels: string[] } {
	const checkout = path.replace(/\\/g, '/');
	const space = roundAgentName(path, 'wf');
	return { space, name: roundAgentName(path, what === 'agent' ? 'round' : 'shell'), labels: [`herdr.space=${space}`, `wf.checkout=${checkout}`, `wf.kind=${what}`] };
}

/** Pure: the Pi argv for the round's agent, on the caller's provider and model when Pi set them (account separation: a bare `pi` starts on its default account). */
export function herdrAgentArgv(cwd: string, env: NodeJS.ProcessEnv): string[] {
	const model = env.PI_PROVIDER && env.PI_MODEL ? ['--provider', env.PI_PROVIDER, '--model', env.PI_MODEL] : [];
	return ['pi', ...model, '--', roundAgentPrompt(cwd)];
}

/** Pure: the `hc run` argv (after `hc`) that starts the checkout's agent or shell in its space, in the background, owned by no caller. */
export function herdrRunArgv(path: string, what: HerdrKind, env: NodeJS.ProcessEnv = {}): string[] {
	const t = herdrTerminalFor(path, what);
	const cwd = path.replace(/\\/g, '/');
	// --no-parent: by default a terminal ends with the program that started it, and the round's agent
	// must outlive the session that ran `wfk herdr open`.
	return ['run', '--bg', '--json', '--no-parent', '--no-notify', '--name', t.name, '--cwd', cwd, ...t.labels.flatMap((l) => ['--label', l]), ...(what === 'agent' ? ['--', ...herdrAgentArgv(cwd, env)] : [])];
}

/** Pure: the live terminals in an `hc ls --json` reply; null when the reply is malformed. */
export function herdrTerminals(reply: unknown): HerdrTerminal[] | null {
	if (!record(reply) || !Array.isArray(reply.terminals)) return null;
	const terminals: HerdrTerminal[] = [];
	for (const t of reply.terminals) {
		if (!record(t) || typeof t.address !== 'string') return null;
		terminals.push({ address: t.address, name: typeof t.name === 'string' ? t.name : '' });
	}
	return terminals;
}

function callHc(args: string[], cwd: string): { kind: 'reply'; value: unknown } | HerdrFailure {
	const result = spawnSync('hc', args, { cwd, encoding: 'utf8', timeout: 20_000, windowsHide: true });
	if (result.error || result.status !== 0) return refused(`wf herdr: hc unavailable or refused \`hc ${args[0]}\` (exit ${result.status ?? 'unknown'}); inspect it with hc ls. No terminal started.`);
	try { return { kind: 'reply', value: JSON.parse(result.stdout) }; }
	catch { return refused('wf herdr: malformed hc response; inspect hc ls before another open.'); }
}

function discover(path: string, what: HerdrKind, cwd: string): { kind: 'terminals'; terminals: HerdrTerminal[] } | HerdrFailure {
	const labels = herdrTerminalFor(path, what).labels.filter((l) => !l.startsWith('herdr.'));
	const reply = callHc(['ls', '--json', ...labels.flatMap((l) => ['--label', l])], cwd);
	if (reply.kind !== 'reply') return reply;
	const terminals = herdrTerminals(reply.value);
	return terminals ? { kind: 'terminals', terminals } : refused('wf herdr: invalid hc ls reply. No terminal started.');
}

/** Open or reuse the checkout's agent (or shell) in its Herdr space; never creates or removes a checkout, never takes focus. */
export function openHerdrCheckout(input: { cwd: string; path: string; what: HerdrKind; env?: NodeJS.ProcessEnv }): HerdrOpenResult {
	const checkout = registeredCheckout(input.cwd, input.path, 'wf herdr', 'No terminal started.');
	if (checkout.kind !== 'checkout') return checkout;
	const path = checkout.entry.path;
	const { space } = herdrTerminalFor(path, input.what);
	const before = discover(path, input.what, input.cwd);
	if (before.kind !== 'terminals') return before;
	if (before.terminals.length > 1) return refused(`wf herdr: ${before.terminals.length} live ${input.what} terminals are labelled for ${path}; end the extras (hc kill). No terminal started.`);
	if (before.terminals.length === 1) return { kind: 'opened', disposition: 'reused', path, space, terminal: before.terminals[0], what: input.what };
	// A lost reply may follow a started terminal. Reconcile with discovery; never retry the start.
	const started = callHc(herdrRunArgv(path, input.what, input.env ?? {}), input.cwd);
	const after = discover(path, input.what, input.cwd);
	if (after.kind === 'terminals' && after.terminals.length === 1) {
		const confirmed = started.kind === 'reply' && record(started.value) && started.value.address === after.terminals[0].address;
		if (confirmed) return { kind: 'opened', disposition: 'opened', path, space, terminal: after.terminals[0], what: input.what };
		return { kind: 'uncertain', why: `wf herdr: the start was not confirmed, but discovery found terminal ${after.terminals[0].address} for ${path}. No further start attempted; run the open again to reuse it.` };
	}
	if (started.kind !== 'reply') return started;
	return { kind: 'uncertain', why: `wf herdr: start outcome is not confirmed for ${path}. Keep the checkout; inspect hc ls before another open. No create or remove attempted.` };
}

/** `wf herdr open <existing-checkout-path> [--shell]`. */
export function runHerdrWorkspaces(argv: string[]): void {
	if (!insideHerdr(process.env)) {
		console.error('wf herdr: not inside Herdr (no HC_TERMINAL_ID). Keep using the printed checkout path; no hc command was run.');
		process.exitCode = 1;
		return;
	}
	const shell = argv.length === 3 && argv[2] === '--shell';
	const result = argv[0] === 'open' && (argv.length === 2 || shell)
		? openHerdrCheckout({ cwd: process.cwd(), path: argv[1], what: shell ? 'shell' : 'agent', env: process.env })
		: refused('wf herdr: usage: wfk herdr open <existing-checkout-path> [--shell]');
	if (result.kind === 'refused' || result.kind === 'uncertain') {
		console.error(JSON.stringify(result));
		process.exitCode = 1;
	} else console.log(JSON.stringify(result));
}

/**
 * The handoff inside Herdr: `wfk herdr open` starts a Pi agent in the checkout, in its own Herdr space,
 * without taking focus; `--shell` adds a plain shell there instead. A round's agent must start inside the
 * worktree: wf refuses next/serve/seed/check from a session bound elsewhere, and a running session cannot
 * move. An authenticated native session handoff (T3) keeps priority.
 */
export function herdrWorkspaceHandoff(env: NodeJS.ProcessEnv): Seams['workspaceHandoff'] {
	if (!insideHerdr(env)) return null;
	const native = t3WorkspaceHandoff(env);
	return (path) => {
		const cwd = path.replace(/\\/g, '/');
		const agent = herdrTerminalFor(path, 'agent');
		return [
			...(native ? [native(path)] : []),
			'workspace handoff: Herdr (not opened by wf)',
			`wf-owned checkout: ${path}`,
			`To work on it in Herdr, start a Pi agent there in its own space (argv): ${JSON.stringify(['wfk', 'herdr', 'open', cwd])}. It runs \`hc run\` in the background with no parent, as terminal ${agent.name} in space ${agent.space}, and does not take focus; a second open reuses it.`,
			'Before the start, save the request and scope answers in the round folder\'s TICKET.md: the agent starts with only "run wf next in this worktree". This session cannot move there.',
			`For a plain shell in that space instead (argv): ${JSON.stringify(['wfk', 'herdr', 'open', cwd, '--shell'])}.`,
			`Before wf reap, close the space or end its terminals (hc kill ${agent.name}): on Windows a terminal whose folder is the worktree makes reap fail with EPERM. Closing a space is not wf reap or delivered work; use the recorded wf entry for cleanup.`,
		].join('\n');
	};
}
