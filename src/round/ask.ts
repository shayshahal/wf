#!/usr/bin/env node
// ask.ts — wf ask / wf decide: a question to a person is a record in .wf/state.json, not a chat line.
// A question that lived only in a session's chat died with the session (2026-09-23). Idea from
// firstmate: obligations are closed by records, not by recollection.
//   wf ask "<question>" [--to shay|<the project's people>] [--default "<default>"]   → q<n>
//   wf ask --blocked [--to …]                                            → the Question line of BLOCKED.md
//   wf ask ["<question>"] --body <file>|- [--thread <name> | --reply-to <message id>] [--subject …] [--attach <path>]...
//                                                                        → q<n>, sent to the person's Inbox at once
//   wf ask --q <n> ["<question>"] --body …                               → replaces q<n>'s unsent message (same q, same key)
//   wf ask --withdraw <n> [--even-if-sent] ["<why>"]                     → q<n>, never sent, withdrawn: no decision recorded
// With --body (or --thread, --reply-to, --attach) the question carries the agent's own Inbox message:
// its markdown (:::question blocks), where it lands, its files. It is recorded before it is sent, and
// sent through the round's transport (inbox.ts), never only in the Inbox. Without "<question>" the
// record's text is the body's first question prompt. A send the Inbox refused leaves q<n> unsent: the
// same words asked again, or `--q <n>`, replace its message instead of opening a second question that
// would wait behind it (2026-11-29, #263 review).
//   wf decide [--q <n>] "<answer, their words>"                          → closes q<n>
//   wf decide --revise [--q <n>] "<what the agreement must now do>"      → the same, and back to `agree`
// `wf prompt` and `wf deliver` refuse while a question is open (openQuestionGate).
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { refuseCaller } from '../refusal.ts';
import { appendDecision, agreementPathOf } from './step.ts';
import { stepHistory } from './friction.ts';
import { people } from '../project.ts';
import { revisionSha } from './agreement.ts';
import { readState, roundFile, toplevelOf, writeState } from './state.ts';
import type { Question, State } from './state.ts';
import { isAssessmentRulingSource } from './agreement.ts';
import { isT1 } from '../gates/agree-inbox.ts';
import { seams } from '../seams.ts';
import { askEnvelope, flagValue, questionPrompt, readBodyArg, replaceableAsk, replyToGap, resolveAttachments, sameAsk, syncAndShow, takeRepeated, threadNameGap, withdrawQuestion } from './inbox.ts';
import type { AskTransport } from './inbox.ts';

const PEOPLE = ['user', ...people];

// Pure: the state with one more open question. The round now waits on the oldest open question's person.
export function addQuestion(state: State, { to, text, dflt = null, source = null }: { to: string; text: string; dflt?: string | null; source?: string | null }, now = new Date().toISOString()): State & { questions: Question[] } {
	const questions: Question[] = [...(state.questions ?? [])];
	const n = Math.max(state.last_question ?? 0, ...questions.map((q) => q.n)) + 1;
	questions.push({ n, to, text, ...(dflt ? { default: dflt } : {}), ...(source ? { source } : {}), asked: now });
	return { ...state, questions, last_question: n, waiting_on: questions[0].to, since: now };
}

// Pure: the state without question n, and the question. With one question open, n may be omitted.
export function closeQuestion(state: State, n: number | null, now = new Date().toISOString(), answer: string | null = null): { question: Question; state: State & { questions: Question[]; answered: Question[] } } {
	const open = state.questions ?? [];
	if (n == null && open.length > 1) throw new Error(`${open.length} questions are open — name one with --q: ${open.map((q) => `q${q.n}`).join(', ')}`);
	const question = n == null ? open[0] : open.find((q) => q.n === n);
	if (!question) throw new Error(`no open question q${n}${open.length ? ` (open: ${open.map((q) => `q${q.n}`).join(', ')})` : ''}`);
	const questions = open.filter((q) => q !== question);
	const answered = [...(state.answered ?? []), { ...question, answer, answered: now }];
	return { question, state: { ...state, questions, answered, waiting_on: questions[0]?.to ?? null, since: now } };
}

// Pure: null, or why the round cannot move on. An open question means someone owes an answer first.
export function openQuestionGate(state: State | null): string | null {
	const open = state?.questions ?? [];
	if (!open.length) return null;
	return `${open.length} open question${open.length > 1 ? 's' : ''} — ${open.map((q) => `q${q.n} → ${q.to}: ${q.text}`).join(' | ')}. Their answer → \`wf decide\` first.`;
}

// Pure: the one-line Question of a BLOCKED.md (prompts/build.md.in).
export function blockedQuestion(text: string): string | null {
	return text.replace(/\r\n/g, '\n').match(/^Question:[ \t]*(.+)$/m)?.[1].trim() || null;
}

// The identity a projected line carries: the recorded question or decision it came from.
export const projectionMarker = (id: string) => `<!-- wf:${id} -->`;

// Pure: BLOCKED.md with the answer under `## Answer`, which the next build agent follows.
export function appendAnswer(blockedText: string, answer: string, date = new Date().toISOString().slice(0, 10), id: string | null = null) {
	const body = blockedText.replace(/\r\n/g, '\n').trimEnd();
	if (id && body.includes(projectionMarker(id))) return `${body}
`;
	const line = `${date} ${answer.trim()}${id ? ` ${projectionMarker(id)}` : ''}`;
	return /^## Answer[ \t]*$/m.test(body) ? `${body}\n${line}\n` : `${body}\n\n## Answer\n${line}\n`;
}

// Pure: `wf status --all` lines under a round.
export function questionLines(state: State | null): string[] {
	return (state?.questions ?? []).map((q) => `? q${q.n} → ${q.to}: ${q.text}${q.default ? ` (default: ${q.default})` : ''}${q.inbox ? ` · ${q.inbox.reply ? (isT1(q) ? 'reply saved — wf next or wf inbox records the T1 verdict' : 'reply saved — wf inbox, then wf decide') : q.inbox.url}` : ''}`);
}

export type Args<V extends string, B extends string> = { positionals: string[] } & { [K in V]?: string } & { [K in B]?: true };

export function parseArgs<V extends string, B extends string = never>(argv: string[], valued: readonly V[], booleans: readonly B[] = []): Args<V, B> {
	const out: { positionals: string[]; [flag: string]: string | true | string[] } = { positionals: [] };
	for (let i = 0; i < argv.length; i++) {
		const name = argv[i].startsWith('--') ? argv[i].slice(2) : null;
		if (name && valued.includes(name as V)) {
			out[name] = flagValue(argv, i++, name, [...valued, ...booleans]);
		} else if (name && booleans.includes(name as B)) out[name] = true;
		else if (name) throw new Error(`unknown flag ${argv[i]}`);
		else out.positionals.push(argv[i]);
	}
	return out as Args<V, B>;
}

function parse<V extends string, B extends string = never>(cmd: string, argv: string[], valued: readonly V[], booleans?: readonly B[]): Args<V, B> {
	try {
		return parseArgs(argv, valued, booleans);
	} catch (e) {
		console.error(`wf ${cmd}: ${(e as Error).message}`);
		refuseCaller();
	}
}

function roundState(cmd: string) {
	const toplevel = toplevelOf();
	const state = readState(toplevel);
	if (!state) {
		console.error(`wf ${cmd}: no round in .wf/state.json — run it in the round's worktree`);
		refuseCaller();
	}
	return { toplevel, state };
}

// Pure: the state with question `ask` and its Inbox envelope, or the open question the same ask already
// recorded (a retry, `reused`), or that question's unsent message replaced by this one (`replaced`: the
// same words to the same person, or `replace` naming it). The envelope is saved with the question, in
// the same write: a send that is interrupted is retried with the identical message and key. Throws why
// an explicit `replace` cannot be replaced (replaceableAsk).
export function addAskedQuestion(state: State, worktree: string, ask: { to: string; text: string; dflt?: string | null; source?: string | null }, transport: AskTransport, now = new Date().toISOString(), replace: number | null = null): { state: State; question: Question; reused: boolean; replaced: boolean } {
	const known = sameAsk(state, worktree, ask, transport);
	if (known && (replace === null || known.n === replace)) return { state, question: known, reused: true, replaced: false };
	const target = replaceableAsk(state, ask, replace);
	if (target) {
		// n and asked stay, so the key stays: a never-sent message under it can be replaced (see replaceableAsk).
		// The refused send's record goes: the new message has not been sent.
		const updated: Question = { ...target, text: ask.text };
		delete updated.inbox_send;
		const question = { ...updated, inbox_message: askEnvelope(worktree, updated, transport) };
		return { state: { ...state, questions: (state.questions ?? []).map((q) => (q === target ? question : q)) }, question, reused: false, replaced: true };
	}
	const next = addQuestion(state, ask, now);
	const asked = next.questions.at(-1)!;
	const question = { ...asked, inbox_message: askEnvelope(worktree, asked, transport) };
	return { state: { ...next, questions: [...next.questions.slice(0, -1), question] }, question, reused: false, replaced: false };
}

// Pure: a question number as `wf ask --q`/`--withdraw` and `wf decide --q` take it (`3` or `q3`), or null.
const questionNumber = (arg: string) => (/^q?\d+$/.test(arg.trim()) ? Number(arg.trim().replace(/^q/, '')) : null);

function runWithdraw(a: { withdraw?: string; 'even-if-sent'?: true; positionals: string[] }, others: boolean): void {
	const n = questionNumber(a.withdraw ?? '');
	if (n === null || others) {
		console.error(n === null ? `wf ask: --withdraw ${a.withdraw} is not a question number` : 'wf ask --withdraw <n> [--even-if-sent] ["<why>"] takes no other flag');
		refuseCaller();
	}
	const { toplevel } = roundState('ask');
	const reason = a.positionals.join(' ').trim() || null;
	const done = { question: null as Question | null };
	try {
		writeState(toplevel, (state) => {
			const result = withdrawQuestion(state, n, reason, undefined, a['even-if-sent'] === true);
			done.question = result.question;
			return result.state;
		});
	} catch (e) {
		console.error(`wf ask --withdraw: ${(e as Error).message}`);
		process.exit(2);
	}
	console.log(`q${n} withdrawn: ${(done.question as Question).text}${reason ? ` (${reason})` : ''} · no decision recorded`);
}

const ASK_VALUED = ['to', 'default', 'body', 'thread', 'reply-to', 'subject', 'q', 'withdraw'] as const;
const ASK_BOOLEANS = ['blocked', 'even-if-sent'] as const;

export async function runAsk(argv: string[]): Promise<void> {
	let attach: string[] = [];
	try {
		({ values: attach, rest: argv } = takeRepeated(argv, 'attach', [...ASK_VALUED, ...ASK_BOOLEANS, 'attach']));
	} catch (e) {
		console.error(`wf ask: ${(e as Error).message}`);
		refuseCaller();
	}
	const a = parse('ask', argv, ASK_VALUED, ASK_BOOLEANS);
	if (a['even-if-sent'] && a.withdraw === undefined) {
		console.error('wf ask: --even-if-sent goes with --withdraw <n> only');
		refuseCaller();
	}
	if (a.withdraw !== undefined) {
		runWithdraw(a, attach.length > 0 || [a.to, a.default, a.body, a.thread, a['reply-to'], a.subject, a.q, a.blocked].some((v) => v !== undefined));
		return;
	}
	const to = a.to ?? 'user';
	if (!PEOPLE.includes(to)) {
		console.error(`wf ask: --to ${to} — one of: ${PEOPLE.join(' ')}`);
		refuseCaller();
	}
	const sending = a.body !== undefined || a.thread !== undefined || a['reply-to'] !== undefined || a.subject !== undefined || attach.length > 0;
	const replace = a.q === undefined ? null : questionNumber(a.q);
	const transportGap = a.q !== undefined && replace === null ? `--q ${a.q} is not a question number`
		: a.q !== undefined && !sending ? '--q <n> replaces the unsent message of q<n>: give the new one with --body (and --thread, --reply-to, --subject, --attach as needed)'
		: !sending ? null
		: to !== 'user' ? `--body, --thread, --reply-to, --subject and --attach send to the person's Inbox: only a question --to user goes there`
		: a.thread !== undefined && a['reply-to'] !== undefined ? '--thread names a new or existing thread, --reply-to answers in the thread of that message: give one'
		: a.thread !== undefined ? threadNameGap(a.thread)
		: a['reply-to'] !== undefined ? replyToGap(a['reply-to'], seams.inbox?.messageIdGap ?? null)
		// The message is the agent's own words: a default not in them never reaches the person, and
		// BLOCKED.md's Question line would record one question while the body asks another.
		: a.body !== undefined && a.default !== undefined ? '--default is not sent with --body: write the default into the body (Recommended: …) and leave --default out'
		: a.body !== undefined && a.blocked ? '--blocked sends BLOCKED.md\'s Question line in the kit\'s message: leave --body out, or ask without --blocked'
		: null;
	if (transportGap) {
		console.error(`wf ask: ${transportGap}`);
		refuseCaller();
	}
	const files = resolveAttachments(attach);
	if ('missing' in files) {
		console.error(`wf ask: --attach ${files.missing} is not a file`);
		refuseCaller();
	}
	const { toplevel, state: before } = roundState('ask');
	const body = a.body !== undefined ? readBodyArg('ask', a.body) : null;
	if (a.body !== undefined && !body?.trim()) {
		console.error('wf ask: --body is empty');
		refuseCaller();
	}
	let text: string | null = a.positionals.join(' ').trim() || (body ? questionPrompt(body) : null)
		|| (before.questions ?? []).find((q) => q.n === replace)?.text || null;
	let source: string | null = null;
	if (a.blocked) {
		const file = roundFile(toplevel, 'BLOCKED.md');
		text = existsSync(file) ? blockedQuestion(readFileSync(file, 'utf8')) : null;
		if (!text) {
			console.error(`wf ask --blocked: ${existsSync(file) ? 'BLOCKED.md has no Question: line' : 'no BLOCKED.md in the round folder'}`);
			process.exit(2);
		}
		source = 'BLOCKED.md';
	}
	if (!text) {
		console.error(`usage: wf ask "<question>" [--to ${PEOPLE.join('|')}] [--default "<default>"] · wf ask --blocked · wf ask ["<question>"] --body <file>|- [--thread <name> | --reply-to <message id>] [--subject "<one line>"] [--attach <path>]... [--q <n> (replaces q<n>'s unsent message)] · wf ask --withdraw <n> [--even-if-sent] ["<why>"]${body ? ' (the body has no :::question block: give the question\'s text)' : ''}`);
		refuseCaller();
	}
	if (!sending) {
		const next = writeState(toplevel, (state) => addQuestion(state, { to, text, dflt: a.default, source }));
		const q = next.questions!.at(-1)!;
		console.log(`q${q.n} → ${to}: ${text}`);
		return;
	}
	const transport: AskTransport = { body, subject: a.subject, thread: a.thread, replyTo: a['reply-to']?.trim(), attachments: files.files };
	const asked = { question: null as Question | null, reused: false, replaced: false };
	try {
		writeState(toplevel, (state) => {
			const result = addAskedQuestion(state, toplevel, { to, text, dflt: a.default, source }, transport, undefined, replace);
			Object.assign(asked, { question: result.question, reused: result.reused, replaced: result.replaced });
			return result.state;
		});
	} catch (e) {
		console.error(`wf ask: ${(e as Error).message}`);
		process.exit(2);
	}
	const q = asked.question as Question;
	const how = asked.replaced ? ` (replaces the unsent message of q${q.n}, same key)`
		: !asked.reused ? ''
		: q.inbox ? ` (already recorded and sent: ${q.inbox.url})`
		: ' (already recorded: sending it again under the same key)';
	console.log(`q${q.n} → ${to}: ${text}${how}`);
	// Recorded first: a transport that is absent or fails leaves the question open in the round.
	if (!seams.inbox) {
		console.log('wf ask: no Inbox here — ask it with the harness question tool, then wf decide');
		return;
	}
	await syncAndShow(toplevel, seams.inbox, { asked: q.n });
}

// A local correction is the round's own fact (state.decisions), beside the agreement's `## Decisions`
// line the build reads. `wf status --inspect` shows it and a resumed build's brief carries it
// (prompt.ts), so a local correction reaches the implementation without a renewed agreement or T1
// (#114). `wf decide --revise` is the other path: a new revision and a fresh T1.
// The state record is written first, in the same transaction that closes the question, and carries the
// operation's identity. The document line is its projection: `projectDecisions` writes it, and writes it
// again after an interruption, never twice (#193).
type Decision = NonNullable<State['decisions']>[number];
const localDecisionId = (decisions: Decision[] = []) => `d${Math.max(0, ...decisions.map((d) => Number(/^d(\d+)$/.exec(d.id ?? '')?.[1] ?? 0))) + 1}`;

// Write each state decision that belongs in the agreement and is not there yet. `recover` (a later
// command finding a gap) leaves revise decisions alone: the agreement they reached has been rewritten.
export function projectDecisions(toplevel: string, { recover }: { recover: boolean }): void {
	const state = readState(toplevel);
	const agreement = agreementPathOf(toplevel, state);
	if (!state || !existsSync(agreement)) return;
	const before = readFileSync(agreement, 'utf8');
	let text = before;
	for (const d of state.decisions ?? []) {
		if (d.doc !== 'agreement' || !d.id || (recover && d.revise)) continue;
		if (text.includes(projectionMarker(d.id))) continue;
		text = appendDecision(text, `${d.text} ${projectionMarker(d.id)}`, d.at.slice(0, 10));
	}
	if (text !== before) writeFileSync(agreement, text);
}

// Write the answer of the build's blocked question into BLOCKED.md when the state records it and the
// file lacks it. Only the latest answer to the question the file asks now, and only when the file was
// not rewritten after the answer: a new block, even with the same Question line, stays open.
export function projectBlockedAnswer(toplevel: string): void {
	const state = readState(toplevel);
	const file = roundFile(toplevel, 'BLOCKED.md');
	if (!state || !existsSync(file)) return;
	const body = readFileSync(file, 'utf8');
	const question = blockedQuestion(body);
	const answered = [...(state.answered ?? [])].reverse().find((q) => q.source?.startsWith('BLOCKED.md'));
	if (!question || !answered || answered.text !== question || answered.answer == null || answered.n === state.blocked_answered) return;
	if (body.includes(projectionMarker(`q${answered.n}`))) return;
	if (answered.answered && statSync(file).mtimeMs > Date.parse(answered.answered) + 1000) return;
	writeFileSync(file, appendAnswer(body, answered.answer, answered.answered?.slice(0, 10), `q${answered.n}`));
}

// Run by the commands that read the working documents (`wf next`, `wf brief`): finish any projection
// an interrupted `wf decide` left behind.
export function recoverProjections(toplevel: string): void {
	projectBlockedAnswer(toplevel);
	projectDecisions(toplevel, { recover: true });
}

export async function runDecide(argv: string[]): Promise<void> {
	const a = parse('decide', argv, ['q'], ['revise']);
	const answer = a.positionals.join(' ').trim();
	if (!answer) {
		console.error('usage: wf decide [--revise] [--q <n>] "<the answer, in their words>"');
		refuseCaller();
	}
	const { toplevel, state } = roundState('decide');
	const agreement = agreementPathOf(toplevel, state);
	if (!(state.questions ?? []).length) {
		if (a.revise) {
			const sha = revisionSha(toplevel, state.class ?? null, state.folder ?? null);
			writeState(toplevel, (state) => reviseState(state, answer, sha));
			console.log('the round is back at agree: `wf next` sends it to a fresh agreement and T1 with this answer');
			return;
		}
		// No question open: a decision nobody was asked for, recorded where the build reads it.
		if (!existsSync(agreement)) {
			console.error(`wf decide: no ${agreement} to record it in`);
			process.exit(2);
		}
		writeState(toplevel, (s) => ({ decisions: [...(s.decisions ?? []), { id: localDecisionId(s.decisions), text: answer, at: new Date().toISOString(), doc: 'agreement' as const }] }));
		projectDecisions(toplevel, { recover: false });
		console.log(`recorded in ${agreement} § Decisions`);
		return;
	}
	const open = state.questions ?? [];
	if (a.q == null && open.length > 1) {
		console.error(`wf decide: ${open.length} questions are open — name one with --q: ${open.map((q) => `q${q.n}`).join(', ')}`);
		process.exit(2);
	}
	const target = a.q == null ? open[0].n : Number(String(a.q).replace(/^q/, ''));
	if (a.q != null && !Number.isInteger(target)) {
		console.error(`wf decide: --q ${a.q} is not a question number`);
		process.exit(2);
	}
	// T1's answer is a verdict on the agreed material, bound to its sha in AGREEMENT-REVIEW.md, not a
	// decision line in the agreement: it is recorded from the person's Inbox reply, or with wf agree --verdict.
	const t1 = open.find((q) => q.n === target && isT1(q));
	if (t1) {
		console.error(`wf decide: q${target} is T1: the person's Inbox reply is its verdict, recorded by wf next or wf inbox. A verdict they gave elsewhere: wf agree <round> --verdict <approved|changes-requested|dismissed> --sha <agreement-sha> --note "<their words>"`);
		process.exit(2);
	}
	// Where the answer is read is checked before the state is written: a missing agreement refuses
	// while the question is still open, instead of closing it with nowhere to record the answer.
	const blocked = open.find((q) => q.n === target)?.source?.startsWith('BLOCKED.md') ?? false;
	const assessmentSource = isAssessmentRulingSource(open.find((q) => q.n === target)?.source);
	// Before the agreement exists (class B/C, step classify) the answer is kept in state.decisions and
	// agree's brief carries it (prompt.ts): `wf next` waits on an open question before dispatching
	// agree, so refusing here deadlocked the round (JX-284, 2026-10-18).
	const preAgreement = !blocked && !assessmentSource && !existsSync(agreement) && (state.step ?? 'classify') === 'classify';
	if (!blocked && !assessmentSource && !preAgreement && !existsSync(agreement)) {
		console.error(`wf decide: no ${agreement} to record q${target}'s answer in`);
		process.exit(2);
	}
	const decided = { question: null as Question | null };
	try {
		writeState(toplevel, (current) => {
			const result = closeQuestion(current, target, undefined, answer);
			decided.question = result.question;
			const said = revisionText(result.question, answer);
			// The answer and its decision record settle together: an interruption after this write leaves
			// both, and the documents are projected from them.
			const line = `${result.question.text} → ${result.question.to}: ${answer}`;
			const keep = blocked || assessmentSource ? result.state : { ...result.state, decisions: [...(result.state.decisions ?? []), { id: `q${result.question.n}`, text: line, at: new Date().toISOString(), ...(existsSync(agreement) ? { doc: 'agreement' as const } : {}), ...(a.revise ? { revise: true as const } : {}) }] };
			return a.revise ? reviseState(keep, said, revisionSha(toplevel, keep.class ?? null, keep.folder ?? null)) : keep;
		});
	} catch (e) {
		console.error(`wf decide: ${(e as Error).message}`);
		process.exit(2);
	}
	const question = decided.question as Question;
	if (blocked) {
		const file = roundFile(toplevel, 'BLOCKED.md');
		writeFileSync(file, appendAnswer(readFileSync(file, 'utf8'), answer, undefined, `q${question.n}`));
		console.log(`q${question.n} closed · answer in ${file} § Answer`);
	} else if (assessmentSource) {
		// An assessment ruling (fix or accept) stays in state: ASSESSMENT.md is the assessment's, not
		// the person's, and `wf next` reads the ruling from `answered` (next.ts).
		console.log(`q${question.n} closed · ruling recorded`);
	} else {
		// No agreement yet (preAgreement): state.decisions is the only home; agree's brief carries it.
		const written = existsSync(agreement);
		projectDecisions(toplevel, { recover: false });
		console.log(written ? `q${question.n} closed · recorded in ${agreement} § Decisions` : `q${question.n} closed · recorded in state.decisions (agree's brief carries it)`);
	}
	if (a.revise) console.log('the round is back at agree: `wf next` sends it to a fresh agreement and T1 with this answer');
}

// Pure: the text `wf decide --revise --q` records in state.revisions for an answered question.
export const revisionText = (question: Pick<Question, 'text' | 'default'>, answer: string) => `${question.text}${question.default ? ` (default: ${question.default})` : ''} → ${answer}`.trim();

// Pure: the state sent back to agree with `text`, an answer saying the agreement must change. `sha` is
// the agreement's material sha at the moment the revision was recorded: the revision is answered only
// when that sha moves, so a session that writes nothing cannot leave the old T1 approval in force.
export function reviseState(state: State, text: string, sha: string | null, now = new Date().toISOString()): State {
	return { ...state, step: 'agree', waiting_on: state.questions?.[0]?.to ?? null, since: now, history: stepHistory(state.history, 'agree', now), revisions: [...(state.revisions ?? []), { text: text.trim(), at: now, sha }] };
}

// Pure: the revisions a fresh agreement has not answered yet — those whose recorded material sha still
// matches the agreement as it stands. A revision without a recorded sha is a malformed state (the only
// producer, `reviseState`, always writes one) and is kept open, never silently discharged: a requested
// change must not vanish because its record is incomplete. `wf next` dispatches `agree` while any is
// open, so the round cannot build on the old T1.
export function openRevisions(revisions: { text: string; at: string; sha?: string | null }[] = [], currentSha: string | null) {
	return revisions.filter((r) => r.sha === undefined || r.sha === currentSha);
}

// Pure: the Asks a person answered against the default the agreement was written for. `wf next` sends
// those back to agree before a build (a default is what the agreement assumed).
export function overruledAsks(answered: Question[] = []): Question[] {
	const same = (a: string, b: string) => a.trim().replace(/\.$/, '').toLowerCase() === b.trim().replace(/\.$/, '').toLowerCase();
	return answered.filter((q) => q.default && !same(q.answer ?? '', 'default') && !same(q.answer ?? '', q.default));
}
