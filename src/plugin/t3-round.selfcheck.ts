// t3-round.selfcheck.ts — node src/plugin/t3-round.selfcheck.ts → exit 0 when green.
// A round in a T3 subagent runs itself to its open PR (2026-12-08): what `wf next`, `wf brief assess` and
// `WF_NO_OPEN=1 wf review` tell it, only in a delegated T3 thread, and the same commands outside one
// printing exactly what they printed before.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixtureRepo } from '../fixture-template.ts';
import { wfEntryCommand } from '../paths.ts';
import { plug, seams } from '../seams.ts';
import { handoffText, runBrief } from '../round/brief.ts';
import { runNext, subagentRoundLines } from '../round/next.ts';
import { runReview } from '../gates/review.ts';
import { isT3Subagent, subagentAssessHandoff, subagentNextLines, subagentReviewLines, t3SubagentRound } from './t3-round.ts';
import { t3SessionSeams } from './t3code.ts';

// ── where it applies: a delegated T3 thread with T3's credentials, nowhere else
const DELEGATED = 'thread:delegated-task:command%3Amcp%3A11000cdb%3Adelegate-task%3Around-jx-1';
const MCP = { T3_MCP_URL: 'http://127.0.0.1:3773/mcp', T3_MCP_BEARER_TOKEN: 'secret-not-for-output' };
const ACP = { T3_ACP_MCP_ENDPOINT: 'http://127.0.0.1/acp', T3_ACP_MCP_AUTHORIZATION: 'Bearer secret-not-for-output' };
assert.equal(isT3Subagent({ T3CODE_THREAD_ID: ` ${DELEGATED} ` }), true);
assert.equal(isT3Subagent({ T3CODE_THREAD_ID: 'mcp:d792bc7e-dd88' }), false);
assert.equal(isT3Subagent({}), false);
assert.equal(t3SessionSeams({}).subagentRound, null, 'no host: the kit\'s text');
assert.equal(t3SessionSeams({ PI_SESSION_ID: 'p', REX_SESSION: 'r' }).subagentRound, null, 'Rex or plain Pi: the kit\'s text');
assert.equal(t3SessionSeams({ ...MCP, T3CODE_THREAD_ID: 'mcp:d792bc7e-dd88' }).subagentRound, null, 'a top-level T3 thread keeps its text');
assert.equal(t3SessionSeams({ ...MCP }).subagentRound, null, 'T3 without a thread id keeps its text');
assert.equal(t3SessionSeams({ T3CODE_THREAD_ID: DELEGATED }).subagentRound, null, 'a thread id without T3\'s credentials is not a T3 session');
assert.ok(t3SessionSeams({ ...MCP, T3CODE_THREAD_ID: DELEGATED }).subagentRound);
assert.ok(t3SessionSeams({ ...ACP, T3CODE_THREAD_ID: DELEGATED }).subagentRound);

// ── the lines under each `wf next` instruction (pure)
const wf = 'node "C:/wf/env/wf.mjs"';
const at: { worktree: string; branch: string; head: string | null; wf: string; base: string; agentT2: string | null; reviewInbox: boolean } = { worktree: 'C:/wt/jeweleryx/t3-1', branch: 'feat/jx-1', head: 'abc123', wf, base: 'dev', agentT2: null, reviewInbox: true };
const lines = (say: string, patch: Partial<typeof at> = {}) => subagentNextLines({ ...at, say, ...patch });
const assess = lines(`work assess: run \`${wf} brief assess\` in this worktree and do exactly what it prints — a fresh independent reviewer context is required`) ?? '';
assert.match(assess, /^round in a T3 subagent \(for the session that runs this round; an assessor or T2 agent it started ignores this\): you run this round to its open PR yourself/);
assert.match(assess, /call orchestrator_capabilities once in this thread before your first delegate_task, then delegate_task with role "review", isolation "shared" \(it works in this worktree\) and mode "async"/);
assert.ok(assess.includes(`"You are the independent assessor of the wf round feat/jx-1 in C:/wt/jeweleryx/t3-1, at HEAD abc123. You built none of this work. Run \`${wf} brief assess\` in that worktree and do exactly what it prints. Fix nothing."`), assess);
assert.match(assess, /never this session, never one you started before\. After a repair, start a new one the same way\./);
assert.match(assess, new RegExp(`end your turn without a report to the parent\\. The assessor's completion wakes you: run \`${wf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} next\``));

const agentT2 = lines('review: T2 — see the fix first', { base: 'refactor/business-transactions', agentT2: 'refactor/business-transactions' }) ?? '';
assert.match(agentT2, /T2 on refactor\/business-transactions may be done by an independent agent \(project rule agentT2Bases: refactor\/business-transactions\)/);
assert.ok(agentT2.includes(`You built none of this round and wrote none of its assessments. Run \`WF_NO_OPEN=1 ${wf} review feat/jx-1\` in that worktree and do what it prints.`), agentT2);
assert.match(agentT2, /Never this session, an assessor or an earlier T2 agent\./);
assert.match(agentT2, /end your turn without a report to the parent/);
const personT2 = lines('review: T2 — see the fix first') ?? '';
assert.ok(personT2.includes(`T2 is the person's. Run \`${wf} review feat/jx-1\` yourself: it sends T2 to their Inbox`), personT2);
assert.doesNotMatch(personT2, /delegate_task|WF_NO_OPEN/);
const noInbox = lines('review: T2 — see the fix first', { reviewInbox: false }) ?? '';
assert.match(noInbox, /no Inbox to send it to\. Answer the parent/);

for (const wait of ['wait user: q2 which label?', 'wait user: q2 a\nwait user: q3 b', `wait user: T1 on AGREEMENT.md is not sent to the person yet — \`${wf} agree feat/jx-1\` sends it to their Inbox`, 'wait user: harness — no browser', 'wait remote: gh is down']) {
	const said = lines(wait) ?? '';
	assert.match(said, /a wait for the person goes to their Inbox, never to the parent\..*end your turn without a report: their reply wakes this thread\. Answer the parent only when you are stuck/, wait);
}
const pr = lines('wait user: PR https://github.com/o/r/pull/9 remains open for human merge (merge card: u; the person\'s "done" wakes this session); after it merges run `wf deliver` to reconcile, then `wf next`') ?? '';
assert.match(pr, /If you have not yet, answer the parent now, once: what was built, what the assessments and T2 found, the PR URL and head, and the exact `.* next`\. Then end your turn\./);
assert.match(pr, /"done" on the merge card wakes this thread: run `.* deliver`, then `.* next`/);
assert.doesNotMatch(pr, /never to the parent/);
const done = lines(`done: \`${wf} reap feat/jx-1\``) ?? '';
assert.match(done, /Answer the parent once more: the merge, the merged-base result, and this `done:` line\. Leave the reap to the parent\./);
for (const quiet of ['work build: run `wf brief build`', 'work agree: run `wf brief agree`', 'deliver: T2 approved — `wf deliver`', 'post: JX-1 — fill', 'classify: the round measures class B', 'follow-up: x'])
	assert.equal(lines(quiet), null, quiet);

// the agent T2 decision comes from the round's base, and the Inbox is asked only at T2
{
	let asked = 0;
	const reviewInbox = () => { asked++; return true; };
	const round = t3SubagentRound({ T3CODE_THREAD_ID: DELEGATED });
	const o = { worktree: 'C:\\wt\\x', branch: 'feat/jx-1', head: 'h', entry: 'C:/wf/env/wf.mjs', reviewInbox };
	assert.equal(subagentRoundLines('review: T2 — x', { ...o, base: 'origin/dev' }, null), null, 'no subagent seam: nothing');
	assert.match(subagentRoundLines('review: T2 — x', { ...o, base: 'origin/refactor/business-transactions' }, round) ?? '', /independent agent \(project rule agentT2Bases: refactor\/business-transactions\)/);
	assert.match(subagentRoundLines('review: T2 — x', { ...o, base: 'origin/dev' }, round) ?? '', /T2 is the person's/);
	assert.match(subagentRoundLines('review: T2 — x', { ...o, base: null }, round) ?? '', /T2 is the person's/);
	assert.equal(asked, 2, 'the Inbox is asked only where agent T2 is not allowed');
	assert.match(subagentRoundLines('work assess: x', { ...o, base: 'origin/dev' }, round) ?? '', /in C:\/wt\/x, at HEAD h/);
	assert.equal(asked, 2, 'not asked away from T2');
}

// ── the assessor's handoff and the T2 agent's steps (pure)
const assessor = subagentAssessHandoff({ folder: 'bug-reports/r', assessmentFile: 'ASSESSMENT.md' });
assert.match(assessor, /^\n## Handoff\n\nYou are the assessor a wf round started as a T3 subagent\. You built none of this work; if you did, stop and say so\. Fix nothing, start no agents, and send nothing to the person\./);
assert.match(assessor, /After writing `bug-reports\/r\/ASSESSMENT\.md` as specified above, run `wf next` once to check that wf takes it/);
assert.match(assessor, /end your turn with your verdict and the first line `wf next` printed\. Your completion wakes the round/);
const t2 = subagentReviewLines({ wf, branch: 'feat/jx-1', base: 'refactor/business-transactions', file: 'C:/wt/x/bug-reports/r/REVIEW.md', agentT2: 'refactor/business-transactions', thread: DELEGATED });
assert.match(t2, /^T2 by an independent agent \(project rule agentT2Bases: refactor\/business-transactions; round base refactor\/business-transactions\)\. This T2 is yours only if you built none of this round and wrote none of its assessments; otherwise stop, and say so\./);
assert.ok(t2.includes(`\`t2-by: agent ${DELEGATED}, project rule agentT2Bases refactor/business-transactions\``), t2);
assert.match(t2, /replace `verdict: pending …` with `verdict: approved` or `verdict: changes-requested`/);
assert.ok(t2.includes(`Run \`${wf} review feat/jx-1 --done\`, then end your turn`), t2);
assert.match(t2, /Do not deliver, post, merge or start agents/);
const against = subagentReviewLines({ wf, branch: 'feat/jx-1', base: 'dev', file: 'f', agentT2: null, thread: DELEGATED });
assert.match(against, /^T2 on dev is the person's: no project rule lets an agent record it \(agentT2Bases\)\. If you are an agent asked to do this T2, stop and say so\./);

// ── the commands, in a real round: unchanged without the seam, with the lines in a subagent
const folder = 'bug-reports/r';
const roundAt = (base: string) => {
	const repo = fixtureRepo('wf-t3-round-', { 'a.txt': 'base\n', '.gitignore': '.wf/\n' }, 'main');
	const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
	if (base !== 'main') git('branch', base);
	git('checkout', '-qb', 'fix/r');
	mkdirSync(join(repo, folder), { recursive: true });
	writeFileSync(join(repo, folder, 'TICKET.md'), '# r\n## Intent\n- keep the scroll — the person\n## Notes\n- **T2 walk.** none — nothing visible\n');
	writeFileSync(join(repo, 'a.txt'), 'changed\n');
	git('add', '-A'); git('commit', '-qm', 'work');
	mkdirSync(join(repo, '.wf'));
	writeFileSync(join(repo, '.wf/state.json'), JSON.stringify({ wf_version: 3, made_by: 'kit', round: 'fix/r', id: 'r', folder, class: 'A', base, step: 'assess' }));
	return repo;
};
// Each command runs here, in this process, with the seams set as a T3 subagent's (or not) entry would set them.
const captured = async (cwd: string, f: () => Promise<unknown>) => {
	const previous = process.cwd();
	const log = console.log, error = console.error, write = process.stdout.write;
	let out = '';
	console.log = (...a: unknown[]) => { out += `${a.join(' ')}\n`; };
	console.error = () => {};
	process.stdout.write = ((s: string) => { out += s; return true; }) as typeof process.stdout.write;
	process.chdir(cwd);
	try { await f(); } finally {
		process.chdir(previous);
		console.log = log; console.error = error; process.stdout.write = write;
	}
	return out;
};
const stack = async () => 'stack: none in this fixture';
const kit = { subagentRound: null, reviewerHandoff: null, presentation: null, sessionWorkspace: null, reviewInbox: null, inbox: null };
for (const key of ['T3CODE_THREAD_ID', 'PI_SESSION_ID', 'PI_SESSION_FILE', 'WF_NO_OPEN']) delete process.env[key];

{
	const repo = roundAt('main');
	plug(kit);
	const entry = wfEntryCommand(seams.entry);
	const plain = await captured(repo, runNext);
	assert.equal(plain, `work assess: run \`${entry} brief assess\` in this worktree and do exactly what it prints — a fresh independent reviewer context is required: another session, harness or subagent, never the session that built the work (again: no ASSESSMENT.md)\n`, 'outside a T3 subagent, wf next prints the instruction alone, as before');
	const brief = await captured(repo, () => runBrief(['assess'], { stack }));
	assert.ok(brief.endsWith(handoffText('assess', folder, 'A').replace(/`wf /g, `\`${wfEntryCommand(seams.entry, { cwd: repo })} `)), brief.slice(-400));
	assert.doesNotMatch(brief, /T3 subagent/);

	// Rex: its reviewer line is unchanged, and a subagent round's lines take its place.
	plug({ reviewerHandoff: ({ brief: b }) => `reviewer in Rex: ${b}` });
	assert.equal(await captured(repo, runNext), `${plain}reviewer in Rex: ${entry} brief assess\n`);
	plug({ subagentRound: t3SubagentRound({ T3CODE_THREAD_ID: DELEGATED }) });
	const subagent = await captured(repo, runNext);
	assert.ok(subagent.startsWith(plain), subagent);
	assert.doesNotMatch(subagent, /reviewer in Rex/);
	assert.match(subagent, /round in a T3 subagent .*: you run this round to its open PR yourself/);
	assert.ok(subagent.includes(`Run \`${entry} brief assess\` in that worktree`), subagent);
	const assessorBrief = await captured(repo, () => runBrief(['assess'], { stack }));
	assert.match(assessorBrief, /## Handoff\n\nYou are the assessor a wf round started as a T3 subagent\./);
	assert.ok(assessorBrief.includes(`run \`${wfEntryCommand(seams.entry, { cwd: repo })} next\` once`), assessorBrief.slice(-600));
	assert.ok(!assessorBrief.includes(handoffText('assess', folder, 'A').trim().split('\n').at(-1)!.replace(/`wf /g, '`')), 'the kit\'s handoff gives way to the assessor\'s');
}

// `WF_NO_OPEN=1 wf review`: the T2 agent's steps on an agent-T2 base, the person's T2 elsewhere, nothing new outside a subagent.
{
	// A clean assessment of HEAD: `wf next` takes the round to T2.
	const assessed = (base: string) => {
		const repo = roundAt(base);
		const head = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
		writeFileSync(join(repo, folder, 'ASSESSMENT.md'), `# r — assessment\nVerdict: clean\nhead: ${head}\nassessed-at: 2026-12-08T00:00:00.000Z\n## Intent\n- keep the scroll: met\n`);
		return repo;
	};
	const agentRepo = assessed('refactor/business-transactions');
	const personRepo = assessed('main');
	plug({ ...kit });
	const t2Plain = await captured(personRepo, runNext);
	assert.match(t2Plain, /^review: T2 — [^\n]*\n$/, 'outside a T3 subagent, T2 is the instruction alone, as before');
	plug({ subagentRound: t3SubagentRound({ T3CODE_THREAD_ID: DELEGATED }) });
	const t2Agent = await captured(agentRepo, runNext);
	assert.match(t2Agent, /^review: T2 — [^\n]*\nround in a T3 subagent .*T2 on refactor\/business-transactions may be done by an independent agent/);
	assert.ok(t2Agent.includes(`Run \`WF_NO_OPEN=1 ${wfEntryCommand(seams.entry)} review fix/r\``), t2Agent);
	const t2Person = await captured(personRepo, runNext);
	assert.match(t2Person, /^review: T2 — [^\n]*\nround in a T3 subagent .*T2 is the person's, and this wf has no Inbox to send it to/);
	process.env.WF_NO_OPEN = '1';
	try {
		plug({ ...kit });
		const before = await captured(personRepo, () => runReview(['fix/r'], { stack }));
		assert.doesNotMatch(before, /T2 by an independent agent|is the person's: no project rule/);
		assert.match(before, /review file: .*REVIEW\.md\n {2}The proof is above\. The person gives the comments and the verdict in the chat/);
		plug({ subagentRound: t3SubagentRound({ T3CODE_THREAD_ID: DELEGATED }) });
		const agent = await captured(agentRepo, () => runReview(['fix/r'], { stack }));
		assert.match(agent, /T2 by an independent agent \(project rule agentT2Bases: refactor\/business-transactions; round base refactor\/business-transactions\)/);
		assert.ok(agent.includes(`t2-by: agent ${DELEGATED}`), agent);
		assert.ok(agent.replaceAll('\\', '/').includes(`${agentRepo.replaceAll('\\', '/')}/${folder}/REVIEW.md`), agent);
		assert.doesNotMatch(agent, /The person gives the comments and the verdict in the chat/);
		const person = await captured(personRepo, () => runReview(['fix/r'], { stack }));
		assert.match(person, /T2 on main is the person's: no project rule lets an agent record it/);
		assert.match(person, /The person gives the comments and the verdict in the chat/);
		// A checkpoint is the person's review of a chunk: the subagent lines stay out of it.
		const checkpoint = await captured(agentRepo, () => runReview(['fix/r', '--checkpoint'], { stack }));
		assert.doesNotMatch(checkpoint, /T2 by an independent agent|is the person's: no project rule/);
	} finally {
		delete process.env.WF_NO_OPEN;
	}
}
console.log('t3-round: green — the subagent round\'s lines at work assess, waits, T2, the open PR and done; the assessor\'s handoff; the T2 agent\'s steps; unchanged output outside a T3 subagent');
