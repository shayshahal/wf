import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plug, seams } from '../seams.ts';
import { pidFile, stopWorktreeServers } from './serve.ts';

const worktree = mkdtempSync(join(tmpdir(), 'wf-stop-recovery-'));
const previous = seams.processes;
const self = { pid: process.pid, parent: 1, born: new Date().toISOString() };
const owner = { pid: 2_000_000_000, parent: 1, born: '2026-10-15T10:00:00Z' };
const file = join(worktree, '.wf', 'serve-owner.json');
const record = (token: string, state = 'running') => JSON.stringify({ token, state, processes: [owner] });
let killCalls = 0;
try {
	execFileSync('git', ['init', '-q', '-b', 'bench/stop-recovery'], { cwd: worktree });
	execFileSync('git', ['-c', 'user.name=wf', '-c', 'user.email=wf@selfcheck', 'commit', '-qm', 'base', '--allow-empty'], { cwd: worktree });
	mkdirSync(join(worktree, '.wf'));
	writeFileSync(pidFile(worktree), String(owner.pid)); writeFileSync(file, record('first'));
	plug({ processes: { snapshot: () => ({ kind: 'known', processes: [self, owner] }), kill: () => { killCalls++; return false; } } });
	assert.equal((await stopWorktreeServers(worktree)).kind, 'refused');
	assert.equal(killCalls, 1); assert.ok(existsSync(file)); assert.ok(existsSync(pidFile(worktree)));
	plug({ processes: { snapshot: () => ({ kind: 'unknown' }), kill: () => { throw new Error('must not kill without probe'); } } });
	const retained = readFileSync(file, 'utf8');
	assert.equal((await stopWorktreeServers(worktree)).kind, 'refused'); assert.equal(readFileSync(file, 'utf8'), retained);
	// A running record whose member's pid is another process now: nothing is stopped.
	const member = { pid: 2_000_000_001, parent: owner.pid, born: '2026-10-15T10:00:01Z' };
	const running = JSON.stringify({ token: 'first', state: 'running', processes: [owner, member] });
	writeFileSync(file, running);
	plug({ processes: { snapshot: () => ({ kind: 'known', processes: [self, owner, { ...member, born: '2026-10-15T11:00:00Z' }] }), kill: () => { throw new Error('must not kill reused PID'); } } });
	assert.equal((await stopWorktreeServers(worktree)).kind, 'refused'); assert.equal(readFileSync(file, 'utf8'), running);
	// A release that timed out (2026-12-20): one member still runs, another's pid was reused. The retry
	// stops the survivor and neither kills nor waits on the reused pid, instead of refusing forever.
	const halfReleased = JSON.stringify({ token: 'first', state: 'releasing', processes: [owner, member] });
	writeFileSync(file, halfReleased);
	let killed: number[] = [];
	let afterKill = false;
	const reusedMember = { pid: member.pid, parent: 4, born: '2026-10-15T11:00:00Z' };
	const reusedChild = { pid: 2_000_000_002, parent: member.pid, born: '2026-10-15T11:00:01Z' };
	plug({ processes: { snapshot: () => ({ kind: 'known', processes: afterKill ? [self, reusedMember, reusedChild] : [self, owner, reusedMember] }), kill: (owners) => { killed = owners.map((o) => o.pid); afterKill = true; return true; } } });
	assert.equal((await stopWorktreeServers(worktree)).kind, 'stopped');
	assert.deepEqual(killed, [owner.pid]); assert.ok(!existsSync(file)); assert.ok(!existsSync(pidFile(worktree)));
	writeFileSync(pidFile(worktree), String(owner.pid)); writeFileSync(file, retained);
	writeFileSync(file, record('replacement'));
	plug({ processes: { snapshot: () => ({ kind: 'known', processes: [self, owner] }), kill: () => { throw new Error('must not kill replacement run'); } } });
	assert.equal((await stopWorktreeServers(worktree, 'first')).kind, 'refused'); assert.equal(readFileSync(file, 'utf8'), record('replacement'));
	// An interrupted release saved its descendants before signalling; a fresh worker can confirm absence.
	writeFileSync(file, record('replacement', 'releasing'));
	plug({ processes: { snapshot: () => ({ kind: 'known', processes: [self] }), kill: () => true } });
	assert.equal((await stopWorktreeServers(worktree)).kind, 'stopped'); assert.ok(!existsSync(file)); assert.ok(!existsSync(pidFile(worktree)));
	// A release whose members all exited: a process under a dead member's pid that is older than this stop
	// was started by a later owner of that pid (2026-12-21: a pi-roam supervisor), and does not hold it.
	const gone = { pid: 2_000_000_003, parent: 1, born: '2026-10-15T10:00:00Z' };
	const foreign = { pid: 2_000_000_004, parent: gone.pid, born: '2026-10-15T12:00:00Z' };
	writeFileSync(file, JSON.stringify({ token: 'first', state: 'releasing', processes: [gone] }));
	plug({ processes: { snapshot: () => ({ kind: 'known', processes: [self, foreign] }), kill: () => true } });
	assert.equal((await stopWorktreeServers(worktree)).kind, 'stopped', 'an older process under a dead member\'s pid is not the stack\'s');
	// A child the kill raced (created after the stop began) still holds the stop.
	writeFileSync(file, JSON.stringify({ token: 'first', state: 'releasing', processes: [gone] }));
	const raced = { pid: 2_000_000_005, parent: gone.pid, born: new Date(Date.now() + 60_000).toISOString() };
	plug({ processes: { snapshot: () => ({ kind: 'known', processes: [self, raced] }), kill: () => true } });
	const held = await stopWorktreeServers(worktree);
	assert.ok(held.kind === 'refused' && held.why.includes(`still running: pids ${raced.pid}`), JSON.stringify(held));
	rmSync(file, { force: true });
	console.log('all failed release, unknown probe, reused PID, stale handle and interrupted release witnesses green');
} finally { plug({ processes: previous }); rmSync(worktree, { recursive: true, force: true }); }
