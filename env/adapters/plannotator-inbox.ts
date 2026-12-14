// Plannotator Inbox adapter: the kit's QuestionInbox (seams.ts) over `plannotator inbox mcp`, the
// stdio MCP server of Plannotator's shared Inbox. One short-lived process per call: initialize,
// notifications/initialized, one tools/call, then the process is ended and reaped. Stdout is the
// protocol and nothing else (newline-delimited JSON-RPC): this module never writes to wf's own
// stdout or stderr, a server's stderr is kept (last 2 KB) only to say why a call failed.
//
// The Inbox is shared, so the data dir is whatever the user configured: unlike the review adapter
// (plannotator.ts), this one never sets PLANNOTATOR_DATA_DIR. The stdio server takes its identity
// (agent_session, agent_host) from the Pi or Claude session it runs inside, or from the T3 Code thread when
// there is one (inboxSessionEnv names it); nothing is faked here.
//
// Upstream contract read from backnotprop/plannotator main (2026-10-12):
//   packages/server/inbox-mcp.ts, packages/core/inbox-types.ts, packages/shared/inbox/store.ts.
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { InboxReviewVerdict, InboxSendOutcome, QuestionInbox, ReviewInbox } from '../../src/seams.ts';
import type { QuestionAnswer, QuestionReply } from '../../src/round/state.ts';
import { isPlannotatorPresent, plannotatorBin } from './plannotator.ts';

/** Why a call failed, as a tag a caller can branch on without matching message text. */
export type InboxErrorReason =
	| 'unavailable' // Plannotator is disabled or not installed: nothing was started
	| 'invalid-key' // the question key cannot be a thread name: nothing was started
	| 'start-failed' // the process could not be started
	| 'timeout' // no answer within the deadline; the process was killed
	| 'exited' // the process ended before it answered
	| 'protocol' // the server said something that is not the MCP it should speak
	| 'refused' // a tool call the Inbox refused (`<code>: <message>`)
	| 'unexpected-reply'; // the Inbox answered, but not with what this adapter relies on

/** A failed Inbox call. Every message starts "wf inbox:" so a log line leads back here. */
export class InboxError extends Error {
	readonly _tag = 'InboxError' as const;
	readonly reason: InboxErrorReason;
	/** The Inbox's own refusal code (`validation_error`, `idempotency_key_reused`, ...), when reason is 'refused'. */
	readonly code: string | null;
	/** Whether the tool call itself went out: a call that died during the handshake never reached the tool. */
	readonly toolCalled: boolean;
	constructor(reason: InboxErrorReason, message: string, code: string | null = null, options: { cause?: unknown; toolCalled?: boolean } = {}) {
		super(`wf inbox: ${message}`, { cause: options.cause });
		this.name = 'InboxError';
		this.reason = reason;
		this.code = code;
		this.toolCalled = options.toolCalled ?? true;
	}

	/**
	 * What became of a send (seams.ts InboxSendOutcome), or undefined when it may have landed. A refusal posts
	 * nothing and leaves the key unused, except `idempotency_key_reused`: the key already holds an earlier
	 * message, with other content (measured on 0.29.7, 2026-11-29). A timeout, an exit or an unreadable answer
	 * after the tool call went out may follow a post the Inbox took (#266 review SF1).
	 */
	get sendOutcome(): InboxSendOutcome | undefined {
		if (this.reason === 'refused') return { outcome: this.code === 'idempotency_key_reused' ? 'key-used' : 'not-sent', code: this.code };
		if (this.reason === 'unavailable' || this.reason === 'invalid-key' || this.reason === 'start-failed' || !this.toolCalled) return { outcome: 'not-sent', code: null };
		return undefined;
	}
}

export type InboxOperation = 'post' | 'read' | 'review' | 'verdict';

/** The executable and arguments that speak the Inbox's stdio MCP. */
export type InboxCommand = { file: string; args: string[] };
export type InboxOptions = {
	/** Finds what to run, or throws an InboxError('unavailable') that says why it cannot. */
	command: (operation: InboxOperation) => InboxCommand;
	/** The deadline for one whole call (start, handshake, tool call). */
	timeoutMs: number;
	/** How long a finished process may take to exit on its own once stdin closes, before it is killed. */
	exitGraceMs: number;
	/** The child's environment. Default: this process's, as it is at the call. */
	env?: NodeJS.ProcessEnv;
	/**
	 * Told when a send started a thread of its own (the Inbox's `new_thread`, with its `thread_id`; a retry under the
	 * same key says it again). Shay's env keeps such threads under his coordinator (env/coordinator.ts). It must return
	 * at once; what it throws is dropped, never the send's.
	 */
	onThread?: (o: { worktree: string; thread: string }) => void;
};

// A Plannotator thread name is 1-120 characters on one line (INBOX_THREAD_NAME_MAX upstream). The
// question's key is its thread name, so a key that would not be a name is refused here, by name,
// instead of by whatever the server does with it.
const THREAD_NAME_MAX = 120;
const STDERR_KEPT = 2000;
const STDOUT_BUFFER_MAX = 16 * 1024 * 1024;
const PROTOCOL_VERSION = '2025-06-18';

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

// ── what the server says on stdout

type Incoming =
	| { kind: 'result'; id: unknown; result: unknown }
	| { kind: 'failure'; id: unknown; text: string }
	| { kind: 'request'; id: string | number; method: string }
	| { kind: 'notification' };

/** One stdout line as a JSON-RPC message, or null when it is not one. */
function parseIncoming(line: string): Incoming | null {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		return null; // not JSON: the caller reports the line
	}
	if (!isRecord(value) || value.jsonrpc !== '2.0') return null;
	const { id, method } = value;
	if (typeof method === 'string') {
		if (id === undefined) return { kind: 'notification' };
		return typeof id === 'string' || typeof id === 'number' ? { kind: 'request', id, method } : null;
	}
	if (id === undefined) return null;
	if (isRecord(value.error)) {
		const { code, message } = value.error;
		return { kind: 'failure', id, text: `${String(code)} ${typeof message === 'string' ? message : '(no message)'}` };
	}
	return 'result' in value ? { kind: 'result', id, result: value.result } : null;
}

/** A tools/call result as its structuredContent and its text, or why it is not one. */
function parseToolResult(result: unknown, tool: string): ToolAnswer {
	if (!isRecord(result)) throw new InboxError('protocol', `${tool} answered with a result that is not an object`);
	if (result.isError === true) {
		const first = Array.isArray(result.content) ? result.content.find((c: unknown) => isRecord(c) && typeof c.text === 'string') : undefined;
		const text = isRecord(first) && typeof first.text === 'string' ? first.text : '(no message)';
		// The Inbox's refusals read `<snake_code>: <message>`.
		const code = /^([a-z][a-z0-9_]*): /.exec(text)?.[1] ?? null;
		throw new InboxError('refused', `the Inbox refused ${tool}: ${text}`, code);
	}
	if (!isRecord(result.structuredContent)) throw new InboxError('protocol', `${tool} answered without structuredContent`);
	const text = Array.isArray(result.content) ? result.content.flatMap((c: unknown) => (isRecord(c) && typeof c.text === 'string' ? [c.text] : [])).join('\n') : '';
	return { structured: result.structuredContent, text };
}

/** What one tool call answered: the structuredContent wf relies on, and the text the agent would read. */
type ToolAnswer = { structured: Json; text: string };

// ── who the Inbox files a message under

/**
 * The environment of a `plannotator inbox mcp` call. In a T3 Code thread (T3CODE_THREAD_ID) the call names the
 * thread itself (PLANNOTATOR_SESSION_TAG `t3:<thread>`): the Inbox files the message under host `t3` and wakes
 * that thread with the person's reply through T3, after T3 has ended the agent's process. Measured 2026-11-29
 * (T3 0.1.14-nightly, Plannotator 0.29.6): T3 ends a delegated child's Pi process 0.4 s after its task finishes,
 * and a reply filed under the Pi session waited until something started it again; one filed under the T3
 * thread went in 55 ms after the person sent it and the child resumed with its history. The stdio server
 * already prefers the T3 thread, unless an inherited tag names another session (inboxHostSessionFromEnv in
 * apps/hook/server/inbox-mcp-shim.ts): naming it keeps agree, review and ask on one sender, whatever the
 * shell inherited. Outside T3 the environment is passed as it is: the session the shell names (Pi, Claude
 * Code) is the sender, and its own connection delivers the reply while it runs.
 */
export function inboxSessionEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const t3Thread = env.T3CODE_THREAD_ID?.trim();
	return t3Thread ? { ...env, PLANNOTATOR_SESSION_TAG: `t3:${t3Thread}` } : env;
}

// The send result's last sentence when the reply will start a turn by itself (packages/server/inbox-mcp.ts
// INBOX_REPLY_ARRIVES_TEXT, 0.29.6). Its other endings say the reply waits: no T3 sign-in reaches the thread,
// T3 refused a lapsed one, or T3 did not answer the lookup within its few seconds.
const REPLY_ARRIVES = 'reply arrives in this session by itself, as a new message';

// Where T3 runs on this machine (T3 Settings → Environments → Copy MCP URL), for the sign-in command.
const T3_MCP_URL = 'http://127.0.0.1:3773/mcp';

/**
 * What a send could not promise, for the agent to say once: in a T3 thread, a send whose result does not say
 * the reply arrives by itself. The Inbox then holds the reply (`t3_wait`) until the person signs in again or
 * T3 answers; a T3 sign-in lasts 30 days. Null outside T3, where the session's own connection wakes it.
 * `readLater` is how the agent reads that reply without the wake: `wf inbox` for a question, the `wf review <round> --done`
 * that `wf review` printed for a review's verdict (#266 review SF4: the review notice named `wf inbox`, which
 * reads open questions only).
 */
export function wakeNotice(env: NodeJS.ProcessEnv, sendText: string, readLater: string): string | null {
	if (!env.T3CODE_THREAD_ID?.trim() || sendText.includes(REPLY_ARRIVES)) return null;
	return `wf inbox: the Inbox did not confirm that the reply will wake this T3 thread once T3 has stopped it. The reply waits in the Inbox ("Waiting for T3 Code…"). If the window says sign in, the person runs: plannotator t3 login --url ${T3_MCP_URL}. If T3 was not answering, the reply goes in once it runs again. Until then, ${readLater} when you next work.`;
}

/** A Plannotator message id: `msg_` and a ULID (THREAD_ID in 0.29.7's inbox code; read from the binary 2026-11-29). */
export function messageIdGap(id: string): string | null {
	return /^msg_[0-9A-Za-z]+$/.test(id) ? null : `--reply-to ${JSON.stringify(id)} is not an Inbox message id (msg_ and 26 letters and digits, as in the wake line's "(msg_…)")`;
}

/** send_message's arguments for one envelope. A reply_to message joins that thread: no thread name beside it. */
export function sendMessageArgs(o: { worktree: string; key: string; subject: string; body: string; thread?: string; reply_to?: string; attachments?: string[]; supersedes?: string[] }): Json {
	return {
		body: o.body,
		subject: o.subject,
		...(o.reply_to ? { reply_to: o.reply_to } : { thread: o.thread ?? o.key }),
		...(o.attachments?.length ? { attachments: o.attachments } : {}),
		...(o.supersedes?.length ? { supersedes: o.supersedes } : {}),
		idempotency_key: o.key,
		project_path: o.worktree,
	};
}

// ── one call

function describeExit(code: number | null, signal: NodeJS.Signals | null) {
	return signal ? `signal ${signal}` : `exit code ${String(code)}`;
}

/** Runs `tool` once through a fresh `plannotator inbox mcp` and returns its structuredContent. */
async function callTool(options: InboxOptions, operation: InboxOperation, worktree: string, tool: string, args: Json): Promise<Json> {
	return (await callToolAnswer(options, operation, worktree, tool, args)).structured;
}

/** Runs `tool` once through a fresh `plannotator inbox mcp` and returns its structuredContent and text. */
async function callToolAnswer(options: InboxOptions, operation: InboxOperation, worktree: string, tool: string, args: Json): Promise<ToolAnswer> {
	const { file, args: argv } = options.command(operation);
	return new Promise<ToolAnswer>((resolve, reject) => {
		let child: ChildProcessWithoutNullStreams;
		try {
			child = spawn(file, argv, { cwd: worktree, env: inboxSessionEnv(options.env ?? process.env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
		} catch (cause) {
			reject(new InboxError('start-failed', `could not start ${file} in ${worktree}: ${cause instanceof Error ? cause.message : 'unknown error'}`, null, { cause }));
			return;
		}
		// Never resolves for a process that did not start (no pid, no exit event).
		const exited = new Promise<void>((done) => (child.pid === undefined ? done() : child.once('exit', () => done())));
		let phase: 'initialize' | 'tools/call' = 'initialize';
		let settled = false;
		let buffer = '';
		let stderrTail = '';
		const where = () => `${file} ${argv.join(' ')} (cwd ${worktree})`;
		const withStderr = (text: string) => (stderrTail.trim() ? `${text}; its stderr ended: ${stderrTail.trim()}` : text);

		// A call is over once the process is gone: the success path closes stdin and waits for it to
		// exit, every failure path kills it. The answer is delivered after that, so a caller never
		// holds a result while a process of this call still runs.
		const settle = (outcome: { ok: true; value: ToolAnswer } | { ok: false; error: InboxError }) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			child.stdout.destroy();
			child.stderr.destroy();
			let grace: NodeJS.Timeout | undefined;
			if (outcome.ok) {
				child.stdin.end();
				grace = setTimeout(() => child.kill('SIGKILL'), options.exitGraceMs);
			} else {
				child.kill('SIGKILL');
				child.stdin.destroy();
			}
			void exited.then(() => {
				clearTimeout(grace);
				if (outcome.ok) resolve(outcome.value);
				else reject(outcome.error);
			});
		};
		const fail = (reason: InboxErrorReason, message: string, cause?: unknown) => settle({ ok: false, error: new InboxError(reason, message, null, { cause, toolCalled: phase === 'tools/call' }) });
		const send = (message: Json) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

		const timer = setTimeout(() => fail('timeout', withStderr(`${tool}: no answer to ${phase} within ${options.timeoutMs} ms from ${where()}; killed it`)), options.timeoutMs);

		const handle = (line: string) => {
			const message = parseIncoming(line);
			if (!message) return fail('protocol', withStderr(`${where()} wrote a line to stdout that is not JSON-RPC: ${line.slice(0, 200)}`));
			if (message.kind === 'notification') return; // e.g. tools/list_changed: nothing waits on it
			if (message.kind === 'request') {
				// A server may ask the client something between answers; ping is the only one with an answer.
				return message.method === 'ping'
					? send({ id: message.id, result: {} })
					: send({ id: message.id, error: { code: -32601, message: `method not supported: ${message.method}` } });
			}
			const expected = phase === 'initialize' ? 1 : 2;
			if (message.id !== expected) return fail('protocol', withStderr(`${where()} answered request ${String(message.id)} while ${phase} (id ${expected}) was waiting`));
			if (message.kind === 'failure') return fail('protocol', withStderr(`${where()} rejected ${phase === 'initialize' ? 'initialize' : `tools/call ${tool}`}: ${message.text}`));
			if (phase === 'initialize') {
				if (!isRecord(message.result)) return fail('protocol', withStderr(`${where()} answered initialize with a result that is not an object`));
				phase = 'tools/call';
				send({ method: 'notifications/initialized' });
				send({ id: 2, method: 'tools/call', params: { name: tool, arguments: args } });
				return;
			}
			try {
				settle({ ok: true, value: parseToolResult(message.result, tool) });
			} catch (error) {
				settle({ ok: false, error: error instanceof InboxError ? error : new InboxError('protocol', `${tool} result could not be read: ${error instanceof Error ? error.message : 'unknown error'}`, null, { cause: error }) });
			}
		};

		child.stdout.setEncoding('utf8');
		child.stderr.setEncoding('utf8');
		child.stdout.on('data', (chunk: string) => {
			buffer += chunk;
			for (let end = buffer.indexOf('\n'); end >= 0 && !settled; end = buffer.indexOf('\n')) {
				const line = buffer.slice(0, end).replace(/\r$/, '');
				buffer = buffer.slice(end + 1);
				if (line.trim()) handle(line);
			}
			if (buffer.length > STDOUT_BUFFER_MAX) fail('protocol', `${where()} wrote more than ${STDOUT_BUFFER_MAX} bytes without a newline`);
		});
		child.stderr.on('data', (chunk: string) => {
			stderrTail = (stderrTail + chunk).slice(-STDERR_KEPT);
		});
		child.on('error', (cause) => fail('start-failed', `could not start ${where()}: ${cause.message}`, cause));
		// The pipes of a process that is going away fail with EPIPE; the call's outcome is already
		// decided by then, or the exit event decides it.
		child.stdin.on('error', () => undefined);
		child.stdout.on('error', () => undefined);
		child.stderr.on('error', () => undefined);
		child.on('close', (code, signal) => {
			if (settled) return;
			if (buffer.trim()) handle(buffer.replace(/\r$/, '')); // a last line the server did not end
			if (!settled) fail('exited', withStderr(`${where()} ended (${describeExit(code, signal)}) before answering ${phase}`));
		});

		send({ id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'wf', version: '1' } } });
	});
}

// ── what send_message and read_thread return

/** Tell options.onThread about a thread the send started. send_message and submit_guide both answer `thread_id` and
 * `new_thread` (packages/server/inbox-mcp.ts and inbox-guides.ts, Plannotator 0.29.31). */
function startedThread(options: InboxOptions, worktree: string, content: Json): void {
	if (!options.onThread || content.new_thread !== true || typeof content.thread_id !== 'string') return;
	try {
		options.onThread({ worktree, thread: content.thread_id });
	} catch {
		// The listener logs its own failures; the message is in the Inbox, and the send has succeeded.
	}
}

function parseSent(content: Json): { ref: string; url: string } {
	const { message_id: ref, url } = content;
	if (typeof ref !== 'string' || !ref || typeof url !== 'string' || !url) {
		throw new InboxError('unexpected-reply', 'send_message answered without a message_id and url');
	}
	return { ref, url };
}

type ThreadMessage = { id: string; person: boolean; replyTo: string | null; body: string; note: boolean; answers: QuestionAnswer[] };

function parseThreadMessage(value: unknown): ThreadMessage {
	if (!isRecord(value) || typeof value.id !== 'string' || typeof value.body !== 'string' || !isRecord(value.author) || typeof value.author.kind !== 'string') {
		throw new InboxError('unexpected-reply', 'read_thread answered with a message that has no id, author and body');
	}
	const { reply_to: replyTo } = value;
	if (replyTo !== undefined && replyTo !== null && typeof replyTo !== 'string') {
		throw new InboxError('unexpected-reply', `read_thread answered message ${value.id} with a reply_to that is not an id`);
	}
	return { id: value.id, person: value.author.kind === 'person', replyTo: replyTo ?? null, body: value.body, note: isInboxNote(value), answers: sentAnswers(value.questions) };
}

/**
 * The answers the person sent on a message's question cards: read_thread lists each question of the message
 * with its `state` and `answer` (`{ selected, note?, other? }`). Only a `sent` answer counts: a `picked` one
 * is the person's draft, not yet sent. Measured on a throwaway Inbox (0.29.22, 2026-12-07): after the person
 * picked "Approve" and sent, the asked message read `questions: [{ key, q: 1, state: "sent", answer: {
 * selected: ["Approve"], note }, kind: "single", prompt }]`, plain and `format: "full"` alike.
 */
export function sentAnswers(questions: unknown): QuestionAnswer[] {
	if (!Array.isArray(questions)) return [];
	return questions.flatMap((q: unknown) => {
		if (!isRecord(q) || q.state !== 'sent' || typeof q.prompt !== 'string' || !isRecord(q.answer) || !Array.isArray(q.answer.selected)) return [];
		return [{ prompt: q.prompt, selected: q.answer.selected.filter((s: unknown): s is string => typeof s === 'string') }];
	});
}

/**
 * Whether a person-authored message is one of the Inbox's own notes, which answer nothing: Mark read's
 * set-aside (`set_aside`) and a late Undo's reopened note (`reopened`), the note that carries a 👍 to the
 * agent (`ack_of`, body "The person reacted 👍 Looks good to your message…"), a ship, moved or Tidy note,
 * and a scheduled run's note. The same test as the Inbox's own isInboxNote (plannotator 0.29.7, read from
 * the installed binary 2026-11-29). They are replies by reply_to, so without it a 👍 on an agent's later
 * message in the question's tree would read as the person's newest answer (#263 review, S3).
 * Measured on a throwaway Inbox (0.29.7, PLANNOTATOR_DATA_DIR in a temp dir, 2026-11-29): read_thread,
 * plain and `format: "full"`, lists no `ack_of` note at all, and shows the 👍 as `ack: { label, at,
 * reaction }` on the agent message it is on; the store keeps the note (author person, reply_to that
 * message, `ack_of` set). This test is what keeps a release that lists the note from changing the answer.
 * A 👍 on a message with an open question is refused there (`question_open`).
 */
export function isInboxNote(m: Json): boolean {
	if (!isRecord(m.author) || m.author.kind !== 'person') return false;
	const listed = (v: unknown) => Array.isArray(v) && v.length > 0;
	const scheduled = isRecord(m.scheduled_run) && m.scheduled_run.run === undefined;
	return listed(m.set_aside) || listed(m.reopened) || (typeof m.ack_of === 'string' && m.ack_of !== '') || Boolean(m.ship_note) || Boolean(m.moved_note) || scheduled || isRecord(m.tidy);
}

function parseThread(content: Json): ThreadMessage[] {
	const { thread } = content;
	if (!isRecord(thread) || !Array.isArray(thread.messages)) throw new InboxError('unexpected-reply', 'read_thread answered without a thread and its messages');
	return thread.messages.map(parseThreadMessage);
}

/**
 * The person's latest word on question `ref`, with its zero-based position in the thread. The thread is
 * walked from the original down its reply_to ancestry (a reply to the question, a clarification the
 * agent posted as a reply, the person's answer to that, ...); a message whose parent is outside that
 * tree is another branch and is ignored. The latest person message in the tree wins: core shows a
 * correction made while the question is still open, and never reopens an answered one (it keeps the
 * highest sequence it has seen). Notes (isInboxNote: set aside, reopened, a reaction, ...) answer nothing.
 * The text is the raw body.
 */
function answerTo(messages: ThreadMessage[], ref: string): QuestionReply | null {
	const asked = messages.findIndex((m) => m.id === ref);
	if (asked < 0) throw new InboxError('unexpected-reply', `read_thread's thread does not contain message ${ref}`);
	const tree = new Set([ref]);
	let latest: QuestionReply | null = null;
	for (let sequence = asked + 1; sequence < messages.length; sequence++) {
		const m = messages[sequence]!;
		if (m.replyTo === null || !tree.has(m.replyTo)) continue;
		tree.add(m.id);
		if (m.person && !m.note) latest = { ref: m.id, text: m.body, sequence };
	}
	// The cards' answers are on the asked message, as they stand now; they go with the latest reply.
	const answers = messages[asked]!.answers;
	return latest && answers.length ? { ...latest, answers } : latest;
}

function assertThreadName(key: string) {
	if (key.trim() === '' || key.length > THREAD_NAME_MAX || /[\r\n]/.test(key)) {
		throw new InboxError('invalid-key', `a question key is its thread name: 1-${THREAD_NAME_MAX} characters on one line, got ${JSON.stringify(key.length > 40 ? `${key.slice(0, 40)}…` : key)} (${key.length} characters)`);
	}
}

/** A QuestionInbox over the given command. Exported for the selfcheck, which runs a fake server. */
export function createQuestionInbox(options: InboxOptions): QuestionInbox {
	return {
		async post(envelope) {
			assertThreadName(envelope.key);
			if (envelope.thread !== undefined) assertThreadName(envelope.thread);
			// Without a thread or reply_to, thread = key: one question, one thread of its own, joined again by the
			// same key. The idempotency key makes a retried post answer with the first message, never a second.
			const answer = await callToolAnswer(options, 'post', envelope.worktree, 'send_message', sendMessageArgs(envelope));
			const notice = wakeNotice(options.env ?? process.env, answer.text, 'read the reply with wf inbox');
			const sent = parseSent(answer.structured);
			startedThread(options, envelope.worktree, answer.structured);
			return { ...sent, ...(notice ? { notice } : {}) };
		},
		messageIdGap,
		async read({ worktree, ref }) {
			const content = await callTool(options, 'read', worktree, 'read_thread', { message_id: ref, project_path: worktree });
			return answerTo(parseThread(content), ref);
		},
	};
}

function plannotatorInboxCommand(operation: InboxOperation): InboxCommand {
	const effect = { post: 'the question was not posted', review: 'the review was not sent', read: 'the Inbox was not read', verdict: 'the Inbox was not read' }[operation];
	if (process.env.PLANNOTATOR_DISABLE === '1') {
		throw new InboxError('unavailable', `Plannotator is disabled (PLANNOTATOR_DISABLE=1), so ${effect}. Unset it to use the Inbox.`);
	}
	const file = plannotatorBin();
	if (file === null) {
		throw new InboxError('unavailable', `plannotator is not on PATH or installed, so ${effect}. Install Plannotator to use the Inbox.`);
	}
	return { file, args: ['inbox', 'mcp'] };
}

// 30 s: a call starts the Inbox in the background when it is stopped, which takes seconds, not tens.
export const questionInboxOptions: InboxOptions = { command: plannotatorInboxCommand, timeoutMs: 30_000, exitGraceMs: 1000 };
export const questionInbox: QuestionInbox = createQuestionInbox(questionInboxOptions);

// ── T2 reviews in the Inbox (Plannotator 0.29+, Settings → Capabilities → Code review)
//
// Upstream contract read from backnotprop/plannotator main (2026-11-25): submit_guide with `review: true`
// keeps the patch as sent; the person's Approve / Send feedback is their reply, stored with
// `review_verdict: { of: <review message id>, verdict: "approved" | "changes_requested", comments }`
// (packages/core/inbox-review.ts, packages/shared/inbox/store.ts planReviewVerdict). Only the person's
// reply route sets it: an agent's send_message cannot. `read_thread` with `format: "full"` returns it.

/** The person's latest verdict on review `ref` in a full read_thread result, or null without one. */
export function verdictOn(content: Json, ref: string): InboxReviewVerdict | null {
	const { thread } = content;
	if (!isRecord(thread) || !Array.isArray(thread.messages)) throw new InboxError('unexpected-reply', 'read_thread answered without a thread and its messages');
	const sent = (thread.messages as unknown[]).find((m): m is Json => isRecord(m) && m.id === ref);
	if (!sent) throw new InboxError('unexpected-reply', `read_thread's thread does not contain review ${ref}`);
	// What the Inbox stores with the review itself (a full read, measured 2026-12-08 on Plannotator's store):
	// its thread name, and the guide record's input_sha256 = sha256("guide" NUL guide JSON NUL patch).
	// guide.source names the Inbox project's checkout, not the round's: it is not read.
	const threadName = typeof sent.thread_name === 'string' ? sent.thread_name : typeof thread.thread_name === 'string' ? thread.thread_name : null;
	const inputSha256 = isRecord(sent.guide) && typeof sent.guide.input_sha256 === 'string' ? sent.guide.input_sha256 : null;
	let latest: InboxReviewVerdict | null = null;
	for (const m of thread.messages as unknown[]) {
		if (!isRecord(m) || !isRecord(m.author) || m.author.kind !== 'person' || !isRecord(m.review_verdict) || m.review_verdict.of !== ref) continue;
		const { verdict } = m.review_verdict;
		if (verdict !== 'approved' && verdict !== 'changes_requested') throw new InboxError('unexpected-reply', `reply ${String(m.id)} carries an unknown review verdict ${JSON.stringify(verdict)}`);
		if (typeof m.id !== 'string' || typeof m.body !== 'string') throw new InboxError('unexpected-reply', 'read_thread answered a verdict reply without an id and body');
		latest = { reply: m.id, verdict: verdict === 'approved' ? 'approved' : 'changes-requested', text: m.body, reviewed: { threadName, inputSha256 } };
	}
	return latest;
}

const GUIDE_HANDOFF = (o: { patchFile: string; guideFile: string; rerun: string }) => [
	"T2 goes to the person's Plannotator Inbox as a guided review they approve or send feedback on. Write its guide, then run the same command again:",
	"1. Call the Inbox tool get_guide_brief for the method and the guide's JSON shape (title, intent, sections, unplacedFiles).",
	`2. Read the diff wf will send: ${o.patchFile}. Copy every \`diffs[].file\` from it exactly.`,
	`3. Write the guide JSON to ${o.guideFile}. Chapters hold what needs the person's judgment (logic, data, security, public interfaces, anything you are unsure of), the one you are least sure of first. Renames, formatting, generated and lock files go in unplacedFiles, and the overview names them in one line per kind. After the person asked for changes, the first chapter covers the changes they asked for; the review still covers the whole diff.`,
	`4. Run ${o.rerun}`,
	"Do not call submit_guide yourself: wf sends the guide with the exact diff and reads the verdict from the person's reply.",
].join('\n');

/** A ReviewInbox over the given command. Exported for the selfcheck, which runs a fake server. */
export function createReviewInbox(options: InboxOptions & { available: () => boolean }): ReviewInbox {
	return {
		available: options.available,
		guideHandoff: GUIDE_HANDOFF,
		async send({ worktree, thread, subject, body, guide, patch, key }) {
			assertThreadName(thread);
			const answer = await callToolAnswer(options, 'review', worktree, 'submit_guide', { guide, patch, body, review: true, subject, thread, idempotency_key: key, project_path: worktree });
			// The verdict is a reply too: in a T3 thread the person must be signed in for it to wake this thread.
			const notice = wakeNotice(options.env ?? process.env, answer.text, 'read the verdict with the wf review --done command printed above');
			const sent = parseSent(answer.structured);
			startedThread(options, worktree, answer.structured);
			return { ...sent, ...(notice ? { notice } : {}) };
		},
		async verdict({ worktree, ref }) {
			return verdictOn(await callTool(options, 'verdict', worktree, 'read_thread', { message_id: ref, format: 'full', project_path: worktree }), ref);
		},
	};
}

/**
 * `plannotator inbox capability`'s arguments. In a T3 Code thread the shell carries both T3CODE_THREAD_ID and the
 * agent's own session (a Pi thread: PI_SESSION_ID), and the CLI refuses with session_ambiguous unless told which
 * one it runs as; wf would then fall back to the review page without saying so. Name the T3 thread, as the stdio
 * server wf sends through does on its own (inboxHostSessionFromEnv: T3 first). Seen live in a T3 Pi thread,
 * plannotator 0.29.4, 2026-11-26.
 */
export function inboxCapabilityArgs(env: NodeJS.ProcessEnv): string[] {
	const t3Thread = env.T3CODE_THREAD_ID?.trim();
	return ['inbox', 'capability', ...(t3Thread ? ['--session', `t3:${t3Thread}`] : [])];
}

/** Whether the person has the Inbox's code review on: `plannotator inbox capability` prints the switches as JSON. */
function inboxCodeReviewOn(): boolean {
	if (!isPlannotatorPresent()) return false;
	const result = spawnSync(plannotatorBin()!, inboxCapabilityArgs(process.env), { encoding: 'utf8', timeout: 30_000, windowsHide: true });
	if (result.status !== 0) return false;
	try {
		const parsed: unknown = JSON.parse(result.stdout);
		return isRecord(parsed) && isRecord(parsed.capabilities) && isRecord(parsed.capabilities.code_review) && parsed.capabilities.code_review.on === true;
	} catch {
		return false;
	}
}

// 120 s: a review's patch can be megabytes, and a call may first start the Inbox in the background.
export const reviewInboxOptions: InboxOptions & { available: () => boolean } = { command: plannotatorInboxCommand, timeoutMs: 120_000, exitGraceMs: 1000, available: inboxCodeReviewOn };
export const reviewInbox: ReviewInbox = createReviewInbox(reviewInboxOptions);
