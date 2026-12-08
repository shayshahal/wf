// ticket.selfcheck.ts — node src/round/ticket.selfcheck.ts → exit 0 when green.
// `wf ticket`: correct or clear a round's tracker ticket ids (#275 follow-up: a round started with
// `--id JX-1934`, a ticket that does not exist, could not drop it), and its #276 review fixes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wfSync } from '../in-process-wf.ts';
import { isTicketless } from '../project.ts';
import { prBody } from '../gates/deliver.ts';
import { renderHeader } from '../gates/review-format.ts';
import { readState } from './state.ts';
import { ticketChange, ticketHeadingNote, ticketLabel } from './ticket.ts';

const AT = '2026-12-08T10:00:00.000Z';
const BR = 'chore/jx-1934-thing';
const wrong = { id: 'JX-1934', round: BR };

// Pure: set, clear.
const none = ticketChange(wrong, ['none'], BR, AT);
assert.deepEqual(none, { kind: 'set', fields: { id: BR, ids: undefined, ticketless: true, ticket_changes: [{ from: 'JX-1934', to: 'none', at: AT }] }, said: 'this round has no tracker ticket now: wf deliver writes no tracker note, and wf post has nothing to post' });
assert.equal(isTicketless({ ...wrong, ...(none.kind === 'set' ? none.fields : {}) }, BR), true, 'ticketless, though its branch names a key');
assert.equal(isTicketless(wrong, BR), false, 'before: the wrong id names a ticket');
assert.deepEqual(ticketChange(wrong, ['JX-1935'], null, AT), { kind: 'set', fields: { id: 'JX-1935', ids: undefined, ticketless: undefined, ticket_changes: [{ from: 'JX-1934', to: 'JX-1935', at: AT }] }, said: "this round's tracker ticket is JX-1935 now" });
const twice = ticketChange({ id: BR, round: BR, ticketless: true, ticket_changes: [{ from: 'JX-1934', to: 'none', at: AT }] }, ['JX-1', 'JX-2'], BR, AT);
assert.deepEqual(twice, { kind: 'set', fields: { id: 'JX-1', ids: ['JX-1', 'JX-2'], ticketless: undefined, ticket_changes: [{ from: 'JX-1934', to: 'none', at: AT }, { from: 'none', to: 'JX-1, JX-2', at: AT }] }, said: "this round's tracker tickets are JX-1, JX-2 now" });

// Refused ids: not a key, and (L1) a key that is not the project's.
for (const id of ['not a key', 'ABC-5', 'BJEW-12']) {
	const bad = ticketChange(wrong, [id], null, AT);
	assert.ok(bad.kind === 'refused' && bad.why.startsWith(`invalid tracker ticket IDs: ${id} — give the ticket keys`), JSON.stringify(bad));
}
// M2: `none` where the project requires a ticket key (JewelryX: fix/*), with why.
const fixNone = ticketChange({ id: 'JX-1934', round: 'fix/jx-1934-thing' }, ['none'], 'fix/jx-1934-thing', AT);
assert.ok(fixNone.kind === 'refused' && fixNone.why.startsWith('fix/jx-1934-thing is a fix/* branch: JewelryX\'s commit-msg hook (scripts/ticket-guard.mjs) requires'), JSON.stringify(fixNone));
assert.equal(ticketChange({ id: 'JX-1934', round: 'fix/jx-1934-thing' }, ['JX-1935'], 'fix/jx-1934-thing', AT).kind, 'set', 'a fix/* round may still correct its key');

// M1: settled from step pr on, and once anything delivery-bound exists. Each field alone refuses (each mutation dies).
const receipt = { url: 'https://github.com/o/r/pull/1', head: 'h', contentSha: 'c' } as never;
for (const [patch, says] of [
	[{ note: 'bug-reports/r/JIRA.md' }, /^wf deliver already wrote this round's tracker note \(bug-reports\/r\/JIRA\.md\), so its ticket \(JX-1934\) stays as it is$/],
	[{ delivery: receipt }, /^this round is delivered, so its ticket \(JX-1934\) stays/],
	[{ step: 'merged' }, /^this round is delivered, so its ticket \(JX-1934\) stays/],
	[{ merge_attempt: { head: 'h' } as never }, /^this round's merge is under way, so/],
	[{ pr_handoff: receipt }, /^this round's PR is open \(https:\/\/github\.com\/o\/r\/pull\/1\), so/],
	[{ records: { sha: 's', tree: 't' } }, /^this round's record is already published, so/],
	[{ step: 'pr' }, /^T2 already approved this round, so/],
	[{ step: 'review', t2_approval: { by: 'chat', content_sha: 'c' } }, /^T2 already approved this round, so/],
] as const) {
	const r = ticketChange({ ...wrong, ...patch }, ['none'], BR, AT);
	assert.ok(r.kind === 'refused' && says.test(r.why), JSON.stringify([patch, r]));
}
// A merged ticketless round says it has no ticket, not its branch name (nit).
const mergedNone = ticketChange({ id: 'chore/thing', round: 'chore/thing', step: 'merged' }, ['JX-1'], 'chore/thing', AT);
assert.ok(mergedNone.kind === 'refused' && mergedNone.why === 'this round is delivered, so its ticket (none: it has no tracker ticket) stays as it is', JSON.stringify(mergedNone));
assert.equal(ticketLabel({ id: 'chore/thing', round: 'chore/thing' }, 'chore/thing'), 'none', 'ticketless by its name');
assert.equal(ticketLabel({ id: BR, round: BR, ticketless: true }, BR), 'none', 'ticketless by wf ticket none');
assert.equal(ticketLabel({ id: 'JX-1', ids: ['JX-1', 'JX-2'] }, BR), 'JX-1, JX-2');

// L2: TICKET.md's heading naming a ticket the round no longer has is said.
assert.equal(ticketHeadingNote('# JX-1934 — the thing\n', []), "TICKET.md's heading still names JX-1934 (# JX-1934 — the thing): update it, since wf deliver titles the PR from it");
assert.equal(ticketHeadingNote('# JX-1934 — the thing\n', ['JX-1934']), null);
assert.equal(ticketHeadingNote('# The thing\n\nJX-1934 in the body\n', []), null);

// M1: REVIEW.md's header and the PR body show the changes.
const changes = [{ from: 'JX-1934', to: 'none', at: AT }];
assert.match(renderHeader({ round: BR, ticketChanges: changes }), /^ticket-change: JX-1934 → none \(2026-12-08\)$/m);
assert.doesNotMatch(renderHeader({ round: BR }), /ticket-change/);
assert.match(prBody({ ticketChanges: changes, ticket: '', agreement: '', commitLines: ['- abc x'], assessment: '', agreementPath: 'f/AGREEMENT.md' }), /^Ticket changed during the round: JX-1934 → none \(2026-12-08\)$/m);

// The command, in a round.
const repo = mkdtempSync(join(tmpdir(), 'wf-ticket-'));
const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
try {
	git('init', '-q', '-b', 'main');
	writeFileSync(join(repo, '.gitignore'), '.wf/\n');
	git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', BR);
	mkdirSync(join(repo, '.wf'));
	mkdirSync(join(repo, 'bug-reports/r'), { recursive: true });
	writeFileSync(join(repo, 'bug-reports/r/TICKET.md'), '# JX-1934 — the thing\n');
	writeFileSync(join(repo, '.wf/state.json'), JSON.stringify({ wf_version: 6, made_by: 'kit', round: BR, id: 'JX-1934', folder: 'bug-reports/r', class: 'A', base: 'main', step: 'build' }));
	const wf = (...args: string[]) => { const r = wfSync(args, { cwd: repo }); return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }; };
	assert.match(wf('ticket').out, /wf ticket: JX-1934/);
	const cleared = wf('ticket', 'none');
	assert.equal(cleared.code, 0, cleared.out);
	assert.match(cleared.out, /TICKET\.md's heading still names JX-1934/);
	assert.equal(readState(repo)?.ticketless, true);
	assert.equal(readState(repo)?.id, BR);
	assert.equal(readState(repo)?.ticket_changes?.[0]?.from, 'JX-1934');
	assert.match(wf('ticket').out, /wf ticket: none \(this round has no tracker ticket: wf ticket none said so\)/);
	assert.equal(wf('ticket', 'nope').code, 2);
	assert.equal(wf('ticket', 'JX-1934').code, 0);
	assert.deepEqual([readState(repo)?.id, readState(repo)?.ticketless, readState(repo)?.ticket_changes?.length], ['JX-1934', undefined, 2]);
	// Ticketless by its name: it says none, not the branch name (nit).
	writeFileSync(join(repo, '.wf/state.json'), JSON.stringify({ ...readState(repo), id: 'chore/thing', round: 'chore/thing' }));
	git('checkout', '-qb', 'chore/thing');
	assert.match(wf('ticket').out, /wf ticket: none \(this round has no tracker ticket: its id and branch name no ticket key\)/);
} finally {
	rmSync(repo, { recursive: true, force: true });
}
console.log('ticket: green — set, clear, settled from pr on, fix/* needs a key, JX-only keys, changes shown, the command in a round');
