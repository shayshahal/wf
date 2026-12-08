// deliver-records.selfcheck.ts — node deliver-records.selfcheck.ts → exit 0 when green.
// `wf deliver` for a project whose round folders live in a records repository (records.ts), through the
// real CLI dispatcher with a fake `gh` (as deliver-recovery.selfcheck.ts): the record is published to the
// records branch before the product, the product carries an empty `Round-Record` trailer commit and the PR
// body a `Round record:` line, and an interruption after the records push (the PR create fails) resumes
// without a second records commit, trailer or PR. Local bare remotes behind GitHub urls; no network.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { approvalIdentity, trackerNotePath } from './content-identity.ts';
import { mountDir, mountRecords, recordsForCheck } from '../round/records.ts';

const ROOT = mkdtempSync(join(tmpdir(), 'wf-deliver-records-'));
const BRANCH = 'fix/108';
const FOLDER = 'bug-reports/fix-108';
const RECORDS_URL = 'https://github.com/o/memory.git';
const GITHUB = 'https://github.com/o/r.git';
const RECORDS = { repo: 'github.com/o/memory', branch: 'main' };
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('T3_') && !k.startsWith('T3CODE_')));
ENV.GIT_CONFIG_GLOBAL = join(ROOT, 'gitconfig');
ENV.GIT_CONFIG_SYSTEM = ENV.GIT_CONFIG_GLOBAL;
for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
process.env.GIT_CONFIG_GLOBAL = ENV.GIT_CONFIG_GLOBAL;
process.env.GIT_CONFIG_SYSTEM = ENV.GIT_CONFIG_GLOBAL;
recordsForCheck(RECORDS);

let failures = 0;
const check = (name: string, ok: unknown, detail = '') => {
	console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${ok ? '' : ` — ${detail}`}`);
	if (!ok) failures++;
};
const git = (cwd: string, ...args: string[]) => {
	const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: ENV });
	if (r.status !== 0) throw new Error(`git ${args.join(' ')} in ${cwd}: ${r.stderr}`);
	return r.stdout.trim();
};
const write = (path: string, text: string) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); };

// The real dispatcher with the fixture's records repository and a fake gh over a JSON file.
const HARNESS = `
import { run } from ${JSON.stringify(pathToFileURL(fileURLToPath(new URL('../run.ts', import.meta.url))).href)};
import { recordsForCheck } from ${JSON.stringify(pathToFileURL(fileURLToPath(new URL('../round/records.ts', import.meta.url))).href)};
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
recordsForCheck(${JSON.stringify(RECORDS)});
const file = process.env.WF_TEST_REMOTE;
const mode = process.env.WF_TEST_GH_MODE || 'ok';
const read = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { prs: [], create: 0, edit: 0, bodies: [] });
const head = (cwd) => execFileSync('git', ['-C', cwd, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const gh = (args, cwd) => {
  const r = read();
  if (args[0] === 'pr' && args[1] === 'list') return { status: 0, stdout: JSON.stringify(r.prs.map((p) => ({ ...p, headRefOid: head(cwd), baseRefOid: execFileSync('git', ['-C', cwd, 'rev-parse', 'origin/dev'], { encoding: 'utf8' }).trim() }))), stderr: '' };
  if (args[0] === 'pr' && args[1] === 'create') {
    if (mode === 'create-fail') return { status: 1, stdout: '', stderr: 'connection reset' };
    r.create++; r.bodies.push(readFileSync(args[args.indexOf('--body-file') + 1], 'utf8'));
    r.prs.push({ number: 108, url: 'https://github.com/o/r/pull/108', state: 'OPEN', headRefName: ${JSON.stringify(BRANCH)}, baseRefName: 'dev', isCrossRepository: false, mergeable: 'MERGEABLE' });
    writeFileSync(file, JSON.stringify(r)); return { status: 0, stdout: 'https://github.com/o/r/pull/108\\n', stderr: '' };
  }
  if (args[0] === 'pr' && args[1] === 'edit') { r.edit++; r.bodies.push(readFileSync(args[args.indexOf('--body-file') + 1], 'utf8')); writeFileSync(file, JSON.stringify(r)); return { status: 0, stdout: '', stderr: '' }; }
  return { status: 1, stdout: '', stderr: 'fake gh: unhandled ' + args.join(' ') };
};
await run(['deliver'], { gh });
`;
writeFileSync(join(ROOT, 'harness.mjs'), HARNESS);
const deliver = (work: string, remote: string, mode = 'ok') => {
	const r = spawnSync(process.execPath, [join(ROOT, 'harness.mjs')], { cwd: work, env: { ...ENV, WF_TEST_REMOTE: remote, WF_TEST_GH_MODE: mode }, encoding: 'utf8' });
	return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};

const TICKET = ['# JX-108 — the thing', '## Intent', '', '- the thing', '', '## Verification', '| # | case | files | check |', '|---|---|---|---|', '| 1 | fix(x): y | a.ts | — |', ''].join('\n');
const ASSESSMENT = ['# JX-108 — assessment', 'Verdict: clean', '', '## Intent', '- the thing: met: a.ts:1 \u00b7 before: broken \u00b7 after: fixed'].join('\n');

// A round at step pr with T2 approved, its folder in the records mount.
function makeRound(name: string, o: { commitRounds?: boolean } = {}) {
	const root = join(ROOT, name);
	const records = join(root, 'records.git');
	const origin = join(root, 'origin.git');
	const work = join(root, 'work');
	mkdirSync(root, { recursive: true });
	writeFileSync(ENV.GIT_CONFIG_GLOBAL!, `[user]\n\tname = wf\n\temail = wf@selfcheck\n[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n[url "${pathToFileURL(records).href}"]\n\tinsteadOf = ${RECORDS_URL}\n`);
	git(root, 'init', '-q', '--bare', records);
	const seed = join(root, 'seed');
	git(root, 'init', '-q', '-b', 'main', seed);
	write(join(seed, 'fix-old', 'AGREEMENT.md'), '# old\n');
	git(seed, 'add', '-A');
	git(seed, 'commit', '-qm', 'old round');
	git(seed, 'push', '-q', records, 'main');
	git(root, 'init', '-q', '--bare', origin);
	git(root, 'init', '-q', '-b', 'dev', work);
	write(join(work, 'README.md'), 'base\n');
	write(join(work, '.gitignore'), '/bug-reports/\n');
	git(work, 'add', '-A');
	git(work, 'commit', '-qm', 'base');
	git(work, 'remote', 'add', 'origin', GITHUB);
	git(work, 'config', `url.${pathToFileURL(origin).href}.insteadOf`, GITHUB);
	git(work, 'push', '-q', '-u', 'origin', 'dev');
	git(work, 'checkout', '-q', '-b', BRANCH);
	write(join(work, 'a.ts'), 'export const a = 1;\n');
	git(work, 'add', '-A');
	git(work, 'commit', '-qm', 'fix(x): y');
	const mounted = mountRecords(work);
	if (mounted.kind === 'refused') throw new Error(mounted.why);
	if (o.commitRounds) {
		// A commit that carries a file under the rounds folder, made without touching the mount (plumbing).
		const env = { ...ENV, GIT_INDEX_FILE: join(root, 'stray-index') };
		const run = (args: string[], input?: string) => spawnSync('git', ['-C', work, ...args], { encoding: 'utf8', env, input }).stdout.trim();
		run(['read-tree', 'HEAD']);
		run(['update-index', '--add', '--cacheinfo', `100644,${run(['hash-object', '-w', '--stdin'], 'committed by hand\n')},bug-reports/stray/NOTES.md`]);
		const commit = run(['commit-tree', run(['write-tree']), '-p', 'HEAD', '-m', 'notes']);
		git(work, 'update-ref', `refs/heads/${BRANCH}`, commit);
	}
	write(join(work, FOLDER, 'TICKET.md'), TICKET);
	write(join(work, FOLDER, 'ASSESSMENT.md'), `head: ${git(work, 'rev-parse', 'HEAD')}\n${ASSESSMENT}`);
	write(join(work, FOLDER, 'proof', 'after-1.png'), 'png');
	write(join(work, '.wf', 'state.json'), `${JSON.stringify({ wf_version: 3, round: BRANCH, class: 'A', id: 'JX-108', ids: ['JX-108'], folder: FOLDER, base: 'dev', step: 'pr', made_by: 'kit', ticket_changes: [{ from: 'JX-107', to: 'JX-108', at: '2026-12-08T10:00:00.000Z' }] }, null, 2)}\n`);
	const identity = approvalIdentity(work, FOLDER, trackerNotePath(FOLDER));
	write(join(work, FOLDER, 'REVIEW.md'), `round: ${BRANCH}\nbase: dev\ncontent-sha: ${identity.worktree}\nhead-sha: ${identity.head}\n\nverdict: approved\n`);
	return { work, records, origin, remote: join(root, 'remote.json') };
}
const recordCommits = (records: string) => git(records, 'log', '--format=%s', 'main', '--', 'fix-108').split('\n').filter(Boolean);
const state = (work: string) => JSON.parse(readFileSync(join(work, '.wf', 'state.json'), 'utf8'));

try {
	const f = makeRound('main');
	const first = deliver(f.work, f.remote, 'create-fail');
	check('an interrupted delivery (gh pr create fails) has already published the record, before the PR', first.code !== 0 && recordCommits(f.records).length === 1 && /round record fix-108 pushed to github\.com\/o\/memory main/.test(first.out), first.out);
	check('…the record files only: no REVIEW.md, no evidence', git(f.records, 'ls-tree', '-r', '--name-only', 'main', '--', 'fix-108').split('\n').sort().join(',') === 'fix-108/ASSESSMENT.md,fix-108/TICKET.md');
	const sha = state(f.work).records?.sha as string;
	check('…its receipt is in state, and the product branch carries the Round-Record trailer commit', /^[a-f0-9]{40}$/.test(sha ?? '') && git(f.work, 'log', '-1', '--format=%(trailers:key=Round-Record,valueonly)').trim() === `o/memory@${sha}:fix-108` && git(f.work, 'log', '-1', '--format=%s') === 'JX-108: round record fix-108', JSON.stringify(state(f.work).records));
	check('…an empty commit: the product branch has no rounds folder', git(f.work, 'diff', '--name-only', 'origin/dev...HEAD') === 'a.ts');

	const second = deliver(f.work, f.remote);
	const remote = JSON.parse(readFileSync(f.remote, 'utf8'));
	check('the retry opens the PR', second.code === 0 && remote.create === 1, second.out);
	check('…without a second records commit or trailer commit', recordCommits(f.records).length === 1 && git(f.work, 'log', '--format=%s', 'origin/dev..HEAD').split('\n').filter((s) => s.includes('round record')).length === 1 && /already on github\.com\/o\/memory/.test(second.out), second.out);
	const body = remote.bodies.at(-1) ?? '';
	check('the PR body links the record in place of the folder', body.includes(`Round record: [fix-108@${sha.slice(0, 12)}](https://github.com/o/memory/tree/${sha}/fix-108)`) && !body.includes('Round folder:'), body.slice(0, 400));
	check('the PR body says the ticket changed during the round (#276 review M1)', body.includes('\nTicket changed during the round: JX-107 → JX-108 (2026-12-08)\n'), body.slice(0, 400));
	check('the product pushed is the branch with the trailer commit', git(f.origin, 'rev-parse', BRANCH) === git(f.work, 'rev-parse', 'HEAD'));
	check('the round\'s mount is at the published record', git(mountDir(f.work), 'rev-parse', 'HEAD') === sha);

	const g = makeRound('rounds-in-branch', { commitRounds: true });
	const refused = deliver(g.work, g.remote);
	check('a branch that commits files under the rounds folder is refused before anything is published', refused.code === 2 && refused.out.includes('under bug-reports/') && recordCommits(g.records).length === 0, refused.out);

	const h = makeRound('foreign');
	write(join(mountDir(h.work), 'fix-old', 'AGREEMENT.md'), '# old, edited\n');
	const foreign = deliver(h.work, h.remote);
	check('a mount that changes another round\'s folder is refused before anything is published', foreign.code === 2 && foreign.out.includes('outside this round\'s folder') && recordCommits(h.records).length === 0, foreign.out);

	const u = makeRound('unmounted');
	rmSync(join(u.work, 'bug-reports', '.git'), { force: true });
	const unmounted = deliver(u.work, u.remote);
	check('a round folder that is not the records mount is refused, naming wf records', unmounted.code === 2 && unmounted.out.includes('wf records'), unmounted.out);
} catch (error) {
	failures++;
	console.log(`  FAIL threw: ${error instanceof Error ? error.stack : String(error)}`);
}
recordsForCheck(undefined);
if (failures) { console.log(`${failures} failure(s); fixtures left in ${ROOT}`); process.exit(1); }
console.log('deliver-records: green');
