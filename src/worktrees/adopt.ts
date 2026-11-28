// adopt.ts — `wf new <branch> --here`: make the checkout a session host created for this session the
// round, instead of cutting a second one beside it. 2026-11-28: T3's delegate_task gives a subagent
// either the project root or a fresh T3 worktree (~/.t3/worktrees/<project>/t3-<id>), never a
// checkout wf made, and a thread cannot rebind. A subagent that ran plain `wf new` got a worktree no
// session was bound to, and next/serve/seed/check refused it (session-workspace.ts, JX-1426). The
// workaround, a top-level thread launched on the wf checkout, never woke its parent.
//
// The branch: wf renames the host's branch to the round's. Ports, stack hostnames, the database, the
// PR branch and the project's branch rules (a project's hooks may key on the branch prefix) all
// derive from the branch name, and the host's generated name (T3: a model picks it, e.g.
// chore/probe-branch-binding) follows none of them. The host keeps its old name in its metadata
// (measured), which session-workspace.ts accepts at this path only (state.adopted).
//
// The base: the host cuts from whatever its project root has (T3 used a local base branch months
// behind its remote, 2026-11-28). Only a checkout with no commits of its own is adopted: it is
// fast-forwarded to the fetched base, which rewrites nothing. One with commits of its own (ahead of
// the base or diverged from it) is refused with the commands to run, because those commits would
// become the round's diff, and wf does not rewrite them (Shay's ruling on the PR #260 review,
// 2026-11-28: a clean checkout one commit ahead was adopted silently). A branch with an upstream of
// its own is refused too: renaming it orphans its remote branch and any PR on it.
//
// The checkout stays the host's: before the rename, wf records it in the repository's common Git
// directory (`hostOwnedRecord`), outside the checkout and outside `.wf/`. Reap reads that record and
// never removes a recorded checkout, also after `.wf/` is gone (PR #260 review: a second forced reap
// from another session took the ordinary path and deleted the T3 worktree).
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { baseBranch, releaseBranches } from '../project.ts';
import { seams } from '../seams.ts';
import type { SessionWorkspace } from '../seams.ts';
import { readState } from '../round/state.ts';
import { listWorktrees } from './worktree-registry.ts';
import { excludeWfFolder } from './worktree.ts';

/** The round record a checkout already has: null when it has no `.wf/state.json`. */
export type RoundRecord = { readonly adopted?: { readonly from: string; readonly branch: string }; readonly folder?: string };

/** What adoption needs to know about the checkout; read once by `checkoutFacts`, judged by `adoptionGap`. */
export type CheckoutFacts = {
	readonly top: string;
	/** The repository's main checkout (null in a bare layout): never a round. */
	readonly main: string | null;
	/** Git's current branch, or null when HEAD is detached. */
	readonly current: string | null;
	/** The round already here; `{}` when its state cannot be read (still a round, never adopted over). */
	readonly round: RoundRecord | null;
	/** `git status --porcelain` lines: tracked changes and untracked files, not ignored ones. */
	readonly dirty: readonly string[];
	readonly branchExists: (branch: string) => boolean;
	/** The remote branch the current branch is published as (its upstream, or a remote branch of the same name); null when none. An upstream that is a protected branch (cut from origin/dev) is not one. */
	readonly upstream: string | null;
	/** The remote's default branch (origin/HEAD), protected like the project's base. */
	readonly defaultBranch: string | null;
	/** Commits on HEAD that the base (as this clone has it, unfetched) lacks; null when the base cannot be resolved. */
	readonly ownCommits: number | null;
};

const canonical = (path: string) => {
	const real = realpathSync.native(path);
	return process.platform === 'win32' ? real.toLowerCase() : real;
};
const samePath = (a: string, b: string) => {
	try { return canonical(a) === canonical(b); } catch {
		// A path that does not resolve is not the checkout this process runs in.
		return false;
	}
};
// A recorded checkout may be gone (its host removed it): compare what still resolves canonically, and
// a missing one by its spelling.
const spelled = (path: string) => {
	const plain = resolve(path).replace(/\\/g, '/').replace(/\/+$/, '');
	return process.platform === 'win32' ? plain.toLowerCase() : plain;
};
export const sameCheckout = (a: string, b: string) => {
	try { return canonical(a) === canonical(b); } catch {
		// One of them is gone: the spelling is all there is to compare.
		return spelled(a) === spelled(b);
	}
};

// Pure: a protected branch is one rounds are cut from or that a deploy uses: the project's base and
// release branches, the remote's default branch, and main/master in any repository (JewelryX's main
// is its deploy branch, neither base nor release: PR #260 review). `v[0-9]*` is a glob over ref names.
export function protectedBranch(branch: string, defaultBranch: string | null = null): boolean {
	const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
	return branch === baseBranch || branch === 'main' || branch === 'master' || branch === defaultBranch || releaseBranches.some((pattern) => glob(pattern).test(branch));
}

/** The adoption to run, or why not. `from`: the name the host gave the branch (recorded as state.adopted.from). `resume`: a half-done adoption of this branch is finished. */
export type Adoption = { kind: 'adopt'; path: string; from: string; branch: string; resume: boolean } | { kind: 'refused'; why: string };

/** Judge the binding and the checkout before anything is fetched, renamed or written. */
export function adoptionGap({ binding, facts, branch }: { binding: SessionWorkspace | null; facts: CheckoutFacts; branch: string }): Adoption {
	const refused = (why: string): Adoption => ({ kind: 'refused', why });
	if (!binding) return refused('--here adopts the checkout a session host created for this session (a T3 subagent\'s worktree); this process has no native session binding. In a terminal, run wf new <branch> without --here');
	if (binding.kind === 'unavailable') return refused('native session workspace unavailable — cannot verify which checkout this session is bound to');
	if (binding.attached !== true) return refused(`this session is bound to the project root (${binding.path}), not a checkout of its own; --here never makes the project's root checkout a round. Run wf new <branch> without --here for a new worktree`);
	if (!samePath(facts.top, binding.path)) return refused(`the shell is in ${facts.top}, but this session is bound to ${binding.path}; run wf new --here from the bound checkout (a shell cd does not move the session)`);
	if (facts.main && samePath(facts.top, facts.main)) return refused(`${facts.top} is the repository's main checkout; a round never runs in it`);
	if (facts.current === null) return refused('HEAD is detached; adoption needs the branch the host created');
	if (protectedBranch(facts.current, facts.defaultBranch)) return refused(`this checkout is on ${facts.current}, a base or deploy branch; it is never renamed into a round`);
	if (protectedBranch(branch, facts.defaultBranch)) return refused(`${branch} is a base or deploy branch; name the round's own branch`);
	// A half-done adoption of this same branch: the record was written right after the rename, and setup,
	// classify or the round folder did not finish (no `folder` yet). Its changes since are wf's own setup.
	const adopted = facts.round?.adopted;
	const resume = Boolean(adopted) && adopted?.branch === branch && facts.current === branch && !facts.round?.folder;
	if (resume && adopted) {
		if (binding.branch !== null && binding.branch !== adopted.from && binding.branch !== branch) return refused(`the session host names branch ${binding.branch}, but this checkout's adoption was of ${adopted.from}; open a session bound to this checkout`);
		return { kind: 'adopt', path: facts.top, from: adopted.from, branch, resume: true };
	}
	if (facts.round) return refused(`this checkout is already a round (.wf/state.json)${adopted ? ` adopted as ${adopted.branch}` : ''}: resume it with wf next`);
	if (facts.dirty.length) return refused(`uncommitted changes (${facts.dirty.slice(0, 5).join(', ')}${facts.dirty.length > 5 ? ', …' : ''}); adoption starts from a clean checkout: commit or remove them first`);
	// The host's metadata names the branch it created. After a rename whose next step failed before the
	// record was written, Git is on the requested branch and the host's name no longer exists: the same adoption.
	const from = binding.branch ?? facts.current;
	if (from !== facts.current && !(facts.current === branch && !facts.branchExists(from))) {
		return refused(`the session host names branch ${from} but Git is on ${facts.current}; switch back to ${from} or open a session bound to this checkout`);
	}
	if (facts.upstream) return refused(`branch ${facts.current} is published as ${facts.upstream}; renaming it would orphan that remote branch and any PR on it. Adopt only a checkout the host made for this session, or run wf new <branch> without --here from the project root`);
	if (facts.current !== branch && facts.branchExists(branch)) return refused(`branch ${branch} already exists; choose a new round branch name`);
	return { kind: 'adopt', path: facts.top, from, branch, resume: false };
}

/**
 * Plain `wf new` from the host checkout this session is bound to, while that checkout is one
 * `--here` would adopt (clean, no round yet, no commits or remote branch of its own): the new
 * worktree could never be this session's, so its setup would be spent on a round the session is
 * refused in. Refused before anything is fetched or created. A session bound to a wf round (the
 * existing-worktree fallback) or to a checkout with work of its own gets plain `wf new` unchanged,
 * as do the project root and a terminal (PR #260 review: the first version refused every attached
 * session and pointed rounds at a `--here` that then refused them).
 */
export function ownCheckoutGap(binding: SessionWorkspace | null, facts: CheckoutFacts | null, branch: string): string | null {
	if (!binding || binding.kind !== 'bound' || binding.attached !== true || !facts || !samePath(facts.top, binding.path)) return null;
	// Uncommitted changes are work of its own too: such a checkout may orchestrate a round elsewhere.
	const judged = adoptionGap({ binding, facts, branch });
	if (judged.kind !== 'adopt' || (!judged.resume && facts.ownCommits !== 0)) return null;
	return `this session is bound to its own host checkout ${binding.path}, which has no round and no work of its own; a new worktree could never be bound to this session. Make this checkout the round: wf new <branch> --here --class A|B|C [--id <id>]. To cut a separate worktree anyway, run wf new from the project root or a terminal`;
}

/** Read the checkout the shell is in; throws outside a Git work tree. */
export function checkoutFacts(cwd: string, base: string): CheckoutFacts {
	const git = (args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
	const quiet = (args: string[]) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
	const top = git(['rev-parse', '--show-toplevel']).trim();
	const trees = listWorktrees(top);
	const main = trees[0] && !trees[0].bare ? trees[0].path : null;
	const current = git(['branch', '--show-current']).trim() || null;
	const dirty = git(['status', '--porcelain', '--untracked-files=all']).split('\n').map((line) => line.trimEnd()).filter(Boolean);
	const branchExists = (name: string) => spawnSync('git', ['-C', top, 'show-ref', '--verify', '--quiet', `refs/heads/${name}`]).status === 0;
	const defaultBranch = quiet(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).stdout?.trim().replace(/^origin\//, '') || null;
	let round: RoundRecord | null = null;
	if (existsSync(join(top, '.wf', 'state.json'))) {
		try { round = readState(top) ?? {}; } catch {
			// A state that cannot be read is still a round: adoption refuses it, and wf next reports why.
			round = {};
		}
	}
	let upstream: string | null = null;
	if (current) {
		const remote = quiet(['config', '--get', `branch.${current}.remote`]).stdout?.trim();
		const merged = quiet(['config', '--get', `branch.${current}.merge`]).stdout?.trim().replace(/^refs\/heads\//, '');
		if (remote && merged && !protectedBranch(merged, defaultBranch)) upstream = `${remote}/${merged}`;
		const remotes = quiet(['for-each-ref', '--format=%(refname:short)', 'refs/remotes']).stdout?.split('\n').map((r) => r.trim()).filter(Boolean) ?? [];
		upstream ??= remotes.find((ref) => ref.slice(ref.indexOf('/') + 1) === current) ?? null;
	}
	const counted = quiet(['rev-list', '--count', `${base}..HEAD`]);
	const ownCommits = counted.status === 0 ? Number(counted.stdout.trim()) : null;
	return { top, main, current, round, dirty, branchExists, upstream, defaultBranch, ownCommits };
}

/** Where HEAD stands against the base: on it, behind it with nothing of its own, ahead of it, or diverged. `own`: HEAD's commits the base lacks. */
export type BaseStanding = { kind: 'equal' | 'behind' | 'ahead' | 'diverged'; own: number } | { kind: 'unknown' };

/** Pure: what adoption does about the base, or the refusal with the exact commands to run. */
export function baseAction(standing: BaseStanding, base: string, branch: string): { kind: 'none' | 'fast-forward' } | { kind: 'refused'; why: string } {
	if (standing.kind === 'equal') return { kind: 'none' };
	if (standing.kind === 'behind') return { kind: 'fast-forward' };
	if (standing.kind === 'unknown') return { kind: 'refused', why: `cannot resolve ${base} here; fetch it (git fetch origin) or pass --base <ref>` };
	const kept = `${branch}-own-work`;
	return {
		kind: 'refused',
		why: `this checkout has ${standing.own} commit(s) of its own that ${base} does not have${standing.kind === 'diverged' ? ' (and it lacks part of the base)' : ''}; --here adopts only a checkout with none, so the round's diff is the round's work. Keep them on a branch, start from the base, then rerun: git branch ${kept} HEAD && git reset --hard ${base}. To carry them into the round after adoption: git cherry-pick ${base}..${kept}`,
	};
}

export function baseStanding(top: string, base: string): BaseStanding {
	const git = (args: string[]) => spawnSync('git', ['-C', top, ...args], { encoding: 'utf8' });
	if (git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`]).status !== 0) return { kind: 'unknown' };
	const counted = git(['rev-list', '--left-right', '--count', `${base}...HEAD`]);
	if (counted.status !== 0) return { kind: 'unknown' };
	const [missing, own] = counted.stdout.trim().split(/\s+/).map(Number);
	if (own === 0) return { kind: missing === 0 ? 'equal' : 'behind', own };
	return { kind: missing === 0 ? 'ahead' : 'diverged', own };
}

// ── the host's checkout, recorded outside it ─────────────────────────────────

/** A checkout a session host made and `wf new --here` adopted: reap never removes it. */
export type HostOwned = { readonly path: string; readonly branch: string; readonly from: string; readonly at: string };

const HOST_OWNED = 'wf-host-owned';
const commonDir = (cwd: string) => execFileSync('git', ['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Record (or re-record, with the round's branch) that the checkout at `path` belongs to its session host. Atomic: a reader never sees half a record. */
export function recordHostOwned(path: string, record: Omit<HostOwned, 'path'>): void {
	const dir = join(commonDir(path), HOST_OWNED);
	mkdirSync(dir, { recursive: true });
	const file = join(dir, `${createHash('sha256').update(spelled(path)).digest('hex').slice(0, 32)}.json`);
	const temporary = `${file}.${process.pid}.tmp`;
	writeFileSync(temporary, `${JSON.stringify({ path: resolve(path).replace(/\\/g, '/'), ...record })}\n`);
	renameSync(temporary, file);
}

/**
 * The host-owned record for a reap target, from the repository's common Git directory: by the
 * checkout's path when the branch still resolves to one, else by the branch (the host removed the
 * checkout and maybe the branch). A record for the branch at a different live path is another
 * checkout's, not this one's.
 */
export function hostOwnedRecord(common: string, { path, branch }: { path: string | null; branch: string }): HostOwned | null {
	const dir = join(common, HOST_OWNED);
	let names: string[];
	try { names = readdirSync(dir).filter((name) => name.endsWith('.json')); } catch {
		// No record directory: nothing was ever adopted in this repository.
		return null;
	}
	const records = names.flatMap((name): HostOwned[] => {
		try {
			const parsed = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Partial<HostOwned>;
			return typeof parsed.path === 'string' && typeof parsed.branch === 'string' ? [parsed as HostOwned] : [];
		} catch {
			// A record cut short by a crash names nothing; the atomic rename above makes this a leftover temp, never a record.
			return [];
		}
	});
	return path !== null
		? records.find((record) => sameCheckout(record.path, path)) ?? null
		: records.find((record) => record.branch === branch) ?? null;
}

/**
 * Bring the adopted checkout onto the base, record it as the host's, rename its branch, write the
 * round's first state (`recordState`, with `adopted`) and run the project's setup there. Every refusal
 * comes before the first change. After a failure the state says `adopted` and has no round folder yet:
 * rerunning the same `wf new <branch> --here` resumes it (adoptionGap's `resume`).
 */
export async function adoptCheckout({ adoption, base, port, log, recordState }: { adoption: Extract<Adoption, { kind: 'adopt' }>; base: string; port: number; log: string; recordState: (adopted: { from: string; branch: string; at: string }) => void }): Promise<void> {
	const { path, branch, from } = adoption;
	const git = (args: string[]) => execFileSync('git', ['-C', path, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
	// Not `--branch`: that expands reflog shorthand (`@{-1}`) into an existing name (PR #260 review).
	if (spawnSync('git', ['-C', path, 'check-ref-format', `refs/heads/${branch}`]).status !== 0 || branch.includes('@{')) throw new Error(`nothing changed — ${branch} is not a valid branch name`);
	const action = baseAction(baseStanding(path, base), base, git(['branch', '--show-current']).trim() || from);
	if (action.kind === 'refused') throw new Error(`nothing changed — ${action.why}`);
	// Windows: same reason as addWorktree (workspace-allocation.ts, BJEW-602): a long tracked path
	// fails the checkout the fast-forward does.
	if (process.platform === 'win32') git(['config', 'core.longpaths', 'true']);
	if (action.kind === 'fast-forward') {
		git(['merge', '--ff-only', '--quiet', base]);
		console.log(`wf new --here: fast-forwarded this checkout to ${base} (it had no commits of its own)`);
	}
	const at = new Date().toISOString();
	// Before the rename: from here on a reap of either name finds the checkout the host's.
	recordHostOwned(path, { branch, from, at });
	const current = git(['branch', '--show-current']).trim();
	if (current !== branch) {
		// An upstream that is only the base it was cut from (adoptionGap refused any other): a created
		// round has none (workspace-allocation.ts), and the renamed branch must not pull or push the base.
		if (spawnSync('git', ['-C', path, 'config', '--get', `branch.${current}.merge`]).status === 0) git(['branch', '--unset-upstream', current]);
		git(['branch', '-m', current, branch]);
		console.log(`wf new --here: renamed branch ${current} → ${branch}; the session host may keep showing ${current}`);
	}
	excludeWfFolder(path);
	// The first state names the adoption, before setup or classify: a failure from here on leaves a
	// checkout that both the binding check and a rerun recognise (PR #260 review: the record came last).
	recordState({ from, branch, at });
	const setup = seams.setupCheckout ?? (await import('./git-worktree.ts')).setupCheckout;
	await setup({ path, branch, port, log });
}
