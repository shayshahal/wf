// adopt.selfcheck.ts — `wf new <branch> --here` and the reap of an adopted round, through the public
// dispatcher on real Git: an origin, a person's clone whose local base is stale, and checkouts made the
// way T3 makes a subagent's (a linked worktree outside the clone, on a branch T3 named). Only the native
// binding, the project's setup, worktree creation and the removal plan are fixtures; the rest is the
// real command.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WF_ROOT } from '../paths.ts';
import { contractPaths } from '../project.ts';
import type { RemovalStep, SessionWorkspace } from '../seams.ts';
import { adoptionGap, baseAction, ownCheckoutGap, protectedBranch, sameCheckout } from './adopt.ts';
import type { CheckoutFacts } from './adopt.ts';
import { hostOwnedPlanGap } from './reap.ts';
import { slugForBranch } from './worktree.ts';

// ── pure arms ────────────────────────────────────────────────────────────────
const t3 = (path: string, branch: string | null = 'chore/probe-thing', attached = true): SessionWorkspace => ({ kind: 'bound', path, branch, attached });
const facts = (o: Partial<CheckoutFacts> = {}): CheckoutFacts => ({ top: tmpdir(), main: null, current: 'chore/probe-thing', round: null, dirty: [], branchExists: () => false, upstream: null, defaultBranch: null, ownCommits: 0, ...o });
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
assert.match(why(verdict(t3(tmpdir()), facts({ upstream: 'origin/chore/probe-thing' }))), /published as origin\/chore\/probe-thing; renaming it would orphan/);
assert.deepEqual(verdict(t3(tmpdir())), { kind: 'adopt', path: tmpdir(), from: 'chore/probe-thing', branch: 'fix/x-1-a', resume: false });
assert.deepEqual(verdict(t3(tmpdir(), null)), { kind: 'adopt', path: tmpdir(), from: 'chore/probe-thing', branch: 'fix/x-1-a', resume: false }, 'no host branch: Git\'s is the one renamed');
// A retry after a rename whose next step failed before the state: Git is on the round's branch, the host's name gone.
assert.equal(verdict(t3(tmpdir()), facts({ current: 'fix/x-1-a' })).kind, 'adopt');
assert.match(why(verdict(t3(tmpdir()), facts({ current: 'fix/x-1-a', branchExists: () => true }))), /names branch chore\/probe-thing/);
// A half-done adoption (state with `adopted`, no round folder yet) resumes, its own setup's changes and all.
const half = { adopted: { from: 'chore/probe-thing', branch: 'fix/x-1-a' } };
assert.deepEqual(verdict(t3(tmpdir()), facts({ current: 'fix/x-1-a', round: half, dirty: ['?? bug-reports/x/repro.json'], branchExists: () => true })), { kind: 'adopt', path: tmpdir(), from: 'chore/probe-thing', branch: 'fix/x-1-a', resume: true });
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
assert.equal(ownCheckoutGap(null, facts(), 'fix/x-2'), null);
assert.equal(ownCheckoutGap(t3(tmpdir(), 'b', false), facts(), 'fix/x-2'), null, 'the project root still cuts new worktrees');
assert.equal(ownCheckoutGap(t3(WF_ROOT), facts(), 'fix/x-2'), null, 'elsewhere than the bound checkout: unchanged');
assert.equal(ownCheckoutGap(t3(tmpdir()), null, 'fix/x-2'), null, 'outside Git: creation reports it');
assert.match(ownCheckoutGap(t3(tmpdir()), facts(), 'fix/x-2') ?? '', /wf new <branch> --here.*from the project root or a terminal/);
assert.equal(ownCheckoutGap(t3(tmpdir()), facts({ round: { folder: 'r/x' } }), 'fix/x-2'), null, 'a session bound to a wf round (the existing-worktree fallback) cuts sibling rounds');
assert.equal(ownCheckoutGap(t3(tmpdir()), facts({ ownCommits: 3 }), 'fix/x-2'), null, 'a checkout with work of its own is not told to adopt');
assert.equal(ownCheckoutGap(t3(tmpdir()), facts({ ownCommits: null }), 'fix/x-2'), null);
assert.equal(ownCheckoutGap(t3(tmpdir()), facts({ dirty: [' M a'] }), 'fix/x-2'), null);
assert.equal(ownCheckoutGap(t3(tmpdir()), facts({ upstream: 'origin/chore/probe-thing' }), 'fix/x-2'), null);
assert.equal(ownCheckoutGap(t3(tmpdir(), 'main'), facts({ current: 'main' }), 'fix/x-2'), null);
// A machine's plan that ignores checkout: 'keep' is refused before any step runs.
const checkout = join(tmpdir(), 't3-zzzz');
const release: RemovalStep[] = [{ label: 'stop owned servers', run: () => undefined }, { label: 'portless prune', cmd: 'portless', args: ['prune'] }, { label: 'drop database', cmd: 'uv', args: ['run'] }];
assert.equal(hostOwnedPlanGap(release, checkout), null);
assert.equal(hostOwnedPlanGap([...release, { label: 'clear a cache elsewhere', rm: join(tmpdir(), 'other-cache') }], checkout), null);
for (const step of [{ label: 'rm -rf worktree', rm: checkout }, { label: 'rm inside', rm: join(checkout, 'node_modules') }, { label: 'rm parent', rm: tmpdir() }, { label: 'wt remove', cmd: 'wt', args: ['remove', 'x'] }, { label: 'git worktree prune', cmd: 'git', args: ['worktree', 'prune'] }, { label: 'git worktree remove', cmd: 'git', args: ['-C', tmpdir(), 'worktree', 'remove', '--force', checkout] }] as RemovalStep[]) {
	assert.match(hostOwnedPlanGap([...release, step], checkout) ?? '', new RegExp(`step "${step.label}".*must honour checkout: 'keep'`));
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
type Options = { setupFails?: boolean; failStep?: boolean; force?: boolean; ignoresKeep?: boolean };
// T3 credentials are stripped: the binding is the fixture's, never this session's real one.
const hermetic = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('T3_')));
function cli(cwd: string, argv: string[], binding: SessionWorkspace | null, { setupFails = false, failStep = false, force = true, ignoresKeep = false }: Options = {}) {
	rmSync(record, { force: true });
	const source = `import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { run } from ${url('src/run.ts')};
const record = (line) => appendFileSync(${JSON.stringify(record)}, JSON.stringify(line) + '\\n');
await run(${JSON.stringify(argv)}, {
 sessionWorkspace: () => Promise.resolve(${JSON.stringify(binding)}),
 setupCheckout: ({ path, branch, port }) => { record({ setup: { path, branch, port } }); if (${setupFails}) throw new Error('fixture: setup failed'); },
 createWorktree: ({ branch }) => { record({ create: branch }); throw new Error('fixture: no worktree is cut here'); },
 removalPlan: (o) => [
  { label: 'stop owned servers', run: () => record({ plan: o }) },
  { label: 'drop database', run: () => { if (${failStep} && !existsSync(${JSON.stringify(join(root, 'failed-once'))})) { writeFileSync(${JSON.stringify(join(root, 'failed-once'))}, ''); throw new Error('fixture: database busy'); } record({ dropped: o.slug }); } },
  ...(${ignoresKeep} ? [{ label: 'rm -rf worktree', rm: o.path }] : []),
 ],
 commands: { probe: () => console.log('COMMAND_REACHED') },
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
// Plain wf new got past the --here hint and reached worktree creation (the fixture's, which records and stops).
const reachedCreation = (result: ReturnType<typeof cli>, branch: string) => {
	assert.doesNotMatch(result.stderr, /bound to its own host checkout/, result.out);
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
	refused(cli(published, ['new', 'fix/x-6-pub', '--here', '--class', 'A'], t3(published, 'feat/published')), /feat\/published is published as origin\/feat\/published/);
	unchanged(published, 'feat/published', staleHead);

	// Plain wf new from the session's own host checkout would cut a worktree nobody can bind.
	const plain = cli(fresh, ['new', 'fix/x-2-plain', '--class', 'A'], t3(fresh));
	refused(plain, /nothing created — this session is bound to its own host checkout .*wf new <branch> --here/);
	assert.equal(existsSync(join(clone, '.claude', 'worktrees')), false, 'no worktree cut');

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
	const records = join(git(clone, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'wf-host-owned');
	const hostRecord = readdirSync(records).map((name) => JSON.parse(readFileSync(join(records, name), 'utf8'))).find((r) => sameCheckout(r.path, fresh));
	assert.equal(hostRecord?.branch, round, 'the host-owned record lives in the common Git directory, outside the checkout');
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
	assert.match(elsewhere.stderr, /own host checkout .*wf new <branch> --here/);
	const fromRoot = cli(fresh, ['probe'], t3(clone, 'dev', false));
	refused(fromRoot, /does not match the round workspace/);
	assert.match(fromRoot.stderr, /delegate_task with isolation "worktree".*wf new <branch> --here/);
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
	const reaped = cli(fresh, ['reap', round], t3(fresh), { failStep: true });
	assert.equal(reaped.status, 0, reaped.out);
	const plan = reaped.lines.find((l) => l.plan)?.plan as { checkout?: string; path: string; slug: string };
	assert.equal(plan.checkout, 'keep', 'the machine is asked for a plan that keeps the checkout');
	assert.ok(reaped.lines.some((l) => l.dropped === slugForBranch(round)));
	assert.equal(existsSync(join(fresh, '.wf')), false);
	assert.ok(existsSync(join(fresh, contractPaths)), 'the checkout stays');
	assert.equal(branchOf(fresh), round, 'the branch stays');
	assert.match(reaped.stdout, /checkout .* kept — the session host created it/);
	assert.match(reaped.stdout, /kept copy: .* archived by an earlier reap of this round/, 'a retried reap names the earlier archive, not "none"');
	assert.match(reaped.stdout, /local branch fix\/x-1-adopt: kept/);
	const archive = join(home, '.cache', 'wf-reaped', slugForBranch(round));
	assert.equal(JSON.parse(readFileSync(join(archive, '.wf/state.json'), 'utf8')).adopted.from, 'chore/probe-thing');
	const ledger = readFileSync(join(home, '.cache', 'wf-reaped', 'ROUNDS.md'), 'utf8').split('\n').filter((l) => l.startsWith('- '));
	assert.equal(ledger.length, 1, `one friction line across the failed and the retried reap: ${ledger.join(' | ')}`);
	// A second reap, forced, from another session (the parent, bound to the project root) and from a
	// terminal: .wf/ is gone, and the record in the common Git directory still keeps the checkout.
	for (const [cwd, second] of [[clone, t3(clone, 'dev', false)], [clone, null], [fresh, t3(fresh)]] as const) {
		const repeat = cli(cwd, ['reap', round], second);
		refused(repeat, /nothing removed — .* is the session host's checkout \(adopted as fix\/x-1-adopt by wf new --here\).*already reaped/);
		assert.ok(existsSync(join(fresh, contractPaths)), 'the checkout survives a repeat reap');
		assert.equal(branchOf(fresh), round);
	}
	refused(cli(clone, ['reap', round], null, { force: false }), /already reaped/);

	// The host removed an adopted checkout (and its branch) before wf reaped it: the stack and the
	// project's resources are still released, with the project's tools run from a surviving checkout.
	git(clone, 'worktree', 'remove', '--force', retried);
	git(clone, 'branch', '-D', 'fix/x-4-retry');
	const orphanDry = cli(clone, ['reap', 'fix/x-4-retry'], t3(clone, 'dev', false), { force: false });
	assert.equal(orphanDry.status, 0, orphanDry.out);
	assert.match(orphanDry.stdout, /already removed .*would: drop database/s);
	assert.equal(orphanDry.lines.length, 0);
	const orphan = cli(clone, ['reap', 'fix/x-4-retry'], t3(clone, 'dev', false));
	assert.equal(orphan.status, 0, orphan.out);
	const orphanPlan = orphan.lines.find((l) => l.plan)?.plan as { checkout?: string; tools?: string; path: string };
	assert.equal(orphanPlan.checkout, 'keep');
	assert.ok(orphanPlan.tools && sameCheckout(orphanPlan.tools, clone), `teardown tools from the clone: ${orphanPlan.tools}`);
	assert.ok(orphan.lines.some((l) => l.dropped === slugForBranch('fix/x-4-retry')));
	assert.match(orphan.stdout, /already removed by the session host; its stack and the project's resources are released/);
	assert.equal(cli(clone, ['reap', 'fix/x-4-retry'], null).status, 0, 'repeat-safe');
	assert.deepEqual(readdirSync(hosted).sort(), ['t3-aaaa', 't3-bbbb', 't3-dddd', 't3-hhhh', 't3-mmmm', 't3-pppp']);
} finally {
	rmSync(root, { recursive: true, force: true });
}
console.log('all arms green');
