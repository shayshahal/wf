// session-workspace.ts — a native chat's workspace cannot be rebound by changing the shell's cwd.
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { readState } from '../round/state.ts';
import { seams } from '../seams.ts';

/**
 * A session the host gave a checkout of its own (T3's subagent worktree) can run a round there:
 * `wf new <branch>` from it adopts it (as `--here`, adopt.ts adoptsOwnCheckout). Named when such a session is refused for another round's path,
 * because a separate `wf new` checkout can never be bound to it (2026-11-28: T3's delegate_task offers
 * only the project root or a fresh T3 worktree, so a subagent that ran plain `wf new` was refused by
 * every next step). Not when its checkout is already a round: then the session belongs to that round.
 */
export const adoptGuidance = (bound: string) => `this session has its own host checkout (${bound}): to run the round in it, run wf new <branch> --class A|B|C [--id <id>] from that checkout: it adopts this checkout (as --here) instead of cutting a separate one`;

// What a session bound elsewhere can do, by what it is bound to.
function routeFor(binding: { path: string; attached?: boolean }): string {
	if (!binding.attached) return 'for a round not started yet, a subagent the host gives its own checkout (T3: delegate_task with isolation "worktree") can instead run it there with wf new <branch>, which adopts that checkout (as --here)';
	if (existsSync(join(binding.path, '.wf', 'state.json'))) return `this session belongs to the round at ${binding.path}: continue that round there, and run this one from a session bound to its own path`;
	return adoptGuidance(binding.path);
}

// The round's adoption record (state.adopted), read here so every caller gets the same rule: run.ts's
// guard, and `wf agree`/`wf review`, which check their named round themselves (PR #260 review: they
// passed no adoption and refused every adopted round). Unreadable state is no adoption: strict check.
function adoptionOf(worktree: string): { from: string; branch: string } | null {
	try { return readState(worktree)?.adopted ?? null; } catch {
		// A corrupt state is reported by the command that reads it; here it only loses the allowance.
		return null;
	}
}

/**
 * Refuse round work outside the native session's bound workspace; ordinary terminals have no gap.
 * An adopted round (state.adopted: `wf new --here` renamed the host's branch `from` to the round's
 * `branch`): the host keeps reporting the old name (T3, measured 2026-11-28: still the old name 20 s
 * after `git branch -m`), so at the adopted path that one stale name is accepted while Git is on the
 * round's branch; any other difference still refuses. The path match is what JX-1426 needed.
 */
export async function roundWorkspaceGap(worktree: string): Promise<string | null> {
	const binding = await seams.sessionWorkspace?.();
	if (!binding) return null;
	const guidance = `open or resume a session bound to this exact round path: ${worktree}. Changing the shell directory does not rebind the chat workspace`;
	if (binding.kind === 'unavailable') return `native session workspace unavailable — cannot verify the round workspace; ${guidance}`;
	let target: string;
	let bound: string;
	try {
		target = realpathSync.native(worktree);
		bound = realpathSync.native(binding.path);
	} catch {
		// Filesystem errors can expose unrelated paths; only the required round path is diagnostic.
		return `cannot verify the round workspace: canonical path unavailable; ${guidance}`;
	}
	if (process.platform === 'win32') {
		target = target.toLowerCase();
		bound = bound.toLowerCase();
	}
	if (target !== bound) return `native session workspace does not match the round workspace (session: ${binding.path}); ${guidance}; ${routeFor(binding)}`;
	const branch = spawnSync('git', ['-C', worktree, 'branch', '--show-current'], { encoding: 'utf8' });
	if (branch.status !== 0) return `cannot verify the round workspace: Git branch unavailable; ${guidance}`;
	const actual = branch.stdout.trim();
	if (binding.branch === null || binding.branch === actual) return null;
	const adopted = binding.attached === true ? adoptionOf(worktree) : null;
	if (adopted && binding.branch === adopted.from && actual === adopted.branch) return null;
	return `native session branch does not match the round's actual Git branch; ${guidance}`;
}

/**
 * Refuse cleanup of the calling native session's bound workspace or any ancestor, including on a
 * reap retry; ordinary terminals have no gap, and an unverifiable binding never authorizes removal.
 */
export async function reapWorkspaceGap(worktree: string, { recovering = false }: { recovering?: boolean } = {}): Promise<string | null> {
	const binding = await seams.sessionWorkspace?.();
	if (!binding) return null;
	const guidance = `leave or archive the bound session and run wf reap from a surviving checkout/session; target: ${worktree}. Changing the shell directory or forcing reap does not rebind the native session`;
	if (binding.kind === 'unavailable') return `native session workspace unavailable — cannot authorize cleanup; ${guidance}`;
	let bound: string;
	try {
		bound = realpathSync.native(binding.path);
	} catch {
		// A missing native workspace is not absence of a native session; never echo reader paths/errors.
		return `cannot verify the native session workspace: canonical path unavailable; ${guidance}`;
	}
	let target: string;
	try {
		target = realpathSync.native(worktree);
	} catch (error) {
		// Recovery may finish after removal only when the bound workspace above verifiably survives.
		if (recovering && error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
		return `cannot verify the reap target: canonical path unavailable; ${guidance}`;
	}
	// The reader names this process's session only: sibling chats cannot be enumerated, so this is a
	// containment guard, never a claim that no other live thread uses the target.
	if (process.platform === 'win32') {
		target = target.toLowerCase();
		bound = bound.toLowerCase();
	}
	const inside = relative(target, bound);
	if (inside === '' || (!isAbsolute(inside) && inside !== '..' && !inside.startsWith(`..${sep}`))) {
		return `reap target contains the calling native session's bound workspace; ${guidance}`;
	}
	return null;
}
