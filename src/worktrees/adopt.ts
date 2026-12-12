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
// from another session took the ordinary path and deleted the T3 worktree). A reap that releases the
// round marks the record reaped; the record goes once nothing keeps it (`recordKeptBecause`; #261: it
// was never deleted, one file per adoption for ever).
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { baseBranch, releaseBranches } from '../project.ts';
import { seams } from '../seams.ts';
import type { SessionWorkspace } from '../seams.ts';
import { readState } from '../round/state.ts';
import { listWorktrees } from './worktree-registry.ts';
import { excludeWfFolder } from './worktree.ts';

/** The round record a checkout already has: null when it has no `.wf/state.json`. */
export type RoundRecord = { readonly adopted?: { readonly from: string; readonly branch: string; readonly at?: string }; readonly folder?: string };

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
	/** The upstream the current branch is published as; null when none. An upstream that is the round's base or a protected branch (cut from origin/dev) is not one. */
	readonly upstream: string | null;
	/** A remote branch with the current branch's name that it does not track (a host's generated names repeat); null when none. */
	readonly sameName: string | null;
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

/**
 * The adoption to run, or why not. `from`: the name the host gave the branch (recorded as state.adopted.from).
 * `resume`: a half-done adoption of this branch is finished; `at`: when it began (null: now). `notes`: what
 * to say that refuses nothing.
 */
export type Adoption = { kind: 'adopt'; path: string; from: string; branch: string; resume: boolean; at: string | null; notes: string[] } | { kind: 'refused'; why: string };

/** Pure: two branch names that differ only in letter case. */
export const sameNameOtherCase = (a: string, b: string): boolean => a !== b && a.toLowerCase() === b.toLowerCase();

/** Judge the binding and the checkout before anything is fetched, renamed or written. */
export function adoptionGap({ binding, facts, branch }: { binding: SessionWorkspace | null; facts: CheckoutFacts; branch: string }): Adoption {
	const refused = (why: string): Adoption => ({ kind: 'refused', why });
	if (!binding) return refused('--here adopts the checkout a session host created for this session (a T3 subagent\'s worktree); this process has no native session binding. In a terminal, run wf new <branch> without --here');
	if (binding.kind === 'unavailable') return refused('native session workspace unavailable — cannot verify which checkout this session is bound to');
	if (binding.attached !== true) return refused(`this session is bound to the project root (${binding.path}), not a checkout of its own; --here never makes the project's root checkout a round. Run wf new <branch> without --here for a new worktree`);
	if (!samePath(facts.top, binding.path)) return refused(`the shell is in ${facts.top}, but this session is bound to ${binding.path}; run wf new --here from the bound checkout (a shell cd does not move the session)`);
	if (facts.main && samePath(facts.top, facts.main)) return refused(`${facts.top} is the repository's main checkout; a round never runs in it`);
	// The host's own name for the branch is the way back (live smoke of #275, 2026-12-08: the line named none).
	if (facts.current === null) return refused(binding.branch
		? `HEAD is detached; adoption needs the branch the host created, ${binding.branch}: run git switch ${binding.branch}, then wf new again`
		: 'HEAD is detached, and the session host names no branch for this checkout; adoption needs the branch the host created: switch to it, then run wf new again');
	if (protectedBranch(facts.current, facts.defaultBranch)) return refused(`this checkout is on ${facts.current}, a base or deploy branch; it is never renamed into a round`);
	if (protectedBranch(branch, facts.defaultBranch)) return refused(`${branch} is a base or deploy branch; name the round's own branch`);
	// A half-done adoption of this same branch: the record was written right after the rename, and setup,
	// classify or the round folder did not finish (no `folder` yet). Its changes since are wf's own setup.
	const adopted = facts.round?.adopted;
	const resume = Boolean(adopted) && adopted?.branch === branch && facts.current === branch && !facts.round?.folder;
	if (resume && adopted) {
		if (binding.branch !== null && binding.branch !== adopted.from && binding.branch !== branch) return refused(`the session host names branch ${binding.branch}, but this checkout's adoption was of ${adopted.from}; open a session bound to this checkout`);
		// The adoption began at the first run: its time stays, in the state and in the host-owned record (#261: they disagreed).
		return { kind: 'adopt', path: facts.top, from: adopted.from, branch, resume: true, at: adopted.at ?? null, notes: [] };
	}
	if (facts.round) return refused(`this checkout is already a round (.wf/state.json)${adopted ? ` adopted as ${adopted.branch}` : ''}: resume it with wf next`);
	if (facts.dirty.length) return refused(`uncommitted changes (${facts.dirty.slice(0, 5).join(', ')}${facts.dirty.length > 5 ? ', …' : ''}); adoption starts from a clean checkout: commit or remove them first`);
	// The host's metadata names the branch it created. After a rename whose next step failed before the
	// record was written, Git is on the requested branch and the host's name no longer exists: the same adoption.
	const from = binding.branch ?? facts.current;
	if (from !== facts.current && !(facts.current === branch && !facts.branchExists(from))) {
		return refused(`the session host names branch ${from} but Git is on ${facts.current}; switch back to ${from} or open a session bound to this checkout`);
	}
	if (facts.upstream) return refused(`branch ${facts.current} is published: it tracks ${facts.upstream}, which is not the round's base; renaming it would orphan that remote branch and any PR on it. Adopt only a fresh checkout the host made for this session, or run wf new <branch> without --here from the project root`);
	// The same name in another case is this checkout's own branch, not another one: on a case-insensitive
	// file system Git finds `refs/heads/fix/JX-1865-…` as the loose ref T3 wrote for `fix/jx-1865-…`
	// (JX-1865, 2026-12-05: T3 named the branch in lower case and wf refused the ticket's own case).
	if (facts.current !== branch && !sameNameOtherCase(facts.current, branch) && facts.branchExists(branch)) return refused(`branch ${branch} already exists; choose a new round branch name`);
	// A remote branch that only shares the name (T3's model-picked names repeat, #261): this branch does
	// not track it, and renaming a local branch never touches a remote one. Whatever that remote branch
	// holds is not here: a checkout with commits the base lacks is refused after the fetch (baseAction).
	const notes = facts.sameName && facts.current !== branch ? [`${facts.sameName} has the same name as this checkout's branch ${facts.current}, which does not track it; the rename leaves ${facts.sameName} as it is`] : [];
	return { kind: 'adopt', path: facts.top, from, branch, resume: false, at: null, notes };
}

/**
 * Whether plain `wf new` adopts this checkout, as `--here` does: the session is bound to a host
 * checkout of its own, the shell is in it, and `--here` would adopt it with no work of its own (clean,
 * no round yet, no commits or remote branch of its own). A new worktree could never be this session's,
 * so its setup would be spent on a round the session is refused in. Until 2026-12-06 wf refused here
 * and asked for `--here`; Shay's ruling that day (Inbox thread "Worktrees without herdr") made plain
 * `wf new` take the checkout over by itself. A session bound to a wf round (the existing-worktree
 * fallback) or to a checkout with work of its own still cuts a new worktree, as do the project root and
 * a terminal (PR #260 review: the first refusal hit every attached session).
 */
export function adoptsOwnCheckout(binding: SessionWorkspace | null, facts: CheckoutFacts | null, branch: string): boolean {
	if (!binding || binding.kind !== 'bound' || binding.attached !== true || !facts || !samePath(facts.top, binding.path)) return false;
	// Uncommitted changes are work of its own too: such a checkout may orchestrate a round elsewhere.
	const judged = adoptionGap({ binding, facts, branch });
	return judged.kind === 'adopt' && (judged.resume || facts.ownCommits === 0);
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
	let sameName: string | null = null;
	if (current) {
		const remote = quiet(['config', '--get', `branch.${current}.remote`]).stdout?.trim();
		const merged = quiet(['config', '--get', `branch.${current}.merge`]).stdout?.trim().replace(/^refs\/heads\//, '');
		if (remote && merged && !upstreamIsBase({ remote, merged }, base, defaultBranch)) upstream = remote === '.' ? merged : `${remote}/${merged}`;
		const remotes = quiet(['for-each-ref', '--format=%(refname:short)', 'refs/remotes']).stdout?.split('\n').map((r) => r.trim()).filter(Boolean) ?? [];
		sameName = remotes.find((ref) => ref.slice(ref.indexOf('/') + 1) === current) ?? null;
	}
	const counted = quiet(['rev-list', '--count', `${base}..HEAD`]);
	const ownCommits = counted.status === 0 ? Number(counted.stdout.trim()) : null;
	return { top, main, current, round, dirty, branchExists, upstream, sameName, defaultBranch, ownCommits };
}

/**
 * Pure: whether a branch's upstream (`branch.<b>.remote`/`.merge`) is only where it was cut from: the
 * round's base, as `wf new --base` names it (`origin/feature-x`, or a local `feature-x`), or a protected
 * branch. Git's autoSetupMerge sets such an upstream on a checkout cut from a remote branch; it is not
 * the branch's own publication (#261: a custom --base was judged against dev only, and a T3 checkout
 * cut from it was refused as published).
 */
export function upstreamIsBase({ remote, merged }: { remote: string; merged: string }, base: string, defaultBranch: string | null): boolean {
	const tracked = remote === '.' ? merged : `${remote}/${merged}`;
	return tracked === base.replace(/^refs\/(heads|remotes)\//, '') || protectedBranch(merged, defaultBranch);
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

/**
 * A checkout a session host made and `wf new --here` adopted: reap never removes it. `reaped`: when a
 * reap released its round (archived the record, ran the teardown); after that the record goes once
 * nothing keeps it (`recordKeptBecause`: no registration or `.git` at its path, no worktree on its
 * branch, nothing but folders and links left in its folder), by `pruneHostOwned`.
 */
export type HostOwned = { readonly path: string; readonly branch: string; readonly from: string; readonly at: string; readonly reaped?: string };
/** A record as read back: `file` is where it lives (`<common Git dir>/wf-host-owned/<hash>.json`), null when only the round's state has it. */
export type HostOwnedEntry = HostOwned & { readonly file: string | null };

const HOST_OWNED = 'wf-host-owned';
const commonDir = (cwd: string) => execFileSync('git', ['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const recordFile = (common: string, path: string) => join(common, HOST_OWNED, `${createHash('sha256').update(spelled(path)).digest('hex').slice(0, 32)}.json`);

/** Record (or re-record, with the round's branch or its reap) that the checkout at `path` belongs to its session host. Atomic: a reader never sees half a record. Returns the record's file. */
export function recordHostOwned(path: string, record: Omit<HostOwned, 'path'>, common = commonDir(path)): string {
	const file = recordFile(common, path);
	mkdirSync(dirname(file), { recursive: true });
	const temporary = `${file}.${process.pid}.tmp`;
	writeFileSync(temporary, `${JSON.stringify({ path: resolve(path).replace(/\\/g, '/'), ...record })}\n`);
	renameSync(temporary, file);
	return file;
}

/** Every host-owned record in the repository's common Git directory. */
export function hostOwnedRecords(common: string): HostOwnedEntry[] {
	const dir = join(common, HOST_OWNED);
	let names: string[];
	try { names = readdirSync(dir).filter((name) => name.endsWith('.json')); } catch {
		// No record directory: nothing was ever adopted in this repository.
		return [];
	}
	return names.flatMap((name): HostOwnedEntry[] => {
		const file = join(dir, name);
		try {
			const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<HostOwned>;
			return typeof parsed.path === 'string' && typeof parsed.branch === 'string' ? [{ ...(parsed as HostOwned), file }] : [];
		} catch {
			// A record cut short by a crash names nothing; the atomic rename above makes this a leftover temp, never a record.
			return [];
		}
	});
}

/** A worktree Git registers, as `git worktree list` shows it (worktree-registry.ts WorktreeEntry). */
export type RegisteredTree = { readonly path: string; readonly branch: string | null };

// Several records for one branch (an older reaped one whose checkout Git still registers, and a newer
// adoption): the unreaped one, then the newest (#262 review N3: readdir's order decided).
const preferred = (records: HostOwnedEntry[]) => [...records].sort((a, b) => Number(Boolean(a.reaped)) - Number(Boolean(b.reaped)) || (b.at ?? '').localeCompare(a.at ?? ''))[0] ?? null;

/**
 * The host-owned record for a reap target, from the repository's common Git directory: by the
 * checkout's path when the branch still resolves to one, else by the branch (the host removed the
 * checkout and maybe the branch). A record for the branch at a different live path is another
 * checkout's, not this one's. `moved`: the registered worktrees, given when the target is no ordinary
 * round; then a path that matches no record falls back to a record of the branch whose own path Git no
 * longer registers: the same checkout, moved (`git worktree move`, #262 review S2: the moved checkout
 * matched nothing, and the ordinary reap removed it).
 */
export function hostOwnedRecord(common: string, { path, branch, moved }: { path: string | null; branch: string; moved?: readonly RegisteredTree[] }): HostOwnedEntry | null {
	const records = hostOwnedRecords(common);
	if (path === null) return preferred(records.filter((record) => record.branch === branch));
	const here = records.find((record) => sameCheckout(record.path, path));
	if (here || !moved) return here ?? null;
	const registered = moved.map((tree) => tree.path);
	return preferred(records.filter((record) => record.branch === branch && checkoutGone(record.path, registered)));
}

/**
 * Pure but for the disk: whether there is no checkout at a recorded path any more: no `.git` there (a
 * linked worktree has one), and Git no longer registers a worktree there (`registered`: the paths `git
 * worktree list` shows). A folder deleted under a live registration is not gone yet: Git would still
 * call it a worktree. A folder left without `.git` is not a checkout: reap took the residue `git
 * worktree remove` leaves (`firstFile`) for a live checkout whose round was already reaped. Reap
 * releases an orphan by this test; deleting the record asks more (`recordKeptBecause`).
 */
export function checkoutGone(path: string, registered: readonly string[], exists: (path: string) => boolean = existsSync): boolean {
	return !exists(join(path, '.git')) && !registered.some((tree) => sameCheckout(tree, path));
}

/**
 * The first file under `path` that is neither a folder nor a link, or null when there is none (or no
 * folder). Links are not followed. A folder it cannot read counts as holding something. `git worktree
 * remove` leaves the folders that held a round's skill links (measured 2026-11-28:
 * ~/.t3/worktrees/jeweleryx-team/t3-17e0d1e8-… kept .agents, .claude and .pi after the PR #260 e2e's
 * cleanup): folders and links only.
 */
export function firstFile(path: string): string | null {
	let names: string[];
	try { names = readdirSync(path); } catch (error) {
		// No folder: nothing left. Anything else (not a folder, no access): not verifiably empty.
		return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : path;
	}
	for (const name of names) {
		const entry = join(path, name);
		let stat: ReturnType<typeof lstatSync>;
		try { stat = lstatSync(entry, { throwIfNoEntry: false }); } catch {
			// An entry it cannot read is something left: the record stays.
			return entry;
		}
		if (!stat || stat.isSymbolicLink()) continue;
		const inner = stat.isDirectory() ? firstFile(entry) : entry;
		if (inner !== null) return inner;
	}
	return null;
}

/**
 * Why a reaped record stays, or null when it may go. It stays while Git registers a worktree at its
 * path, while a `.git` is there, while any registered worktree has its branch (or the host's original
 * name, `from`) checked out, and while its folder holds anything but folders and links. The branch
 * covers a checkout moved with `git worktree move`: its new path matches nothing, but its branch still
 * names it (#262 review S2). Not covered: a checkout both moved and switched to another branch, or
 * one copied outside Git. `exists`/`fileIn`: the disk, replaceable in pure arms.
 */
export function recordKeptBecause(record: Pick<HostOwned, 'path' | 'branch' | 'from'>, trees: readonly RegisteredTree[], { exists = existsSync, fileIn = firstFile }: { exists?: (path: string) => boolean; fileIn?: (path: string) => string | null } = {}): string | null {
	if (trees.some((tree) => sameCheckout(tree.path, record.path))) return `Git still registers a worktree at ${record.path} (git worktree prune forgets it once the folder is gone)`;
	if (exists(join(record.path, '.git'))) return `${record.path} is still a checkout (it has a .git)`;
	const holder = trees.find((tree) => tree.branch !== null && (tree.branch === record.branch || tree.branch === record.from));
	if (holder) return `the worktree at ${holder.path} has ${holder.branch} checked out (the same checkout moved, or one on its branch)`;
	const left = fileIn(record.path);
	if (left !== null) return `${record.path} still holds ${left}, not only the folders and links a removed checkout leaves`;
	return null;
}

/**
 * Delete a host-owned record whose round is released and that nothing keeps. Best-effort: returns
 * null, or why it could not (the error's code). Housekeeping never gates a reap or an adoption (#262
 * review S1: a record held open by another process made every reap in the repository throw EPERM
 * before it did anything, and turned a finished reap into an uncaught exception).
 */
export function forgetHostOwned(file: string): string | null {
	try {
		rmSync(file, { force: true });
		return null;
	} catch (error) {
		// Handled: returned to the caller, which says it once; the next reap or adoption retries.
		return (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : String(error));
	}
}

/** What a record that could not be removed says. */
export const forgetFailedLine = (file: string, code: string) => `could not remove ${file}: ${code}; the next reap retries`;

/**
 * Delete the records whose round was reaped and that nothing keeps (`recordKeptBecause`; #261: the
 * folder grew for ever, one record per adoption). A record whose round was never reaped stays: its
 * stack and database are still out there, and `wf reap <branch>` finds them through it. Never throws:
 * returns each record it tried, with null or the error code of a removal that failed.
 */
export function pruneHostOwned(common: string, trees: readonly RegisteredTree[], forget: (file: string) => string | null = forgetHostOwned): { record: HostOwnedEntry; error: string | null }[] {
	return hostOwnedRecords(common).flatMap((record) => {
		if (!record.reaped || !record.file) return [];
		let kept: string | null;
		try { kept = recordKeptBecause(record, trees); } catch {
			// A record it cannot judge stays; the sweep goes on with the next one.
			return [];
		}
		return kept === null ? [{ record, error: forget(record.file) }] : [];
	});
}

/**
 * The paths a fast-forward from HEAD to `base` would overwrite without a word: a file the base adds
 * where an ignored file or folder is (Git treats ignored paths as expendable), or under a path that is
 * an ignored file here. Measured 2026-11-28, git 2.54: `merge --ff-only` replaced an ignored file's
 * contents with the base's, replaced an ignored file `foo` with the base's folder `foo/`, and an
 * ignored folder `bar/` (and the file in it) with the base's file `bar`, all with exit 0. Untracked
 * files that are not ignored need no check: adoption refuses any (`dirty`), and Git refuses them too.
 * On a case-insensitive file system an ignored `Case.txt` collides with an added `case.txt` and is
 * refused: there it is the same file, so that refusal is right (PR #262 review N7, measured).
 */
export function ignoredCollisions(top: string, base: string): string[] {
	const added = execFileSync('git', ['-C', top, 'diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', 'HEAD', base], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 }).split('\0').filter(Boolean);
	const hits = new Set<string>();
	const isFile = (rel: string) => {
		try { return !lstatSync(join(top, rel)).isDirectory(); } catch {
			// Nothing there: no collision on this prefix.
			return false;
		}
	};
	for (const file of added) {
		if (lstatSync(join(top, file), { throwIfNoEntry: false })) { hits.add(file); continue; }
		const parts = file.split('/');
		for (let i = 1; i < parts.length; i++) {
			const prefix = parts.slice(0, i).join('/');
			if (isFile(prefix)) { hits.add(prefix); break; }
		}
	}
	return [...hits];
}

/**
 * Bring the adopted checkout onto the base, record it as the host's, rename its branch, write the
 * round's first state (`recordState`, with `adopted`) and run the project's setup there. Every refusal
 * comes before the first change. After a failure the state says `adopted` and has no round folder yet:
 * rerunning the same `wf new <branch> --here` resumes it (adoptionGap's `resume`).
 */
export async function adoptCheckout({ adoption, base, port, log, recordState }: { adoption: Extract<Adoption, { kind: 'adopt' }>; base: string; port: number; log: string; recordState: (adopted: { from: string; branch: string; at: string }) => void }): Promise<void> {
	const { path, branch, from } = adoption;
	for (const note of adoption.notes) console.log(`wf new --here: ${note}`);
	const git = (args: string[]) => execFileSync('git', ['-C', path, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
	// Not `--branch`: that expands reflog shorthand (`@{-1}`) into an existing name (PR #260 review).
	if (spawnSync('git', ['-C', path, 'check-ref-format', `refs/heads/${branch}`]).status !== 0 || branch.includes('@{')) throw new Error(`nothing changed — ${branch} is not a valid branch name`);
	const action = baseAction(baseStanding(path, base), base, git(['branch', '--show-current']).trim() || from);
	if (action.kind === 'refused') throw new Error(`nothing changed — ${action.why}`);
	if (action.kind === 'fast-forward') {
		const collisions = ignoredCollisions(path, base);
		if (collisions.length) throw new Error(`nothing changed — ${base} adds ${collisions.length} path(s) that exist here as ignored files or folders, which the fast-forward would overwrite without a word: ${collisions.slice(0, 10).join(', ')}${collisions.length > 10 ? ', …' : ''}. Move or delete them, then rerun`);
	}
	// After the last refusal: in a linked worktree this writes the repository's shared .git/config, and
	// "nothing changed" must hold (#262 review N5). Windows: same reason as addWorktree
	// (workspace-allocation.ts, BJEW-602): a long tracked path fails the checkout the fast-forward does.
	if (process.platform === 'win32') git(['config', 'core.longpaths', 'true']);
	if (action.kind === 'fast-forward') {
		git(['merge', '--ff-only', '--quiet', base]);
		console.log(`wf new --here: fast-forwarded this checkout to ${base} (it had no commits of its own)`);
	}
	const at = adoption.at ?? new Date().toISOString();
	// Before the rename: from here on a reap of either name finds the checkout the host's. The same
	// moment keeps the record space bounded: reaped records whose checkouts are gone go.
	const common = commonDir(path);
	for (const { record, error } of pruneHostOwned(common, listWorktrees(path))) {
		if (error) console.log(`wf new --here: host-owned record ${forgetFailedLine(record.file!, error)}`);
	}
	recordHostOwned(path, { branch, from, at }, common);
	const current = git(['branch', '--show-current']).trim();
	if (current !== branch) {
		// An upstream that is only the base it was cut from (adoptionGap refused any other): a created
		// round has none (workspace-allocation.ts), and the renamed branch must not pull or push the base.
		if (spawnSync('git', ['-C', path, 'config', '--get', `branch.${current}.merge`]).status === 0) git(['branch', '--unset-upstream', current]);
		if (sameNameOtherCase(current, branch)) {
			// A case-only rename: Git on a case-insensitive file system refuses it ("a branch named … already
			// exists"), so it goes through a name of its own (measured on Git for Windows, 2026-12-06).
			const step = `wf-rename-${process.pid}-${Date.now()}`;
			git(['branch', '-m', current, step]);
			git(['branch', '-m', step, branch]);
		} else git(['branch', '-m', current, branch]);
		console.log(`wf new --here: renamed branch ${current} → ${branch}; the session host may keep showing ${current}`);
	}
	excludeWfFolder(path);
	// The first state names the adoption, before setup or classify: a failure from here on leaves a
	// checkout that both the binding check and a rerun recognise (PR #260 review: the record came last).
	recordState({ from, branch, at });
	const setup = seams.setupCheckout ?? (await import('./git-worktree.ts')).setupCheckout;
	await setup({ path, branch, port, log });
}
