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
import { addAskedQuestion, addQuestion, closeQuestion, openQuestionGate, questionLines } from './ask.ts';
import { applyReply, askEnvelope, inboxKey, inboxLines, inboxNextLine, noteKey, parseInboxArgs, pendingPosts, questionPrompt, sameAsk, sendNote, syncInbox, takeRepeated, threadNameGap } from './inbox.ts';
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
// Modes: ok, notice (a send that could not promise the wake), fail, none (no transport configured).
if (process.argv[2] === 'cli-run') {
	const { run } = await import('../run.ts');
	const mode = process.argv[3];
	const log = join(process.cwd(), '.wf/posts.jsonl');
	const posts = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { key: string; ref: string }) : []);
	const inbox: QuestionInbox = {
		post: async (o) => {
			if (mode === 'fail') throw new Error('transport unavailable');
			const known = posts().find((p) => p.key === o.key);
			const ref = known?.ref ?? `m${posts().length + 1}`;
			if (!known) appendFileSync(log, `${JSON.stringify({ ...o, ref })}\n`);
			return { ref, url: `http://localhost/#thread=${ref}`, ...(mode === 'notice' ? { notice: 'NOTICE: sign in to T3 again' } : {}) };
		},
		read: async () => null,
	};
	await run(process.argv.slice(4), mode === 'none' ? { inbox: null } : { inbox });
	process.exit(process.exitCode ?? 0);
}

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
	await assert.rejects(syncInbox(crashDir, interrupted), /interrupted after send/);
	assert.equal(readState(crashDir)?.questions?.[0].inbox, undefined);
	await syncInbox(crashDir, interrupted);
	assert.equal(crashFake.sent.size, 1);
	assert.equal(readState(crashDir)?.questions?.[0].inbox?.ref, 'm1');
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
	console.log('  ok   concurrent direct answer and stale reply preserve question identity');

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
	assert.equal(addAskedQuestion(first.state, root, { to: 'user', text: 'Which queue?' }, { body: 'b', thread: 'U' }, t).question.n, 3, 'another thread is another question');
	assert.equal(noteKey(root, 'msg_1', 'b'), noteKey(root, 'msg_1', 'b'));
	assert.notEqual(noteKey(root, 'msg_1', 'b'), noteKey(root, 'msg_2', 'b'));
	assert.notEqual(noteKey(root, 'msg_1', 'b'), noteKey(root, 'msg_1', 'c'));
	assert.notEqual(noteKey(root, 'msg_1', 'b'), noteKey(join(root, 'x'), 'msg_1', 'b'));
	assert.ok(noteKey(root, 'msg_1', 'b').length <= 120);
	assert.deepEqual(takeRepeated(['--attach', 'a', 'x', '--attach', 'b'], 'attach'), { values: ['a', 'b'], rest: ['x'] });
	assert.throws(() => takeRepeated(['--attach'], 'attach'), /needs a value/);
	assert.deepEqual(parseInboxArgs([]), { sync: true });
	assert.deepEqual(parseInboxArgs(['--reply-to', 'msg_1', 'thanks', '--attach', 'f']), { sync: false, replyTo: 'msg_1', body: null, words: ['thanks'], attach: ['f'] });
	assert.throws(() => parseInboxArgs(['thanks']), /--reply-to <message id>.*wf ask --body/);
	assert.throws(() => parseInboxArgs(['--body', '-']), /--reply-to/);
	assert.throws(() => parseInboxArgs(['--thread', 'x']), /unknown flag --thread/);
	assert.equal(inboxNextLine(pending, false), null, 'no transport: no Inbox line');
	assert.equal(inboxNextLine({ questions: [{ ...question, to: 'colleague' }] }, true), null, 'no user question: no Inbox line');
	assert.match(inboxNextLine(pending, true) ?? '', /wf ask --reply-to <message id>.*wf inbox --reply-to <message id>.*never with the harness's own Inbox tool/);
	console.log('  ok   own envelopes: prompt, key, thread or reply_to, retry reuse, note keys, arguments, next line');

	// syncInbox sends a saved envelope as it is and says each notice once.
	const envDir = repo('envelope', { ...pending, last_question: 0, questions: [] });
	writeState(envDir, (s) => addAskedQuestion(s, envDir, { to: 'user', text: 'A?' }, { body: 'a', thread: 'T' }, t).state);
	writeState(envDir, (s) => addAskedQuestion(s, envDir, { to: 'user', text: 'B?' }, { body: 'b', replyTo: 'msg_1', attachments: ['/f'] }, t).state);
	const envPosts: Parameters<QuestionInbox['post']>[0][] = [];
	const notices = await syncInbox(envDir, { post: async (o) => { envPosts.push(o); return { ref: `m${envPosts.length}`, url: 'u', notice: 'sign in again' }; }, read: async () => null });
	assert.deepEqual(envPosts.map((p) => [p.body.split('\n')[0], p.thread, p.reply_to, p.attachments]), [['a', 'T', undefined, undefined], ['b', undefined, 'msg_1', ['/f']]]);
	assert.deepEqual(notices, ['sign in again'], 'a notice is said once per sync');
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
	] as const) {
		const refused = runCli('ok', [...args]);
		assert.equal(refused.status, 2, `${label}: ${refused.stdout}${refused.stderr}`);
		assert.equal(readState(askDir)?.questions?.length ?? 0, 0, `${label}: nothing recorded`);
		assert.equal(sentPosts().length, 0, `${label}: nothing sent`);
	}
	const failedAsk = runCli('fail', ['ask', '--body', bodyFile, '--thread', 'TEST', '--attach', bodyFile]);
	assert.equal(failedAsk.status, 2, failedAsk.stderr);
	assert.match(failedAsk.stderr, /transport unavailable.*questions remain recorded/);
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
	assert.equal(sentPosts().length, 1, 'sent once, whatever the retries');
	const followUp = runCli('ok', ['ask', 'And the parent?', '--reply-to', 'r1', '--body', '-'], 'Did the parent get a completion too?');
	assert.equal(followUp.status, 0, followUp.stderr);
	assert.deepEqual([sentPosts()[1]?.reply_to, sentPosts()[1]?.thread, readState(askDir)?.questions?.[1].text], ['r1', undefined, 'And the parent?']);
	const noteCli = runCli('ok', ['inbox', '--reply-to', 'r1', 'Recorded', 'with', 'wf', 'decide.']);
	assert.equal(noteCli.status, 0, noteCli.stderr);
	assert.match(noteCli.stdout, /^sent in reply to r1: /);
	assert.equal(runCli('ok', ['inbox', '--reply-to', 'r1', 'Recorded', 'with', 'wf', 'decide.']).stdout.startsWith('already sent'), true);
	assert.deepEqual([sentPosts().length, sentPosts()[2]?.body, sentPosts()[2]?.reply_to], [3, 'Recorded with wf decide.', 'r1']);
	const noTransport = runCli('none', ['ask', '--body', bodyFile, '--thread', 'Other']);
	assert.equal(noTransport.status, 0, noTransport.stderr);
	assert.match(noTransport.stdout, /no Inbox here — ask it with the harness question tool/);
	assert.equal(readState(askDir)?.questions?.length, 3, 'without a transport the question is still recorded');
	const nextCli = runCli('ok', ['next']);
	assert.match(nextCli.stdout, /^wait user: q1 [^\n]*\n[^]*\ninbox: `wf inbox`/m, nextCli.stdout);
	console.log('  ok   CLI: refusals record nothing, failed sends stay recorded, retries post once, notes, fallback, next line');
	console.log('\nall arms green');
} finally {
	rmSync(root, { recursive: true, force: true });
}
