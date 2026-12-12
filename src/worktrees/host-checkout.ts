// host-checkout.ts — remove a reaped round's checkout that a T3 thread owns, once no thread can bring it back.
// Until 2026-12-12 `wf reap` never removed an adopted checkout: "remove it from the host". 27 of them sat
// in T3's worktree folder (t3-*), and its own cleanup never fired for rounds (a PR merged into a
// stack branch, a "round record" commit after the merge, wf's .wf/ hiding in git's exclude: the t3-land
// report, sections 2 and 4b). Deleting a checkout under an open thread is worse: the thread's next
// message recreates the worktree at the same path (measured). So: archive every thread on the checkout
// (t3-threads.ts), then `git worktree remove` without --force (a dirty tree stays), then the caller forgets
// the record. A step that fails stops everything after it and leaves the checkout and the record.
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { archiveThreadsOn } from '../plugin/t3-threads.ts';
import type { ArchiveOutcome } from '../plugin/t3-threads.ts';
import { t3Credentials } from '../plugin/t3-workspace.ts';
import { firstFile, sameCheckout } from './adopt.ts';

/**
 * How it went. `removed`: gone, and `lines` say what was archived. `kept`: not removable from here and
 * nothing is wrong (this shell or thread is inside the checkout: run `wf reap <branch>` from elsewhere).
 * `stopped`: a step failed; `why` says which and what to run again, and the checkout and its record stay.
 */
export type HostCheckoutRemoval =
	| { readonly kind: 'removed'; readonly lines: readonly string[] }
	| { readonly kind: 'kept'; readonly why: string }
	| { readonly kind: 'stopped'; readonly why: string };

/** Whether this session can archive the host's threads: it runs inside a T3 thread. Outside one, reap keeps its old refusal. */
export const canRemoveHostCheckout = (env: NodeJS.ProcessEnv = process.env): boolean => t3Credentials(env) !== null;

export type HostCheckoutDeps = {
	readonly archive: (path: string) => Promise<ArchiveOutcome>;
	/** `git worktree remove <path>`, never `--force`: null when it worked, else git's reason. */
	readonly removeTree: (path: string, common: string) => string | null;
	/** Whether git no longer holds a checkout at `path`: no `.git` there and no registration. A removal that failed after this is only a folder left behind. */
	readonly dropped: (path: string, common: string) => boolean;
	/** Delete what a removal left at `path` (folders and links only, never a file): null when it is gone, else why not. */
	readonly clearResidue: (path: string) => string | null;
	readonly pause: (ms: number) => Promise<void>;
};

/** Pure: whether `folder` is `root` or under it (`\` is `/`; case folded on Windows). */
export function within(folder: string, root: string, foldCase = process.platform === 'win32'): boolean {
	const key = (p: string) => { const s = resolve(p).replace(/\\/g, '/').replace(/\/+$/, ''); return foldCase ? s.toLowerCase() : s; };
	return key(folder) === key(root) || key(folder).startsWith(`${key(root)}/`);
}

const lastLine = (text: string) => text.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? '';

function gitWorktreeRemove(path: string, common: string): string | null {
	const done = spawnSync('git', [`--git-dir=${common}`, 'worktree', 'remove', path], { encoding: 'utf8' });
	if (done.error) return done.error.message;
	return done.status === 0 ? null : lastLine(done.stderr) || `git worktree remove exited ${done.status}`;
}

function registeredPaths(common: string): string[] {
	const listed = spawnSync('git', [`--git-dir=${common}`, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' });
	return listed.status === 0 ? listed.stdout.split(/\r?\n/).filter((line) => line.startsWith('worktree ')).map((line) => line.slice('worktree '.length)) : [];
}

const checkoutDropped = (path: string, common: string): boolean => !existsSync(join(path, '.git')) && !registeredPaths(common).some((tree) => sameCheckout(tree, path));

/**
 * Delete the folders (and links) a removal left where the checkout was. Measured 2026-12-12 on Windows with a
 * process whose working folder was the checkout: `git worktree remove` deleted the files and dropped the
 * registration, then failed on the folder itself; a second try said "is not a working tree", and the empty
 * folder stayed after that process ended. A file is never deleted here: it is somebody's.
 */
export function clearResidue(path: string): string | null {
	if (!existsSync(path)) return null;
	const file = firstFile(path);
	if (file !== null) return `${file} is still in it`;
	try { rmSync(path, { recursive: true, force: true }); } catch (error) {
		return (error as NodeJS.ErrnoException).code ?? 'it could not be deleted';
	}
	return existsSync(path) ? 'it could not be deleted' : null;
}

// A live provider session or terminal holds its cwd on Windows: the first `rm -rf` of the report's test
// failed "Device or resource busy" until the archived thread's session let go (seconds). One retry.
const LOCK_RETRY_MS = 4000;

/**
 * Archive the threads on `path`, then remove it. `command` is what to run again when a step stops
 * (`wf reap <branch>`). `cwd`: where this process runs; a checkout it stands in cannot be removed.
 */
export async function removeHostCheckout({ path, command, common, cwd = process.cwd(), deps }: { path: string; command: string; common: string; cwd?: string; deps?: Partial<HostCheckoutDeps> }): Promise<HostCheckoutRemoval> {
	const { archive = (p: string) => archiveThreadsOn(p), removeTree = gitWorktreeRemove, dropped = checkoutDropped, clearResidue: clear = clearResidue, pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms)) } = deps ?? {};
	if (within(cwd, path)) return { kind: 'kept', why: `this shell is inside ${path}, and a folder cannot be removed from within: run ${command} from another folder (the coordinator's)` };
	const archived = await archive(path);
	if (archived.kind === 'no-credentials') return { kind: 'stopped', why: `no T3 thread credentials in this session, so its threads cannot be archived; the checkout stays. Run ${command} from a T3 thread` };
	if (archived.kind === 'own-thread') return { kind: 'kept', why: `this session's own T3 thread ("${archived.thread.title}") is on ${path}: archiving it would end this session, so nothing was archived or removed. Run ${command} from another thread (the coordinator's)` };
	if (archived.kind === 'refused') {
		const done = archived.archived.length ? ` (already archived, and they stay archived: ${archived.archived.map((t) => `"${t.title}"`).join(', ')})` : '';
		return { kind: 'stopped', why: `T3 did not archive every thread on ${path}: ${archived.why}${done}. The checkout and its record stay, because an open thread would recreate a removed checkout. Clear that, then run ${command} again` };
	}
	let failed = removeTree(path, common);
	// A lock that stops the removal part-way has already dropped the checkout from git: retrying git is pointless.
	if (failed !== null && !dropped(path, common)) { await pause(LOCK_RETRY_MS); failed = removeTree(path, common); }
	if (failed !== null && dropped(path, common)) {
		const left = clear(path);
		if (left !== null) {
			return { kind: 'stopped', why: `git dropped the checkout ${path} (${failed}), but the folder is still there: ${left}. A live session or terminal has it open (a process whose working folder it is holds it on Windows). The threads are archived; the record stays. Close what holds it, then run ${command} again` };
		}
		failed = null;
	}
	if (failed !== null) {
		return { kind: 'stopped', why: `git worktree remove ${path} failed: ${failed}. A dirty tree is never forced, and a live session or terminal on Windows holds its folder. The threads are archived; the checkout and its record stay. Clear that, then run ${command} again` };
	}
	const names = archived.threads.map((thread) => `"${thread.title}"`);
	return { kind: 'removed', lines: [
		archived.threads.length ? `T3 threads on the checkout: archived ${archived.threads.length} (${names.join(', ')}); an archived thread cannot receive messages, so T3 does not recreate the checkout` : 'T3 threads on the checkout: none active',
		`checkout ${path}: removed (git worktree remove, no --force)`,
	] };
}
