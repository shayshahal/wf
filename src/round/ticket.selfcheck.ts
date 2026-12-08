// ticket.selfcheck.ts — node src/round/ticket.selfcheck.ts → exit 0 when green.
// `wf ticket`: correct or clear a round's tracker ticket ids (#275 follow-up: a round started with
// `--id JX-1934`, a ticket that does not exist, could not drop it).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wfSync } from '../in-process-wf.ts';
import { isTicketless } from '../project.ts';
import { readState } from './state.ts';
import { ticketChange } from './ticket.ts';

// Pure: set, clear, refuse.
const wrong = { id: 'JX-1934', round: 'fix/jx-1934-thing' };
const none = ticketChange(wrong, ['none'], 'fix/jx-1934-thing');
assert.deepEqual(none, { kind: 'set', fields: { id: 'fix/jx-1934-thing', ids: undefined, ticketless: true }, said: 'this round has no tracker ticket now: wf deliver writes no tracker note, and wf post has nothing to post' });
assert.equal(isTicketless({ ...wrong, ...(none.kind === 'set' ? none.fields : {}) }, 'fix/jx-1934-thing'), true, 'ticketless, though its branch names a key');
assert.equal(isTicketless(wrong, 'fix/jx-1934-thing'), false, 'before: the wrong id names a ticket');
assert.deepEqual(ticketChange(wrong, ['JX-1935'], null), { kind: 'set', fields: { id: 'JX-1935', ids: undefined, ticketless: undefined }, said: "this round's tracker ticket is JX-1935 now" });
assert.deepEqual(ticketChange({ ticketless: true, id: 'x' } as never, ['JX-1', 'JX-2'], null), { kind: 'set', fields: { id: 'JX-1', ids: ['JX-1', 'JX-2'], ticketless: undefined }, said: "this round's tracker tickets are JX-1, JX-2 now" });
const bad = ticketChange(wrong, ['not a key'], null);
assert.ok(bad.kind === 'refused' && /invalid tracker ticket IDs: not a key — give the ticket keys/.test(bad.why), JSON.stringify(bad));
const delivered = ticketChange({ ...wrong, note: 'bug-reports/r/JIRA.md' }, ['none'], null);
assert.ok(delivered.kind === 'refused' && delivered.why.startsWith('wf deliver already wrote this round\'s tracker note (bug-reports/r/JIRA.md) for JX-1934'), JSON.stringify(delivered));

// The command, in a round.
const repo = mkdtempSync(join(tmpdir(), 'wf-ticket-'));
const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
try {
	git('init', '-q', '-b', 'main');
	writeFileSync(join(repo, '.gitignore'), '.wf/\n');
	git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'fix/jx-1934-thing');
	mkdirSync(join(repo, '.wf'));
	writeFileSync(join(repo, '.wf/state.json'), JSON.stringify({ wf_version: 6, made_by: 'kit', round: 'fix/jx-1934-thing', id: 'JX-1934', folder: 'bug-reports/fix-jx-1934-thing', class: 'A', base: 'main', step: 'build' }));
	const wf = (...args: string[]) => { const r = wfSync(args, { cwd: repo }); return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }; };
	assert.match(wf('ticket').out, /wf ticket: JX-1934/);
	const cleared = wf('ticket', 'none');
	assert.equal(cleared.code, 0, cleared.out);
	assert.equal(readState(repo)?.ticketless, true);
	assert.equal(readState(repo)?.id, 'fix/jx-1934-thing');
	assert.match(wf('ticket').out, /wf ticket: none \(this round has no tracker ticket\)/);
	assert.equal(wf('ticket', 'nope').code, 2);
	assert.equal(wf('ticket', 'JX-7').code, 0);
	assert.deepEqual([readState(repo)?.id, readState(repo)?.ticketless], ['JX-7', undefined]);
} finally {
	rmSync(repo, { recursive: true, force: true });
}
console.log('ticket: green — set, clear, refuse after the tracker note, the command in a round');
