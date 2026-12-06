// new.selfcheck.ts — node new.selfcheck.ts → exit 0 when green.
// Creation with more than two live rounds, plus pure arms: the fetch before a round branches,
// and the worktree's .claude/launch.json for Claude Code Desktop's Browser pane (new.ts).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { wfSync } from '../in-process-wf.ts';
import { fileURLToPath } from 'node:url';
import { cloneLaunch, decisionsOf, earlierText, fetchFor, launchConfig, namesId, ownEntryHint, runNew } from './new.ts';
import { entryGap, readState, writeState, WF_STATE_VERSION } from '../round/state.ts';
import { plug } from '../seams.ts';
import { contractPaths } from '../project.ts';
import { WF_ROOT } from '../paths.ts';
import { addWorktree } from './git-worktree.ts';
import { excludeFromGit, excludeWfFolder, slugForBranch } from './worktree.ts';
import { isMounted, recordsForCheck } from '../round/records.ts';
import { pathToFileURL } from 'node:url';

// Exercise the real creation command and git worktrees, without a project's dependency setup.
// A child contains runNew's CLI exits, so a refusal still lets the parent clean up its fixture.
const [, , mode, repo, branch] = process.argv;
if (mode === 'new-round' && repo && branch) {
	process.chdir(repo);
	recordsForCheck(process.argv.includes('--records') ? { repo: 'github.com/o/memory', branch: 'main' } : null);
	plug({ createWorktree: ({ branch, base, path }) => {
		addWorktree({ branch, base, path });
		excludeWfFolder(path);
		excludeFromGit(path, '/.claude/worktrees/');
		return { path, branch };
	}, workspaceHandoff: process.argv.includes('--bound-host') ? (path) => `BIND_EXISTING:${path}` : null });
	await runNew([branch, '--base', 'HEAD', '--class', 'A', ...(process.argv.includes('--reopen') ? ['--id', 'X-1', '--reopen'] : [])]);
	process.exit(0);
}

type Launch = { version: string; configurations: { name: string; url: string; runtimeExecutable?: string; program?: string }[] };

let failures = 0;
const check = (name: string, cond: unknown, detail: string | null = '') =>
	(console.log(cond ? `  ok   ${name}` : `  FAIL ${name}${detail ? ` — ${detail}` : ''}`) as unknown) || (cond || failures++);

const config: Launch = JSON.parse(launchConfig({ b2b: 'http://localhost:12345', admin: 'http://localhost:32345', api: 'http://127.0.0.1:22345/api/v1' }));
check('one entry per app, in the stack\'s order', config.configurations.map((c) => c.name).join() === 'b2b,admin,api');
check('attach mode: a url and no command', config.configurations.every((c) => c.url && !c.runtimeExecutable && !c.program));
check('a bare origin: Desktop refuses a localhost url with a path', config.configurations[2].url === 'http://127.0.0.1:22345', config.configurations[2].url);
check('the version Desktop writes', config.version === '0.0.1');

// The clone's launch.json: where Desktop reads it (TJEW-670's T2, 2026-09-28).
const rounds = { b2b: 'http://localhost:12345', admin: 'http://localhost:32345', api: 'http://127.0.0.1:22345/api/v1' };
const mine = JSON.stringify({ version: '0.0.1', configurations: [{ name: 'my dev server', runtimeExecutable: 'pnpm', runtimeArgs: ['dev'], port: 5173 }] });
const added: Launch = JSON.parse(cloneLaunch(mine, 'fix-a', rounds)!);
check('the clone gets the round\'s apps as "<slug> <app>", origins only, and keeps its own entries', added.configurations.map((c) => c.name).join() === 'my dev server,fix-a b2b,fix-a admin,fix-a api' && added.configurations[3].url === 'http://127.0.0.1:22345', JSON.stringify(added));
const twice: Launch = JSON.parse(cloneLaunch(JSON.stringify(added), 'fix-a', rounds)!);
check('writing it again does not duplicate', twice.configurations.length === 4);
const other: Launch = JSON.parse(cloneLaunch(JSON.stringify(added), 'fix-b', rounds)!);
const reaped: Launch = JSON.parse(cloneLaunch(JSON.stringify(other), 'fix-a', null)!);
check('reap takes out only its own round\'s entries', reaped.configurations.map((c) => c.name).join() === 'my dev server,fix-b b2b,fix-b admin,fix-b api', JSON.stringify(reaped.configurations.map((c) => c.name)));
check('no file yet: a new one; a file that is not JSON: left alone', JSON.parse(cloneLaunch('', 'fix-a', rounds)!).configurations.length === 3 && cloneLaunch('{ nope', 'fix-a', rounds) === null);
check('a remote base is fetched first, that branch only', fetchFor('origin/dev')?.join(' ') === 'fetch --quiet origin dev' && fetchFor('origin/release/2.1')?.at(-1) === 'release/2.1');
check('a local ref or a sha is taken as it is', fetchFor('dev') === null && fetchFor('328e238fb') === null);

const plan = '# p\r\n## Asks\r\n- x? \u2014 default: y\r\n\r\n## Decisions\r\n- 2026-09-23 Calendar popover width: at least the input\'s width \u2014 Shay 2026-09-23\r\n- 2026-09-23 A held time is raised, not cleared\r\n\r\n## Other\r\n- not a decision\r\n';
check('an earlier plan\'s Decisions, verbatim, and nothing after them', decisionsOf(plan).length === 2 && decisionsOf(plan)[1] === '- 2026-09-23 A held time is raised, not cleared', JSON.stringify(decisionsOf(plan)));
check('no Decisions, or no plan: none', decisionsOf('# p\n').length === 0 && decisionsOf(null).length === 0);
const earlier = earlierText({ ids: ['TJEW-682'], dupes: ['bug-reports/fix-tjew682-a', 'commit 2228a7c Merge fix/tjew682-a'], rulings: [{ folder: 'bug-reports/fix-tjew682-a', lines: decisionsOf(plan) }, { folder: 'bug-reports/fix-tjew682-b', lines: [] }] });
check('EARLIER.md: the earlier work, then each round\'s rulings under its folder', earlier.includes('- commit 2228a7c') && earlier.includes('## Earlier rulings') && earlier.includes('bug-reports/fix-tjew682-a:\n- 2026-09-23 Calendar') && !earlier.includes('fix-tjew682-b:'), earlier);
check('an id matches its folder and subject however they punctuate it', namesId('fix-tjew682-auction-pickers', 'TJEW-682') && namesId('TJEW-661-remove-supplier-sort', 'TJEW661') && namesId('BJEW-461 - cancel', 'bjew-461') && namesId('Merge pull request #9 from x/fix/bjew461-cancel', 'BJEW-461'));
check('a subitem id: its own round, not its siblings\'', namesId('feat-tjew670-1-back-button', 'TJEW-670.1') && !namesId('feat-tjew670-10-x', 'TJEW-670.1') && !namesId('feat-tjew670-11-x', 'TJEW-670.1') && !namesId('feat-tjew670-2-texts', 'TJEW-670.1'));
check('a number never continues into another digit', !namesId('fix-bjew461-cancel', 'BJEW-46') && !namesId('fix-bjew1461', 'BJEW-461') && namesId('fix-bjew461-2fa', 'BJEW-461'));
check('no rulings: no section', !earlierText({ ids: ['X-1'], dupes: ['commit abc x-1'], rulings: [] }).includes('Earlier rulings'));

// ── which wf may run in a round (state.ts entryGap; new.ts records made_by and entry)
const kitRound = { made_by: 'kit', entry: 'C:/Users/x/.claude/plugins/cache/wf/wf/0.1.0/wf.mjs' };
const kitRefusal = entryGap(kitRound, 'env');
check("the env's wf is refused with the recorded entry, not a harness placeholder", kitRefusal !== null && kitRefusal.includes('node "C:/Users/x/.claude/plugins/cache/wf/wf/0.1.0/wf.mjs"') && !kitRefusal.includes('CLAUDE_PLUGIN_ROOT'), kitRefusal);
check("the kit's wf is refused in an env round", entryGap({ made_by: 'env', entry: 'C:/h/.local/share/wf/env/wf.mjs' }, 'kit')?.startsWith('this round was made by the env'));
check('the same wf, a round from before the field, or no round: allowed', entryGap(kitRound, 'kit') === null && entryGap({ id: 'x' }, 'env') === null && entryGap(null, 'kit') === null);

// JX-1239 chose a server-side API change before creation, but an empty diff defaulted the
// round to A and built before T1. The creation boundary must require that choice explicitly.
const unclassifiedDir = mkdtempSync(join(tmpdir(), 'wf-unclassified-'));
try {
	const unclassified = wfSync(['new', 'round/unclassified', '--base', 'HEAD'], { cwd: unclassifiedDir });
	check('new refuses a build round without an explicit class before worktree creation', unclassified.status === 2 && unclassified.stderr.includes('--class A|B|C') && !unclassified.stdout.includes('worktree ready'), `${unclassified.stdout}\n${unclassified.stderr}`);
} finally { rmSync(unclassifiedDir, { recursive: true, force: true }); }

// 2026-10-25: the bare kit entry ran in a bare layout and created the worktree, the database and two
// pnpm builds before setup's env step failed on the secrets. The preflight must refuse first, with
// nothing created: no worktree, no branch.
const bareRoot = mkdtempSync(join(tmpdir(), 'wf-new-bare-'));
try {
	const bareRepo = join(bareRoot, 'repo.git');
	execFileSync('git', ['init', '-q', '--bare', bareRepo]);
	const refused = wfSync(['new', 'round/bare', '--class', 'A', '--base', 'HEAD'], { cwd: bareRepo });
	const bareTrees = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: bareRepo, encoding: 'utf8' }).stdout;
	check('new refuses where the machine cannot supply a round\'s secrets, before anything is created', refused.status === 1 && refused.stderr.includes('no main checkout') && refused.stderr.includes('nothing created') && !refused.stdout.includes('worktree ready') && !bareTrees.includes('round/bare') && !existsSync(join(bareRepo, '.wf')), `${refused.stdout}\n${refused.stderr}\n${bareTrees}`);
} finally { rmSync(bareRoot, { recursive: true, force: true }); }
check('the hint names the machine\'s own entry only where it is there', ownEntryHint(() => false) === null && ownEntryHint((p) => p.replace(/\\/g, '/').endsWith('/env/wf.mjs'))?.includes('run ~/bin/wf (env/wf.mjs)') === true && ownEntryHint((p) => p.replace(/\\/g, '/').endsWith('/bin/wf'))?.includes('run ~/bin/wf (env/wf.mjs)') === true, String(ownEntryHint()));

// Shay owns the parallel-round budget (2026-10-12): two existing live rounds must not block
// the third or fourth, require --force, or change the earlier rounds' state.
const fixture = mkdtempSync(join(tmpdir(), 'wf-new-parallel-'));
try {
	execFileSync('git', ['init', '-q'], { cwd: fixture });
	mkdirSync(dirname(join(fixture, contractPaths)), { recursive: true });
	writeFileSync(join(fixture, contractPaths), '# no contracts in this fixture\n');
	execFileSync('git', ['add', '.'], { cwd: fixture });
	execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'fixture'], { cwd: fixture });
	const existing = ['round/first', 'round/second'].map((branch) => {
		const path = join(fixture, 'trees', slugForBranch(branch));
		addWorktree({ branch, base: 'HEAD', path, cwd: fixture });
		writeState(path, () => ({ wf_version: WF_STATE_VERSION, round: branch, step: 'build' }));
		return { path, before: readFileSync(join(path, '.wf/state.json'), 'utf8') };
	});
	// The preflight's other side: this fixture is a clone with a main checkout, so its rounds are
	// created (a bare layout, above, is refused before anything exists).
	for (const branch of ['round/third', 'round/fourth']) {
		const host = branch === 'round/third' ? ['--bound-host'] : [];
		const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'new-round', fixture, branch, ...host], { encoding: 'utf8' });
		const path = join(fixture, '.claude', 'worktrees', slugForBranch(branch));
		const state = existsSync(join(path, '.wf/state.json')) ? readState(path) : null;
		check(`${branch} starts without --force while the earlier rounds remain live`, result.status === 0 && state?.round === branch && state.step === 'classify', `${result.stdout}\n${result.stderr}`);
		check(`${branch}: only a configured host receives an existing-checkout binding handoff`, host.length ? result.stdout.replaceAll('\\', '/').includes(`BIND_EXISTING:${path.replaceAll('\\', '/')}`) : !result.stdout.includes('BIND_EXISTING:'), result.stdout);
	}
	check('starting more rounds preserves the existing rounds', existing.every(({ path, before }) => readFileSync(join(path, '.wf/state.json'), 'utf8') === before));

	// #129 uses the existing fresh-worktree route, not a state reset on the delivered branch.
	const earlierFolder = 'bug-reports/fix-x-1-first';
	mkdirSync(join(fixture, earlierFolder), { recursive: true });
	writeFileSync(join(fixture, earlierFolder, 'AGREEMENT.md'), '# earlier\n## Decisions\n- preserve the chosen behavior\n');
	writeFileSync(join(fixture, earlierFolder, 'TICKET.md'), '# earlier ticket\n## Decisions\n- reuse the original boundary\n');
	writeFileSync(join(fixture, earlierFolder, 'ASSESSMENT.md'), 'Verdict: clean\nhead: earlier-head\n');
	execFileSync('git', ['add', earlierFolder], { cwd: fixture });
	execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'X-1 first delivery'], { cwd: fixture });
	execFileSync('git', ['update-ref', 'refs/remotes/origin/dev', 'HEAD'], { cwd: fixture });
	const original = readFileSync(join(fixture, earlierFolder, 'ASSESSMENT.md'), 'utf8');
	const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'new-round', fixture, 'round/reopened', '--reopen'], { encoding: 'utf8' });
	const path = join(fixture, '.claude', 'worktrees', slugForBranch('round/reopened'));
	const fresh = readState(path);
	const earlier = readFileSync(join(path, fresh?.folder ?? '', 'EARLIER.md'), 'utf8');
	check('reopen starts a fresh round, never inherits assessment, approval or phase history', result.status === 0 && fresh?.step === 'classify' && fresh.delivery === undefined && fresh.assessment_baseline === undefined && fresh.folder !== earlierFolder && fresh.history?.every((visit) => visit.step === 'classify') === true, `${result.stdout}\n${result.stderr}`);
	check('EARLIER links the delivered folder and current-format rulings without inheriting approval', earlier.includes(earlierFolder) && earlier.includes('preserve the chosen behavior') && earlier.includes('reuse the original boundary') && earlier.includes('not this round'), earlier);
	check('the earlier delivered assessment stays intact', readFileSync(join(fixture, earlierFolder, 'ASSESSMENT.md'), 'utf8') === original);
} finally {
	rmSync(fixture, { recursive: true, force: true });
}

// A project whose round folders live in a records repository (records.ts): the round's folder is in its
// own worktree of the records clone, earlier rounds and their rulings come from the records branch, and a
// base that still carries the rounds folder is refused before anything is created.
const recordsRoot = mkdtempSync(join(tmpdir(), 'wf-new-records-'));
try {
	const remote = join(recordsRoot, 'records.git');
	const gitconfig = join(recordsRoot, 'gitconfig');
	writeFileSync(gitconfig, `[user]\n\tname = t\n\temail = t@t\n[core]\n\tautocrlf = false\n[url "${pathToFileURL(remote).href}"]\n\tinsteadOf = https://github.com/o/memory.git\n`);
	const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_SYSTEM: gitconfig };
	const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env });
	git(recordsRoot, 'init', '-q', '--bare', remote);
	const seed = join(recordsRoot, 'seed');
	git(recordsRoot, 'init', '-q', '-b', 'main', seed);
	mkdirSync(join(seed, 'fix-x-1-first'), { recursive: true });
	writeFileSync(join(seed, 'fix-x-1-first', 'AGREEMENT.md'), '# earlier\n## Decisions\n- the ruling from the records repository\n');
	git(seed, 'add', '-A');
	git(seed, 'commit', '-qm', 'X-1 first delivery');
	git(seed, 'push', '-q', remote, 'main');
	const product = join(recordsRoot, 'product');
	git(recordsRoot, 'init', '-q', '-b', 'dev', product);
	mkdirSync(dirname(join(product, contractPaths)), { recursive: true });
	writeFileSync(join(product, contractPaths), '# no contracts in this fixture\n');
	writeFileSync(join(product, '.gitignore'), '/bug-reports/\n');
	git(product, 'add', '-A');
	git(product, 'commit', '-qm', 'cut over');
	git(product, 'update-ref', 'refs/remotes/origin/dev', 'HEAD');
	const made = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'new-round', product, 'round/mounted', '--records', '--reopen'], { encoding: 'utf8', env });
	const path = join(product, '.claude', 'worktrees', slugForBranch('round/mounted'));
	const state = existsSync(join(path, '.wf/state.json')) ? readState(path) : null;
	check('records: wf new mounts the records at the rounds folder and makes the round\'s folder inside the mount', made.status === 0 && isMounted(path) && state?.folder === 'bug-reports/round-mounted' && existsSync(join(path, 'bug-reports', 'fix-x-1-first', 'AGREEMENT.md')) && git(path, 'status', '--porcelain') === '', `${made.stdout}\n${made.stderr}`);
	const earlierFile = join(path, 'bug-reports', 'round-mounted', 'EARLIER.md');
	const earlierMd = existsSync(earlierFile) ? readFileSync(earlierFile, 'utf8') : '';
	check('records: --reopen finds the earlier round and its rulings in the records repository', earlierMd.includes('bug-reports/fix-x-1-first') && earlierMd.includes('the ruling from the records repository'), earlierMd || made.stdout);
	mkdirSync(join(product, 'bug-reports', 'fix-old'), { recursive: true });
	writeFileSync(join(product, 'bug-reports', 'fix-old', 'TICKET.md'), 'old\n');
	git(product, 'add', '-f', '--', 'bug-reports/fix-old/TICKET.md');
	git(product, 'commit', '-qm', 'a base that still carries the rounds folder');
	const refused = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'new-round', product, 'round/refused', '--records'], { encoding: 'utf8', env });
	check('records: a base that still carries the rounds folder is refused, nothing created', refused.status === 1 && refused.stderr.includes('still carries bug-reports/') && refused.stderr.includes('nothing created') && !existsSync(join(product, '.claude', 'worktrees', slugForBranch('round/refused'))), `${refused.stdout}\n${refused.stderr}`);
} finally {
	rmSync(recordsRoot, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall arms green');
process.exit(failures ? 1 : 0);
