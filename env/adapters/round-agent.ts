// What the Rex and Herdr adapters share: the registered checkout they may open, and the name and first
// message of the Pi agent a round's handoff starts inside it.
import { realpathSync } from 'node:fs';
import { listWorktrees, worktreePathKey } from '../../src/worktrees/worktree-registry.ts';
import type { WorktreeEntry } from '../../src/worktrees/worktree-registry.ts';

export type HostRefusal = { readonly kind: 'refused'; readonly why: string };

/** Pure: an agent name from a checkout's folder name: lowercase a-z 0-9 - _, starting with a letter, at most 32 (rex_agent's and hc's name rule). */
export function roundAgentName(path: string, prefix = 'round'): string {
	const slug = (path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
	return `${prefix}-${slug || 'wf'}`.slice(0, 32).replace(/-+$/, '');
}

/** Pure: the first message of the agent that runs the round in a checkout (forward-slash path). */
export function roundAgentPrompt(cwd: string): string {
	return `You run the wf round in this worktree (${cwd}). Read .wf/state.json for its entry and round folder, then the round folder's TICKET.md, then run wf next (wfk next) from this worktree and do what it prints. Stay in this worktree.`;
}

/** Git owns path and branch authority: only an existing, registered, non-bare checkout of the caller's repository is opened. `host` prefixes the refusal ("wf rex", "wf herdr"). */
export function registeredCheckout(cwd: string, path: string, host: string, nothing: string): { kind: 'checkout'; entry: WorktreeEntry } | HostRefusal {
	const refused = (why: string): HostRefusal => ({ kind: 'refused', why: `${host}: ${why} ${nothing}` });
	let physical: string;
	try { physical = realpathSync.native(path); }
	catch { return refused('target checkout does not exist.'); }
	let trees: WorktreeEntry[];
	try { trees = listWorktrees(cwd); }
	catch { return refused('cannot read Git checkout registration.'); }
	try {
		const key = worktreePathKey(physical);
		const entry = trees.find((t) => worktreePathKey(t.path) === key);
		if (!entry || entry.bare) return refused('target must be an existing registered non-bare checkout of this repository.');
		return { kind: 'checkout', entry: { ...entry, path: physical } };
	} catch { return refused('checkout path identity is unavailable.'); }
}
