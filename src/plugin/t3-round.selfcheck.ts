// t3-round.selfcheck.ts — node src/plugin/t3-round.selfcheck.ts → exit 0 when green.
// A round in a T3 subagent runs itself to its open PR (2026-12-08; #275 review): what `wf next`, `wf brief
// assess` and `WF_NO_OPEN=1 wf review` tell the thread that runs the round, what its assessor and T2 agent
// get instead, what `wf review --done` refuses, and the same commands outside a subagent printing exactly
// what they printed before.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixtureRepo } from '../fixture-template.ts';
import { wfEntryCommand } from '../paths.ts';
import { plug, seams } from '../seams.ts';
import type { RoundWait } from '../seams.ts';
import type { Question } from '../round/state.ts';
import { handoffText, runBrief } from '../round/brief.ts';
import { roundWait, runNext, subagentRoundLines } from '../round/next.ts';
import { runReview } from '../gates/review.ts';
import { t2Gap } from '../gates/deliver.ts';
import { approvalBinding } from '../gates/review-format.ts';
import { runStep } from '../round/step.ts';
import { PARENT_RULE, finalLine, isT3Subagent, subagentAssessHandoff, subagentNextLines, subagentT2AgentSteps, subagentT2Refusal, subagentUnclaimed, t3SubagentRound } from './t3-round.ts';
import { runClaim } from '../round/claim.ts';
import { run as runWf, stepRecordsBuilder } from '../run.ts';
import { WF_STATE_VERSION } from '../round/state.ts';
import { INBOX_NEEDED, approvalSectionSha, inboxReviewInput } from '../gates/agent-t2.ts';
import { changedFiles } from '../gates/check.ts';
import { t3SessionSeams } from './t3code.ts';

// ── where it applies: a delegated T3 thread with T3's credentials, nowhere else
const ROUND = 'thread:delegated-task:command%3Amcp%3A11000cdb%3Adelegate-task%3Around-jx-1';
const ASSESSOR = 'thread:delegated-task:command%3Amcp%3A22000cdb%3Adelegate-task%3Aassess-jx-1-1';
const MCP = { T3_MCP_URL: 'http://127.0.0.1:3773/mcp', T3_MCP_BEARER_TOKEN: 'secret-not-for-output' };
const ACP = { T3_ACP_MCP_ENDPOINT: 'http://127.0.0.1/acp', T3_ACP_MCP_AUTHORIZATION: 'Bearer secret-not-for-output' };
assert.equal(isT3Subagent({ T3CODE_THREAD_ID: ` ${ROUND} ` }), true);
assert.equal(isT3Subagent({ T3CODE_THREAD_ID: 'mcp:d792bc7e-dd88' }), false);
assert.equal(isT3Subagent({ T3CODE_THREAD_ID: `mcp:x/${ROUND}` }), false, 'the shape is anchored at the start (L1)');
assert.equal(isT3Subagent({}), false);
assert.equal(t3SessionSeams({}).subagentRound, null, 'no host: the kit\'s text');
assert.equal(t3SessionSeams({ PI_SESSION_ID: 'p', REX_SESSION: 'r' }).subagentRound, null, 'Rex or plain Pi: the kit\'s text');
assert.equal(t3SessionSeams({ ...MCP, T3CODE_THREAD_ID: 'mcp:d792bc7e-dd88' }).subagentRound, null, 'a top-level T3 thread keeps its text');
assert.equal(t3SessionSeams({ ...MCP }).subagentRound, null, 'T3 without a thread id keeps its text');
assert.equal(t3SessionSeams({ T3CODE_THREAD_ID: ROUND }).subagentRound, null, 'a thread id without T3\'s credentials is not a T3 session');
assert.equal(t3SessionSeams({ ...MCP, T3CODE_THREAD_ID: ROUND }).subagentRound?.thread, ROUND);
assert.equal(t3SessionSeams({ ...ACP, T3CODE_THREAD_ID: ` ${ROUND} ` }).subagentRound?.thread, ROUND);

// ── what a wait asks of the round, from its state (#275 review, 2)
const wf = 'node "C:/wf/env/wf.mjs"';
const q = (n: number, patch: Partial<Question> = {}): Question => ({ n, to: 'user', text: `question ${n}`, asked: '2026-12-08T00:00:00.000Z', ...patch });
const t1 = (patch: Partial<Question> = {}) => q(4, { text: 'T1: approve the agreed material (agreement-sha s1)', source: 'AGREEMENT-REVIEW.md#agreement-sha:s1', ...patch });
const sent = { ref: 'msg_1', url: 'http://inbox/#msg_1' };
const waitOf = (say: string, questions: Question[] = [], inbox = true) => roundWait(say, { questions, t1Sha: 's1', inbox, wf, branch: 'feat/jx-1' });
const stuck: RoundWait = { kind: 'stuck' };
for (const say of [
	`wait user: the repro result is in the agreement — the person decides. Go on: \`${wf} step build\``,
	`wait user: T2 was closed without a verdict — \`${wf} review feat/jx-1\` again when they are ready`,
	'wait user: BLOCKED.md has no Question: line — read it',
	'wait user: confirmed delivery receipt missing; restore original delivery evidence before tracker completion',
	'wait user: step "x" has no next action',
	'wait user: the round is held (wf step <name> resumes it)',
	'wait remote: gh is down; retry wf next when the remote can settle the published candidate',
]) assert.deepEqual(waitOf(say), stuck, say);
assert.deepEqual(waitOf('wait user: q3 the reviewer explicitly blocked the round. Read ASSESSMENT.md and rule', [q(3, { source: 'ASSESSMENT.md#h#report:x' })]), { kind: 'send', commands: [`${wf} inbox`] }, 'a question wf next recorded itself is sent with wf inbox');
assert.deepEqual(waitOf('wait user: q3 x', [q(3, { inbox_message: { key: 'k', subject: 's', body: 'b' }, inbox_send: { at: 't', outcome: 'not-sent' } })]), { kind: 'send', commands: [`${wf} inbox`] });
assert.deepEqual(waitOf('wait user: q3 x\nwait user: q5 y', [q(3, { inbox: sent }), q(5, { inbox: sent })]), { kind: 'inbox', questions: 'q3, q5' });
assert.deepEqual(waitOf('wait user: q3 x', [q(3, { inbox: { ...sent, reply: { ref: 'msg_2', text: 'yes', sequence: 1 } } })]), { kind: 'act' }, 'a reply waits to be saved and ruled on');
assert.deepEqual(waitOf('wait saar: q3 x', [q(3, { to: 'saar' })]), stuck, 'a question for someone wf cannot reach');
assert.deepEqual(waitOf('wait user: q3 x', [q(3)], false), { kind: 'stuck', needsInbox: true }, 'no Inbox here (or WF_NO_OPEN=1): the Inbox is what is needed (#275 re-review 2, M1)');
assert.deepEqual(waitOf('wait user: T1 on the agreement is recorded (q4) but not sent', [t1()]), { kind: 'send', commands: [`${wf} agree feat/jx-1`] });
assert.deepEqual(waitOf('wait user: T1 (q4): in doubt', [t1({ inbox_send: { at: 't', outcome: 'unknown' } })]), { kind: 'send', commands: [`${wf} inbox`] });
assert.deepEqual(waitOf('wait user: T1 on the agreement is in the person\'s Inbox (q4)', [t1({ inbox: sent })]), { kind: 'inbox', questions: 'q4' });
assert.deepEqual(waitOf('wait user: T1 (q4) was sent for agreement-sha s0', [t1({ source: 'AGREEMENT-REVIEW.md#agreement-sha:s0', inbox: sent })]), { kind: 'send', commands: [`${wf} agree feat/jx-1`] });
assert.deepEqual(waitOf('wait user: the person\'s reply to T1 (q4) is approved', [t1({ inbox: { ...sent, reply: { ref: 'm', text: 'ok', sequence: 1, answers: [{ prompt: 'p', selected: ['Approve'] }] } } })]), { kind: 'send', commands: [`${wf} inbox`] });
assert.deepEqual(waitOf('wait user: the person replied to T1 (q4) without picking', [t1({ inbox: { ...sent, reply: { ref: 'm', text: 'why?', sequence: 1 } } })]), { kind: 'act' });
assert.deepEqual(waitOf(`wait user: T1 on AGREEMENT.md is not sent to the person yet — \`${wf} agree feat/jx-1\` sends it to their Inbox`), { kind: 'send', commands: [`${wf} agree feat/jx-1`] });
assert.deepEqual(waitOf(`wait user: T1 on AGREEMENT.md — \`${wf} agree feat/jx-1\``, [], false), { kind: 'stuck', needsInbox: true });
assert.match(subagentNextLines({ ...{ worktree: 'C:/wt', branch: 'feat/jx-1', head: null, wf, base: 'dev', agentT2: null, reviewInbox: false }, say: 'wait user: q3 x', wait: { kind: 'stuck', needsInbox: true } }) ?? '', /this wait goes to the person's Inbox, and the Inbox is not reachable here \(Plannotator not installed, or not answering\)\. Answer the parent: this line, that the person's Inbox is needed/);
assert.deepEqual(waitOf('wait user: blocked — which label?'), { kind: 'send', commands: [`${wf} ask --blocked`, `${wf} inbox`] });
assert.equal(waitOf('wait user: PR https://x/pull/9 remains open'), null, 'the open PR has its own line');
assert.equal(waitOf('work build: x'), null);

// ── the lines under each instruction (pure)
const at = { worktree: 'C:/wt/jeweleryx/t3-1', branch: 'feat/jx-1', head: 'abc123' as string | null, wf, base: 'dev', agentT2: null as string | null, reviewInbox: true, wait: null as RoundWait | null };
const lines = (say: string, patch: Partial<typeof at> = {}) => subagentNextLines({ ...at, say, ...patch }) ?? '';
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const assess = lines(`work assess: run \`${wf} brief assess\` in this worktree and do exactly what it prints — a fresh independent reviewer context is required`);
assert.match(assess, /^round in a T3 subagent: you run this round to its open PR yourself/);
assert.match(assess, /Start the assessor yourself, unless one you started for this HEAD is still running: call orchestrator_capabilities once in this thread before your first delegate_task, then delegate_task with role "review", isolation "shared" \(it works in this worktree\) and mode "async"/);
assert.ok(assess.includes(`"You are the independent assessor of the wf round feat/jx-1 in C:/wt/jeweleryx/t3-1, at HEAD abc123. You built none of this work. Run \`${wf} brief assess\` in that worktree and do exactly what it prints. Fix nothing."`), assess);
assert.match(assess, /never this session, and never an assessor that already reported\. After a repair, start a new one the same way\./);
assert.ok(assess.includes(`Then end your turn with exactly this line and nothing else: \`${finalLine('feat/jx-1', 'assessor running')}\`.`), assess);
assert.equal(finalLine('feat/jx-1', 'assessor running'), 'round feat/jx-1: assessor running — nothing for you');
// Live smoke of #275: a failed assessor is stuck, not a reason to start another.
assert.ok(assess.includes(`If its completion says it failed (an error from the host or the agent, and no assessment written), you are stuck: do not start another one; answer the parent with that error and \`${wf} next\`, then end your turn.`), assess);
// Live smoke 3, note 4: one rule for the parent, said once; no line that says the parent is out of the loop.
assert.ok(assess.startsWith(`round in a T3 subagent: you run this round to its open PR yourself. ${PARENT_RULE}`), assess);
assert.equal(PARENT_RULE, 'Your parent hears from you three times only: when the PR is open, when you are stuck (a failed assessor, T2 agent or wf command counts), and after the merge. Nothing else goes to it, a wait included.');
assert.doesNotMatch(assess, /not in the loop|do not report/i);

const agentT2 = lines('review: T2 — see the fix first', { base: 'refactor/business-transactions', agentT2: 'refactor/business-transactions' });
assert.match(agentT2, /T2 on refactor\/business-transactions may be done by an independent agent \(project rule agentT2Bases: refactor\/business-transactions\)/);
assert.match(agentT2, /Start it yourself, unless one you started is still running/);
assert.ok(agentT2.includes(`You built none of this round and wrote none of its assessments. Run \`WF_NO_OPEN=1 ${wf} review feat/jx-1\` in that worktree and do what it prints.`), agentT2);
assert.match(agentT2, /Never this session, an assessor, or a T2 agent that already reported\./);
assert.ok(agentT2.includes(finalLine('feat/jx-1', 'T2 agent running')), agentT2);
assert.match(agentT2, /If its completion says it failed \(an error from the host or the agent, and no verdict recorded\), you are stuck: do not start another one/);
const personT2 = lines('review: T2 — see the fix first');
assert.ok(personT2.includes(`T2 is the person's. Run \`${wf} review feat/jx-1\` yourself: it sends T2 to their Inbox`), personT2);
assert.ok(personT2.includes(finalLine('feat/jx-1', "T2 waiting on the person's Inbox")), personT2);
assert.doesNotMatch(personT2, /delegate_task|WF_NO_OPEN/);
assert.ok(lines('review: T2 — see the fix first', { reviewInbox: false }).includes(`${INBOX_NEEDED} Answer the parent: what was built, what the assessments found, and that the person's Inbox with code review is needed: turn it on, then \`${wf} review feat/jx-1\`.`), 're-review 2, M1: what is needed, not a T2 the parent would be refused');

// Re-review 3, L3: a send that fails is stuck, as a failed agent is.
assert.ok(lines('wait user: q3 x', { wait: { kind: 'send', commands: [`${wf} inbox`] } }).endsWith(`do not end your turn before it is sent. If a command fails, you are stuck: answer the parent with its error and \`${wf} next\`, then end your turn.`));
const inboxWait = lines('wait user: q2 a\nwait user: q3 b', { wait: { kind: 'inbox', questions: 'q2, q3' } });
assert.ok(inboxWait.includes(`their reply wakes this thread. End your turn with exactly this line and nothing else: \`round feat/jx-1: waiting on the person's Inbox (q2, q3) — nothing for you\`.`), inboxWait);
assert.ok(lines('wait user: q3 x', { wait: { kind: 'send', commands: [`${wf} ask --blocked`, `${wf} inbox`] } }).includes(`Run \`${wf} ask --blocked\`, then \`${wf} inbox\`, then \`${wf} next\` again; do not end your turn before it is sent.`));
assert.match(lines('wait user: q3 x', { wait: { kind: 'act' } }), /this wait needs you first: do what the line says/);
assert.match(lines('wait user: step "x" has no next action', { wait: stuck }), new RegExp(`no route to the person for this wait.*Answer the parent: this line, what you tried, and \`${esc(wf)} next\`\\. Then end your turn\\.`));
assert.equal(subagentNextLines({ ...at, say: 'wait user: q3 x', wait: null }), null);

// #275 review, 3: the line promises the card's wake only when the instruction names the card.
const prWithCard = lines('wait user: PR https://github.com/o/r/pull/9 remains open for human merge (merge card: http://inbox/#c; the person\'s "done" wakes this session); after it merges run `wf deliver` to reconcile, then `wf next`');
assert.match(prWithCard, /wf sent the merge card\. If you have not yet, answer the parent now, once: what was built, what the assessments and T2 found, the PR URL and head, and the exact `.* next`\. Otherwise end your turn with exactly this line and nothing else: `round feat\/jx-1: PR open, waiting on the person's merge — nothing for you`\./);
assert.match(prWithCard, /"done" on the merge card wakes this thread: run `.* deliver`, then `.* next`/);
const prNoCard = lines('wait user: PR https://github.com/o/r/pull/9 remains open for human merge; after it merges run `wf deliver` to reconcile, then `wf next`');
assert.match(prNoCard, /wf has not sent the merge card, so nothing will wake this thread after the merge\..*the parent must resume this round after the merge/);
assert.doesNotMatch(prNoCard, /wakes this thread: run/);
assert.match(lines(`done: \`${wf} reap feat/jx-1\``), /Answer the parent once more: the merge, the merged-base result, and this `done:` line\. Leave the reap to the parent\./);
for (const quiet of ['work build: run `wf brief build`', 'work agree: run `wf brief agree`', 'deliver: T2 approved — `wf deliver`', 'post: JX-1 — fill', 'classify: the round measures class B', 'follow-up: x'])
	assert.equal(subagentNextLines({ ...at, say: quiet }), null, quiet);

// Only the thread that runs the round gets them (#275 review, 5); the agent T2 decision comes from its base,
// and the Inbox is asked only at the person's T2.
{
	let asked = 0;
	const reviewInbox = () => { asked++; return true; };
	const round = t3SubagentRound({ T3CODE_THREAD_ID: ROUND });
	const assessor = t3SubagentRound({ T3CODE_THREAD_ID: ASSESSOR });
	const o = { worktree: 'C:\\wt\\x', branch: 'feat/jx-1', head: 'h', entry: 'C:/wf/env/wf.mjs', roundThread: ROUND, wait: null, reviewInbox };
	assert.equal(subagentRoundLines('review: T2 — x', { ...o, base: 'origin/dev' }, null), null, 'no subagent seam: nothing');
	assert.equal(subagentRoundLines('review: T2 — x', { ...o, base: 'origin/refactor/business-transactions' }, assessor), null, 'an assessor or T2 agent is never told to start one');
	assert.equal(subagentRoundLines('work assess: x', { ...o, base: 'origin/dev', roundThread: undefined }, round), subagentUnclaimed({ wf: wfEntryCommand('C:/wf/env/wf.mjs') }), 'a round that recorded no thread keeps its text, and gets only the claim line (#275 re-review M2)');
	assert.match(subagentRoundLines('review: T2 — x', { ...o, base: 'origin/refactor/business-transactions' }, round) ?? '', /independent agent \(project rule agentT2Bases: refactor\/business-transactions\)/);
	assert.match(subagentRoundLines('review: T2 — x', { ...o, base: 'origin/dev' }, round) ?? '', /T2 is the person's/);
	assert.match(subagentRoundLines('review: T2 — x', { ...o, base: null }, round) ?? '', /T2 is the person's/);
	assert.equal(asked, 2, 'the Inbox is asked only where agent T2 is not allowed');
	assert.match(subagentRoundLines('work assess: x', { ...o, base: 'origin/dev' }, round) ?? '', /in C:\/wt\/x, at HEAD h/);
	assert.equal(asked, 2, 'not asked away from T2');
}

// ── the assessor's handoff, the T2 agent's steps and the refusals (pure)
const assessorHandoff = subagentAssessHandoff({ folder: 'bug-reports/r', assessmentFile: 'ASSESSMENT.md' });
assert.match(assessorHandoff, /^\n## Handoff\n\nYou are the assessor a wf round started as a T3 subagent\. You built none of this work; if you did, stop and say so\. Fix nothing, start no agents, and send nothing to the person: no `wf ask`, `wf agree` or `wf review`/);
assert.match(assessorHandoff, /A question or a blocker for the person goes in your report as `Verdict: blocked`, with the question in it; the round asks it\./, '#275 review, 7');
assert.match(assessorHandoff, /After writing `bug-reports\/r\/ASSESSMENT\.md` as specified above, run `wf next` once to check that wf takes it/);
assert.match(assessorHandoff, /end your turn with your verdict and the first line `wf next` printed\. Your completion wakes the round/);
const t2 = subagentT2AgentSteps({ wf, branch: 'feat/jx-1', base: 'refactor/business-transactions', file: 'C:/wt/x/bug-reports/r/REVIEW.md', agentT2: 'refactor/business-transactions', thread: ASSESSOR });
assert.match(t2, /^T2 by an independent agent \(project rule agentT2Bases: refactor\/business-transactions; round base refactor\/business-transactions\)\. This T2 is yours only if you built none of this round and wrote none of its assessments; otherwise stop, and say so\./);
assert.ok(t2.includes(`\`t2-by: agent ${ASSESSOR}, project rule agentT2Bases refactor/business-transactions\``), t2);
assert.match(t2, /replace `verdict: pending …` with `verdict: approved` or `verdict: changes-requested`/);
assert.ok(t2.includes(`Run \`${wf} review feat/jx-1 --done\`, then end your turn`), t2);
assert.match(t2, /Do not deliver, post, merge or start agents/);
assert.match(subagentT2Refusal({ wf, branch: 'feat/jx-1', base: 'dev', agentT2: null, why: 'person-base' }), /^T2 on dev is the person's: no project rule lets an agent record it \(agentT2Bases\)\. If you are an agent asked to do this T2, stop and say so\./);
assert.match(subagentT2Refusal({ wf, branch: 'feat/jx-1', base: 'refactor/business-transactions', agentT2: 'refactor/business-transactions', why: 'own' }), /^this thread runs or ran the round \(or ran its build commands\), so it cannot be its own T2: start a fresh T2 agent/);
assert.ok(subagentT2Refusal({ wf, branch: 'feat/jx-1', base: 'dev', agentT2: null, why: 'checkpoint' }).includes(`a checkpoint review is the person's, and in a T3 subagent only their Inbox reply is recorded: send it to the person with \`${wf} review feat/jx-1 --checkpoint\`, without WF_NO_OPEN.`), 're-review L1');
assert.ok(subagentT2Refusal({ wf, branch: 'feat/jx-1', base: 'refactor/business-transactions', agentT2: 'refactor/business-transactions', why: 'no-round-thread' }).includes(`claim itself with \`${wf} claim\``), 're-review M2');
assert.ok(subagentUnclaimed({ wf }).includes(`run \`${wf} claim\`, then \`${wf} next\``));

// ── the commands, in a real round
const folder = 'bug-reports/r';
const roundAt = (base: string, step = 'assess', roundThread: string | null = null) => {
	const repo = fixtureRepo('wf-t3-round-', { 'a.txt': 'base\n', '.gitignore': '.wf/\n' }, 'main');
	const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
	if (base !== 'main') git('branch', base);
	git('checkout', '-qb', 'fix/r');
	mkdirSync(join(repo, folder), { recursive: true });
	writeFileSync(join(repo, folder, 'TICKET.md'), '# r\n## Intent\n- keep the scroll — the person\n## Notes\n- **T2 walk.** none — nothing visible\n');
	writeFileSync(join(repo, 'a.txt'), 'changed\n');
	git('add', '-A'); git('commit', '-qm', 'work');
	mkdirSync(join(repo, '.wf'));
	writeFileSync(join(repo, '.wf/state.json'), JSON.stringify({ wf_version: 3, made_by: 'kit', round: 'fix/r', id: 'r', folder, class: 'A', base, step, ...(roundThread ? { round_thread: roundThread } : {}) }));
	return repo;
};
// A clean assessment of HEAD: `wf next` takes the round to T2.
const assessed = (base: string, roundThread: string | null = ROUND) => {
	const repo = roundAt(base, 'assess', roundThread);
	const head = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
	writeFileSync(join(repo, folder, 'ASSESSMENT.md'), `# r — assessment\nVerdict: clean\nhead: ${head}\nassessed-at: 2026-12-08T00:00:00.000Z\n## Intent\n- keep the scroll: met\n`);
	return repo;
};
// Each command runs here, in this process, with the seams set as a T3 subagent's (or not) entry would set
// them. A refusal's process.exit is caught as its code.
class Exited extends Error {
	code: number;
	constructor(code: number) { super(`exit ${code}`); this.code = code; }
}
const run = async (cwd: string, f: () => Promise<unknown>) => {
	const previous = process.cwd();
	const log = console.log, error = console.error, write = process.stdout.write, exit = process.exit;
	let out = '', err = '', code = 0;
	console.log = (...a: unknown[]) => { out += `${a.join(' ')}\n`; };
	console.error = (...a: unknown[]) => { err += `${a.join(' ')}\n`; };
	process.stdout.write = ((s: string) => { out += s; return true; }) as typeof process.stdout.write;
	process.exit = ((c?: number) => { throw new Exited(c ?? 0); }) as typeof process.exit;
	process.chdir(cwd);
	try { await f(); } catch (e) { if (e instanceof Exited) code = e.code; else throw e; } finally {
		process.chdir(previous);
		console.log = log; console.error = error; process.stdout.write = write; process.exit = exit;
	}
	return { out, err, code };
};
const captured = async (cwd: string, f: () => Promise<unknown>) => (await run(cwd, f)).out;
const stack = async () => 'stack: none in this fixture';
const kit = { subagentRound: null, reviewerHandoff: null, presentation: null, sessionWorkspace: null, reviewInbox: null, inbox: null };
// `confirms`: the thread T3 says the session's credentials belong to (the fixture's, never a live read).
// `confirmations`: how many times wf asked T3 (re-review 3, L1: about 1.6 s each).
let confirmations = 0;
const sub = (thread: string, confirms: string | null = thread) => t3SubagentRound({ T3CODE_THREAD_ID: thread }, async () => { confirmations++; return confirms; });
const asThread = (thread: string, confirms: string | null = thread) => plug({ ...kit, subagentRound: sub(thread, confirms) });
for (const key of ['T3CODE_THREAD_ID', 'PI_SESSION_ID', 'PI_SESSION_FILE', 'WF_NO_OPEN']) delete process.env[key];
const entry = wfEntryCommand(seams.entry);

{
	const repo = roundAt('main', 'assess', ROUND);
	plug(kit);
	const plain = await captured(repo, runNext);
	assert.equal(plain, `work assess: run \`${entry} brief assess\` in this worktree and do exactly what it prints — a fresh independent reviewer context is required: another session, harness or subagent, never the session that built the work (no ASSESSMENT.md)\n`, 'outside a T3 subagent, wf next prints the instruction alone, as before');
	const kitHandoff = handoffText('assess', folder, 'A').replace(/`wf /g, `\`${wfEntryCommand(seams.entry, { cwd: repo })} `);
	const brief = await captured(repo, () => runBrief(['assess'], { stack }));
	assert.ok(brief.endsWith(kitHandoff), brief.slice(-400));
	assert.doesNotMatch(brief, /T3 subagent/);

	// Rex: its reviewer line is unchanged, and the round's lines take its place in the round's thread.
	plug({ reviewerHandoff: ({ brief: b }) => `reviewer in Rex: ${b}` });
	assert.equal(await captured(repo, runNext), `${plain}reviewer in Rex: ${entry} brief assess\n`);
	plug({ subagentRound: sub(ROUND) });
	const subagent = await captured(repo, runNext);
	assert.ok(subagent.startsWith(plain), subagent);
	assert.doesNotMatch(subagent, /reviewer in Rex/);
	assert.match(subagent, /round in a T3 subagent: you run this round to its open PR yourself/);
	assert.ok(subagent.includes(`Run \`${entry} brief assess\` in that worktree`), subagent);
	// The round's own thread reading the assessment brief gets the kit's text (it says to hand it on).
	assert.ok((await captured(repo, () => runBrief(['assess'], { stack }))).endsWith(kitHandoff));

	// The assessor: its `wf next` prints no line for the round, and its brief ends with its own handoff.
	asThread(ASSESSOR);
	assert.equal(await captured(repo, runNext), plain, 'the assessor\'s wf next is the instruction alone');
	// #275 live smoke 2, note 6: the assessor's brief does not record its session as the round's.
	process.env.PI_SESSION_ID = 'pi-assessor';
	const assessorBrief = await captured(repo, () => runBrief(['assess'], { stack }));
	assert.equal(JSON.parse(readFileSync(join(repo, '.wf/state.json'), 'utf8')).session, undefined, 'the round\'s session is not the assessor\'s');
	delete process.env.PI_SESSION_ID;
	assert.match(assessorBrief, /## Handoff\n\nYou are the assessor a wf round started as a T3 subagent\./);
	assert.ok(assessorBrief.includes(`run \`${wfEntryCommand(seams.entry, { cwd: repo })} next\` once`), assessorBrief.slice(-600));
	assert.ok(!assessorBrief.endsWith(kitHandoff), 'the kit\'s handoff gives way to the assessor\'s');
}
// L1: a build brief is the round's, in any thread: never the assessor's handoff.
{
	const repo = roundAt('main', 'build', ROUND);
	for (const thread of [ROUND, ASSESSOR]) {
		asThread(thread);
		const build = await captured(repo, () => runBrief(['build'], { stack }));
		assert.match(build, /run `[^`]* step assess`/, build.slice(-400));
		assert.doesNotMatch(build, /You are the assessor/);
	}
}

// T2: `wf next`, `WF_NO_OPEN=1 wf review` and `wf review --done`.
{
	plug(kit);
	const personRepo = assessed('main', null);
	const t2Plain = await captured(personRepo, runNext);
	assert.match(t2Plain, /^review: T2 — [^\n]*\n$/, 'outside a T3 subagent, T2 is the instruction alone, as before');
	asThread(ROUND);
	assert.match(await captured(assessed('main'), runNext), /^review: T2 — [^\n]*\nround in a T3 subagent: T2 is the person's, and in a T3 round wf records only their reply in the Inbox, whose code review is off or not reachable here\. The person's Plannotator Inbox, with its code review on/);
	asThread(ASSESSOR);
	assert.equal(await captured(assessed('main'), runNext), t2Plain, 'an assessor that runs wf next at T2 is not told to start a T2 agent');
	const agentRepo = assessed('refactor/business-transactions');
	asThread(ROUND);
	const t2Agent = await captured(agentRepo, runNext);
	assert.match(t2Agent, /^review: T2 — [^\n]*\nround in a T3 subagent: T2 on refactor\/business-transactions may be done by an independent agent/);
	assert.ok(t2Agent.includes(`Run \`WF_NO_OPEN=1 ${entry} review fix/r\``), t2Agent);

	const review = (repo: string, ...argv: string[]) => run(repo, () => runReview(['fix/r', ...argv], { stack }));
	const reviewFile = (repo: string) => join(repo, folder, 'REVIEW.md');
	process.env.WF_NO_OPEN = '1';
	try {
		// Outside a subagent: the chat review as before.
		plug(kit);
		const before = await review(personRepo);
		assert.match(before.out, /review file: .*REVIEW\.md\n {2}The proof is above\. The person gives the comments and the verdict in the chat/);
		assert.doesNotMatch(before.out + before.err, /T2 by an independent agent|is the person's: no project rule/);

		// #275 review, 4: in a subagent, a base that keeps the person's T2 is refused before anything moves.
		const personFresh = assessed('main');
		asThread(ASSESSOR);
		const refused = await review(personFresh);
		assert.equal(refused.code, 2, refused.out + refused.err);
		assert.match(refused.err, /T2 on main is the person's: no project rule lets an agent record it/);
		assert.doesNotMatch(refused.out, /The person gives the comments and the verdict in the chat|review comparison/);
		assert.equal(existsSync(reviewFile(personFresh)), false, 'no review header written');
		assert.equal(JSON.parse(readFileSync(join(personFresh, '.wf/state.json'), 'utf8')).step, 'assess', 'the round did not move to review');
		// #275 review, 5: the round's own thread cannot be its T2, on an agent-T2 base either.
		asThread(ROUND);
		const own = await review(agentRepo);
		assert.equal(own.code, 2, own.out + own.err);
		assert.match(own.err, /this thread runs or ran the round \(or ran its build commands\), so it cannot be its own T2/);
		// The T2 agent gets its steps, and nothing for a person.
		asThread(ASSESSOR);
		const agent = await review(agentRepo);
		assert.equal(agent.code, 0, agent.err);
		assert.match(agent.out, /T2 by an independent agent \(project rule agentT2Bases: refactor\/business-transactions; round base refactor\/business-transactions\)/);
		assert.ok(agent.out.includes(`t2-by: agent ${ASSESSOR}`), agent.out);
		assert.ok(agent.out.replaceAll('\\', '/').includes(`${agentRepo.replaceAll('\\', '/')}/${folder}/REVIEW.md`), agent.out);
		assert.doesNotMatch(agent.out, /The person gives the comments and the verdict in the chat/);
	} finally {
		delete process.env.WF_NO_OPEN;
	}
	// L1: without WF_NO_OPEN the T2 agent's steps do not appear (the review goes the person's way).
	asThread(ASSESSOR);
	const opened = await review(assessed('refactor/business-transactions'));
	assert.doesNotMatch(opened.out + opened.err, /T2 by an independent agent|t2-by/);

	// #275 review, 1: who may approve, at --done.
	const approve = (repo: string, t2By: string | null) => {
		const file = reviewFile(repo);
		writeFileSync(file, readFileSync(file, 'utf8').replace(/^verdict: pending.*$/m, `${t2By ? `${t2By}\n` : ''}verdict: approved`));
	};
	const step = (repo: string) => JSON.parse(readFileSync(join(repo, '.wf/state.json'), 'utf8')).step;
	// The reviewer's repro: an agent's approval on main, recorded through the kit (no subagent at --done).
	approve(personRepo, `t2-by: agent ${ASSESSOR}, project rule agentT2Bases x`);
	plug(kit);
	const onMain = await review(personRepo, '--done');
	assert.equal(onMain.code, 2, onMain.out + onMain.err);
	assert.match(onMain.err, /T2 on main is the person's: no agentT2Bases entry lets an agent approve it/);
	assert.equal(step(personRepo), 'review', 'not moved to pr');
	// In a subagent on main, a hand-written approval without the agent line is refused too: only the Inbox reply.
	writeFileSync(reviewFile(personRepo), readFileSync(reviewFile(personRepo), 'utf8').replace(/^t2-by: .*\n/m, ''));
	asThread(ASSESSOR);
	const handOnMain = await review(personRepo, '--done');
	assert.equal(handOnMain.code, 2);
	assert.match(handOnMain.err, /in a T3 round, T2 on main comes only from the person's Inbox reply/);
	// On an agent-T2 base: the agent line is required, and then the approval is recorded.
	approve(agentRepo, null);
	const unnamed = await review(agentRepo, '--done');
	assert.equal(unnamed.code, 2);
	assert.match(unnamed.err, /an agent's T2 approval names its agent: write the `t2-by: agent <thread>/);
	asThread(ROUND);
	const ownDone = await review(agentRepo, '--done');
	assert.equal(ownDone.code, 2);
	assert.match(ownDone.err, /this session runs the round, so it cannot approve its own T2/);
	writeFileSync(reviewFile(agentRepo), readFileSync(reviewFile(agentRepo), 'utf8').replace(/^verdict: approved$/m, `t2-by: agent ${ASSESSOR}, project rule agentT2Bases refactor/business-transactions\nverdict: approved`));
	asThread(ASSESSOR);
	// #275 live smoke 3, note 2: CRLF line endings in ASSESSMENT.md and REVIEW.md are read as LF.
	const crlf = assessed('refactor/business-transactions');
	const toCrlf = (f: string) => writeFileSync(f, readFileSync(f, 'utf8').replace(/\r?\n/g, '\r\n'));
	toCrlf(join(crlf, folder, 'ASSESSMENT.md'));
	plug(kit);
	assert.match(await captured(crlf, runNext), /^review: T2/, 'a CRLF assessment reaches T2');
	process.env.WF_NO_OPEN = '1';
	asThread(ASSESSOR);
	try { assert.equal((await review(crlf)).code, 0); } finally { delete process.env.WF_NO_OPEN; }
	writeFileSync(reviewFile(crlf), readFileSync(reviewFile(crlf), 'utf8').replace(/^verdict: pending.*$/m, `t2-by: agent ${ASSESSOR}, project rule agentT2Bases refactor/business-transactions\nverdict: approved`));
	toCrlf(reviewFile(crlf));
	// The smoke's own REVIEW.md: a comment ended by a lone CR before the t2-by line, and an em dash written in
	// Windows-1252 (byte 0x97), which reads as U+FFFD (note 3).
	const crlfText = readFileSync(reviewFile(crlf), 'utf8').replace(/^t2-by:/m, 'crlf.txt:1 \u0000 fine\rt2-by:');
	writeFileSync(reviewFile(crlf), Buffer.from(crlfText, 'utf8').map((b) => (b === 0 ? 0x97 : b)));
	assert.ok(readFileSync(reviewFile(crlf), 'utf8').includes('\uFFFD fine\rt2-by: agent'), 'the fixture has the smoke\'s bytes');
	const crlfDone = await review(crlf, '--done');
	assert.equal(crlfDone.code, 0, crlfDone.out + crlfDone.err);
	assert.match(crlfDone.err, /warning: .*REVIEW\.md holds U\+FFFD \(\uFFFD, a character lost in an encoding\) on line \d+: rewrite those lines in UTF-8, or check they still say what was meant; fix it, then run wf review fix\/r --done again$/m);
	assert.equal(step(crlf), 'pr', 'a CRLF REVIEW.md with the agent line is recorded');
	const accepted = await review(agentRepo, '--done');
	assert.equal(accepted.code, 0, accepted.out + accepted.err);
	assert.equal(step(agentRepo), 'pr', 'the agent\'s T2 on its base moves the round to delivery');
}
// #275 re-review: a forged Inbox line (H1), a stripped environment (M1), a round with no thread or a
// claimed one (M2), and a checkpoint in the chat (L1), through the commands.
{
	const review = (repo: string, ...argv: string[]) => run(repo, () => runReview(['fix/r', ...argv], { stack }));
	const reviewFile = (repo: string) => join(repo, folder, 'REVIEW.md');
	const stateOf = (repo: string) => JSON.parse(readFileSync(join(repo, '.wf/state.json'), 'utf8'));
	// A review header as `wf review` writes it, then the given lines and the verdict.
	// The header is written as for a round outside T3; the round's T3 fields are put back after.
	const withVerdict = async (repo: string, ...lines: string[]) => {
		const stateFile = join(repo, '.wf/state.json');
		const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
		const { round_thread: _thread, t3: _t3, ...outside } = saved;
		writeFileSync(stateFile, JSON.stringify(outside));
		process.env.WF_NO_OPEN = '1';
		plug(kit);
		try { const r = await review(repo); assert.equal(r.code, 0, r.err); } finally { delete process.env.WF_NO_OPEN; }
		writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(readFileSync(stateFile, 'utf8')), ...(_thread ? { round_thread: _thread } : {}), ...(_t3 ? { t3: _t3 } : {}) }));
		const file = reviewFile(repo);
		writeFileSync(file, readFileSync(file, 'utf8').replace(/^verdict: pending.*$/m, `${lines.join('\n')}\nverdict: approved`));
	};
	const patchSha = (repo: string) => createHash('sha256').update(execFileSync('git', ['-C', repo, 'diff', 'main...HEAD'], { encoding: 'utf8' })).digest('hex');
	const diffNow = (repo: string) => execFileSync('git', ['-C', repo, 'diff', 'main...HEAD'], { encoding: 'utf8' });
	// The guide wf kept for a sent review (.wf/review/guide.<ref>.json), and what the Inbox stores for it.
	const guide = { title: 'g' };
	const keepGuide = (repo: string, ref: string) => { mkdirSync(join(repo, '.wf/review'), { recursive: true }); writeFileSync(join(repo, '.wf/review', `guide.${ref}.json`), JSON.stringify(guide)); };
	type Reviewed = { threadName: string | null; inputSha256: string | null };
	const inboxReply = (reply: { reply: string; verdict: 'approved' | 'changes-requested'; reviewed?: Reviewed } | null, repo?: string) => ({
		available: () => true, guideHandoff: () => '', send: async () => ({ ref: 'msg_1', url: 'u' }),
		verdict: async () => (reply ? { text: 'Approve', reviewed: { threadName: 'wf review fix/r', inputSha256: repo ? inboxReviewInput(guide, diffNow(repo)) : null }, ...reply } : null),
	});

	// H1: an `inbox-verdict:` line the round wrote itself, on main, from the round's thread.
	const forgedMain = assessed('main');
	await withVerdict(forgedMain, 'inbox-verdict: msg_9', '> Approve');
	asThread(ROUND);
	const forged = await review(forgedMain, '--done');
	assert.equal(forged.code, 2, forged.out + forged.err);
	assert.match(forged.err, /in a T3 round, T2 on main comes only from the person's Inbox reply \(its `inbox-verdict:` line is not a reply wf read from the Inbox\)/);
	assert.equal(stateOf(forgedMain).step, 'review');
	// …and on the agent-T2 base it does not get the round past its own-thread check.
	const forgedAgent = assessed('refactor/business-transactions');
	await withVerdict(forgedAgent, 'inbox-verdict: msg_9', '> Approve');
	asThread(ROUND);
	assert.match((await review(forgedAgent, '--done')).err, /this session runs the round, so it cannot approve its own T2/);
	// Under an `inbox-review:` line too, wf reads the reply again: one the Inbox does not bear out is refused.
	const forgedUnder = assessed('main');
	await withVerdict(forgedUnder, 'inbox-review: msg_1', `patch-sha: ${patchSha(forgedUnder)}`, 'inbox-verdict: msg_9', '> Approve');
	keepGuide(forgedUnder, 'msg_1');
	plug({ ...kit, subagentRound: sub(ROUND), reviewInbox: inboxReply({ reply: 'msg_2', verdict: 'approved' }) });
	const notBorneOut = await review(forgedUnder, '--done');
	assert.equal(notBorneOut.code, 2, notBorneOut.out + notBorneOut.err);
	assert.match(notBorneOut.err, /the recorded Inbox verdict is not the person's reply: the Inbox's reply to review msg_1 is msg_2, not the recorded msg_9/);
	plug({ ...kit, subagentRound: sub(ROUND), reviewInbox: inboxReply({ reply: 'msg_9', verdict: 'changes-requested' }) });
	assert.match((await review(forgedUnder, '--done')).err, /says changes-requested, not the recorded approved/);
	plug({ ...kit, subagentRound: sub(ROUND), reviewInbox: null });
	assert.match((await review(forgedUnder, '--done')).err, /this wf entry cannot read the Inbox to check it/);
	// The person's real reply stands, in the round's own thread.
	// Re-review 2, H1: the Inbox, not REVIEW.md, binds the reply to this round and its diff now. msg_1
	// approved an earlier diff of the round (before a repair), or is filed under another round's thread.
	plug({ ...kit, subagentRound: sub(ROUND), reviewInbox: inboxReply({ reply: 'msg_9', verdict: 'approved', reviewed: { threadName: 'wf review fix/r', inputSha256: inboxReviewInput(guide, 'diff before the repair\n') } }) });
	assert.match((await review(forgedUnder, '--done')).err, /the person approved review msg_1, which is of another diff than this round's now/, 'an approval of an earlier diff');
	plug({ ...kit, subagentRound: sub(ROUND), reviewInbox: inboxReply({ reply: 'msg_9', verdict: 'approved', reviewed: { threadName: 'wf review fix/other', inputSha256: inboxReviewInput(guide, diffNow(forgedUnder)) } }) });
	assert.match((await review(forgedUnder, '--done')).err, /not "wf review fix\/r": it is not this round's review/, 'another round\'s review');
	plug({ ...kit, subagentRound: sub(ROUND), reviewInbox: inboxReply({ reply: 'msg_9', verdict: 'approved' }, forgedUnder) });
	const person = await review(forgedUnder, '--done');
	assert.equal(person.code, 0, person.out + person.err);
	assert.equal(stateOf(forgedUnder).step, 'pr', 'the person\'s checked Inbox reply moves the round to delivery');

	// M1: the round's thread is recorded, and the environment names none: the T3 rules hold.
	const stripped = assessed('main');
	await withVerdict(stripped);
	plug(kit);
	const strippedMain = await review(stripped, '--done');
	assert.equal(strippedMain.code, 2, strippedMain.out + strippedMain.err);
	assert.match(strippedMain.err, /in a T3 round, T2 on main comes only from the person's Inbox reply/);
	const strippedAgent = assessed('refactor/business-transactions');
	await withVerdict(strippedAgent, `t2-by: agent ${ASSESSOR}, project rule agentT2Bases refactor/business-transactions`);
	plug(kit);
	assert.match((await review(strippedAgent, '--done')).err, /T3 did not confirm which thread runs this command/);
	// Re-review 2, M2: the environment names the T2 agent's thread, and T3 says the credentials are the round's.
	asThread(ASSESSOR, ROUND);
	assert.match((await review(strippedAgent, '--done')).err, /this session runs the round, so it cannot approve its own T2/, 'a forged T3CODE_THREAD_ID');
	asThread(ASSESSOR, null);
	assert.match((await review(strippedAgent, '--done')).err, /T3 did not confirm which thread runs this command/, 'T3 does not answer');
	asThread(ASSESSOR);
	assert.equal((await review(strippedAgent, '--done')).code, 0, 'the T2 agent T3 confirms');

	// Re-review 2, H1 at import: a review still pending in REVIEW.md, whose patch-sha line names the diff now,
	// while the Inbox stores msg_OLD as the review of an earlier diff: the reply is not recorded.
	const pendingOld = assessed('main');
	await withVerdict(pendingOld);
	writeFileSync(reviewFile(pendingOld), readFileSync(reviewFile(pendingOld), 'utf8').replace(/^verdict: approved$/m, `inbox-review: msg_OLD\npatch-sha: ${patchSha(pendingOld)}\n\nverdict: pending (from the person's reply to the Inbox review; run wf review fix/r --done)`));
	keepGuide(pendingOld, 'msg_OLD');
	plug({ ...kit, subagentRound: sub(ROUND), reviewInbox: inboxReply({ reply: 'msg_9', verdict: 'approved', reviewed: { threadName: 'wf review fix/r', inputSha256: inboxReviewInput(guide, 'diff before the repair\n') } }) });
	const oldImport = await review(pendingOld, '--done');
	assert.equal(oldImport.code, 2, oldImport.out + oldImport.err);
	assert.match(oldImport.err, /the person approved review msg_OLD, which is of another diff than this round's now/);
	assert.doesNotMatch(readFileSync(reviewFile(pendingOld), 'utf8'), /inbox-verdict:/, 'nothing recorded');

	// Re-review 2, M3: a round wf new made in a T3 subagent (`t3: true`), no thread recorded, none in the environment.
	const marked = assessed('main', null);
	await withVerdict(marked);
	writeFileSync(join(marked, '.wf/state.json'), JSON.stringify({ ...stateOf(marked), t3: true }));
	plug(kit);
	assert.match((await review(marked, '--done')).err, /in a T3 round, T2 on main comes only from the person's Inbox reply/);
	// L1: outside T3, an honest re-run of --done on the person's recorded Inbox reply does not need the Inbox.
	const outside = assessed('main', null);
	await withVerdict(outside, 'inbox-review: msg_1', `patch-sha: ${patchSha(outside)}`, 'inbox-verdict: msg_9', '> Approve');
	plug(kit);
	const honest = await review(outside, '--done');
	assert.equal(honest.code, 0, honest.out + honest.err);

	// Re-review 2, L3: a records folder wf set aside before it excluded them from git (no exclude entry here)
	// is no uncommitted product (review.ts dirtyProduct) and no changed file (check.ts changedFiles).
	const aside = assessed('main', null);
	mkdirSync(join(aside, '.bug-reports-wf-aside-old', 'fix-old'), { recursive: true });
	writeFileSync(join(aside, '.bug-reports-wf-aside-old', 'fix-old', 'TICKET.md'), '# old\n');
	assert.match(execFileSync('git', ['-C', aside, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }), /\.bug-reports-wf-aside-old\/fix-old\/TICKET\.md/, 'git sees it: no exclude entry');
	assert.deepEqual(changedFiles(aside, 'main'), ['a.txt', `${folder}/ASSESSMENT.md`, `${folder}/TICKET.md`], 'changedFiles leaves it out');
	process.env.WF_NO_OPEN = '1';
	plug(kit);
	try {
		const asideReview = await review(aside);
		assert.equal(asideReview.code, 0, asideReview.out + asideReview.err);
		assert.doesNotMatch(readFileSync(reviewFile(aside), 'utf8'), /wf-aside/, 'not in the files T2 is shown');
	} finally { delete process.env.WF_NO_OPEN; }

	// Re-review 2, M1: a T3 round where the Inbox's code review is off: wf review says what is needed, opens nothing.
	const noInbox = assessed('main');
	plug({ ...kit, subagentRound: sub(ROUND), reviewInbox: { ...inboxReply(null), available: () => false } });
	const off = await review(noInbox);
	assert.equal(off.code, 2, off.out + off.err);
	assert.ok(off.err.includes(INBOX_NEEDED), off.err);
	assert.equal(existsSync(reviewFile(noInbox)), false);
	assert.equal(stateOf(noInbox).step, 'assess');
	plug(kit);
	process.env.WF_NO_OPEN = '1';
	try { assert.match((await review(noInbox)).err, /this round runs in T3 \(its thread .*\), so wf records its T2 verdict only from the person's Inbox reply/, 'the chat review from outside T3'); } finally { delete process.env.WF_NO_OPEN; }

	// M2: a round that records no thread. Its `wf next` says how to claim it, its assessment brief is the
	// kit's in any thread, and no agent may do its T2.
	const unclaimed = assessed('refactor/business-transactions', null);
	plug(kit);
	const plainT2 = await captured(unclaimed, runNext);
	asThread(ASSESSOR);
	assert.equal(await captured(unclaimed, runNext), `${plainT2}${subagentUnclaimed({ wf: entry })}\n`, 'the claim line, and no round lines');
	const unclaimedAssess = roundAt('main', 'assess', null);
	plug(kit);
	const kitBrief = await captured(unclaimedAssess, () => runBrief(['assess'], { stack }));
	asThread(ASSESSOR);
	assert.equal(await captured(unclaimedAssess, () => runBrief(['assess'], { stack })), kitBrief, 'no assessor ending where no round thread is recorded');
	process.env.WF_NO_OPEN = '1';
	try {
		asThread(ASSESSOR);
		const noThread = await review(unclaimed);
		assert.equal(noThread.code, 2, noThread.out + noThread.err);
		assert.match(noThread.err, /this round records no thread that runs it, so wf cannot tell a T2 agent from the round itself/);
		assert.equal(existsSync(reviewFile(unclaimed)), false);
	} finally {
		delete process.env.WF_NO_OPEN;
	}
	await withVerdict(unclaimed, `t2-by: agent ${ASSESSOR}, project rule agentT2Bases refactor/business-transactions`);
	asThread(ASSESSOR);
	assert.match((await review(unclaimed, '--done')).err, /this round records no thread that runs it \(state\.round_thread\)/);
	// `wf claim`: the resuming session claims the round; the thread it replaces may not approve its T2.
	const NEW_ROUND = 'thread:delegated-task:command%3Amcp%3A33000cdb%3Adelegate-task%3Aresume-jx-1';
	asThread(NEW_ROUND);
	const claimed = await run(unclaimed, async () => runClaim([]));
	assert.equal(claimed.code, 0, claimed.err);
	assert.equal(stateOf(unclaimed).round_thread, NEW_ROUND);
	assert.match(await captured(unclaimed, runNext), /round in a T3 subagent: T2 on refactor\/business-transactions may be done by an independent agent/, 'the claimed thread gets the round\'s lines');
	asThread(ROUND);
	await run(unclaimed, async () => runClaim([]));
	assert.deepEqual([stateOf(unclaimed).round_thread, stateOf(unclaimed).former_round_threads], [ROUND, [NEW_ROUND]]);
	writeFileSync(reviewFile(unclaimed), readFileSync(reviewFile(unclaimed), 'utf8').replace(ASSESSOR, NEW_ROUND));
	asThread(NEW_ROUND);
	assert.match((await review(unclaimed, '--done')).err, /this session runs the round \(it did before\), so it cannot approve its own T2/, 'a thread that ran the round');
	plug(kit);
	assert.equal((await run(unclaimed, async () => runClaim([]))).code, 2, 'no claim outside a subagent');

	// L1: a checkpoint in the chat, in a subagent, is refused before anything is written.
	const checkpointRepo = assessed('refactor/business-transactions');
	process.env.WF_NO_OPEN = '1';
	try {
		asThread(ASSESSOR);
		const chat = await review(checkpointRepo, '--checkpoint');
		assert.equal(chat.code, 2, chat.out + chat.err);
		assert.ok(chat.err.includes(`a checkpoint review is the person's, and in a T3 subagent only their Inbox reply is recorded: send it to the person with \`${entry} review fix/r --checkpoint\`, without WF_NO_OPEN.`), chat.err);
		assert.doesNotMatch(chat.out, /The person gives the comments and the verdict in the chat/);
		assert.equal(existsSync(join(checkpointRepo, folder, 'CHECKPOINT-REVIEW.md')), false);
	} finally {
		delete process.env.WF_NO_OPEN;
	}
}
// #275 re-review 3, through the commands: step pr only from --done (H1), builders (M1), T3 asked only where
// an agent may approve (L1), no chat route offered in a T3 round (L2).
{
	const review = (repo: string, ...argv: string[]) => run(repo, () => runReview(['fix/r', ...argv], { stack }));
	const reviewFile = (repo: string) => join(repo, folder, 'REVIEW.md');
	const stateOf = (repo: string) => JSON.parse(readFileSync(join(repo, '.wf/state.json'), 'utf8'));
	const header = async (repo: string, thread: string) => {
		process.env.WF_NO_OPEN = '1';
		asThread(thread);
		try { const r = await review(repo); assert.equal(r.code, 0, r.err); } finally { delete process.env.WF_NO_OPEN; }
	};
	const approveAs = (repo: string, ...lines: string[]) => writeFileSync(reviewFile(repo), readFileSync(reviewFile(repo), 'utf8').replace(/^verdict: pending.*$/m, `${lines.join('\n')}\nverdict: approved`));
	// H1: a T3 round whose own approval --done refused cannot move itself to step pr.
	const skip = assessed('refactor/business-transactions');
	await header(skip, ASSESSOR);
	approveAs(skip);
	asThread(ROUND);
	assert.equal((await review(skip, '--done')).code, 2);
	const stepped = await run(skip, () => runStep(['pr', '--waiting-on', 'user']));
	assert.equal(stepped.code, 2, stepped.out + stepped.err);
	assert.match(stepped.err, /this thread runs the round, and step pr is T2's approval, which it never gives itself: it comes from `wf review fix\/r --done`/, 'the round\'s own thread is told so (live smoke 4)');
	assert.equal(stateOf(skip).step, 'review', 'not moved');
	// …and a state moved to pr by hand has no approval record: deliver's gate refuses it.
	assert.match(t2Gap({ ...stateOf(skip), step: 'pr' }, readFileSync(reviewFile(skip), 'utf8')) ?? '', /was not recorded by `wf review fix\/r --done`/);
	// The approval --done records goes with step pr, and deliver's gate takes it.
	writeFileSync(reviewFile(skip), readFileSync(reviewFile(skip), 'utf8').replace(/^verdict: approved\n(?![\s\S]*^verdict:)/m, `t2-by: agent ${ASSESSOR}, project rule agentT2Bases refactor/business-transactions\nverdict: approved\n`));
	asThread(ASSESSOR);
	const agentDone = await review(skip, '--done');
	assert.equal(agentDone.code, 0, agentDone.out + agentDone.err);
	assert.deepEqual(stateOf(skip).t2_approval, { by: 'agent', thread: ASSESSOR, content_sha: approvalBinding(readFileSync(reviewFile(skip), 'utf8')).contentSha, review_sha: approvalSectionSha(readFileSync(reviewFile(skip), 'utf8')) });
	assert.equal(t2Gap(stateOf(skip), readFileSync(reviewFile(skip), 'utf8')), null, 'deliver takes the recorded approval');
	// Live smoke 4: REVIEW.md edited after --done recorded the approval is refused by deliver, and --done again takes it.
	const approvedText = readFileSync(reviewFile(skip), 'utf8');
	writeFileSync(reviewFile(skip), approvedText.replace(/^t2-by: agent .*$/m, (line) => `a.txt:1 — added after the approval\n${line}`));
	assert.match(t2Gap(stateOf(skip), readFileSync(reviewFile(skip), 'utf8')) ?? '', /^REVIEW\.md's approved section changed after `wf review fix\/r --done` recorded the approval/);
	writeFileSync(reviewFile(skip), approvedText.replace(/\n/g, '\r\n'));
	assert.equal(t2Gap(stateOf(skip), readFileSync(reviewFile(skip), 'utf8')), null, 'line endings are no edit');

	// M1: a resumed thread that never claimed runs a build brief: it is told how to claim, and recorded as a builder.
	const BUILDER = 'thread:delegated-task:command%3Amcp%3A44000cdb%3Adelegate-task%3Aresumed-jx-1';
	const built = roundAt('refactor/business-transactions', 'build', ROUND);
	asThread(BUILDER);
	const brief = await captured(built, () => runBrief(['build'], { stack }));
	assert.ok(brief.includes(subagentUnclaimed({ wf: wfEntryCommand(seams.entry, { cwd: built }), roundThread: ROUND, building: true })), brief.slice(-700));
	assert.deepEqual(stateOf(built).builder_threads, [BUILDER]);
	asThread(ROUND);
	await captured(built, () => runBrief(['build'], { stack }));
	assert.deepEqual(stateOf(built).builder_threads, [BUILDER], 'the round\'s own thread is not a builder');
	// A builder's approval is refused, at the chat review and at --done.
	const builderRepo = assessed('refactor/business-transactions');
	writeFileSync(join(builderRepo, '.wf/state.json'), JSON.stringify({ ...stateOf(builderRepo), builder_threads: [BUILDER] }));
	process.env.WF_NO_OPEN = '1';
	asThread(BUILDER);
	try { assert.match((await review(builderRepo)).err, /or ran its build commands\), so it cannot be its own T2/); } finally { delete process.env.WF_NO_OPEN; }
	await header(builderRepo, ASSESSOR);
	approveAs(builderRepo, `t2-by: agent ${BUILDER}, project rule agentT2Bases refactor/business-transactions`);
	asThread(BUILDER);
	assert.match((await review(builderRepo, '--done')).err, /this session ran the round's build commands/);

	// L1: the person's Inbox reply, or a base with no agent rule, does not ask T3 who calls.
	// main keeps the person's T2, so a subagent's chat review is refused there: the header is written outside T3.
	const outsideT3Header = async (repo: string) => {
		const { round_thread: thread, ...outside } = stateOf(repo);
		writeFileSync(join(repo, '.wf/state.json'), JSON.stringify(outside));
		process.env.WF_NO_OPEN = '1'; plug(kit);
		try { assert.equal((await review(repo)).code, 0); } finally { delete process.env.WF_NO_OPEN; }
		writeFileSync(join(repo, '.wf/state.json'), JSON.stringify({ ...stateOf(repo), round_thread: thread }));
	};
	const person = assessed('main');
	await outsideT3Header(person);
	approveAs(person);
	confirmations = 0;
	asThread(ROUND);
	assert.match((await review(person, '--done')).err, /comes only from the person's Inbox reply/);
	assert.equal(confirmations, 0, 'no T3 call where no agent may approve');
	confirmations = 0;
	asThread(ASSESSOR);
	await review(builderRepo, '--done');
	assert.equal(confirmations, 1, 'one call where an agent may');

	// L2: in a T3 round, a refusal offers no chat review.
	const handInInbox = assessed('main');
	await outsideT3Header(handInInbox);
	writeFileSync(reviewFile(handInInbox), readFileSync(reviewFile(handInInbox), 'utf8').replace(/^verdict: pending.*$/m, 'inbox-review: msg_1\nverdict: approved'));
	plug({ ...kit, subagentRound: sub(ROUND), reviewInbox: { available: () => true, guideHandoff: () => '', send: async () => ({ ref: 'msg_1', url: 'u' }), verdict: async () => null } });
	const handRefused = await review(handInInbox, '--done');
	assert.match(handRefused.err, /Remove the hand-written verdict line$/m, handRefused.err);
	assert.doesNotMatch(handRefused.err, /review in the chat/);
}
// #275 follow-up: builders through the command line, wf claim's confirmed thread, deliver's T3 record checks.
{
	const stateOf = (repo: string) => JSON.parse(readFileSync(join(repo, '.wf/state.json'), 'utf8'));
	const BUILDER = 'thread:delegated-task:command%3Amcp%3A55000cdb%3Adelegate-task%3Afollowup-builder';
	// The real command dispatch (run.ts): `wf step <name>` from a thread that is not the round's records it.
	const viaWf = (repo: string, thread: string, ...argv: string[]) => run(repo, () => runWf(argv, { ...kit, subagentRound: sub(thread) }));
	const stepRepo = roundAt('main', 'build', ROUND);
	writeFileSync(join(stepRepo, '.wf/state.json'), JSON.stringify({ ...stateOf(stepRepo), wf_version: WF_STATE_VERSION }));
	const own = await viaWf(stepRepo, ROUND, 'step', 'assess');
	assert.equal(own.code, 0, own.out + own.err);
	assert.equal(stateOf(stepRepo).builder_threads, undefined, 'the round\'s own thread is no builder');
	const other = await viaWf(stepRepo, BUILDER, 'step', 'build');
	assert.equal(other.code, 0, other.out + other.err);
	assert.deepEqual(stateOf(stepRepo).builder_threads, [BUILDER], 'any command-line step but classify records it');
	assert.match(other.err, /this thread runs the round's build commands/);
	// The step is the positional, not the first argument (#276 review nit): a leading flag still records, and a
	// classify behind one does not.
	const FLAGGED = `${BUILDER}-flagged`;
	const flagged = await viaWf(stepRepo, FLAGGED, 'step', '--round', 'fix/r', 'assess');
	assert.equal(flagged.code, 0, flagged.out + flagged.err);
	assert.deepEqual(stateOf(stepRepo).builder_threads, [BUILDER, FLAGGED], 'wf step --round fix/r assess');
	mkdirSync(join(stepRepo, 'docs/agents'), { recursive: true });
	writeFileSync(join(stepRepo, 'docs/agents/contract-paths.txt'), 'src/contract/'+'\n');
	const classified = await viaWf(stepRepo, `${BUILDER}-classify`, 'step', '--base', 'main', 'classify');
	assert.equal(classified.code, 0, classified.out + classified.err);
	assert.deepEqual(stateOf(stepRepo).builder_threads, [BUILDER, FLAGGED], 'wf step --base main classify records nobody');
	assert.equal(stepRecordsBuilder('assess') && stepRecordsBuilder('build') && stepRecordsBuilder('agree') && stepRecordsBuilder('held'), true);
	assert.equal(stepRecordsBuilder('classify') || stepRecordsBuilder(undefined), false);
	// `wf brief agree` records a builder too.
	const agreeRepo = roundAt('main', 'agree', ROUND);
	asThread(BUILDER);
	writeFileSync(join(agreeRepo, folder, 'TICKET.md'), '# r\n');
	const agreeOut = await run(agreeRepo, () => runBrief(['agree'], { stack }));
	assert.equal(agreeOut.code, 0, agreeOut.err);
	assert.deepEqual(stateOf(agreeRepo).builder_threads, [BUILDER], 'wf brief agree');
	// `wf claim` records the thread T3 confirms, not the environment's.
	const claimRepo = roundAt('main', 'build', null);
	asThread(BUILDER, ROUND);
	assert.equal((await run(claimRepo, async () => runClaim([]))).code, 0);
	assert.equal(stateOf(claimRepo).round_thread, ROUND, 'the confirmed thread');
	asThread(BUILDER, null);
	const unconfirmed = await run(roundAt('main', 'build', null), async () => runClaim([]));
	assert.equal(unconfirmed.code, 1);
	assert.match(unconfirmed.err, /T3 did not confirm which thread this is/);
	// deliver's gate: a T3 subagent calling on a round with no marker and no record; an agent record that is a builder.
	const approvedReview = '# REVIEW\n\n## 2026-12-08\nround: fix/r\ncontent-sha: c1\nhead-sha: h\n\nt2-by: agent ' + ASSESSOR + ', project rule agentT2Bases refactor/business-transactions\nverdict: approved\n';
	assert.match(t2Gap({ round: 'fix/r', base: 'origin/main', step: 'pr' }, approvedReview, undefined, { inT3Session: true }) ?? '', /was not recorded by `wf review fix\/r --done`/, 'inT3Session, no marker, no record');
	assert.match(t2Gap({ round: 'fix/r', base: 'origin/refactor/business-transactions', step: 'pr', round_thread: ROUND, builder_threads: [ASSESSOR], t2_approval: { by: 'agent', thread: ASSESSOR, content_sha: 'c1' } }, approvedReview) ?? '', /this session ran the round's build commands/, 'an agent record from a builder');
	assert.equal(t2Gap({ round: 'fix/r', base: 'origin/refactor/business-transactions', step: 'pr', round_thread: ROUND, t2_approval: { by: 'agent', thread: ASSESSOR, content_sha: 'c1' } }, approvedReview), null, 'the same record from a fresh T2 agent');
}
console.log('t3-round: green — waits from state, the round\'s lines only in its thread, the assessor\'s handoff, the T2 agent\'s steps, the review refusals and --done approvals, unchanged output outside a T3 subagent');
