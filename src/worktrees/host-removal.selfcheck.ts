// `wf reap` of a checkout a T3 thread owns, through the public dispatcher on real Git and a local fixture
// of T3's thread tools (t3-fixture.ts): the round is released, the threads on the checkout are archived,
// and the checkout goes (git worktree remove, no --force) with its record. Every stop leaves the checkout
// and the record and says what to run again. Outside a T3 thread nothing changes (adopt.selfcheck.ts).
// The round's own stack and database are fixtures (removalPlan); the rest is the real command.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WF_ROOT } from '../paths.ts';
import { contractPaths } from '../project.ts';
import type { SessionWorkspace } from '../seams.ts';
import { fakeT3 } from '../plugin/t3-fixture.ts';
import type { FakeThread } from '../plugin/t3-fixture.ts';

const root = mkdtempSync(join(tmpdir(), 'wf-host-removal-'));
const origin = join(root, 'origin.git');
const peer = join(root, 'peer');
const clone = join(root, 'clone');
const home = join(root, 'home');
const hosted = join(root, 'host-worktrees');
const stack = join(root, 'stack.log');
const url = (path: string) => JSON.stringify(pathToFileURL(join(WF_ROOT, path)).href);
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
const bound = (path: string, branch: string): SessionWorkspace => ({ kind: 'bound', path, branch, attached: true });
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('T3_')));

// The wf dispatcher in a child process, with the project's stack as a fixture that logs its calls. Async:
// the T3 fixture answers in this process.
async function wf(cwd: string, argv: string[], { binding = null, t3 = null, force = true }: { binding?: SessionWorkspace | null; t3?: NodeJS.ProcessEnv | null; force?: boolean } = {}) {
	const source = `import { appendFileSync } from 'node:fs';
import { run } from ${url('src/run.ts')};
await run(${JSON.stringify(argv)}, {
 sessionWorkspace: () => Promise.resolve(${JSON.stringify(binding)}),
 setupCheckout: () => undefined,
 removalPlan: (o) => [{ label: 'stop the stack', removes: [], run: () => appendFileSync(${JSON.stringify(stack)}, 'stopped ' + o.slug + '\\n') }],
});`;
	const child = spawn(process.execPath, ['--input-type=module', '-e', source], { cwd, env: { ...baseEnv, ...(t3 ?? {}), HOME: home, USERPROFILE: home, WF_FORCE_REAP: force ? '1' : '0' } });
	let stdout = '', stderr = '';
	child.stdout.on('data', (c) => { stdout += c; });
	child.stderr.on('data', (c) => { stderr += c; });
	const status = await new Promise<number | null>((done) => child.on('close', done));
	return { status, stdout, stderr, out: `${stdout}\n${stderr}` };
}
const stacks = () => (existsSync(stack) ? readFileSync(stack, 'utf8').trim().split('\n').filter(Boolean) : []);
const common = () => git(clone, 'rev-parse', '--path-format=absolute', '--git-common-dir');
const records = () => { const dir = join(common(), 'wf-host-owned'); return existsSync(dir) ? readdirSync(dir).map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as { path: string; branch: string; reaped?: string }) : []; };
const registered = (path: string) => git(clone, 'worktree', 'list', '--porcelain').split('\n').some((line) => line.startsWith('worktree ') && line.slice(9).replace(/\\/g, '/').toLowerCase() === path.replace(/\\/g, '/').toLowerCase());
const slash = (path: string) => path.replace(/\\/g, '/');

// An adopted host checkout: T3's own worktree on a branch it named, adopted as `branch` by wf new --here.
async function adopted(name: string, hostBranch: string, branch: string) {
	const path = join(hosted, name);
	git(clone, 'worktree', 'add', '-q', '-b', hostBranch, path, 'dev');
	const made = await wf(path, ['new', branch, '--here', '--class', 'A'], { binding: bound(path, hostBranch) });
	assert.equal(made.status, 0, made.out);
	return path;
}
const thread = (id: string, path: string, extra: Partial<FakeThread> = {}): FakeThread => ({ id, title: `thread ${id}`, worktreePath: slash(path), ...extra });
const withT3 = async (threads: FakeThread[], options: Parameters<typeof fakeT3>[1], run: (server: Awaited<ReturnType<typeof fakeT3>>) => Promise<void>) => {
	const server = await fakeT3(threads, options);
	try { await run(server); } finally { await server.close(); }
};
const archived = (server: Awaited<ReturnType<typeof fakeT3>>) => server.threads.filter((t) => t.archived).map((t) => t.id).sort().join();

try {
	mkdirSync(home);
	execFileSync('git', ['init', '-q', '--bare', '-b', 'dev', origin]);
	execFileSync('git', ['clone', '-q', origin, peer], { stdio: 'ignore' });
	mkdirSync(dirname(join(peer, contractPaths)), { recursive: true });
	writeFileSync(join(peer, contractPaths), '# no contracts in this fixture\n');
	git(peer, 'add', '-A'); git(peer, 'commit', '-qm', 'base'); git(peer, 'push', '-q', 'origin', 'HEAD:dev');
	execFileSync('git', ['clone', '-q', '-b', 'dev', origin, clone]);

	// 1. The round reaped from the coordinator: threads archived children first, checkout and record gone.
	const a = await adopted('t3-aaaa', 'chore/probe-a', 'fix/x-1-a');
	await withT3([thread('round', a), thread('helper', a, { parent: 'round' }), thread('other', join(hosted, 't3-elsewhere'))], { current: 'coordinator' }, async (server) => {
		const dry = await wf(clone, ['reap', 'fix/x-1-a'], { t3: server.env, force: false });
		assert.equal(dry.status, 0, dry.out);
		assert.match(dry.stdout, /would: archive the round record .*then archive the session host's T3 threads on the checkout and remove it \(git worktree remove, no --force\)/);
		assert.equal(archived(server), '', 'a dry run archives nothing');
		assert.ok(existsSync(join(a, '.wf', 'state.json')), 'and keeps the round');

		const reaped = await wf(clone, ['reap', 'fix/x-1-a'], { t3: server.env });
		assert.equal(reaped.status, 0, reaped.out);
		assert.match(reaped.stdout, /round record .*: removed — this checkout is no longer a round/);
		assert.match(reaped.stdout, /T3 threads on the checkout: archived 2 \("thread helper", "thread round"\)/, 'the child first');
		assert.match(reaped.stdout, /checkout .*t3-aaaa: removed \(git worktree remove, no --force\)/);
		assert.match(reaped.stdout, /host-owned record .*: removed — nothing of the round is left to protect/);
		assert.match(reaped.stdout, /local branch fix\/x-1-a: kept — its checkout is gone, so git can delete it now: git --git-dir=".*" branch -D fix\/x-1-a/, 'an unmerged round keeps its branch, with the one command');
		assert.match(reaped.stdout, /reaped fix-x-1-a: checkout .*t3-aaaa: removed — the session host created it/);
		assert.equal(archived(server), 'helper,round', 'the thread on another checkout is untouched');
		assert.equal(existsSync(a), false, 'the checkout is gone');
		assert.equal(registered(a), false);
		assert.deepEqual(records().filter((r) => slash(r.path) === slash(a)), [], 'and its record');
		assert.ok(stacks().includes('stopped fix-x-1-a'), 'the stack was released first');
		assert.match(git(clone, 'branch', '--list', 'fix/x-1-a'), /fix\/x-1-a/, 'the branch stays');
	});

	// 2. A merged round's local branch goes with its checkout, as an ordinary reap does it.
	const m = await adopted('t3-mmmm', 'chore/probe-m', 'fix/x-2-merged');
	const stateFile = join(m, '.wf', 'state.json');
	writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(readFileSync(stateFile, 'utf8')), step: 'merged' }));
	await withT3([thread('merged-round', m)], { current: 'coordinator' }, async (server) => {
		const reaped = await wf(clone, ['reap', 'fix/x-2-merged'], { t3: server.env });
		assert.equal(reaped.status, 0, reaped.out);
		assert.match(reaped.stdout, /local branch fix\/x-2-merged: deleted \(the round merged\)/);
		assert.equal(git(clone, 'branch', '--list', 'fix/x-2-merged'), '');
		assert.equal(existsSync(m), false);
	});

	// 3. A dirty tree stops the removal: threads archived, checkout and record stay, and the stop says what to run.
	// Rerun as a plain `wf reap`: the record says the round was released, so no force is needed.
	const d = await adopted('t3-dddd', 'chore/probe-d', 'fix/x-3-dirty');
	writeFileSync(join(d, 'scratch.txt'), 'uncommitted work\n');
	await withT3([thread('dirty-round', d)], { current: 'coordinator' }, async (server) => {
		const stuck = await wf(clone, ['reap', 'fix/x-3-dirty'], { t3: server.env });
		assert.equal(stuck.status, 1, stuck.out);
		assert.match(stuck.stderr, /wf reap: stopped — git worktree remove .*t3-dddd failed: .*untracked files.*never forced.*threads are archived; the checkout and its record stay.*run wf reap fix\/x-3-dirty again/);
		assert.equal(archived(server), 'dirty-round', 'archived first: an open thread would recreate what is removed');
		assert.ok(existsSync(join(d, 'scratch.txt')), 'the work is untouched');
		assert.ok(registered(d));
		assert.ok(records().some((r) => slash(r.path) === slash(d) && r.reaped), 'the record stays, marked reaped');
		rmSync(join(d, 'scratch.txt'));
		const again = await wf(clone, ['reap', 'fix/x-3-dirty'], { t3: server.env, force: false });
		assert.equal(again.status, 0, again.out);
		assert.match(again.stdout, /T3 threads on the checkout: none active/, 'already archived: nothing left to archive');
		assert.equal(existsSync(d), false);
		assert.deepEqual(records().filter((r) => slash(r.path) === slash(d)), []);
	});

	// 4. A refused archive stops before any removal; the cause cleared, the same command finishes it.
	const r = await adopted('t3-rrrr', 'chore/probe-r', 'fix/x-4-refused');
	await withT3([thread('stubborn', r, { archiveFails: 'Thread stubborn has running delegated tasks' }), thread('fine', r)], { current: 'coordinator' }, async (server) => {
		const refused = await wf(clone, ['reap', 'fix/x-4-refused'], { t3: server.env });
		assert.equal(refused.status, 1, refused.out);
		assert.match(refused.stderr, /stopped — T3 did not archive every thread on .*t3-rrrr: t3_thread_organize archive stubborn was refused: Thread stubborn has running delegated tasks .*run wf reap fix\/x-4-refused again/);
		assert.ok(existsSync(r), 'the checkout stays');
		assert.ok(records().some((x) => slash(x.path) === slash(r)));
		server.threads.find((t) => t.id === 'stubborn')!.archiveFails = undefined;
		const done = await wf(clone, ['reap', 'fix/x-4-refused'], { t3: server.env });
		assert.equal(done.status, 0, done.out);
		assert.equal(existsSync(r), false);
		assert.equal(archived(server), 'fine,stubborn');
	});

	// 5. The calling thread is on the checkout (the round reaping itself): released, but not archived or
	// removed from under its own session. The coordinator's rerun removes it. Same when the shell stands in it.
	const s = await adopted('t3-ssss', 'chore/probe-s', 'fix/x-5-self');
	await withT3([thread('me', s)], { current: 'me' }, async (server) => {
		const self = await wf(s, ['reap', 'fix/x-5-self'], { t3: server.env, binding: bound(s, 'fix/x-5-self') });
		assert.equal(self.status, 0, self.out);
		assert.match(self.stdout, /this shell is inside .*t3-ssss.*run wf reap fix\/x-5-self from another folder/);
		assert.equal(archived(server), '', 'nothing was archived');
		assert.ok(existsSync(s));
		assert.equal(existsSync(join(s, '.wf')), false, 'but the round was released');
		const viaThread = await wf(clone, ['reap', 'fix/x-5-self'], { t3: server.env });
		assert.equal(viaThread.status, 0, viaThread.out);
		assert.match(viaThread.stdout, /this session's own T3 thread \("thread me"\) is on .*nothing was archived or removed.*another thread/);
		assert.ok(existsSync(s) && archived(server) === '');
	});
	await withT3([thread('me', s)], { current: 'coordinator' }, async (server) => {
		const coordinator = await wf(clone, ['reap', 'fix/x-5-self'], { t3: server.env });
		assert.equal(coordinator.status, 0, coordinator.out);
		assert.equal(existsSync(s), false, 'the coordinator removes it');
	});

	// 6. Outside a T3 thread the refusal is today's: the checkout is the host's to remove.
	const o = await adopted('t3-oooo', 'chore/probe-o', 'fix/x-6-outside');
	const released = await wf(clone, ['reap', 'fix/x-6-outside']);
	assert.equal(released.status, 0, released.out);
	assert.match(released.stdout, /checkout .*t3-oooo: kept — the session host created it/);
	const again = await wf(clone, ['reap', 'fix/x-6-outside']);
	assert.equal(again.status, 1, again.out);
	assert.match(again.stderr, /is the session host's checkout \(adopted as fix\/x-6-outside by wf new --here; recorded in .*\); it is not wf's to remove: remove it from the host/);
	assert.ok(existsSync(o));

	// 7. `wf reap --released`: every released checkout still there, threads read once; one that is not a
	// released round (never reaped) is left alone. Dry unless forced; outside a T3 thread it says why.
	const p1 = await adopted('t3-p001', 'chore/probe-p1', 'fix/x-7-one');
	const p2 = await adopted('t3-p002', 'chore/probe-p2', 'fix/x-7-two');
	const live = await adopted('t3-live', 'chore/probe-live', 'fix/x-7-live');
	for (const path of [p1, p2, o]) git(path, 'status', '--short'); // the checkouts exist
	assert.equal((await wf(clone, ['reap', 'fix/x-7-one'], { force: true })).status, 0);
	assert.equal((await wf(clone, ['reap', 'fix/x-7-two'], { force: true })).status, 0);
	assert.ok(existsSync(p1) && existsSync(p2), 'released, and kept for want of a T3 session');
	const bare = await wf(clone, ['reap', '--released'], { force: false });
	assert.equal(bare.status, 1, bare.out);
	assert.match(bare.stderr, /3 released checkout\(s\) wait, but this session has no T3 thread credentials.*Nothing removed/);
	await withT3([thread('p1', p1), thread('p2', p2), thread('o', o), thread('live', live)], { current: 'coordinator' }, async (server) => {
		const dry = await wf(clone, ['reap', '--released'], { t3: server.env, force: false });
		assert.equal(dry.status, 0, dry.out);
		assert.equal(dry.stdout.match(/would: archive the T3 threads on /g)?.length, 3);
		assert.match(dry.stdout, /dry run: 3 checkout\(s\)/);
		assert.equal(archived(server), '');
		const swept = await wf(clone, ['reap', '--released'], { t3: server.env });
		assert.equal(swept.status, 0, swept.out);
		assert.match(swept.stdout, /wf reap --released: 3 removed, 0 kept, 0 stopped/);
		assert.equal(archived(server), 'o,p1,p2', 'the round that was never reaped keeps its thread');
		assert.ok([p1, p2, o].every((path) => !existsSync(path)));
		assert.ok(existsSync(live), 'a live round is not a released one');
		assert.equal(server.calls.filter((c) => c.tool === 't3_thread_read').length, 4, 'four threads read once for three checkouts');
		const none = await wf(clone, ['reap', '--released'], { t3: server.env });
		assert.match(none.stdout, /no released host checkout is left/);
	});
	// A sweep reports its stops and goes on.
	const q1 = await adopted('t3-q001', 'chore/probe-q1', 'fix/x-8-one');
	const q2 = await adopted('t3-q002', 'chore/probe-q2', 'fix/x-8-two');
	for (const branch of ['fix/x-8-one', 'fix/x-8-two']) assert.equal((await wf(clone, ['reap', branch])).status, 0);
	writeFileSync(join(q1, 'scratch.txt'), 'x');
	await withT3([thread('q1', q1), thread('q2', q2)], { current: 'coordinator' }, async (server) => {
		const swept = await wf(clone, ['reap', '--released'], { t3: server.env });
		assert.equal(swept.status, 1, swept.out);
		assert.match(swept.stdout, /1 removed, 0 kept, 1 stopped/);
		assert.match(swept.stderr, /stopped — git worktree remove .*t3-q001 failed.*run wf reap fix\/x-8-one again/);
		assert.equal(existsSync(q2), false);
		assert.ok(existsSync(q1));
	});

	// 8. A stopped removal can leave a folder (a live process held it on Windows): git has dropped the checkout,
	// and the rerun clears the folders, but never a file, and keeps the record until then.
	const h = await adopted('t3-hhhh', 'chore/probe-h', 'fix/x-9-held');
	assert.equal((await wf(clone, ['reap', 'fix/x-9-held'])).status, 0);
	git(clone, 'worktree', 'remove', '--force', h);
	mkdirSync(join(h, '.agents', 'skills'), { recursive: true });
	writeFileSync(join(h, '.agents', 'skills', 'kept.md'), 'a file somebody put there\n');
	await withT3([], { current: 'coordinator' }, async (server) => {
		const file = await wf(clone, ['reap', 'fix/x-9-held'], { t3: server.env });
		assert.equal(file.status, 1, file.out);
		assert.match(file.stderr, /stopped — the checkout .*t3-hhhh is gone from git, but its folder is still there: .*kept\.md is still in it.*run wf reap fix\/x-9-held again/);
		assert.ok(records().some((x) => slash(x.path) === slash(h)), 'the record stays');
		rmSync(join(h, '.agents', 'skills', 'kept.md'));
		const cleared = await wf(clone, ['reap', 'fix/x-9-held'], { t3: server.env });
		assert.equal(cleared.status, 0, cleared.out);
		assert.equal(existsSync(h), false, 'the empty folders went');
		assert.deepEqual(records().filter((x) => slash(x.path) === slash(h)), []);
	});
} finally {
	rmSync(root, { recursive: true, force: true });
}
console.log('all arms green');
