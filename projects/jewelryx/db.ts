// projects/jewelryx/db.ts — a worktree's database: its name, and the seed.
//   the database: jewelryx_<slug>, in whichever MongoDB the machine gives the worktree (index.ts
//                 `machine().database`; the repo's own on 27017 unless MONGO_URL names another)
//   seed: the project's fixture set (packages/backend/scripts/seed_fixtures.py, docs/agents/seed.md),
//         run straight into the target database. No snapshot: seeding an empty database took
//         6-8 s, restoring a cached mongodump ~11 s (measured 2026-09-24), and a snapshot needs a
//         key that knows which project files decide the data.
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { appendFileSync, closeSync, existsSync, openSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import type { SpawnSyncOptions } from 'node:child_process';

export const worktreeDatabase = (slug: string): string => `jewelryx_${slug}`;

export type Run = (label: string, cmd: string, args: string[], opts?: SpawnSyncOptions, log?: string) => void;

const run: Run = function run(label: string, cmd: string, args: string[], opts: SpawnSyncOptions = {}, log?: string) {
	const fd = log ? openSync(log, 'a') : undefined;
	try {
		const r = spawnSync(cmd, args, { stdio: fd === undefined ? 'inherit' : ['ignore', fd, fd], windowsHide: true, ...opts });
		if (r.status !== 0) throw new Error(`worktree db: ${label} failed (exit ${r.status ?? r.error?.message})`);
	} finally { if (fd !== undefined) closeSync(fd); }
};

// `worktree` holds the seeder (the round's worktree); `mongoUrl` is
// the MongoDB to write to, and `database` the target. Seeding again puts every fixture back to its
// fixed values (fixed ids, so counts never move); `reset` first drops everything else too, and ends
// with the backend's own startup; a backend that runs meanwhile needs restartBackend after it. Both
// through the worktree's own python (pymongo is the backend's), so no mongo shell is needed.
export function seedDatabase({ worktree, database, mongoUrl, reset = false, log, exec = run }: { worktree: string; database: string; mongoUrl: string; reset?: boolean; log?: string; exec?: Run }): void {
	const t0 = Date.now();
	if (reset) dropDatabase({ worktree, database, mongoUrl, log, exec });
	exec('seeder', 'uv', ['run', '--quiet', '--directory', join(worktree, 'packages', 'backend'), 'python', '-m', 'scripts.seed_fixtures'], {
		env: { ...process.env, DATABASE_NAME: database, MONGODB_URL: mongoUrl },
	}, log);
	if (reset) {
		clearUploads(worktree);
		runBackendStartup({ worktree, database, mongoUrl, log, exec });
	}
	const message = `worktree db: seeded${reset ? ' (reset)' : ''} ${database} in ${((Date.now() - t0) / 1000).toFixed(1)}s`;
	if (log) appendFileSync(log, `${message}
`); else console.log(message);
}

// The backend's whole startup (app/main.py `lifespan`: migrations, unique indexes, boot repairs, seeds),
// run once in-process and shut down again, on the database a reset just made. seed_fixtures builds only the
// indexes the models declare: after a reset, 27 of a started database's 314 indexes were missing until the
// backend restarted, every `uq_*` one among them (measured 2026-12-29), and notification_templates was
// empty (2026-11-02, when this ran that one step by name). The lifespan itself, not a list of its steps: a
// list misses the next step the backend gains. Its warnings are each migration it applies; an ERROR or
// CRITICAL (a unique index not built) is shown.
export function runBackendStartup({ worktree, database, mongoUrl, log, exec = run }: { worktree: string; database: string; mongoUrl: string; log?: string; exec?: Run }): void {
	const code = ['import asyncio, contextlib, io, logging', 'from app.main import app', 'logging.disable(logging.WARNING)', 'async def main():', '    with contextlib.redirect_stdout(io.StringIO()):', '        async with app.router.lifespan_context(app):', '            pass', 'asyncio.run(main())'].join('\n');
	exec('backend startup', 'uv', ['run', '--quiet', '--directory', join(worktree, 'packages', 'backend'), 'python', '-c', code], {
		env: { ...process.env, DATABASE_NAME: database, MONGODB_URL: mongoUrl },
	}, log);
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Restart the worktree's running backend after a reset, and wait until it answers again; false when none runs.
 * A complete database is not enough for it: it keeps the built-in admin role's id in memory from its startup
 * (app/models/permission.py SYSTEM_ADMIN_ROLE_ID), and a reset gives that role a new id, so every admin then
 * read as no admin: 403 STORE_OWNER_ACCESS_REQUIRED, the false red canaries (reproduced 2026-12-29; the VAT
 * rate and shipping fee are kept the same way). The repo's dev runner (packages/backend/scripts/dev.py, under
 * `wf serve` and `cjx stack up` alike) restarts the server when a file under app/ is written: a new
 * modification time on app/main.py is that, and git sees no change.
 */
export async function restartBackend({ worktree, apiUrl, downMs = 30_000, upMs = 120_000 }: { worktree: string; apiUrl: string; downMs?: number; upMs?: number }): Promise<boolean> {
	const health = new URL('/health', apiUrl).href;
	// 'slow' is no answer in time: a busy server, not a stopped one.
	const probe = async (): Promise<'up' | 'down' | 'slow'> => {
		try { return (await fetch(health, { signal: AbortSignal.timeout(5000) })).ok ? 'up' : 'slow'; }
		catch (error) { return error instanceof Error && error.name === 'TimeoutError' ? 'slow' : 'down'; }
	};
	if ((await probe()) === 'down') return false;
	const main = join(worktree, 'packages', 'backend', 'app', 'main.py');
	const wait = async (state: 'up' | 'down', ms: number, gap: string) => {
		for (const until = Date.now() + ms; (await probe()) !== state; await pause(100)) if (Date.now() > until) throw new Error(`worktree db: the database is reset, but ${gap}. Restart the round's stack before you use it: the running backend still holds ids of the old database`);
	};
	utimesSync(main, statSync(main).atime, new Date());
	await wait('down', downMs, `the backend at ${health} did not restart on its own within ${downMs / 1000} s`);
	await wait('up', upMs, `the backend at ${health} did not come back within ${upMs / 1000} s (its log: .wf/logs/dev.log)`);
	return true;
}

// What the backend stored for the dropped data (packages/backend/uploads/,
// local media storage) is orphaned by a reset. The fixtures need no media: their pictures are inline
// data: URIs (seed_fixtures.py), so there is nothing to restore. The folder itself stays.
export function clearUploads(worktree: string): number {
	const dir = join(worktree, 'packages', 'backend', 'uploads');
	if (!existsSync(dir)) return 0;
	const entries = readdirSync(dir);
	for (const entry of entries) rmSync(join(dir, entry), { recursive: true, force: true });
	return entries.length;
}

// The python that reaches MongoDB: the worktree's backend environment (pymongo is the backend's), or,
// with no checkout of the repository left (null: an adopted round whose host removed the only one,
// #261), uv's own throwaway environment with pymongo, run from the home folder: a gone checkout is no
// working directory. Before #261 that drop ran `uv --directory <gone checkout>` and failed on every
// retry, so reap said "run it again" for ever.
export function backendPython(worktree: string | null): { args: string[]; cwd?: string } {
	return worktree === null
		? { args: ['run', '--quiet', '--no-project', '--with', 'pymongo', 'python'], cwd: homedir() }
		: { args: ['run', '--quiet', '--directory', join(worktree, 'packages', 'backend'), 'python'] };
}

// Drops `database` through the worktree's python (or none: backendPython). A missing database is not an error (MongoDB).
export function dropDatabase({ worktree, database, mongoUrl, log, exec = run }: { worktree: string | null; database: string; mongoUrl: string; log?: string; exec?: Run }): void {
	const python = backendPython(worktree);
	exec('drop', 'uv', [...python.args, '-c', 'import sys; from pymongo import MongoClient; MongoClient(sys.argv[1]).drop_database(sys.argv[2])', mongoUrl, database], python.cwd ? { cwd: python.cwd } : {}, log);
}

// Pure: the databases a pytest run left behind. The backend names each run's database
// <name>_test_<pid>_<8 hex>, plus _<suffix> for a test's extra one (tests/support/database.py), and
// drops it only when the session ends, so a run that is killed or crashes leaves it. 2026-10-07: 21
// of them, every pid dead, in the shared MongoDB. A running pid's database is a run in progress.
export function strandedTestDatabases(names: string[], running: (pid: number) => boolean): string[] {
	return names.filter((n) => {
		const m = /_test_(\d+)_[0-9a-f]{8}(?:_|$)/.exec(n);
		return m !== null && !running(Number(m[1]));
	});
}

const running = (pid: number) => {
	try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

// Drops every stranded test database, through the worktree's python (or none: backendPython). Only in
// a MongoDB on this machine: a pid says nothing about a run on another machine that shares a MongoDB.
export function dropStrandedTestDatabases({ worktree, mongoUrl }: { worktree: string | null; mongoUrl: string }): void {
	if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(mongoUrl).hostname)) return;
	const backend = backendPython(worktree);
	const where = backend.cwd ? { cwd: backend.cwd } : {};
	const python = (code: string, args: string[]) => [...backend.args, '-c', `import sys; from pymongo import MongoClient; c = MongoClient(sys.argv[1]); ${code}`, mongoUrl, ...args];
	const list = spawnSync('uv', python('print("\\n".join(c.list_database_names()))', []), { encoding: 'utf8', ...where });
	if (list.status !== 0) throw new Error(`worktree db: listing databases failed (exit ${list.status})`);
	const stranded = strandedTestDatabases(list.stdout.split(/\r?\n/).filter(Boolean), running);
	if (stranded.length) run('drop stranded test databases', 'uv', python('[c.drop_database(d) for d in sys.argv[2:]]', stranded), where);
	console.log(`worktree db: ${stranded.length} stranded test database(s) dropped${stranded.length ? `: ${stranded.join(', ')}` : ''}`);
}
