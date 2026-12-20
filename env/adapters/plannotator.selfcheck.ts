// The adapter's worktree-local review logs must not mutate shared config or invalidate T2.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { worktreeContentSha } from '../../src/gates/content-identity.ts';
import { excludeWfFolder } from '../../src/worktrees/worktree.ts';
import { prepareReviewDataDir } from './plannotator.ts';

const repo = mkdtempSync(join(tmpdir(), 'wf-review-data-'));
try {
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base', '--allow-empty');
  excludeWfFolder(repo);
  const exclude = join(repo, '.git', 'info', 'exclude');
  const shared = readFileSync(exclude, 'utf8');
  const before = worktreeContentSha(repo, null, null, 'approval');
  const dir = prepareReviewDataDir(repo);
  writeFileSync(join(dir, 'review-log.json'), '{}\n');
  if (readFileSync(exclude, 'utf8') !== shared || worktreeContentSha(repo, null, null, 'approval') !== before) throw new Error('review logs changed shared excludes or the reviewed identity');
  console.log('  ok   local review logs leave shared configuration and T2 identity unchanged');
} finally {
  rmSync(repo, { recursive: true, force: true });
}

// The binary lookup starts no window: the coordinator's drain runs it detached with no console, where an
// unhidden `where` opened a terminal on Windows (2026-12-20). A preloaded module records the options of each
// child_process call plannotatorBin makes.
const probe = mkdtempSync(join(tmpdir(), 'wf-plannotator-lookup-'));
try {
  const log = join(probe, 'calls.jsonl');
  const hook = join(probe, 'hook.mjs');
  writeFileSync(hook, `import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync } from 'node:fs';
for (const name of ['spawn', 'spawnSync', 'execFileSync', 'execFile', 'execSync', 'exec']) {
  const original = cp[name];
  cp[name] = function (cmd, ...rest) {
    const options = rest.find((r) => r && typeof r === 'object' && !Array.isArray(r)) ?? {};
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({ cmd, windowsHide: options.windowsHide === true }) + '\\n');
    return original.call(this, cmd, ...rest);
  };
}
syncBuiltinESMExports();
`);
  const script = `const { plannotatorBin } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'plannotator.ts')).href)}); plannotatorBin();`;
  spawnSync(process.execPath, ['--import', pathToFileURL(hook).href, '--input-type=module', '-e', script], { encoding: 'utf8', windowsHide: true });
  const calls: { cmd: string; windowsHide: boolean }[] = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  if (!calls.length) throw new Error('the plannotator lookup probe recorded no child process');
  const shown = calls.filter((c) => !c.windowsHide);
  if (shown.length) throw new Error(`the plannotator lookup starts ${shown.map((c) => c.cmd).join(', ')} without windowsHide`);
  console.log('  ok   the plannotator lookup (where/which) starts hidden');
} finally {
  rmSync(probe, { recursive: true, force: true });
}
