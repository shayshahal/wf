#!/usr/bin/env node
// wf seed [--reset] — put this worktree's fixtures back to their fixed values (db.ts). --reset drops the
// worktree DB first, for when a repro dirtied the data mid-round, and leaves it as a started backend does:
// the backend's startup is run on it, and the round's backend, when it runs, is restarted. Fixtures: docs/agents/seed.md.
import { execFileSync } from 'node:child_process';
import { restartBackend, seedDatabase, worktreeDatabase } from './db.ts';
import { seedUrl, verificationStackEnv } from './index.ts';
import { roundPort } from '../../src/worktrees/round-port.ts';
import { slugForBranch } from '../../src/worktrees/worktree.ts';

export async function runSeed(argv: string[], toplevel?: string): Promise<void> {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', cwd: toplevel }).trim();
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  const slug = slugForBranch(branch);
  const worktree = git('rev-parse', '--show-toplevel');
  const mongoUrl = seedUrl({ slug, port: roundPort(worktree, branch) });
  const reset = argv.includes('--reset');
  seedDatabase({ worktree, database: worktreeDatabase(slug), mongoUrl, reset });
  // Where this checkout's stack answers, whichever tool started it.
  const apiUrl = verificationStackEnv(worktree).API_URL;
  if (!reset || !apiUrl) return;
  if (await restartBackend({ worktree, apiUrl })) console.log(`worktree db: restarted the running backend at ${new URL(apiUrl).origin}`);
}

if (process.argv[1]?.endsWith('seed.ts')) await runSeed(process.argv.slice(2));
