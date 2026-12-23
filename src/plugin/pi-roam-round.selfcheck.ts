// pi-roam-round.selfcheck.ts — a Pi Roam agent is known by the ticket of the bash call it makes, and its round
// follows the T3 round's rules: it claims itself, and its T2 comes from another agent, never from itself.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { t2ApprovalGap } from '../gates/agent-t2.ts';
import { WF_STATE_VERSION } from '../round/state.ts';
import { PI_ROAM_CALLER, piRoamCaller, piRoamRound, readPiRoamCaller, registerPiRoamRound } from './pi-roam-round.ts';

const SESSION = '01a29d35-07a9-7249-beea-8568728929cf';
const ROUND = `pi-roam:${SESSION}/main`;
const REVIEWER = `pi-roam:${SESSION}/42`;
const TICKET = 'a'.repeat(32);
const home = realpathSync(mkdtempSync(join(tmpdir(), 'wf-pi-roam-')));
try {
	const dir = join(home, '.local', 'state', 'wf', 'pi-roam-callers');
	mkdirSync(dir, { recursive: true });
	const file = (ticket: string) => join(dir, `${createHash('sha256').update(ticket).digest('hex')}.json`);
	const mark = (thread: string, ticket = TICKET) => ({ [PI_ROAM_CALLER]: `${thread}#${ticket}` });

	// ── who calls
	assert.equal(piRoamCaller({}), null);
	for (const bad of [ROUND, `${ROUND}#short`, `t3:x/main#${TICKET}`, `pi-roam:../x/main#${TICKET}`]) assert.equal(piRoamCaller({ [PI_ROAM_CALLER]: bad }), null, bad);
	assert.deepEqual(piRoamCaller(mark(ROUND)), { thread: ROUND, ticket: TICKET });
	assert.equal(readPiRoamCaller(mark(ROUND), dir), null, 'no ticket filed');
	writeFileSync(file(TICKET), JSON.stringify({ thread: ROUND }));
	assert.equal(readPiRoamCaller(mark(ROUND), dir), ROUND);
	assert.equal(readPiRoamCaller(mark(REVIEWER), dir), null, 'a ticket filed for another thread');
	writeFileSync(file(TICKET), '{');
	assert.equal(readPiRoamCaller(mark(ROUND), dir), null, 'an unreadable ticket');
	assert.equal(piRoamRound({ T3CODE_THREAD_ID: 'thread:delegated-task:x' }), null, 'T3 alone is not Pi Roam');

	// ── what it is told
	assert.equal(piRoamRound(mark(ROUND), dir), null, 'a mark whose call ended marks nothing');
	writeFileSync(file(TICKET), JSON.stringify({ thread: ROUND }));
	const round = piRoamRound(mark(ROUND), dir);
	assert.ok(round);
	const at = { worktree: 'C:/wt/r', branch: 'fix/r', head: 'abc', wf: 'wf', base: 'refactor/x', agentT2: 'refactor/x', reviewInbox: false, wait: null };
	const assess = round.next({ ...at, say: 'work assess: run it' }) ?? '';
	assert.match(assess, /^round in Pi Roam: you run this round to its open PR yourself\. /);
	assert.match(assess, /\nround in Pi Roam: the parent is the session that briefed you.*pi__agent_to_agent__messages__send.*`wf ask`/);
	assert.match(round.next({ ...at, say: 'done: `wf reap`' }) ?? '', /pi__agent_to_agent__messages__send/, 'said again wherever the parent is answered');
	const personT2 = [true, false].map((reviewInbox) => round.next({ ...at, agentT2: null, reviewInbox, say: 'review: T2 — x' }) ?? '').join('\n');
	const REVIEW_TICKET = 'b'.repeat(32);
	writeFileSync(file(REVIEW_TICKET), JSON.stringify({ thread: REVIEWER }));
	assert.match(piRoamRound(mark(REVIEWER, REVIEW_TICKET), dir)?.next({ ...at, say: 'work assess: run it' }) ?? '', /the parent is your session's main agent; the answer that ends your turn reaches it/);
	assert.match(assess, /pi__subagents__tools__spawn/);
	const t2 = round.next({ ...at, say: 'review: T2 — x' }) ?? '';
	assert.match(t2, /WF_NO_OPEN=1 wf review fix\/r/);
	const said = [assess, t2, personT2.replace(/a T3 or Pi Roam round/g, ''), round.assessHandoff({ folder: 'f', assessmentFile: 'ASSESSMENT.md' }), round.unclaimed({ wf: 'wf' }), round.unclaimed({ wf: 'wf', building: true }), ...(['checkpoint', 'person-base', 'no-round-thread', 'unconfirmed', 'main-agent', 'own'] as const).map((why) => round.t2Refusal({ wf: 'wf', branch: 'fix/r', base: 'b', agentT2: null, why }))].join('\n');
	assert.doesNotMatch(said, /T3|delegate_task|orchestrator_capabilities/, 'no T3 tool or name reaches a Pi Roam agent');

	// ── who may approve
	const text = (thread: string) => `## r\n\nt2-by: agent ${thread}, project rule agentT2Bases refactor/x\nverdict: approved\n`;
	const gap = (caller: string | null, named = caller ?? REVIEWER) => t2ApprovalGap({ text: text(named), base: 'origin/refactor/x', branch: 'fix/r', checkpoint: false, fromPerson: false, t3: true, caller, roundThread: ROUND, bases: ['refactor/x'] });
	assert.equal(gap(REVIEWER), null, 'a fresh agent of the same session');
	assert.match(gap(ROUND) ?? '', /cannot approve its own T2/);
	assert.match(gap('pi-roam:01a297d0-a978-71a1-86da-961f053a7f3b/main') ?? '', /a session's main agent, and only a fresh subagent/, 'the coordinator, or any other session');
	assert.match(gap(null) ?? '', /^Pi Roam did not confirm which thread runs this command/);
	assert.match(gap(REVIEWER, ROUND) ?? '', /but Pi Roam says this session is/);

	// ── `wf claim`, through the real entry
	const repo = join(home, 'repo');
	mkdirSync(join(repo, '.wf'), { recursive: true });
	execFileSync('git', ['init', '-q', '-b', 'fix/r'], { cwd: repo });
	execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: repo });
	const entry = resolve(import.meta.dirname, '..', '..', 'wf.mjs');
	const stateFile = join(repo, '.wf', 'state.json');
	writeFileSync(stateFile, JSON.stringify({ wf_version: WF_STATE_VERSION, round: 'fix/r', base: 'main', step: 'build', folder: 'rounds/r', entry: entry.replace(/\\/g, '/'), approvals: 'inbox' }));
	const claim = (env: Record<string, string>) => spawnSync(process.execPath, [entry, 'claim'], { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, ...env } });
	rmSync(file(TICKET));
	const ended = claim(mark(ROUND));
	assert.notEqual(ended.status, 0, ended.stdout + ended.stderr);
	assert.match(ended.stderr, /this session is not a host's subagent/);
	writeFileSync(file(TICKET), JSON.stringify({ thread: ROUND }));
	const claimed = claim(mark(ROUND));
	assert.equal(claimed.status, 0, claimed.stdout + claimed.stderr);
	assert.equal((JSON.parse(readFileSync(stateFile, 'utf8')) as { round_thread?: string }).round_thread, ROUND);
	const list = join(home, '.config', 'wf', 'pi-roam-rounds.json');
	const listed = () => (JSON.parse(readFileSync(list, 'utf8')) as { rounds: { worktree: string; session: string }[] }).rounds;
	assert.deepEqual(listed().map((r) => r.session), [SESSION], 'claimed: the bridge wakes this session');
	registerPiRoamRound('C:\\wt\\other', 'pi-roam:s2/main', list);
	registerPiRoamRound('C:/wt/other', 'pi-roam:s3/main', list);
	assert.deepEqual(listed().slice(1), [{ worktree: 'C:/wt/other', session: 's3' }], 'one entry a worktree, the others kept');
	writeFileSync(list, '[]');
	assert.match(registerPiRoamRound('C:/wt/r', ROUND, list), /will not wake this session.*Add \{ "worktree": "C:\/wt\/r"/);
	assert.equal(readFileSync(list, 'utf8'), '[]', 'a list wf cannot read is left as it is');
	console.log('pi-roam-round: ok');
} finally {
	rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
