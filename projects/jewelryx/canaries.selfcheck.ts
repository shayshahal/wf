// Checks canaryVerdict (verify's output → a verdict), canaryGap (when the flow canaries hold delivery), and
// runCanaries with too little free memory for the base's stack, on a stand-in for the repo's verify.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { plug, seams } from '../../src/seams.ts';
import { baseStackGuard, canaryGap, canaryVerdict, needsCanaries, runCanaries } from './canaries.ts';
import type { CanaryRecord } from './canaries.ts';

let failed = 0;
const check = (name: string, ok: boolean, detail = '') => { if (!ok) { failed++; console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`); } };

// verify's own lines (docs/agents/verify-jewelryx/verify-suite.mjs), as a 2026-12-20 run printed them.
const A = '[marketplace] › marketplace-auction.spec.ts › MKT-030-auc-bid-notify — a raise updates the seller';
const B = '[user-orders] › orders-placed.spec.ts › ORD-015-int-processing — J-PL-INT opens at «הזמנה בטיפול»';
const green = ['test list verification/smoke/flow-canaries.txt: 25 ids, each matched', '25 tests · 25 passed · 0 failed · 0 flaky · 0 skipped/did not run · 655 s', '', 'no failures: nothing to compare with the base'].join('\n');
const compared = (verdicts: string[], counts: string) => ['25 tests · 23 passed · 2 failed · 0 flaky · 0 skipped/did not run · 700 s', `FAILED ${A}`, '       Error: bid-accepted-dialog', `FAILED ${B}`, '       Error: cart toast', '', 'failure                                                       verdict', ...verdicts, '', counts].join('\n');

const v1 = canaryVerdict(green, 0);
check('a green run is green', v1.kind === 'green' && v1.summary.startsWith('25 tests'), JSON.stringify(v1));

const v2 = canaryVerdict(compared([`NEW ${A}`, '      → NEW — not failing on base (base: passed)', `    ${B}`, '      → already failing on base (base: failed: cart toast)'], '1 new · 1 already failing on base · 0 not on base · 0 no base verdict'), 1);
check('a canary green on the base and red here is new; the other is the base\'s', v2.kind === 'new' && v2.fresh.length === 1 && v2.fresh[0] === A && v2.kind === 'new' && v2.baseRed.length === 1 && v2.baseRed[0] === B, JSON.stringify(v2));

const v3 = canaryVerdict(compared([`    ${A}`, '      → already failing on base', `    ${B}`, '      → already failing on base'], '0 new · 2 already failing on base · 0 not on base · 0 no base verdict'), 0);
check('reds the base shares are not new', v3.kind === 'base-red' && v3.baseRed.length === 2, JSON.stringify(v3));

const v4 = canaryVerdict(compared([`    ${A}`, '      → no base verdict', `    ${B}`, '      → already failing on base'], '0 new · 1 already failing on base · 0 not on base · 1 no base verdict'), 2);
check('a missing base verdict is no verdict', v4.kind === 'unknown', JSON.stringify(v4));

const v5 = canaryVerdict('control-jewelryx verify: --test-list verification/smoke/flow-canaries.txt: 1 of 25 ids match no test (renamed, moved or removed?); nothing ran:\n  [x] › y › z', 2);
check('a list that matches no test is no verdict, and says why', v5.kind === 'unknown' && v5.summary.includes('[x] › y › z'), JSON.stringify(v5));

const v6 = canaryVerdict('control-jewelryx verify: no stack URLs: set B2B_URL …', 2);
check('a run with no stack is no verdict', v6.kind === 'unknown' && v6.summary.includes('no stack URLs'), JSON.stringify(v6));

check('product code needs the canaries', needsCanaries(['packages/frontend/b2b/src/routes/cart/+page.svelte']));
check('a helper needs the canaries', needsCanaries(['verification/tests/support/cart-pay.ts']));
check('the suite seed needs the canaries', needsCanaries(['JewelryX-Tools/Doc-to-Tests/gate/seed-b2b-owner.py']));
check('docs alone need none', !needsCanaries(['docs/agents/jira.md', 'AGENTS.md']));

const record = (verdict: CanaryRecord['verdict'], content = 'tree:abc'): CanaryRecord => ({ ts: '2026-12-20T00:00:00Z', base: 'origin/refactor/business-transactions', mergeBase: 'a7038afac9', content, verdict });
const product = ['packages/backend/app/x.py'];
check('no list in the checkout: no gate', canaryGap({ hasList: false, changed: product, record: null, content: 'tree:abc' }) === null);
check('a docs-only round: no gate', canaryGap({ hasList: true, changed: ['docs/x.md'], record: null, content: 'tree:abc' }) === null);
const g1 = canaryGap({ hasList: true, changed: product, record: null, content: 'tree:abc' });
check('never ran: refused, naming wf canaries', !!g1 && g1.includes('wf canaries'), String(g1));
const g2 = canaryGap({ hasList: true, changed: product, record: record({ kind: 'green', summary: '' }, 'tree:old'), content: 'tree:new' });
check('ran on other code: refused', !!g2 && g2.includes('other code'), String(g2));
check('green on this code: delivers', canaryGap({ hasList: true, changed: product, record: record({ kind: 'green', summary: '' }), content: 'tree:abc' }) === null);
check('red only where the base is red too: delivers', canaryGap({ hasList: true, changed: product, record: record({ kind: 'base-red', summary: '', baseRed: [B] }), content: 'tree:abc' }) === null);
const g3 = canaryGap({ hasList: true, changed: product, record: record({ kind: 'new', summary: '', fresh: [A], baseRed: [] }), content: 'tree:abc' });
check('a new red: refused, naming the test', !!g3 && g3.includes(A) && g3.includes('green on origin/refactor/business-transactions'), String(g3));
const g4 = canaryGap({ hasList: true, changed: product, record: record({ kind: 'unknown', summary: 'no stack URLs' }), content: 'tree:abc' });
check('no verdict: refused', !!g4 && g4.includes('no verdict'), String(g4));
check('an unreadable identity: refused', canaryGap({ hasList: true, changed: product, record: record({ kind: 'green', summary: '' }), content: null }) !== null);

// The guard reads the memory at each step of making the base's stack, and only there.
{
	const free = [9, 9, 9, 3];
	let reads = 0;
	const guard = baseStackGuard(6, () => free[reads++]);
	check('before the base stack nothing is read', guard('  · 1 passed\n── against the base\n') === null && reads === 0);
	guard('base stack: STARTING at a703\n  · pnpm in');
	const cut = reads;
	guard('stall\n');
	check('a line cut between two chunks counts once, when it ends', cut === 0 && reads - cut === 1);
	guard('  · build the shared packages\n  · install verification/\n');
	const short = guard('  · seed jewelryx_x_verify_base\n');
	check('memory that fell during the preparation stops it at the last step', short?.freeGb === 3 && short.needGb === 6, JSON.stringify(short));
	check('a reused base stack starts nothing: not read', baseStackGuard(6, () => 0)('base stack: REUSED at a703\n  · x\n') === null);
	check('no limit set: never stopped', baseStackGuard(null, () => 0)('base stack: STARTING at a703\n  · seed x\n') === null);
}

// `wf canaries` itself, in a small repository whose verify prints what the real one does and leaves a file
// where the real one starts the base's servers.
const repo = mkdtempSync(join(tmpdir(), 'wf-canaries-'));
const home = process.cwd();
const project = seams.project;
const git = (...args: string[]) => { const r = spawnSync('git', ['-C', repo, '-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); };
const put = (file: string, text: string) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); };
const VERIFY = `import { writeFileSync, existsSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const wait = (ms) => spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},' + ms + ')'], { windowsHide: true });
if (process.argv.includes('--base-down')) { writeFileSync('.wf/base-down', ''); rmSync('.wf/prepared', { force: true }); console.log('base stack: stopped 0 server(s)'); process.exit(0); }
console.log(${JSON.stringify(compared([], '').split('\n').slice(0, 5).join('\n'))});
console.log('base stack: STARTING at 0123456789 in x');
writeFileSync('.wf/prepared', '');
console.log('  · pnpm install');
wait(4000);
console.log('  · seed x');
writeFileSync('.wf/second-stack', '');
console.log('base stack: up in 1 s');
console.log('NEW ${A}');
console.log('1 new · 1 already failing on base · 0 not on base · 0 no base verdict');
process.exit(1);
`;
const canaries = async (stackMemoryGb?: number) => {
	for (const f of ['base-down', 'second-stack', 'logs']) rmSync(join(repo, '.wf', f), { recursive: true, force: true });
	plug({ project: stackMemoryGb === undefined ? {} : { stackMemoryGb } });
	const said: string[] = [];
	const { log, error } = console;
	console.log = console.error = (...a: unknown[]) => { said.push(a.join(' ')); };
	try { await runCanaries([]); } finally { console.log = log; console.error = error; }
	const exit = process.exitCode;
	process.exitCode = 0;
	return { exit, said: said.join('\n'), secondStack: existsSync(join(repo, '.wf', 'second-stack')), record: JSON.parse(readFileSync(join(repo, '.wf', 'logs', 'canaries.json'), 'utf8')) as CanaryRecord, log: readFileSync(join(repo, '.wf', 'logs', 'canaries.log'), 'utf8') };
};
try {
	git('init', '-q');
	put('.gitignore', '.wf/\n');
	put('verification/smoke/flow-canaries.txt', `${A}\n${B}\n`);
	put('docs/agents/verify-jewelryx/control-jewelryx.mjs', VERIFY);
	git('add', '-A');
	git('commit', '-qm', 'base');
	git('update-ref', 'refs/remotes/origin/dev', 'HEAD');
	mkdirSync(join(repo, '.wf'), { recursive: true });
	process.chdir(repo);

	const short = await canaries(1_000_000); // more than any machine has free
	check('too little memory: the second stack never starts', !short.secondStack, short.log);
	check('what verify prepared for it is removed by verify itself', existsSync(join(repo, '.wf', 'base-down')) && !existsSync(join(repo, '.wf', 'prepared')));
	const v = short.record.verdict;
	check('the run on this stack is kept, as neither green nor new', v.kind === 'base-skipped' && v.red.join() === [A, B].join() && v.summary.startsWith('25 tests · 23 passed · 2 failed') && short.exit === 2, JSON.stringify(v));
	check('the message names the free and the needed memory and the reds', /\d+\.\d GB of memory was free and a second stack needs 1000000 GB/.test(short.said) && short.said.includes(A) && short.said.includes(B), short.said);
	const gap = canaryGap({ hasList: true, changed: product, record: short.record, content: short.record.content });
	check('delivery waits, and says the comparison is what is missing', !!gap && gap.includes('not compared with origin/dev') && gap.includes('GB of memory was free') && !gap.includes('green on'), String(gap));

	const plain = await canaries();
	check('no limit set: the base stack starts and is compared, as before', plain.secondStack && plain.record.verdict.kind === 'new' && plain.exit === 1, JSON.stringify(plain.record.verdict));
	const enough = await canaries(0.001);
	check('enough memory: the same', enough.secondStack && enough.record.verdict.kind === 'new', JSON.stringify(enough.record.verdict));
} finally {
	process.chdir(home);
	plug({ project });
	rmSync(repo, { recursive: true, force: true });
}

if (failed) { console.log(`${failed} FAILURE(S)`); process.exit(1); }
console.log('canaries: all checks passed');
