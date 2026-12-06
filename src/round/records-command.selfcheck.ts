// records-command.selfcheck.ts — node records-command.selfcheck.ts → exit 0 when green.
// `wf records`, `wf records seed` and `wf records move` through the real CLI dispatcher (records-command.ts),
// against local bare remotes behind GitHub urls: a checkout with no round gets its mount; a seed copies
// the record files (and cited non-record ones) once and tops up; a round published before the move keeps a
// current T2 approval through it, and deliver then replaces its earlier push. No network.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { approvalIdentity, trackerNotePath } from '../gates/content-identity.ts';
import { approvalBinding } from '../gates/review-format.ts';
import { approvedIdentity } from '../gates/approval-carry.ts';
import { citedPaths, seedSelection } from './records-command.ts';
import { isMounted, mountDir, recordsForCheck } from './records.ts';

const ROOT = mkdtempSync(join(tmpdir(), 'wf-records-command-'));
const RECORDS = { repo: 'github.com/o/memory', branch: 'main' };
const RECORDS_URL = 'https://github.com/o/memory.git';
const GITHUB = 'https://github.com/o/r.git';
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
const config = (records: string) => writeFileSync(ENV.GIT_CONFIG_GLOBAL!, `[user]\n\tname = wf\n\temail = wf@selfcheck\n[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n[url "${pathToFileURL(records).href}"]\n\tinsteadOf = ${RECORDS_URL}\n`);

const HARNESS = `
import { run } from ${JSON.stringify(pathToFileURL(fileURLToPath(new URL('../run.ts', import.meta.url))).href)};
import { recordsForCheck } from ${JSON.stringify(pathToFileURL(fileURLToPath(new URL('./records.ts', import.meta.url))).href)};
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
recordsForCheck(${JSON.stringify(RECORDS)});
const file = process.env.WF_TEST_REMOTE;
const read = () => (file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { prs: [], create: 0, bodies: [] });
const head = (cwd) => execFileSync('git', ['-C', cwd, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const gh = (args, cwd) => {
  const r = read();
  if (args[1] === 'list') return { status: 0, stdout: JSON.stringify(r.prs.map((p) => ({ ...p, headRefOid: head(cwd), baseRefOid: execFileSync('git', ['-C', cwd, 'rev-parse', 'origin/dev'], { encoding: 'utf8' }).trim() }))), stderr: '' };
  if (args[1] === 'create') { r.create++; r.bodies.push(readFileSync(args[args.indexOf('--body-file') + 1], 'utf8')); r.prs.push({ number: 7, url: 'https://github.com/o/r/pull/7', state: 'OPEN', headRefName: process.env.WF_TEST_BRANCH, baseRefName: 'dev', isCrossRepository: false, mergeable: 'MERGEABLE' }); writeFileSync(file, JSON.stringify(r)); return { status: 0, stdout: 'https://github.com/o/r/pull/7\\n', stderr: '' }; }
  return { status: 1, stdout: '', stderr: 'fake gh: unhandled ' + args.join(' ') };
};
await run(JSON.parse(process.env.WF_TEST_ARGS), { gh });
`;
writeFileSync(join(ROOT, 'harness.mjs'), HARNESS);
const wf = (cwd: string, args: string[], extra: Record<string, string> = {}) => {
	const r = spawnSync(process.execPath, [join(ROOT, 'harness.mjs')], { cwd, env: { ...ENV, WF_TEST_ARGS: JSON.stringify(args), ...extra }, encoding: 'utf8' });
	return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};

try {
	// ── pure ──
	check('citedPaths: the rounds-folder paths a text names, without trailing punctuation', [...citedPaths('see bug-reports/fix-a/repro/out.txt. and bug-reports/fix-b/AGREEMENT.md:12')].join(',') === 'bug-reports/fix-a/repro/out.txt,bug-reports/fix-b/AGREEMENT.md');
	check('seedSelection: root files, record files, and cited files; not other evidence', seedSelection(['bug-reports/README.md', 'bug-reports/fix-a/AGREEMENT.md', 'bug-reports/fix-a/run.log', 'bug-reports/fix-a/proof/x.png', 'bug-reports/fix-a/repro/out.txt', 'docs/x.md'], new Set(['bug-reports/fix-a/repro/out.txt'])).join(',') === 'bug-reports/README.md,bug-reports/fix-a/AGREEMENT.md,bug-reports/fix-a/repro/out.txt');

	// ── seed, and `wf records` in a checkout with no round ──
	const s = join(ROOT, 'seed-case');
	const records = join(s, 'records.git');
	mkdirSync(s, { recursive: true });
	config(records);
	git(s, 'init', '-q', '--bare', records);
	const product = join(s, 'product');
	git(s, 'init', '-q', '-b', 'dev', product);
	write(join(product, 'bug-reports', 'README.md'), '# rounds\n');
	write(join(product, 'bug-reports', 'fix-a', 'AGREEMENT.md'), '# a\n');
	write(join(product, 'bug-reports', 'fix-a', 'run.log'), 'log\n');
	write(join(product, 'bug-reports', 'fix-a', 'proof', 'x.png'), 'png');
	write(join(product, 'bug-reports', 'fix-a', 'repro', 'out.txt'), 'output\n');
	write(join(product, 'packages', 'a.ts'), '// measured in bug-reports/fix-a/repro/out.txt.\n');
	git(product, 'add', '-A');
	git(product, 'commit', '-qm', 'base');
	const dry = wf(product, ['records', 'seed', 'dev', '--dry-run']);
	check('seed --dry-run says what it would add and pushes nothing', dry.code === 0 && /3 go to github\.com\/o\/memory \(1 of them cited/.test(dry.out) && /3 to add/.test(dry.out) && git(records, 'for-each-ref') === '', dry.out);
	const seeded = wf(product, ['records', 'seed', 'dev']);
	check('seed pushes the record files, the root files and the cited evidence onto a new main', seeded.code === 0 && git(records, 'ls-tree', '-r', '--name-only', 'main').split('\n').sort().join(',') === 'README.md,fix-a/AGREEMENT.md,fix-a/repro/out.txt' && git(records, 'log', '-1', '--format=%B', 'main').includes('Seeded-From: '), seeded.out);
	const again = wf(product, ['records', 'seed', 'dev']);
	check('a repeat adds nothing', again.code === 0 && /0 to add/.test(again.out) && git(records, 'rev-list', '--count', 'main') === '1', again.out);
	write(join(product, 'bug-reports', 'fix-b', 'TICKET.md'), '# b\n');
	git(product, 'add', '-A');
	git(product, 'commit', '-qm', 'late merge');
	const topUp = wf(product, ['records', 'seed', 'dev']);
	check('a later seed tops up what changed since', topUp.code === 0 && /1 to add/.test(topUp.out) && git(records, 'rev-list', '--count', 'main') === '2' && git(records, 'ls-tree', '--name-only', 'main').includes('fix-b'), topUp.out);
	const tracked = wf(product, ['records']);
	check('`wf records` refuses a checkout that still tracks the rounds folder', tracked.code === 1 && tracked.out.includes('still tracks bug-reports/'), tracked.out);
	git(product, 'rm', '-r', '-q', 'bug-reports');
	write(join(product, '.gitignore'), '/bug-reports/\n');
	git(product, 'add', '-A');
	git(product, 'commit', '-qm', 'cut over');
	const mounted = wf(product, ['records']);
	check('`wf records` mounts the records in a checkout with no round (a person\'s clone, a verification checkout)', mounted.code === 0 && isMounted(product) && existsSync(join(product, 'bug-reports', 'fix-a', 'AGREEMENT.md')) && !existsSync(join(product, '.wf')), mounted.out);
	const refreshed = wf(product, ['records']);
	check('…and a repeat refreshes it', refreshed.code === 0 && refreshed.out.includes('records: bug-reports/ is github.com/o/memory at'), refreshed.out);

	// ── move ──
	const FOLDER = 'bug-reports/fix-m';
	const BRANCH = 'fix/m';
	function makeRound(name: string, o: { stale?: boolean } = {}) {
		const root = join(ROOT, name);
		const rec = join(root, 'records.git');
		const origin = join(root, 'origin.git');
		const work = join(root, 'work');
		mkdirSync(root, { recursive: true });
		config(rec);
		git(root, 'init', '-q', '--bare', rec);
		const seed = join(root, 'seed');
		git(root, 'init', '-q', '-b', 'main', seed);
		write(join(seed, 'fix-other', 'AGREEMENT.md'), '# other\n');
		git(seed, 'add', '-A');
		git(seed, 'commit', '-qm', 'seed');
		git(seed, 'push', '-q', rec, 'main');
		git(root, 'init', '-q', '--bare', origin);
		git(root, 'init', '-q', '-b', 'dev', work);
		write(join(work, 'README.md'), 'base\n');
		write(join(work, 'bug-reports', 'fix-other', 'AGREEMENT.md'), '# other\n');
		git(work, 'add', '-A');
		git(work, 'commit', '-qm', 'base');
		git(work, 'remote', 'add', 'origin', GITHUB);
		git(work, 'config', `url.${pathToFileURL(origin).href}.insteadOf`, GITHUB);
		git(work, 'push', '-q', '-u', 'origin', 'dev');
		git(work, 'checkout', '-q', '-b', BRANCH);
		write(join(work, 'a.ts'), 'export const a = 1;\n');
		git(work, 'add', '-A');
		git(work, 'commit', '-qm', 'fix(x): y');
		write(join(work, FOLDER, 'TICKET.md'), ['# JX-7 — m', '## Intent', '', '- the thing', ''].join('\n'));
		write(join(work, FOLDER, 'ASSESSMENT.md'), `head: ${git(work, 'rev-parse', 'HEAD')}\n# JX-7 — assessment\nVerdict: clean\n\n## Intent\n- the thing: met: a.ts:1 \u00b7 before: broken \u00b7 after: fixed\n`);
		git(work, 'add', '--', FOLDER);
		git(work, 'commit', '-qm', 'JX-7: round folder: ticket, agreement, assessment, repro');
		git(work, 'push', '-q', '-u', 'origin', BRANCH);
		write(join(work, FOLDER, 'proof', 'after-1.png'), 'png');
		write(join(work, '.wf', 'state.json'), `${JSON.stringify({ wf_version: 3, round: BRANCH, class: 'A', id: 'JX-7', ids: ['JX-7'], folder: FOLDER, base: 'origin/dev', step: 'pr', made_by: 'kit' }, null, 2)}\n`);
		write(join(work, '.wf', '.gitignore'), '*\n');
		const v1 = approvalIdentity(work, FOLDER, trackerNotePath(FOLDER), null);
		write(join(work, FOLDER, 'REVIEW.md'), `round: ${BRANCH}\nbase: origin/dev\ncontent-sha: ${v1.worktree}\nhead-sha: ${v1.head}\n\nverdict: approved\n`);
		if (o.stale) {
			write(join(work, 'b.ts'), 'export const b = 2;\n');
			git(work, 'add', 'b.ts');
			git(work, 'commit', '-qm', 'after T2');
		}
		// The cut-over lands on origin/dev: the rounds folder leaves the product.
		const cut = join(root, 'cut');
		git(root, 'clone', '-q', '-b', 'dev', origin, cut);
		git(cut, 'rm', '-r', '-q', 'bug-reports');
		write(join(cut, '.gitignore'), '/bug-reports/\n');
		git(cut, 'add', '-A');
		git(cut, 'commit', '-qm', 'rounds leave the repository');
		git(cut, 'push', '-q', 'origin', 'dev');
		return { work, origin, rec, pushed: git(work, 'rev-parse', 'HEAD') };
	}
	const m = makeRound('move');
	const moved = wf(m.work, ['records', 'move']);
	check('move: the branch is on the cut-over base, with only its product changes', moved.code === 0 && git(m.work, 'diff', '--name-only', 'origin/dev...HEAD') === 'a.ts' && git(m.work, 'ls-tree', '--name-only', 'HEAD', '--', 'bug-reports') === '', moved.out);
	check('…the round\'s folder is in the records mount, paperwork and evidence too', isMounted(m.work) && ['TICKET.md', 'ASSESSMENT.md', 'REVIEW.md', 'proof/after-1.png'].every((f) => existsSync(join(m.work, FOLDER, f))) && existsSync(join(mountDir(m.work), 'fix-other', 'AGREEMENT.md')), moved.out);
	const binding = approvalBinding(readFileSync(join(m.work, FOLDER, 'REVIEW.md'), 'utf8'));
	const carry = JSON.parse(readFileSync(join(m.work, '.wf', 'state.json'), 'utf8')).approval_carry;
	check('…and the current T2 approval is carried to the new encoding', !!carry && carry.from.worktree === binding.contentSha && approvedIdentity(binding, carry, approvalIdentity(m.work, FOLDER, trackerNotePath(FOLDER))) && /carried/.test(moved.out), moved.out);
	check('a repeat has nothing to move', /already in the records mount/.test(wf(m.work, ['records', 'move']).out));
	const delivered = wf(m.work, ['deliver'], { WF_TEST_REMOTE: join(ROOT, 'move-remote.json'), WF_TEST_BRANCH: BRANCH });
	check('deliver then publishes the record and replaces the earlier push of the rewritten branch', delivered.code === 0 && git(m.origin, 'rev-parse', BRANCH) === git(m.work, 'rev-parse', 'HEAD') && git(m.rec, 'ls-tree', '--name-only', 'main').includes('fix-m') && git(m.origin, 'diff', '--name-only', `dev...${BRANCH}`) === 'a.ts', delivered.out);

	const st = makeRound('stale', { stale: true });
	const staleMove = wf(st.work, ['records', 'move']);
	check('a stale approval is not carried, and the move says a fresh T2 is needed', staleMove.code === 0 && isMounted(st.work) && /does not match/.test(staleMove.out) && !JSON.parse(readFileSync(join(st.work, '.wf', 'state.json'), 'utf8')).approval_carry, staleMove.out);
} catch (error) {
	failures++;
	console.log(`  FAIL threw: ${error instanceof Error ? error.stack : String(error)}`);
}
recordsForCheck(undefined);
if (failures) { console.log(`${failures} failure(s); fixtures left in ${ROOT}`); process.exit(1); }
console.log('records-command: green');
