// diff-size.selfcheck.ts — node src/gates/diff-size.selfcheck.ts → exit 0 when green. Pure arms only.
import { bucketOf, sizeLine, sizeOf } from './diff-size.ts';

let failures = 0;
const check = (name: string, cond: unknown, detail = '') => {
	console.log(cond ? `  ok   ${name}` : `  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
	if (!cond) failures++;
};

check('a source file is code', bucketOf('packages/backend/app/x.py', null) === 'code');
check('tests/, e2e/ and *.spec.ts are tests', ['packages/backend/tests/test_x.py', 'e2e/a.ts', 'src/lib/a.spec.ts', 'pkg/__tests__/b.js', 'x_test.go'].every((p) => bucketOf(p, null) === 'tests'));
check('a project pattern adds its own test folder', bucketOf('verification/runner/a.ts', /^verification\//) === 'tests' && bucketOf('verification/runner/a.ts', null) === 'code');
check('markdown is docs', bucketOf('docs/agents/x.md', null) === 'docs');
check('Windows separators count the same', bucketOf('packages\\backend\\tests\\a.py', null) === 'tests');

const numstat = ['10\t2\tsrc/a.ts', '400\t0\tsrc/a.spec.ts', '3\t1\tREADME.md', '-\t-\tassets/logo.png', '5\t5\tsrc/{old => tests}/b.ts', ''].join('\n');
const t = sizeOf(numstat, null);
check('sums per bucket; a binary file counts as a file', t.code.added === 10 && t.code.files === 2 && t.tests.added === 405 && t.tests.files === 2 && t.docs.files === 1, JSON.stringify(t));
check('the line names each non-empty bucket', sizeLine(t) === 'size: code +10 −2 (2 files) · tests +405 −5 (2 files) · docs +3 −1 (1 file)', sizeLine(t));
check('an empty diff says so', sizeLine(sizeOf('', null)) === 'size: no changes');

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall arms green');
process.exit(failures ? 1 : 0);
