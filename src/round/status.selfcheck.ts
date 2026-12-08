// status.selfcheck.ts — node status.selfcheck.ts → exit 0 when green.
// Two fake worktrees, stubbed list + gh via inject, assert mine-first ordering and the ← waiting on you marker.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plug } from '../seams.ts';
import { allLines, collectRows, formatRow, prLabel, formatAgeSince, processesIn, realDetailFor, inspectRound, porcelainEntries, nameStatusEntries, evidenceBinding, formatInspect } from './status.ts';
import { agreementSha } from './agreement.ts';
import type { Question, State } from './state.ts';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') =>
  (console.log(cond ? `  ok   ${name}` : `  FAIL ${name}${detail ? ` — ${detail}` : ''}`) as unknown) || (cond || failures++);

const root = mkdtempSync(join(tmpdir(), 'wf-status-'));
const fake = (dir: string, state: State | null) => {
  const p = join(root, dir);
  mkdirSync(join(p, '.wf'), { recursive: true });
  if (state) writeFileSync(join(p, '.wf', 'state.json'), JSON.stringify(state));
  return p;
};
const now = Date.parse('2026-09-17T15:00:00.000Z');
const old = fake('wt-old', { round: 'feat/x', class: 'A', step: 'implement', waiting_on: null, since: '2026-09-17T12:00:00.000Z' });
const mine = fake('wt-mine', { round: 'feat/y', class: 'B', step: 'review', waiting_on: 'user', since: '2026-09-17T14:00:00.000Z' });
const bare = fake('wt-bare', null);
const states = new Map([[old, JSON.parse(readFileSync(join(old, '.wf', 'state.json'), 'utf8'))], [mine, JSON.parse(readFileSync(join(mine, '.wf', 'state.json'), 'utf8'))]]);
const prs = [{ headRefName: 'feat/y', number: 42, isDraft: false, reviewDecision: 'APPROVED', statusCheckRollup: [{ conclusion: 'FAILURE' }] }];

const mid = fake('wt-mid', { round: 'feat/z', class: 'A', step: 'pr', waiting_on: 'ci', since: '2026-09-17T14:30:00.000Z' });
states.set(mid, JSON.parse(readFileSync(join(mid, '.wf', 'state.json'), 'utf8')));
const rows = await collectRows({ paths: [mid, old, bare, mine], readState: (p) => states.get(p) ?? null, pullRequests: prs, now });
check('mine-waiting row sorts first', rows[0].path === mine, rows.map((r) => r.path).join(','));
check('longest-waiting sorts before newer within a group', rows[1].path === old && rows[2].path === mid, rows.map((r) => r.path).join(','));
check('stateless worktree sorts last as —', rows.at(-1)!.path === bare && formatRow(rows.at(-1)!).endsWith('—'));
check('first row carries the ← waiting on you marker', formatRow(rows[0], now).includes('← waiting on you'));
check('other rows carry no marker', !formatRow(rows[1], now).includes('← waiting on you'));
check('PR column shows number + decision + failing CI', formatRow(rows[0], now).includes('#42 approved ✗ci'), formatRow(rows[0], now));
check('missing PR shows -', formatRow(rows[1], now).includes(' · -'), formatRow(rows[1], now));
check('age renders hours', formatAgeSince('2026-09-17T14:00:00.000Z', now) === '1h', formatAgeSince('2026-09-17T14:00:00.000Z', now));
check('prLabel tolerates null', prLabel(null) === '-');

// stack arm (offline: stubbed port derivation + probe, no wt, no network).
const ports: Record<string, number> = { 'feat/y': 15748, 'feat/x': 15749, 'feat/z': 15750 };
const ups: Record<number, boolean> = { 15748: true, 15749: false, 15750: true };
const brows = await collectRows({
  paths: [old, mine],
  readState: (p) => states.get(p) ?? null,
  pullRequests: [],
  now,
  basePortFor: async (branch) => ports[branch],
  probeStack: async (port) => ups[port] ?? false,
});
check('stack column shows port + ✓ when the probe answers', formatRow(brows.find((r) => r.path === mine)!, now).includes('stack :15748 ✓'));
check('stack column shows port + ✗ when the probe refuses', formatRow(brows.find((r) => r.path === old)!, now).includes('stack :15749 ✗'));

// Names arm: with a slug the column shows the project's first address for a person (probe unchanged):
// the direct one with no machine plugged in, the machine's name for it when it has one (portless).
const slugs: Record<string, string> = { 'feat/y': 'feat-y', 'feat/x': 'feat-x' };
const nrows = await collectRows({
  paths: [old, mine],
  readState: (p) => states.get(p) ?? null,
  pullRequests: [],
  now,
  basePortFor: async (branch) => ports[branch],
  probeStack: async (port) => ups[port] ?? false,
  slugFor: async (branch) => slugs[branch],
});
check('stack column shows the first app\'s direct address with no machine names', formatRow(nrows.find((r) => r.path === mine)!, now).includes('stack http://localhost:15748 ✓'), formatRow(nrows.find((r) => r.path === mine)!, now));
plug({ project: { names: (slug: string) => ({ b2b: `http://${slug}.b2b.example.localhost` }) } });
const named = await collectRows({ paths: [mine], readState: (p) => states.get(p) ?? null, pullRequests: [], now, basePortFor: async (branch) => ports[branch], probeStack: async (port) => ups[port] ?? false, slugFor: async (branch) => slugs[branch] });
check('stack column shows the machine\'s name for the first app when it has one', formatRow(named[0], now).includes('stack http://feat-y.b2b.example.localhost ✓'), formatRow(named[0], now));

// --all arm: the grouped morning screen over the same fixture worktrees (offline, detail stubbed).
const allStates = new Map<string, State>([
  [old, { id: 'BJEW-1', folder: 'bug-reports/BJEW-1', step: 'build', waiting_on: null, since: '2026-09-17T14:57:00.000Z' }],
  [mine, { id: 'BJEW-2', step: 'review', waiting_on: 'user', since: '2026-09-16T15:00:00.000Z' }],
  [mid, { id: 'BJEW-3', step: 'held', waiting_on: 'einat', since: '2026-09-17T13:00:00.000Z' }],
]);
allStates.set(mine, { ...allStates.get(mine), questions: [{ n: 1, to: 'user', text: 'hide or delete?', default: 'hide' } as Question] });
const readAll = (p: string) => allStates.get(p) ?? null;
const all = allLines({ paths: [old, mine, mid, bare], readState: readAll, detailFor: (_p, s) => (s.step === 'build' ? '2 verification cases' : s.step === 'review' ? 'https://pr/2' : ''), now });
check('groups printed in order: waiting on you, running, held', all.filter((l) => !l.startsWith(' ')).join('|') === 'waiting on you:|running:|held:', all.join('|'));
check('the waiting line is id, step, who, age, detail', all[1] === '  BJEW-2  review  user  24h  https://pr/2', JSON.stringify(all[1]));
check('an open question sits under its round, not sorted away from it', all[2] === '      ? q1 → user: hide or delete? (default: hide)', JSON.stringify(all[2]));
check('a round nobody waits on reads "running"', all[4] === '  BJEW-1  build  running  3m  2 verification cases', JSON.stringify(all[4]));
check('a worktree with no state is not a round', !all.join('|').includes('wt-bare'), all.join('|'));
check('no rounds → no lines', allLines({ paths: [bare], readState: readAll, detailFor: () => '', now }).length === 0);
const allWithInspect = allLines({ paths: [old], readState: readAll, detailFor: () => '', now, inspectFor: () => '  agreement: x' });
check('--all --inspect carries the per-round block under its line', allWithInspect.some((l) => l === '  agreement: x'), allWithInspect.join('|'));
mkdirSync(join(old, 'bug-reports', 'BJEW-1'), { recursive: true });
writeFileSync(join(old, 'bug-reports', 'BJEW-1', 'TICKET.md'), '# t\n\n## Intent\n- x\n\n## Verification\n| # | case | files | check |\n|---|---|---|---|\n| 1 | a | b | c |\n| 2 | a | b | c |\n');
const ticketText = readFileSync(join(old, 'bug-reports', 'BJEW-1', 'TICKET.md'), 'utf8').replace(/\r\n/g, '\n').trimEnd();
check('real detail for agree counts the agreement lines', realDetailFor(old, { ...readAll(old), step: 'agree' }) === `TICKET.md ${ticketText.split('\n').length} lines`, realDetailFor(old, { ...readAll(old), step: 'agree' }));
check('real detail for build counts the verification cases', realDetailFor(old, { ...readAll(old), step: 'build' }) === '2 verification cases', realDetailFor(old, { ...readAll(old), step: 'build' }));

// What still runs in a worktree (seams.processCwds): its own folder and below, nothing beside it.
const cwds = ['C:\\Users\\S\\wt\\fix-a\\', 'C:\\Users\\S\\wt\\fix-a\\packages\\backend\\', 'C:\\Users\\S\\wt\\fix-ab\\', 'C:\\Users\\S\\'];
check('procs: the worktree and below, from a process block, with backslashes and a trailing one', processesIn('C:/Users/S/wt/fix-a', cwds, true) === 2);
check('procs: a sibling whose name starts the same is not inside', processesIn('C:/Users/S/wt/fix-ab', cwds, true) === 1);
check('procs: case-blind on Windows only', processesIn('c:/users/s/wt/fix-a', cwds, true) === 2 && processesIn('c:/users/s/wt/fix-a', cwds, false) === 0);
check('procs: shown in the row when counted, absent when not', formatRow({ path: 'p', state: null, pr: '-', stack: null, processes: 3 }).endsWith(' · 3 procs') && !formatRow({ path: 'p', state: null, pr: '-', stack: null }).includes('procs'));

// The inspect block (#114): the in-flight diff, evidence, facts and references, from injected git.
const ir = join(root, 'wt-inspect');
const irFolder = join(ir, 'bug-reports', 'BJEW-9');
mkdirSync(join(ir, '.wf'), { recursive: true });
mkdirSync(irFolder, { recursive: true });
writeFileSync(join(irFolder, 'AGREEMENT.md'), '# a\n\n## Observed\n- x at `a.ts:1`\n\n## Agreed\n- do it\n\n## Verification\n| # | case | files | check |\n|---|---|---|---|\n| 1 | a | b | c |\n');
writeFileSync(join(irFolder, 'ASSESSMENT.md'), 'Verdict: repair\nhead: abcd1234\n\n## Intent\nmet: before: 1 after: 2\n');
writeFileSync(join(irFolder, 'AGREEMENT-REVIEW.md'), 'agreement-sha: deadbeef\n\nverdict: approved\n');
writeFileSync(join(irFolder, 'option-a.html'), '<p>x</p>\n');
writeFileSync(join(ir, '.wf', 'AGREEMENT.html'), '<p>agreement page</p>\n');
writeFileSync(join(ir, '.wf', 'checks.log'), '{"row":1,"result":"red"}\nnot json\n{"row":3,"result":"green","content":"run 3"}\n');
const irState: State = { wf_version: 3, class: 'B', folder: 'bug-reports/BJEW-9', step: 'build', base: 'dev', questions: [{ n: 1, to: 'user', text: 'hide or delete?', asked: '2026-10-10T00:00:00Z' }], session: { harness: 'pi', id: 'sess-1234567890', transcript: 'C:/t/s.jsonl', step: 'build', at: '2026-10-10T01:00:00Z' }, decisions: [{ text: 'keep it', at: '2026-10-10T00:30:00Z' }] };
const gitFake = (args: string[]) => args[0] === 'status' ? ' M packages/x.ts\0?? bug-reports/BJEW-9/new.md\0' : ' packages/x.ts | 5 +++--\n 2 files changed, 5 insertions(+), 2 deletions(-)\n';
const fakeIdentity = () => 'run 3';
check('porcelain keeps git\'s exact staged/unstaged XY', JSON.stringify(porcelainEntries('M  a.ts\0 M b.ts\0MM c.ts\0?? d.ts\0')) === JSON.stringify([{ status: 'M ', path: 'a.ts' }, { status: ' M', path: 'b.ts' }, { status: 'MM', path: 'c.ts' }, { status: '??', path: 'd.ts' }]));
check('porcelain -z takes a rename\'s new path and skips its original, unquoted', JSON.stringify(porcelainEntries('R  src/New name.ts\0src/Old name.ts\0?? src/עברית.ts\0')) === JSON.stringify([{ status: 'R ', path: 'src/New name.ts' }, { status: '??', path: 'src/עברית.ts' }]));
check('evidence binding: only a matching recomputed identity is current', evidenceBinding({ row: 1, result: 'green', content: 'tree:c' }, 'tree:c') === 'current' && evidenceBinding({ row: 1, result: 'green', content: 'tree:c' }, 'tree:x') === 'stale' && evidenceBinding({ row: 1, result: 'green', content: 'tree:c' }, null) === 'unknown' && evidenceBinding({ row: 1, result: 'green' }, 'tree:c') === 'unknown');
const reasonInspect = inspectRound({ path: ir, state: { ...irState, step: 'build', build_reason: { kind: 'work', text: 'repair the arrow proof' } }, git: gitFake, identity: fakeIdentity });
check('inspect shows the durable build dispatch reason', formatInspect(reasonInspect).includes('build reason: repair the arrow proof'));
const insp = inspectRound({ path: ir, state: irState, git: gitFake, guidance: ['docs/agents'], wfRoot: '/wf', identity: fakeIdentity });
check('inspect names the agreement for the class', insp.agreement.file === 'bug-reports/BJEW-9/AGREEMENT.md' && insp.agreement.exists && !!insp.agreement.sha, JSON.stringify(insp.agreement));
check('inspect lists the in-flight diff with git\'s XY', insp.diff.files?.map((f) => `${f.status} ${f.path}`).join() === ' M packages/x.ts,?? bug-reports/BJEW-9/new.md', JSON.stringify(insp.diff.files));
check('inspect carries the diff stat summary', (insp.diff.stat ?? '').includes('2 files changed'), String(insp.diff.stat));
check('inspect reads the latest case evidence and binds it to the recomputed identity', insp.evidence.case?.row === 3 && insp.evidence.case?.result === 'green' && insp.evidence.case?.content === 'run 3' && insp.evidence.binding === 'current', JSON.stringify(insp.evidence));
check('inspect facts: assessment verdict + head, T1, questions, decisions', insp.facts.assessment?.verdict === 'repair' && insp.facts.assessment?.head === 'abcd1234' && insp.facts.t1.verdict === 'approved' && insp.facts.questions[0]?.n === 1 && insp.facts.decisions[0]?.text === 'keep it', JSON.stringify(insp.facts));
check('T1 reads STALE while the approved sha is not the material sha', /T1 STALE/.test(formatInspect(insp)) && !/T1 approved/.test(formatInspect(insp)), formatInspect(insp));
writeFileSync(join(irFolder, 'AGREEMENT-REVIEW.md'), `agreement-sha: ${agreementSha(ir, 'B', 'bug-reports/BJEW-9')}\n\nverdict: approved\n`);
check('T1 reads approved when the reviewed sha is the material sha', /T1 approved/.test(formatInspect(inspectRound({ path: ir, state: irState, git: gitFake, identity: fakeIdentity }))));
writeFileSync(join(irFolder, 'AGREEMENT-REVIEW.md'), 'agreement-sha: deadbeef\n\nverdict: approved\n');
check('inspect says blocked only when BLOCKED.md is there', insp.facts.blocked === false && (writeFileSync(join(irFolder, 'BLOCKED.md'), 'Question: x\n'), inspectRound({ path: ir, state: irState, git: gitFake, identity: fakeIdentity }).facts.blocked === true));
check('inspect references the session, artifacts (round + .wf pages) and guidance', insp.refs.session?.id === 'sess-1234567890' && insp.refs.artifacts.includes('option-a.html') && insp.refs.artifacts.includes('.wf/AGREEMENT.html') && insp.refs.guidance.includes('docs/agents') && insp.refs.guidance.some((g) => g.endsWith('ROUND.md')), JSON.stringify(insp.refs));
check('a base git cannot resolve keeps the listing and names its own reason, never clean', (() => { const d = inspectRound({ path: ir, state: { ...irState, base: 'origin/nope' }, git: (args: string[]) => { if (args[0] === 'diff') throw new Error('ambiguous argument'); return ' M packages/x.ts\0'; }, identity: fakeIdentity }).diff; return d.files?.length === 1 && d.stat === null && d.statError !== null && /origin\/nope/.test(d.statError); })());
check('git that cannot read the worktree reads diff as unknown, not empty', (() => { const d = inspectRound({ path: ir, state: irState, git: () => { throw new Error('no git'); }, identity: fakeIdentity }).diff; return d.files === null && d.error === 'git could not read this worktree'; })());
check('the inspect block names the agreement, diff, evidence, facts and refs', ['agreement:', 'diff:', 'evidence:', 'facts:', 'refs:'].every((k) => formatInspect(insp).includes(`  ${k}`)), formatInspect(insp));
check('the inspect block shows the recorded local feedback', formatInspect(insp).includes('decision: 2026-10-10 keep it'), formatInspect(insp));
check('inspect exposes the opener as the recorded reference, absent when none', inspectRound({ path: ir, state: { ...irState, opened_by: { pane: 'abc123', session: 'sess-9' } }, git: gitFake, identity: fakeIdentity }).refs.openedBy?.pane === 'abc123' && insp.refs.openedBy === null && !formatInspect(insp).includes('opened by'), JSON.stringify(insp.refs));
check('the inspect block names the opener when it is there', formatInspect(inspectRound({ path: ir, state: { ...irState, opened_by: { pane: 'abc123', session: 'sess-9' } }, git: gitFake, identity: fakeIdentity })).includes('opened by pane=abc123, session=sess-9'));
check('name-status lists the committed change set, a rename by its destination, -z unquoted', JSON.stringify(nameStatusEntries('A\0committed.txt\0R100\0old.ts\0new.ts\0M\0עברית.ts\0')) === JSON.stringify([{ status: 'A', path: 'committed.txt', committed: true }, { status: 'R100', path: 'new.ts', committed: true }, { status: 'M', path: 'עברית.ts', committed: true }]));

// Committed work vs base: porcelain is vs HEAD, so the listing must also enumerate the base..HEAD
// change set or a clean worktree ahead of base reads as 0 entries/clean (2026-10-10 closure, F3).
// Real git in a throwaway repo, the same inspectRound path the CLI runs.
{
  const repo = mkdtempSync(join(tmpdir(), 'wf-status-diff-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@e.invalid', ...args], { encoding: 'utf8' }).trim();
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'core.autocrlf', 'false');
    writeFileSync(join(repo, 'base.txt'), 'base\n'); git('add', '-A'); git('commit', '-qm', 'base');
    git('checkout', '-qb', 'fix/x');
    const folder = 'bug-reports/x';
    mkdirSync(join(repo, folder), { recursive: true });
    mkdirSync(join(repo, '.wf'), { recursive: true });
    writeFileSync(join(repo, folder, 'AGREEMENT.md'), '# AGREEMENT\n\n## Observed\n- x\n\n## Agreed\n- y\n\n## Verification\n\n| # | case | files | check |\n|---|---|---|---|\n| 1 | a | b | c |\n');
    writeFileSync(join(repo, '.wf', 'state.json'), JSON.stringify({ wf_version: 3, round: 'fix/x', id: 'x', folder, class: 'B', step: 'review', base: 'main' }));
    writeFileSync(join(repo, 'committed.txt'), 'committed\n');
    git('add', '-A'); git('commit', '-qm', 'the whole round committed, worktree clean');
    const st = JSON.parse(readFileSync(join(repo, '.wf', 'state.json'), 'utf8')) as State;
    const realGit = (args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const d = inspectRound({ path: repo, state: st, git: realGit, identity: fakeIdentity }).diff;
    check('a clean worktree ahead of base lists the committed file, not 0 entries as clean', d.files?.some((f) => f.path === 'committed.txt' && f.committed) === true, JSON.stringify(d));
    const line = formatInspect(inspectRound({ path: repo, state: st, git: realGit, identity: fakeIdentity }));
    check('the committed-only diff does not read 0 entries/(clean), it names the clean working tree', /diff: \d+ entr/.test(line) && !/diff: 0 entr/.test(line) && !/\(clean\)/.test(line) && /working tree clean/.test(line) && /committed\.txt \(committed\)/.test(line), line);
    git('checkout', '-q', 'main');
    writeFileSync(join(repo, 'upstream-only.txt'), 'upstream\n'); git('add', 'upstream-only.txt'); git('commit', '-qm', 'upstream moved after the round forked');
    git('checkout', '-q', 'fix/x');
    const moved = inspectRound({ path: repo, state: st, git: realGit, identity: fakeIdentity });
    check('a moving base never shows an upstream addition as the round deleting it', !moved.diff.files?.some((f) => f.path === 'upstream-only.txt') && moved.diff.files?.some((f) => f.path === 'committed.txt' && f.committed) === true, JSON.stringify(moved.diff));
    const fork = git('merge-base', 'main', 'HEAD');
    const expectedStat = git('diff', '--stat', fork).split('\n').map((s) => s.trim()).filter(Boolean).at(-1);
    check('inspection stat measures the same merge-base delta as the round check', moved.diff.stat === expectedStat, JSON.stringify({ actual: moved.diff.stat, expected: expectedStat }));
  } finally { rmSync(repo, { recursive: true, force: true }); }
}
rmSync(root, { recursive: true, force: true });
console.log(failures ? `\n${failures} FAILURE(S)` : '\nall arms green');
process.exit(failures ? 1 : 0);
