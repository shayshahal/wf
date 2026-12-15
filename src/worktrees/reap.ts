#!/usr/bin/env node
// reap.ts — wf reap <branch>: tear a merged round's worktree down (LIFECYCLE.md).
// Dry by default: it prints the steps as `would: <cmd>`. WF_FORCE_REAP=1 runs them,
// and is passed through to `wt remove` — the pre-remove hook wants it too when the
// round never reached step: merged.
// A round at step merged (wf deliver merged it) is reaped for real without the flag: the dry default
// guards unfinished work, and a finished round has none. BJEW-562 (2026-09-27): wf next said
// `wf reap <branch>`, it only printed its plan, and Claude Code's auto mode refused the flag.
// Every step tolerates "already gone": a reap that is re-run is a no-op, not an error.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { refuseCaller } from '../refusal.ts';
import { roundsDir, trackerCompletionGap } from '../project.ts';
import { writeCloneLaunch } from './new.ts';
import { t3ThreadArchiver } from '../plugin/t3-threads.ts';
import { readState } from '../round/state.ts';
import { mergedImplementationGap } from '../round/delivered-round.ts';
import { isMounted, mountChanges, mountTracked, unmountRecords, unpublishedRecords } from '../round/records.ts';
import { roundEvidenceFile } from '../gates/content-identity.ts';
import type { State } from '../round/state.ts';
import type { RemovalStep } from '../seams.ts';
import { noteRoundChanged } from '../seams.ts';
import { listWorktrees, removalPlan, resolveWorktree, slugForBranch } from './worktree.ts';
import { worktreePathKey } from './worktree-registry.ts';
import { readWorkspaceCleanup, runWorkspaceCleanup } from './workspace-cleanup.ts';
import { reapWorkspaceGap } from './session-workspace.ts';
import { acquireProcessLock } from '../process-lock.ts';
import { runRemovalStep } from './removal.ts';
import { canRemoveHostCheckout, clearResidue, removeHostCheckout } from './host-checkout.ts';
import type { HostCheckoutDeps } from './host-checkout.ts';
import { checkoutGone, forgetFailedLine, forgetHostOwned, hostOwnedRecord, hostOwnedRecords, pruneHostOwned, recordHostOwned, recordKeptBecause, sameCheckout } from './adopt.ts';
import type { HostOwnedEntry } from './adopt.ts';

// Pure: the uncommitted round paperwork in `git status --porcelain --untracked-files=all` output.
// The root REVIEW.md is written after deliver commits the round folder, so it is uncommitted on
// every round; reap deleted it and any unfinished SPEC/notes without a word (TJEW-700).
export function paperworkToKeep(porcelain: string) {
	return porcelain.split('\n').filter((l) => l.length > 3 && !l.startsWith(' D') && !l.startsWith('D '))
		.map((l) => l.slice(3).split(' -> ').at(-1)!.replace(/^"|"$/g, ''))
		.filter((f) => f.startsWith(`${roundsDir}/`) || /^(SPEC|SPEC-REVIEW|REVIEW)\.md$/.test(f));
}

// Pure: how to put the round's uncommitted paperwork back to the branch's commit once reap has a
// byte-identical copy of each file (`saved`). A modified tracked file is restored from HEAD; an untracked
// or newly added one is removed. Anything else (a rename, a deletion, a file not saved, a file outside the
// paperwork) is left as it is: the host then keeps the checkout, which is right for work wf did not save.
// 2026-12-05: every reaped T3 round kept 3 uncommitted files (AGREEMENT.md edited, JIRA.md, REVIEW.md),
// and T3's storage cleanup keeps any worktree with uncommitted changes, so none of 30 merged rounds'
// worktrees was ever removed.
export function paperworkSettleActions(porcelain: string, saved: (file: string) => boolean): { restore: string[]; remove: string[]; left: string[] } {
	const restore: string[] = [];
	const remove: string[] = [];
	const left: string[] = [];
	const paperwork = new Set(paperworkToKeep(porcelain));
	for (const line of porcelain.split('\n')) {
		if (line.length <= 3) continue;
		const xy = line.slice(0, 2);
		const file = line.slice(3).replace(/^"|"$/g, '');
		if (!paperwork.has(file) || /[RCDU]/.test(xy) || !saved(file)) left.push(file);
		else if (xy === '??' || xy[0] === 'A') remove.push(file);
		else restore.push(file);
	}
	return { restore, remove, left };
}

// Put the saved paperwork back to the branch's commit (paperworkSettleActions), so the checkout is clean
// for the host that owns it. Returns what stays uncommitted. Best-effort: a failed git call leaves the
// files as they were, and says so.
export function settleKeptPaperwork(path: string, dest: string): { left: string[]; error: string | null } {
	let porcelain = '';
	try { porcelain = execFileSync('git', ['-C', path, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }); } catch (e) {
		return { left: [], error: `git status: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}` };
	}
	const same = (f: string) => {
		try { return readFileSync(join(path, f)).equals(readFileSync(join(dest, f))); } catch {
			// No copy (or no file): not saved, so it stays.
			return false;
		}
	};
	const { restore, remove, left } = paperworkSettleActions(porcelain, same);
	try {
		const staged = [...restore, ...remove];
		if (staged.length) execFileSync('git', ['-C', path, 'reset', '-q', '--', ...staged], { encoding: 'utf8' });
		if (restore.length) execFileSync('git', ['-C', path, 'checkout', '-q', 'HEAD', '--', ...restore], { encoding: 'utf8' });
		for (const f of remove) rmSync(join(path, f), { force: true });
	} catch (e) {
		return { left: [...restore, ...remove, ...left], error: e instanceof Error ? e.message.split('\n')[0] : String(e) };
	}
	return { left, error: null };
}

// The round's own record in .wf/, which git never lists (wf excludes the folder): its state, with the
// time it spent in each step. Reap dropped them, so no past round could be measured (2026-10-03: the five
// reaped rounds had none). Not logs/: the dev servers' output. Old rounds may hold an events.log (the
// refusal log, removed); it is left behind with the rest of .wf/.
export const ROUND_RECORD = ['state.json', 'checks.log'];

// Pure: everything in the round's proof/ folder, which the project may gitignore, so git status never
// lists it. JX-268 (BJEW-562, 2026-10-07): the note was posted without the pictures (no JIRA_TOKEN in the
// session), the user was told to attach them by hand, and reap deleted the folder they were in. JX-1239
// (2026-10-12): reap kept only the numbered before/after pairs, and a round's named screenshots, traces
// and nested run folders went with the worktree. Whatever proof/ holds is evidence: `names` are its files
// relative to proof/ (nested ones with their folder), and all of them are kept.
export const proofToKeep = (folder: string, names: string[]) => names.map((n) => `${folder}/proof/${n}`);

// Pure: the round folder's gitignored files to keep, from `git status --porcelain -z --ignored
// --untracked-files=all -- <folder>` (its `!! ` entries; -uall lists each file, not its folder). Since
// 2026-12-06 deliver commits only the round's record, and its raw evidence (run logs, captures, dumps,
// videos) stays in the worktree; a project may gitignore it (JewelryX ignores *.png and *.log under
// bug-reports/), so git status never calls it untracked and paperworkToKeep never saw it. Not a login
// (`auth/`, `.auth/`: a live session has no place in a cache) nor installed packages (node_modules).
const NOT_KEPT = new Set(['auth', '.auth', 'node_modules']);
export function ignoredEvidenceToKeep(porcelainZ: string, folder: string): string[] {
	const f = folder.replace(/\\/g, '/').replace(/\/$/, '');
	return porcelainZ.split('\0').filter((entry) => entry.startsWith('!! ')).map((entry) => entry.slice(3))
		.filter((path) => path.startsWith(`${f}/`) && !path.endsWith('/') && !path.slice(f.length + 1).split('/').slice(0, -1).some((dir) => NOT_KEPT.has(dir)));
}

// The files under `dir`, relative to it with `/`, nested folders included.
function filesUnder(dir: string, within = ''): string[] {
	return readdirSync(join(dir, within), { withFileTypes: true }).flatMap((e) => {
		const rel = within ? `${within}/${e.name}` : e.name;
		return e.isDirectory() ? filesUnder(dir, rel) : [rel];
	});
}

// Pure: what reap says when it is done, for the person who reads it later: where the kept copy is and what
// is in it, what stayed in git instead (the round folder's commits are in the history, not in the copy), and
// whether the worktree is gone. `committed` is null when git could not list them.
export function reapSummary({ slug, dest, files, committed, folder, worktree, worktreeGone, hostOwned = false, archivedEarlier = false }: { slug: string; dest: string; files: string[]; committed: string[] | null; folder: string | undefined; worktree: string; worktreeGone: boolean; hostOwned?: boolean; archivedEarlier?: boolean }): string {
	const evidence = files.filter((f) => roundEvidenceFile(f, folder ?? null)).length;
	return [
		hostOwned && worktreeGone
			? `reaped ${slug}: checkout ${worktree}: removed — the session host created it (adopted with wf new --here); wf archived the host's threads on it, then removed it`
			: hostOwned
			? `reaped ${slug}: checkout ${worktree}: kept — the session host created it (adopted with wf new --here); the host removes it (T3: its storage cleanup, once the PR is merged and the checkout is clean), or remove it from the host once no session needs it`
			: `reaped ${slug}: worktree ${worktree}: ${worktreeGone ? 'deleted' : 'NOT deleted (still there)'}`,
		archivedEarlier ? `kept copy: ${dest} — archived by an earlier reap of this round that stopped at a later step` : files.length ? `kept copy: ${dest} — ${files.length} file(s): ${evidence} round evidence (never committed: proof/, run output, captures), ${files.length - evidence} other (uncommitted paperwork, round record)` : 'kept copy: none (nothing uncommitted or ignored to keep)',
		archivedEarlier ? `in git, not copied: the committed files under ${folder ?? '(no round folder)'}/ stay in the branch's commits` : committed === null ? 'in git: could not list the committed round files (git ls-files failed)' : `in git, not copied: ${committed.length} committed file(s) under ${folder ?? '(no round folder)'}/ — they stay in the branch's commits, not in the kept copy`,
	].join('\n');
}

// Copies what git will not keep once the worktree is gone: the uncommitted round paperwork, all of proof/,
// the round folder's other gitignored evidence and the round's record, into `<cacheRoot>/<slug>`. Returns the files kept, and the committed ones under the
// round folder (git has those) or null when git could not list them.
export function keepRoundPaperwork(path: string, slug: string, folder: string | undefined, cacheRoot = join(homedir(), '.cache', 'wf-reaped')): { files: string[]; committed: string[] | null } {
	let porcelain = '';
	try { porcelain = execFileSync('git', ['-C', path, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }); } catch (e) {
		// Reap removes the worktree next: without the list, its uncommitted paperwork went with it, unsaid.
		// A thrown value, not process.exit: reap holds its lock here, and exit would bypass the finally
		// that releases it (#154, 2026-10-16), stranding every later reap.
		throw new Error(`wf reap: cannot list ${path}'s uncommitted paperwork (git status: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}); nothing removed`);
	}
	const proofDir = folder ? join(path, folder, 'proof') : null;
	const pictures = folder && proofDir && existsSync(proofDir) ? proofToKeep(folder, filesUnder(proofDir)) : [];
	let ignored: string[] = [];
	if (folder) {
		try { ignored = ignoredEvidenceToKeep(execFileSync('git', ['-C', path, 'status', '--porcelain', '-z', '--ignored', '--untracked-files=all', '--', folder], { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 }), folder); } catch (e) {
			// As above: without the list the evidence would go with the worktree, unsaid.
			throw new Error(`wf reap: cannot list ${path}'s ignored round evidence (git status: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}); nothing removed`);
		}
	}
	// With a records repository the round folders are a worktree of their own (records.ts): the product's
	// git status never lists them, so what the mount has not committed (the round's paperwork, evidence,
	// ignored files too) is read there, under the same product paths.
	let mounted: string[] = [];
	if (isMounted(path)) {
		try { mounted = (mountChanges(path, { ignored: true })?.dirty ?? []).filter((p) => !p.split('/').slice(0, -1).some((dir) => NOT_KEPT.has(dir))); } catch (e) {
			// As above: without the list the round's files would go with the worktree, unsaid.
			throw new Error(`wf reap: cannot list ${path}'s records mount (git status: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}); nothing removed`);
		}
	}
	const files = [...new Set([...paperworkToKeep(porcelain), ...pictures, ...ignored, ...mounted, ...ROUND_RECORD.map((f) => `.wf/${f}`).filter((f) => existsSync(join(path, f)))])];
	const dest = join(cacheRoot, slug);
	for (const f of files) {
		mkdirSync(dirname(join(dest, f)), { recursive: true });
		copyFileSync(join(path, f), join(dest, f));
	}
	if (files.length) console.log(`kept ${files.length} uncommitted paperwork file(s) in ${dest}: ${files.join(', ')}`);
	let committed: string[] | null = null;
	if (folder) {
		try {
			const tracked = isMounted(path) ? mountTracked(path, folder) : execFileSync('git', ['-C', path, 'ls-files', '-z', '--', folder], { encoding: 'utf8' }).split('\0').filter(Boolean);
			committed = tracked.filter((f) => !files.includes(f));
		} catch {
			// The summary says the committed files could not be listed; the copy above is already made.
			committed = null;
		}
	} else committed = [];
	return { files, committed };
}

// Why reap must not remove `path`'s records mount yet: it holds a record commit the records repository
// does not have (a delivery interrupted between its records commit and its push). Null otherwise.
export function recordsUnpublishedGap(path: string): string | null {
	const commits = unpublishedRecords(path);
	return commits.length ? `${roundsDir}/ holds ${commits.length} record commit(s) the records repository does not have (${commits.slice(0, 3).join('; ')}): run wf deliver again to publish them` : null;
}

// Pure: whether reap runs its steps, or only prints them.
export function reapRuns(env: NodeJS.ProcessEnv, state: State | null) {
	return env.WF_FORCE_REAP === '1' || state?.step === 'merged';
}

// Pure: the argv that deletes a local branch in the repository the round's branch lives in.
export const branchDeleteArgs = (gitDir: string, branch: string) => [`--git-dir=${gitDir}`, 'branch', '-D', branch];

// Pure: the step that deletes the round's local branch, or null. Only a merged round's (wf deliver
// merged it and deleted the remote one): a force-reaped round that never merged keeps its work. The
// team's clone collected them, cr/TJEW-670-texts-buttons and -back-button (2026-09-28).
// A branch already deleted by hand is "already gone", not a failure: `git branch -D` exits 1 on a
// missing branch, and reap re-runs its last step from the journal, so that exit 1 repeated forever —
// the folder deleted, the journal never cleared (2026-10-18, #180's neighbouring report).
/** Delete only a merged round's local branch; confirmed absence is a repeat-safe success. */
export function branchStep(state: State | null, branch: string, gitDir: string): RemovalStep | null {
	if (state?.step !== 'merged') return null;
	return { label: `delete local branch ${branch}`, run: () => {
		const ref = `refs/heads/${branch}`;
		const found = spawnSync('git', [`--git-dir=${gitDir}`, 'show-ref', '--verify', '--quiet', ref], { encoding: 'utf8' });
		if (found.status === 1) return;
		if (found.status !== 0) throw new Error(`wf reap: cannot confirm local branch ownership: ${found.error?.message ?? found.stderr.trim() ?? found.status}`);
		const removed = spawnSync('git', branchDeleteArgs(gitDir, branch), { encoding: 'utf8' });
		if (removed.status !== 0) throw new Error(`${removed.stderr.trim().split('\n').at(-1) || `git branch -D exited ${removed.status}`}`);
	} };
}

// Pure: what reap says about the local branch. A merged round's was deleted by its own step; anything
// else keeps it on purpose (an unmerged round's work is not ours to delete), and a reap that silently
// leaves a branch behind reads as a failure to the person running it (2026-10-18, #180: two worktrees
// whose branches were deleted by hand after reap said nothing about them).
export function branchKeptLine(state: State | null, branch: string, deleted: boolean): string {
	if (deleted) return `local branch ${branch}: deleted (the round merged)`;
	return state
		? `local branch ${branch}: kept — this round never reached step merged, so its work stays`
		: `local branch ${branch}: kept — this worktree was not a round`;
}

/**
 * The round `wf reap` with no branch reaps: the adopted round whose checkout the command runs in, or null.
 * Its checkout is the host's and stays, so reaping it from inside is safe (#275 live smoke 4: `wf reap` in
 * an adopted round printed its usage).
 */
function adoptedRoundHere(): string | null {
	try {
		const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
		const state = readState(top);
		return state?.adopted ? state.round ?? state.adopted.branch ?? null : null;
	} catch { /* not in a git checkout, or no readable round: the usage says what to pass */ return null; }
}

export async function runReap(argv: string[]) {
	if (argv.includes('--released')) {
		process.exitCode = await reapReleased();
		return;
	}
	const branch = argv.find((a) => !a.startsWith('-')) ?? adoptedRoundHere();
	if (!branch) {
		console.error('usage: wf reap <branch>   (WF_FORCE_REAP=1 to actually run)');
		refuseCaller();
	}
	const trees = listWorktrees();
	const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim();
	const journal = join(common, `wf-reap-${createHash('sha256').update(branch).digest('hex')}.json`);
	const recovery = readWorkspaceCleanup(journal, branch);
	if (recovery.kind === 'refused') {
		console.error(`wf reap: ${recovery.reason}`);
		process.exitCode = 1;
		return;
	}
	const rememberedMerged = recovery.kind === 'recovery' && recovery.record.merged;
	const recovering = recovery.kind === 'recovery';
	let resolved: string | null = null;
	let unresolved: unknown = null;
	if (recovery.kind === 'recovery') resolved = resolve(recovery.record.path);
	else {
		try { resolved = resolve(resolveWorktree(branch, trees).path); } catch (error) {
			// No live worktree for the name: a host may have removed its adopted checkout (and branch).
			// The record below says so; anything else reports this error as before.
			unresolved = error;
		}
	}
	// A checkout a session host made (`wf new --here`, adopt.ts) is never removed, by any reap, forced or
	// not, from any session: its record lives in the common Git directory and outlives `.wf/` (PR #260
	// review: a second forced reap from the parent took the ordinary path and deleted the T3 worktree).
	const adoptedHere = resolved && !recovering ? adoptedRecord(resolved) : null;
	// A checkout moved with `git worktree move` matches its record by branch (#262 review S2). Not an
	// ordinary round's checkout (its own state, no adoption) and not a journal's recovery: those are wf's.
	const ordinary = resolved !== null && !adoptedHere && existsSync(join(resolved, '.wf', 'state.json'));
	const owned = hostOwnedRecord(common, { path: resolved, branch, moved: recovering || ordinary ? undefined : trees }) ?? (resolved && adoptedHere ? { path: resolved, ...adoptedHere, file: null } : null);
	if (owned) {
		try {
			process.exitCode = await reapHostOwned({ branch, path: resolved ?? owned.path, owned, recovering, journal, common, trees, lock: `${journal}.lock` });
		} finally { sweepHostOwned(common, trees); }
		return;
	}
	sweepHostOwned(common, trees);
	if (resolved === null) {
		// Nothing of that name to reap: said once, without a stack trace (#261: a finished orphan reap's repeat lands here).
		console.error(`wf reap: ${unresolved instanceof Error ? unresolved.message : String(unresolved)}`);
		process.exitCode = 1;
		return;
	}
	const path = resolved;
	// A shell cd/force flag cannot free a native chat's workspace. Check the resolved recovery
	// path too, before even constructing teardown steps or acquiring/reclaiming a cleanup lock.
	const workspaceGap = await reapWorkspaceGap(path, { recovering });
	if (workspaceGap) {
		console.error(`wf reap: ${workspaceGap}; nothing removed`);
		process.exitCode = 1;
		return;
	}
	const survivor = trees.find((tree) => resolve(tree.path) !== path && !tree.bare)?.path ?? common;
	const slug = slugForBranch(branch);
	const state = readState(path);
	const mergedGap = state ? mergedImplementationGap(path, state) : null;
	if (mergedGap && process.env.WF_FORCE_REAP !== '1') {
		console.error(`wf reap: ${mergedGap.reason}; nothing removed. WF_FORCE_REAP=1 intentionally discards the worktree and local branch`);
		process.exit(2);
	}
	if (mergedGap) console.warn(`wf reap: forcing removal despite ${mergedGap.reason}; product changes are not archived`);
	const completionGap = trackerCompletionGap(state, state?.note && existsSync(join(path, state.note)) ? readFileSync(join(path, state.note), 'utf8') : null);
	if (completionGap && process.env.WF_FORCE_REAP !== '1') {
		console.error(`wf reap: ${completionGap}; nothing removed. WF_FORCE_REAP=1 intentionally discards unfinished tracker work`);
		process.exitCode = 2;
		return;
	}
	const unpublished = recordsUnpublishedGap(path);
	if (unpublished && process.env.WF_FORCE_REAP !== '1') {
		console.error(`wf reap: ${unpublished}; nothing removed. WF_FORCE_REAP=1 discards it (reap still keeps a copy of the files in ~/.cache/wf-reaped)`);
		process.exitCode = 2;
		return;
	}
	const force = recovering || reapRuns(process.env, state);
	// Paperwork first: when it cannot be listed, reap stops before it archives a round that is still there
	// (2026-10-04, a broken .git: the record was written, then reap stopped).
	// Read before the worktree goes: the repository the branch lives in.
	const gitDir = common;
	const deleteBranch = branchStep(rememberedMerged ? { step: 'merged' } : state, branch, gitDir);
	const steps = [...(await removalPlan({ branch, path, slug, pid: process.pid })), ...(deleteBranch ? [deleteBranch] : [])];
	if (!force) {
		for (const step of steps) {
			const shown = step.rm ? `rm -rf ${step.rm}` : step.run ? step.label : `${step.cmd} ${step.args!.join(' ')}`;
			console.log(`would: ${shown}`);
		}
		console.log(`would: take ${slug}'s entries out of the clone's .claude/launch.json`);
		console.log('(dry run: the round is not merged. WF_FORCE_REAP=1 wf reap does it anyway)');
		return;
	}
	const archive: { kept: { files: string[]; committed: string[] | null } | null } = { kept: null };
	const outcome = await runWorkspaceCleanup({
		branch, path, journal, common, survivor, recovery, steps,
		merged: rememberedMerged || state?.step === 'merged',
		beforeStart: () => {
			archive.kept = keepRoundPaperwork(path, slug, state?.folder);
			// Not a plan step: the recovery journal binds the plan's step names (projects/jewelryx stopCheckoutStack).
			const unmounted = unmountRecords(path);
			if (unmounted) console.log(unmounted);
		},
		beforeForget: () => writeCloneLaunch(slug, null),
		say: (message) => console.log(message),
	});
	if (outcome.kind !== 'complete') {
		console.error(`wf reap: ${outcome.reason}`);
		process.exitCode = 1;
		return;
	}
	// The round is gone: a listener closes what it kept for it (env/coordinator.ts: its Inbox threads are done).
	noteRoundChanged(path);
	console.log('launch.json entries: ok');
	console.log(branchKeptLine(state, branch, deleteBranch !== null));
	if (archive.kept) console.log(reapSummary({ slug, dest: join(homedir(), '.cache', 'wf-reaped', slug), ...archive.kept, folder: state?.folder, worktree: path, worktreeGone: !existsSync(path) }));
}

// The adoption record of the round at `path`, or null. Unreadable state is not an adoption: the
// ordinary path reports it.
function adoptedRecord(path: string): State['adopted'] | null {
	try { return readState(path)?.adopted ?? null; } catch {
		// readState throws on a corrupt state; the ordinary reap below reads it again and says so.
		return null;
	}
}

// Delete the host-owned records whose round was reaped and that nothing keeps, and say so. Best-effort:
// a record that cannot be removed is said and left for the next reap (#262 review S1).
function sweepHostOwned(common: string, trees: ReturnType<typeof listWorktrees>) {
	for (const { record, error } of pruneHostOwned(common, trees)) {
		console.log(error ? `host-owned record ${forgetFailedLine(record.file!, error)}` : `host-owned record ${record.file}: removed — ${record.path} is gone and its round (${record.branch}) was reaped`);
	}
}

// Forget a released record that nothing keeps, best-effort; what to say about it.
function forgetRecord(owned: HostOwnedEntry, file: string | null, trees: ReturnType<typeof listWorktrees>): string {
	if (file === null) return 'host-owned record (none): only the round\'s state had it';
	const kept = recordKeptBecause(owned, trees);
	if (kept) return `host-owned record ${file}: kept, marked reaped, while ${kept}; the next reap or adoption removes it after that`;
	const error = forgetHostOwned(file);
	return error ? `host-owned record ${forgetFailedLine(file, error)}` : `host-owned record ${file}: removed — nothing of the round is left to protect`;
}

// A path as spelled (resolved against reap's cwd, `/`, lower case on Windows) and as the file system
// names it, through its nearest existing folder (worktreePathKey): a junction or a short name is the
// same folder, also once the checkout itself is gone (#262 review N2: a gone checkout had only its
// spelling, so a declaration through a junction passed).
function spellings(p: string): string[] {
	const fold = (s: string) => (process.platform === 'win32' ? s.toLowerCase() : s);
	const plain = fold(resolve(p).replace(/\\/g, '/').replace(/\/+$/, ''));
	try { return [...new Set([plain, worktreePathKey(p)])]; } catch {
		// No existing ancestor at all (a missing drive): the spelling is all there is to judge.
		return [plain];
	}
}

/**
 * Pure but for resolving paths: why a plan for a host-owned checkout cannot run, or null. Every
 * machine's plan is asked for `checkout: 'keep'`, but the seam is a team's to plug (PR #260 review).
 * Each step is judged by what it removes, not by its command's name (#261: `wt.exe`, `rmdir`, a
 * path-qualified `wt` got past the name list): its `rm`, and the paths it declares in `removes`
 * (seams.ts RemovalStep). A step that removes the checkout or a folder holding it is refused, and so is
 * a step that does not declare: a command can remove a checkout by its branch (`wt remove <branch>`),
 * from its working folder (`wt remove`, `rm -rf .`) or prune every registration, and an in-process
 * step shows nothing at all, so no reading of its arguments can clear it. Removing something inside
 * the checkout is the round's own (JewelryX's saved logins in .verify/auth) and passes.
 */
export function hostOwnedPlanGap(steps: readonly RemovalStep[], path: string): string | null {
	const checkout = spellings(path);
	const holds = (target: string) => spellings(target).some((a) => checkout.some((b) => a === b || b.startsWith(`${a}/`)));
	for (const step of steps) {
		const shown = step.rm !== undefined ? `rm -rf ${step.rm}` : step.cmd !== undefined ? `${step.cmd} ${step.args.join(' ')}` : 'in-process';
		if (step.rm === undefined && step.removes === undefined) {
			return `the removal plan for ${path} has step "${step.label}" (${shown}), which does not declare what it removes (removes: [...]); this checkout belongs to the session host, so every step must say it leaves it: this machine's removalPlan must honour checkout: 'keep' and declare each step's removals`;
		}
		const hit = [...(step.rm !== undefined ? [step.rm] : []), ...(step.removes ?? [])].find(holds);
		if (hit !== undefined) return `the removal plan for ${path} has step "${step.label}" (${shown}), which removes ${hit}: the checkout or a folder that holds it, and this checkout belongs to the session host; this machine's removalPlan must honour checkout: 'keep'`;
	}
	return null;
}

/**
 * Pure: what reap says about an adopted round's branch. `wf new` renamed the host's branch to the round's,
 * and git will not delete a branch checked out in a worktree, so wf cannot; the line says why, plainly,
 * and the one command that does it (#275 live smoke 2, note 4: the reap left the branch with no word on how).
 */
// `merged`: the round's PR merged (state.step merged); a forced reap of an unfinished round says so instead
// of "the PR is merged" (#275 live smoke 3, note 1).
export const adoptedBranchLine = (branch: string, checkout: string, merged: boolean) => `local branch ${branch}: not deleted — wf new renamed the session host's branch to it, and git will not delete a branch checked out in the host's checkout ${checkout.replace(/\\/g, '/')}. To delete it now (${merged ? 'the PR is merged' : 'the round was reaped unfinished: its commits go with the branch'}; the checkout is done): git -C "${checkout.replace(/\\/g, '/')}" switch --detach && git -C "${checkout.replace(/\\/g, '/')}" branch -D ${branch}`;

const hostOwnedLine = (path: string, branch: string, file: string | null) => `${path} is the session host's checkout (adopted as ${branch} by wf new --here; ${file ? `recorded in ${file}` : 'recorded in its .wf/state.json'}); it is not wf's to remove: remove it from the host (T3: the thread's worktree) once no session needs it`;

/**
 * Reap whatever kind of host-owned target `wf reap` named: a live adopted round (`reapAdopted`), a
 * checkout whose round was already reaped (refused: nothing of wf's is left in it), or a recorded
 * checkout the host already removed (`reapOrphan`: release the stack and the project's resources,
 * which otherwise leak — PR #260 review). Removes the checkout only from a T3 thread, after the round is
 * released (`removeReleasedCheckout`); everywhere else it never does. Returns the exit code.
 */
async function reapHostOwned({ branch, path, owned, recovering, journal, common, trees, lock, archive }: { branch: string; path: string; owned: HostOwnedEntry; recovering: boolean; journal: string; common: string; trees: ReturnType<typeof listWorktrees>; lock: string; archive?: HostCheckoutDeps['archive'] }): Promise<number> {
	if (recovering) {
		console.error(`wf reap: nothing removed — the removal journal ${journal} for ${branch} names ${path}, but ${hostOwnedLine(path, owned.branch, owned.file)}. Remove that journal once you have checked it`);
		return 1;
	}
	const slug = slugForBranch(owned.branch);
	// Gone: no folder, or only the residue `git worktree remove` leaves (folders of skill links, no .git).
	if (!existsSync(path) || checkoutGone(path, trees.map((tree) => tree.path))) {
		if (owned.reaped) {
			// Released already, by the reap that archived the round: nothing of the round is left to free.
			// What a stopped removal left behind (an empty folder a live process held) goes now, if this session removes checkouts.
			const residue = existsSync(path);
			const left = canRemoveHostCheckout() ? clearResidue(path) : null;
			if (residue && left === null && !existsSync(path)) console.log(`checkout ${path}: git had dropped it; the folders it left are deleted`);
			if (left !== null) {
				console.error(`wf reap: stopped — the checkout ${path} is gone from git, but its folder is still there: ${left}. A live session or terminal has it open. The record stays; close what holds it, then run wf reap ${owned.branch} again`);
				return 1;
			}
			console.log(`reaped ${slug} already (${owned.reaped}); the session host has since removed ${path}; ${forgetRecord(owned, owned.file, trees)}`);
			return 0;
		}
		// The project's teardown runs its tools (a database drop) from a checkout: the gone one's cannot.
		// None left at all (a bare layout whose only checkout was this one): null, and the project runs
		// them without one (#261: they ran from the gone path and reap said "run it again" for ever).
		const tools = trees.find((tree) => !tree.bare && existsSync(tree.path) && !sameCheckout(tree.path, path))?.path ?? null;
		return reapOrphan({ branch: owned.branch, path, slug, tools, owned, common, trees, force: reapRuns(process.env, null), lock });
	}
	const state = readState(path);
	if (!state && owned.reaped && sameCheckout(owned.path, path) && canRemoveHostCheckout()) {
		// Released by an earlier reap (its record says so), and this session can archive the host's threads:
		// the checkout goes now (the 27 that sat under t3-* for want of this, 2026-12-12).
		const held = acquireProcessLock(lock);
		if (held.kind === 'refused') { console.error(`wf reap: ${held.why}`); return 1; }
		try {
			const outcome = await removeReleasedCheckout({ branch: owned.branch, path, owned, file: owned.file, common, archive });
			if (outcome === 'removed') console.log(removedBranchLine(owned.branch, common));
			return outcome === 'stopped' ? 1 : 0;
		} finally { held.release(); }
	}
	if (!state) {
		// A plain worktree on a reaped host branch is found through that branch (#262 re-review N-a): the
		// record names the host's old path, and this worktree keeps it while it holds the branch.
		const elsewhere = sameCheckout(owned.path, path) ? '' : `; the record names ${owned.path}, and this worktree keeps it while it has ${owned.branch} checked out: remove this worktree with git worktree remove if it is not a host's`;
		console.error(`wf reap: nothing removed — ${hostOwnedLine(path, owned.branch, owned.file)}. Its round was already reaped${owned.reaped ? ` (${owned.reaped})` : ''} (no .wf/state.json); the record goes by itself once the host has removed the checkout${elsewhere}`);
		return 1;
	}
	const mergedGap = mergedImplementationGap(path, state);
	if (mergedGap && process.env.WF_FORCE_REAP !== '1') {
		console.error(`wf reap: ${mergedGap.reason}; nothing removed. WF_FORCE_REAP=1 releases the round anyway (the checkout and its branch stay)`);
		return 2;
	}
	if (mergedGap) console.warn(`wf reap: releasing despite ${mergedGap.reason}; product changes are not archived (they stay in the checkout)`);
	const completionGap = trackerCompletionGap(state, state.note && existsSync(join(path, state.note)) ? readFileSync(join(path, state.note), 'utf8') : null);
	if (completionGap && process.env.WF_FORCE_REAP !== '1') {
		console.error(`wf reap: ${completionGap}; nothing removed. WF_FORCE_REAP=1 intentionally discards unfinished tracker work`);
		return 2;
	}
	return reapAdopted({ branch: owned.branch, path, slug, state, owned, force: reapRuns(process.env, state), lock, removal: canRemoveHostCheckout() ? { common, archive } : null });
}

/**
 * Archive the host's threads on a released checkout, remove it, and forget its record. Prints what it did;
 * a stop says why and what to run again, and leaves the checkout and the record. 'kept' is not a failure:
 * this shell or thread is inside the checkout, and the message names who should run the reap.
 */
async function removeReleasedCheckout({ branch, path, owned, file, common, archive }: { branch: string; path: string; owned: HostOwnedEntry; file: string | null; common: string; archive?: HostCheckoutDeps['archive'] }): Promise<'removed' | 'kept' | 'stopped'> {
	const result = await removeHostCheckout({ path, command: `wf reap ${branch}`, common, ...(archive ? { deps: { archive } } : {}) });
	if (result.kind === 'removed') {
		for (const line of result.lines) console.log(line);
		console.log(forgetRecord({ ...owned, path }, file, listWorktrees()));
		return 'removed';
	}
	if (result.kind === 'kept') {
		console.log(`checkout ${path}: kept — ${result.why}`);
		return 'kept';
	}
	console.error(`wf reap: stopped — ${result.why}`);
	return 'stopped';
}

// Once the checkout is gone git no longer holds the branch, so `branch -D` works; only a merged round's
// is deleted by wf itself (branchStep). What is said for a branch wf keeps: the one command.
const removedBranchLine = (branch: string, common: string) => `local branch ${branch}: kept — its checkout is gone, so git can delete it now: git --git-dir="${common.replace(/\\/g, '/')}" branch -D ${branch}`;

/**
 * `wf reap --released`: remove every host-owned checkout whose round an earlier reap already released and
 * that is still there. Dry unless WF_FORCE_REAP=1, as every sweep of wf's. Threads are read from the host
 * once for all of them (t3ThreadArchiver). Returns the exit code: 1 when any checkout stopped.
 */
async function reapReleased(): Promise<number> {
	const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim();
	let trees = listWorktrees();
	const todo = hostOwnedRecords(common).filter((record) => record.reaped && existsSync(record.path) && !checkoutGone(record.path, trees.map((tree) => tree.path)) && !existsSync(join(record.path, '.wf', 'state.json')));
	if (!todo.length) { console.log('wf reap --released: no released host checkout is left'); return 0; }
	if (!canRemoveHostCheckout()) {
		console.error(`wf reap --released: ${todo.length} released checkout(s) wait, but this session has no T3 thread credentials to archive their threads with; run it from a T3 thread. Nothing removed`);
		return 1;
	}
	if (process.env.WF_FORCE_REAP !== '1') {
		for (const record of todo) console.log(`would: archive the T3 threads on ${record.path} and remove it (${record.branch})`);
		console.log(`(dry run: ${todo.length} checkout(s). WF_FORCE_REAP=1 wf reap --released does it)`);
		return 0;
	}
	const archiver = t3ThreadArchiver();
	const tally = { removed: 0, kept: 0, stopped: 0 };
	for (const record of todo) {
		console.log(`--- ${record.branch}: ${record.path}`);
		const journal = join(common, `wf-reap-${createHash('sha256').update(record.branch).digest('hex')}.json`);
		trees = listWorktrees();
		const before = existsSync(record.path);
		const code = await reapHostOwned({ branch: record.branch, path: record.path, owned: record, recovering: false, journal, common, trees, lock: `${journal}.lock`, archive: (p) => archiver.archiveOn(p) });
		if (code !== 0) tally.stopped++;
		else if (before && !existsSync(record.path)) tally.removed++;
		else tally.kept++;
	}
	console.log(`wf reap --released: ${tally.removed} removed, ${tally.kept} kept, ${tally.stopped} stopped (a stopped one says why and what to run)`);
	return tally.stopped ? 1 : 0;
}

// Marks that an adopted round's record was already archived, so a retried reap after a failed step
// does not archive it again.
const ARCHIVED = 'reap-archived';

/**
 * Reap a round whose checkout the session host created (`wf new --here`, adopt.ts): stop what the
 * round started, run the project's teardown (its database, the stack's routes), archive the round
 * record and remove `.wf/`, so the checkout is no longer a round. The folder and its branch stay:
 * the host made them, the host's thread may still be bound there, and the branch is checked out in
 * it (`git branch -D` refuses). Each step is repeat-safe and `.wf/` goes last, so a failed reap is
 * retried by running it again. Returns the exit code.
 */
export async function reapAdopted({ branch, path, slug, state, owned, force, lock, removal = null }: { branch: string; path: string; slug: string; state: State; owned: HostOwnedEntry; force: boolean; lock: string; removal?: { common: string; archive?: HostCheckoutDeps['archive'] } | null }): Promise<number> {
	const steps = await removalPlan({ branch, path, slug, pid: process.pid, checkout: 'keep' });
	const planGap = hostOwnedPlanGap(steps, path);
	if (planGap) { console.error(`wf reap: nothing removed — ${planGap}`); return 1; }
	const unpublished = recordsUnpublishedGap(path);
	if (unpublished && process.env.WF_FORCE_REAP !== '1') { console.error(`wf reap: nothing removed — ${unpublished}. WF_FORCE_REAP=1 discards it (reap still keeps a copy of the files in ~/.cache/wf-reaped)`); return 2; }
	if (!force) {
		for (const step of steps) console.log(`would: ${step.rm ? `rm -rf ${step.rm}` : step.run ? step.label : `${step.cmd} ${step.args!.join(' ')}`}`);
		console.log(`would: take ${slug}'s entries out of the clone's .claude/launch.json`);
		console.log(`would: archive the round record and remove ${join(path, '.wf')}; ${removal ? `then archive the session host's T3 threads on the checkout and remove it (git worktree remove, no --force)` : `keep the checkout and branch ${branch} (the session host owns them)`}`);
		console.log('(dry run: the round is not merged. WF_FORCE_REAP=1 wf reap does it anyway)');
		return 0;
	}
	const held = acquireProcessLock(lock);
	if (held.kind === 'refused') { console.error(`wf reap: ${held.why}`); return 1; }
	try {
		// Before `.wf/` goes, the record that outlives it (a round adopted before the record existed has
		// only state.adopted): from then on no reap removes this checkout. A checkout moved since its
		// adoption gets its record at the new path, and the old one goes (best-effort).
		const file = recordHostOwned(path, { branch: owned.branch, from: owned.from, at: owned.at });
		if (owned.file !== null && owned.file !== file) {
			const error = forgetHostOwned(owned.file);
			console.log(error ? `host-owned record ${forgetFailedLine(owned.file, error)}` : `host-owned record ${owned.file}: moved to ${file} — the checkout moved to ${path}`);
		}
		const marker = join(path, '.wf', ARCHIVED);
		let kept: ReturnType<typeof keepRoundPaperwork> | null = null;
		if (!existsSync(marker)) {
			kept = keepRoundPaperwork(path, slug, state.folder);
			writeFileSync(marker, `${new Date().toISOString()}\n`);
		}
		// The mount is wf's, in a host's checkout too: it goes once its files are kept, and the host's checkout stays clean.
		const unmounted = unmountRecords(path);
		if (unmounted) console.log(unmounted);
		for (const step of steps) {
			const outcome = await runRemovalStep(step);
			console.log(outcome.say);
			if (!outcome.ok) {
				console.error(`wf reap: incomplete at "${step.label}"; the round record stays in ${join(path, '.wf')}. Every step is repeat-safe: run wf reap ${branch} again`);
				return 1;
			}
		}
		writeCloneLaunch(slug, null);
		// Released: the record says so, and goes by itself once the host has removed the checkout (#261).
		recordHostOwned(path, { branch: owned.branch, from: owned.from, at: owned.at, reaped: new Date().toISOString() });
		rmSync(join(path, '.wf'), { recursive: true, force: true });
		noteRoundChanged(path);
		console.log('launch.json entries: ok');
		console.log(`round record ${join(path, '.wf')}: removed — this checkout is no longer a round`);
		// After .wf/ goes (git never lists it): the paperwork reap copied goes back to the branch's commit, so
		// the host's own cleanup can remove a clean checkout once the PR is merged (T3: Settings, storage).
		const settled = settleKeptPaperwork(path, join(homedir(), '.cache', 'wf-reaped', slug));
		console.log(settled.error ? `uncommitted paperwork: left as it was (${settled.error}); the host keeps a checkout with uncommitted changes`
			: settled.left.length ? `uncommitted paperwork: back to the branch's commit, except ${settled.left.join(', ')} (no identical copy, or not paperwork); the host keeps a checkout with uncommitted changes`
			: 'uncommitted paperwork: back to the branch\'s commit (the kept copy has it); the checkout is clean');
		let gone = false;
		if (removal) {
			// The record is marked reaped and `.wf/` is gone: a stop here is rerun as a plain `wf reap <branch>`.
			const outcome = await removeReleasedCheckout({ branch, path, owned, file, common: removal.common, archive: removal.archive });
			if (outcome === 'stopped') return 1;
			gone = outcome === 'removed';
		}
		if (gone) {
			// The branch was checked out in the checkout, so wf could not delete it; now it can, for a merged round (as an ordinary reap does).
			const step = branchStep(state, branch, removal!.common);
			const deleted = step ? await runRemovalStep(step) : null;
			console.log(deleted?.ok ? branchKeptLine(state, branch, true) : step ? `local branch ${branch}: ${deleted?.say}; ${removedBranchLine(branch, removal!.common)}` : removedBranchLine(branch, removal!.common));
		} else console.log(adoptedBranchLine(branch, path, state.step === 'merged'));
		console.log(reapSummary({ slug, dest: join(homedir(), '.cache', 'wf-reaped', slug), ...(kept ?? { files: [], committed: [] }), archivedEarlier: kept === null, folder: state.folder, worktree: path, worktreeGone: gone, hostOwned: true }));
		return 0;
	} finally { held.release(); }
}

/**
 * An adopted round whose checkout the host removed before wf reaped it: its stack, database and
 * routes are still there. Run the plan for the gone path (process sweeps by path find the strays or
 * nothing), with the project's tools taken from a surviving checkout, or none (`tools` null). `.wf/`
 * went with the checkout, so nothing is archived. Once every step is
 * done the record is marked reaped, so a repeat finds nothing to do, and deleted unless something
 * still keeps it (`recordKeptBecause`: a registration Git has not pruned, a file left in the folder).
 * A failed step keeps the record and names the step and its error.
 */
async function reapOrphan({ branch, path, slug, tools, owned, common, trees, force, lock }: { branch: string; path: string; slug: string; tools: string | null; owned: HostOwnedEntry; common: string; trees: ReturnType<typeof listWorktrees>; force: boolean; lock: string }): Promise<number> {
	const steps = await removalPlan({ branch, path, slug, pid: process.pid, checkout: 'keep', tools });
	const planGap = hostOwnedPlanGap(steps, path);
	if (planGap) { console.error(`wf reap: nothing removed — ${planGap}`); return 1; }
	if (!force) {
		console.log(`the session host already removed ${path} (adopted as ${branch}); its stack and the project's resources remain${tools ? '' : '; no checkout of this repository survives, so the project\'s tools would run without one'}`);
		for (const step of steps) console.log(`would: ${step.rm ? `rm -rf ${step.rm}` : step.run ? step.label : `${step.cmd} ${step.args!.join(' ')}`}`);
		console.log(`would: take ${slug}'s entries out of the clone's .claude/launch.json`);
		console.log('(dry run: WF_FORCE_REAP=1 wf reap releases them)');
		return 0;
	}
	const held = acquireProcessLock(lock);
	if (held.kind === 'refused') { console.error(`wf reap: ${held.why}`); return 1; }
	try {
		for (const step of steps) {
			const outcome = await runRemovalStep(step);
			console.log(outcome.say);
			if (!outcome.ok) {
				console.error(`wf reap: incomplete at "${step.label}" — ${outcome.say}${tools ? ` (the project's tools ran from ${tools})` : ' (no checkout of this repository survives: the project\'s tools ran without one)'}. Clear that cause, then run wf reap ${branch} again: the steps are repeat-safe, and the record ${owned.file ?? '(none)'} stays until they all succeed`);
				return 1;
			}
		}
		writeCloneLaunch(slug, null);
		noteRoundChanged(path);
		console.log('launch.json entries: ok');
		const file = recordHostOwned(path, { branch: owned.branch, from: owned.from, at: owned.at, reaped: new Date().toISOString() }, common);
		// A record found by its branch at an older path (a checkout moved, then removed) is replaced by this one.
		if (owned.file !== null && owned.file !== file) {
			const error = forgetHostOwned(owned.file);
			if (error) console.log(`host-owned record ${forgetFailedLine(owned.file, error)}`);
		}
		console.log(`reaped ${slug}: checkout ${path}: already removed by the session host; its stack and the project's resources are released${tools ? ` (the project's tools ran from ${tools})` : ' (no checkout of this repository survives: the project\'s tools ran without one)'}. The round record went with the checkout: nothing archived`);
		console.log(forgetRecord({ ...owned, path }, file, trees));
		return 0;
	} finally { held.release(); }
}

if (process.argv[1]?.endsWith('reap.ts')) runReap(process.argv.slice(2));
