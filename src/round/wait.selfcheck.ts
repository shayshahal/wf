// wait.selfcheck.ts — node src/round/wait.selfcheck.ts → exit 0 when green.
// `wf wait` returns the moment a run writes its end line, at once when it already has, and only after
// --timeout when it never does; it reads only the bytes a log added, across rewrites and encodings, and
// prints the exit status, the counts and the last lines (tooling audit 30.11–17.12, §5 item 2).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WF_ROOT } from '../paths.ts';
import { WAIT_EXIT_LINE, WAIT_TIMED_OUT, countsOf, duration, endStatus, parseWaitArgs, plainLine, waitExitCode, waitForRun, waitReport } from './wait.ts';
import type { WaitArgs } from './wait.ts';

let failures = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
	try { await fn(); console.log(`  ok   ${name}`); } catch (e) { failures++; console.log(`  FAIL ${name} — ${e instanceof Error ? e.message : String(e)}`); }
};
const dir = mkdtempSync(join(tmpdir(), 'wf-wait-'));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const args = (log: string, extra: Partial<WaitArgs> = {}): WaitArgs => ({ log, until: WAIT_EXIT_LINE, timeoutMs: 5000, lines: 15, ...extra });
const fast = { pollMs: 20 };

try {
	await check('arguments: defaults are the [exit N] line, 30 minutes and 15 lines', () => {
		const parsed = parseWaitArgs(['run.log']);
		assert.ok(parsed.ok);
		assert.deepEqual(parsed.args, { log: 'run.log', until: WAIT_EXIT_LINE, timeoutMs: 30 * 60_000, lines: 15 });
	});
	await check('arguments: --until, --timeout in minutes (decimals too) and --lines', () => {
		const parsed = parseWaitArgs(['--until', '^ready on (\\d+)', 'run.log', '--timeout', '0.5', '--lines', '0']);
		assert.ok(parsed.ok);
		assert.equal(parsed.args.until.source, '^ready on (\\d+)');
		assert.equal(parsed.args.timeoutMs, 30_000);
		assert.equal(parsed.args.lines, 0);
	});
	await check('arguments: refused with a reason (no log, two logs, bad regex, bad timeout, bad lines, missing value, unknown option)', () => {
		for (const [argv, said] of [
			[[], /name the log/], [['a', 'b'], /one log only/], [['a', '--until', '('], /not a regular expression/],
			[['a', '--timeout', '0'], /above 0/], [['a', '--timeout', 'soon'], /above 0/], [['a', '--lines', '-1'], /whole number/],
			[['a', '--timeout'], /needs a value/], [['a', '--pid', '9'], /unknown option --pid/],
		] as const) {
			const parsed = parseWaitArgs([...argv]);
			assert.ok(!parsed.ok, argv.join(' '));
			assert.match(parsed.error, said);
		}
	});
	await check('plainLine drops colour codes, a trailing CR, and progress redrawn before the last CR', () => {
		assert.equal(plainLine('\u001b[32m3 passed\u001b[0m\r'), '3 passed');
		assert.equal(plainLine(' 10%\r 50%\r100% done'), '100% done');
	});
	await check('endStatus reads the exit status from the first capture group, only when digits', () => {
		assert.deepEqual(endStatus('[exit 0]', WAIT_EXIT_LINE), { exit: 0 });
		assert.deepEqual(endStatus('[exit 137] ', WAIT_EXIT_LINE), { exit: 137 });
		assert.equal(endStatus('echo "[exit $?]"', WAIT_EXIT_LINE), null);
		assert.equal(endStatus('[exit 0] and more', WAIT_EXIT_LINE), null);
		assert.deepEqual(endStatus('==== 3 passed in 2.1s ====', /\d+ passed in/), { exit: null });
		assert.deepEqual(endStatus('server ready on port', /ready on (\w+)/), { exit: null });
	});
	await check('countsOf takes the last summary line, in the forms test runners print', () => {
		assert.equal(countsOf(['x', '=========== 1 failed, 41 passed, 2 skipped, 3 warnings in 3.20s ===========', '[exit 1]']), '1 failed, 41 passed, 2 skipped');
		assert.equal(countsOf([' Test Files  1 failed | 3 passed (4)', '      Tests  1 failed | 41 passed (42)', '   Duration  3.1s']), '1 failed, 41 passed');
		assert.equal(countsOf(['Tests:       2 failed, 40 passed, 42 total']), '2 failed, 40 passed');
		assert.equal(countsOf(['  5 passed (12.3s)']), '5 passed');
		assert.equal(countsOf(['collected 42 items', 'retried 2 errors', 'built in 3s']), null);
	});
	await check('duration reads as a person reads it', () => {
		assert.equal(duration(400), '0s');
		assert.equal(duration(45_000), '45s');
		assert.equal(duration(723_000), '12m 3s');
		assert.equal(duration(3_720_000), '1h 2m');
	});

	await check('a run that had already ended: returns at once, with its exit status and counts', async () => {
		const log = join(dir, 'done.log');
		writeFileSync(log, 'test a ... ok\n==== 1 failed, 9 passed in 1.0s ====\n[exit 1]\n');
		const t0 = Date.now();
		const result = await waitForRun(args(log, { timeoutMs: 60_000 }), { pollMs: 10_000 });
		assert.ok(Date.now() - t0 < 1000, 'it waited for a poll');
		assert.equal(result.kind, 'ended');
		assert.equal(waitExitCode(result), 1);
		const report = waitReport(result, args(log));
		assert.match(report, /^wf wait: the run had already ended \(exit 1\)$/m);
		assert.match(report, /^counts: 1 failed, 9 passed$/m);
		assert.match(report, /--- last 3 lines of .*done\.log ---\ntest a \.\.\. ok\n/);
	});
	await check('a run still writing: returns after its end line, not before', async () => {
		const log = join(dir, 'live.log');
		writeFileSync(log, '');
		// A separate process writes the log, as a background run does: lines, a pause, then its end line.
		const writer = spawn(process.execPath, ['-e', `
			const { appendFileSync } = require('node:fs');
			const log = ${JSON.stringify(log)};
			let n = 0;
			const t = setInterval(() => {
				if (++n <= 5) appendFileSync(log, 'line ' + n + '\\n');
				else { appendFileSync(log, '3 passed\\n[exit 0]\\n'); clearInterval(t); }
			}, 80);`], { stdio: 'ignore' });
		const result = await waitForRun(args(log), fast);
		if (writer.exitCode === null) await new Promise((resolve) => writer.once('exit', resolve));
		assert.equal(result.kind, 'ended');
		assert.equal(waitExitCode(result), 0);
		assert.deepEqual(result.tail, ['line 1', 'line 2', 'line 3', 'line 4', 'line 5', '3 passed', '[exit 0]']);
		assert.ok(result.waitedMs >= 300, `ended after ${result.waitedMs} ms, before the run did`);
	});
	await check('an end line split across two writes ends the wait only once complete', async () => {
		const log = join(dir, 'split.log');
		writeFileSync(log, 'work\n[exit 0');
		const pending = waitForRun(args(log), fast);
		await sleep(150);
		appendFileSync(log, ']\n');
		const result = await pending;
		assert.equal(result.kind, 'ended');
		assert.ok(result.waitedMs >= 100, 'ended on the unfinished line');
	});
	await check('a log that appears late is waited for', async () => {
		const log = join(dir, 'late.log');
		const pending = waitForRun(args(log), fast);
		await sleep(100);
		writeFileSync(log, '[exit 2]\n');
		const result = await pending;
		assert.equal(waitExitCode(result), 2);
	});
	await check('a log written again from the start (it shrank) is read from the start', async () => {
		const log = join(dir, 'again.log');
		writeFileSync(log, 'an earlier run that wrote a lot of output\n'.repeat(20));
		const pending = waitForRun(args(log), fast);
		await sleep(100);
		writeFileSync(log, 'new run\n[exit 5]\n');
		const result = await pending;
		assert.equal(waitExitCode(result), 5);
		assert.deepEqual(result.tail, ['new run', '[exit 5]']);
	});
	await check('UTF-16 (PowerShell redirection) and a UTF-8 character split across reads both decode', async () => {
		const wide = join(dir, 'wide.log');
		writeFileSync(wide, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('2 passed\r\n[exit 0]\r\n', 'utf16le')]));
		const r1 = await waitForRun(args(wide), fast);
		assert.equal(r1.kind, 'ended');
		assert.equal(countsOf(r1.tail), '2 passed');
		const split = join(dir, 'split8.log');
		const e = Buffer.from('é\n');
		writeFileSync(split, e.subarray(0, 1));
		const pending = waitForRun(args(split), fast);
		await sleep(80);
		appendFileSync(split, Buffer.concat([e.subarray(1), Buffer.from('[exit 0]\n')]));
		const r2 = await pending;
		assert.deepEqual(r2.tail, ['é', '[exit 0]']);
	});
	await check('--until with a summary line: ends there, with no exit status (wf wait exits 0)', async () => {
		const log = join(dir, 'until.log');
		writeFileSync(log, 'a\n==== 2 failed, 3 passed in 1.0s ====\n');
		const until = args(log, { until: /=+ .* in [\d.]+s =+/ });
		const result = await waitForRun(until, fast);
		assert.equal(result.kind, 'ended');
		assert.equal(waitExitCode(result), 0);
		assert.match(waitReport(result, until), /^wf wait: the run had already ended \(matched: ==== 2 failed, 3 passed in 1\.0s ====\)$/m);
	});
	await check('no end line before --timeout: 124, and the report says how long the log has been quiet', async () => {
		const log = join(dir, 'slow.log');
		writeFileSync(log, 'still going\n');
		const slow = args(log, { timeoutMs: 250, lines: 1 });
		const t0 = Date.now();
		const result = await waitForRun(slow, fast);
		assert.ok(Date.now() - t0 >= 250, 'gave up early');
		assert.ok(Date.now() - t0 < 2000, 'overran its timeout');
		assert.equal(result.kind, 'timeout');
		assert.equal(waitExitCode(result), WAIT_TIMED_OUT);
		const report = waitReport(result, slow);
		assert.match(report, /no end line \(.*\) in .*slow\.log after 0s; the log last grew 0s ago\./);
		assert.match(report, /Run wf wait again/);
		assert.match(report, /--- last 1 lines of .* ---\nstill going$/);
	});
	await check('no log at all before --timeout: says the log never appeared', async () => {
		const missing = args(join(dir, 'never.log'), { timeoutMs: 100 });
		const result = await waitForRun(missing, fast);
		assert.equal(result.kind, 'timeout');
		assert.match(waitReport(result, missing), /no log at .*never\.log after 0s\. Check that the run started/);
	});
	await check('the CLI: `wf wait` exits with the run\'s status, outside any checkout; bad arguments exit 2 with usage', () => {
		const log = join(dir, 'cli.log');
		writeFileSync(log, 'Tests  1 failed | 4 passed (5)\n[exit 1]\n');
		const ran = spawnSync(process.execPath, [join(WF_ROOT, 'wf.mjs'), 'wait', log, '--timeout', '1'], { cwd: dir, encoding: 'utf8' });
		assert.equal(ran.status, 1, ran.stderr);
		assert.match(ran.stdout, /the run had already ended \(exit 1\)\ncounts: 1 failed, 4 passed\n/);
		const bad = spawnSync(process.execPath, [join(WF_ROOT, 'wf.mjs'), 'wait'], { cwd: dir, encoding: 'utf8' });
		assert.equal(bad.status, 2);
		assert.match(bad.stderr, /name the log[\s\S]*usage: wf wait <log>/);
	});
} finally {
	rmSync(dir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall arms green');
process.exit(failures ? 1 : 0);
