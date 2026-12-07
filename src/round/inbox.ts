// inbox.ts — wf inbox: send the round's user questions and save replies without advancing it.
// A native tool alone leaves the q<n> ↔ message mapping in a dying session (2026-10-12).
// The transport ref lives with the question; wf decide still owns local rulings versus --revise.
//   wf inbox                                                   → post open user questions, save replies
//   wf inbox --reply-to <message id> [--body <file>|-] [--attach <path>]... ["<words>"]
//                                                              → a message into that thread that expects no reply
// A message that expects a reply is a question: `wf ask --body …` (ask.ts) records it and sends it here.
// Every send goes through the one transport (seams.inbox), so a round's Inbox threads have one sender.
// A harness may end an agent's session as soon as its task finishes; the transport decides whom a reply
// wakes, and a message the harness's own Inbox tool sent can be filed under the session that ended
// (measured on Shay's machine 2026-11-29: env/adapters/plannotator-inbox.ts, src/plugin/t3code.ts).
// A send the Inbox refuses never blocks the round's other questions (2026-11-29 review of #263): each
// post and read is tried on its own, and an unsent question can be corrected (`wf ask --q <n>`) or
// withdrawn (`wf ask --withdraw <n>`) without a decision. A send whose outcome is unknown (a timeout, a
// process that died after the post) may be in the Inbox: it is retried unchanged, never replaced or
// withdrawn on a guess (#266 review SF1).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { seams } from '../seams.ts';
import { refuseCaller } from '../refusal.ts';
import type { InboxSendOutcome, QuestionInbox } from '../seams.ts';
import { readState, toplevelOf, writeState } from './state.ts';
import type { InboxEnvelope, Question, QuestionReply, State } from './state.ts';
import { foldT1Replies, isT1, t1WaitLine } from '../gates/agree-inbox.ts';
import type { T1Folded } from '../gates/agree-inbox.ts';
import { agreementSha } from './agreement.ts';
import { currentBranch } from '../git-head.ts';
import { wfEntryCommand } from '../paths.ts';

// Pure: stable across retries, distinct across worktrees and questions even when their words match.
export function inboxKey(worktree: string, question: Question): string {
	const path = resolve(worktree).replace(/\\/g, '/');
	const identity = [process.platform === 'win32' ? path.toLowerCase() : path, question.n, question.asked];
	return `wf-q-${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`;
}

// Pure: only the user's unposted questions belong in this machine's inbox.
export function pendingPosts(state: State): Question[] {
	return (state.questions ?? []).filter((q) => q.to === 'user' && !q.inbox);
}

// Pure: save a newer reply only to its exact, still-open question. Stale reads cannot replace it,
// and even a correction never closes a gate: wf decide records the ruling explicitly.
export function applyReply(state: State, ref: string, reply: QuestionReply): State {
	return { ...state, questions: (state.questions ?? []).map((q) =>
		q.to === 'user' && q.inbox?.ref === ref && (!q.inbox.reply || reply.sequence > q.inbox.reply.sequence) && reply.text.trim()
			? { ...q, inbox: { ...q.inbox, reply } } : q) };
}

// Pure: the identity of a message that expects no reply. The same words into the same message from the
// same worktree are one message, so a retried `wf inbox --reply-to` never posts twice.
export function noteKey(worktree: string, replyTo: string, body: string, attachments: readonly string[] = []): string {
	const path = resolve(worktree).replace(/\\/g, '/');
	const identity = [process.platform === 'win32' ? path.toLowerCase() : path, replyTo, body, attachments];
	return `wf-n-${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`;
}

// Pure: why the value after a flag is another flag, or null. `--reply-to $ID --body -` with ID unset (and
// unquoted) reaches wf as `--reply-to --body -`: the next flag became the value, and `wf ask --thread
// --body -` sent q<n> into a new thread named `--body` (#266 review SF3). `known`: the command's own
// flags; only those (and a bare `--`) are refused, so free text such as `--reason "--force was ignored"`
// stays a value (#266 re-review R2). Without `known`, any `--x` is refused: a message id never starts so.
export function flagValueGap(flag: string, value: string, known: readonly string[] | null = null): string | null {
	const v = value.trim();
	const isFlag = v === '--' || (known ? known.some((k) => v === `--${k}` || v.startsWith(`--${k}=`)) : /^--[A-Za-z]/.test(v));
	return isFlag ? `--${flag} got ${JSON.stringify(value)}, which is a flag: an unset variable? Give the value, and quote a variable ("$ID")` : null;
}

// Pure: the value of the flag at argv[i], or why there is none.
export function flagValue(argv: readonly string[], i: number, flag: string, known: readonly string[] | null = null): string {
	if (i + 1 >= argv.length) throw new Error(`--${flag} needs a value`);
	const gap = flagValueGap(flag, argv[i + 1], known);
	if (gap) throw new Error(gap);
	return argv[i + 1];
}

// Pure: why a --reply-to value is not a message id, or null. An empty one is an unset variable
// (`--reply-to "$REPLY_ID"`), never "no thread": it would open a new thread or run a plain sync.
// `idGap` is the transport's own test of its ids (QuestionInbox.messageIdGap), when it has one.
export function replyToGap(id: string, idGap: ((id: string) => string | null) | null = null): string | null {
	const value = id.trim();
	if (!value) return '--reply-to is empty: give the message id from the reply\'s wake line; an unset variable is not a thread';
	if (/\s/.test(value)) return `--reply-to ${JSON.stringify(id)} is not a message id (it has spaces)`;
	return flagValueGap('reply-to', value) ?? idGap?.(value) ?? null;
}

// A thread name is 1-120 characters on one line (the Inbox's rule, INBOX_THREAD_NAME_MAX upstream).
export const THREAD_NAME_MAX = 120;
export function threadNameGap(name: string): string | null {
	return name.trim() && name.length <= THREAD_NAME_MAX && !/[\r\n]/.test(name) ? null : `a thread name is 1-${THREAD_NAME_MAX} characters on one line`;
}

// Pure: the first question's prompt in a markdown body (`:::question`, `:::question-multi`,
// `:::question-text`): the first line after the opening fence. A body without one has no prompt.
export function questionPrompt(body: string): string | null {
	const lines = body.replace(/\r\n/g, '\n').split('\n');
	const open = lines.findIndex((l) => /^:::question(?:-multi|-text)?$/.test(l.trim()));
	if (open < 0) return null;
	return lines.slice(open + 1).find((l) => l.trim() && l.trim() !== ':::')?.trim() ?? null;
}

// What `wf ask` sends with its question, beyond the record: the agent's own markdown and where it lands.
export type AskTransport = { body?: string | null; subject?: string | null; thread?: string | null; replyTo?: string | null; attachments?: readonly string[] };

// Pure: the envelope `wf ask` saves for question q. The agent's body keeps its words; one line under it
// names the question, so the person's thread and the record point at each other. No body: the template.
export function askEnvelope(worktree: string, question: Question, o: AskTransport): InboxEnvelope {
	const body = o.body?.trim() ? `${o.body.trimEnd()}\n\nRound question q${question.n}: the round records your answer.` : messageBody(question);
	return {
		key: inboxKey(worktree, question),
		subject: (o.subject?.trim() || `q${question.n}: ${question.text}`).split('\n')[0],
		body,
		...(o.thread ? { thread: o.thread } : {}),
		...(o.replyTo ? { reply_to: o.replyTo } : {}),
		...(o.attachments?.length ? { attachments: [...o.attachments] } : {}),
	};
}

// Pure: the open question this exact ask already recorded, so a retried `wf ask` reuses q<n> and its
// key instead of opening a second question that would post the same words twice.
export function sameAsk(state: State, worktree: string, ask: { to: string; text: string }, o: AskTransport): Question | null {
	const content = (e: InboxEnvelope) => JSON.stringify([e.subject, e.body, e.thread ?? null, e.reply_to ?? null, e.attachments ?? []]);
	return (state.questions ?? []).find((q) => q.to === ask.to && q.text === ask.text && q.inbox_message && content(q.inbox_message) === content(askEnvelope(worktree, q, o))) ?? null;
}

// Pure: why q's last send may have put its message in the Inbox although wf holds no ref, or null. A send in
// flight or one whose process died has no outcome yet; 'unknown' and 'key-used' were said by the transport.
export function sendInDoubt(q: Question): string | null {
	const send = q.inbox_send;
	if (q.inbox || !send || send.outcome === 'not-sent') return null;
	return send.outcome === 'key-used' ? `q${q.n}'s key already holds an earlier message in the Inbox (send at ${send.at}): the person has it`
		: send.outcome === 'unknown' ? `q${q.n}'s last send (${send.at}) ended without an answer: it may be in the Inbox, and the person may have it`
		: `q${q.n}'s send at ${send.at} is in flight or its process died: it may be in the Inbox, and the person may have it`;
}

// Pure: the open, never-sent question a corrected ask replaces, or null when the ask is a new question.
// `n` names it explicitly (`wf ask --q <n>`); without it, the question with the same words to the same
// person. Only a never-sent message may change: once the transport holds a ref, the person may be reading
// it. A refused send leaves no message behind and its idempotency key unused (measured on Plannotator
// 0.29.7, 2026-11-29: a refused send_message, then the corrected one under the same key, posted once), so
// the replacement keeps q<n> and its key. A send in doubt is not replaced: its key may hold the old message,
// and the corrected one would then be refused for good (#266 review SF1). A question the round asked
// (BLOCKED.md, an assessment ruling) keeps its words: `wf next` resumes the build only when the answered
// text equals BLOCKED.md's Question line (#266 review SF2). Throws why the question cannot be replaced.
export function replaceableAsk(state: State, ask: { to: string; text: string }, n: number | null = null): Question | null {
	const open = state.questions ?? [];
	const q = n === null ? open.find((x) => x.to === ask.to && x.text === ask.text && !x.inbox && x.inbox_message) : open.find((x) => x.n === n);
	if (n === null && !q) return null;
	if (!q) throw new Error(`no open question q${n}${open.length ? ` (open: ${open.map((x) => `q${x.n}`).join(', ')})` : ''}`);
	if (q.to !== ask.to) throw new Error(`q${q.n} is to ${q.to}: only a question to ${ask.to} can be replaced by this ask`);
	if (q.source) throw new Error(`q${q.n} comes from ${q.source}: the round asked it, and it closes with its answer (${closesWith(q)}); ask anything else as a new question`);
	if (q.inbox) throw new Error(`q${q.n} was sent already (${q.inbox.url}); the person may be reading it. Say more in its thread: wf ask --reply-to <message id> --body - (expects an answer) or wf inbox --reply-to <message id> --body - (expects none)`);
	const doubt = sendInDoubt(q);
	if (doubt) throw new Error(`${doubt}. Retry it unchanged first (wf inbox): it posts once, or answers with the message it posted. Replace it only once wf says it was not sent`);
	return q;
}

// Pure: how a question the round asked is closed. T1's answer is a verdict on the agreed material, never a
// `wf decide` (which refuses it): the person's reply, or `wf agree --verdict` for a ruling given elsewhere.
function closesWith(q: Question): string {
	return isT1(q)
		? 'T1: the person\'s reply in the Inbox, recorded by wf next or wf inbox; a ruling they gave elsewhere: wf agree <round> --verdict <approved|changes-requested|dismissed> --sha <agreement-sha> --note "<their words>"; the material changed: wf agree <round> sends T1 again'
		: `wf decide --q ${q.n} "<answer>"`;
}

// Pure: the state without open question n, kept under `withdrawn` with the time and the reason. Not a
// decision: nothing reaches the agreement, BLOCKED.md or `answered` (whose answers `wf next` acts on).
// Only a question the agent asked and never sent: one the round asked (BLOCKED.md, an assessment ruling)
// closes with its answer, and a sent one may already be read by the person. A send in doubt (sendInDoubt)
// needs `evenIfSent`: the person may hold the message and answer a question wf no longer reads.
export function withdrawQuestion(state: State, n: number, reason: string | null, now = new Date().toISOString(), evenIfSent = false): { question: Question; state: State } {
	const open = state.questions ?? [];
	const question = open.find((q) => q.n === n);
	if (!question) throw new Error(`no open question q${n}${open.length ? ` (open: ${open.map((q) => `q${q.n}`).join(', ')})` : ''}`);
	if (question.source) throw new Error(`q${n} comes from ${question.source}: it closes with its answer (${closesWith(question)})`);
	if (question.inbox) throw new Error(`q${n} was sent (${question.inbox.url}): the person may answer it; record their answer with wf decide --q ${n}`);
	const doubt = sendInDoubt(question);
	if (doubt && !evenIfSent) throw new Error(`${doubt}. Retry it first (wf inbox); once it is sent, record the person's answer with wf decide --q ${n}. To withdraw it anyway, knowing the person may answer where wf no longer reads: wf ask --withdraw ${n} --even-if-sent "<why>"`);
	const questions = open.filter((q) => q !== question);
	const withdrawn = [...(state.withdrawn ?? []), { ...question, withdrawn: now, ...(reason ? { reason } : {}) }];
	return { question, state: { ...state, questions, withdrawn, waiting_on: questions[0]?.to ?? null, since: now } };
}

// The body of `--body <file>`, or of `--body -` (stdin). A file that cannot be read is the caller's mistake.
export function readBodyArg(cmd: string, arg: string): string {
	try {
		return readFileSync(arg === '-' ? 0 : arg, 'utf8');
	} catch (e) {
		console.error(`wf ${cmd}: --body ${arg}: ${(e as Error).message}`);
		refuseCaller();
	}
}

// Absolute paths of the files to attach, or the first one that is not a file. Relative to the cwd the
// command runs in, as the agent typed them; the Inbox reads them later, from wherever it runs.
export function resolveAttachments(paths: readonly string[], cwd = process.cwd()): { files: string[] } | { missing: string } {
	const files = paths.map((p) => resolve(cwd, p));
	const missing = files.find((f) => !existsSync(f) || !statSync(f).isFile());
	return missing ? { missing } : { files };
}

// Pure: the line under `wf next`'s wait on a user question when an Inbox is configured. A reply that
// wakes the session arrives as an Inbox message. It is answered through wf, never the harness's own
// Inbox tool, so the thread keeps one sender (see the header).
// T1's reply needs no `wf decide`: its card's pick is the verdict, recorded by `wf next` or `wf inbox`.
export function inboxNextLine(state: State | null, hasInbox: boolean): string | null {
	const user = (state?.questions ?? []).filter((q) => q.to === 'user');
	if (!hasInbox || !user.length) return null;
	const t1 = 'the person\'s reply to T1 wakes this session; `wf next` or `wf inbox` records its verdict in AGREEMENT-REVIEW.md, with no `wf decide`';
	if (user.every(isT1)) return `inbox: ${t1}.`;
	return `inbox: \`wf inbox\` sends the open user questions and saves the replies; after a woken Inbox reply run \`wf inbox\`, then \`wf decide\` (a reply to a \`wf review\` message is its verdict: \`wf review --done\`). Answer in its thread through wf, which records it: \`wf ask --reply-to <message id> --body -\` (expects an answer) or \`wf inbox --reply-to <message id> --body -\` (expects none).${user.some(isT1) ? ` T1 differs: ${t1}.` : ''}`;
}

function messageBody(question: Question): string {
	return `:::question-text\n${question.text}\n\nRound question q${question.n}${question.source ? ` from ${question.source}` : ''}. The round waits for your answer; a change to the agreed behavior goes through a renewed agreement and T1.${question.default ? `\n\nDefault: ${question.default}` : ''}\n\nStopped: this round needs your ruling\n:::`;
}

/**
 * One post or read that failed in a sync; the others went on. A post says what became of its message
 * (InboxSendOutcome; 'unknown' when the transport could not say), the transport's refusal code, and where
 * the message was going, so the agent is told the one way out that fits.
 */
export type InboxFailure =
	| { n: number; op: 'read'; error: string }
	| { n: number; op: 'post'; error: string; outcome: 'not-sent' | 'key-used' | 'unknown'; code: string | null; where: string };
/** What a sync could not do: the transport's notices (each once) and the failed posts and reads. */
export type InboxSync = { notices: string[]; failures: InboxFailure[] };

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^wf inbox: /, '');

// Pure: what a failed post says about its message (seams.ts InboxSendOutcome). An error that does not say
// may have posted: a timeout, or a process that died after the Inbox took the message.
export function sendOutcomeOf(e: unknown): { outcome: 'not-sent' | 'key-used' | 'unknown'; code: string | null } {
	const said = typeof e === 'object' && e !== null && 'sendOutcome' in e ? (e as { sendOutcome?: InboxSendOutcome }).sendOutcome : undefined;
	return said?.outcome === 'not-sent' || said?.outcome === 'key-used' ? { outcome: said.outcome, code: said.code ?? null } : { outcome: 'unknown', code: null };
}

// Pure: where an envelope goes, as the person sees it in the Inbox (state.ts InboxEnvelope).
const envelopeWhere = (m: InboxEnvelope) => (m.reply_to ? `the thread of message ${m.reply_to}` : `the thread "${m.thread ?? m.key}"`);

// Pure: q without the record of a send that is now settled.
function withoutSend(q: Question): Question {
	const copy = { ...q };
	delete copy.inbox_send;
	return copy;
}

// Post outside the state lock with an idempotency key, then save the ref under it. A crash after send
// retries the identical message; a concurrent answer keeps the ref in answered, not a reopened q.
// Each post and each read is tried on its own: one the transport refuses is reported and the rest go on
// (2026-11-29: a refused q1 made every later sync throw before q2 was posted, and the only way out was a
// fake `wf decide`). Notices come back with the failures, so a later failure cannot lose them.
export async function syncInbox(worktree: string, inbox: QuestionInbox): Promise<InboxSync> {
	const notices = new Set<string>();
	const failures: InboxFailure[] = [];
	if (!readState(worktree)) throw new Error('wf inbox: no round in .wf/state.json — run it in the round\'s worktree');
	// Freeze the envelope BEFORE send: even an updated wf after a crash retries identical content.
	const state = writeState(worktree, (current) => ({ questions: (current.questions ?? []).map((q) =>
		q.to === 'user' && !q.inbox && !q.inbox_message ? { ...q, inbox_message: {
			key: inboxKey(worktree, q), subject: `q${q.n}: ${q.text.split('\n')[0]}`, body: messageBody(q),
		} } : q) }));
	for (const frozen of pendingPosts(state)) {
		const same = (q: Question) => q.n === frozen.n && q.asked === frozen.asked && !q.inbox;
		// The envelope as it is now, taken in the write that records the send: a question withdrawn, sent or
		// corrected since the freeze is not posted stale, and until the outcome is saved a replacement or a
		// withdrawal sees the send in flight (sendInDoubt) and waits for it.
		const at = new Date().toISOString();
		let question: Question | undefined;
		let earlierDoubt = false;
		writeState(worktree, (current) => {
			question = (current.questions ?? []).find(same);
			earlierDoubt = question ? sendInDoubt(question) !== null : false;
			return question?.inbox_message ? { questions: (current.questions ?? []).map((q) => (q === question ? { ...q, inbox_send: { at } } : q)) } : {};
		});
		if (!question) continue;
		const message = question.inbox_message;
		if (!message) {
			failures.push({ n: question.n, op: 'post', error: 'no saved message to retry', outcome: 'not-sent', code: null, where: 'no thread' });
			continue;
		}
		let sent: Awaited<ReturnType<QuestionInbox['post']>>;
		try {
			sent = await inbox.post({ worktree, ...message });
		} catch (e) {
			const said = sendOutcomeOf(e);
			// Only a refusal (a code) or a success settles an earlier send in doubt: an Inbox that could not be
			// reached says nothing of the message an earlier timeout may have landed (#266 re-review R1).
			const outcome = said.outcome === 'not-sent' && !said.code && earlierDoubt ? 'unknown' : said.outcome;
			const code = said.code;
			failures.push({ n: question.n, op: 'post', error: errorText(e), outcome, code, where: envelopeWhere(message) });
			writeState(worktree, (current) => ({ questions: (current.questions ?? []).map((q) => (same(q) && q.inbox_send?.at === at ? { ...q, inbox_send: { at, outcome, ...(code ? { code } : {}) } } : q)) }));
			continue;
		}
		const { notice, ref, url } = sent;
		if (notice) notices.add(notice);
		writeState(worktree, (current) => {
			const save = (q: Question) => same(q) ? { ...withoutSend(q), inbox: { ref, url } } : q;
			return { questions: (current.questions ?? []).map(save), answered: (current.answered ?? []).map(save) };
		});
	}
	for (const question of readState(worktree)?.questions ?? []) {
		if (question.to !== 'user' || !question.inbox) continue;
		const ref = question.inbox.ref;
		let reply: QuestionReply | null;
		try {
			reply = await inbox.read({ worktree, ref });
		} catch (e) {
			failures.push({ n: question.n, op: 'read', error: errorText(e) });
			continue;
		}
		if (reply) writeState(worktree, (current) => applyReply(current, ref, reply));
	}
	return { notices: [...notices], failures };
}

// Pure: what the agent reads about one failed post or read, with the way out that fits what became of the
// message. Only a definite refusal is corrected or withdrawn: after a timeout the Inbox may hold the message,
// and a replacement under its key would be refused for good (#266 review SF1).
export function inboxFailureLine(f: InboxFailure): string {
	if (f.op === 'read') return `wf inbox: q${f.n}: its replies were not read: ${f.error} — retry wf inbox`;
	if (f.outcome === 'unknown') return [
		`wf inbox: q${f.n} may have reached the Inbox: ${f.error}`,
		'  Retry it unchanged: wf inbox (or the same wf ask). Under its key the Inbox answers with the message if it landed, and posts it once if not.',
		`  Until a retry says it was sent or refused, do not replace it (wf ask --q ${f.n}) or withdraw it: the person may already have it, in ${f.where}.`,
		`  If retries keep failing so and the question must go: wf ask --withdraw ${f.n} --even-if-sent "<why>".`,
	].join('\n');
	if (f.outcome === 'key-used') return [
		`wf inbox: q${f.n} is already in the Inbox under its key: ${f.error}`,
		`  An earlier send of q${f.n} landed, wf saved no ref for it, and its saved message now differs, so it cannot be sent again. Do not replace it or ask it again: the person has the earlier message, in ${f.where}.`,
		`  Their reply comes there and wakes you like any reply, but wf inbox cannot read it without the ref: record it with wf decide --q ${f.n} "<their words>". If the question must go: wf ask --withdraw ${f.n} --even-if-sent "<why>".`,
	].join('\n');
	return [
		`wf inbox: q${f.n} was not sent: ${f.error}`,
		`  Nothing was posted${f.code ? ` (refused: ${f.code})` : ''}. A retry sends the same message. To change it: wf ask --q ${f.n} --body <file>|- [--thread <name> | --reply-to <message id>] (replaces the unsent message, keeps q${f.n}).`,
		`  To drop it: wf ask --withdraw ${f.n} "<why>" (recorded as withdrawn, not as a decision). Or ask it with the harness question tool and record the answer with wf decide.`,
	].join('\n');
}

// Send a message that expects no reply into the thread of `replyTo` through the round's transport, and
// record it. A retry with the same words finds its record and posts nothing.
// `supersedes`: earlier messages of that thread whose open cards this note closes (a T1 recorded elsewhere).
export async function sendNote(worktree: string, inbox: QuestionInbox, o: { replyTo: string; body: string; attachments?: readonly string[]; supersedes?: readonly string[] }): Promise<{ ref: string; url: string; notice?: string; replayed: boolean }> {
	if (!readState(worktree)) throw new Error('no round in .wf/state.json — run it in the round\'s worktree');
	const attachments = [...(o.attachments ?? [])];
	const key = noteKey(worktree, o.replyTo, o.body, attachments);
	const known = readState(worktree)?.inbox_notes?.find((n) => n.key === key);
	if (known) return { ref: known.ref, url: known.url, replayed: true };
	const { ref, url, notice } = await inbox.post({ worktree, key, subject: o.body.split('\n')[0].slice(0, THREAD_NAME_MAX), body: o.body, reply_to: o.replyTo, ...(attachments.length ? { attachments } : {}), ...(o.supersedes?.length ? { supersedes: [...o.supersedes] } : {}) });
	writeState(worktree, (current) => (current.inbox_notes ?? []).some((n) => n.key === key) ? {} : { inbox_notes: [...(current.inbox_notes ?? []), { key, reply_to: o.replyTo, ref, url, at: new Date().toISOString() }] });
	return { ref, url, ...(notice ? { notice } : {}), replayed: false };
}

// The durable reply is displayed on every resume until wf decide records the person's ruling. A T1
// question is said as `wf next` says it (t1WaitLine), with the round's current agreement sha.
export function inboxLines(state: State, t1: { sha: string | null; wf: string; branch: string; inbox: boolean } | null = null): string[] {
	return (state.questions ?? []).filter((q) => q.to === 'user').flatMap((q) => {
		if (t1 && isT1(q)) return [`q${q.n}: ${t1WaitLine(q, t1.sha, t1.wf, t1.branch, t1.inbox).replace(/^wait user: /, '')}`];
		const label = `q${q.n}: ${q.text}${q.default ? ` (default: ${q.default})` : ''}`;
		if (!q.inbox) return [`${label} · not posted`];
		const line = `${label} · ${q.inbox.url}`;
		return q.inbox.reply ? [line, `reply to q${q.n}:\n${q.inbox.reply.text}`, `Record their ruling: wf decide --q ${q.n} "<their words>" (agreement change: add --revise).`] : [line, `waiting for q${q.n}; on an Inbox reply or resume, run wf inbox again`];
	});
}

// Pure: `--attach` may repeat; every other flag is given once.
export function takeRepeated(argv: readonly string[], flag: string, known: readonly string[] | null = null): { values: string[]; rest: string[] } {
	const values: string[] = [];
	const rest: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] !== `--${flag}`) rest.push(argv[i]);
		else values.push(flagValue(argv, i++, flag, known));
	}
	return { values, rest };
}

const INBOX_USAGE = 'usage: wf inbox (post the open user questions and save any replies) · wf inbox --reply-to <message id> (--body <file>|- | "<words>") [--attach <path>]... (a message into that thread that expects no reply)';

// Pure: wf inbox's arguments. No flag and no words: the sync. Anything else is a note into a thread,
// which needs --reply-to: a message that opens a thread and expects a reply is a question (wf ask).
export function parseInboxArgs(argv: readonly string[], idGap: ((id: string) => string | null) | null = null): { sync: true } | { sync: false; replyTo: string; body: string | null; words: string[]; attach: string[] } {
	const own = ['reply-to', 'body', 'attach'];
	const { values: attach, rest } = takeRepeated(argv, 'attach', own);
	const words: string[] = [];
	const flags: { 'reply-to'?: string; body?: string } = {};
	for (let i = 0; i < rest.length; i++) {
		const name = rest[i].startsWith('--') ? rest[i].slice(2) : null;
		if (name === null) words.push(rest[i]);
		else if (name !== 'reply-to' && name !== 'body') throw new Error(`unknown flag ${rest[i]}`);
		else flags[name] = flagValue(rest, i++, name, own);
	}
	const replyTo = flags['reply-to'];
	if (replyTo === undefined && flags.body === undefined && !words.length && !attach.length) return { sync: true };
	if (replyTo === undefined) throw new Error('a message here answers into a thread: --reply-to <message id>. A message that expects a reply is a question: wf ask --body …');
	// 2026-11-29: `--reply-to "$REPLY_ID"` with the variable unset ran the plain sync and said nothing.
	const gap = replyToGap(replyTo, idGap);
	if (gap) throw new Error(gap);
	if (flags.body !== undefined && words.length) throw new Error(`give the message once: --body ${flags.body} or the words "${words.join(' ')}", not both`);
	return { sync: false, replyTo: replyTo.trim(), body: flags.body ?? null, words, attach };
}

// Pure: what the agent reads about a failed send or read of T1 (a T1 question): `wf agree` sends it and
// retries it, not `wf ask` (a T1 question is the round's own: `wf ask --q`/`--withdraw` refuse it and name `wf agree`).
export function t1FailureLine(f: InboxFailure, agree: string): string {
	if (f.op === 'read') return `wf inbox: T1 (q${f.n}): its reply was not read: ${f.error} — retry wf next or wf inbox`;
	if (f.outcome === 'not-sent') return [
		`wf agree: T1 (q${f.n}) was not sent: ${f.error}`,
		`  Nothing was posted${f.code ? ` (refused: ${f.code})` : ''}. Retry: ${agree}. Or show T1 in the chat instead and record the person's verdict: WF_NO_OPEN=1 ${agree}`,
	].join('\n');
	return [
		`wf agree: T1 (q${f.n}) may have reached the Inbox: ${f.error}`,
		`  Retry it unchanged: ${agree} (or wf inbox). Under its key the Inbox answers with the message if it landed, and posts it once if not.`,
	].join('\n');
}

/**
 * Read the replies of the round's open, sent T1 questions and fold a verdict into AGREEMENT-REVIEW.md
 * (agree-inbox.ts). `wf next` and `wf agree` run it, so the person's reply is recorded by whichever
 * command the round runs next, without waiting for its wake to start a turn (2026-12-07: a reply that
 * arrived mid-turn waited until the turn ended). A read that fails is said, not thrown.
 */
export async function refreshT1(worktree: string, inbox: QuestionInbox): Promise<{ folded: T1Folded[]; errors: string[] }> {
	const errors: string[] = [];
	for (const q of readState(worktree)?.questions ?? []) {
		if (!isT1(q) || !q.inbox) continue;
		const ref = q.inbox.ref;
		try {
			const reply = await inbox.read({ worktree, ref });
			if (reply) writeState(worktree, (current) => applyReply(current, ref, reply));
		} catch (e) {
			errors.push(t1FailureLine({ n: q.n, op: 'read', error: errorText(e) }, ''));
		}
	}
	return { folded: foldT1Replies(worktree), errors };
}

// No waiting loop: one post/read pass. The kit without an inbox tells the caller to ask directly.
export async function runInbox(argv: string[]): Promise<void> {
	let args: ReturnType<typeof parseInboxArgs>;
	try {
		args = parseInboxArgs(argv, seams.inbox?.messageIdGap ?? null);
	} catch (e) {
		console.error(`wf inbox: ${(e as Error).message}\n${INBOX_USAGE}`);
		refuseCaller();
	}
	const worktree = toplevelOf();
	if (!readState(worktree)) {
		console.error('wf inbox: no round in .wf/state.json — run it in the round\'s worktree');
		refuseCaller();
	}
	if (!args.sync) {
		await runNote(worktree, args);
		return;
	}
	if (!seams.inbox) {
		console.log('wf inbox: unavailable — ask the recorded questions with the harness question tool, then wf decide');
		return;
	}
	await syncAndShow(worktree, seams.inbox);
}

async function runNote(worktree: string, args: { replyTo: string; body: string | null; words: string[]; attach: string[] }): Promise<void> {
	const body = (args.body !== null ? readBodyArg('inbox', args.body) : args.words.join(' ')).trim();
	const attachments = resolveAttachments(args.attach);
	if (!body || 'missing' in attachments) {
		console.error(`wf inbox: ${!body ? 'the message is empty' : `${(attachments as { missing: string }).missing} is not a file`}\n${INBOX_USAGE}`);
		refuseCaller();
	}
	if (!seams.inbox) {
		// Not exit 0: nothing was sent, and an agent reads exit 0 as sent.
		console.error('wf inbox: unavailable — nothing was sent; say it with the harness tools');
		process.exitCode = 2;
		return;
	}
	try {
		const sent = await sendNote(worktree, seams.inbox, { replyTo: args.replyTo, body, attachments: attachments.files });
		// No wake notice: a note expects no reply, so there is nothing for the person to sign in for.
		console.log(`${sent.replayed ? 'already sent' : 'sent'} in reply to ${args.replyTo}: ${sent.url} (${sent.ref})`);
	} catch (e) {
		console.error(`wf inbox: ${errorText(e)} — nothing was recorded; retry the same command`);
		process.exitCode = 2;
	}
}

// One sync, then the open questions with their replies. `wf ask --body` runs it too: it sends at once.
// Exit 2 when something failed; for `wf ask` (`asked`), only when its own question was not sent: the
// others' failures are reported, not charged to a question that went out.
export async function syncAndShow(worktree: string, inbox: QuestionInbox, o: { asked?: number } = {}): Promise<void> {
	let result: InboxSync;
	try {
		result = await syncInbox(worktree, inbox);
	} catch (e) {
		console.error(`wf inbox: ${errorText(e)} — questions remain recorded; retry wf inbox or ask directly and use wf decide`);
		process.exitCode = 2;
		return;
	}
	for (const notice of result.notices) console.error(notice);
	const branch = currentBranch(worktree);
	const wf = wfEntryCommand(seams.entry);
	const synced = readState(worktree);
	for (const failure of result.failures) {
		const t1 = synced?.questions?.find((q) => q.n === failure.n && isT1(q));
		console.error(t1 ? t1FailureLine(failure, `${wf} agree ${branch}`) : inboxFailureLine(failure));
	}
	// A reply to T1 is its verdict: recorded here, with no `wf decide` (agree-inbox.ts).
	for (const folded of foldT1Replies(worktree)) console.log(folded.line);
	const failed = o.asked === undefined ? result.failures.length > 0 : result.failures.some((f) => f.n === o.asked && f.op === 'post');
	if (failed) process.exitCode = 2;
	const current = readState(worktree);
	if (!current) {
		console.error('wf inbox: the round disappeared while syncing — it may have been reaped');
		process.exitCode = 2;
		return;
	}
	const lines = inboxLines(current, { sha: agreementSha(worktree, current.class ?? null, current.folder ?? null), wf, branch, inbox: process.env.WF_NO_OPEN !== '1' });
	console.log(lines.length ? lines.join('\n') : 'wf inbox: no open user questions');
}
