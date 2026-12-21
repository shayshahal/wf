// agent-t2.selfcheck.ts — node src/gates/agent-t2.selfcheck.ts → exit 0 when green.
// Which round bases let an independent agent do T2 (project.ts agentT2Bases); every other base keeps the person's.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { agentT2Rule, agentT2Thread, inboxReplyGap, inboxReviewGap, inboxReviewInput, personApprovalRound, t2ApprovalGap, t2RecordGap } from './agent-t2.ts';
import type { State } from '../round/state.ts';
import type { InboxReviewVerdict } from '../seams.ts';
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
type G = { text: string; base: string; checkpoint?: boolean; caller?: string | null; roundThread?: string | null; former?: string[]; builders?: string[]; fromPerson?: boolean; t3?: boolean };
const gap = (o: G) => t2ApprovalGap({ text: o.text, base: o.base, branch: 'fix/r', checkpoint: o.checkpoint ?? false, fromPerson: o.fromPerson ?? false, t3: o.t3 ?? false, caller: o.caller ?? null, roundThread: o.roundThread === undefined ? (o.caller ? ROUND : null) : o.roundThread, formerRoundThreads: o.former ?? [], builderThreads: o.builders ?? [] });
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
assert.match(gap({ text: record(byAgent), base: RT, roundThread: ROUND }) ?? '', /^T3 did not confirm which thread runs this command/, 'environment stripped, agent base');
assert.match(gap({ text: record(), base: RT, checkpoint: true, roundThread: ROUND }) ?? '', /checkpoint approval comes only from the person's Inbox reply/, 'environment stripped, checkpoint');
// M2: no recorded round thread, and a thread that ran the round before a claim.
assert.match(gap({ text: record(byAgent), base: RT, caller: AGENT, roundThread: null }) ?? '', /^this round records no thread that runs it \(state.round_thread\), so wf cannot tell a T2 agent from the round itself: .* `wf claim`/, 'a subagent round with no round thread');
assert.match(gap({ text: record(byAgent), base: RT }) ?? '', /records no thread that runs it/, 'an agent line with no round thread, outside a subagent');
// Re-review 2, M3: a round wf new made in a T3 subagent (`t3: true`) with no thread recorded and none here.
assert.match(gap({ text: record(), base: 'origin/main', t3: true }) ?? '', /in a T3 round, T2 on main comes only from the person's Inbox reply/, 'a T3 round, environment stripped, no round thread');
assert.match(gap({ text: record(), base: 'origin/main', checkpoint: true, t3: true }) ?? '', /checkpoint approval comes only from the person's Inbox reply/);
// Re-review 2, M2: no thread T3 confirms for the caller.
assert.match(gap({ text: record(byAgent), base: RT, roundThread: ROUND, t3: true }) ?? '', /^T3 did not confirm which thread runs this command/, 'unconfirmed caller');
assert.match(gap({ text: record(byAgent), base: RT, caller: OLD, former: [OLD] }) ?? '', /this session runs the round \(it did before\), so it cannot approve its own T2/, 'a former round thread');
// Re-review 3, L4: the line names the session that approves, as T3 confirms it.
assert.match(gap({ text: record(byAgent), base: RT, caller: 'thread:delegated-task:command%3Amcp%3Aother' }) ?? '', /^the `t2-by:` line names thread:delegated-task:command%3Amcp%3Aagent, but T3 says this session is thread:delegated-task:command%3Amcp%3Aother/, 'another session\'s name in the line');
assert.match(gap({ text: record(`t2-by: agent , project rule agentT2Bases x`), base: RT, caller: AGENT }) ?? '', /names no thread/);
assert.equal(agentT2Thread(`  t2-by: agent ${AGENT}, project rule x\r\n`), AGENT, 'indented, CRLF');
// Re-review 3, M1: a thread that ran the round's build commands is no T2 agent.
assert.match(gap({ text: record(byAgent), base: RT, caller: AGENT, builders: [AGENT] } as G) ?? '', /^this session ran the round's build commands \(wf brief agree, wf brief build or a wf step\), so it cannot approve its T2/, 'a builder');
assert.equal(gap({ text: record(byAgent), base: RT, caller: AGENT, builders: [OLD] } as G), null, 'another builder does not bar the T2 agent');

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

// ── whether a recorded `inbox-verdict:` is the person's reply, read again from the Inbox (H1), and bound
// to what the Inbox stores with the review: its thread and what was sent (re-review 2, H1)
const section = (...lines: string[]) => `${header}${lines.join('\n')}\nverdict: approved\n`;
const sent = section(...fromInbox);
const guide = { title: 'g' };
const now = inboxReviewInput(guide, 'diff now\n');
const reviewed = { threadName: 'wf review fix/r', inputSha256: now };
const reply = (patch: Partial<InboxReviewVerdict> = {}): InboxReviewVerdict => ({ reply: 'msg_2', verdict: 'approved', text: 'Approve', reviewed, ...patch });
const bind = { round: 'fix/r', sentInput: now };
assert.equal(inboxReplyGap(sent, reply(), bind), null, 'the reply wf recorded, on this round\'s review of the diff now');
assert.match(inboxReplyGap(section(...forged), reply(), bind) ?? '', /not in the section of a review sent to the Inbox \(no `inbox-review:` line\), so wf did not write it/, 'a line with no review it answers');
assert.match(inboxReplyGap(sent, null, bind) ?? '', /the Inbox has no verdict on review msg_1/);
assert.match(inboxReplyGap(sent, reply({ reply: 'msg_3' }), bind) ?? '', /the Inbox's reply to review msg_1 is msg_3, not the recorded msg_2/, 'another reply id');
assert.match(inboxReplyGap(sent, reply({ verdict: 'changes-requested' }), bind) ?? '', /says changes-requested, not the recorded approved/, 'a verdict the person did not give');
assert.match(inboxReplyGap(section(), reply(), bind) ?? '', /no `inbox-verdict:` line/);
// The Inbox, not REVIEW.md, binds it: an earlier diff of this round (msg_OLD before a repair), another round's review.
const old = inboxReviewInput(guide, 'diff before the repair\n');
assert.match(inboxReplyGap(sent, reply({ reviewed: { ...reviewed, inputSha256: old } }), bind) ?? '', /the person approved review msg_1, which is of another diff than this round's now/, 'an approval of an earlier diff');
assert.match(inboxReplyGap(sent, reply({ reviewed: { ...reviewed, threadName: 'wf review fix/other' } }), bind) ?? '', /the Inbox files review msg_1 under "wf review fix\/other", not "wf review fix\/r": it is not this round's review/, 'another round\'s review');
assert.match(inboxReplyGap(sent, reply({ reviewed: { threadName: null, inputSha256: now } }), bind) ?? '', /under no thread name/);
assert.match(inboxReplyGap(sent, reply(), { round: 'fix/r', sentInput: null }) ?? '', /wf kept no copy of the guide it sent with review msg_1/);
assert.match(inboxReplyGap(sent, reply({ reviewed: { ...reviewed, inputSha256: null } }), bind) ?? '', /another diff/, 'an Inbox that stores no hash binds nothing');
assert.equal(inboxReviewGap({ ref: 'msg_1', round: 'fix/r', reviewed: { ...reviewed, inputSha256: old }, sentInput: now, approved: false }), null, 'a request for changes on an earlier diff still stands');
assert.match(inboxReviewGap({ ref: 'msg_1', round: 'fix/r', reviewed: { ...reviewed, threadName: 'wf review fix/other' }, sentInput: now, approved: false }) ?? '', /not this round's review/, 'but never another round\'s');
// Measured on Plannotator's store (2026-12-08): input_sha256 = sha256("guide" NUL guide JSON NUL patch).
assert.equal(inboxReviewInput({ a: 1 }, 'p'), createHash('sha256').update('guide\0{"a":1}\0p').digest('hex'));
// ── deliver's check of a T3 round's approval (re-review 3, H1): the one --done recorded, still valid
const approved = (...lines: string[]) => `# REVIEW\n\n## 2026-12-08\nround: fix/r\ncontent-sha: c1\nhead-sha: h\n\n${lines.join('\n')}\nverdict: approved\n`;
const t3State = (patch: Partial<State> = {}): State => ({ round: 'fix/r', base: 'origin/main', step: 'pr', round_thread: ROUND, ...patch });
assert.equal(t2RecordGap({ round: 'fix/r', base: 'origin/main', step: 'pr' }, approved(), { inT3Session: false }), null, 'outside T3: the person\'s chat verdict, as before');
assert.match(t2RecordGap(t3State(), approved(), { inT3Session: false }) ?? '', /^this T3 round's T2 approval was not recorded by `wf review fix\/r --done` \(it alone moves a round to step pr\): run it/, 'moved to pr by hand');
assert.match(t2RecordGap({ round: 'fix/r', base: 'origin/main', step: 'pr', t3: true }, approved(), { inT3Session: false }) ?? '', /not recorded/, 't3: true');
assert.match(t2RecordGap({ round: 'fix/r', base: 'origin/main', step: 'pr' }, approved(), { inT3Session: true }) ?? '', /not recorded/, 'a T3 subagent calling');
assert.match(t2RecordGap(t3State({ t2_approval: { by: 'chat', content_sha: 'c0' } }), approved(), { inT3Session: false }) ?? '', /is of other content \(c0\) than REVIEW\.md's approval \(c1\)/, 'an older approval');
assert.match(t2RecordGap(t3State({ t2_approval: { by: 'chat', content_sha: 'c1' } }), approved(), { inT3Session: false }) ?? '', /in a T3 round, T2 on main comes only from the person's Inbox reply/, 'recorded outside T3, delivered in it');
assert.equal(t2RecordGap(t3State({ t2_approval: { by: 'inbox', ref: 'msg_1', content_sha: 'c1' } }), approved('inbox-review: msg_1', 'inbox-verdict: msg_2'), { inT3Session: false }), null, 'the person\'s recorded Inbox reply');
assert.match(t2RecordGap(t3State({ t2_approval: { by: 'inbox', ref: 'msg_0', content_sha: 'c1' } }), approved('inbox-review: msg_1', 'inbox-verdict: msg_2'), { inT3Session: false }) ?? '', /comes only from the person's Inbox reply/, 'a record of another review');
const agentBase = { base: 'origin/refactor/business-transactions' };
assert.equal(t2RecordGap(t3State({ ...agentBase, t2_approval: { by: 'agent', thread: AGENT, content_sha: 'c1' } }), approved(byAgent), { inT3Session: false }), null, 'the T2 agent --done confirmed');
assert.match(t2RecordGap(t3State({ ...agentBase, t2_approval: { by: 'agent', thread: ROUND, content_sha: 'c1' } }), approved(byAgent), { inT3Session: false }) ?? '', /cannot approve its own T2/, 'recorded from the round itself');
// ── an inbox-only round (wf new --inbox-only, 2026-12-21): another harness, the T3 approval rules
const inboxOnly = (patch: Partial<State> = {}): State => ({ round: 'fix/r', base: 'origin/main', step: 'pr', approvals: 'inbox', ...patch });
assert.equal(personApprovalRound(inboxOnly()), true);
assert.equal(personApprovalRound(inboxOnly({ approvals: undefined })), false, 'a plain round outside T3');
assert.equal(personApprovalRound(inboxOnly({ approvals: undefined, t3: true })), true, 'a T3 round stays one');
assert.match(t2RecordGap(inboxOnly(), approved(), { inT3Session: false }) ?? '', /not recorded/, 'moved to pr by hand');
assert.match(t2RecordGap(inboxOnly({ t2_approval: { by: 'chat', content_sha: 'c1' } }), approved(), { inT3Session: false }) ?? '', /comes only from the person's Inbox reply/, 'the round\'s own chat verdict');
assert.equal(t2RecordGap(inboxOnly({ t2_approval: { by: 'inbox', ref: 'msg_1', content_sha: 'c1' } }), approved('inbox-review: msg_1', 'inbox-verdict: msg_2'), { inT3Session: false }), null, 'the person\'s recorded Inbox reply');
assert.match(t2RecordGap(inboxOnly({ ...agentBase, t2_approval: { by: 'agent', thread: AGENT, content_sha: 'c1' } }), approved(byAgent), { inT3Session: false }) ?? '', /records no thread that runs it/, 'no harness confirms an agent T2 here');
// --done's rule for the same round: the chat verdict is refused, the person's reply stands
assert.match(t2ApprovalGap({ text: record(), base: 'origin/main', branch: 'fix/r', checkpoint: false, fromPerson: false, t3: personApprovalRound(inboxOnly()), caller: null, roundThread: null }) ?? '', /comes only from the person's Inbox reply/);
assert.match(t2ApprovalGap({ text: record(), base: 'origin/main', branch: 'fix/r', checkpoint: true, fromPerson: false, t3: personApprovalRound(inboxOnly()), caller: null, roundThread: null }) ?? '', /checkpoint approval comes only from the person's Inbox reply/);
assert.equal(t2ApprovalGap({ text: record(...fromInbox), base: 'origin/main', branch: 'fix/r', checkpoint: false, fromPerson: true, t3: personApprovalRound(inboxOnly()), caller: null, roundThread: null }), null);
console.log('agent-t2: green');
