// Plannotator adapter: browser annotation for T1 (annotate) and T2 (review).
// Spiked 17 Sep (v0.27.15): stdout carries only {decision,message}; the structured
// annotations[] land in {PLANNOTATOR_DATA_DIR}/feedback/<project>/index.jsonl on submit.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReviewFeedback } from '../../src/gates/review-format.ts';
import type { ReviewUI } from '../../src/seams.ts';
type FeedbackLine = ReviewFeedback & { surface?: string; ts: string };
export const dataDir = (worktree: string) => join(worktree, '.wf', 'plannotator');

// The adapter owns these review logs. Ignore them locally, not by changing shared Git excludes.
export function prepareReviewDataDir(worktree: string): string {
  const dir = dataDir(worktree);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.gitignore'), '*\n');
  return dir;
}
// The binary: PATH first; else the Windows installer's dir, because a harness started
// before the install (pi, a terminal multiplexer) keeps its old PATH and would otherwise fall back to $EDITOR.
const installedExe = () => (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'plannotator', 'plannotator.exe') : null);
// Shared by the review and Inbox adapters; a harness may have kept its pre-install PATH.
// Hidden: the coordinator's drain runs it detached, with no console, so on Windows an unhidden `where`
// opened a terminal window at each drain that read the Inbox (WinEvent recording and the drain log,
// 2026-12-20).
export function plannotatorBin() {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', ['plannotator'], { stdio: 'ignore', windowsHide: true });
    return 'plannotator';
  } catch { /* not on this process's PATH */ }
  const exe = installedExe();
  return exe && existsSync(exe) ? exe : null;
}
export function isPlannotatorPresent() {
  if (process.env.PLANNOTATOR_DISABLE === '1') return false;
  return plannotatorBin() !== null;
}
function newestLine(dir: string, surface: string, since: string) {
  let best: FeedbackLine | null = null;
  const fb = join(dir, 'feedback');
  for (const proj of existsSync(fb) ? readdirSync(fb) : []) {
    const f = join(fb, proj, 'index.jsonl');
    if (!existsSync(f)) continue;
    for (const raw of readFileSync(f, 'utf8').split('\n')) {
      if (!raw.trim()) continue;
      try {
        const line: FeedbackLine = JSON.parse(raw); // partial write on submit throws — skipped
        if (line.surface === surface && (!since || line.ts >= since) && (!best || line.ts > best.ts)) best = line;
      } catch { /* skip */ }
    }
  }
  return best;
}
// Blocking spawn (human submits in the browser); fold the newest line. Null = dismissed/none.
function runAndFold({ worktree, args, surface, since }: { worktree: string; args: string[]; surface: string; since: string }) {
  spawnSync(plannotatorBin()!, args, { cwd: worktree, env: { ...process.env, PLANNOTATOR_DATA_DIR: prepareReviewDataDir(worktree) }, stdio: 'inherit' });
  const line = newestLine(dataDir(worktree), surface, since);
  return !line || line.decision === 'dismissed' ? null : line;
}
export const annotateFile: ReviewUI['annotate'] = ({ worktree, file, since }) =>
  runAndFold({ worktree, args: ['annotate', file, '--gate', '--json', '--require-approval'], surface: 'annotate', since });
