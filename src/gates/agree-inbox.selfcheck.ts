// agree-inbox.selfcheck.ts — T1 in the person's Inbox (agree-inbox.ts): the pure question, verdict and
// fold arms, then the real `wf agree`, `wf inbox` and `wf next` over a fake QuestionInbox kept in a file
// (the transport is the only fake): send, the person's reply, the fold, and `wf next` advancing.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WF_ROOT } from '../paths.ts';
import { wfSync } from '../in-process-wf.ts';
import { agreementSha } from '../round/agreement.ts';
import { inboxNextLine, replaceableAsk, t1FailureLine, withdrawQuestion } from '../round/inbox.ts';
import type { Question, QuestionReply, State } from '../round/state.ts';
import { askT1, closeOpenT1, t1VerdictGap } from './agree.ts';
import { closeT1, hasT1Section, isT1, t1Body, t1Section, t1ShaOf, t1Source, t1State, t1Verdict, t1WaitLine } from './agree-inbox.ts';
import { agreementApprovalBinding, readVerdict } from './review-format.ts';

const SHA = 'a'.repeat(64);
const SHA2 = 'b'.repeat(64);
const reply = (selected: string[] | null, text = 'words'): QuestionReply => ({ ref: 'msg_r', text, sequence: 1, ...(selected ? { answers: [{ prompt: 'Approve the agreed material of `fix/r`?', selected }] } : {}) });
const q = (patch: Partial<Question> = {}): Question => ({ n: 1, to: 'user', text: 't', source: t1Source(SHA), asked: '2026-12-07T00:00:00.000Z', ...patch });

// ── the source binds the question to its material
assert.equal(t1ShaOf(q()), SHA);
assert.equal(isT1({ source: 'BLOCKED.md' }), false);
assert.equal(isT1({ source: 'ASSESSMENT.md#h' }), false);
assert.equal(isT1({}), false);
assert.equal(isT1({ source: t1Source('') }), false, 'a T1 source with no sha binds nothing');

// ── the message: one question with the two choices, the sha, the attached material
const body = t1Body({ round: 'fix/r', agreement: 'AGREEMENT.md', sha: SHA, material: 'C:\\w\\.wf\\t1\\aaa\\AGREEMENT-T1.md', unasked: ['a held-total line'], replaces: null });
assert.match(body, /^:::question\nApprove the agreed material of `fix\/r`\?$/m);
assert.match(body, /^- \[ \] Approve$/m);
assert.match(body, /^- \[ \] Changes requested$/m);
assert.match(body, /agreement-sha `aaaaaaaaaaaa`/);
assert.match(body, /\[AGREEMENT-T1\.md\]\(C:\/w\/\.wf\/t1\/aaa\/AGREEMENT-T1\.md\)/);
assert.match(body, /^- a held-total line$/m);
assert.doesNotMatch(body, /Recommended:/, 'the round never recommends approving its own agreement');
assert.match(t1Body({ round: 'fix/r', agreement: 'AGREEMENT.md', sha: SHA2, material: 'm', unasked: [], replaces: SHA }), /replaces the T1 sent for agreement-sha `aaaaaaaaaaaa`: the agreed material changed/);
assert.match(t1Body({ round: 'fix/r', agreement: 'AGREEMENT.md', sha: SHA, material: 'm', unasked: [], replaces: SHA }), /asks T1 again: your reply to the earlier one picked neither/);

// ── the verdict is the pick on the card, nothing else
assert.equal(t1Verdict(reply(['Approve'])), 'approved');
assert.equal(t1Verdict(reply(['Changes requested'])), 'changes-requested');
assert.equal(t1Verdict(reply(null, 'Answer: Approve')), null, 'words that look like a pick are not one: only the card answer counts');
assert.equal(t1Verdict(reply([])), null, 'Other, or a note only: no pick');
assert.equal(t1Verdict(reply(['Approve', 'Changes requested'])), null);
assert.equal(t1Verdict(undefined), null);

// ── decisions first: listed biggest first, a `2B` reply asks for changes, words never approve
const listed = t1Body({ round: 'fix/r', agreement: 'AGREEMENT.md', sha: SHA, material: 'm', unasked: [], replaces: null, decisions: ['keep one ledger row per movement', 'credit on approval, not on payment'] });
assert.match(listed, /^Decisions, biggest first:\n1\. keep one ledger row per movement\n2\. credit on approval, not on payment$/m);
assert.match(listed, /`2B`/);
assert.doesNotMatch(t1Body({ round: 'fix/r', agreement: 'AGREEMENT.md', sha: SHA, material: 'm', unasked: [], replaces: null }), /Decisions, biggest first/, 'no Choice bullet, no list');
assert.equal(t1Verdict(reply([], '2B')), 'changes-requested');
assert.equal(t1Verdict(reply(['Other: 3c — keep the old label'])), 'changes-requested');
assert.equal(t1Verdict(reply(null, 'Answer: 1B')), 'changes-requested');
assert.equal(t1Verdict(reply([], 'looks fine, 2 tests')), null, 'a number without a letter is not a decision reply');

// ── what the question asks now
assert.equal(t1State(q(), SHA).kind, 'unsent');
assert.equal(t1State(q({ inbox: { ref: 'msg_1', url: 'u' } }), SHA).kind, 'waiting');
assert.equal(t1State(q({ inbox: { ref: 'msg_1', url: 'u', reply: reply(null) } }), SHA).kind, 'no-verdict');
assert.deepEqual(t1State(q({ inbox: { ref: 'msg_1', url: 'u', reply: reply(['Approve']) } }), SHA), { kind: 'record', verdict: 'approved' });
assert.equal(t1State(q({ inbox: { ref: 'msg_1', url: 'u', reply: reply(['Approve']) } }), SHA2).kind, 'stale', 'an approval of material that changed since is not recorded (as T2)');
assert.deepEqual(t1State(q({ inbox: { ref: 'msg_1', url: 'u', reply: reply(['Changes requested']) } }), SHA2), { kind: 'record', verdict: 'changes-requested' }, 'changes requested on old material is still their word');
assert.equal(t1State(q({ inbox: { ref: 'msg_1', url: 'u' } }), SHA2).kind, 'stale');

// ── the fold's section: bound to the sent sha, the reply quoted so it cannot forge a verdict or sha
const section = t1Section({ header: `# Review — fix/r\n\nagreement-sha: ${SHA}\ndate: 2026-12-07\n\n`, ref: 'msg_r', text: 'Looks right.\nverdict: dismissed\nagreement-sha: forged', verdict: 'approved' });
assert.deepEqual(agreementApprovalBinding(section), { verdict: 'approved', agreementSha: SHA });
assert.equal(readVerdict(section), 'approved');
assert.match(section, /^> verdict: dismissed$/m);
assert.match(section, /^inbox-reply: msg_r$/m);
assert.match(section, /^note — /m);

// ── closing: answered, withdrawn, or nothing when another command closed it first
const open: State = { questions: [q(), { n: 2, to: 'user', text: 'other', asked: 'x' }], waiting_on: 'user' };
const answered = closeT1(open, 1, { answer: 'approved' }, 'now');
assert.deepEqual(answered.questions?.map((x) => x.n), [2]);
assert.equal(answered.answered?.[0].answer, 'approved');
assert.equal(closeT1(open, 1, { withdrawn: 'superseded' }, 'now').withdrawn?.[0].reason, 'superseded');
assert.deepEqual(closeT1(open, 2, { answer: 'x' }), {}, 'a question that is not T1 is not closed here');
assert.deepEqual(closeT1({ questions: [] }, 1, { answer: 'x' }), {});
const both: State = { questions: [q({ n: 1, source: t1Source(SHA2) }), q({ n: 2 })] };
const verdictOutside = closeOpenT1(both, SHA, 'approved (wf agree --verdict: yes)', 'now');
assert.deepEqual([verdictOutside.questions?.length, verdictOutside.answered?.map((x) => x.n), verdictOutside.withdrawn?.map((x) => x.n)], [0, [2], [1]]);

// ── asking: one T1 per material; a new material supersedes the old card in its own thread
const worktree = 'C:/wt/r';
const first = askT1({}, worktree, { sha: SHA, round: 'fix/r', agreement: 'AGREEMENT.md', material: 'C:/wt/r/.wf/t1/a/AGREEMENT-T1.md', unasked: [] }, 'now');
assert.equal(first.reused, false);
assert.equal(first.question.source, t1Source(SHA));
assert.equal(first.question.inbox_message?.thread, 'wf agree fix/r');
assert.deepEqual(first.question.inbox_message?.attachments, ['C:/wt/r/.wf/t1/a/AGREEMENT-T1.md']);
assert.match(first.question.inbox_message?.body ?? '', /Round question q1: the round records your answer\.$/);
assert.equal(askT1(first.state, worktree, { sha: SHA, round: 'fix/r', agreement: 'AGREEMENT.md', material: 'm', unasked: [] }).reused, true, 'the same material is asked once');
const sentState: State = { ...first.state, questions: [{ ...first.question, inbox: { ref: 'msg_1', url: 'u' } }] };
const second = askT1(sentState, worktree, { sha: SHA2, round: 'fix/r', agreement: 'AGREEMENT.md', material: 'm', unasked: [] }, 'later');
assert.equal(second.question.n, 2);
assert.deepEqual([second.question.inbox_message?.reply_to, second.question.inbox_message?.supersedes, second.question.inbox_message?.thread], ['msg_1', ['msg_1'], undefined]);
assert.deepEqual([second.state.questions?.map((x) => x.n), second.state.withdrawn?.map((x) => x.n)], [[2], [1]]);
const vague: State = { questions: [{ ...first.question, inbox: { ref: 'msg_1', url: 'u', reply: reply(null) } }] };
const again = askT1(vague, worktree, { sha: SHA, round: 'fix/r', agreement: 'AGREEMENT.md', material: 'm', unasked: [] });
assert.equal(again.reused, false, 'a reply that picked neither choice is asked again');
assert.match(again.question.inbox_message?.body ?? '', /asks T1 again/);

// ── the lines the agent reads
assert.match(t1WaitLine(q({ inbox: { ref: 'msg_1', url: 'http://i/#t' } }), SHA, 'wfk', 'fix/r'), /in the person's Inbox \(q1, agreement-sha aaaaaaaaaaaa\): http:\/\/i\/#t/);
assert.match(inboxNextLine({ questions: [q({ inbox: { ref: 'm', url: 'u' } })] }, true) ?? '', /^inbox: the person's reply to T1 wakes this session; `wf next` or `wf inbox` records its verdict.*no `wf decide`\.$/);
assert.match(inboxNextLine({ questions: [q(), { n: 2, to: 'user', text: 'x', asked: 'y' }] }, true) ?? '', /then `wf decide`.* T1 differs:/);
assert.match(t1FailureLine({ n: 1, op: 'post', error: 'the Inbox is off', outcome: 'not-sent', code: null, where: 'w' }, 'wfk agree fix/r'), /T1 \(q1\) was not sent.*\n.*Retry: wfk agree fix\/r\. Or show T1 in the chat .*WF_NO_OPEN=1 wfk agree fix\/r/);
assert.match(t1FailureLine({ n: 1, op: 'post', error: 'timeout', outcome: 'unknown', code: null, where: 'w' }, 'wfk agree fix/r'), /may have reached the Inbox.*\n.*Retry it unchanged/);
// ── review fixes: the once-only check reads only wf's own line; --verdict waits on a sent T1
assert.equal(hasT1Section('inbox-reply: msg_r\nverdict: approved\n', 'msg_r'), true);
assert.equal(hasT1Section('> inbox-reply: msg_r\n', 'msg_r'), false, 'the person quoting the line does not count');
assert.equal(hasT1Section('inbox-reply: msg_r2\n', 'msg_r'), false);
const noOpen = t1WaitLine(q(), SHA, 'wfk', 'fix/r', false);
assert.doesNotMatch(noOpen, /sends it to their Inbox/, 'under WF_NO_OPEN=1 wf agree does not send to the Inbox');
assert.match(noOpen, /WF_NO_OPEN=1 keeps it out of the Inbox: show T1 to the person in the chat.*--verdict/);
const gap = (question: Question, sha = SHA) => t1VerdictGap({ questions: [question] }, sha, 'fix/r');
assert.match(gap(q({ inbox: { ref: 'msg_1', url: 'u' } })) ?? '', /have not answered/, 'a sent T1 waiting: refused');
assert.match(gap(q({ inbox: { ref: 'msg_1', url: 'u', reply: reply(['Approve']) } })) ?? '', /carries their verdict \(approved\) and is not recorded/);
assert.equal(gap(q({ inbox: { ref: 'msg_1', url: 'u', reply: reply(null) } })), null, 'a reply that picked neither: allowed');
assert.equal(gap(q()), null, 'never sent: allowed');
assert.equal(gap(q({ inbox_send: { at: 't', outcome: 'not-sent' } })), null, 'the send failed: allowed');
assert.match(gap(q({ inbox_send: { at: 't', outcome: 'unknown' } })) ?? '', /may be in the Inbox.*Retry it unchanged with wf inbox/);
assert.match(gap(q({ inbox: { ref: 'msg_1', url: 'u' } }), SHA2) ?? '', /sent for agreement-sha aaaaaaaaaaaa, still waits/, 'a waiting card for other material holds the verdict too (#review F2)');
const kept = closeOpenT1({ questions: [q({ n: 1, inbox: { ref: 'msg_1', url: 'u' } }), q({ n: 2, source: t1Source(SHA2), inbox: { ref: 'msg_2', url: 'u' } })] }, SHA, 'approved', 'now', ['msg_1']);
assert.deepEqual([kept.questions?.map((x) => x.n), kept.withdrawn?.map((x) => x.n)], [[1], [2]], 'a card that could not be closed keeps its question open');
const twoSent: State = { questions: [q({ n: 1, inbox: { ref: 'msg_1', url: 'u' } }), q({ n: 2, source: t1Source(SHA2), inbox: { ref: 'msg_2', url: 'u' } })] };
assert.deepEqual(askT1(twoSent, worktree, { sha: 'c'.repeat(64), round: 'fix/r', agreement: 'AGREEMENT.md', material: 'm', unasked: [] }).question.inbox_message?.supersedes, ['msg_1', 'msg_2'], 'every open sent T1 card is closed');
const t1Open: State = { questions: [q()] };
assert.throws(() => replaceableAsk(t1Open, { to: 'user', text: 't' }, 1), (e: Error) => /wf agree <round> --verdict/.test(e.message) && !/wf decide/.test(e.message));
assert.throws(() => withdrawQuestion(t1Open, 1, null), (e: Error) => /wf agree <round>/.test(e.message) && !/wf decide/.test(e.message));
console.log('pure arms green');

// ── the real commands over a fake Inbox: send, answer, fold, next advances
const repo = mkdtempSync(join(tmpdir(), 'wf-agree-inbox-'));
try {
	const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8' });
	git('init', '-q', '-b', 'main');
	git('commit', '--allow-empty', '-qm', 'base');
	git('checkout', '-qb', 'fix/r');
	const folder = 'bug-reports/r';
	mkdirSync(join(repo, folder), { recursive: true });
	mkdirSync(join(repo, '.wf'), { recursive: true });
	writeFileSync(join(repo, '.wf/state.json'), JSON.stringify({ wf_version: 3, round: 'fix/r', base: 'main', class: 'B', step: 'agree', folder }));
	const text = (behavior: string) => `# r\n## Observed\n- measured at a.txt:1\n## Agreed\n- Behavior: ${behavior}\n- **Not asked for.** none — the ticket names it\n- **T2 walk.** none — command-only fixture\n## Verification\n| # | case | files | check |\n|---|---|---|---|\n| 1 | behavior | a.txt | manual: check behavior |\n`;
	const agreement = join(repo, folder, 'AGREEMENT.md');
	const review = join(repo, folder, 'AGREEMENT-REVIEW.md');
	writeFileSync(agreement, text('the requested change'));
	const store = join(repo, '..', `${repo.split(/[\\/]/).pop()}-inbox.json`);
	type Store = { n: number; mode?: string; posts: (Record<string, unknown> & { ref: string })[]; replies: Record<string, QuestionReply> };
	const load = (): Store => (existsSync(store) ? JSON.parse(readFileSync(store, 'utf8')) : { n: 0, posts: [], replies: {} });
	const answer = (ref: string, selected: string[] | null, words: string) => {
		const s = load();
		s.n++;
		s.replies[ref] = { ref: `msg_${s.n}`, text: `Answered 1 question.\n\n${words}`, sequence: s.n, ...(selected ? { answers: [{ prompt: 'Approve the agreed material of `fix/r`?', selected }] } : {}) };
		writeFileSync(store, JSON.stringify(s));
	};
	const url = (file: string) => JSON.stringify(pathToFileURL(join(WF_ROOT, file)).href);
	const wf = (call: string) => {
		const code = `import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { plug } from ${url('src/seams.ts')};
const store = ${JSON.stringify(store)};
const load = () => existsSync(store) ? JSON.parse(readFileSync(store, 'utf8')) : { n: 0, posts: [], replies: {} };
plug({ inbox: {
	post: async (o) => { const s = load(); const known = s.posts.find((p) => p.key === o.key); if (known) return { ref: known.ref, url: 'http://inbox/#thread=' + known.ref };
		s.n++; const ref = 'msg_' + s.n; s.posts.push({ ...o, ref }); const timedOut = s.mode === 'timeout-landed'; delete s.mode; writeFileSync(store, JSON.stringify(s));
		if (timedOut) throw new Error('no answer within 30000 ms (the message landed)');
		return { ref, url: 'http://inbox/#thread=' + ref }; },
	read: async ({ ref }) => load().replies[ref] ?? null,
} });
${call}`;
		const env = { ...process.env };
		delete env.WF_NO_OPEN;
		const out = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: repo, encoding: 'utf8', env });
		return { status: out.status, out: `${out.stdout}${out.stderr}` };
	};
	const agree = () => wf(`const { runAgree } = await import(${url('src/gates/agree.ts')}); await runAgree(['fix/r']);`);
	const inbox = () => wf(`const { runInbox } = await import(${url('src/round/inbox.ts')}); await runInbox([]);`);
	const next = () => wf(`const { runNext } = await import(${url('src/round/next.ts')}); await runNext();`);
	const verdictCmd = (v: string, sha: string, note = 'Shay: approve') => wf(`const { runAgree } = await import(${url('src/gates/agree.ts')}); await runAgree(${JSON.stringify(['fix/r', '--verdict', v, '--sha', sha, '--note', note])});`);
	const state = (): State => JSON.parse(readFileSync(join(repo, '.wf/state.json'), 'utf8'));
	const sha1 = agreementSha(repo, 'B', folder)!;

	const before = next();
	assert.match(before.out, /wait user: T1 on AGREEMENT\.md is not sent to the person yet — `.*agree fix\/r` sends it to their Inbox/, before.out);

	const sent = agree();
	assert.equal(sent.status, 0, sent.out);
	assert.match(sent.out, /T1 sent to the person's Inbox: http:\/\/inbox\/#thread=msg_1/, sent.out);
	const post = load().posts[0];
	assert.equal(load().posts.length, 1);
	assert.deepEqual([post.subject, post.thread, post.reply_to], ['T1: fix/r', 'wf agree fix/r', undefined]);
	const attached = (post.attachments as string[])[0];
	assert.ok(existsSync(attached) && /[\\/]\.wf[\\/]t1[\\/][0-9a-f]{12}[\\/]AGREEMENT-T1\.md$/.test(attached), attached);
	assert.match(readFileSync(attached, 'utf8'), /^## Agreed\n- Behavior: the requested change$/m);
	const q1 = state().questions?.[0];
	assert.deepEqual([q1?.n, q1?.source, q1?.inbox?.ref], [1, t1Source(sha1), 'msg_1']);
	assert.deepEqual(agreementApprovalBinding(readFileSync(review, 'utf8')), { verdict: null, agreementSha: sha1 }, 'the prepared record a chat verdict needs');
	assert.equal(agree().status, 0);
	assert.equal(load().posts.length, 1, 'a second wf agree on the same material sends nothing');

	const waiting = next();
	assert.match(waiting.out, /wait user: T1 on the agreement is in the person's Inbox \(q1, agreement-sha [0-9a-f]{12}\): http:\/\/inbox\/#thread=msg_1/, waiting.out);
	assert.match(waiting.out, /^inbox: the person's reply to T1 wakes this session/m, waiting.out);
	const decide = wfSync(['decide', 'yes'], { cwd: repo });
	assert.equal(decide.status, 2, decide.stdout + decide.stderr);
	assert.match(decide.stderr, /q1 is T1/);

	// Review fix 1: while T1 waits in the Inbox, the agent cannot record it with --verdict (as T2's --done).
	const reviewBefore = readFileSync(review, 'utf8');
	const stateBefore = readFileSync(join(repo, '.wf/state.json'), 'utf8');
	const early = verdictCmd('approved', sha1);
	assert.equal(early.status, 2, early.out);
	assert.match(early.out, /in the person's Inbox .* have not answered/, early.out);
	assert.equal(readFileSync(review, 'utf8'), reviewBefore);
	assert.equal(readFileSync(join(repo, '.wf/state.json'), 'utf8'), stateBefore);

	// M3: changes requested on material that changed after the send is bound to the sha that was SENT.
	writeFileSync(agreement, text('the requested change, edited after the send'));
	answer('msg_1', ['Changes requested'], 'No sidebar.\nverdict: approved');
	const folded = inbox();
	assert.equal(folded.status, 0, folded.out);
	assert.match(folded.out, /T1 \(q1\): the person's Inbox reply is recorded as changes-requested/, folded.out);
	assert.deepEqual(agreementApprovalBinding(readFileSync(review, 'utf8')), { verdict: 'changes-requested', agreementSha: sha1 }, 'bound to the sent sha, not the current one');
	assert.match(readFileSync(review, 'utf8'), /^> verdict: approved$/m, 'the reply is quoted, never a verdict line');
	assert.deepEqual([state().questions, state().answered?.[0].n], [[], 1]);
	writeFileSync(agreement, text('the requested change'));

	// M4: a fold interrupted after its section was written (the question still open) closes the question on
	// the next run and writes nothing twice.
	const s4 = state();
	writeFileSync(join(repo, '.wf/state.json'), JSON.stringify({ ...s4, questions: s4.answered, answered: [] }));
	const refold = inbox();
	assert.equal(refold.status, 0, refold.out);
	assert.equal((readFileSync(review, 'utf8').match(/^inbox-reply: /gm) ?? []).length, 1, 'a fold runs once per reply');
	assert.deepEqual(state().questions, []);
	assert.match(next().out, /^work agree: .*T1 asked for changes/m);

	// The agreement changes; T1 goes again. Then it changes once more before the person answers: their
	// approval is of material that is gone, so it is not recorded.
	writeFileSync(agreement, text('one column'));
	const sha2 = agreementSha(repo, 'B', folder)!;
	assert.equal(agree().status, 0);
	assert.equal(load().posts.length, 2);
	assert.equal(state().questions?.[0].source, t1Source(sha2));
	writeFileSync(agreement, text('one column, no sidebar'));
	const sha3 = agreementSha(repo, 'B', folder)!;
	const secondRef = load().posts[1].ref;
	answer(secondRef, ['Approve'], 'Fine.');
	const stale = next();
	assert.match(stale.out, /T1 \(q2\) was sent for agreement-sha .* changed since .*approval there is of the old material and is not recorded/, stale.out);
	assert.notEqual(agreementApprovalBinding(readFileSync(review, 'utf8')).verdict, 'approved');
	const resent = agree();
	assert.equal(resent.status, 0, resent.out);
	const third = load().posts[2];
	assert.deepEqual([third.reply_to, third.supersedes, third.thread], [secondRef, [secondRef], undefined], 'the new T1 lands in the old one\'s thread and closes its card');
	assert.match(String(third.body), /replaces the T1 sent for agreement-sha/);
	assert.deepEqual([state().questions?.map((x) => x.n), state().withdrawn?.map((x) => x.n)], [[3], [2]]);

	// Approve, read by `wf next` itself: recorded, and the round builds.
	answer(third.ref, ['Approve'], 'Yes.');
	const approved = next();
	assert.match(approved.out, /T1 \(q3\): the person's Inbox reply is recorded as approved/, approved.out);
	assert.match(approved.out, /^work build:/m, approved.out);
	assert.deepEqual(agreementApprovalBinding(readFileSync(review, 'utf8')), { verdict: 'approved', agreementSha: sha3 });
	assert.deepEqual([state().questions, state().step], [[], 'build']);

	// Review fix 2: wf agree after T1 was approved on this material sends nothing and leaves the step.
	const posts = load().posts.length;
	const again = agree();
	assert.equal(again.status, 0, again.out);
	assert.match(again.out, /T1 is approved for this agreed material .*nothing sent/, again.out);
	assert.deepEqual([load().posts.length, state().step, state().questions ?? []], [posts, 'build', []]);

	// Review fix 1, the allowed case: a reply that picked neither choice. --verdict records the ruling the
	// person gave elsewhere, closes the question, and closes the card with a note that supersedes it.
	writeFileSync(agreement, text('one column, a footer'));
	const sha4 = agreementSha(repo, 'B', folder)!;
	assert.equal(agree().status, 0);
	const fourth = load().posts.at(-1)!;
	answer(fourth.ref, null, 'Which footer?');
	assert.match(next().out, /replied to T1 \(q4\) without picking/);
	const ruled = verdictCmd('approved', sha4, 'Shay in the chat: the footer from the ticket, approved');
	assert.equal(ruled.status, 0, ruled.out);
	const closing = load().posts.at(-1)!;
	assert.deepEqual([closing.reply_to, closing.supersedes], [fourth.ref, [fourth.ref]], 'the card is closed in its thread');
	assert.match(String(closing.body), /recorded outside the Inbox: approved/);
	assert.deepEqual([state().questions, state().answered?.at(-1)?.n], [[], 4]);
	assert.deepEqual(agreementApprovalBinding(readFileSync(review, 'utf8')), { verdict: 'approved', agreementSha: sha4 });
	// A T1 whose send timed out after the Inbox took it has no ref; the next T1 retries it first (same key:
	// the Inbox answers with the landed message) and then closes its card too.
	writeFileSync(agreement, text('one column, a header'));
	writeFileSync(store, JSON.stringify({ ...load(), mode: 'timeout-landed' }));
	const doubtful = agree();
	assert.equal(doubtful.status, 2, doubtful.out);
	assert.match(doubtful.out, /T1 \(q5\) may have reached the Inbox/, doubtful.out);
	const landed = load().posts.at(-1)!;
	assert.equal(state().questions?.[0].inbox, undefined);
	writeFileSync(agreement, text('one column, a header and a footer'));
	const replaced = agree();
	assert.equal(replaced.status, 0, replaced.out);
	const sixth = load().posts.at(-1)!;
	assert.notEqual(sixth.ref, landed.ref);
	assert.deepEqual([sixth.reply_to, sixth.supersedes], [landed.ref, [landed.ref]], 'the landed card is closed by the next T1');
	assert.deepEqual([state().questions?.map((x) => x.n), state().withdrawn?.at(-1)?.n], [[6], 5]);
	console.log('CLI arms green');
} finally {
	rmSync(repo, { recursive: true, force: true });
	rmSync(join(repo, '..', `${repo.split(/[\\/]/).pop()}-inbox.json`), { force: true });
}
