// reap-records.selfcheck.ts — node reap-records.selfcheck.ts → exit 0 when green.
// `wf reap` of a round whose folder is a records mount (records.ts): a record commit the records repository
// does not have stops the reap with nothing removed; once it is published, reap keeps the mount's
// uncommitted files (paperwork, evidence) in the cache under their product paths, removes the mount from
// the records clone, then removes the worktree. Real git, a local bare records remote; the home folder
// (the cache) is a temp folder.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { plug, seams } from '../seams.ts';
import { runReap } from './reap.ts';
import { isMounted, mountDir, mountRecords, recordsClonePath, recordsForCheck } from '../round/records.ts';

const root = mkdtempSync(join(tmpdir(), 'wf-reap-records-'));
const caller = process.cwd();
const previous = seams.removalPlan;
const saved = { force: process.env.WF_FORCE_REAP, home: process.env.HOME, profile: process.env.USERPROFILE };
for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
const remote = join(root, 'records.git');
process.env.GIT_CONFIG_GLOBAL = join(root, 'gitconfig');
process.env.GIT_CONFIG_SYSTEM = process.env.GIT_CONFIG_GLOBAL;
writeFileSync(process.env.GIT_CONFIG_GLOBAL, `[user]\n\tname = wf\n\temail = wf@selfcheck\n[core]\n\tautocrlf = false\n[url "${pathToFileURL(remote).href}"]\n\tinsteadOf = https://github.com/o/memory.git\n`);
const home = join(root, 'home');
mkdirSync(home);
process.env.HOME = home;
process.env.USERPROFILE = home;
recordsForCheck({ repo: 'github.com/o/memory', branch: 'main' });
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
const write = (path: string, text: string) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); };
try {
	git(root, 'init', '-q', '--bare', remote);
	const seed = join(root, 'seed');
	git(root, 'init', '-q', '-b', 'main', seed);
	write(join(seed, 'fix-old', 'AGREEMENT.md'), '# old\n');
	git(seed, 'add', '-A');
	git(seed, 'commit', '-qm', 'old');
	git(seed, 'push', '-q', remote, 'main');
	const product = join(root, 'product');
	git(root, 'init', '-q', '-b', 'main', product);
	git(product, 'commit', '--allow-empty', '-qm', 'base');
	const target = join(root, 'round');
	git(product, 'worktree', 'add', '-qb', 'bench/rec', target);
	assert.equal(mountRecords(target).kind, 'mounted');
	const folder = join(target, 'bug-reports', 'bench-rec');
	write(join(folder, 'TICKET.md'), '# ticket\n');
	write(join(folder, 'REVIEW.md'), 'verdict: approved\n');
	write(join(folder, 'proof', 'after-1.png'), 'png');
	git(mountDir(target), 'add', '--', 'bench-rec/TICKET.md');
	git(mountDir(target), 'commit', '-qm', 'X-1: round record bench-rec');
	plug({ removalPlan: () => [
		{ label: 'rm -rf worktree', rm: target },
		{ label: 'git worktree prune', cmd: 'git', args: ['worktree', 'prune'], removes: [target] },
	] });
	process.chdir(target);
	delete process.env.WF_FORCE_REAP;
	await runReap(['bench/rec']);
	assert.equal(process.exitCode, 2, 'an unpublished record commit stops reap');
	process.exitCode = 0;
	assert.ok(existsSync(join(folder, 'TICKET.md')) && isMounted(target), 'nothing removed');
	git(mountDir(target), 'push', '-q', 'origin', 'HEAD:main');
	git(mountDir(target), 'fetch', '-q', 'origin');
	process.env.WF_FORCE_REAP = '1';
	const clone = recordsClonePath(target);
	await runReap(['bench/rec']);
	process.chdir(caller);
	assert.ok(!process.exitCode, 'the published round reaps');
	assert.ok(!existsSync(target), 'the worktree is gone');
	const kept = join(home, '.cache', 'wf-reaped', 'bench-rec', 'bug-reports', 'bench-rec');
	assert.ok(existsSync(join(kept, 'REVIEW.md')) && existsSync(join(kept, 'proof', 'after-1.png')), 'the mount\'s uncommitted paperwork and evidence are kept under their product paths');
	assert.ok(!existsSync(join(kept, 'TICKET.md')), 'the published record is in git, not copied');
	assert.ok(!git(clone, 'worktree', 'list').replace(/\\/g, '/').includes('/round/bug-reports'), 'the records clone no longer registers the mount');
	console.log('reap-records: unpublished refusal, kept files, unmount and removal green');
} finally {
	process.chdir(caller);
	plug({ removalPlan: previous });
	recordsForCheck(undefined);
	if (saved.force === undefined) delete process.env.WF_FORCE_REAP; else process.env.WF_FORCE_REAP = saved.force;
	if (saved.home === undefined) delete process.env.HOME; else process.env.HOME = saved.home;
	if (saved.profile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = saved.profile;
	rmSync(root, { recursive: true, force: true });
}
