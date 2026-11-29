// inbox.selfcheck.ts — durable question routing through real state writes and the CLI; no network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wfSync } from '../in-process-wf.ts';
import { fileURLToPath } from 'node:url';
import type { QuestionInbox } from '../seams.ts';
import { WF_ROOT } from '../paths.ts';
import { addAskedQuestion, addQuestion, closeQuestion, openQuestionGate, parseArgs, questionLines } from './ask.ts';
import { type InboxFailure, applyReply, askEnvelope, flagValueGap, inboxFailureLine, inboxKey, inboxLines, inboxNextLine, noteKey, parseInboxArgs, pendingPosts, questionPrompt, replaceableAsk, replyToGap, sameAsk, sendInDoubt, sendNote, sendOutcomeOf, syncInbox, takeRepeated, threadNameGap, withdrawQuestion } from './inbox.ts';
import { readState, writeState } from './state.ts';
import type { Question, QuestionReply, State } from './state.ts';

// Exercise the real dispatcher with a faithful transport, in an isolated child process.
if (process.argv[2] === 'cli') {
	const { run } = await import('../run.ts');
	const fail = process.argv[3] === 'fail' || process.argv[3] === 'next';
	await run([process.argv[3] === 'next' ? 'next' : 'inbox'], { inbox: {
		post: async ({ subject }) => {
			if (fail) throw new Error('transport unavailable');
			const ref = `m${/^q(\d+):/.exec(subject)?.[1]}`;
			return { ref, url: `http://localhost/#thread=${ref}` };
		},
		read: async () => {
			if (fail) throw new Error('transport unavailable');
			if (process.argv[3] === 'reaped') { rmSync(join(process.cwd(), '.wf/state.json'), { force: true }); return null; }
			return { ref: 'r1', text: 'Keep the agreed behavior.', sequence: 1 };
		},
	} });
	process.exit(process.exitCode ?? 0);
}
// `wf ask --body …` and `wf inbox --reply-to …` through the real dispatcher. The transport keeps every post
// in .wf/posts.jsonl (one message per key, as the Inbox's idempotency does) for the parent to read.
// Modes: ok, notice (a send that could not promise the wake), fail, none (no transport configured), inbox
// (refuses as the Inbox does, measured on Plannotator 0.29.7 2026-11-29: a message id as a thread name
// (validation_error), a reply_to that names no message (message_not_found), and here a body marked MALFORMED;
// a refused send leaves its key unused, and an accepted key with other content is idempotency_key_reused;
// a refusal says so on the error, as the Plannotator adapter's InboxError does), lands (the first send of each
// key lands and then times out with no outcome on the error, like the adapter's 30 s deadline: #266 review SF1).
if (process.argv[2] === 'cli-run') {
	const { run } = await import('../run.ts');
	const mode = process.argv[3];
	const log = join(process.cwd(), '.wf/posts.jsonl');
	const posts = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { key: string; ref: string; body: string; thread?: string; reply_to?: string }) : []);
	const refuse = (code: string, text: string) => Object.assign(new Error(`wf inbox: the Inbox refused send_message: ${code}: ${text}`), { sendOutcome: { outcome: code === 'idempotency_key_reused' ? 'key-used' : 'not-sent', code } });
	const timedOut = join(process.cwd(), '.wf/timed-out.txt');
	const inbox: QuestionInbox = {
		post: async (o) => {
			if (mode === 'fail') throw new Error('transport unavailable');
			const known = posts().find((p) => p.key === o.key);
			if (mode === 'inbox' || mode === 'lands') {
				if (o.thread?.startsWith('msg_')) throw refuse('validation_error', `thread: "${o.thread}" is a message id, and thread takes a name.`);
				if (o.reply_to && !o.reply_to.startsWith('msg_ok') && !posts().some((p) => p.ref === o.reply_to)) throw refuse('message_not_found', `No message ${o.reply_to}.`);
				if (o.body.includes('MALFORMED')) throw refuse('validation_error', 'a :::question block has no prompt');
				if (known && (known.body !== o.body || known.thread !== o.thread || known.reply_to !== o.reply_to)) throw refuse('idempotency_key_reused', 'This idempotency_key was already used for a different message.');
			}
			const ref = known?.ref ?? `m${posts().length + 1}`;
			if (!known) appendFileSync(log, `${JSON.stringify({ ...o, ref })}\n`);
			if (mode === 'lands' && !(existsSync(timedOut) && readFileSync(timedOut, 'utf8').includes(o.key))) {
				appendFileSync(timedOut, `${o.key}\n`);
				throw new Error('wf inbox: send_message: no answer to tools/call within 30000 ms from plannotator inbox mcp; killed it');
			}
			return { ref, url: `http://localhost/#thread=${ref}`, ...(mode === 'notice' ? { notice: 'NOTICE: sign in to T3 again' } : {}) };
		},
		read: async () => null,
	};
	await run(process.argv.slice(4), mode === 'none' ? { inbox: null } : { inbox });
	process.exit(process.exitCode ?? 0);
}

const postOutcome = (f: InboxFailure | undefined) => (f?.op === 'post' ? f.outcome : null);
const root = mkdtempSync(join(tmpdir(), 'wf-inbox-'));
const t = '2026-10-12T06:00:00.000Z';
const question: Question = { n: 1, to: 'user', text: 'May this behavior change?', asked: t };
const posted = { ref: 'm1', url: 'http://localhost/#thread=m1' };
const reply = { ref: 'r1', text: 'Keep the agreed behavior.', sequence: 1 };
const pending: State = { wf_version: 3, round: 'r', base: 'main', class: 'A', step: 'build', folder: 'round', last_question: 1, questions: [{ ...question, inbox: posted }] };
const cli = (dir: string, ...args: string[]) => wfSync([...args], { cwd: dir });
function repo(name: string, state: State = pending) {
	const dir = join(root, name);
	mkdirSync(join(dir, '.wf'), { recursive: true });
	const git = (...args: string[]) => {
		const result = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
		assert.equal(result.status, 0, result.stderr);
	};
	git('init', '-q', '-b', 'main');
	writeFileSync(join(dir, 'base.txt'), 'base\n');
	git('add', 'base.txt'); git('commit', '-q', '-m', 'base');
	mkdirSync(join(dir, 'round'));
	writeFileSync(join(dir, 'round/TICKET.md'), '# r\n## Intent\n- Keep the behavior.\n');
	writeState(dir, () => state);
	return dir;
}
function fakeInbox() {
	const sent = new Map<string, { ref: string; url: string; body: string }>();
	const replies = new Map<string, QuestionReply>();
	const reads: string[] = [];
	const inbox: QuestionInbox = {
		post: async ({ key, body }) => {
			const found = sent.get(key);
			if (found) { assert.equal(found.body, body); return found; }
			const message = { ref: `m${sent.size + 1}`, url: `http://localhost/#thread=m${sent.size + 1}`, body };
			sent.set(key, message); return message;
		},
		read: async ({ ref }) => { reads.push(ref); return replies.get(ref) ?? null; },
	};
	return { inbox, sent, replies, reads };
}
try {
	assert.equal(inboxKey(root, question), inboxKey(root, structuredClone(question)));
	assert.notEqual(inboxKey(root, question), inboxKey(join(root, 'other'), question));
	assert.notEqual(inboxKey(root, question), inboxKey(root, { ...question, n: 2 }));
	assert.notEqual(inboxKey(root, question), inboxKey(root, { ...question, asked: 'later' }));
	assert.ok(inboxKey(root, question).length <= 120);
	assert.deepEqual(pendingPosts({ questions: [question, { ...question, n: 2, to: 'colleague' }, { ...question, n: 3, inbox: posted }] }), [question]);
	assert.deepEqual(applyReply(pending, 'foreign', reply), pending);
	assert.deepEqual(applyReply(pending, 'm1', { ref: 'r0', text: '  ', sequence: 1 }), pending);
	const received = applyReply(pending, 'm1', reply);
	assert.equal(received.questions?.[0].inbox?.reply?.text, reply.text);
	assert.ok(openQuestionGate(received), 'receiving a reply must keep the gate closed');
	assert.equal(received.step, 'build');
	assert.equal(received.answered, undefined);
	assert.equal(received.revisions, undefined);
	assert.deepEqual(applyReply(received, 'm1', reply), received);
	const corrected = applyReply(received, 'm1', { ref: 'r2', text: 'later correction', sequence: 2 });
	assert.equal(corrected.questions?.[0].inbox?.reply?.text, 'later correction');
	assert.deepEqual(applyReply(corrected, 'm1', reply), corrected, 'a stale read cannot overwrite a correction');
	const closed = closeQuestion(received, 1, t, reply.text).state;
	assert.deepEqual(applyReply(closed, 'm1', reply), closed, 'a late reply cannot reopen an answered question');
	assert.match(questionLines(received)[0], /reply saved/);
	assert.match(inboxLines(received).join('\n'), /wf decide --q 1/);
	console.log('  ok   keys, routing, corrections, stale reads, durable display and authority');

	const dir = repo('round-one', { ...pending, questions: [question, { ...question, n: 2, to: 'colleague' }] });
	const fake = fakeInbox();
	await Promise.all([syncInbox(dir, fake.inbox), syncInbox(dir, fake.inbox)]);
	assert.equal(fake.sent.size, 1, 'concurrent posters share an idempotency key');
	assert.equal(readState(dir)?.questions?.[0].inbox?.ref, 'm1');
	assert.equal(readState(dir)?.questions?.[1].inbox, undefined);
	fake.replies.set('m1', reply);
	await syncInbox(dir, fake.inbox);
	await syncInbox(dir, fake.inbox);
	assert.equal(fake.sent.size, 1);
	assert.deepEqual(readState(dir)?.questions?.[0].inbox?.reply, reply);
	assert.equal(readState(dir)?.questions?.length, 2, 'sync leaves all questions open');
	assert.ok(!existsSync(join(dir, 'round/REVIEW.md')) && !existsSync(join(dir, 'round/AGREEMENT-REVIEW.md')));
	console.log('  ok   concurrent/repeated sync does not repost, close or approve');

	// A remote send succeeds but its caller dies before the ref is saved: retry obtains the same ref.
	const crashDir = repo('crash', { ...pending, questions: [question] });
	const crashFake = fakeInbox();
	let crash = true;
	const interrupted: QuestionInbox = { ...crashFake.inbox, post: async (o) => {
		const message = await crashFake.inbox.post(o);
		if (crash) { crash = false; throw new Error('interrupted after send'); }
		return message;
	} };
	const crashKey = inboxKey(crashDir, question);
	assert.deepEqual((await syncInbox(crashDir, interrupted)).failures, [{ n: 1, op: 'post', error: 'interrupted after send', outcome: 'unknown', code: null, where: `the thread "${crashKey}"` }], 'an error that does not say what became of the message may have posted');
	assert.equal(readState(crashDir)?.questions?.[0].inbox, undefined);
	assert.equal(readState(crashDir)?.questions?.[0].inbox_send?.outcome, 'unknown', 'the send in doubt is recorded');
	assert.throws(() => replaceableAsk(readState(crashDir)!, { to: 'user', text: question.text }, 1), /ended without an answer[^]*Retry it unchanged first/, 'a send in doubt is not replaced');
	assert.throws(() => withdrawQuestion(readState(crashDir)!, 1, null), /may be in the Inbox[^]*--even-if-sent/, 'nor withdrawn without saying so');
	await syncInbox(crashDir, interrupted);
	assert.equal(crashFake.sent.size, 1);
	assert.equal(readState(crashDir)?.questions?.[0].inbox?.ref, 'm1');
	assert.equal(readState(crashDir)?.questions?.[0].inbox_send, undefined, 'a send that settled leaves no record of doubt');
	// #266 re-review R1: a send lands and times out (unknown); the retry cannot reach the Inbox (not sent,
	// no code). The doubt stays: the failure says it may have reached the Inbox, and replace/withdraw refuse.
	const doubtDir = repo('doubt', { ...pending, questions: [question] });
	const doubtFake = fakeInbox();
	let doubtStep = 0;
	const doubtful: QuestionInbox = { ...doubtFake.inbox, post: async (o) => {
		doubtStep++;
		if (doubtStep === 1) { await doubtFake.inbox.post(o); throw new Error('timed out'); }
		if (doubtStep === 2) throw Object.assign(new Error('the Inbox could not start'), { sendOutcome: { outcome: 'not-sent', code: null } });
		if (doubtStep === 3) throw Object.assign(new Error('refused'), { sendOutcome: { outcome: 'not-sent', code: 'validation_error' } });
		return doubtFake.inbox.post(o);
	} };
	assert.equal(postOutcome((await syncInbox(doubtDir, doubtful)).failures[0]), 'unknown');
	const unreachable = (await syncInbox(doubtDir, doubtful)).failures[0];
	assert.equal(postOutcome(unreachable), 'unknown', 'an unreachable Inbox does not settle an earlier send in doubt');
	assert.match(inboxFailureLine(unreachable!), /may have reached the Inbox/);
	assert.equal(readState(doubtDir)?.questions?.[0].inbox_send?.outcome, 'unknown');
	assert.throws(() => withdrawQuestion(readState(doubtDir)!, 1, null), /may be in the Inbox[^]*--even-if-sent/, 'nor is it withdrawn plainly after the unreachable retry');
	assert.equal(postOutcome((await syncInbox(doubtDir, doubtful)).failures[0]), 'not-sent', 'a refusal with a code settles it');
	assert.equal(sendInDoubt(readState(doubtDir)!.questions![0]), null);
	// A plain first failure with no earlier doubt stays not-sent.
	const freshDir = repo('fresh-unreachable', { ...pending, questions: [question] });
	const never: QuestionInbox = { ...fakeInbox().inbox, post: async () => { throw Object.assign(new Error('the Inbox could not start'), { sendOutcome: { outcome: 'not-sent', code: null } }); } };
	assert.equal(postOutcome((await syncInbox(freshDir, never)).failures[0]), 'not-sent');
	// A process that died between the send and its outcome leaves the send with no outcome: in doubt too.
	const died = { ...question, inbox_message: { key: 'k', subject: 's', body: 'b' }, inbox_send: { at: t } };
	assert.match(sendInDoubt(died) ?? '', /in flight or its process died/);
	assert.equal(sendInDoubt({ ...died, inbox_send: { at: t, outcome: 'not-sent' } }), null, 'a definite refusal is not in doubt');
	assert.equal(withdrawQuestion({ questions: [died] }, 1, 'why', 'w', true).state.withdrawn?.[0].n, 1, '--even-if-sent withdraws a send in doubt');
	const updateDir = repo('update', { ...pending, questions: [{ ...question, inbox_message: {
		key: inboxKey(join(root, 'update'), question), subject: 'old subject', body: 'old template before wf updated',
	} }] });
	const updateFake = fakeInbox();
	await updateFake.inbox.post({ worktree: updateDir, ...readState(updateDir)!.questions![0].inbox_message! });
	await syncInbox(updateDir, updateFake.inbox);
	assert.equal(updateFake.sent.size, 1);
	assert.equal([...updateFake.sent.values()][0].body, 'old template before wf updated');
	assert.equal(readState(updateDir)?.questions?.[0].inbox?.ref, 'm1');
	console.log('  ok   crash and template changes across wf updates recover without reposting');

	// A person answers directly while post is in flight; its ref belongs to answered, not a new q.
	const raceDir = repo('race', { ...pending, questions: [question] });
	await syncInbox(raceDir, { post: async () => {
		writeState(raceDir, (s) => addQuestion(closeQuestion(s, 1, t, 'direct').state, { to: 'user', text: 'next' }, t));
		return posted;
	}, read: async () => { throw new Error('should not read the closed question'); } });
	assert.equal(readState(raceDir)?.answered?.[0].inbox?.ref, 'm1');
	assert.equal(readState(raceDir)?.questions?.[0].n, 2);
	assert.equal(readState(raceDir)?.questions?.[0].inbox, undefined);

	// Another command closes q while read is in flight; the stale reply cannot apply to the next q.
	const lateDir = repo('late');
	await syncInbox(lateDir, { post: async () => posted, read: async () => {
		writeState(lateDir, (s) => addQuestion(closeQuestion(s, 1, t, 'direct').state, { to: 'user', text: 'next' }, t));
		return reply;
	} });
	assert.equal(readState(lateDir)?.questions?.[0].inbox, undefined);
	assert.equal(readState(lateDir)?.answered?.[0].inbox?.reply, undefined);
	// #266 review, mutation H: a question corrected after the sync froze its envelope (another `wf ask --q 2`
	// while q1 is being posted) goes out as corrected, never as the frozen copy. And while q1's send is in
	// flight, it can be neither replaced nor withdrawn: the person may be getting it.
	const correctDir = repo('corrected-mid-sync', { ...pending, last_question: 0, questions: [] });
	writeState(correctDir, (s) => addAskedQuestion(s, correctDir, { to: 'user', text: 'A?' }, { body: 'a', thread: 'T' }, t).state);
	writeState(correctDir, (s) => addAskedQuestion(s, correctDir, { to: 'user', text: 'B?' }, { body: 'old b', thread: 'T' }, t).state);
	const correctPosts: string[] = [];
	await syncInbox(correctDir, { post: async (o) => {
		if (!correctPosts.length) {
			assert.throws(() => withdrawQuestion(readState(correctDir)!, 1, null), /in flight/, 'q1 in flight is not withdrawn');
			assert.throws(() => replaceableAsk(readState(correctDir)!, { to: 'user', text: 'A?' }, 1), /in flight/, 'q1 in flight is not replaced');
			writeState(correctDir, (s) => addAskedQuestion(s, correctDir, { to: 'user', text: 'B?' }, { body: 'new b', thread: 'T' }, t, 2).state);
		}
		correctPosts.push(o.body.split('\n')[0]);
		return { ref: `m${correctPosts.length}`, url: 'u' };
	}, read: async () => null });
	assert.deepEqual(correctPosts, ['a', 'new b'], 'q2 goes out as it is now, not as the sync froze it');
	console.log('  ok   concurrent direct answer and stale reply preserve question identity; a corrected envelope is posted as corrected');

	// Real dispatcher + wf decide own consumption, BLOCKED answer placement and explicit revision.
	const decisionDir = repo('decide', received);
	const fallback = cli(decisionDir, 'inbox');
	assert.equal(fallback.status, 0, fallback.stderr);
	assert.match(fallback.stdout, /unavailable/);
	assert.ok(openQuestionGate(readState(decisionDir)));
	const invalid = cli(decisionDir, 'inbox', '--unexpected');
	assert.equal(invalid.status, 2);
	const refusal = readFileSync(join(decisionDir, '.wf/events.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
	assert.equal(refusal.at(-1).kind, 'caller', 'bad inbox argv is not a round failure');
	const decision = cli(decisionDir, 'decide', '--q', '1', reply.text);
	assert.equal(decision.status, 0, decision.stderr);
	assert.equal(readState(decisionDir)?.answered?.[0].inbox?.reply?.ref, 'r1');
	assert.match(readFileSync(join(decisionDir, 'round/TICKET.md'), 'utf8'), /Keep the agreed behavior\./);
	assert.equal(readState(decisionDir)?.step, 'build');
	assert.equal(readState(decisionDir)?.revisions, undefined);
	const blockDir = repo('blocked', { ...received, questions: [{ ...received.questions![0], source: 'BLOCKED.md' }] });
	writeFileSync(join(blockDir, 'round/BLOCKED.md'), '# blocked\nQuestion: May this behavior change?\n');
	assert.equal(cli(blockDir, 'decide', '--q', '1', reply.text).status, 0);
	assert.match(readFileSync(join(blockDir, 'round/BLOCKED.md'), 'utf8'), /## Answer/);
	const reviseDir = repo('revise', received);
	assert.equal(cli(reviseDir, 'decide', '--revise', '--q', '1', 'Change the agreed behavior.').status, 0);
	assert.equal(readState(reviseDir)?.step, 'agree');
	assert.equal(readState(reviseDir)?.revisions?.length, 1);
	assert.ok(!existsSync(join(reviseDir, 'round/AGREEMENT-REVIEW.md')));
	const liveDir = repo('transport-cli', { ...pending, questions: [question] });
	const transportCli = (mode = '') => spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'cli', mode], { cwd: liveDir, encoding: 'utf8' });
	const sync = transportCli();
	assert.equal(sync.status, 0, sync.stderr);
	assert.match(sync.stdout, /reply to q1:/);
	assert.deepEqual(readState(liveDir)?.questions?.[0].inbox?.reply, reply);
	const next = transportCli('next');
	assert.equal(next.status, 0, next.stderr);
	assert.match(next.stdout, /wait user: q1/);
	assert.ok(openQuestionGate(readState(liveDir)), 'next cannot consume a saved reply');
	writeState(liveDir, (s) => addQuestion(s, { to: 'user', text: 'another question' }, t));
	const failed = transportCli('fail');
	assert.equal(failed.status, 2, failed.stderr);
	assert.match(failed.stderr, /transport unavailable/);
	assert.ok(openQuestionGate(readState(liveDir)));
	assert.deepEqual(readState(liveDir)?.questions?.[0].inbox?.reply, reply);
	const vanished = transportCli('reaped');
	assert.equal(vanished.status, 2);
	assert.match(vanished.stderr, /round disappeared/);
	assert.equal(readState(liveDir), null);
	console.log('  ok   CLI transport, failure/reap, next without network, fallback, decision and --revise');

	const otherDir = repo('round-two', { ...pending, questions: [question] });
	const otherFake = fakeInbox();
	await syncInbox(otherDir, otherFake.inbox);
	assert.notEqual([...fake.sent.keys()][0], [...otherFake.sent.keys()][0]);
	console.log('  ok   two live rounds with q1 use different transport identities');

	// ── the agent's own Inbox message: wf ask --body, wf inbox --reply-to (2026-11-29: in a T3 thread a
	// message the agent's own Inbox tool sent could not wake the finished subagent; through wf it can)
	assert.equal(questionPrompt('Context.\n\n:::question\nWhich queue?\n\n- [ ] A\n:::\n'), 'Which queue?');
	assert.equal(questionPrompt(':::question-text\r\n\r\nYour words?\r\n:::'), 'Your words?');
	assert.equal(questionPrompt(':::question-multi\nWhich ones?\n:::'), 'Which ones?');
	assert.equal(questionPrompt('No block here.\n:::questionnaire\nx\n:::'), null);
	assert.equal(threadNameGap('TEST — wf ask from subagent'), null);
	assert.ok(threadNameGap('') && threadNameGap('a\nb') && threadNameGap('k'.repeat(121)));
	const asked: Question = { n: 3, to: 'user', text: 'Which queue?', asked: t };
	const own = askEnvelope(root, asked, { body: ':::question\nWhich queue?\n:::\n', thread: 'TEST', attachments: ['/a.md'] });
	assert.equal(own.key, inboxKey(root, asked), 'the question keeps its own idempotency key');
	assert.equal(own.body, ':::question\nWhich queue?\n:::\n\nRound question q3: the round records your answer.');
	assert.equal(own.subject, 'q3: Which queue?');
	assert.deepEqual([own.thread, own.reply_to, own.attachments], ['TEST', undefined, ['/a.md']]);
	const replyEnvelope = askEnvelope(root, asked, { body: 'again?', replyTo: 'msg_7', subject: 'one\ntwo' });
	assert.deepEqual([replyEnvelope.thread, replyEnvelope.reply_to, replyEnvelope.subject, replyEnvelope.attachments], [undefined, 'msg_7', 'one', undefined]);
	assert.match(askEnvelope(root, asked, { thread: 'T' }).body, /^:::question-text\nWhich queue\?/, 'no body: the kit template in that thread');
	const first = addAskedQuestion(pending, root, { to: 'user', text: 'Which queue?' }, { body: 'b', thread: 'T' }, t);
	assert.equal(first.reused, false);
	assert.equal(first.question.n, 2);
	assert.equal(first.state.questions?.at(-1)?.inbox_message?.thread, 'T', 'the envelope is saved with the question, in one write');
	const retried = addAskedQuestion(first.state, root, { to: 'user', text: 'Which queue?' }, { body: 'b', thread: 'T' }, 'later');
	assert.ok(retried.reused && retried.question.n === 2 && retried.state === first.state, 'a retried ask reuses q2 and its key');
	assert.equal(sameAsk(first.state, root, { to: 'user', text: 'Which queue?' }, { body: 'other', thread: 'T' }), null);
	// The same words into another thread: while q2 was never sent, its message is replaced (the corrected
	// destination of a refused send); once sent, it is another question.
	const moved = addAskedQuestion(first.state, root, { to: 'user', text: 'Which queue?' }, { body: 'b', replyTo: 'msg_7' }, 'later');
	assert.ok(moved.replaced && !moved.reused && moved.question.n === 2 && moved.state.questions?.length === first.state.questions?.length, 'an unsent question is corrected, not doubled');
	assert.deepEqual([moved.question.inbox_message?.reply_to, moved.question.inbox_message?.thread, moved.question.inbox_message?.key, moved.question.asked], ['msg_7', undefined, first.question.inbox_message?.key, first.question.asked], 'same q, same key, new destination');
	const sentState = { ...first.state, questions: first.state.questions?.map((q) => (q.n === 2 ? { ...q, inbox: posted } : q)) };
	assert.equal(addAskedQuestion(sentState, root, { to: 'user', text: 'Which queue?' }, { body: 'b', thread: 'U' }, t).question.n, 3, 'a sent question in another thread is another question');
	assert.equal(addAskedQuestion(first.state, root, { to: 'user', text: 'Another queue?' }, { body: 'c' }, t).question.n, 3, 'other words are another question');
	const explicit = addAskedQuestion(first.state, root, { to: 'user', text: 'Which queue, really?' }, { body: 'c', thread: 'T' }, t, 2);
	assert.ok(explicit.replaced && explicit.question.n === 2 && explicit.question.text === 'Which queue, really?', '--q 2 replaces q2 with new words');
	assert.throws(() => addAskedQuestion(sentState, root, { to: 'user', text: 'x' }, { body: 'c' }, t, 2), /q2 was sent already/);
	assert.throws(() => replaceableAsk(first.state, { to: 'user', text: 'x' }, 9), /no open question q9/);
	assert.throws(() => replaceableAsk({ questions: [{ ...question, to: 'colleague' }] }, { to: 'user', text: 'x' }, 1), /q1 is to colleague/);
	assert.equal(replaceableAsk({ questions: [question] }, { to: 'user', text: question.text }), null, 'a plain question never frozen has no message to replace');
	// SF2 (#266 review): a question the round asked keeps its words, or `wf next` waits on BLOCKED.md forever.
	const blockedAsk: State = { questions: [{ ...question, source: 'BLOCKED.md', inbox_message: { key: 'k', subject: 's', body: 'b' } }] };
	assert.throws(() => replaceableAsk(blockedAsk, { to: 'user', text: 'Totally different?' }, 1), /q1 comes from BLOCKED\.md/, '--q on a BLOCKED.md question');
	assert.throws(() => replaceableAsk(blockedAsk, { to: 'user', text: question.text }), /q1 comes from BLOCKED\.md/, 'the same words with a body of the agent\'s own');
	assert.throws(() => replaceableAsk({ questions: [{ ...question, source: 'assessment:f1' }] }, { to: 'user', text: 'x' }, 1), /comes from assessment:f1/);
	// SF1: a definite refusal is corrected in place; the correction has not been sent, so no doubt is carried over.
	const refusedOnce: State = { ...first.state, questions: first.state.questions?.map((q) => (q.n === 2 ? { ...q, inbox_send: { at: t, outcome: 'not-sent' as const, code: 'validation_error' } } : q)) };
	const fixedOnce = addAskedQuestion(refusedOnce, root, { to: 'user', text: 'Which queue?' }, { body: 'fixed', thread: 'T' }, t, 2);
	assert.ok(fixedOnce.replaced && fixedOnce.question.inbox_send === undefined, 'a corrected question starts with no send record');
	const unknownOnce: State = { ...first.state, questions: first.state.questions?.map((q) => (q.n === 2 ? { ...q, inbox_send: { at: t, outcome: 'unknown' as const } } : q)) };
	assert.throws(() => addAskedQuestion(unknownOnce, root, { to: 'user', text: 'Which queue?' }, { body: 'fixed', thread: 'T' }, t), /ended without an answer/, 'the same words with another body after a timeout: not replaced');
	assert.ok(addAskedQuestion(unknownOnce, root, { to: 'user', text: 'Which queue?' }, { body: 'b', thread: 'T' }, t).reused, 'the same ask again is a retry of the same message');
	// Withdrawal: never a decision, only for a never-sent question the agent asked.
	const gone = withdrawQuestion(first.state, 2, 'asked by mistake', 'w');
	assert.deepEqual([gone.state.questions?.length, gone.state.withdrawn?.map((q) => [q.n, q.withdrawn, q.reason]), gone.state.answered, gone.state.decisions], [(first.state.questions?.length ?? 0) - 1, [[2, 'w', 'asked by mistake']], undefined, undefined]);
	assert.throws(() => withdrawQuestion(sentState, 2, null), /q2 was sent/);
	assert.throws(() => withdrawQuestion({ questions: [{ ...question, source: 'BLOCKED.md' }] }, 1, null), /comes from BLOCKED\.md/);
	assert.throws(() => withdrawQuestion(first.state, 9, null), /no open question q9/);
	assert.equal(replyToGap('msg_1'), null);
	assert.match(replyToGap('') ?? '', /--reply-to is empty/);
	assert.match(replyToGap('  ') ?? '', /--reply-to is empty/);
	assert.match(replyToGap('msg 1') ?? '', /not a message id/);
	// SF3 (#266 review): `--reply-to $ID --body -` with ID unset and unquoted.
	assert.match(replyToGap('--body') ?? '', /--reply-to got "--body", which is a flag: an unset variable/);
	assert.equal(flagValueGap('subject', '--- a rule, not a flag'), null);
	assert.match(flagValueGap('thread', '--') ?? '', /which is a flag/);
	// #266 re-review R2: free text that starts with -- is a value unless it is one of the command's own flags.
	const ownFlags = ['body', 'thread', 'reply-to', 'reason', 'note', 'default'];
	assert.equal(flagValueGap('reason', '--force was ignored', ownFlags), null);
	assert.equal(flagValueGap('note', '--no-verify was removed', ownFlags), null);
	assert.equal(flagValueGap('default', '--none of these', ownFlags), null);
	assert.match(flagValueGap('thread', '--body', ownFlags) ?? '', /which is a flag/);
	assert.match(flagValueGap('thread', '--body=x', ownFlags) ?? '', /which is a flag/);
	assert.match(flagValueGap('thread', '--', ownFlags) ?? '', /which is a flag/);
	assert.equal(parseArgs(['--default', '--none of these', 'q?'], ['default']).default, '--none of these');
	assert.throws(() => parseArgs(['--default', '--to', 'x'], ['default', 'to']), /--default got "--to", which is a flag/);
	const msgShape = (id: string) => (/^msg_[0-9A-Za-z]+$/.test(id) ? null : 'not msg_');
	assert.equal(replyToGap('msg_01ABC', msgShape), null);
	assert.equal(replyToGap('(msg_01ABC)', msgShape), 'not msg_', 'the transport\'s ownFlags id test is asked');
	// SF1: the failure line fits what became of the message, and carries the Inbox's code.
	const refusedLine = inboxFailureLine({ n: 4, op: 'post', error: 'the Inbox refused send_message: validation_error: x', outcome: 'not-sent', code: 'validation_error', where: 'the thread "T"' });
	assert.match(refusedLine, /q4 was not sent: the Inbox refused[^]*Nothing was posted \(refused: validation_error\)[^]*wf ask --q 4 --body[^]*wf ask --withdraw 4/);
	const unknownLine = inboxFailureLine({ n: 4, op: 'post', error: 'timed out', outcome: 'unknown', code: null, where: 'the thread "T"' });
	assert.match(unknownLine, /q4 may have reached the Inbox: timed out[^]*Retry it unchanged[^]*do not replace it[^]*the thread "T"/);
	assert.ok(!/wf ask --q 4 --body|wf ask --withdraw 4 "/.test(unknownLine), 'an unknown outcome is never told to replace or withdraw plainly');
	assert.match(unknownLine, /If retries keep failing[^]*wf ask --withdraw 4 --even-if-sent/, 'it names the way out when retries keep failing (#266 re-review R3)');
	const reusedLine = inboxFailureLine({ n: 4, op: 'post', error: 'idempotency_key_reused: x', outcome: 'key-used', code: 'idempotency_key_reused', where: 'the thread of message msg_9' });
	assert.match(reusedLine, /q4 is already in the Inbox under its key[^]*Do not replace it or ask it again[^]*the thread of message msg_9[^]*wf decide --q 4/);
	assert.ok(!/wf ask --q 4 --body/.test(reusedLine), 'a used key is never told to replace');
	assert.deepEqual(sendOutcomeOf(new Error('timeout')), { outcome: 'unknown', code: null });
	assert.deepEqual(sendOutcomeOf(Object.assign(new Error('r'), { sendOutcome: { outcome: 'not-sent', code: 'validation_error' } })), { outcome: 'not-sent', code: 'validation_error' });
	assert.deepEqual(sendOutcomeOf(Object.assign(new Error('r'), { sendOutcome: { outcome: 'sent?', code: null } })), { outcome: 'unknown', code: null }, 'an outcome it does not know is unknown');
	assert.equal(noteKey(root, 'msg_1', 'b'), noteKey(root, 'msg_1', 'b'));
	assert.notEqual(noteKey(root, 'msg_1', 'b'), noteKey(root, 'msg_2', 'b'));
	assert.notEqual(noteKey(root, 'msg_1', 'b'), noteKey(root, 'msg_1', 'c'));
	assert.notEqual(noteKey(root, 'msg_1', 'b'), noteKey(join(root, 'x'), 'msg_1', 'b'));
	assert.ok(noteKey(root, 'msg_1', 'b').length <= 120);
	assert.deepEqual(takeRepeated(['--attach', 'a', 'x', '--attach', 'b'], 'attach'), { values: ['a', 'b'], rest: ['x'] });
	assert.throws(() => takeRepeated(['--attach'], 'attach'), /needs a value/);
	assert.throws(() => takeRepeated(['--attach', '--body', '-'], 'attach'), /--attach got "--body", which is a flag/);
	assert.throws(() => parseInboxArgs(['--reply-to', '--body', '-']), /--reply-to got "--body", which is a flag/);
	assert.throws(() => parseInboxArgs(['--body', '--reply-to', 'msg_1']), /--body got "--reply-to"/);
	assert.throws(() => parseInboxArgs(['--reply-to', '(msg_1)', 'hi'], msgShape), /not msg_/);
	assert.deepEqual(parseInboxArgs([]), { sync: true });
	assert.deepEqual(parseInboxArgs(['--reply-to', 'msg_1', 'thanks', '--attach', 'f']), { sync: false, replyTo: 'msg_1', body: null, words: ['thanks'], attach: ['f'] });
	assert.throws(() => parseInboxArgs(['thanks']), /--reply-to <message id>.*wf ask --body/);
	assert.throws(() => parseInboxArgs(['--body', '-']), /--reply-to/);
	assert.throws(() => parseInboxArgs(['--thread', 'x']), /unknown flag --thread/);
	// 2026-11-29: an unset $REPLY_ID ran the plain sync; it is refused, with or without a message.
	assert.throws(() => parseInboxArgs(['--reply-to', '']), /--reply-to is empty/);
	assert.throws(() => parseInboxArgs(['--reply-to', ' ', '--body', '-']), /--reply-to is empty/);
	assert.throws(() => parseInboxArgs(['--reply-to', 'msg_1', '--body', 'f', 'words']), /give the message once/);
	assert.deepEqual(parseInboxArgs(['--reply-to', ' msg_1 ', 'ok']), { sync: false, replyTo: 'msg_1', body: null, words: ['ok'], attach: [] });
	assert.equal(inboxNextLine(pending, false), null, 'no transport: no Inbox line');
	assert.equal(inboxNextLine({ questions: [{ ...question, to: 'colleague' }] }, true), null, 'no user question: no Inbox line');
	assert.match(inboxNextLine(pending, true) ?? '', /wf review --done.*through wf, which records it: `wf ask --reply-to <message id>.*wf inbox --reply-to <message id>/);
	console.log('  ok   own envelopes: prompt, key, thread or reply_to, retry reuse, note keys, arguments, next line');

	// syncInbox sends a saved envelope as it is and says each notice once.
	const envDir = repo('envelope', { ...pending, last_question: 0, questions: [] });
	writeState(envDir, (s) => addAskedQuestion(s, envDir, { to: 'user', text: 'A?' }, { body: 'a', thread: 'T' }, t).state);
	writeState(envDir, (s) => addAskedQuestion(s, envDir, { to: 'user', text: 'B?' }, { body: 'b', replyTo: 'msg_1', attachments: ['/f'] }, t).state);
	const envPosts: Parameters<QuestionInbox['post']>[0][] = [];
	// A read that fails after the sends keeps their notice (#263 review N3: it was lost with the throw).
	const { notices, failures } = await syncInbox(envDir, { post: async (o) => { envPosts.push(o); return { ref: `m${envPosts.length}`, url: 'u', notice: 'sign in again' }; }, read: async () => { throw new Error('read timed out'); } });
	assert.deepEqual(envPosts.map((p) => [p.body.split('\n')[0], p.thread, p.reply_to, p.attachments]), [['a', 'T', undefined, undefined], ['b', undefined, 'msg_1', ['/f']]]);
	assert.deepEqual(notices, ['sign in again'], 'a notice is said once per sync, even when a later read fails');
	assert.deepEqual(failures.map((f) => [f.n, f.op]), [[1, 'read'], [2, 'read']], 'each read failure is its own; none stops the others');
	assert.deepEqual(readState(envDir)?.questions?.map((q) => q.inbox), [{ ref: 'm1', url: 'u' }, { ref: 'm2', url: 'u' }], 'the notice is not saved as part of the ref');
	// sendNote: posts once, records it, and a retry posts nothing.
	const noteFake = fakeInbox();
	const note = await sendNote(envDir, noteFake.inbox, { replyTo: 'msg_9', body: 'Recorded, thanks.' });
	const again = await sendNote(envDir, noteFake.inbox, { replyTo: 'msg_9', body: 'Recorded, thanks.' });
	assert.equal(noteFake.sent.size, 1);
	assert.ok(!note.replayed && again.replayed && again.ref === note.ref);
	assert.deepEqual(readState(envDir)?.inbox_notes?.map((n) => [n.reply_to, n.ref]), [['msg_9', note.ref]]);
	assert.equal(readState(envDir)?.questions?.length, 2, 'a note opens no question');
	console.log('  ok   saved envelopes sent as they are, notices once, notes idempotent and recorded');

	// The CLI: refusals before anything is recorded, a recorded question before any send.
	const askDir = repo('ask-cli', { ...pending, last_question: 0, questions: [] });
	const runCli = (mode: string, args: string[], input?: string) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'cli-run', mode, ...args], { cwd: askDir, encoding: 'utf8', input });
	const sentPosts = () => (existsSync(join(askDir, '.wf/posts.jsonl')) ? readFileSync(join(askDir, '.wf/posts.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
	const bodyFile = join(askDir, 'q.md');
	writeFileSync(bodyFile, 'This is a TEST.\n\n:::question\nDid the reply wake the child?\n\n- [ ] Yes\n- [ ] No\n:::\n');
	for (const [label, args] of [
		['--to colleague with --body', ['ask', '--to', 'colleague', '--body', bodyFile]],
		['--thread with --reply-to', ['ask', '--body', bodyFile, '--thread', 'T', '--reply-to', 'msg_1']],
		['a two-line thread name', ['ask', '--body', bodyFile, '--thread', 'a\nb']],
		['a missing attachment', ['ask', '--body', bodyFile, '--attach', join(askDir, 'missing.png')]],
		['a body with no question and no text', ['ask', '--body', join(askDir, 'base.txt')]],
		['a note without --reply-to', ['inbox', '--body', bodyFile]],
		['an unreadable --body file', ['ask', '--body', join(askDir, 'missing.md')]],
		['an unreadable note --body file', ['inbox', '--reply-to', 'r1', '--body', join(askDir, 'missing.md')]],
		// S2 (#263 review): an empty --reply-to is an unset variable, never a new thread or a plain sync.
		['an empty --reply-to on ask', ['ask', '--body', bodyFile, '--reply-to', '']],
		['a blank --reply-to on ask', ['ask', '--body', bodyFile, '--reply-to', '  ']],
		['an empty --reply-to on inbox', ['inbox', '--reply-to', '']],
		['an empty --reply-to on a note', ['inbox', '--reply-to', '', '--body', bodyFile]],
		['--default with --body', ['ask', '--body', bodyFile, '--default', 'Yes']],
		['--blocked with --body', ['ask', '--blocked', '--body', bodyFile]],
		['--body and words in a note', ['inbox', '--reply-to', 'r1', '--body', bodyFile, 'words']],
		['--q without a message', ['ask', '--q', '1', 'x']],
		['--q that is not a number', ['ask', '--q', 'one', '--body', bodyFile]],
		['--withdraw with another flag', ['ask', '--withdraw', '1', '--body', bodyFile]],
		['--withdraw that is not a number', ['ask', '--withdraw', 'x']],
		['--withdraw of no open question', ['ask', '--withdraw', '1']],
		['--even-if-sent without --withdraw', ['ask', '--even-if-sent', '--body', bodyFile]],
		// SF3 (#266 review): `--reply-to $ID --body -` with ID unset and unquoted; the next flag is no value.
		['ask --reply-to --body -', ['ask', '--reply-to', '--body', '-']],
		['ask --thread --body -', ['ask', '--thread', '--body', '-']],
		['inbox --reply-to --body -', ['inbox', '--reply-to', '--body', '-']],
		['ask --attach --body -', ['ask', '--attach', '--body', '-']],
	] as const) {
		const refused = runCli('ok', [...args]);
		assert.equal(refused.status, 2, `${label}: ${refused.stdout}${refused.stderr}`);
		if (/^(ask|inbox) --\w+(-to)? --body -$/.test(label)) assert.match(refused.stderr, /got "--body", which is a flag: an unset variable/, label);
		assert.equal(readState(askDir)?.questions?.length ?? 0, 0, `${label}: nothing recorded`);
		assert.equal(sentPosts().length, 0, `${label}: nothing sent`);
	}
	const failedAsk = runCli('fail', ['ask', '--body', bodyFile, '--thread', 'TEST', '--attach', bodyFile]);
	assert.equal(failedAsk.status, 2, failedAsk.stderr);
	assert.match(failedAsk.stderr, /q1 may have reached the Inbox: transport unavailable\n {2}Retry it unchanged/, 'an error that says nothing of the message is an unknown outcome');
	assert.equal(readState(askDir)?.questions?.[0].text, 'Did the reply wake the child?', 'a failed send leaves the question recorded, its text from the body');
	assert.equal(readState(askDir)?.questions?.[0].inbox, undefined);
	const sentAsk = runCli('notice', ['ask', '--body', '-', '--thread', 'TEST', '--attach', bodyFile], readFileSync(bodyFile, 'utf8'));
	assert.equal(sentAsk.status, 0, sentAsk.stderr);
	assert.match(sentAsk.stdout, /q1 → user: Did the reply wake the child\? \(already recorded/, 'the retry reuses q1');
	assert.equal(sentAsk.stderr.split('NOTICE').length - 1, 1, 'the notice is said once');
	assert.equal(readState(askDir)?.questions?.length, 1, 'a retry opens no second question');
	assert.deepEqual(sentPosts().map((p) => [p.thread, p.attachments, p.key === inboxKey(askDir, readState(askDir)!.questions![0])]), [['TEST', [bodyFile], true]]);
	assert.equal(readState(askDir)?.questions?.[0].inbox?.ref, 'm1');
	const again2 = runCli('ok', ['ask', '--body', bodyFile, '--thread', 'TEST', '--attach', bodyFile]);
	assert.equal(again2.status, 0, again2.stderr);
	assert.match(again2.stdout, /\(already recorded and sent: http:\/\/localhost\/#thread=m1\)/, 'a retry of a sent question says it was sent, not that it is sent again');
	assert.equal(sentPosts().length, 1, 'sent once, whatever the retries');
	const followUp = runCli('ok', ['ask', 'And the parent?', '--reply-to', 'r1', '--body', '-'], 'Did the parent get a completion too?');
	assert.equal(followUp.status, 0, followUp.stderr);
	assert.deepEqual([sentPosts()[1]?.reply_to, sentPosts()[1]?.thread, readState(askDir)?.questions?.[1].text], ['r1', undefined, 'And the parent?']);
	const noteCli = runCli('notice', ['inbox', '--reply-to', 'r1', 'Recorded', 'with', 'wf', 'decide.']);
	assert.equal(noteCli.status, 0, noteCli.stderr);
	assert.ok(!noteCli.stderr.includes('NOTICE'), 'a note expects no reply: no wake notice');
	assert.match(noteCli.stdout, /^sent in reply to r1: /);
	assert.equal(runCli('ok', ['inbox', '--reply-to', 'r1', 'Recorded', 'with', 'wf', 'decide.']).stdout.startsWith('already sent'), true);
	assert.deepEqual([sentPosts().length, sentPosts()[2]?.body, sentPosts()[2]?.reply_to], [3, 'Recorded with wf decide.', 'r1']);
	const noTransport = runCli('none', ['ask', '--body', bodyFile, '--thread', 'Other']);
	assert.equal(noTransport.status, 0, noTransport.stderr);
	assert.match(noTransport.stdout, /no Inbox here — ask it with the harness question tool/);
	assert.equal(readState(askDir)?.questions?.length, 3, 'without a transport the question is still recorded');
	const noTransportNote = runCli('none', ['inbox', '--reply-to', 'r1', 'unsent']);
	assert.equal(noTransportNote.status, 2, 'a note with no transport is not sent, and does not exit 0');
	assert.match(noTransportNote.stderr, /nothing was sent/);
	const nextCli = runCli('ok', ['next']);
	assert.match(nextCli.stdout, /^wait user: q1 [^\n]*\n[^]*\ninbox: `wf inbox`/m, nextCli.stdout);
	console.log('  ok   CLI: refusals record nothing, failed sends stay recorded, retries post once, notes, fallback, next line');

	// S1 (#263 review): a send the Inbox refuses no longer wedges the round's Inbox. Before: the frozen q1
	// failed every retry, a corrected ask opened q2, the sync posted q1 first and threw, and the only way out
	// was a fake `wf decide` that wrote a decision into the agreement.
	const wedgeDir = repo('refused', { ...pending, last_question: 0, questions: [] });
	const inboxCli = (args: string[], input?: string) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'cli-run', 'inbox', ...args], { cwd: wedgeDir, encoding: 'utf8', input });
	const wedgePosts = () => (existsSync(join(wedgeDir, '.wf/posts.jsonl')) ? readFileSync(join(wedgeDir, '.wf/posts.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
	const ticketBefore = readFileSync(join(wedgeDir, 'round/TICKET.md'), 'utf8');
	const malformed = ':::question\nShip it?\n\nMALFORMED\n:::\n';
	const wellFormed = ':::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::\n';
	// (1) a malformed body: refused, recorded unsent; (2) the same again: refused again, still one q.
	for (const attempt of [1, 2]) {
		const refusedAsk = inboxCli(['ask', '--body', '-', '--thread', 'S1'], malformed);
		assert.equal(refusedAsk.status, 2, `attempt ${attempt}: ${refusedAsk.stderr}`);
		assert.equal(refusedAsk.stderr.split('q1 was not sent').length - 1, 1, `attempt ${attempt}: reported once`);
		assert.match(refusedAsk.stderr, /q1 was not sent: [^\n]*validation_error[^]*Nothing was posted \(refused: validation_error\)[^]*wf ask --q 1 --body[^]*wf ask --withdraw 1/);
	}
	assert.deepEqual([readState(wedgeDir)?.questions?.length, readState(wedgeDir)?.questions?.[0].inbox, wedgePosts().length], [1, undefined, 0]);
	// (3) corrected, same words: q1's unsent message is replaced, sent once, under q1's own key.
	const correctedAsk = inboxCli(['ask', '--body', '-', '--thread', 'S1'], wellFormed);
	assert.equal(correctedAsk.status, 0, correctedAsk.stderr);
	assert.match(correctedAsk.stdout, /^q1 → user: Ship it\? \(replaces the unsent message of q1, same key\)/);
	assert.equal(readState(wedgeDir)?.questions?.length, 1, 'one open question, not q1 plus q2');
	assert.deepEqual(wedgePosts().map((p) => [p.key, p.thread, p.body.startsWith(wellFormed.trimEnd())]), [[inboxKey(wedgeDir, readState(wedgeDir)!.questions![0]), 'S1', true]], 'one message, the corrected one');
	assert.equal(readState(wedgeDir)?.questions?.[0].inbox?.ref, 'm1');
	// A thread name that is a message id, corrected by naming q2 with another destination and other words.
	const idThread = inboxCli(['ask', 'Which day?', '--body', '-', '--thread', 'msg_01ABC'], 'Which day works?');
	assert.equal(idThread.status, 2, idThread.stderr);
	assert.match(idThread.stderr, /q2 was not sent: the Inbox refused send_message: validation_error/);
	const namedFix = inboxCli(['ask', '--q', '2', 'Which day, this week?', '--body', '-', '--reply-to', 'm1'], 'Which day works this week?');
	assert.equal(namedFix.status, 0, namedFix.stderr);
	assert.deepEqual([readState(wedgeDir)?.questions?.map((q) => [q.n, q.text]), wedgePosts().at(-1)?.reply_to, wedgePosts().at(-1)?.thread, wedgePosts().length], [[[1, 'Ship it?'], [2, 'Which day, this week?']], 'm1', undefined, 2]);
	// A mistyped reply id stays unsent and reported, and never blocks a later question or the reads.
	const typo = inboxCli(['ask', 'Which env?', '--body', '-', '--reply-to', 'msg_typo'], 'Which env?');
	assert.equal(typo.status, 2, typo.stderr);
	const later = inboxCli(['ask', 'Which region?', '--body', '-', '--thread', 'S1-region'], 'Which region?');
	assert.equal(later.status, 0, `the later question went out, so wf ask succeeds: ${later.stderr}`);
	assert.equal(later.stderr.split('q3 was not sent').length - 1, 1, 'the stuck q3 is reported once');
	assert.deepEqual(readState(wedgeDir)?.questions?.map((q) => [q.n, Boolean(q.inbox)]), [[1, true], [2, true], [3, false], [4, true]], 'q4 went out past the refused q3');
	const syncStuck = inboxCli(['inbox']);
	assert.equal(syncStuck.status, 2, 'a plain sync with a stuck question says so in its exit code');
	assert.match(syncStuck.stdout, /q4: Which region\? · http/);
	// The clean exit: a withdrawal, recorded as such, never a decision.
	const withdrawn = inboxCli(['ask', '--withdraw', '3', 'mistyped the reply id']);
	assert.equal(withdrawn.status, 0, withdrawn.stderr);
	assert.match(withdrawn.stdout, /^q3 withdrawn: Which env\? \(mistyped the reply id\) · no decision recorded/);
	const afterWithdraw = readState(wedgeDir)!;
	assert.deepEqual([afterWithdraw.questions?.map((q) => q.n), afterWithdraw.withdrawn?.map((q) => [q.n, q.reason]), afterWithdraw.answered ?? [], afterWithdraw.decisions], [[1, 2, 4], [[3, 'mistyped the reply id']], [], undefined]);
	assert.equal(readFileSync(join(wedgeDir, 'round/TICKET.md'), 'utf8'), ticketBefore, 'nothing reached the agreement');
	const refusedWithdraw = inboxCli(['ask', '--withdraw', '1']);
	assert.equal(refusedWithdraw.status, 2, 'a sent question is not withdrawn');
	assert.match(refusedWithdraw.stderr, /q1 was sent/);
	const syncClean = inboxCli(['inbox']);
	assert.equal(syncClean.status, 0, syncClean.stderr);
	assert.equal(wedgePosts().length, 3, 'three messages in all: q1, q2 and q4, each once');
	// The Inbox took the message, then wf died before saving its ref: the send stays in doubt, so a corrected
	// ask is refused before it overwrites the message under that key, and a plain retry finds the ref.
	const lostRef = inboxCli(['ask', 'Which team?', '--body', '-', '--thread', 'S1-team'], 'Which team?');
	assert.equal(lostRef.status, 0, lostRef.stderr);
	writeState(wedgeDir, (s) => ({ questions: s.questions?.map((q) => (q.n === 5 ? { ...q, inbox: undefined, inbox_send: { at: t } } : q)) }));
	const overLost = inboxCli(['ask', 'Which team?', '--body', '-', '--thread', 'S1-team'], 'Which team, again?');
	assert.equal(overLost.status, 2);
	assert.match(overLost.stderr, /q5's send at [^\n]* is in flight or its process died[^]*Retry it unchanged first/);
	assert.equal(wedgePosts().length, 4, 'not posted twice');
	const healed = inboxCli(['inbox']);
	assert.equal(healed.status, 0, healed.stderr);
	assert.deepEqual([readState(wedgeDir)?.questions?.find((q) => q.n === 5)?.inbox?.ref, wedgePosts().length], ['m4', 4], 'the retry answers with the message that landed');
	// A key that already holds other content (an older wf replaced a message that had landed): said as such,
	// with where the message is, never "correct it"; withdrawn only on purpose.
	writeState(wedgeDir, (s) => ({ questions: s.questions?.map((q) => (q.n === 5 ? { ...q, inbox: undefined, inbox_send: undefined, inbox_message: { ...q.inbox_message!, body: 'Which team, again?' } } : q)) }));
	const keyUsed = inboxCli(['inbox']);
	assert.equal(keyUsed.status, 2);
	assert.match(keyUsed.stderr, /q5 is already in the Inbox under its key: [^\n]*idempotency_key_reused[^]*Do not replace it or ask it again[^]*the thread "S1-team"[^]*wf decide --q 5/);
	assert.ok(!/wf ask --q 5 --body/.test(keyUsed.stderr), keyUsed.stderr);
	assert.equal(readState(wedgeDir)?.questions?.find((q) => q.n === 5)?.inbox_send?.code, 'idempotency_key_reused', 'the Inbox\'s code is kept with the send');
	const keyUsedFix = inboxCli(['ask', '--q', '5', '--body', '-', '--thread', 'S1-team'], 'Which team, really?');
	assert.equal(keyUsedFix.status, 2, 'a used key is not replaced');
	assert.match(keyUsedFix.stderr, /q5's key already holds an earlier message/);
	assert.equal(inboxCli(['ask', '--withdraw', '5']).status, 2, 'nor withdrawn without saying so');
	const withdrawnAnyway = inboxCli(['ask', '--withdraw', '5', '--even-if-sent', 'the person has the earlier one']);
	assert.equal(withdrawnAnyway.status, 0, withdrawnAnyway.stderr);
	assert.equal(wedgePosts().length, 4, 'nothing posted twice');
	console.log('  ok   S1: a refused send is corrected in place (same q, same key), never blocks the others, and is withdrawn without a decision');

	// SF1 (#266 review): the post lands and the call times out (the adapter's 30 s deadline). Before: "correct it
	// with --q or withdraw it", which left the key holding the old message (refused for good) or the person
	// holding a question wf had closed.
	const landsDir = repo('lands', { ...pending, last_question: 0, questions: [] });
	const landsCli = (args: string[], input?: string) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'cli-run', 'lands', ...args], { cwd: landsDir, encoding: 'utf8', input });
	const landsPosts = () => readFileSync(join(landsDir, '.wf/posts.jsonl'), 'utf8').split('\n').filter(Boolean);
	const landed = landsCli(['ask', '--body', '-', '--thread', 'SF1'], wellFormed);
	assert.equal(landed.status, 2, landed.stderr);
	assert.match(landed.stderr, /q1 may have reached the Inbox: send_message: no answer[^]*Retry it unchanged[^]*the thread "SF1"/);
	assert.ok(!/wf ask --q 1 --body|wf ask --withdraw 1 "/.test(landed.stderr), `no replace or withdraw advice: ${landed.stderr}`);
	const landedFix = landsCli(['ask', '--q', '1', '--body', '-', '--thread', 'SF1'], ':::question\nShip it?\n\n- [ ] Yes, today\n:::\n');
	assert.equal(landedFix.status, 2, 'a send in doubt is not replaced');
	assert.match(landedFix.stderr, /ended without an answer[^]*Retry it unchanged first/);
	const landedWithdraw = landsCli(['ask', '--withdraw', '1', 'timed out']);
	assert.equal(landedWithdraw.status, 2, 'a send in doubt is not withdrawn');
	assert.match(landedWithdraw.stderr, /may be in the Inbox[^]*--even-if-sent/);
	assert.equal(readState(landsDir)?.withdrawn, undefined);
	const landedRetry = landsCli(['inbox']);
	assert.equal(landedRetry.status, 0, landedRetry.stderr);
	assert.deepEqual([readState(landsDir)?.questions?.[0].inbox?.ref, readState(landsDir)?.questions?.[0].inbox_send, landsPosts().length], ['m1', undefined, 1], 'the plain retry heals it: one message, its ref saved');
	console.log('  ok   SF1: a send whose outcome is unknown is retried unchanged, not replaced or withdrawn; a used key says where the message is');

	// SF2 (#266 review): `wf ask --q` on BLOCKED.md's question would change the words `wf next` matches.
	const sourcedDir = repo('sourced', { ...pending, last_question: 1, questions: [{ ...question, n: 1, text: 'Which DB?', source: 'BLOCKED.md' }] });
	const sourcedCli = (args: string[], input?: string) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'cli-run', 'ok', ...args], { cwd: sourcedDir, encoding: 'utf8', input });
	const overBlocked = sourcedCli(['ask', '--q', '1', 'Totally different?', '--body', '-', '--thread', 'T'], 'Totally different?');
	assert.equal(overBlocked.status, 2, overBlocked.stderr);
	assert.match(overBlocked.stderr, /q1 comes from BLOCKED\.md/);
	assert.deepEqual([readState(sourcedDir)?.questions?.map((q) => q.text), existsSync(join(sourcedDir, '.wf/posts.jsonl'))], [['Which DB?'], false]);
	console.log('  ok   SF2: a question the round asked is never replaced');
	console.log('\nall arms green');
} finally {
	rmSync(root, { recursive: true, force: true });
}
