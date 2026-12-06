// Rex adapter: hand a new wf-owned checkout to an agent that starts inside it, or open it in a
// background Rex tab (#259). Existing-checkout integration only: worktrunk/Git keep allocation and
// cleanup, closing a tab is not `wf reap`, and wf itself never starts an agent or rebinds a session;
// the handoff names the rex_agent call the session makes.
//
// A tab is found again by its label, `wf:<branch>` (the checkout's folder name when detached), in the
// session the caller's pane belongs to. The label is the only identity Rex keeps for us, and finding by
// label is also how a lost `window new` reply is reconciled: discovery after the call either sees the
// tab or it does not. Renaming the tab makes the next open create a new one, never a wrong reuse.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { basename } from 'node:path';
import { listWorktrees, worktreePathKey } from '../../src/worktrees/worktree-registry.ts';
import type { WorktreeEntry } from '../../src/worktrees/worktree-registry.ts';
import type { Seams } from '../../src/seams.ts';
import { t3WorkspaceHandoff } from '../../src/plugin/t3code.ts';

type RexFailure = { readonly kind: 'refused' | 'uncertain'; readonly why: string };
type RexTab = { readonly session: string; readonly window: string; readonly label: string };
export type RexOpenResult = { readonly kind: 'opened'; readonly disposition: 'opened' | 'reused'; readonly path: string; readonly tab: RexTab } | RexFailure;

const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const refused = (why: string): RexFailure => ({ kind: 'refused', why });

/** Whether this process runs in a Rex terminal. Windows sets REX_BLOCK but not REX_SESSION (measured 2026-11-28). */
export function insideRex(env: NodeJS.ProcessEnv): boolean {
	return Boolean(env.REX_BLOCK);
}

/** The Rex tab label for a wf checkout: its branch, or its folder name when detached. */
export function rexTabLabel(checkout: Pick<WorktreeEntry, 'path' | 'branch'>): string {
	return `wf:${checkout.branch ?? basename(checkout.path)}`;
}

/** Pure: the tabs in a `rex session inspect --json` view that carry `label`; null when the view is malformed. */
export function rexTabsLabelled(view: unknown, label: string): RexTab[] | null {
	if (!record(view) || typeof view.session_id !== 'string' || !Array.isArray(view.windows)) return null;
	const session = view.session_id;
	const tabs: RexTab[] = [];
	for (const w of view.windows) {
		if (!record(w) || typeof w.window_id !== 'string') return null;
		if (w.label === label) tabs.push({ session, window: w.window_id, label });
	}
	return tabs;
}

function callRex(args: string[], cwd: string): { kind: 'reply'; value: unknown } | RexFailure {
	const result = spawnSync('rex', args, { cwd, encoding: 'utf8', timeout: 20_000, windowsHide: true });
	if (result.error || result.status !== 0) return refused(`wf rex: CLI unavailable or refused \`${args.slice(0, 2).join(' ')}\` (exit ${result.status ?? 'unknown'}); inspect Rex directly. No tab opened.`);
	try { return { kind: 'reply', value: JSON.parse(result.stdout) }; }
	catch { return refused('wf rex: malformed CLI response; inspect Rex before another open.'); }
}

// The session holding the caller's pane. `rex whoami` resolves it from REX_BLOCK, which Windows sets
// when REX_SESSION is absent.
function callerSession(cwd: string): { kind: 'session'; id: string } | RexFailure {
	const reply = callRex(['whoami', '--json'], cwd);
	if (reply.kind !== 'reply') return reply;
	return record(reply.value) && typeof reply.value.session_id === 'string'
		? { kind: 'session', id: reply.value.session_id }
		: refused('wf rex: this pane belongs to no Rex session; open the checkout from a Rex terminal. No tab opened.');
}

function discover(session: string, label: string, cwd: string): { kind: 'tabs'; tabs: RexTab[] } | RexFailure {
	const reply = callRex(['session', 'inspect', session, '--json'], cwd);
	if (reply.kind !== 'reply') return reply;
	const tabs = rexTabsLabelled(reply.value, label);
	return tabs ? { kind: 'tabs', tabs } : refused('wf rex: invalid session view. No tab opened.');
}

// Git owns path and branch authority. Only an existing, registered, non-bare checkout is opened.
function registeredCheckout(cwd: string, path: string): { kind: 'checkout'; entry: WorktreeEntry } | RexFailure {
	let physical: string;
	try { physical = realpathSync.native(path); }
	catch { return refused('wf rex: target checkout does not exist. No tab opened.'); }
	let trees: WorktreeEntry[];
	try { trees = listWorktrees(cwd); }
	catch { return refused('wf rex: cannot read Git checkout registration. No tab opened.'); }
	try {
		const key = worktreePathKey(physical);
		const entry = trees.find((t) => worktreePathKey(t.path) === key);
		if (!entry || entry.bare) return refused('wf rex: target must be an existing registered non-bare checkout of this repository. No tab opened.');
		return { kind: 'checkout', entry: { ...entry, path: physical } };
	} catch { return refused('wf rex: checkout path identity is unavailable. No tab opened.'); }
}

/** Open or reuse a background tab for an existing checkout; never creates, removes or focuses. */
export function openRexCheckout(input: { cwd: string; path: string }): RexOpenResult {
	const checkout = registeredCheckout(input.cwd, input.path);
	if (checkout.kind !== 'checkout') return checkout;
	const path = checkout.entry.path;
	const label = rexTabLabel(checkout.entry);
	const session = callerSession(input.cwd);
	if (session.kind !== 'session') return session;
	const before = discover(session.id, label, input.cwd);
	if (before.kind !== 'tabs') return before;
	if (before.tabs.length > 1) return refused(`wf rex: ${before.tabs.length} tabs are labelled ${label}; close or rename the extras. No tab opened.`);
	if (before.tabs.length === 1) return { kind: 'opened', disposition: 'reused', path, tab: before.tabs[0] };
	// A lost reply may follow a created tab. Reconcile with discovery; never retry the mutation.
	const opened = callRex(['window', 'new', label, '-s', session.id, '-c', path, '--focus=false', '--json'], input.cwd);
	const after = discover(session.id, label, input.cwd);
	if (after.kind === 'tabs' && after.tabs.length === 1) {
		const confirmed = opened.kind === 'reply' && record(opened.value) && opened.value.window_id === after.tabs[0].window;
		if (confirmed) return { kind: 'opened', disposition: 'opened', path, tab: after.tabs[0] };
		return { kind: 'uncertain', why: `wf rex: the open was not confirmed, but discovery found tab ${after.tabs[0].window} labelled ${label}. No further mutation attempted; run the open again to reuse it.` };
	}
	return { kind: 'uncertain', why: `wf rex: open outcome is not confirmed for ${path}. Keep the checkout; inspect the session's tabs (rex window ls) before another open. No create or remove attempted.` };
}

/** `wf rex open <existing-checkout-path>`: the explicit, background-only open. */
export function runRexWorkspaces(argv: string[]): void {
	if (!insideRex(process.env)) {
		console.error('wf rex: not inside Rex. Keep using the printed checkout path; no Rex command was run.');
		process.exitCode = 1;
		return;
	}
	const result = argv.length === 2 && argv[0] === 'open'
		? openRexCheckout({ cwd: process.cwd(), path: argv[1] })
		: refused('wf rex: usage: wfk rex open <existing-checkout-path>');
	if (result.kind === 'refused' || result.kind === 'uncertain') {
		console.error(JSON.stringify(result));
		process.exitCode = 1;
	} else console.log(JSON.stringify(result));
}

/** Pure: a `rex_agent` name for a branch's reviewer: lowercase letters, digits, - and _, starting with a letter, at most 32. */
export function reviewerAgentName(branch: string): string {
	const slug = (branch.split('/').pop() ?? branch).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
	return `review-${slug || 'round'}`.slice(0, 32).replace(/-+$/, '');
}

/**
 * Inside Rex, `work assess` names the reviewer host Shay installed: Pi's rex_agent tool (pi-rex-agents)
 * starts the reviewer as a new Pi session in its own background tab, so it is a fresh context he can
 * watch, and returns its answer when it finishes. The assessment itself is the file the brief names;
 * the tool's answer is only the reviewer's summary. A new Pi session is a fresh context, which is what
 * wf requires (round/references/review.md); rex_agent starts only Pi, by Shay's choice (2026-11-29).
 */
export function rexReviewerHandoff(env: NodeJS.ProcessEnv): Seams['reviewerHandoff'] {
	if (!insideRex(env)) return null;
	return ({ worktree, branch, brief }) => {
		// closeWhenDone: an idle reviewer whose cwd is the worktree holds it open, and reap fails with EPERM on
		// Windows (docs/shadcn-copies-per-app, 2026-12-06: the reviewer was closed by hand; the author held it too).
		const call = { action: 'start', name: reviewerAgentName(branch), cwd: worktree.replace(/\\/g, '/'), closeWhenDone: true, prompt: `You are the independent reviewer for this wf round. Run \`${brief}\` in this worktree and do exactly what it prints.`, timeoutSeconds: 3600 };
		return [
			`reviewer in Rex: from Pi, rex_agent ${JSON.stringify(call)}`,
			'It opens the reviewer as a minimized float in this tab, returns its answer when it finishes, and then closes it (rex_agent resume brings it back). Then run wf next. If the reviewer stops for the user, ask the user to answer it in its float. Without the rex_agent tool, use another session.',
		].join('\n');
	};
}

/** Pure: a `rex_agent` name for the agent of the round in a checkout, from its folder name, within rex_agent's name rule. */
export function roundAgentName(path: string): string {
	const slug = (path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
	return `round-${slug || 'wf'}`.slice(0, 32).replace(/-+$/, '');
}

/**
 * The handoff inside Rex: an agent that starts in the checkout, with the plain shell tab second. A
 * round's agent must start there: wf refuses next/serve/seed/check from a session bound elsewhere, and
 * a running session cannot move. rex_agent (pi-rex-agents) starts a new Pi session with `cwd` set.
 * `closeWhenDone`: a finished agent releases the folder. On Windows an idle agent whose cwd is the
 * worktree keeps it open, and `wf reap` failed with EPERM (round docs/shadcn-copies-per-app, 2026-12-06).
 * An authenticated native session handoff (T3) keeps priority.
 */
export function rexWorkspaceHandoff(env: NodeJS.ProcessEnv): Seams['workspaceHandoff'] {
	if (!insideRex(env)) return null;
	const native = t3WorkspaceHandoff(env);
	return (path) => {
		const cwd = path.replace(/\\/g, '/');
		const call = {
			action: 'start',
			name: roundAgentName(path),
			cwd,
			placement: 'float',
			closeWhenDone: true,
			prompt: `You run the wf round in this worktree (${cwd}). Read .wf/state.json for its entry and round folder, then the round folder's TICKET.md, then run wf next (wfk next) from this worktree and do what it prints. Stay in this worktree.`,
		};
		return [
			...(native ? [native(path)] : []),
			'workspace handoff: Rex (not opened by wf)',
			`wf-owned checkout: ${path}`,
			`To work on it in Rex, start a Pi agent there with the rex_agent tool: rex_agent ${JSON.stringify(call)}`,
			'Before the start, save the request and scope answers in the round folder\'s TICKET.md, and carry any unsaved context into the prompt. The agent starts inside the checkout, which is what wf next needs; this session cannot move there. closeWhenDone releases the folder once the agent finishes, so wf reap can remove it (on Windows an idle agent inside the worktree makes reap fail with EPERM); rex_agent resume brings the agent back.',
			`For a plain shell tab instead (argv): ${JSON.stringify(['wfk', 'rex', 'open', cwd])}. It opens a shell tab at this checkout in the current Rex session without taking focus, or reuses the tab labelled for this branch; it starts no agent.`,
			'Neither moves this session. Closing a tab or agent is not wf reap or delivered work; use the recorded wf entry for cleanup.',
		].join('\n');
	};
}
