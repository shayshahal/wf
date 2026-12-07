// t1-inbox-e2e.ts — node env/experiments/t1-inbox-e2e.ts: T1 through a real, throwaway Plannotator Inbox.
// Manual, not a selfcheck: it runs the installed plannotator binary. The kit's commands (`wf agree`,
// `wf inbox`, `wf next`) run with this env's Inbox adapter plugged in, in a temp git round; the person's
// answers are posted to the throwaway Inbox the way its window posts them (POST /api/inbox/messages/<id>/
// reply). Flow: T1 sent → the material changes → T1 sent again, superseding the first card in its thread →
// the person approves → `wf inbox` records it → `wf next` builds. At the end the throwaway Inbox is stopped.
//
// Isolation (AGENTS.md): PLANNOTATOR_INBOX_CONNECT=0 and PLANNOTATOR_DATA_DIR in a temp dir, so nothing
// reaches the person's Inbox or the machine's agent configs. PLANNOTATOR_TEST_INBOX_ON=1 counts the scratch
// Inbox as turned on (plannotator 0.29.22 packages/shared/inbox/turned-on.ts). No T3 thread or session tag
// is passed, so no reply can wake a real session.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WF_ROOT } from '../../src/paths.ts';
import { agreementSha } from '../../src/round/agreement.ts';
import type { State } from '../../src/round/state.ts';
import { agreementApprovalBinding } from '../../src/gates/review-format.ts';
import { plannotatorBin } from '../adapters/plannotator.ts';

const root = mkdtempSync(join(tmpdir(), 'wf-t1-e2e-'));
const env: NodeJS.ProcessEnv = { ...process.env, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_TEST_INBOX_ON: '1' };
for (const key of ['T3CODE_THREAD_ID', 'PLANNOTATOR_SESSION_TAG', 'WF_NO_OPEN', 'PI_SESSION_ID', 'CLAUDE_SESSION_ID']) delete env[key];
const bin = plannotatorBin();
assert.ok(bin, 'plannotator is not installed');

// One tools/call on the throwaway Inbox's stdio MCP, for what the window would show the person.
function mcp(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		const child = spawn(bin!, ['inbox', 'mcp'], { env, stdio: ['pipe', 'pipe', 'ignore'] });
		let buffer = '';
		const send = (m: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
		child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
			buffer += chunk;
			for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
				const m = JSON.parse(buffer.slice(0, i));
				buffer = buffer.slice(i + 1);
				if (m.id === 1) {
					send({ method: 'notifications/initialized' });
					send({ id: 2, method: 'tools/call', params: { name: tool, arguments: args } });
				} else if (m.id === 2) {
					child.stdin.end();
					if (m.error || m.result?.isError) reject(new Error(JSON.stringify(m.error ?? m.result)));
					else resolve(m.result.structuredContent);
				}
			}
		});
		send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'wf-e2e', version: '1' } } });
	});
}

type ThreadQuestion = { key: string; prompt: string; state: string; revision?: number; answer: unknown };
async function questionOf(repo: string, messageId: string): Promise<ThreadQuestion> {
	const read = await mcp('read_thread', { message_id: messageId, format: 'full', project_path: repo }) as { thread: { messages: { id: string; questions?: ThreadQuestion[] }[] } };
	return read.thread.messages.find((m) => m.id === messageId)!.questions![0];
}

// The person picks a choice on the card and sends, as the Inbox window does.
async function personAnswers(origin: string, repo: string, messageId: string, choice: string, words: string) {
	const q = await questionOf(repo, messageId);
	const res = await fetch(`${origin}/api/inbox/messages/${messageId}/reply`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ idempotency_key: `e2e-${messageId}`, words, questions: [{ key: q.key, revision: q.revision ?? 0, answer: { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: [choice] } }] }),
	});
	assert.equal(res.status, 200, await res.text());
}

const repo = join(root, 'repo');
mkdirSync(repo);
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8' });
git('init', '-q', '-b', 'main');
git('commit', '--allow-empty', '-qm', 'base');
git('checkout', '-qb', 'fix/e2e');
const folder = 'bug-reports/e2e';
mkdirSync(join(repo, folder), { recursive: true });
mkdirSync(join(repo, '.wf'), { recursive: true });
writeFileSync(join(repo, '.wf/state.json'), JSON.stringify({ wf_version: 3, round: 'fix/e2e', base: 'main', class: 'B', step: 'agree', folder }));
const agreement = join(repo, folder, 'AGREEMENT.md');
const review = join(repo, folder, 'AGREEMENT-REVIEW.md');
const text = (behavior: string) => `# e2e\n## Observed\n- measured at a.txt:1\n## Agreed\n- Behavior: ${behavior}\n- **Not asked for.** none — the ticket names it\n- **T2 walk.** none — command-only fixture\n## Verification\n| # | case | files | check |\n|---|---|---|---|\n| 1 | behavior | a.txt | manual: check behavior |\n`;
writeFileSync(agreement, text('two columns'));

const url = (file: string) => JSON.stringify(pathToFileURL(join(WF_ROOT, file)).href);
function wf(call: string, expect = 0): string {
	const code = `import { plug } from ${url('src/seams.ts')};
import { questionInbox } from ${url('env/adapters/plannotator-inbox.ts')};
plug({ inbox: questionInbox });
${call}`;
	const out = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: repo, encoding: 'utf8', env });
	const said = `${out.stdout}${out.stderr}`;
	console.log(said.replace(/^/gm, '  | '));
	assert.equal(out.status, expect, said);
	return said;
}
const agree = () => wf(`const { runAgree } = await import(${url('src/gates/agree.ts')}); await runAgree(['fix/e2e']);`);
const inbox = () => wf(`const { runInbox } = await import(${url('src/round/inbox.ts')}); await runInbox([]);`);
const next = () => wf(`const { runNext } = await import(${url('src/round/next.ts')}); await runNext();`);
const state = (): State => JSON.parse(readFileSync(join(repo, '.wf/state.json'), 'utf8'));

try {
	console.log('1. wf next before T1 is sent');
	assert.match(next(), /T1 on AGREEMENT\.md is not sent to the person yet/);

	console.log('2. wf agree sends T1');
	agree();
	const first = state().questions![0];
	assert.ok(first.inbox, 'T1 was not sent');
	const origin = new URL(first.inbox.url).origin;
	const firstCard = await questionOf(repo, first.inbox.ref);
	assert.equal(firstCard.state, 'open');
	const firstMessage = await mcp('read_thread', { message_id: first.inbox.ref, format: 'full', project_path: repo }) as { thread: { thread_name: string; messages: { id: string; attachments?: { name: string }[] }[] } };
	assert.equal(firstMessage.thread.thread_name, 'wf agree fix/e2e');
	assert.deepEqual(firstMessage.thread.messages[0].attachments?.map((a) => a.name), ['AGREEMENT-T1.md'], 'the agreed material is attached');

	console.log('3. wf next while T1 waits');
	assert.match(next(), /T1 on the agreement is in the person's Inbox \(q1/);

	console.log('3b. probe: wf agree --verdict while the card waits is refused');
	const sha1 = agreementSha(repo, 'B', folder)!;
	const reviewBefore = readFileSync(review, 'utf8');
	assert.match(wf(`const { runAgree } = await import(${url('src/gates/agree.ts')}); await runAgree(${JSON.stringify(['fix/e2e', '--verdict', 'approved', '--sha', sha1, '--note', 'agent says yes'])});`, 2), /have not answered/);
	assert.equal(readFileSync(review, 'utf8'), reviewBefore);
	assert.equal((await questionOf(repo, first.inbox.ref)).state, 'open', 'the card still waits on the person');

	console.log('4. the agreed material changes; wf agree sends T1 again and closes the first card');
	writeFileSync(agreement, text('one column'));
	agree();
	const second = state().questions![0];
	assert.ok(second.inbox && second.n === 2, JSON.stringify(state().questions));
	const closed = await questionOf(repo, first.inbox.ref);
	assert.notEqual(closed.state, 'open', `the first card is still open: ${JSON.stringify(closed)}`);
	const thread = await mcp('read_thread', { message_id: second.inbox.ref, format: 'full', project_path: repo }) as { thread: { thread_id: string } };
	assert.equal(thread.thread.thread_id, first.inbox.ref, 'the second T1 is in the first one\'s thread');

	console.log('5. the person approves in the Inbox; wf inbox records it');
	await personAnswers(origin, repo, second.inbox.ref, 'Approve', 'One column is right.');
	assert.match(inbox(), /T1 \(q2\): the person's Inbox reply is recorded as approved/);
	const sha = agreementSha(repo, 'B', folder);
	assert.deepEqual(agreementApprovalBinding(readFileSync(review, 'utf8')), { verdict: 'approved', agreementSha: sha });
	assert.match(readFileSync(review, 'utf8'), /^> One column is right\.$/m);

	console.log('6. wf next advances to build');
	assert.match(next(), /^work build:/m);
	assert.equal(state().step, 'build');

	console.log('7. probe: wf agree again after the approval sends nothing');
	const count = async () => ((await mcp('read_thread', { message_id: second.inbox!.ref, format: 'full', project_path: repo })) as { thread: { messages: unknown[] } }).thread.messages.length;
	const before = await count();
	assert.match(agree(), /T1 is approved for this agreed material .*nothing sent/);
	assert.equal(await count(), before, 'no new message in the thread');
	assert.equal(state().step, 'build');
	console.log('8. a reply that picks neither choice; --verdict records the ruling and closes the card');
	writeFileSync(agreement, text('one column, a footer'));
	agree();
	const third = state().questions![0];
	assert.ok(third.inbox && third.n === 3, JSON.stringify(state().questions));
	const res = await fetch(`${origin}/api/inbox/messages/${third.inbox.ref}/reply`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idempotency_key: 'e2e-words', words: 'Which footer?', questions: [] }) });
	assert.equal(res.status, 200, await res.text());
	assert.match(next(), /replied to T1 \(q3\) without picking/);
	const sha3 = agreementSha(repo, 'B', folder)!;
	assert.match(wf(`const { runAgree } = await import(${url('src/gates/agree.ts')}); await runAgree(${JSON.stringify(['fix/e2e', '--verdict', 'approved', '--sha', sha3, '--note', 'Shay in the chat: the ticket footer, approved'])});`), /closed T1's card/);
	assert.notEqual((await questionOf(repo, third.inbox.ref)).state, 'open', 'the card no longer waits on the person');
	assert.deepEqual(state().questions, []);
	assert.deepEqual(agreementApprovalBinding(readFileSync(review, 'utf8')), { verdict: 'approved', agreementSha: sha3 });
	console.log('\nT1 inbox e2e: green');
} finally {
	const stop = spawnSync(bin, ['inbox', 'stop'], { env, encoding: 'utf8' });
	console.log(`throwaway Inbox stopped (exit ${stop.status}); data left in ${root}`);
}
