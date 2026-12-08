// agent-t2.selfcheck.ts — node src/gates/agent-t2.selfcheck.ts → exit 0 when green.
// Which round bases let an independent agent do T2 (project.ts agentT2Bases); every other base keeps the person's.
import assert from 'node:assert/strict';
import { agentT2Rule, t2ApprovalGap } from './agent-t2.ts';
import { agentT2Bases, baseBranch } from '../project.ts';

// The project's own rule: Shay's ruling of 2026-12-07 covers the refactor branch's rounds, not dev.
assert.deepEqual(agentT2Bases, ['refactor/business-transactions']);
assert.equal(agentT2Rule('origin/refactor/business-transactions'), 'refactor/business-transactions');
assert.equal(agentT2Rule('refactor/business-transactions'), 'refactor/business-transactions');
for (const base of [null, undefined, '', 'origin/dev', 'dev', `origin/${baseBranch}`, 'origin/v1.1', 'origin/refactor/business-transactions-2', 'origin/refactor/other'])
	assert.equal(agentT2Rule(base), null, `base ${String(base)} keeps the person's T2`);

// A glob names a family of bases; `*` stays in one path segment, and every other character is itself (#275 review L2).
assert.equal(agentT2Rule('origin/refactor/x', ['refactor/*']), 'refactor/*');
assert.equal(agentT2Rule('origin/refactor/x/y', ['refactor/*']), null, '* does not cross /');
assert.equal(agentT2Rule('origin/refactor/x/y', ['refactor/*/*']), 'refactor/*/*');
assert.equal(agentT2Rule('origin/v1.1', ['v1.1']), 'v1.1');
assert.equal(agentT2Rule('origin/v1x1', ['v1.1']), null);
assert.equal(agentT2Rule('origin/v1', ['v1?']), null, '? is not a quantifier');
assert.equal(agentT2Rule('origin/v1?', ['v1?']), 'v1?');
assert.equal(agentT2Rule('origin/a+b', ['a+b']), 'a+b');
assert.equal(agentT2Rule('origin/aab', ['a+b']), null);
// No entry: T2 is the person's everywhere, the project base included.
assert.equal(agentT2Rule('origin/dev', []), null);
assert.equal(agentT2Rule(null, []), null);

// ── who may approve, at --done (#275 review, 1 and L5): one arm per refusal, and the approvals that stand
const header = '## 2026-12-08\nround: fix/r\ncontent-sha: c\nhead-sha: h\n\ncomments:\n(none yet)\n\n';
const record = (...lines: string[]) => `# REVIEW\n\n${header}${lines.join('\n')}\nverdict: approved\n`;
const AGENT = 'thread:delegated-task:command%3Amcp%3Aagent';
const ROUND = 'thread:delegated-task:command%3Amcp%3Around';
const byAgent = `t2-by: agent ${AGENT}, project rule agentT2Bases refactor/business-transactions`;
const fromInbox = ['inbox-review: msg_1', 'inbox-verdict: msg_2', '> Approve'];
const gap = (o: { text: string; base: string; checkpoint?: boolean; thread?: string | null }) => t2ApprovalGap({ text: o.text, base: o.base, branch: 'fix/r', checkpoint: o.checkpoint ?? false, subagent: o.thread ? { thread: o.thread, roundThread: ROUND } : null });
// refused
assert.match(gap({ text: record(byAgent), base: 'origin/dev' }) ?? '', /^T2 on dev is the person's: no agentT2Bases entry lets an agent approve it/, 'an agent on dev, recorded anywhere');
assert.match(gap({ text: record(byAgent), base: 'origin/dev', thread: AGENT }) ?? '', /no agentT2Bases entry/, 'an agent on dev, in a subagent');
assert.match(gap({ text: record(), base: 'origin/dev', thread: AGENT }) ?? '', /in a T3 subagent, T2 on dev comes only from the person's Inbox reply/, 'a hand-written approval on dev in a subagent');
assert.match(gap({ text: record(), base: 'origin/refactor/business-transactions', thread: ROUND }) ?? '', /this session runs the round, so it cannot approve its own T2/, 'the round approving its own T2');
assert.match(gap({ text: record(byAgent), base: 'origin/refactor/business-transactions', thread: ROUND }) ?? '', /cannot approve its own T2/, 'the round, even with an agent line');
assert.match(gap({ text: record(), base: 'origin/refactor/business-transactions', thread: AGENT }) ?? '', /an agent's T2 approval names its agent: write the `t2-by: agent <thread>, project rule agentT2Bases refactor\/business-transactions` line/, 'an agent approval without its line');
assert.match(gap({ text: record(byAgent), base: 'origin/refactor/business-transactions', checkpoint: true }) ?? '', /^a checkpoint review is the person's/, 'an agent on a checkpoint, anywhere');
assert.match(gap({ text: record(), base: 'origin/refactor/business-transactions', checkpoint: true, thread: AGENT }) ?? '', /in a T3 subagent a checkpoint approval comes only from the person's Inbox reply — `wf review fix\/r --checkpoint` without WF_NO_OPEN/, 'a hand-written checkpoint approval in a subagent');
// The agent line in an older section does not mark a newer verdict, nor the reverse: the verdict's own section is read.
assert.equal(gap({ text: `${record(byAgent)}\n${header}verdict: approved\n`, base: 'origin/dev' }), null, 'an older section\'s agent line does not mark the person\'s later approval');
assert.match(gap({ text: `${record()}\n${header}${byAgent}\nverdict: approved\n`, base: 'origin/dev' }) ?? '', /no agentT2Bases entry/);
// stands
assert.equal(gap({ text: record(), base: 'origin/dev' }), null, 'outside a subagent, the person\'s chat verdict as before');
assert.equal(gap({ text: record(...fromInbox), base: 'origin/dev', thread: AGENT }), null, 'the person\'s Inbox reply, in any thread');
assert.equal(gap({ text: record(...fromInbox), base: 'origin/dev', thread: ROUND }), null);
assert.equal(gap({ text: record(...fromInbox), base: 'origin/dev', checkpoint: true, thread: ROUND }), null, 'a checkpoint from the Inbox');
assert.equal(gap({ text: record(), base: 'origin/dev', checkpoint: true }), null, 'a checkpoint outside a subagent, as before');
assert.equal(gap({ text: record(byAgent), base: 'origin/refactor/business-transactions', thread: AGENT }), null, 'the T2 agent on its base');
assert.equal(gap({ text: record(byAgent), base: 'origin/refactor/business-transactions' }), null, 'an agent line on its base, outside a subagent');
assert.equal(t2ApprovalGap({ text: record(), base: 'origin/refactor/business-transactions', branch: 'fix/r', checkpoint: false, subagent: { thread: AGENT, roundThread: null } }) === null, false, 'with no recorded round thread the agent line is still required');
console.log('agent-t2: green');
