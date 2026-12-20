// env/serve-foreground-hidden.selfcheck.ts — every process Shay's entry starts in `serve --foreground`,
// before its hidden hop, asks for windowsHide. That process runs detached with no console, so on Windows
// any console program it starts unhidden opens a terminal window: git.exe windows flashed at every
// server start until 2026-12-20 (#290, then autoUpdate and run.ts's toplevelOf). A preloaded module
// records each child_process call and its options; git fails at once (GIT_DIR names no repository), so
// the run stops after the calls it makes before the ownership wait.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WF_ROOT } from '../src/paths.ts';

let failed = 0;
const check = (name: string, cond: unknown, detail = '') => { console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${cond || !detail ? '' : ` — ${detail}`}`); if (!cond) failed++; };
const root = mkdtempSync(join(tmpdir(), 'wf-serve-foreground-hidden-'));
try {
	const log = join(root, 'calls.jsonl');
	const hook = join(root, 'hook.mjs');
	writeFileSync(hook, `import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync } from 'node:fs';
for (const name of ['spawn', 'spawnSync', 'execFileSync', 'execFile', 'execSync', 'exec']) {
	const original = cp[name];
	cp[name] = function (cmd, ...rest) {
		const options = rest.find((r) => r && typeof r === 'object' && !Array.isArray(r)) ?? {};
		appendFileSync(${JSON.stringify(log)}, JSON.stringify({ name, cmd, args: Array.isArray(rest[0]) ? rest[0] : [], windowsHide: options.windowsHide === true }) + '\\n');
		return original.call(this, cmd, ...rest);
	};
}
syncBuiltinESMExports();
`);
	const run = spawnSync(process.execPath, ['--import', pathToFileURL(hook).href, join(WF_ROOT, 'env', 'wf.mjs'), 'serve', '--foreground'], {
		cwd: root, encoding: 'utf8', timeout: 60_000, windowsHide: true,
		env: { ...process.env, GIT_DIR: join(root, 'no-repository'), WF_SERVE_HIDDEN: '' },
	});
	const calls: { name: string; cmd: string; args: string[]; windowsHide: boolean }[] = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
	check('the foreground run starts processes before its ownership wait (the probe sees them)', calls.length > 0, `exit ${run.status}: ${run.stderr.slice(0, 300)}`);
	const shown = calls.filter((c) => !c.windowsHide);
	check('each of them asks for windowsHide', shown.length === 0, shown.map((c) => `${c.cmd} ${c.args.join(' ')}`).join('; '));
} finally {
	rmSync(root, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} FAILED` : '\nall arms green');
process.exit(failed ? 1 : 0);
