#!/usr/bin/env node
// state.ts — <git-toplevel>/.wf/state.json, the one file a round's commands share.
// step.ts owns wf_version/round/class/base/step/waiting_on/since; `wf new --id` adds id + folder;
// `wf ask`/`wf decide` own questions/answered/revisions; `wf next` owns repairs.
// writeState serializes every read-modify-write against the other wf processes on this worktree and
// replaces the file with one rename; readState tells a missing round (null) from a corrupt one (it
// throws). See the comments on writeState and CorruptStateError (issue #107).
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { baseBranch, roundsDir } from '../project.ts';
import { wfCommand } from '../paths.ts';
import { noteRoundChanged } from '../seams.ts';
import { postCompletionGap } from './post-completion.ts';
import type { PostCompletion } from './post-completion.ts';
import { deliveryReceiptGap } from './delivered-round.ts';
import type { DeliveryReceipt } from './delivered-round.ts';
import { correctionStateGap } from './corrections.ts';
import type { RoundCorrection } from './corrections.ts';
import type { MergeAttempt } from '../gates/deliver.ts';
import { approvalCarryGap } from '../gates/approval-carry.ts';
import type { ApprovalCarry } from '../gates/approval-carry.ts';
import { mergedBaseResultGap } from '../gates/merged-base.ts';
import type { MergedBaseResult } from '../gates/merged-base.ts';

export type RoundClass = 'A' | 'B' | 'C';
// The latest received answer in its thread's message order; transport alone grants no authority.
// `answers`: the choices the person sent on the asked message's question cards, when the transport has
// them (Plannotator: the card's sent answer). T1 reads its verdict from them (agree-inbox.ts); a
// transport without them leaves the verdict to be recorded by hand.
export type QuestionReply = { ref: string; text: string; sequence: number; answers?: QuestionAnswer[] };
export type QuestionAnswer = { prompt: string; selected: string[] };
// One Inbox message as wf sends it. `key` is its idempotency key: the same key never posts twice.
// Without `thread` and `reply_to` the message opens a thread named `key`. `supersedes`: earlier
// messages whose open questions this one replaces (a T1 sent again for changed material), so their
// cards close instead of waiting on the person.
export type InboxEnvelope = { key: string; subject: string; body: string; thread?: string; reply_to?: string; attachments?: string[]; supersedes?: string[] };
// A question `wf ask` opened; `wf decide` moves it to `answered` with its answer (ask.ts).
export type Question = {
	n: number; to: string; text: string; default?: string; source?: string; asked: string; answer?: string | null; answered?: string;
	// Save the exact envelope before sending: a retry after a wf update must reuse the old template.
	// `wf ask --body` writes the agent's own envelope (its markdown, a thread name or the message it
	// replies to, attachments) at once; plain `wf ask` gets the kit's template from `wf inbox`.
	inbox_message?: InboxEnvelope;
	// The transport reference survives a session restart; a received reply is not yet a round ruling.
	inbox?: { ref: string; url: string; reply?: QuestionReply };
	// The last send of `inbox_message` that has no `inbox` ref yet, written before the transport is called.
	// Without `outcome` the send is in flight or its process died: like 'unknown', the message may be in the
	// Inbox, so it is neither replaced nor withdrawn until a retry says (#266 review SF1). 'not-sent': the
	// transport refused it or never reached the Inbox. 'key-used': its key already holds an earlier message.
	inbox_send?: { at: string; outcome?: 'not-sent' | 'key-used' | 'unknown'; code?: string };
};
// Pure: why q's last send may have put its message in the Inbox although wf holds no ref, or null. A send in
// flight or one whose process died has no outcome yet; 'unknown' and 'key-used' were said by the transport.
export function sendInDoubt(q: Question): string | null {
	const send = q.inbox_send;
	if (q.inbox || !send || send.outcome === 'not-sent') return null;
	return send.outcome === 'key-used' ? `q${q.n}'s key already holds an earlier message in the Inbox (send at ${send.at}): the person has it`
		: send.outcome === 'unknown' ? `q${q.n}'s last send (${send.at}) ended without an answer: it may be in the Inbox, and the person may have it`
		: `q${q.n}'s send at ${send.at} is in flight or its process died: it may be in the Inbox, and the person may have it`;
}

// .wf/state.json. Every field is optional: each command writes only its own (writeState merges),
// and a hand-cut worktree has only what `wf step` wrote.
// `wf_version` is the runtime that wrote the state (2 = the smaller route, #110/#111). A state from
// an older runtime is refused before mutation, never silently reinterpreted (finish-before-release).
/** How `wf review --done` recorded the final T2 approval (State.t2_approval). */
// `review_sha`: the approved section of REVIEW.md as --done read it (agent-t2.ts approvalSectionSha); absent on
// records from before it existed.
/** One `wf ticket` change: the ticket ids before and after (`none` for no ticket), and when. */
export type TicketChange = { from: string; to: string; at: string };

export type T2Approval = ({ by: 'inbox'; ref: string } | { by: 'agent'; thread: string } | { by: 'chat' }) & { content_sha: string | null; review_sha?: string };

export type State = {
	wf_version?: number;
	round?: string;
	class?: RoundClass | null;
	base?: string | null;
	step?: string;
	waiting_on?: string | null;
	since?: string;
	history?: { step: string; at: string }[];
	id?: string;
	ids?: string[];
	/** The round has no tracker ticket, as `wf ticket none` said: no tracker note, nothing to post, whatever
	 * its id or branch names (#275 follow-up: a round started with a wrong `--id`). */
	ticketless?: true;
	/** Each `wf ticket` change, oldest first: REVIEW.md's header and the PR body show them (#276 review M1). */
	ticket_changes?: TicketChange[];
	folder?: string;
	made_by?: string;
	// Who opened the worktree (seams.opener, at `wf new`), so a tool beside wf can show which agent it belongs to.
	opened_by?: Record<string, string>;
	// The host thread that runs the round as a subagent (T3: its T3CODE_THREAD_ID; Pi Roam: `pi-roam:<session>/main`), recorded by `wf new` when it
	// adopts that thread's own checkout. Only this thread is told to run the round itself; the assessor and T2
	// agent it starts are subagents too, and get only their own text (plugin/t3-round.ts, #275 review 5).
	round_thread?: string;
	/** Made by `wf new` in a T3 subagent, adopted or not: its T2 and checkpoint approvals follow the T3 rules
	 * whatever a later caller's environment says (gates/review.ts isT3Round; #275 re-review 2, M3). */
	t3?: true;
	/** Made by `wf new --inbox-only`: the round's T2 and checkpoint approvals follow the T3 rules (the person's
	 * Inbox reply only; an agent's T2 needs a thread its harness confirms, as T3 and Pi Roam do), from a
	 * harness that is not T3. Outside T3 a hand-written verdict in the chat otherwise stands as the person's, which
	 * lets the round's own agent approve itself (Pi Roam rounds, 2026-12-21). */
	approvals?: 'inbox';
	/** The threads that ran this round before `wf claim` gave it to another: none of them may approve its T2 (#275 re-review M2). */
	former_round_threads?: string[];
	/** The T3 threads, other than the one recorded as running the round, that ran its build commands (`wf brief
	 * agree`, `wf brief build`, a command-line `wf step` but classify): none of them may approve its T2 (#275 re-review 3, M1). */
	builder_threads?: string[];
	/** The final T2 approval as `wf review --done` recorded it, the only writer of step pr: by the person's Inbox
	 * reply (`ref`, the review message), an agent (`thread`, as T3 confirmed it) or the person in the chat outside
	 * T3; `content_sha`, the approved content. deliver requires it in a T3 round (#275 re-review 3, H1). */
	t2_approval?: T2Approval;
	// The phase worker's harness session, as a reference (round/session.ts): recorded when its brief
	// runs (pi's PI_SESSION_ID/PI_SESSION_FILE) or its own Claude hook fires (the subagent's agent_id /
	// agent_transcript_path, never the main session's fields), so the round names the worker rather than
	// the parent session. A reference, never the transcript's content.
	session?: { harness: string; id: string; transcript: string | null; step: string | null; at: string };
	entry?: string;
	// `wf new --here` made a checkout the session host created (T3's subagent worktree) the round:
	// `from` is the branch the host named it, `branch` the round's name wf renamed it to. The host owns
	// the folder: reap releases the stack and the project's resources and leaves the checkout.
	adopted?: { from: string; branch: string; at: string };
	// The base port this round's stack uses when the one its branch hashes to was held by another
	// process (worktrees/port-claim.ts); absent while the hashed port is the round's.
	port?: number;
	check?: boolean;
	// Autonomous repairs of the current build, bounded by MAX_REPAIRS.
	repairs?: number;
	// The report present at the last assess handoff; an unchanged report is not a new judgment.
	assessment_baseline?: { file: string; sha: string | null };
	/** Why the current build was requested; handoff gaps can clear without another build. */
	build_reason?: { kind: 'work' | 'handoff'; text: string } | null;

	questions?: Question[];
	answered?: Question[];
	// Questions the agent withdrew before they were sent (`wf ask --withdraw`): kept for the record, never a
	// decision, so `wf next` and the agreement never read them as an answer (2026-11-29, #263 review).
	withdrawn?: (Question & { withdrawn: string; reason?: string })[];
	// Answers that say the agreement must change (`wf decide --revise`, ask.ts): each carries the
	// agreement material sha at the moment it was recorded, so it is open until that sha moves. `wf next`
	// sends the round back to agree while any is open (agree.ts). `sha` is required: the only producer
	// (ask.ts `reviseState`) always writes it (`null` at worst), so a revision without one is a malformed
	// state, not a migration (N-6).
	revisions?: { text: string; at: string; sha: string | null }[];
	// The BLOCKED.md question whose `## Answer` a build has already resumed from, so a build that comes
	// back still blocked asks the person again instead of looping (next.ts).
	blocked_answered?: number;
	// Local corrections `wf decide` recorded where the build reads them (the agreement's
	// `## Decisions`): the round's explicit fact, so a resumed build's brief carries them without a
	// renewed agreement (#114). A correction that changes agreed behavior is `revisions` instead.
	// `id` is the operation's identity (`q<n>` for an answered question, `d<k>` for a local decision):
	// the marker its document line carries, so a retry or recovery never appends it twice (ask.ts).
	// `doc: 'agreement'` marks one that belongs in the agreement's `## Decisions`; `revise` ones are
	// carried by `revisions` and are not re-projected after the agreement is rewritten.
	decisions?: { text: string; at: string; id?: string; doc?: 'agreement'; revise?: true }[];
	/** Authored instructions retain their own lifecycle, independent of the review verdict. */
	corrections?: RoundCorrection[];
	/** Resume unchanged approval only after explicit disposition of the interrupted work. */
	correction_return_to?: 'pr' | null;
	/** Final merge authorization survives uncertain remote outcomes and racing corrections. */
	merge_attempt?: MergeAttempt | null;
	last_question?: number;
	// Messages the round sent into an Inbox thread that expect no reply (`wf inbox --reply-to`): the
	// record of what the agent said in a thread wf opened, by idempotency key, so a retry reuses it.
	inbox_notes?: { key: string; reply_to: string; ref: string; url: string; at: string }[];
	// Legacy setup token retained for reading older state; show now verifies the live scenario.
	t2_setup?: string;
	// The tracker note `wf deliver` wrote, from the worktree's top: `wf next` reads which of its
	// sections are posted (src/round/next.ts, unpostedSections).
	note?: string;
	/** The remote PR, exact merged head and product identity; follow-ups get a fresh round. */
	delivery?: DeliveryReceipt;
	/** Published open PR, separate from confirmed merge evidence. */
	pr_handoff?: DeliveryReceipt;
	/** The person's merge request wf sent for that handoff's head (src/gates/merge-card.ts). */
	merge_card?: { key: string; url: string; head: string; ref: string; link: string; at: string };
	/** Confirmed post-merge obligations, independent of notification marks. */
	post_completion?: PostCompletion;
	/** An observed OPEN published candidate; its presence alone permits repair of that candidate. */
	pr_repair?: { readonly url: string; readonly head: string } | null;
	/** T2's approval carried across deliver's rebase onto a moved base, identical patch only (approval-carry.ts). */
	approval_carry?: ApprovalCarry;
	/** The round's record as deliver published it to the project's records repository (records.ts): that commit and the record's tree. */
	records?: { sha: string; tree: string };
	/** The full check of the base a confirmed merge landed on (merged-base.ts); detection only. */
	merged_base_check?: MergedBaseResult;
	// When a person last re-read the ticket against the round's paperwork after it changed
	// (`wf post --ticket-reread`): changes before it are read; the round's first step is the baseline
	// until then (projects/jewelryx/ticket-changes.ts).
	ticket_read?: string;
};

// One `git rev-parse` per folder per process: a command asks for it several times, and a process start costs ~50-600 ms on Windows.
// A failure (not a checkout) is not cached; a folder does not move to another checkout while a command runs.
// Hidden: run.ts calls it before every command, also in the console-less `serve --foreground`, where an
// unhidden git opened a git.exe terminal window at every server start on Windows (2026-12-20).
const toplevels = new Map<string, string>();
export function toplevelOf(cwd = process.cwd()): string {
	const known = toplevels.get(cwd);
	if (known) return known;
	const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', cwd, windowsHide: true }).trim();
	toplevels.set(cwd, top);
	return top;
}

// The ref a round's committed diff is measured against: the round's own base, else the project's
// origin base branch. `base` is the merge-base with HEAD, or null when the ref does not resolve — the
// round's committed range is then unknown, and every caller must fail closed rather than bless a
// committed product change it cannot see (N-1, #109).
export function resolveRoundBase(toplevel: string, state: State | null): { ref: string; base: string | null } {
	const ref = state?.base ?? `origin/${baseBranch}`;
	const run = spawnSync('git', ['-C', toplevel, 'merge-base', ref, 'HEAD'], { encoding: 'utf8' });
	return { ref, base: run.status === 0 ? (run.stdout ?? '').trim() : null };
}

// The runtime that reads and writes a round's state. A state from an older one is refused before any
// command mutates it (finish-before-release, #110): the new route cannot read the old fields, and a
// silent reinterpretation would corrupt a half-finished round. A genuine read-only inspection may
// still report it; every mutating command refuses (run.ts).
// 3 (2026-10-18) removed the executable-unit runtime (build-units.ts, state.slices). A version-2 state
// that holds no unit progress carries only fields this runtime reads, so it keeps working (JX-1069 was
// mid-T2 at version 2 when this cut shipped); one that holds `slices` is refused by readState.
// 4 adds correction/merge authority that older runtimes would ignore. New readers accept 2/3
// without removed unit state; writers carrying the new facts mark 4 so old readers fail closed.
// 5 fences published-candidate corrections; version 4 would route them to build without reconciliation.
// 6 separates notification from post-merge completion. Caller-bound commands of an older wf refuse it
// via legacyStateGap, but a shipped older reap that reads *another* checkout's target does not consult
// that target version (#191 R4, measured non-destructively): cleanup therefore requires the wf that
// wrote 6, as the guarantee Shay ruled for rather than an unqualified old-copy fence.
export const WF_STATE_VERSION = 6;
// The steps the smaller route removed (#111/#112/#113). A round parked at one is an old round: it must
// finish on the installed wf that made it, and this wf refuses to reinterpret it.
const OLD_ROUTE_STEPS = ['research', 'plan', 'design', 'implement'];
export function legacyStateGap(state: State | null): string | null {
	if (!state) return null;
	if (state.wf_version === WF_STATE_VERSION) return null;
	// Version 2 without `slices` (readState refuses that field) is readable here and is accepted, so a
	// protocol cut does not strand rounds that hold no removed progress. A newer or hand-edited version
	// is refused before a mutating command touches it, as is a versionless old round (even parked at a
	// step the two routes share, like classify or review).
	if (state.wf_version === 2 || state.wf_version === 3 || state.wf_version === 4 || state.wf_version === 5) return null;
	if (typeof state.wf_version === 'number') return `this round's state names wf version ${state.wf_version}, not ${WF_STATE_VERSION} — finish it on that wf, then start a new round`;
	const at = state.step && OLD_ROUTE_STEPS.includes(state.step) ? ` (step "${state.step}")` : '';
	return `this round's state is from an older wf (no wf_version${at}): finish it on the installed wf that made it, then start a new round — this wf refuses to reinterpret old state (finish-before-release, #110)`;
}

export function stateFile(toplevel: string) {
	return join(toplevel, '.wf', 'state.json');
}

const sleepMs = (ms: number): void => {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

// A sleep jittered a little, so two processes polling on a fixed interval cannot phase-lock — a fixed
// 20ms rename retry against a process reading state.json on a fixed 1ms timer collided on every
// attempt for over a second on Windows (2026-10-09), and the write never landed.
const jitteredSleepMs = (min: number, spread: number): void => sleepMs(min + Math.floor(Math.random() * spread));

// A round's state.json that exists but is not the round's state: empty, half-written, or hand-edited.
// It is not "no round here" — treating it that way let a later command write a partial object over a
// round that was only one bad write away from whole (issue #107). wf refuses and says which file.
export class CorruptStateError extends Error {
	constructor(file: string, reason: string) {
		super(`corrupt round state: ${file} is not the round's state (${reason}) — restore it from git, or delete it and run \`wf step <step>\` to start the round over`);
		this.name = 'CorruptStateError';
	}
}

// Null only when there is no state file here (ENOENT). A file that does not parse throws
// CorruptStateError, so a command reports the round instead of replacing it (issue #107). A read a
// concurrent rename briefly refuses (EPERM/EACCES/EBUSY on Windows) is retried: the file is there and
// complete — the writer never truncates it — so a reader waits the rename out rather than report a
// round it could not see.
export function readState(toplevel: string): State | null {
	const file = stateFile(toplevel);
	const deadline = Date.now() + 500;
	let text: string;
	for (;;) {
		try {
			text = readFileSync(file, 'utf8');
			break;
		} catch (e) {
			const code = (e as NodeJS.ErrnoException).code;
			if (code === 'ENOENT') return null; // no round here yet
			if ((code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') || Date.now() >= deadline) throw e;
			jitteredSleepMs(1, 4);
		}
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (e) {
		throw new CorruptStateError(file, e instanceof Error ? e.message : String(e));
	}
	if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new CorruptStateError(file, 'it is not a JSON object');
	if ('assessment_baseline' in parsed) {
		const baseline = parsed.assessment_baseline;
		if (baseline === null || typeof baseline !== 'object' || !('file' in baseline) || typeof baseline.file !== 'string' || baseline.file !== 'ASSESSMENT.md' || !('sha' in baseline) || (baseline.sha !== null && (typeof baseline.sha !== 'string' || !/^[a-f0-9]{64}$/.test(baseline.sha)))) throw new CorruptStateError(file, 'invalid assessment_baseline');
	}
	if ('build_reason' in parsed && parsed.build_reason !== null) {
		const reason = parsed.build_reason;
		if (typeof reason !== 'object' || !('kind' in reason) || (reason.kind !== 'work' && reason.kind !== 'handoff') || !('text' in reason) || typeof reason.text !== 'string' || !reason.text.trim()) throw new CorruptStateError(file, 'invalid build_reason');
	}
	if ('corrections' in parsed) {
		const gap = correctionStateGap(parsed.corrections);
		if (gap) throw new CorruptStateError(file, gap);
	}
	if ('correction_return_to' in parsed && parsed.correction_return_to !== null && parsed.correction_return_to !== 'pr') throw new CorruptStateError(file, 'invalid correction_return_to');
	if ('merge_attempt' in parsed && parsed.merge_attempt !== null) {
		const attempt = parsed.merge_attempt;
		if (typeof attempt !== 'object' || Array.isArray(attempt) || !('url' in attempt) || typeof attempt.url !== 'string' || !/^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+$/.test(attempt.url) || !('head' in attempt) || typeof attempt.head !== 'string' || !/^[a-f0-9]{40}$/.test(attempt.head) || !('contentSha' in attempt) || typeof attempt.contentSha !== 'string' || !/^tree:[a-f0-9]{40}$/.test(attempt.contentSha) || !('correctionsSha' in attempt) || typeof attempt.correctionsSha !== 'string' || !/^[a-f0-9]{64}$/.test(attempt.correctionsSha) || !('at' in attempt) || typeof attempt.at !== 'string' || !Number.isFinite(Date.parse(attempt.at))) throw new CorruptStateError(file, 'invalid merge_attempt');
	}
	if ('pr_handoff' in parsed) {
		const gap = deliveryReceiptGap(parsed.pr_handoff);
		if (gap) throw new CorruptStateError(file, `invalid PR handoff: ${gap}`);
	}
	if ('merge_card' in parsed) {
		const card = parsed.merge_card;
		const text = (k: string) => card !== null && typeof card === 'object' && k in card && typeof (card as Record<string, unknown>)[k] === 'string' && Boolean((card as Record<string, string>)[k]);
		if (!['key', 'url', 'head', 'ref', 'link', 'at'].every(text)) throw new CorruptStateError(file, 'invalid merge_card');
	}
	if ('pr_repair' in parsed && parsed.pr_repair !== null) {
		const repair = parsed.pr_repair;
		if (typeof repair !== 'object' || Array.isArray(repair) || !('url' in repair) || typeof repair.url !== 'string' || !/^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+$/.test(repair.url) || !('head' in repair) || typeof repair.head !== 'string' || !/^[a-f0-9]{40}$/.test(repair.head)) throw new CorruptStateError(file, 'invalid published repair observation');
	}
	// No version bump: an older wf ignores both. Without the carry its deliver refuses the rebased
	// identity (closed); without the result its `wf next` says plain done (a lost report, no wrong action).
	// No version bump: an older wf ignores it, and only a project with a records repository writes it.
	if ('records' in parsed) {
		const r = parsed.records;
		if (r === null || typeof r !== 'object' || Array.isArray(r) || !('sha' in r) || typeof r.sha !== 'string' || !/^[a-f0-9]{40}$/.test(r.sha) || !('tree' in r) || typeof r.tree !== 'string' || !/^[a-f0-9]{40}$/.test(r.tree)) throw new CorruptStateError(file, 'invalid records receipt');
	}
	if ('approval_carry' in parsed) {
		const gap = approvalCarryGap(parsed.approval_carry);
		if (gap) throw new CorruptStateError(file, gap);
	}
	if ('merged_base_check' in parsed) {
		const gap = mergedBaseResultGap(parsed.merged_base_check);
		if (gap) throw new CorruptStateError(file, gap);
	}
	if ('post_completion' in parsed) {
		const gap = postCompletionGap(parsed.post_completion);
		if (gap) throw new CorruptStateError(file, gap);
	}
	if ('delivery' in parsed) {
		const gap = deliveryReceiptGap(parsed.delivery);
		if (gap) throw new CorruptStateError(file, gap);
	}
	// A state that still carries executable-unit progress is an old (version 2) round: the runtime is
	// gone and the field is not silently ignored. `legacyStateGap`/this guard make the round finish on
	// the installed wf that made it (finish-before-release, #110).
	if ('slices' in parsed) throw new CorruptStateError(file, 'it carries executable-unit progress (slices) from the removed unit runtime — finish that round on the installed wf that made it, then start a new round');
	return parsed as State;
}

// Every file a person reads (SPEC, SPEC-REVIEW, REVIEW, BLOCKED…) lives in the round folder and is
// committed with the fix. Until 2026-09-23 SPEC, SPEC-REVIEW and REVIEW sat at the worktree root,
// where they were rarely committed and reap lost them.
export function roundFile(toplevel: string, name: string) {
	return join(toplevel, readState(toplevel)?.folder ?? '', name);
}

// An updater is handed the state as it is under the write lock and returns the fields to write. A
// nested collection is built from `current` inside it, never from a map copied before the lock: a
// concurrent brief's `briefs` key, or a concurrent `wf ask`'s question, still lands (issue #107).
// There is no patch parameter a caller could put an old copied map in — the old shape let a later
// write replace a whole collection from a read that predated it, which is the lost update this fixes.
// `writeState` refuses a copied `State` object outright, so that shape cannot come back by accident.
// The updater is handed its own copy of `current`: a callback that mutates it cannot rewrite the
// snapshot state.ts keeps, and cannot smuggle the mutation into the write.
// An updater still replaces the field it returns whole.
//
// A write is serialized against every other wf process on this worktree with .wf/state.json.lock, and
// the new state replaces the old with one rename: a reader sees the old state or the new one, never a
// half-written file (issue #107).
export type StateUpdater = (current: State) => State;

// How long a command waits for a live writer's lock before refusing with the lock's path.
const LOCK_WAIT_MS = 15_000;

// Pure: whether `pid` is a live process. process.kill(pid, 0) sends nothing and reports the process
// table: ESRCH is gone, EPERM is alive but not ours (the check works on Windows too).
function processIsAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === 'EPERM';
	}
}

// Pure: whether the process holding `lock` is gone. The lock names its owner's pid, and the process
// table decides: only a pid that is provably not alive makes a lock stale. Elapsed time never does — a
// clock step, or a live writer paused for five minutes, cannot be told from a dead one by age, and
// taking its lock puts two writers on the state (2026-10-09, issue #107). The old hard bound did
// exactly that to a live writer five minutes into an update. A lock whose content will not read is not
// stale either: writeState publishes the lock complete (publishLock below), so a partial lock is not a
// writer of ours and is not ours to take. A pid the OS reused after a writer died therefore fails
// closed: the command refuses after LOCK_WAIT_MS and names the file, and a person removes it.
// Our own pid is stale: reentry is refused in writeState, so this process is not inside another write,
// and the lock is the leftover of a release that lost a Windows sharing race (release never throws).
// Exported for state.selfcheck.ts: the interruption arms assert this before a write recovers.
export function stateLockIsStale(lock: string): boolean {
	let owner: { pid?: number } | null;
	try {
		owner = JSON.parse(readFileSync(lock, 'utf8')) as { pid?: number } | null;
	} catch {
		// Gone (the acquire loop takes it), or unreadable under a sharing race: neither proves an owner
		// is gone. Waiting the race out is the caller's job; stealing is not an option worth an owner.
		return false;
	}
	if (typeof owner?.pid !== 'number') return false;
	if (owner.pid === process.pid) return true;
	return !processIsAlive(owner.pid);
}

// The lock for one worktree's state, held for one read-modify-write. Its name is created by the atomic
// link in publishLock and its body names the writer whose death makes it stale (stateLockIsStale);
// release removes it, which a killed writer cannot do, so a lock whose pid is gone is reclaimed.
//
// Reclaim is serialized by a second file, the acquisition guard (`.lock.acquiring`). Without it two
// commands could both read the same gone pid and both remove its lock: the slower then removed the
// faster's fresh LIVE lock and published its own, and two live writers held the state (2026-10-09,
// issue #107). A reclaimer takes the guard, re-reads the state lock, and removes it only if it is
// still gone — the decision made before the guard is discarded. No reclaim can touch another command's
// lock, because a lock is only removed while its owner is provably gone. The guard is never stolen:
// a holder paused inside reclaim cannot be told from one killed inside it, so an abandoned guard fails
// closed and is named for manual removal (see the LOCK_WAIT_MS error). That window is only a process
// killed between taking the guard and removing the stale lock; once the lock is gone, an abandoned
// guard blocks nothing, because the next command creates the lock without needing the guard. A writer
// killed mid-update holds only the state lock, whose gone pid is reclaimed automatically.
const LOCK_CONTENDED = new Set(['EEXIST', 'EPERM', 'EACCES', 'EBUSY']);

let tempSeq = 0;

// Write a complete lock body to a unique temp beside `path`; publishLock links that temp at `path`.
// The lock's name never exists before its content does, so no reader can meet an empty lock and have
// to guess between a writer about to publish its pid and one killed before it (issue #107).
function writeLockBody(path: string, body: object): string {
	const temp = `${path}.${process.pid}.${++tempSeq}.tmp`;
	writeFileSync(temp, JSON.stringify(body));
	return temp;
}

// Atomic create-if-absent of a complete body at `path`: false when the name is taken (or deleted under
// a Windows sharing race), never a partial `path`. Any other error is real and thrown.
function tryLink(temp: string, path: string): boolean {
	try {
		linkSync(temp, path);
		return true;
	} catch (e) {
		if (LOCK_CONTENDED.has((e as NodeJS.ErrnoException).code ?? '')) return false;
		throw e;
	}
}

// Publish a complete body at `path`; false on contention. Windows reports a lost create race as
// EPERM/EACCES/EBUSY as well as EEXIST — a writer loop threw EPERM on 4 of 40 runs of the state
// selfcheck's race arm before this (2026-10-09) and lost that writer's update — so all four are
// contention here, not a verdict.
function publishLock(path: string, body: object): boolean {
	const temp = writeLockBody(path, body);
	try {
		return tryLink(temp, path);
	} finally {
		try { rmSync(temp, { force: true }); } catch { /* a temp is never the lock it was linked at */ }
	}
}

// Pure: whether `path` is still this acquisition's lock — its pid and its token. Release that finds a
// newer owner's lock must leave it alone: PID alone would let a handle delete a lock it no longer
// holds (2026-10-09, issue #116's owner-lock).
function lockIsOurs(path: string, token: string): boolean {
	try {
		const held = JSON.parse(readFileSync(path, 'utf8')) as { pid?: number; token?: string } | null;
		return held?.pid === process.pid && held?.token === token;
	} catch {
		// Gone, or unreadable under a sharing race: nothing this acquisition can prove it still owns.
		return false;
	}
}

// Remove a lock file, retrying the Windows sharing races a reader or creator causes. Never throws: a
// release that fails is retried by the stale rule (our own pid), not by failing the write it released.
function removeFile(path: string): void {
	for (let i = 0; i < 30; i++) {
		try { rmSync(path, { force: true }); return; } catch (e) {
			// A gone file is not an error (force covers it); a sharing race is retried; anything else says
			// this process may not remove it, which the next command's stale rule handles.
			if (!LOCK_CONTENDED.has((e as NodeJS.ErrnoException).code ?? '')) return;
			jitteredSleepMs(2, 13);
		}
	}
}

function acquireStateLock(toplevel: string): () => void {
	const lock = `${stateFile(toplevel)}.lock`;
	const guard = `${lock}.acquiring`;
	const owner = { pid: process.pid, at: new Date().toISOString(), token: randomUUID() };
	// One complete body for this acquisition; every link of it is the atomic create the name needs.
	const temp = writeLockBody(lock, owner);
	const deadline = Date.now() + LOCK_WAIT_MS;
	const release = () => { if (lockIsOurs(lock, owner.token)) removeFile(lock); };
	try {
		for (;;) {
			if (tryLink(temp, lock)) return release;
			// Another command holds it. A gone owner is reclaimed under the guard; a live one is waited
			// for, and the command refuses rather than block the round forever.
			if (stateLockIsStale(lock) && publishLock(guard, { pid: process.pid, at: owner.at })) {
				try {
					// Re-read under the guard: only a lock that is still gone is removed. A live lock another
					// reclaimer just published is left for its owner (the stale-observer race, issue #107).
					if (stateLockIsStale(lock)) removeFile(lock);
				} finally {
					removeFile(guard);
				}
				// Publish outside the guard: the link above is atomic, so it alone decides the owner. A
				// process killed here leaves no lock (the caller takes it), not a lock that blocks a later one.
				continue;
			}
			if (Date.now() >= deadline) throw new Error(`wf: another command is writing .wf/state.json (${lock}); waited ${LOCK_WAIT_MS / 1000}s — if that command is gone, delete ${lock}, and any ${guard} left by a killed acquisition`);
			jitteredSleepMs(1, 4);
		}
	} finally {
		removeFile(temp);
	}
}

// A rename replaces the old state in one step on every supported platform (MoveFileEx on Windows), so
// a reader never sees a partial file. Windows refuses the rename while another process holds the
// target open (a concurrent read), sometimes for hundreds of ms; retry with a jittered backoff until
// a deadline instead of losing the write (a fixed interval phase-locks with a fixed-interval reader
// and never lands; measured on Windows, 2026-10-09).
const RENAME_DEADLINE_MS = 3_000;

function replaceStateFile(temp: string, target: string): void {
	const deadline = Date.now() + RENAME_DEADLINE_MS;
	for (;;) {
		try {
			renameSync(temp, target);
			return;
		} catch (e) {
			const code = (e as NodeJS.ErrnoException).code;
			if ((code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') || Date.now() >= deadline) throw e;
			jitteredSleepMs(2, 18);
		}
	}
}

function writeStateFileAtomically(toplevel: string, state: State): void {
	const target = stateFile(toplevel);
	const temp = `${target}.${process.pid}.${++tempSeq}.tmp`;
	try {
		writeFileSync(temp, JSON.stringify(state, null, 2) + '\n');
		replaceStateFile(temp, target);
	} catch (e) {
		try { rmSync(temp, { force: true }); } catch { /* the temp of a failed write is never the round's state */ }
		throw e;
	}
}

// The worktrees this process is inside a writeState for. writeState is synchronous and an updater
// must not write state again: the inner call would meet this process's own lock, read our own pid as
// stale (stateLockIsStale), remove the outer write's lock, and land its patch on an old read
// (2026-10-09, issue #107). Keyed by the state file, so two worktrees in one process are still fine.
const writing = new Set<string>();

// Merge: every writer keeps the fields it does not own, read and written under the state lock.
export function writeState(toplevel: string, update: StateUpdater): State {
	// The updater is the only write shape; the old copied-`State` patch is refused here rather than
	// written over newer nested state it cannot see (issue #107).
	if (typeof update !== 'function') throw new Error('wf: writeState takes an updater function(current), not a copied state object (issue #107)');
	// Reentry: an updater that writes state again would take the outer write's own lock and remove it
	// (the stale rule reads our pid), and the outer patch would land on an old read. Refuse it.
	const key = stateFile(toplevel);
	if (writing.has(key)) throw new Error(`wf: writeState is already running for ${toplevel}; an updater must not write state (issue #107)`);
	mkdirSync(join(toplevel, '.wf'), { recursive: true });
	writing.add(key);
	let written: State;
	let moved = false;
	try {
		const release = acquireStateLock(toplevel);
		try {
			// The updater gets its own copy of `current`: a callback that mutates it cannot rewrite the
			// snapshot state.ts keeps, and cannot smuggle the mutation into the write.
			const before = readState(toplevel);
			const current = before ?? {};
			const patch = update(structuredClone(current));
			const state: State = { ...current, ...patch };
			// The capability boundary is the write of durable authority, not a later step command:
			// old wf must refuse a correction admitted before the agent has run next (#150).
			if ((state.corrections?.length || state.merge_attempt || state.pr_repair || state.post_completion) && (state.wf_version === undefined || state.wf_version === 2 || state.wf_version === 3 || state.wf_version === 4 || state.wf_version === 5)) state.wf_version = WF_STATE_VERSION;
			writeStateFileAtomically(toplevel, state);
			written = state;
			moved = before?.step !== state.step || (before?.waiting_on ?? null) !== (state.waiting_on ?? null)
				|| before?.pr_handoff?.url !== state.pr_handoff?.url || before?.delivery?.url !== state.delivery?.url;
		} finally {
			release();
		}
	} finally {
		writing.delete(key);
	}
	// Outside the lock: a listener reads the state it was told about (env/coordinator.ts sets the round's Inbox
	// status line from the step and the wait, and attaches the round's PR to its threads once published, 2026-12-14).
	if (moved) noteRoundChanged(toplevel);
	return written;
}

// The round id and folder a prompt substitutes. Falls back to the branch when
// `wf new --id` did not run (a hand-cut worktree).
export function roundOf(state: State | null, toplevel: string) {
	const id = state?.id ?? state?.round ?? null;
	return { id, folder: state?.folder ?? (id ? `${roundsDir}/${id}` : null), toplevel };
}

// Pure: why `entry` may not run in this round, or null. A round records which wf made it (`wf new`:
// made_by, entry), and the other refuses: on Shay's machine ~/bin/wf (his env) is on the PATH of a
// Desktop session too, and a bare `wf` there would carry a team round into his env's URLs and
// review UI (kit and env plan, step 6). Rounds from before the field run anywhere.
export function entryGap(state: State | null, madeBy: string) {
	if (!state?.made_by || state.made_by === madeBy) return null;
	return `this round was made by the ${state.made_by}'s wf, and this is the ${madeBy}'s: ${state.entry ? `run it as ${wfCommand(state.entry)}` : 'use the configured entry that created this round'}`;
}

// Pure: state.history with `step` entered at `at`. A step run again (wf next's bookkeeping re-steps the
// round) is the same stretch of time, not a new one. The first entry is the round's start: the ticket
// change check reads it as its baseline (projects/jewelryx/ticket-changes.ts), and next.ts reads whether
// the round has been to `assess`.
export function stepHistory(history: State['history'], step: string, at: string): NonNullable<State['history']> {
	const past = history ?? [];
	return past.at(-1)?.step === step ? past : [...past, { step, at }];
}
