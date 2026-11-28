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
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { refuseCaller } from '../refusal.ts';
import { roundsDir, trackerCompletionGap } from '../project.ts';
import { writeCloneLaunch } from './new.ts';
import { frictionLine } from '../round/friction.ts';
import { readState } from '../round/state.ts';
import { mergedImplementationGap } from '../round/delivered-round.ts';
import type { State } from '../round/state.ts';
import type { RemovalStep } from '../seams.ts';
import { listWorktrees, removalPlan, resolveWorktree, slugForBranch } from './worktree.ts';
import { readWorkspaceCleanup, runWorkspaceCleanup } from './workspace-cleanup.ts';
import { reapWorkspaceGap } from './session-workspace.ts';
import { acquireProcessLock } from '../process-lock.ts';
import { runRemovalStep } from './removal.ts';
import { hostOwnedRecord, recordHostOwned, sameCheckout } from './adopt.ts';
import type { HostOwned } from './adopt.ts';

// Pure: the uncommitted round paperwork in `git status --porcelain --untracked-files=all` output.
// The root REVIEW.md is written after deliver commits the round folder, so it is uncommitted on
// every round; reap deleted it and any unfinished SPEC/notes without a word (TJEW-700).
export function paperworkToKeep(porcelain: string) {
	return porcelain.split('\n').filter((l) => l.length > 3 && !l.startsWith(' D') && !l.startsWith('D '))
		.map((l) => l.slice(3).split(' -> ').at(-1)!.replace(/^"|"$/g, ''))
		.filter((f) => f.startsWith(`${roundsDir}/`) || /^(SPEC|SPEC-REVIEW|REVIEW)\.md$/.test(f));
}

// The round's own record in .wf/, which git never lists (wf excludes the folder): its state, with the
// time it spent in each step, and the logs friction.ts reads. Reap dropped them, so no past round could
// be measured but by its ROUNDS.md line (2026-10-03: the five reaped rounds had none). Not logs/: the
// dev servers' output.
export const ROUND_RECORD = ['state.json', 'checks.log', 'events.log'];

// Pure: everything in the round's proof/ folder, which the project may gitignore, so git status never
// lists it. JX-268 (BJEW-562, 2026-10-07): the note was posted without the pictures (no JIRA_TOKEN in the
// session), the user was told to attach them by hand, and reap deleted the folder they were in. JX-1239
// (2026-10-12): reap kept only the numbered before/after pairs, and a round's named screenshots, traces
// and nested run folders went with the worktree. Whatever proof/ holds is evidence: `names` are its files
// relative to proof/ (nested ones with their folder), and all of them are kept.
export const proofToKeep = (folder: string, names: string[]) => names.map((n) => `${folder}/proof/${n}`);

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
	const proof = files.filter((f) => folder && f.startsWith(`${folder}/proof/`)).length;
	return [
		hostOwned
			? `reaped ${slug}: checkout ${worktree}: kept — the session host created it (adopted with wf new --here); remove it from the host once no session needs it`
			: `reaped ${slug}: worktree ${worktree}: ${worktreeGone ? 'deleted' : 'NOT deleted (still there)'}`,
		archivedEarlier ? `kept copy: ${dest} — archived by an earlier reap of this round that stopped at a later step` : files.length ? `kept copy: ${dest} — ${files.length} file(s): ${proof} proof artifact(s), ${files.length - proof} other (uncommitted paperwork, round record)` : 'kept copy: none (nothing uncommitted or ignored to keep)',
		archivedEarlier ? `in git, not copied: the committed files under ${folder ?? '(no round folder)'}/ stay in the branch's commits` : committed === null ? 'in git: could not list the committed round files (git ls-files failed)' : `in git, not copied: ${committed.length} committed file(s) under ${folder ?? '(no round folder)'}/ — they stay in the branch's commits, not in the kept copy`,
	].join('\n');
}

// Copies what git will not keep once the worktree is gone: the uncommitted round paperwork, all of proof/
// and the round's record, into `<cacheRoot>/<slug>`. Returns the files kept, and the committed ones under the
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
	const files = [...new Set([...paperworkToKeep(porcelain), ...pictures, ...ROUND_RECORD.map((f) => `.wf/${f}`).filter((f) => existsSync(join(path, f)))])];
	const dest = join(cacheRoot, slug);
	for (const f of files) {
		mkdirSync(dirname(join(dest, f)), { recursive: true });
		copyFileSync(join(path, f), join(dest, f));
	}
	if (files.length) console.log(`kept ${files.length} uncommitted paperwork file(s) in ${dest}: ${files.join(', ')}`);
	let committed: string[] | null = null;
	if (folder) {
		try {
			const tracked = execFileSync('git', ['-C', path, 'ls-files', '-z', '--', folder], { encoding: 'utf8' }).split('\0').filter(Boolean);
			committed = tracked.filter((f) => !files.includes(f));
		} catch {
			// The summary says the committed files could not be listed; the copy above is already made.
			committed = null;
		}
	} else committed = [];
	return { files, committed };
}

// The round's friction line (friction.ts), printed and added to ~/.cache/wf-reaped/ROUNDS.md, one
// line per round, before the worktree and its .wf/ go.
function recordFriction(path: string, state: State) {
	const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
	const line = frictionLine({
		state,
		checksLog: read(join(path, '.wf', 'checks.log')),
		eventsLog: read(join(path, '.wf', 'events.log')),
		reviewText: read(join(path, state?.folder ?? '', 'REVIEW.md')),
		end: new Date().toISOString(),
	});
	const ledger = join(homedir(), '.cache', 'wf-reaped', 'ROUNDS.md');
	mkdirSync(dirname(ledger), { recursive: true });
	if (!existsSync(ledger)) appendFileSync(ledger, '# Rounds, one line each: time per step, agents per phase, checks, refusals, questions, T2s\n\n');
	appendFileSync(ledger, `${line}\n`);
	console.log(`round ${line.slice(2)}\n(added to ${ledger})`);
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

export async function runReap(argv: string[]) {
	const branch = argv.find((a) => !a.startsWith('-'));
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
	const owned = hostOwnedRecord(common, { path: resolved, branch }) ?? (resolved && adoptedHere ? { path: resolved, ...adoptedHere } : null);
	if (owned) {
		process.exitCode = await reapHostOwned({ branch, path: resolved ?? owned.path, owned, recovering, trees, lock: `${journal}.lock` });
		return;
	}
	if (resolved === null) throw unresolved;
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
	const force = recovering || reapRuns(process.env, state);
	// Paperwork first: when it cannot be listed, reap stops, and ROUNDS.md gets no line for a round
	// that is still there (2026-10-04, a broken .git: the line was written, then reap stopped).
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
			if (state) recordFriction(path, state);
		},
		beforeForget: () => writeCloneLaunch(slug, null),
		say: (message) => console.log(message),
	});
	if (outcome.kind !== 'complete') {
		console.error(`wf reap: ${outcome.reason}`);
		process.exitCode = 1;
		return;
	}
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

/**
 * Pure: why a plan for a host-owned checkout cannot run, or null. Every machine's plan is asked for
 * `checkout: 'keep'`, but the seam is a team's to plug (PR #260 review): a plan that still removes the
 * checkout, unregisters a worktree or prunes registrations is refused before any step runs.
 */
export function hostOwnedPlanGap(steps: readonly RemovalStep[], path: string): string | null {
	const spell = (p: string) => {
		const plain = resolve(p).replace(/\\/g, '/').replace(/\/+$/, '');
		return process.platform === 'win32' ? plain.toLowerCase() : plain;
	};
	// The checkout, anything inside it, or a folder that holds it.
	const touches = (target: string) => {
		const [a, b] = [spell(target), spell(path)];
		return a === b || b.startsWith(`${a}/`) || a.startsWith(`${b}/`);
	};
	const bad = steps.find((step) => (step.rm !== undefined && touches(step.rm))
		|| step.cmd === 'wt'
		|| (step.cmd === 'git' && step.args?.includes('worktree') && step.args.some((arg) => arg === 'remove' || arg === 'prune')));
	if (!bad) return null;
	return `the removal plan for ${path} has step "${bad.label}" (${bad.rm !== undefined ? `rm -rf ${bad.rm}` : `${bad.cmd} ${bad.args?.join(' ') ?? ''}`}), but this checkout belongs to the session host; this machine's removalPlan must honour checkout: 'keep'`;
}

const hostOwnedLine = (path: string, branch: string) => `${path} is the session host's checkout (adopted as ${branch} by wf new --here); it is not wf's to remove: remove it from the host (T3: the thread's worktree) once no session needs it`;

/**
 * Reap whatever kind of host-owned target `wf reap` named: a live adopted round (`reapAdopted`), a
 * checkout whose round was already reaped (refused: nothing of wf's is left in it), or a recorded
 * checkout the host already removed (`reapOrphan`: release the stack and the project's resources,
 * which otherwise leak — PR #260 review). Never removes the checkout. Returns the exit code.
 */
async function reapHostOwned({ branch, path, owned, recovering, trees, lock }: { branch: string; path: string; owned: HostOwned; recovering: boolean; trees: ReturnType<typeof listWorktrees>; lock: string }): Promise<number> {
	if (recovering) {
		console.error(`wf reap: nothing removed — a removal journal for ${branch} names ${path}, but ${hostOwnedLine(path, owned.branch)}. Remove the journal in the repository's Git directory (wf-reap-*.json) once you have checked it`);
		return 1;
	}
	const slug = slugForBranch(owned.branch);
	if (!existsSync(path)) {
		// The project's teardown runs its tools (a database drop) from a checkout: the gone one's cannot.
		const tools = trees.find((tree) => !tree.bare && existsSync(tree.path) && !sameCheckout(tree.path, path))?.path;
		return reapOrphan({ branch: owned.branch, path, slug, tools, force: reapRuns(process.env, null), lock });
	}
	const state = readState(path);
	if (!state) {
		console.error(`wf reap: nothing removed — ${hostOwnedLine(path, owned.branch)}. Its round was already reaped (no .wf/state.json)`);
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
	return reapAdopted({ branch: owned.branch, path, slug, state, owned, force: reapRuns(process.env, state), lock });
}

// Marks that an adopted round's record was already archived and its friction line written, so a
// retried reap after a failed step does not add a second ROUNDS.md line.
const ARCHIVED = 'reap-archived';

/**
 * Reap a round whose checkout the session host created (`wf new --here`, adopt.ts): stop what the
 * round started, run the project's teardown (its database, the stack's routes), archive the round
 * record and remove `.wf/`, so the checkout is no longer a round. The folder and its branch stay:
 * the host made them, the host's thread may still be bound there, and the branch is checked out in
 * it (`git branch -D` refuses). Each step is repeat-safe and `.wf/` goes last, so a failed reap is
 * retried by running it again. Returns the exit code.
 */
export async function reapAdopted({ branch, path, slug, state, owned, force, lock }: { branch: string; path: string; slug: string; state: State; owned: HostOwned; force: boolean; lock: string }): Promise<number> {
	const steps = await removalPlan({ branch, path, slug, pid: process.pid, checkout: 'keep' });
	const planGap = hostOwnedPlanGap(steps, path);
	if (planGap) { console.error(`wf reap: nothing removed — ${planGap}`); return 1; }
	if (!force) {
		for (const step of steps) console.log(`would: ${step.rm ? `rm -rf ${step.rm}` : step.run ? step.label : `${step.cmd} ${step.args!.join(' ')}`}`);
		console.log(`would: take ${slug}'s entries out of the clone's .claude/launch.json`);
		console.log(`would: archive the round record and remove ${join(path, '.wf')}; keep the checkout and branch ${branch} (the session host owns them)`);
		console.log('(dry run: the round is not merged. WF_FORCE_REAP=1 wf reap does it anyway)');
		return 0;
	}
	const held = acquireProcessLock(lock);
	if (held.kind === 'refused') { console.error(`wf reap: ${held.why}`); return 1; }
	try {
		// Before `.wf/` goes, the record that outlives it (a round adopted before the record existed has
		// only state.adopted): from then on no reap removes this checkout.
		recordHostOwned(path, { branch: owned.branch, from: owned.from, at: owned.at });
		const marker = join(path, '.wf', ARCHIVED);
		let kept: ReturnType<typeof keepRoundPaperwork> | null = null;
		if (!existsSync(marker)) {
			kept = keepRoundPaperwork(path, slug, state.folder);
			recordFriction(path, state);
			writeFileSync(marker, `${new Date().toISOString()}\n`);
		}
		for (const step of steps) {
			const outcome = await runRemovalStep(step);
			console.log(outcome.say);
			if (!outcome.ok) {
				console.error(`wf reap: incomplete at "${step.label}"; the round record stays in ${join(path, '.wf')}. Every step is repeat-safe: run wf reap ${branch} again`);
				return 1;
			}
		}
		writeCloneLaunch(slug, null);
		rmSync(join(path, '.wf'), { recursive: true, force: true });
		console.log('launch.json entries: ok');
		console.log(`round record ${join(path, '.wf')}: removed — this checkout is no longer a round`);
		console.log(`local branch ${branch}: kept — it is checked out in the session host's checkout; it goes when the host removes that checkout, or delete it by hand after`);
		console.log(reapSummary({ slug, dest: join(homedir(), '.cache', 'wf-reaped', slug), ...(kept ?? { files: [], committed: [] }), archivedEarlier: kept === null, folder: state.folder, worktree: path, worktreeGone: false, hostOwned: true }));
		return 0;
	} finally { held.release(); }
}

/**
 * An adopted round whose checkout the host removed before wf reaped it: its stack, database and
 * routes are still there. Run the plan for the gone path (process sweeps by path find the strays or
 * nothing), with the project's tools taken from a surviving checkout. `.wf/` went with the checkout,
 * so nothing is archived and no friction line is written. Repeat-safe like every teardown step.
 */
async function reapOrphan({ branch, path, slug, tools, force, lock }: { branch: string; path: string; slug: string; tools: string | undefined; force: boolean; lock: string }): Promise<number> {
	const steps = await removalPlan({ branch, path, slug, pid: process.pid, checkout: 'keep', ...(tools ? { tools } : {}) });
	const planGap = hostOwnedPlanGap(steps, path);
	if (planGap) { console.error(`wf reap: nothing removed — ${planGap}`); return 1; }
	if (!force) {
		console.log(`the session host already removed ${path} (adopted as ${branch}); its stack and the project's resources remain`);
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
				console.error(`wf reap: incomplete at "${step.label}"; every step is repeat-safe: run wf reap ${branch} again`);
				return 1;
			}
		}
		writeCloneLaunch(slug, null);
		console.log('launch.json entries: ok');
		console.log(`reaped ${slug}: checkout ${path}: already removed by the session host; its stack and the project's resources are released${tools ? ` (the project's tools ran from ${tools})` : ''}. The round record went with the checkout: nothing archived`);
		return 0;
	} finally { held.release(); }
}

if (process.argv[1]?.endsWith('reap.ts')) runReap(process.argv.slice(2));
