// Removing a host's checkout: every stop, and the real `git worktree remove` (clean goes, dirty stays).
// The archive is a stub here; the real one against a T3 fixture is t3-threads.selfcheck.ts, and the whole
// command is host-removal.selfcheck.ts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArchiveOutcome } from '../plugin/t3-threads.ts';
import { canRemoveHostCheckout, clearResidue, removeHostCheckout, within } from './host-checkout.ts';
import type { HostCheckoutDeps } from './host-checkout.ts';

// ── pure arms ────────────────────────────────────────────────────────────────
assert.equal(canRemoveHostCheckout({}), false, 'outside a T3 thread');
assert.equal(canRemoveHostCheckout({ T3_MCP_URL: 'http://x', T3_MCP_BEARER_TOKEN: 't' }), true);
assert.equal(within('/a/b/c', '/a/b', false), true);
assert.equal(within('/a/b', '/a/b/', false), true, 'the folder itself');
assert.equal(within('/a/bc', '/a/b', false), false, 'a sibling that shares a prefix');
assert.equal(within('/a/B/c', '/a/b', true), true, 'case folds on Windows');

// ── the steps, with stubs ────────────────────────────────────────────────────
const archived: ArchiveOutcome = { kind: 'archived', threads: [{ id: 't1', title: 'the round', parent: null }] };
const run = (archive: ArchiveOutcome, removeTree: (path: string) => string | null = () => null, cwd = tmpdir(), more: Partial<HostCheckoutDeps> = {}) => {
	const pauses: number[] = [];
	const removals: string[] = [];
	return removeHostCheckout({ path: '/hosts/t3-aaaa', command: 'wf reap fix/x', common: '/repo.git', cwd, deps: {
		archive: () => Promise.resolve(archive),
		removeTree: (path) => { removals.push(path); return removeTree(path); },
		pause: (ms) => { pauses.push(ms); return Promise.resolve(); },
		dropped: () => false,
		clearResidue: () => { throw new Error('no residue to clear while git still holds the checkout'); },
		...more,
	} }).then((result) => ({ result, pauses, removals }));
};
{
	const { result, pauses, removals } = await run(archived);
	assert.equal(result.kind, 'removed');
	assert.deepEqual(removals, ['/hosts/t3-aaaa']);
	assert.deepEqual(pauses, []);
	assert.match(result.kind === 'removed' ? result.lines.join('\n') : '', /archived 1 \("the round"\).*cannot receive messages.*\n.*removed \(git worktree remove, no --force\)/);
}
{
	const { result } = await run({ kind: 'archived', threads: [] });
	assert.match(result.kind === 'removed' ? result.lines[0] : '', /none active/);
}
{
	const { result, removals } = await run({ kind: 'refused', why: 't3_thread_organize archive t2 was refused: has running delegated tasks', archived: [{ id: 't1', title: 'child', parent: 't2' }] });
	assert.equal(result.kind, 'stopped');
	assert.match(result.kind === 'stopped' ? result.why : '', /did not archive every thread.*has running delegated tasks.*already archived.*"child".*checkout and its record stay.*run wf reap fix\/x again/);
	assert.deepEqual(removals, [], 'never removed after a refused archive');
}
{
	const { result, removals } = await run({ kind: 'own-thread', thread: { id: 'me', title: 'this round', parent: null } });
	assert.equal(result.kind, 'kept');
	assert.match(result.kind === 'kept' ? result.why : '', /own T3 thread \("this round"\) is on .*nothing was archived or removed.*another thread/);
	assert.deepEqual(removals, []);
}
{
	const { result, removals } = await run({ kind: 'no-credentials' });
	assert.equal(result.kind, 'stopped');
	assert.deepEqual(removals, []);
}
{
	// This shell stands in the checkout: nothing is asked of T3 at all.
	let asked = false;
	const result = await removeHostCheckout({ path: '/hosts/t3-aaaa', command: 'wf reap fix/x', common: '/repo.git', cwd: '/hosts/t3-aaaa/src', deps: { archive: () => { asked = true; return Promise.resolve(archived); } } });
	assert.equal(result.kind, 'kept');
	assert.equal(asked, false, 'no thread was archived for a removal that cannot happen');
}
{
	// A Windows lock from a live session: one retry after a pause, then it works.
	let attempts = 0;
	const { result, pauses } = await run(archived, () => (++attempts === 1 ? 'failed to delete: Device or resource busy' : null));
	assert.equal(result.kind, 'removed');
	assert.equal(pauses.length, 1);
}
{
	const { result, pauses, removals } = await run(archived, () => "'/hosts/t3-aaaa' contains modified or untracked files, use --force to delete it");
	assert.equal(result.kind, 'stopped');
	assert.equal(pauses.length, 1);
	assert.equal(removals.length, 2, 'two tries, never --force');
	assert.match(result.kind === 'stopped' ? result.why : '', /git worktree remove \/hosts\/t3-aaaa failed: .*untracked files.*never forced.*threads are archived; the checkout and its record stay.*run wf reap fix\/x again/);
}
{
	// A lock stops git part-way (measured on Windows): it has dropped the checkout, only a folder is left.
	let tries = 0;
	const { result, pauses } = await run(archived, () => { tries++; return "failed to delete '/hosts/t3-aaaa': Permission denied"; }, tmpdir(), { dropped: () => true, clearResidue: () => null });
	assert.equal(result.kind, 'removed', 'the folder was cleared');
	assert.equal(tries, 1, 'git is not retried over a dropped checkout');
	assert.deepEqual(pauses, []);
}
{
	const { result } = await run(archived, () => 'failed to delete: Permission denied', tmpdir(), { dropped: () => true, clearResidue: () => 'EBUSY' });
	assert.equal(result.kind, 'stopped');
	assert.match(result.kind === 'stopped' ? result.why : '', /git dropped the checkout \/hosts\/t3-aaaa \(failed to delete: Permission denied\), but the folder is still there: EBUSY.*live session or terminal has it open.*record stays.*run wf reap fix\/x again/);
}

// ── residue: folders and links go, a file never does ─────────────────────────
{
	const scratch = mkdtempSync(join(tmpdir(), 'wf-residue-'));
	try {
		assert.equal(clearResidue(join(scratch, 'nothing')), null, 'nothing there');
		const folders = join(scratch, 't3-folders');
		mkdirSync(join(folders, '.agents', 'skills'), { recursive: true });
		assert.equal(clearResidue(folders), null);
		assert.equal(existsSync(folders), false);
		const withFile = join(scratch, 't3-file');
		mkdirSync(join(withFile, '.pi'), { recursive: true });
		writeFileSync(join(withFile, '.pi', 'settings.json'), '{}');
		assert.match(clearResidue(withFile) ?? '', /settings\.json is still in it/);
		assert.ok(existsSync(join(withFile, '.pi', 'settings.json')), 'a file is somebody\'s');
	} finally { rmSync(scratch, { recursive: true, force: true }); }
}

// ── real git: a clean linked worktree is removed, a dirty one stays ──────────
const root = mkdtempSync(join(tmpdir(), 'wf-host-checkout-'));
try {
	const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
	const repo = join(root, 'repo');
	git(root, 'init', '-q', '-b', 'dev', repo);
	writeFileSync(join(repo, 'a.txt'), 'a\n');
	git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
	const common = git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir');
	const clean = join(root, 't3-clean');
	const dirty = join(root, 't3-dirty');
	git(repo, 'worktree', 'add', '-q', '-b', 'chore/clean', clean);
	git(repo, 'worktree', 'add', '-q', '-b', 'chore/dirty', dirty);
	writeFileSync(join(dirty, 'scratch.txt'), 'x');
	const real = (path: string) => removeHostCheckout({ path, command: 'wf reap x', common, cwd: repo, deps: { archive: () => Promise.resolve(archived), pause: () => Promise.resolve() } });
	assert.equal((await real(clean)).kind, 'removed');
	assert.equal(existsSync(clean), false);
	assert.doesNotMatch(git(repo, 'worktree', 'list'), /t3-clean/);
	const stuck = await real(dirty);
	assert.equal(stuck.kind, 'stopped');
	assert.match(stuck.kind === 'stopped' ? stuck.why : '', /untracked files/);
	assert.ok(existsSync(join(dirty, 'scratch.txt')), 'a dirty tree is never forced');
	assert.match(git(repo, 'worktree', 'list'), /t3-dirty/);
} finally { rmSync(root, { recursive: true, force: true }); }
