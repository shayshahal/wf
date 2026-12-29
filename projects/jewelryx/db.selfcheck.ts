// db.selfcheck.ts — node db.selfcheck.ts → exit 0 when green.
// `wf seed --reset` left what only the backend's startup makes missing until it restarted: the
// notification templates (2026-11-02), then 27 indexes, and a running backend kept the old admin role's id
// (2026-12-29); and it left the dropped data's uploads behind (2026-11-02). Each arm fails on the seed
// before its fix.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearUploads, dropDatabase, restartBackend, seedDatabase } from './db.ts';

const steps = (reset: boolean) => {
	const ran: { label: string; args: string[]; env: NodeJS.ProcessEnv | undefined }[] = [];
	seedDatabase({ worktree: 'W', database: 'jewelryx_x', mongoUrl: 'mongodb://m', reset, exec: (label, _cmd, args, opts) => { ran.push({ label, args, env: opts?.env }); } });
	return ran;
};

// A reset drops, seeds the fixtures, then runs the backend's own whole startup, in the target database.
const reset = steps(true);
assert.deepEqual(reset.map((s) => s.label), ['drop', 'seeder', 'backend startup']);
const startup = reset[2];
assert.match(startup.args.at(-1) ?? '', /from app\.main import app/);
assert.match(startup.args.at(-1) ?? '', /async with app\.router\.lifespan_context\(app\):/);
assert.equal(startup.env?.DATABASE_NAME, 'jewelryx_x');
assert.equal(startup.env?.MONGODB_URL, 'mongodb://m');
console.log('  ok   --reset runs the backend startup (indexes, migrations, templates) after the fixtures, in the same database');

// A plain seed keeps the data and the templates the backend already put there: nothing to refill.
assert.deepEqual(steps(false).map((s) => s.label), ['seeder']);
console.log('  ok   a plain seed does not run the backend startup');

// The reset clears the worktree's uploads and keeps the folder; the fixtures need no media (inline data: URIs).
const worktree = mkdtempSync(join(tmpdir(), 'wf-uploads-'));
try {
	assert.equal(clearUploads(worktree), 0, 'no uploads folder: nothing to clear');
	const uploads = join(worktree, 'packages', 'backend', 'uploads');
	mkdirSync(join(uploads, 'products'), { recursive: true });
	writeFileSync(join(uploads, 'products', 'a.jpg'), 'x');
	writeFileSync(join(uploads, 'b.png'), 'x');
	assert.equal(clearUploads(worktree), 2);
	assert.deepEqual(readdirSync(uploads), []);
	assert(existsSync(uploads), 'the folder stays: the backend serves it');
	console.log('  ok   clearUploads empties packages/backend/uploads and keeps the folder');
} finally {
	rmSync(worktree, { recursive: true, force: true });
}
// No checkout of the repository left (an adopted round whose host removed the only one, #261): the drop
// runs in uv's own environment from the home folder, never with --directory into the gone checkout.
const drops: { args: string[]; cwd: unknown }[] = [];
dropDatabase({ worktree: null, database: 'jewelryx_x', mongoUrl: 'mongodb://m', exec: (_label, _cmd, args, opts) => { drops.push({ args, cwd: opts?.cwd }); } });
dropDatabase({ worktree: 'W', database: 'jewelryx_x', mongoUrl: 'mongodb://m', exec: (_label, _cmd, args, opts) => { drops.push({ args, cwd: opts?.cwd }); } });
assert.deepEqual(drops[0].args.slice(0, 6), ['run', '--quiet', '--no-project', '--with', 'pymongo', 'python']);
assert.equal(drops[0].cwd, homedir());
assert.deepEqual(drops[0].args.slice(-2), ['mongodb://m', 'jewelryx_x']);
assert.deepEqual(drops[1].args.slice(0, 4), ['run', '--quiet', '--directory', join('W', 'packages', 'backend')]);
assert.equal(drops[1].cwd, undefined);
console.log('  ok   with no checkout left, the drop runs without one, from the home folder');
// The running backend: the dev runner restarts it when a file under app/ is written. Here a server that
// goes away for 400 ms once app/main.py's modification time moves, as scripts/dev.py does.
const app = mkdtempSync(join(tmpdir(), 'wf-restart-'));
const main = join(app, 'packages', 'backend', 'app', 'main.py');
mkdirSync(join(main, '..'), { recursive: true });
writeFileSync(main, '# app\n');
const old = new Date(Date.now() - 3_600_000);
utimesSync(main, old, old);
const written = () => statSync(main).mtimeMs !== old.getTime();
const listen = (port: number) => new Promise<ReturnType<typeof createServer>>((resolve) => { const s = createServer((_q, r) => { r.setHeader('connection', 'close'); r.end('{}'); }); s.listen(port, '127.0.0.1', () => { resolve(s); }); });
let server = await listen(0);
const { port } = server.address() as AddressInfo;
const apiUrl = `http://127.0.0.1:${port}/api/v1`;
let restarts = 0;
const runner = setInterval(() => {
	if (restarts || !written()) return;
	restarts++;
	server.close();
	server.closeAllConnections();
	setTimeout(() => { void listen(port).then((s) => { server = s; restarts++; }); }, 400);
}, 50);
try {
	assert.equal(await restartBackend({ worktree: app, apiUrl }), true);
	assert.equal(restarts, 2, 'it returns only once the new server answers');
	console.log('  ok   a running backend is restarted, and waited for until it answers again');
	clearInterval(runner);
	utimesSync(main, old, old);
	await assert.rejects(restartBackend({ worktree: app, apiUrl, downMs: 300 }), /did not restart on its own[\s\S]*Restart the round's stack/);
	console.log('  ok   a backend that does not restart is an error that says what to do, never a silent success');
	server.close();
	server.closeAllConnections();
	utimesSync(main, old, old);
	assert.equal(await restartBackend({ worktree: app, apiUrl }), false);
	assert.equal(written(), false, 'nothing runs: no file is touched');
	console.log('  ok   with no backend running there is nothing to restart');
} finally {
	clearInterval(runner);
	server.close();
	rmSync(app, { recursive: true, force: true });
}
console.log('\nall arms green');
