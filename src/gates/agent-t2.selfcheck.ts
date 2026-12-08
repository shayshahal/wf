// agent-t2.selfcheck.ts — node src/gates/agent-t2.selfcheck.ts → exit 0 when green.
// Which round bases let an independent agent do T2 (project.ts agentT2Bases); every other base keeps the person's.
import assert from 'node:assert/strict';
import { agentT2Rule, inboxReplyGap, t2ApprovalGap } from './agent-t2.ts';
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

// ── who may approve, at --done (#275 review 1 and L5, re-review H1, M1, M2): one arm per refusal, and the approvals that stand
const header = '## 2026-12-08\nround: fix/r\ncontent-sha: c\nhead-sha: h\n\ncomments:\n(none yet)\n\n';
const record = (...lines: string[]) => `# REVIEW\n\n${header}${lines.join('\n')}\nverdict: approved\n`;
const AGENT = 'thread:delegated-task:command%3Amcp%3Aagent';
const ROUND = 'thread:delegated-task:command%3Amcp%3Around';
const OLD = 'thread:delegated-task:command%3Amcp%3Aold-round';
const RT = 'origin/refactor/business-transactions';
const byAgent = `t2-by: agent ${AGENT}, project rule agentT2Bases refactor/business-transactions`;
const fromInbox = ['inbox-review: msg_1', 'patch-sha: p1', 'inbox-verdict: msg_2', '> Approve'];
const forged = ['inbox-verdict: msg_9', '> Approve'];
type G = { text: string; base: string; checkpoint?: boolean; caller?: string | null; roundThread?: string | null; former?: string[]; fromPerson?: boolean };
const gap = (o: G) => t2ApprovalGap({ text: o.text, base: o.base, branch: 'fix/r', checkpoint: o.checkpoint ?? false, fromPerson: o.fromPerson ?? false, caller: o.caller ?? null, roundThread: o.roundThread === undefined ? (o.caller ? ROUND : null) : o.roundThread, formerRoundThreads: o.former ?? [] });
// refused
assert.match(gap({ text: record(byAgent), base: 'origin/dev' }) ?? '', /^T2 on dev is the person's: no agentT2Bases entry lets an agent approve it/, 'an agent on dev, recorded anywhere');
assert.match(gap({ text: record(byAgent), base: 'origin/dev', caller: AGENT }) ?? '', /no agentT2Bases entry/, 'an agent on dev, in a subagent');
assert.match(gap({ text: record(), base: 'origin/dev', caller: AGENT }) ?? '', /in a T3 round, T2 on dev comes only from the person's Inbox reply/, 'a hand-written approval on dev in a subagent');
assert.match(gap({ text: record(), base: RT, caller: ROUND }) ?? '', /this session runs the round, so it cannot approve its own T2/, 'the round approving its own T2');
assert.match(gap({ text: record(byAgent), base: RT, caller: ROUND }) ?? '', /cannot approve its own T2/, 'the round, even with an agent line');
assert.match(gap({ text: record(), base: RT, caller: AGENT }) ?? '', /an agent's T2 approval names its agent: write the `t2-by: agent <thread>, project rule agentT2Bases refactor\/business-transactions` line/, 'an agent approval without its line');
assert.match(gap({ text: record(byAgent), base: RT, checkpoint: true }) ?? '', /^a checkpoint review is the person's/, 'an agent on a checkpoint, anywhere');
assert.match(gap({ text: record(), base: RT, checkpoint: true, caller: AGENT }) ?? '', /in a T3 round a checkpoint approval comes only from the person's Inbox reply — `wf review fix\/r --checkpoint` without WF_NO_OPEN/, 'a hand-written checkpoint approval in a subagent');
// H1: an `inbox-verdict:` line the Inbox did not bear out is not the person's, on dev or from the round itself.
assert.match(gap({ text: record(...forged), base: 'origin/dev', caller: ROUND }) ?? '', /comes only from the person's Inbox reply \(its `inbox-verdict:` line is not a reply wf read from the Inbox\)/, 'a forged inbox-verdict on dev');
assert.match(gap({ text: record(...fromInbox), base: 'origin/dev', caller: AGENT }) ?? '', /comes only from the person's Inbox reply \(its `inbox-verdict:`/, 'even under inbox-review: unchecked is not the person\'s');
assert.match(gap({ text: record(...forged), base: RT, caller: ROUND }) ?? '', /cannot approve its own T2/, 'a forged inbox-verdict from the round on an agent base');
assert.match(gap({ text: record(...forged), base: RT, checkpoint: true, caller: ROUND }) ?? '', /checkpoint approval comes only from the person's Inbox reply \(its `inbox-verdict:`/, 'a forged checkpoint');
// M1: a round that records its thread is a T3 round with no thread in the environment.
assert.match(gap({ text: record(), base: 'origin/dev', roundThread: ROUND }) ?? '', /in a T3 round, T2 on dev comes only from the person's Inbox reply/, 'environment stripped, base dev');
assert.match(gap({ text: record(byAgent), base: RT, roundThread: ROUND }) ?? '', /^no T3 thread in this environment \(T3CODE_THREAD_ID\), so wf cannot tell who approves/, 'environment stripped, agent base');
assert.match(gap({ text: record(), base: RT, checkpoint: true, roundThread: ROUND }) ?? '', /checkpoint approval comes only from the person's Inbox reply/, 'environment stripped, checkpoint');
// M2: no recorded round thread, and a thread that ran the round before a claim.
assert.match(gap({ text: record(byAgent), base: RT, caller: AGENT, roundThread: null }) ?? '', /^this round records no thread that runs it \(state.round_thread\), so wf cannot tell a T2 agent from the round itself: .* `wf claim`/, 'a subagent round with no round thread');
assert.match(gap({ text: record(byAgent), base: RT }) ?? '', /records no thread that runs it/, 'an agent line with no round thread, outside a subagent');
assert.match(gap({ text: record(byAgent), base: RT, caller: OLD, former: [OLD] }) ?? '', /this session runs the round \(it did before\), so it cannot approve its own T2/, 'a former round thread');
// The agent line in an older section does not mark a newer verdict, nor the reverse: the verdict's own section is read.
assert.equal(gap({ text: `${record(byAgent)}\n${header}verdict: approved\n`, base: 'origin/dev' }), null, 'an older section\'s agent line does not mark the person\'s later approval');
assert.match(gap({ text: `${record()}\n${header}${byAgent}\nverdict: approved\n`, base: 'origin/dev' }) ?? '', /no agentT2Bases entry/);
// stands
assert.equal(gap({ text: record(), base: 'origin/dev' }), null, 'outside a T3 round, the person\'s chat verdict as before');
assert.equal(gap({ text: record(...fromInbox), base: 'origin/dev', caller: AGENT, fromPerson: true }), null, 'the person\'s checked Inbox reply, in any thread');
assert.equal(gap({ text: record(...fromInbox), base: 'origin/dev', caller: ROUND, fromPerson: true }), null);
assert.equal(gap({ text: record(...fromInbox), base: 'origin/dev', roundThread: ROUND, fromPerson: true }), null, 'with no thread in the environment');
assert.equal(gap({ text: record(...fromInbox), base: 'origin/dev', checkpoint: true, caller: ROUND, fromPerson: true }), null, 'a checkpoint from the Inbox');
assert.equal(gap({ text: record(), base: 'origin/dev', checkpoint: true }), null, 'a checkpoint outside a T3 round, as before');
assert.equal(gap({ text: record(byAgent), base: RT, caller: AGENT }), null, 'the T2 agent on its base');
assert.equal(gap({ text: record(byAgent), base: RT, caller: AGENT, former: [OLD] }), null, 'a fresh T2 agent after a claim');

// ── whether a recorded `inbox-verdict:` is the person's reply, read again from the Inbox (H1)
const section = (...lines: string[]) => `${header}${lines.join('\n')}\nverdict: approved\n`;
const sent = section(...fromInbox);
const reply = { reply: 'msg_2', verdict: 'approved' };
assert.equal(inboxReplyGap(sent, reply, 'p1'), null, 'the reply wf recorded, on the diff that was sent');
assert.match(inboxReplyGap(section(...forged), reply, 'p1') ?? '', /not in the section of a review sent to the Inbox \(no `inbox-review:` line\), so wf did not write it/, 'a line with no review it answers');
assert.match(inboxReplyGap(sent, null, 'p1') ?? '', /the Inbox has no verdict on review msg_1/);
assert.match(inboxReplyGap(sent, { reply: 'msg_3', verdict: 'approved' }, 'p1') ?? '', /the Inbox's reply to review msg_1 is msg_3, not the recorded msg_2/, 'another reply id');
assert.match(inboxReplyGap(sent, { reply: 'msg_2', verdict: 'changes-requested' }, 'p1') ?? '', /says changes-requested, not the recorded approved/, 'a verdict the person did not give');
assert.match(inboxReplyGap(sent, reply, 'p2') ?? '', /the diff is different now/, 'an approval of another diff');
assert.match(inboxReplyGap(section(), reply, 'p1') ?? '', /no `inbox-verdict:` line/);
console.log('agent-t2: green');
