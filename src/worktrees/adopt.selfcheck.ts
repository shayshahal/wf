// adopt.selfcheck.ts — `wf new <branch> --here` and the reap of an adopted round, through the public
// dispatcher on real Git: an origin, a person's clone whose local base is stale, and checkouts made the
// way T3 makes a subagent's (a linked worktree outside the clone, on a branch T3 named). Only the native
// binding, the project's setup, worktree creation and the removal plan are fixtures; the rest is the
// real command.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WF_ROOT } from '../paths.ts';
import { contractPaths } from '../project.ts';
import type { RemovalStep, SessionWorkspace } from '../seams.ts';
import { adoptionGap, baseAction, checkoutGone, firstFile, hostOwnedRecord, adoptsOwnCheckout, protectedBranch, pruneHostOwned, recordHostOwned, recordKeptBecause, sameCheckout, upstreamIsBase } from './adopt.ts';
import type { CheckoutFacts } from './adopt.ts';
import { adoptedBranchLine, hostOwnedPlanGap } from './reap.ts';
import { slugForBranch } from './worktree.ts';

// ── pure arms ────────────────────────────────────────────────────────────────
const t3 = (path: string, branch: string | null = 'chore/probe-thing', attached = true): SessionWorkspace => ({ kind: 'bound', path, branch, attached });
const facts = (o: Partial<CheckoutFacts> = {}): CheckoutFacts => ({ top: tmpdir(), main: null, current: 'chore/probe-thing', round: null, dirty: [], branchExists: () => false, upstream: null, sameName: null, defaultBranch: null, ownCommits: 0, ...o });
const verdict = (binding: SessionWorkspace | null, f: CheckoutFacts = facts(), branch = 'fix/x-1-a') => adoptionGap({ binding, facts: f, branch });
const why = (a: ReturnType<typeof verdict>) => (a.kind === 'refused' ? a.why : '');
assert.match(why(verdict(null)), /no native session binding/);
assert.match(why(verdict({ kind: 'unavailable', why: 'PRIVATE' })), /unavailable/);
assert.doesNotMatch(why(verdict({ kind: 'unavailable', why: 'PRIVATE' })), /PRIVATE/);
assert.match(why(verdict(t3(tmpdir(), 'x', false))), /project root.*never makes the project's root checkout a round/);
assert.match(why(verdict({ kind: 'bound', path: tmpdir(), branch: 'x' })), /project root/, 'a host that does not say attached is not adopted');
assert.match(why(verdict(t3(WF_ROOT))), /the shell is in .*but this session is bound to/);
assert.match(why(verdict(t3(tmpdir()), facts({ main: tmpdir() }))), /main checkout/);
assert.match(why(verdict(t3(tmpdir()), facts({ current: null }))), /detached/);
assert.match(why(verdict(t3(tmpdir(), 't3/abc'), facts({ current: null }))), /HEAD is detached; adoption needs the branch the host created, t3\/abc: run git switch t3\/abc, then wf new again/, 'the refusal names the host\'s branch (#275 smoke)');
assert.match(why(verdict(t3(tmpdir(), null), facts({ current: null }))), /the session host names no branch/);
assert.match(why(verdict(t3(tmpdir()), facts({ current: 'dev' }))), /base or deploy branch; it is never renamed/);
assert.match(why(verdict(t3(tmpdir(), 'main'), facts({ current: 'main' }))), /base or deploy branch/, 'main is a deploy branch, not adoptable');
assert.match(why(verdict(t3(tmpdir(), 'trunk'), facts({ current: 'trunk', defaultBranch: 'trunk' }))), /base or deploy branch/, 'the remote default branch too');
assert.match(why(verdict(t3(tmpdir()), facts({ round: { folder: 'r/x' } }))), /already a round.*wf next/);
assert.match(why(verdict(t3(tmpdir()), facts({ round: {} }))), /already a round/, 'unreadable state is still a round');
assert.match(why(verdict(t3(tmpdir()), facts({ dirty: ['?? a', ' M b'] }))), /uncommitted changes \(\?\? a,  M b\)/);
assert.match(why(verdict(t3(tmpdir()), facts(), 'v1.1')), /is a base or deploy branch/);
assert.match(why(verdict(t3(tmpdir()), facts(), 'main')), /is a base or deploy branch/);
assert.match(why(verdict(t3(tmpdir(), 'chore/other'))), /names branch chore\/other but Git is on chore\/probe-thing/);
assert.match(why(verdict(t3(tmpdir()), facts({ branchExists: (b) => b === 'fix/x-1-a' }))), /already exists/);
// JX-1865 (2026-12-05): T3 made fix/jx-1865-… and Git on Windows found fix/JX-1865-… as that same loose ref.
assert.equal(verdict(t3(tmpdir(), 'fix/jx-1865-a'), facts({ current: 'fix/jx-1865-a', branchExists: (b) => b.toLowerCase() === 'fix/jx-1865-a' }), 'fix/JX-1865-a').kind, 'adopt');
assert.match(why(verdict(t3(tmpdir()), facts({ upstream: 'origin/chore/probe-thing' }))), /is published: it tracks origin\/chore\/probe-thing, which is not the round's base; renaming it would orphan/);
assert.deepEqual(verdict(t3(tmpdir())), { kind: 'adopt', path: tmpdir(), from: 'chore/probe-thing', branch: 'fix/x-1-a', resume: false, at: null, notes: [] });
assert.deepEqual(verdict(t3(tmpdir(), null)), { kind: 'adopt', path: tmpdir(), from: 'chore/probe-thing', branch: 'fix/x-1-a', resume: false, at: null, notes: [] }, 'no host branch: Git\'s is the one renamed');
// A remote branch that only shares the name is not this branch's publication (#261): adopted, and said.
const sameNamed = verdict(t3(tmpdir()), facts({ sameName: 'origin/chore/probe-thing' }));
assert.equal(sameNamed.kind, 'adopt');
assert.match(sameNamed.kind === 'adopt' ? sameNamed.notes.join() : '', /origin\/chore\/probe-thing has the same name as this checkout's branch chore\/probe-thing, which does not track it; the rename leaves origin\/chore\/probe-thing as it is/);
// The upstream rule follows the round's actual base (#261: a custom --base was judged against dev only).
assert.equal(upstreamIsBase({ remote: 'origin', merged: 'feature-x' }, 'origin/feature-x', null), true);
assert.equal(upstreamIsBase({ remote: '.', merged: 'feature-x' }, 'feature-x', null), true, 'a local base');
assert.equal(upstreamIsBase({ remote: 'origin', merged: 'dev' }, 'origin/feature-x', null), true, 'a protected branch is never a publication');
assert.equal(upstreamIsBase({ remote: 'origin', merged: 'feature-x' }, 'origin/dev', null), false, 'another branch than the base is');
assert.equal(upstreamIsBase({ remote: 'origin', merged: 'chore/probe-thing' }, 'origin/dev', null), false);
// Verifiably gone: nothing on disk and no registration left (#261: the record's lifetime).
assert.equal(checkoutGone(join(tmpdir(), 'gone-1'), [], () => false), true);
assert.equal(checkoutGone(join(tmpdir(), 'gone-1'), [join(tmpdir(), 'gone-1')], () => false), false, 'still registered with Git');
assert.equal(checkoutGone(join(tmpdir(), 'gone-1'), [], () => true), false, 'still a checkout on disk');
assert.equal(checkoutGone(join(tmpdir(), 'gone-1'), [], (p) => !p.endsWith('.git')), true, 'a folder without .git is residue, not a checkout');
// A reaped record goes only when nothing keeps it (#262 review S2, N1): a registration, a .git, a
// worktree on its branch (a checkout moved with git worktree move), or a file left in its folder.
{
	const gone = { path: join(tmpdir(), 'gone-2'), branch: 'fix/x-2', from: 'chore/host-name' };
	const none = { exists: () => false, fileIn: () => null };
	assert.equal(recordKeptBecause(gone, [{ path: tmpdir(), branch: 'dev' }], none), null);
	assert.match(recordKeptBecause(gone, [{ path: gone.path, branch: null }], none) ?? '', /Git still registers a worktree at/);
	assert.match(recordKeptBecause(gone, [], { ...none, exists: (p) => p.endsWith('.git') }) ?? '', /is still a checkout \(it has a \.git\)/);
	assert.match(recordKeptBecause(gone, [{ path: join(tmpdir(), 'moved-2'), branch: 'fix/x-2' }], none) ?? '', /the worktree at .*moved-2 has fix\/x-2 checked out \(the same checkout moved/);
	assert.match(recordKeptBecause(gone, [{ path: join(tmpdir(), 'moved-2'), branch: 'chore/host-name' }], none) ?? '', /has chore\/host-name checked out/, 'the host\'s original name too');
	assert.match(recordKeptBecause(gone, [], { ...none, fileIn: () => 'precious.txt' }) ?? '', /still holds precious\.txt/);
}
// What `git worktree remove` leaves (folders of skill links) holds no file; a real file is not residue (#262 review N1).
{
	const residue = mkdtempSync(join(tmpdir(), 'wf-residue-'));
	try {
		assert.equal(firstFile(join(residue, 'missing')), null, 'no folder: nothing left');
		mkdirSync(join(residue, '.claude', 'skills'), { recursive: true });
		mkdirSync(join(residue, '.pi'));
		mkdirSync(join(residue, 'target'));
		writeFileSync(join(residue, 'target', 'SKILL.md'), 'linked, not left\n');
		symlinkSync(join(residue, 'target'), join(residue, '.claude', 'skills', 'linked'), 'junction');
		assert.equal(firstFile(join(residue, '.claude')), null, 'folders and links only; a link is not followed');
		writeFileSync(join(residue, '.pi', 'precious.txt'), 'x');
		assert.equal(firstFile(join(residue, '.pi')), join(residue, '.pi', 'precious.txt'));
	} finally { rmSync(residue, { recursive: true, force: true }); }
}
// The sweep never throws: a record it cannot remove is returned with the error's code (#262 review S1).
{
	const common = mkdtempSync(join(tmpdir(), 'wf-records-'));
	try {
		recordHostOwned(join(common, 'gone-a'), { branch: 'fix/x-a', from: 'chore/a', at: '2026-11-28T00:00:00.000Z', reaped: '2026-11-28T01:00:00.000Z' }, common);
		const tried = pruneHostOwned(common, [], () => 'EPERM');
		assert.deepEqual(tried.map(({ record, error }) => [record.branch, error]), [['fix/x-a', 'EPERM']]);
		// Two records for one branch: the unreaped one, whichever readdir lists first (#262 review N3).
		const twin = (path: string, at: string, reaped?: string) => recordHostOwned(join(common, path), { branch: 'fix/x-twin', from: 'chore/twin', at, ...(reaped ? { reaped } : {}) }, common);
		twin('twin-1', '2026-11-28T00:00:00.000Z', '2026-11-28T02:00:00.000Z');
		twin('twin-2', '2026-11-28T03:00:00.000Z');
		assert.match(hostOwnedRecord(common, { path: null, branch: 'fix/x-twin' })?.path ?? '', /twin-2$/);
		twin('twin-1', '2026-11-28T04:00:00.000Z');
		twin('twin-2', '2026-11-28T03:00:00.000Z', '2026-11-28T05:00:00.000Z');
		assert.match(hostOwnedRecord(common, { path: null, branch: 'fix/x-twin' })?.path ?? '', /twin-1$/);
		twin('twin-2', '2026-11-28T03:00:00.000Z');
		assert.match(hostOwnedRecord(common, { path: null, branch: 'fix/x-twin' })?.path ?? '', /twin-1$/, 'then the newest');
		twin('twin-2', '2026-11-28T05:00:00.000Z');
		assert.match(hostOwnedRecord(common, { path: null, branch: 'fix/x-twin' })?.path ?? '', /twin-2$/);
	} finally { rmSync(common, { recursive: true, force: true }); }
}
// A retry after a rename whose next step failed before the state: Git is on the round's branch, the host's name gone.
assert.equal(verdict(t3(tmpdir()), facts({ current: 'fix/x-1-a' })).kind, 'adopt');
assert.match(why(verdict(t3(tmpdir()), facts({ current: 'fix/x-1-a', branchExists: () => true }))), /names branch chore\/probe-thing/);
// A half-done adoption (state with `adopted`, no round folder yet) resumes, its own setup's changes and all.
const half = { adopted: { from: 'chore/probe-thing', branch: 'fix/x-1-a' } };
assert.deepEqual(verdict(t3(tmpdir()), facts({ current: 'fix/x-1-a', round: half, dirty: ['?? bug-reports/x/repro.json'], branchExists: () => true })), { kind: 'adopt', path: tmpdir(), from: 'chore/probe-thing', branch: 'fix/x-1-a', resume: true, at: null, notes: [] });
assert.equal((verdict(t3(tmpdir()), facts({ current: 'fix/x-1-a', round: { adopted: { ...half.adopted, at: '2026-11-28T00:00:00.000Z' } } })) as { at?: string }).at, '2026-11-28T00:00:00.000Z', 'a resume keeps the adoption\'s time');
assert.equal(verdict(t3(tmpdir(), 'fix/x-1-a'), facts({ current: 'fix/x-1-a', round: half })).kind, 'adopt', 'the host may already show the new name');
assert.match(why(verdict(t3(tmpdir(), 'chore/else'), facts({ current: 'fix/x-1-a', round: half }))), /adoption was of chore\/probe-thing/);
assert.match(why(verdict(t3(tmpdir()), facts({ current: 'fix/x-1-a', round: { ...half, folder: 'r/x' } }))), /already a round .*adopted as fix\/x-1-a/, 'a finished adoption is not resumed');
assert.match(why(verdict(t3(tmpdir()), facts({ current: 'fix/x-1-a', round: half }), 'fix/x-9-other')), /already a round/, 'only the same branch resumes');
assert.equal(protectedBranch('dev') && protectedBranch('v1.1') && protectedBranch('main') && protectedBranch('master') && !protectedBranch('fix/v1') && !protectedBranch('dev2'), true);
assert.deepEqual(baseAction({ kind: 'equal', own: 0 }, 'origin/dev', 'chore/a'), { kind: 'none' });
assert.deepEqual(baseAction({ kind: 'behind', own: 0 }, 'origin/dev', 'chore/a'), { kind: 'fast-forward' });
const own = (kind: 'ahead' | 'diverged') => { const a = baseAction({ kind, own: 2 }, 'origin/dev', 'chore/a'); return a.kind === 'refused' ? a.why : ''; };
assert.match(own('ahead'), /2 commit\(s\) of its own that origin\/dev does not have; --here adopts only a checkout with none.*git branch chore\/a-own-work HEAD && git reset --hard origin\/dev.*git cherry-pick origin\/dev\.\.chore\/a-own-work/);
assert.match(own('diverged'), /lacks part of the base.*git reset --hard origin\/dev/);
// Plain wf new adopts the session's own fresh host checkout (2026-12-06), and nothing else.
assert.equal(adoptsOwnCheckout(null, facts(), 'fix/x-2'), false);
assert.equal(adoptsOwnCheckout(t3(tmpdir(), 'b', false), facts(), 'fix/x-2'), false, 'the project root still cuts new worktrees');
assert.equal(adoptsOwnCheckout(t3(WF_ROOT), facts(), 'fix/x-2'), false, 'elsewhere than the bound checkout: unchanged');
assert.equal(adoptsOwnCheckout(t3(tmpdir()), null, 'fix/x-2'), false, 'outside Git: creation reports it');
assert.equal(adoptsOwnCheckout(t3(tmpdir()), facts(), 'fix/x-2'), true, 'a fresh own checkout is adopted');
assert.equal(adoptsOwnCheckout(t3(tmpdir()), facts({ current: 'fix/x-1-a', round: { adopted: { from: 'chore/probe-thing', branch: 'fix/x-1-a' } }, branchExists: () => true }), 'fix/x-1-a'), true, 'a half-done adoption resumes');
assert.equal(adoptsOwnCheckout(t3(tmpdir()), facts({ round: { folder: 'r/x' } }), 'fix/x-2'), false, 'a session bound to a wf round (the existing-worktree fallback) cuts sibling rounds');
assert.equal(adoptsOwnCheckout(t3(tmpdir()), facts({ ownCommits: 3 }), 'fix/x-2'), false, 'a checkout with work of its own is not adopted');
assert.equal(adoptsOwnCheckout(t3(tmpdir()), facts({ ownCommits: null }), 'fix/x-2'), false);
assert.equal(adoptsOwnCheckout(t3(tmpdir()), facts({ dirty: [' M a'] }), 'fix/x-2'), false);
assert.equal(adoptsOwnCheckout(t3(tmpdir()), facts({ upstream: 'origin/chore/probe-thing' }), 'fix/x-2'), false);
assert.equal(adoptsOwnCheckout(t3(tmpdir(), 'main'), facts({ current: 'main' }), 'fix/x-2'), false);
// A machine's plan that ignores checkout: 'keep' is refused before any step runs. Judged by what each
// step removes, by path, never by the command's name (#261: wt.exe, rmdir and a path-qualified wt got past).
const checkout = join(tmpdir(), 't3-zzzz');
const release: RemovalStep[] = [{ label: 'stop owned servers', removes: [], run: () => undefined }, { label: 'portless prune', cmd: 'portless', args: ['prune'], removes: [] }, { label: 'drop database', cmd: 'uv', args: ['run'], removes: [] }];
assert.equal(hostOwnedPlanGap(release, checkout), null);
assert.equal(hostOwnedPlanGap([...release, { label: 'clear a cache elsewhere', rm: join(tmpdir(), 'other-cache') }], checkout), null);
assert.equal(hostOwnedPlanGap([...release, { label: 'close browsers', removes: [join(checkout, '.verify', 'auth')], run: () => undefined }], checkout), null, 'the round\'s own files inside the checkout may go');
assert.equal(hostOwnedPlanGap([...release, { label: 'rm inside', rm: join(checkout, 'node_modules') }], checkout), null);
for (const step of [
	{ label: 'rm -rf worktree', rm: checkout },
	{ label: 'rm parent', rm: tmpdir() },
	{ label: 'rm by another spelling', rm: `${checkout}${process.platform === 'win32' ? '\\' : '/'}.` },
	{ label: 'wt.exe remove', cmd: 'C:/tools/wt.exe', args: ['remove', 'fix/x'], removes: [checkout] },
	{ label: 'rmdir', cmd: 'cmd', args: ['/c', 'rmdir', '/s', '/q', tmpdir()], removes: [tmpdir()] },
	{ label: 'pwsh Remove-Item', cmd: 'pwsh', args: ['-c', 'Remove-Item -Recurse'], removes: [join(checkout, '..')] },
] as RemovalStep[]) {
	assert.match(hostOwnedPlanGap([...release, step], checkout) ?? '', new RegExp(`step "${step.label}" \\(.*\\), which removes .*the checkout or a folder that holds it.*must honour checkout: 'keep'`), step.label);
}
// A step that does not declare its removals is refused, whatever its command: `wt remove <branch>` names
// no path, `rm -rf .` runs from reap's folder, an in-process step shows nothing.
for (const step of [
	{ label: 'wt remove', cmd: 'wt', args: ['remove', 'x'] },
	{ label: 'rm -rf .', cmd: 'rm', args: ['-rf', '.'] },
	{ label: 'git worktree prune', cmd: 'git', args: ['worktree', 'prune'] },
	{ label: 'in-process', run: () => undefined },
] as RemovalStep[]) {
	assert.match(hostOwnedPlanGap([...release, step], checkout) ?? '', new RegExp(`step "${step.label}" .*does not declare what it removes.*must honour checkout: 'keep'`), step.label);
}
// Another spelling of the same folder: through a junction, live or gone (#262 review N2: a gone
// checkout had only its spelling), and in other letter case on Windows.
{
	const spelled = mkdtempSync(join(tmpdir(), 'wf-spelling-'));
	try {
		const real = join(spelled, 'real');
		const via = join(spelled, 'via');
		mkdirSync(join(real, 'live'), { recursive: true });
		symlinkSync(real, via, 'junction');
		const removes = (target: string): RemovalStep[] => [...release, { label: 'clear', cmd: 'x', args: [], removes: [target] }];
		for (const leaf of ['live', 'gone']) {
			assert.match(hostOwnedPlanGap(removes(real), join(via, leaf)) ?? '', /which removes .*the checkout or a folder that holds it/, `the real parent of a ${leaf} checkout spelled through a junction`);
			assert.match(hostOwnedPlanGap(removes(via), join(real, leaf)) ?? '', /which removes .*the checkout or a folder that holds it/, `the junction over a ${leaf} checkout's real parent`);
		}
		if (process.platform === 'win32') {
			assert.match(hostOwnedPlanGap(removes(join(real, 'gone')), join(real, 'GONE')) ?? '', /which removes/, 'a gone checkout in other letter case');
			assert.match(hostOwnedPlanGap(removes(real.toUpperCase()), join(real, 'live')) ?? '', /which removes/, 'a parent in other letter case');
		}
	} finally { rmSync(spelled, { recursive: true, force: true }); }
}

// ── the real command ─────────────────────────────────────────────────────────
const root = mkdtempSync(join(tmpdir(), 'wf-adopt-'));
const origin = join(root, 'origin.git');
const clone = join(root, 'clone');
const peer = join(root, 'peer');
const home = join(root, 'home');
const hosted = join(root, 'host-worktrees');
const record = join(root, 'record');
const url = (path: string) => JSON.stringify(pathToFileURL(join(WF_ROOT, path)).href);
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
// A checkout made the way T3 makes one: a new branch it named, cut from the clone's (stale) local dev.
const hostCheckout = (name: string, branch: string, from = 'dev') => {
	const path = join(hosted, name);
	git(clone, 'worktree', 'add', '-q', '-b', branch, path, from);
	return path;
};
// `thread`: the session is a T3 subagent with this thread id (its round's lines key on it, #275 review 5).
// `cut`: the fixture's createWorktree cuts a real worktree (git worktree add) instead of stopping there.
type Options = { setupFails?: boolean; failStep?: boolean; force?: boolean; ignoresKeep?: boolean; thread?: string; cut?: boolean };
// T3 credentials are stripped: the binding is the fixture's, never this session's real one.
const hermetic = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('T3_')));
function cli(cwd: string, argv: string[], binding: SessionWorkspace | null, { setupFails = false, failStep = false, force = true, ignoresKeep = false, thread, cut = false }: Options = {}) {
	rmSync(record, { force: true });
	const source = `import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { run } from ${url('src/run.ts')};
import { t3SubagentRound } from ${url('src/plugin/t3-round.ts')};
const record = (line) => appendFileSync(${JSON.stringify(record)}, JSON.stringify(line) + '\\n');
await run(${JSON.stringify(argv)}, {
 sessionWorkspace: () => Promise.resolve(${JSON.stringify(binding)}),
 setupCheckout: ({ path, branch, port }) => { record({ setup: { path, branch, port } }); if (${setupFails}) throw new Error('fixture: setup failed'); },
 createWorktree: ({ branch, base, path }) => { record({ create: branch }); if (!${cut}) throw new Error('fixture: no worktree is cut here'); execFileSync('git', ['worktree', 'add', '-q', '-b', branch, path, base], { stdio: 'pipe' }); return { path, branch }; },
 removalPlan: (o) => [
  { label: 'stop owned servers', removes: [], run: () => record({ plan: o }) },
  { label: 'drop database', removes: [], run: () => { if (${failStep} && !existsSync(${JSON.stringify(join(root, 'failed-once'))})) { writeFileSync(${JSON.stringify(join(root, 'failed-once'))}, ''); throw new Error('fixture: database busy'); } record({ dropped: o.slug }); } },
  ...(${ignoresKeep} ? [{ label: 'rm -rf worktree', rm: o.path }] : []),
 ],
 commands: { probe: () => console.log('COMMAND_REACHED') },
 ...(${JSON.stringify(thread ?? null)} ? { subagentRound: t3SubagentRound({ T3CODE_THREAD_ID: ${JSON.stringify(thread ?? '')} }) } : {}),
});`;
	const env = { ...hermetic, HOME: home, USERPROFILE: home, WF_FORCE_REAP: force ? '1' : '0' };
	const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], { cwd, env, encoding: 'utf8', timeout: 120_000 });
	assert.ifError(result.error);
	const lines = existsSync(record) ? readFileSync(record, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>) : [];
	return { ...result, out: `${result.stdout}\n${result.stderr}`, lines };
}
const state = (path: string) => JSON.parse(readFileSync(join(path, '.wf/state.json'), 'utf8'));
const branchOf = (path: string) => git(path, 'branch', '--show-current');
const unchanged = (path: string, branch: string, head: string) => {
	assert.equal(branchOf(path), branch);
	assert.equal(git(path, 'rev-parse', 'HEAD'), head);
	assert.equal(existsSync(join(path, '.wf/state.json')), false);
};
const refused = (result: ReturnType<typeof cli>, pattern: RegExp) => {
	assert.notEqual(result.status, 0, result.out);
	assert.match(result.stderr, pattern);
	assert.equal(result.lines.length, 0, 'no setup, creation or removal step ran');
};
// Plain wf new reached worktree creation, adopting nothing (the fixture's, which records and stops).
const reachedCreation = (result: ReturnType<typeof cli>, branch: string) => {
	assert.doesNotMatch(result.stdout, /adopting this checkout/, result.out);
	assert.deepEqual(result.lines, [{ create: branch }], result.out);
};
// The same path spelled with other letter case: Windows paths compare case-insensitively.
const caseVariant = (path: string) => path.replace(/^[a-z]:/i, (d) => (d === d.toUpperCase() ? d.toLowerCase() : d.toUpperCase())).replace('host-worktrees', 'HOST-Worktrees');
const round = 'fix/x-1-adopt';
const adopt = ['new', round, '--here', '--class', 'A'];
try {
	mkdirSync(home);
	execFileSync('git', ['init', '-q', '--bare', '-b', 'dev', origin]);
	execFileSync('git', ['clone', '-q', origin, peer], { stdio: 'ignore' });
	mkdirSync(dirname(join(peer, contractPaths)), { recursive: true });
	writeFileSync(join(peer, contractPaths), '# no contracts in this fixture\n');
	git(peer, 'add', '-A'); git(peer, 'commit', '-qm', 'base'); git(peer, 'push', '-q', 'origin', 'HEAD:dev');
	execFileSync('git', ['clone', '-q', '-b', 'dev', origin, clone]);
	// The base moves on after the clone took its dev: the host cuts from the stale local dev.
	writeFileSync(join(peer, 'later.txt'), 'later\n');
	git(peer, 'add', '-A'); git(peer, 'commit', '-qm', 'later on origin/dev'); git(peer, 'push', '-q', 'origin', 'HEAD:dev');
	const fresh = hostCheckout('t3-aaaa', 'chore/probe-thing');
	const staleHead = git(fresh, 'rev-parse', 'HEAD');

	// Every refusal comes before any fetch, rename, setup or state.
	refused(cli(fresh, adopt, null), /--here: nothing changed — .*no native session binding/);
	refused(cli(fresh, adopt, { kind: 'unavailable', why: 'PRIVATE_DETAILS' }), /workspace unavailable/);
	refused(cli(fresh, adopt, t3(clone, 'dev', false)), /bound to the project root/);
	refused(cli(fresh, adopt, t3(clone)), /the shell is in .* but this session is bound to/);
	refused(cli(clone, adopt, t3(clone, 'dev')), /main checkout/);
	refused(cli(fresh, adopt, t3(fresh, 'chore/renamed-elsewhere')), /names branch chore\/renamed-elsewhere/);
	writeFileSync(join(fresh, 'scratch.txt'), 'x');
	refused(cli(fresh, adopt, t3(fresh)), /uncommitted changes \(\?\? scratch\.txt\)/);
	rmSync(join(fresh, 'scratch.txt'));
	refused(cli(fresh, ['new', '@{-1}', '--here', '--class', 'A'], t3(fresh)), /@\{-1\} is not a valid branch name/);
	unchanged(fresh, 'chore/probe-thing', staleHead);
	const detached = join(hosted, 't3-dddd');
	git(clone, 'worktree', 'add', '-q', '--detach', detached, 'dev');
	refused(cli(detached, adopt, t3(detached, null)), /HEAD is detached/);
	const onMain = hostCheckout('t3-mmmm', 'main');
	refused(cli(onMain, adopt, t3(onMain, 'main')), /on main, a base or deploy branch/);
	unchanged(onMain, 'main', staleHead);
	// A branch published with an upstream of its own: renaming it would orphan the remote branch.
	const published = hostCheckout('t3-pppp', 'feat/published');
	git(published, 'push', '-q', '-u', 'origin', 'feat/published');
	refused(cli(published, ['new', 'fix/x-6-pub', '--here', '--class', 'A'], t3(published, 'feat/published')), /feat\/published is published: it tracks origin\/feat\/published, which is not the round's base/);
	unchanged(published, 'feat/published', staleHead);

	// Plain wf new from the session's own fresh host checkout adopts it, as --here does (2026-12-06:
	// it was refused, asking for --here), and says so once.
	const plainHost = hostCheckout('t3-plain', 'chore/plain-thing');
	const subagentThread = 'thread:delegated-task:command%3Amcp%3Afixture%3Adelegate-task%3Around';
	const plain = cli(plainHost, ['new', 'fix/x-2-plain', '--class', 'A'], t3(plainHost, 'chore/plain-thing'), { thread: subagentThread });
	assert.equal(plain.status, 0, plain.out);
	assert.equal(plain.stdout.match(/adopting this checkout, as with --here/g)?.length, 1, plain.out);
	assert.match(plain.stdout, /renamed branch chore\/plain-thing → fix\/x-2-plain/);
	assert.match(plain.stdout, /checkout adopted/);
	assert.equal(branchOf(plainHost), 'fix/x-2-plain');
	assert.equal(state(plainHost).adopted.from, 'chore/plain-thing');
	// A T3 subagent that adopts its own checkout is the thread that runs the round (#275 review, 5).
	assert.equal(state(plainHost).round_thread, subagentThread);
	assert.equal(state(plainHost).t3, true);
	// Live smoke 4: wf new prints the state it ends with, once: round_thread and t3 included.
	const printed = plain.stdout.split(/\r?\n/).filter((l) => l.startsWith('{"'));
	assert.equal(printed.length, 1, plain.stdout);
	assert.deepEqual([JSON.parse(printed[0]).round_thread, JSON.parse(printed[0]).t3], [subagentThread, true]);
	assert.ok(!plain.lines.some((l) => l.create), 'no worktree cut');
	assert.equal(existsSync(join(clone, '.claude', 'worktrees')), false, 'no worktree cut');
	// A checkout with uncommitted changes is work of its own (it may orchestrate rounds elsewhere): plain
	// wf new cuts a worktree as before, and leaves it alone.
	writeFileSync(join(fresh, 'scratch.txt'), 'x');
	reachedCreation(cli(fresh, ['new', 'fix/x-2-dirty', '--class', 'A'], t3(fresh)), 'fix/x-2-dirty');
	// #275 re-review L2: a subagent's wf new that cuts a worktree instead of adopting its own checkout does
	// not run the round from that thread, so it records no round thread there.
	const cutBy = cli(fresh, ['new', 'fix/x-2-subcut', '--class', 'A'], t3(fresh), { thread: 'thread:delegated-task:command%3Amcp%3Afixture%3Adelegate-task%3Acoordinator', cut: true });
	assert.equal(cutBy.status, 0, cutBy.out);
	assert.doesNotMatch(cutBy.stdout, /adopting this checkout/, cutBy.out);
	const cutPath = git(fresh, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)).find((p) => existsSync(join(p, '.wf/state.json')) && JSON.parse(readFileSync(join(p, '.wf/state.json'), 'utf8')).round === 'fix/x-2-subcut');
	assert.ok(cutPath, cutBy.out);
	assert.equal(state(cutPath).round_thread, undefined, 'no round thread for a worktree the subagent cut');
	assert.equal(state(cutPath).t3, true, 'but it is a T3 round: its approvals follow the T3 rules whatever a later environment says (#275 re-review 2, M3)');
	assert.equal(existsSync(join(fresh, '.wf/state.json')), false, 'nor in the subagent\'s own checkout');
	git(fresh, 'worktree', 'remove', '--force', cutPath);
	git(fresh, 'branch', '-D', 'fix/x-2-subcut');
	rmSync(join(clone, '.claude', 'worktrees'), { recursive: true, force: true });
	rmSync(join(fresh, 'scratch.txt'));
	// The override cuts one on purpose (#261), and cannot be combined with --here.
	reachedCreation(cli(fresh, ['new', 'fix/x-2-cut', '--class', 'A', '--new-worktree'], t3(fresh)), 'fix/x-2-cut');
	refused(cli(fresh, ['new', 'fix/x-2-cut', '--class', 'A', '--here', '--new-worktree'], t3(fresh)), /--here adopts this checkout and --new-worktree cuts another; choose one/);
	unchanged(fresh, 'chore/probe-thing', staleHead);

	// A checkout with commits of its own on the stale base (diverged): refused with the commands, nothing renamed.
	const diverged = hostCheckout('t3-bbbb', 'chore/own-work');
	writeFileSync(join(diverged, 'own.txt'), 'own\n');
	git(diverged, 'add', '-A'); git(diverged, 'commit', '-qm', 'own work');
	const divergedHead = git(diverged, 'rev-parse', 'HEAD');
	const rebase = cli(diverged, ['new', 'fix/x-3-own', '--here', '--class', 'A'], t3(diverged, 'chore/own-work'));
	refused(rebase, /1 commit\(s\) of its own that origin\/dev does not have \(and it lacks part of the base\).*git branch chore\/own-work-own-work HEAD && git reset --hard origin\/dev/);
	unchanged(diverged, 'chore/own-work', divergedHead);
	refused(cli(fresh, ['new', 'chore/own-work', '--here', '--class', 'A'], t3(fresh)), /branch chore\/own-work already exists/);
	// A user's checkout with work of its own may still cut a round elsewhere (it is not told to adopt).
	reachedCreation(cli(diverged, ['new', 'fix/x-7-elsewhere', '--class', 'A'], t3(diverged, 'chore/own-work')), 'fix/x-7-elsewhere');

	// Remote branches a host checkout may meet: a custom base, and a branch that only shares a name.
	git(peer, 'push', '-q', 'origin', 'HEAD:refs/heads/feature-x');
	git(peer, 'push', '-q', 'origin', 'HEAD~1:refs/heads/chore/taken');
	// Clean and ahead of the fetched base (PR #260 review: adopted silently): refused the same way. Cut
	// from origin/dev, so Git also set origin/dev as its upstream: tracking the base is not "published".
	git(clone, 'fetch', '-q', 'origin');
	const ahead = hostCheckout('t3-hhhh', 'chore/ahead', 'origin/dev');
	writeFileSync(join(ahead, 'ahead.txt'), 'ahead\n');
	git(ahead, 'add', '-A'); git(ahead, 'commit', '-qm', 'ahead of the base');
	const aheadHead = git(ahead, 'rev-parse', 'HEAD');
	const aheadResult = cli(ahead, ['new', 'fix/x-9-ahead', '--here', '--class', 'A'], t3(ahead, 'chore/ahead'));
	refused(aheadResult, /1 commit\(s\) of its own that origin\/dev does not have; --here adopts only a checkout with none.*git reset --hard origin\/dev/);
	unchanged(ahead, 'chore/ahead', aheadHead);

	// An ignored file where the base adds one: Git's fast-forward would overwrite it with exit 0
	// (measured, #261). Refused with the path before anything changes.
	const exclude = join(git(clone, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'info', 'exclude');
	const excludeBefore = existsSync(exclude) ? readFileSync(exclude, 'utf8') : null;
	const shadowed = hostCheckout('t3-iiii', 'chore/ignored-collision');
	const shadowedHead = git(shadowed, 'rev-parse', 'HEAD');
	mkdirSync(dirname(exclude), { recursive: true });
	writeFileSync(exclude, `${excludeBefore ?? ''}\nlater.txt\n`);
	writeFileSync(join(shadowed, 'later.txt'), 'precious, ignored\n');
	refused(cli(shadowed, ['new', 'fix/x-12-ignored', '--here', '--class', 'A'], t3(shadowed, 'chore/ignored-collision')), /origin\/dev adds 1 path\(s\) that exist here as ignored files or folders, which the fast-forward would overwrite without a word: later\.txt\. Move or delete them, then rerun/);
	unchanged(shadowed, 'chore/ignored-collision', shadowedHead);
	assert.equal(readFileSync(join(shadowed, 'later.txt'), 'utf8'), 'precious, ignored\n');
	if (excludeBefore === null) rmSync(exclude); else writeFileSync(exclude, excludeBefore);

	// A custom --base: an upstream that is that base is where the checkout was cut from, not a
	// publication (#261: judged against dev only, and refused as published).
	const onFeature = hostCheckout('t3-ffff', 'chore/feature-thing', 'origin/feature-x');
	assert.equal(git(onFeature, 'config', '--get', 'branch.chore/feature-thing.merge'), 'refs/heads/feature-x', 'git set the base as its upstream');
	const featureAdopted = cli(onFeature, ['new', 'fix/x-10-feature', '--here', '--class', 'A', '--base', 'origin/feature-x'], t3(onFeature, 'chore/feature-thing'));
	assert.equal(featureAdopted.status, 0, featureAdopted.out);
	assert.equal(branchOf(onFeature), 'fix/x-10-feature');
	assert.equal(spawnSync('git', ['-C', onFeature, 'config', '--get', 'branch.fix/x-10-feature.merge']).status, 1, 'no upstream left after the rename');
	// A remote branch that shares the name but is not tracked: adopted, and said; the remote branch stays.
	const taken = hostCheckout('t3-tttt', 'chore/taken');
	const takenRemote = git(clone, 'rev-parse', 'origin/chore/taken');
	const takenAdopted = cli(taken, ['new', 'fix/x-13-taken', '--here', '--class', 'A'], t3(taken, 'chore/taken'));
	assert.equal(takenAdopted.status, 0, takenAdopted.out);
	assert.match(takenAdopted.stdout, /origin\/chore\/taken has the same name as this checkout's branch chore\/taken, which does not track it; the rename leaves origin\/chore\/taken as it is/);
	assert.equal(git(clone, 'rev-parse', 'origin/chore/taken'), takenRemote);

	// Adoption: fetched, fast-forwarded, renamed, set up, classified and recorded, in this checkout. On
	// Windows the binding spells the path with other letter case, as hosts do (c:/users vs C:/Users).
	const binding = process.platform === 'win32' ? caseVariant(fresh) : fresh;
	const adopted = cli(fresh, adopt, t3(binding));
	assert.equal(adopted.status, 0, adopted.out);
	assert.match(adopted.stdout, /fast-forwarded this checkout to origin\/dev/);
	assert.match(adopted.stdout, /renamed branch chore\/probe-thing → fix\/x-1-adopt/);
	assert.match(adopted.stdout, /checkout adopted/);
	assert.match(adopted.stdout, /already bound here: run wf next/);
	assert.doesNotMatch(adopted.stdout, /existing_worktree|BIND_EXISTING/);
	assert.equal(branchOf(fresh), round);
	assert.equal(state(fresh).round_thread, undefined, 'a session that is not a T3 subagent records no round thread');
	assert.equal(state(fresh).t3, undefined, 'nor a T3 marker');
	assert.equal(git(fresh, 'rev-parse', 'HEAD'), git(clone, 'rev-parse', 'origin/dev'));
	const saved = state(fresh);
	assert.equal(saved.round, round);
	assert.equal(saved.step, 'classify');
	assert.equal(saved.class, 'A');
	assert.equal(saved.base, 'origin/dev');
	assert.equal(saved.adopted.from, 'chore/probe-thing');
	assert.equal(saved.adopted.branch, round);
	assert.ok(existsSync(join(fresh, saved.folder)), saved.folder);
	assert.equal(saved.folder.endsWith(slugForBranch(round)), true);
	assert.ok(existsSync(join(fresh, '.wf/.gitignore')));
	const setup = adopted.lines.find((l) => l.setup)?.setup as { branch: string; port: number; path: string };
	assert.equal(setup.branch, round, 'setup sees the round branch: ports, hostnames and database follow it');
	assert.equal(typeof setup.port, 'number');
	assert.equal(existsSync(join(clone, '.claude', 'worktrees')), false, 'no second checkout');
	assert.doesNotMatch(execFileSync('git', ['-C', fresh, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }), /\.wf\//, 'round metadata is ignored');
	const common = git(clone, 'rev-parse', '--path-format=absolute', '--git-common-dir');
	const records = join(common, 'wf-host-owned');
	const recordOf = (path: string) => readdirSync(records).map((name) => ({ file: join(records, name), ...JSON.parse(readFileSync(join(records, name), 'utf8')) })).find((r) => sameCheckout(r.path, path));
	const hostRecord = recordOf(fresh);
	assert.equal(hostRecord?.branch, round, 'the host-owned record lives in the common Git directory, outside the checkout');
	assert.equal(hostRecord?.at, saved.adopted.at, 'the record and the state agree on when the adoption began');
	// A removal journal that names the host's checkout is refused, naming the journal and the record.
	const journal = join(common, `wf-reap-${createHash('sha256').update(round).digest('hex')}.json`);
	writeFileSync(journal, JSON.stringify({ branch: round, path: fresh, token: 'fixture', directory: null, next: 0, merged: false }));
	const journaled = cli(clone, ['reap', round], null);
	refused(journaled, /nothing removed — the removal journal .*wf-reap-[0-9a-f]+\.json for fix\/x-1-adopt names .*recorded in .*wf-host-owned.*\.json\).*Remove that journal/);
	assert.ok(existsSync(join(fresh, '.wf/state.json')), 'nothing of the round was touched');
	rmSync(journal);
	refused(cli(fresh, adopt, t3(fresh, round)), /already a round.*wf next/);
	// The adopted round is now a round the session belongs to: plain wf new cuts a sibling round (the fallback route).
	reachedCreation(cli(fresh, ['new', 'fix/x-5-sibling', '--class', 'A'], t3(fresh, 'chore/probe-thing')), 'fix/x-5-sibling');

	// T3 keeps the old branch name; that stale name is accepted at this path only, by every gate.
	assert.match(cli(fresh, ['probe'], t3(fresh, 'chore/probe-thing')).stdout, /COMMAND_REACHED/);
	assert.match(cli(fresh, ['probe'], t3(fresh, round)).stdout, /COMMAND_REACHED/);
	if (process.platform === 'win32') assert.match(cli(fresh, ['probe'], t3(caseVariant(fresh), 'chore/probe-thing')).stdout, /COMMAND_REACHED/);
	refused(cli(fresh, ['probe'], t3(fresh, 'chore/something-else')), /native session branch does not match/);
	refused(cli(fresh, ['probe'], t3(fresh, 'chore/probe-thing', false)), /native session branch does not match/);
	const elsewhere = cli(fresh, ['probe'], t3(diverged, 'chore/own-work'));
	refused(elsewhere, /does not match the round workspace/);
	assert.match(elsewhere.stderr, /own host checkout .*wf new <branch> --class .*adopts this checkout \(as --here\)/);
	const fromRoot = cli(fresh, ['probe'], t3(clone, 'dev', false));
	refused(fromRoot, /does not match the round workspace/);
	assert.match(fromRoot.stderr, /delegate_task with isolation "worktree".*wf new <branch>, which adopts that checkout/);
	// wf agree and wf review check their named round themselves (PR #260 review: both refused every adopted round).
	const agree = cli(fresh, ['agree', round], t3(fresh, 'chore/probe-thing'));
	assert.equal(agree.status, 2, agree.out);
	assert.doesNotMatch(agree.stderr, /native session/);
	assert.match(agree.stderr, /TICKET\.md yet — the working session writes it/, 'agree got past the binding to the agreement');
	const review = cli(fresh, ['review', round, '--base', 'origin/dev'], t3(fresh, 'chore/probe-thing'));
	assert.equal(review.status, 2, review.out);
	assert.doesNotMatch(review.stderr, /native session/);
	assert.match(review.stderr, /the final review covers the round base and takes no --base/, 'review got past the binding to its arguments');
	for (const command of ['agree', 'review']) {
		assert.match(cli(fresh, [command, round], t3(fresh, 'chore/something-else')).stderr, /native session branch does not match/);
		assert.match(cli(fresh, [command, round], t3(diverged, 'chore/own-work')).stderr, /does not match the round workspace/);
	}

	// A setup that fails after the rename leaves a half-adopted checkout: state names the adoption, no
	// round folder yet. The binding check already accepts it, and rerunning the command resumes it.
	const retried = hostCheckout('t3-cccc', 'chore/retry-thing');
	const failed = cli(retried, ['new', 'fix/x-4-retry', '--here', '--class', 'A'], t3(retried, 'chore/retry-thing'), { setupFails: true });
	assert.notEqual(failed.status, 0, failed.out);
	assert.match(failed.stderr, /setup failed/);
	assert.equal(branchOf(retried), 'fix/x-4-retry');
	assert.equal(state(retried).adopted.from, 'chore/retry-thing', 'adoption is recorded before setup');
	assert.equal(state(retried).folder, undefined);
	assert.match(cli(retried, ['probe'], t3(retried, 'chore/retry-thing')).stdout, /COMMAND_REACHED/);
	const firstAt = state(retried).adopted.at;
	const again = cli(retried, ['new', 'fix/x-4-retry', '--here', '--class', 'A'], t3(retried, 'chore/retry-thing'));
	assert.equal(again.status, 0, again.out);
	assert.match(again.stdout, /resuming the adoption of this checkout as fix\/x-4-retry/);
	assert.equal(state(retried).adopted.from, 'chore/retry-thing');
	assert.equal(state(retried).adopted.at, firstAt, 'the resumed adoption keeps its record');
	assert.equal(recordOf(retried)?.at, firstAt, 'and the host-owned record keeps the same time (#261: a resume wrote a new one)');
	assert.ok(state(retried).folder);
	refused(cli(retried, ['new', 'fix/x-4-retry', '--here', '--class', 'A'], t3(retried, 'chore/retry-thing')), /already a round/);

	// Reap, from the bound session itself: dry by default, then the project's resources and .wf/ go;
	// the checkout, its branch and the host's binding stay.
	const dry = cli(fresh, ['reap', round], t3(fresh), { force: false });
	assert.equal(dry.status, 0, dry.out);
	assert.match(dry.stdout, /would: archive the round record .*keep the checkout and branch fix\/x-1-adopt/);
	assert.equal(dry.lines.length, 0);
	assert.ok(existsSync(join(fresh, '.wf/state.json')));
	// A machine whose plan ignores checkout: 'keep' is refused before any step.
	refused(cli(fresh, ['reap', round], t3(fresh), { ignoresKeep: true }), /step "rm -rf worktree".*must honour checkout: 'keep'/);
	assert.ok(existsSync(join(fresh, '.wf/state.json')));
	const broken = cli(fresh, ['reap', round], t3(fresh), { failStep: true });
	assert.notEqual(broken.status, 0, broken.out);
	assert.match(broken.stderr, /incomplete at "drop database".*run wf reap fix\/x-1-adopt again/);
	assert.ok(existsSync(join(fresh, '.wf/state.json')), 'the round record stays until every step is done');
	// Live smoke 4: with no branch, wf reap inside an adopted round reaps that round.
	const reaped = cli(fresh, ['reap'], t3(fresh), { failStep: true });
	assert.equal(reaped.status, 0, reaped.out);
	const plan = reaped.lines.find((l) => l.plan)?.plan as { checkout?: string; path: string; slug: string };
	assert.equal(plan.checkout, 'keep', 'the machine is asked for a plan that keeps the checkout');
	assert.ok(reaped.lines.some((l) => l.dropped === slugForBranch(round)));
	assert.equal(existsSync(join(fresh, '.wf')), false);
	assert.ok(existsSync(join(fresh, contractPaths)), 'the checkout stays');
	assert.equal(branchOf(fresh), round, 'the branch stays');
	assert.match(reaped.stdout, /checkout .* kept — the session host created it/);
	assert.match(reaped.stdout, /kept copy: .* archived by an earlier reap of this round/, 'a retried reap names the earlier archive, not "none"');
	// #275 live smoke 2, note 4: why the branch stays, and the one command that deletes it.
	const branchLine = reaped.stdout.split(/\r?\n/).find((l) => l.startsWith('local branch fix/x-1-adopt:')) ?? '';
	assert.match(branchLine, /^local branch fix\/x-1-adopt: not deleted — wf new renamed the session host's branch to it, and git will not delete a branch checked out in the host's checkout .*\. To delete it now \(the round was reaped unfinished: its commits go with the branch; the checkout is done\): git -C ".*" switch --detach && git -C ".*" branch -D fix\/x-1-adopt$/, reaped.stdout);
	assert.equal(spawnSync('git', ['-C', clone, 'branch', '-D', round], { encoding: 'utf8' }).status !== 0, true, 'git refuses it while the host has it checked out');
	// Live smoke 3, note 1: the words follow the round's state; a merged round's line says the PR is merged.
	assert.match(adoptedBranchLine('fix/m', 'C:\\h\\c', true), /^local branch fix\/m: not deleted — .* checkout C:\/h\/c\. To delete it now \(the PR is merged; the checkout is done\): git -C "C:\/h\/c" switch --detach && git -C "C:\/h\/c" branch -D fix\/m$/);
	const archive = join(home, '.cache', 'wf-reaped', slugForBranch(round));
	assert.equal(JSON.parse(readFileSync(join(archive, '.wf/state.json'), 'utf8')).adopted.from, 'chore/probe-thing');
	const ledger = readFileSync(join(home, '.cache', 'wf-reaped', 'ROUNDS.md'), 'utf8').split('\n').filter((l) => l.startsWith('- '));
	assert.equal(ledger.length, 1, `one friction line across the failed and the retried reap: ${ledger.join(' | ')}`);
	// The reap marks the record released; it stays while the checkout exists.
	assert.ok(recordOf(fresh)?.reaped, 'the record is marked reaped');
	// A second reap, forced, from another session (the parent, bound to the project root) and from a
	// terminal: .wf/ is gone, and the record in the common Git directory still keeps the checkout.
	for (const [cwd, second] of [[clone, t3(clone, 'dev', false)], [clone, null], [fresh, t3(fresh)]] as const) {
		const repeat = cli(cwd, ['reap', round], second);
		refused(repeat, /nothing removed — .* is the session host's checkout \(adopted as fix\/x-1-adopt by wf new --here; recorded in .*wf-host-owned[\\/][0-9a-f]+\.json\).*already reaped .*the record goes by itself once the host has removed the checkout/);
		assert.ok(existsSync(join(fresh, contractPaths)), 'the checkout survives a repeat reap');
		assert.equal(branchOf(fresh), round);
	}
	refused(cli(clone, ['reap', round], null, { force: false }), /already reaped/);

	// The host removed an adopted checkout (and its branch) before wf reaped it: the stack and the
	// project's resources are still released, with the project's tools run from a surviving checkout.
	git(clone, 'worktree', 'remove', '--force', retried);
	git(clone, 'branch', '-D', 'fix/x-4-retry');
	const orphanRecord = recordOf(retried)?.file as string;
	const orphanDry = cli(clone, ['reap', 'fix/x-4-retry'], t3(clone, 'dev', false), { force: false });
	assert.equal(orphanDry.status, 0, orphanDry.out);
	assert.match(orphanDry.stdout, /already removed .*would: drop database/s);
	assert.equal(orphanDry.lines.length, 0);
	// The orphan path is guarded like the live one: a plan that removes the gone checkout's path is refused.
	refused(cli(clone, ['reap', 'fix/x-4-retry'], t3(clone, 'dev', false), { ignoresKeep: true }), /step "rm -rf worktree" .*which removes .*t3-cccc.*must honour checkout: 'keep'/);
	assert.ok(existsSync(orphanRecord), 'a refused orphan reap keeps the record');
	const orphan = cli(clone, ['reap', 'fix/x-4-retry'], t3(clone, 'dev', false));
	assert.equal(orphan.status, 0, orphan.out);
	const orphanPlan = orphan.lines.find((l) => l.plan)?.plan as { checkout?: string; tools?: string; path: string };
	assert.equal(orphanPlan.checkout, 'keep');
	assert.ok(orphanPlan.tools && sameCheckout(orphanPlan.tools, clone), `teardown tools from the clone: ${orphanPlan.tools}`);
	assert.ok(orphan.lines.some((l) => l.dropped === slugForBranch('fix/x-4-retry')));
	assert.match(orphan.stdout, /already removed by the session host; its stack and the project's resources are released/);
	// Released once, and the record goes with it (#261: it grew for ever): a repeat has nothing to find.
	assert.match(orphan.stdout, /host-owned record .*: removed — nothing of the round is left to protect/);
	assert.equal(existsSync(orphanRecord), false);
	const orphanAgain = cli(clone, ['reap', 'fix/x-4-retry'], null);
	assert.notEqual(orphanAgain.status, 0, orphanAgain.out);
	assert.match(orphanAgain.stderr, /^wf reap: no worktree for "fix\/x-4-retry"/m);
	assert.doesNotMatch(orphanAgain.stderr, /\n\s+at /, 'said once, without a stack trace');
	assert.equal(orphanAgain.lines.length, 0, 'no teardown runs a second time');

	// The host removes the checkout of the round reaped above: the record, marked reaped, goes on the
	// next reap of it, and nothing runs again (its stack and database were released by that reap).
	const freshRecord = recordOf(fresh)?.file as string;
	git(clone, 'worktree', 'remove', '--force', fresh);
	// What `git worktree remove` leaves of a JewelryX round: the folders that held its skill links (measured, #261).
	mkdirSync(join(fresh, '.claude', 'skills'), { recursive: true });
	symlinkSync(root, join(fresh, '.claude', 'skills', 'linked'), 'junction');
	const after = cli(clone, ['reap', round], null);
	assert.equal(after.status, 0, after.out);
	assert.match(after.stdout, /reaped fix-x-1-adopt already .*the session host has since removed .*; host-owned record .*: removed/);
	assert.equal(after.lines.length, 0, 'nothing released twice');
	assert.equal(existsSync(freshRecord), false);
	// Any later reap sweeps reaped records whose checkouts are gone: the custom-base round, reaped, then removed.
	assert.equal(cli(onFeature, ['reap', 'fix/x-10-feature'], t3(onFeature, 'chore/feature-thing')).status, 0);
	const featureRecord = recordOf(onFeature)?.file as string;
	assert.ok(existsSync(featureRecord));
	git(clone, 'worktree', 'remove', '--force', onFeature);
	const sweep = cli(clone, ['reap', 'no-such-round'], null);
	assert.match(sweep.stdout, /host-owned record .*: removed — .*t3-ffff is gone and its round \(fix\/x-10-feature\) was reaped/);
	assert.equal(existsSync(featureRecord), false);
	assert.ok(recordOf(taken), 'a record whose round was never reaped stays');
	assert.deepEqual(readdirSync(hosted).sort(), ['t3-aaaa', 't3-bbbb', 't3-dddd', 't3-hhhh', 't3-iiii', 't3-mmmm', 't3-plain', 't3-pppp', 't3-tttt'], 'reap removed nothing, residue included');
	rmSync(join(fresh, '.claude', 'skills', 'linked'));

	// No checkout of the repository survives (a bare layout whose only checkout was the adopted one):
	// the teardown runs once, without one, instead of from the gone path for ever (#261).
	const bare = join(root, 'bare.git');
	execFileSync('git', ['clone', '-q', '--bare', origin, bare]);
	const lonely = join(hosted, 't3-llll');
	recordHostOwned(lonely, { branch: 'fix/x-8-lonely', from: 'chore/lonely', at: '2026-11-28T00:00:00.000Z' }, bare);
	const lonelyRecord = readdirSync(join(bare, 'wf-host-owned')).map((name) => join(bare, 'wf-host-owned', name))[0];
	rmSync(join(root, 'failed-once'), { force: true });
	const stuck = cli(bare, ['reap', 'fix/x-8-lonely'], null, { failStep: true });
	assert.notEqual(stuck.status, 0, stuck.out);
	assert.match(stuck.stderr, /incomplete at "drop database" — drop database: already gone or failed \(fixture: database busy\) \(no checkout of this repository survives: the project's tools ran without one\)\. Clear that cause, then run wf reap fix\/x-8-lonely again.*the record .* stays until they all succeed/);
	assert.ok(existsSync(lonelyRecord));
	const lonelyReap = cli(bare, ['reap', 'fix/x-8-lonely'], null, { failStep: true });
	assert.equal(lonelyReap.status, 0, lonelyReap.out);
	assert.equal((lonelyReap.lines.find((l) => l.plan)?.plan as { tools?: unknown }).tools, null, 'the plan is told no checkout survives');
	assert.ok(lonelyReap.lines.some((l) => l.dropped === slugForBranch('fix/x-8-lonely')));
	assert.match(lonelyReap.stdout, /no checkout of this repository survives: the project's tools ran without one/);
	assert.equal(existsSync(lonelyRecord), false);
	const lonelyAgain = cli(bare, ['reap', 'fix/x-8-lonely'], null);
	assert.notEqual(lonelyAgain.status, 0);
	assert.doesNotMatch(lonelyAgain.out, /run wf reap .* again/, 'no "run it again" loop');
	assert.equal(lonelyAgain.lines.length, 0);

	// Adopt a fresh host checkout and return it, reaped when asked.
	const adoptedCheckout = (name: string, hostBranch: string, roundBranch: string, reap = false) => {
		const path = hostCheckout(name, hostBranch);
		const result = cli(path, ['new', roundBranch, '--here', '--class', 'A'], t3(path, hostBranch));
		assert.equal(result.status, 0, result.out);
		if (reap) assert.equal(cli(path, ['reap', roundBranch], t3(path, roundBranch)).status, 0);
		return path;
	};

	// A checkout moved with git worktree move keeps its record through its branch, and a later reap of
	// the branch finds it there and removes nothing (#262 review S2: the sweep deleted the record, and
	// the ordinary reap then removed the moved checkout).
	const movedFrom = adoptedCheckout('t3-mvaa', 'chore/move-me', 'fix/x-16-moved', true);
	const movedRecord = recordOf(movedFrom)?.file as string;
	assert.ok(recordOf(movedFrom)?.reaped);
	const movedTo = join(hosted, 't3-mvbb');
	git(clone, 'worktree', 'move', movedFrom, movedTo);
	const unrelated = cli(clone, ['reap', 'no-such-round'], null);
	assert.doesNotMatch(unrelated.stdout, /t3-mvaa/, unrelated.out);
	assert.ok(existsSync(movedRecord), 'the sweep keeps the record of a moved checkout');
	const movedReap = cli(clone, ['reap', 'fix/x-16-moved'], null);
	refused(movedReap, /nothing removed — .*t3-mvbb is the session host's checkout \(adopted as fix\/x-16-moved by wf new --here; recorded in .*wf-host-owned.*already reaped/);
	assert.ok(existsSync(join(movedTo, contractPaths)), 'the moved checkout stays');
	assert.equal(branchOf(movedTo), 'fix/x-16-moved');
	git(clone, 'worktree', 'remove', '--force', movedTo);
	assert.match(cli(clone, ['reap', 'no-such-round'], null).stdout, /host-owned record .*: removed — .*t3-mvaa is gone and its round \(fix\/x-16-moved\) was reaped/);
	assert.equal(existsSync(movedRecord), false, 'once no worktree has its branch, it goes');

	// A folder the host left with a real file in it is not residue: the record stays (#262 review N1).
	const filled = adoptedCheckout('t3-flaa', 'chore/fill-me', 'fix/x-17-files', true);
	const filledRecord = recordOf(filled)?.file as string;
	git(clone, 'worktree', 'remove', '--force', filled);
	mkdirSync(filled, { recursive: true });
	writeFileSync(join(filled, 'precious.txt'), 'kept\n');
	const filledReap = cli(clone, ['reap', 'fix/x-17-files'], null);
	assert.equal(filledReap.status, 0, filledReap.out);
	assert.match(filledReap.stdout, /host-owned record .*: kept, marked reaped, while .*t3-flaa still holds .*precious\.txt/);
	assert.equal(filledReap.lines.length, 0);
	assert.ok(existsSync(filledRecord));
	assert.equal(readFileSync(join(filled, 'precious.txt'), 'utf8'), 'kept\n', 'wf deletes no file of it');
	rmSync(filled, { recursive: true });
	cli(clone, ['reap', 'no-such-round'], null);
	assert.equal(existsSync(filledRecord), false);

	// The host deleted the folder but Git still registers it: the orphan reap releases it once and marks
	// the record reaped, so a repeat runs nothing; git worktree prune then lets the record go.
	const missing = adoptedCheckout('t3-msaa', 'chore/miss-me', 'fix/x-18-missing');
	const missingRecord = recordOf(missing)?.file as string;
	rmSync(missing, { recursive: true, force: true });
	const missingReap = cli(clone, ['reap', 'fix/x-18-missing'], null);
	assert.equal(missingReap.status, 0, missingReap.out);
	assert.ok(missingReap.lines.some((l) => l.dropped === slugForBranch('fix/x-18-missing')), missingReap.out);
	assert.match(missingReap.stdout, /host-owned record .*: kept, marked reaped, while Git still registers a worktree at/);
	assert.ok(JSON.parse(readFileSync(missingRecord, 'utf8')).reaped, 'marked reaped');
	const missingAgain = cli(clone, ['reap', 'fix/x-18-missing'], null);
	assert.equal(missingAgain.status, 0, missingAgain.out);
	assert.match(missingAgain.stdout, /reaped fix-x-18-missing already/);
	assert.equal(missingAgain.lines.length, 0, 'released once');
	git(clone, 'worktree', 'prune');
	cli(clone, ['reap', 'no-such-round'], null);
	assert.equal(existsSync(missingRecord), false);

	// The by-branch fallback is the moved checkout's alone (#262 re-review F1): an ordinary round on the
	// branch of a reaped host record, the recovery of an interrupted ordinary reap, and a record whose
	// own checkout Git still registers never take that record, and they reap as wf's (checkout not kept).
	const plannedKeep = (result: ReturnType<typeof cli>) => result.lines.find((l) => l.plan)?.plan as { checkout?: string } | undefined;
	const reusedFrom = adoptedCheckout('t3-ruaa', 'chore/reuse-me', 'fix/x-30-reused');
	const ordinaryState = { ...state(reusedFrom) } as Record<string, unknown>;
	delete ordinaryState.adopted;
	assert.equal(cli(reusedFrom, ['reap', 'fix/x-30-reused'], t3(reusedFrom, 'fix/x-30-reused')).status, 0);
	const reusedRecord = recordOf(reusedFrom)?.file as string;
	git(clone, 'worktree', 'remove', '--force', reusedFrom);
	const reusedTo = join(root, 'ordinary-reused');
	git(clone, 'worktree', 'add', '-q', reusedTo, 'fix/x-30-reused');
	mkdirSync(join(reusedTo, '.wf'));
	writeFileSync(join(reusedTo, '.wf/state.json'), JSON.stringify(ordinaryState));
	const ordinaryReap = cli(clone, ['reap', 'fix/x-30-reused'], null);
	assert.doesNotMatch(ordinaryReap.stderr, /session host's checkout/, ordinaryReap.out);
	assert.ok(plannedKeep(ordinaryReap), ordinaryReap.out);
	assert.notEqual(plannedKeep(ordinaryReap)?.checkout, 'keep', 'an ordinary round reaps as wf\'s, not as the old record\'s checkout');
	assert.ok(existsSync(reusedRecord), 'the old record stays while a worktree holds its branch');
	// The ordinary reap above archived .wf/; its removal journal's recovery is wf's too, never the record's.
	rmSync(join(reusedTo, '.wf'), { recursive: true, force: true });
	const reusedJournal = join(common, `wf-reap-${createHash('sha256').update('fix/x-30-reused').digest('hex')}.json`);
	writeFileSync(reusedJournal, JSON.stringify({ branch: 'fix/x-30-reused', path: reusedTo, token: 'fixture', directory: null, next: 0, merged: false }));
	const recovered = cli(clone, ['reap', 'fix/x-30-reused'], null);
	assert.doesNotMatch(recovered.stderr, /the removal journal .* names .* session host's checkout/, recovered.out);
	assert.notEqual(plannedKeep(recovered)?.checkout, 'keep', recovered.out);
	rmSync(reusedJournal, { force: true });
	// Without .wf/ and without a journal, the plain worktree on the reaped record's branch is refused,
	// naming the record's old path (#262 re-review N-a).
	refused(cli(clone, ['reap', 'fix/x-30-reused'], null), /session host's checkout .*already reaped.*the record names .*t3-ruaa, and this worktree keeps it while it has fix\/x-30-reused checked out: remove this worktree with git worktree remove/);
	git(clone, 'worktree', 'remove', '--force', reusedTo);
	// A record whose checkout Git still registers (it switched to another branch) is that checkout's:
	// a plain worktree now on the record's branch does not take it.
	const switched = adoptedCheckout('t3-swaa', 'chore/switch-me', 'fix/x-31-switched');
	git(switched, 'switch', '-q', '-c', 'chore/elsewhere');
	const onRecordBranch = join(root, 'plain-switched');
	git(clone, 'worktree', 'add', '-q', onRecordBranch, 'fix/x-31-switched');
	const plainReap = cli(clone, ['reap', 'fix/x-31-switched'], null);
	assert.doesNotMatch(plainReap.stderr, /session host's checkout/, plainReap.out);
	assert.notEqual(plannedKeep(plainReap)?.checkout, 'keep', plainReap.out);

	// A record another process holds open cannot be removed: every reap and adoption still does its
	// work, says it once, and the next reap retries (#262 review S1: EPERM failed every reap in the repo).
	if (process.platform === 'win32') {
		const heldPath = join(hosted, 't3-held');
		const heldRecord = recordHostOwned(heldPath, { branch: 'fix/x-19-held', from: 'chore/held', at: '2026-11-28T00:00:00.000Z', reaped: '2026-11-28T01:00:00.000Z' }, common);
		const holder = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', `$f = [System.IO.File]::Open('${heldRecord}', 'Open', 'Read', 'Read'); 'held'; [Console]::In.ReadLine() | Out-Null; $f.Close()`], { stdio: ['pipe', 'pipe', 'inherit'] });
		await new Promise<void>((done, fail) => { holder.stdout.on('data', (chunk) => { if (String(chunk).includes('held')) done(); }); holder.on('exit', (code) => fail(new Error(`holder exited ${code}`))); });
		try {
			const cannot = /host-owned record could not remove .*[0-9a-f]+\.json: E[A-Z]+; the next reap retries/;
			const nothing = cli(clone, ['reap', 'no-such-round'], null);
			assert.equal(nothing.status, 1, nothing.out);
			assert.match(nothing.stdout, cannot);
			assert.match(nothing.stderr, /^wf reap: no worktree for "no-such-round"/m);
			assert.doesNotMatch(nothing.out, /\n\s+at /, 'no stack trace');
			// An ordinary round's reap still runs (its plan removes its own worktree).
			const ordinary = join(root, 'ordinary');
			git(clone, 'worktree', 'add', '-q', '-b', 'fix/x-20-ordinary', ordinary, 'dev');
			const ordinaryReap = cli(clone, ['reap', 'fix/x-20-ordinary'], null, { ignoresKeep: true });
			assert.equal(ordinaryReap.status, 0, ordinaryReap.out);
			assert.match(ordinaryReap.stdout, cannot);
			assert.equal(existsSync(ordinary), false, 'the ordinary worktree is removed');
			// An adoption still adopts, and a host-owned reap still ends 0 with the sweep in its finally.
			const heldAdopt = hostCheckout('t3-hdaa', 'chore/held-adopt');
			const adoptedWhileHeld = cli(heldAdopt, ['new', 'fix/x-21-held', '--here', '--class', 'A'], t3(heldAdopt, 'chore/held-adopt'));
			assert.equal(adoptedWhileHeld.status, 0, adoptedWhileHeld.out);
			assert.match(adoptedWhileHeld.stdout, /wf new --here: host-owned record could not remove .*: E[A-Z]+; the next reap retries/);
			assert.equal(branchOf(heldAdopt), 'fix/x-21-held');
			const reapWhileHeld = cli(heldAdopt, ['reap', 'fix/x-21-held'], t3(heldAdopt, 'fix/x-21-held'));
			assert.equal(reapWhileHeld.status, 0, reapWhileHeld.out);
			assert.match(reapWhileHeld.stdout, cannot);
			assert.equal(existsSync(join(heldAdopt, '.wf')), false);
			assert.ok(existsSync(heldRecord));
		} finally {
			holder.stdin.end();
			await new Promise((done) => holder.on('close', done));
		}
		const retried = cli(clone, ['reap', 'no-such-round'], null);
		assert.match(retried.stdout, /host-owned record .*: removed — .*t3-held is gone/);
		assert.equal(existsSync(heldRecord), false, 'the next reap retried');
	}

	// Ignored paths the base turns into the other kind: a file where it adds a folder, a folder where it
	// adds a file. Git's fast-forward replaces both with exit 0 (measured, #261); each is refused.
	mkdirSync(join(peer, 'foo'));
	writeFileSync(join(peer, 'foo', 'inner.txt'), 'base folder\n');
	writeFileSync(join(peer, 'bar'), 'base file\n');
	git(peer, 'add', '-A'); git(peer, 'commit', '-qm', 'foo/ and bar'); git(peer, 'push', '-q', 'origin', 'HEAD:dev');
	writeFileSync(exclude, `${excludeBefore ?? ''}\nfoo\nbar/\n`);
	if (process.platform === 'win32') spawnSync('git', ['-C', clone, 'config', '--unset', 'core.longpaths']);
	try {
		const fileHere = hostCheckout('t3-pfaa', 'chore/file-here');
		writeFileSync(join(fileHere, 'foo'), 'precious file\n');
		refused(cli(fileHere, ['new', 'fix/x-22-file', '--here', '--class', 'A'], t3(fileHere, 'chore/file-here')), /adds 1 path\(s\) that exist here as ignored files or folders.*: foo\. Move/);
		assert.equal(readFileSync(join(fileHere, 'foo'), 'utf8'), 'precious file\n');
		const folderHere = hostCheckout('t3-pfbb', 'chore/folder-here');
		mkdirSync(join(folderHere, 'bar'));
		writeFileSync(join(folderHere, 'bar', 'x.txt'), 'precious folder\n');
		refused(cli(folderHere, ['new', 'fix/x-23-folder', '--here', '--class', 'A'], t3(folderHere, 'chore/folder-here')), /adds 1 path\(s\) that exist here as ignored files or folders.*: bar\. Move/);
		assert.equal(readFileSync(join(folderHere, 'bar', 'x.txt'), 'utf8'), 'precious folder\n');
		// Nothing changed means the shared config too (#262 review N5: core.longpaths was written first).
		if (process.platform === 'win32') assert.equal(spawnSync('git', ['-C', clone, 'config', '--get', 'core.longpaths']).status, 1, 'core.longpaths not written by a refused adoption');
	} finally {
		if (excludeBefore === null) rmSync(exclude, { force: true }); else writeFileSync(exclude, excludeBefore);
	}
} finally {
	rmSync(root, { recursive: true, force: true });
}
console.log('all arms green');
