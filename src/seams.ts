// seams.ts — the pieces of wf that differ between machines, and the kit's defaults for them.
// wf.mjs runs the kit as it is; an env's own entry (Shay's: env/wf.mjs) runs the same kit with its
// pieces plugged in. Which entry runs decides, not a variable: every process wf starts, or names in
// a prompt, runs `seams.entry`, so a round started from one entry stays in it (kit and env plan,
// 2026-09-27). The kit never imports an env; it only reads what was plugged in here.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { snapshotProcesses, killOwnedProcesses } from './process-tree.ts';
import { WF_ROOT } from './paths.ts';
import type { ReviewFeedback } from './gates/review-format.ts';
import type { QuestionReply } from './round/state.ts';

// One step `wf reap` runs: a command, a folder removed in-process, or a function run in-process
// (its arguments never pass through the shell).
// `removes`: what on disk the step deletes, besides wf's own round record (.wf/): folders, files, or
// a checkout whose worktree registration it drops (that checkout's path). `[]`: it deletes nothing
// on disk (it stops processes, drops a database, prunes routes). An `rm` step removes its `rm`. A
// checkout a session host owns (`wf new --here`) is released only by a plan whose every step
// declares its removals and none of them is the checkout, inside it or a folder that holds it
// (reap.ts hostOwnedPlanGap): a plan written before the declaration existed is refused, not trusted.
// A declaration itself is trusted: a step that declares `[]` and removes the checkout anyway passes.
// The guard fails closed on an omission, not on a false declaration (PR #262 review).
export type RemovalStep = { label: string; removes?: readonly string[] } & (
	| { cmd: string; args: string[]; env?: Record<string, string>; rm?: never; run?: never }
	| { rm: string; cmd?: never; args?: never; env?: never; run?: never }
	| { run: () => unknown | Promise<unknown>; cmd?: never; args?: never; env?: never; rm?: never }
);
export type Worktree = { path: string; branch: string | null };
/** Diff UI feedback carries no approval authority without a verified submitted snapshot. */
export type DiffReviewResult =
	| { readonly kind: 'feedback'; readonly decision: 'approved' | 'annotated'; readonly message: string }
	| { readonly kind: 'dismissed' }
	| { readonly kind: 'error'; readonly message: string };
export type ReviewUI = {
	available: () => boolean;
	annotate: (o: { worktree: string; file: string; since: string }) => ReviewFeedback | null;
	/** Session-owned review tools can consume this guidance without invoking the blocking adapter. */
	diffGuidance?: string;
	/** Open the committed merge-base diff; unbound UI decisions remain feedback, not gate approval. */
	reviewDiff?: (o: { worktree: string; base: string }) => DiffReviewResult;
};
/**
 * The person's verdict on an inbox review, read from their reply that names the sent review message.
 * `reviewed`: what the Inbox stores with the review message itself, so wf can bind the verdict to this
 * round and this diff without trusting REVIEW.md (#275 re-review 2, H1): the Inbox thread's name, and the
 * hash of what was sent (Plannotator: guide.input_sha256 = sha256 of "guide", the guide's JSON and the
 * patch, joined by NUL; measured 2026-12-08). null where the Inbox gave none.
 */
export type InboxReviewVerdict = { readonly reply: string; readonly verdict: 'approved' | 'changes-requested'; readonly text: string; readonly reviewed: { readonly threadName: string | null; readonly inputSha256: string | null } };
/**
 * T2 and checkpoint reviews in the person's inbox. wf sends the diff it computed itself, with a guide
 * the agent wrote, and reads the verdict back only from the person's reply to that exact message: the
 * inbox keeps the diff as sent, so the verdict is bound to it (unlike an unbound diff UI result).
 */
export type ReviewInbox = {
	available: () => boolean;
	/** What the agent does to write the guide for the diff in `patchFile` into `guideFile`, then `rerun`. */
	guideHandoff: (o: { patchFile: string; guideFile: string; rerun: string }) => string;
	/** `notice`: what the transport could not promise about the verdict reply (as QuestionInbox.post's), said once. */
	send: (o: { worktree: string; thread: string; subject: string; body: string; guide: unknown; patch: string; key: string }) => Promise<{ ref: string; url: string; notice?: string }>;
	/** The person's latest verdict on review `ref`, or null while they have not given one. */
	verdict: (o: { worktree: string; ref: string }) => Promise<InboxReviewVerdict | null>;
};
// A question inbox carries messages, not round decisions or human gate approvals.
// `post` sends one envelope (state.ts InboxEnvelope); a retry with its key answers with the first message.
// `notice` is what the transport could not promise about this send (a reply that will not wake the
// session that asked), said once by the command.
// A failed `post` throws; its error's `sendOutcome` (InboxSendOutcome) says what became of the message.
// `messageIdGap`: why a `--reply-to` value is not one of this transport's message ids, or null.
export type QuestionInbox = {
	post: (o: { worktree: string; key: string; subject: string; body: string; thread?: string; reply_to?: string; attachments?: string[]; supersedes?: string[] }) => Promise<{ ref: string; url: string; notice?: string }>;
	read: (o: { worktree: string; ref: string }) => Promise<QuestionReply | null>;
	messageIdGap?: (id: string) => string | null;
};
/**
 * What an error thrown by QuestionInbox.post says about its message, as the error's `sendOutcome`.
 * 'not-sent': nothing was posted (the Inbox refused it, or the call never reached the Inbox); `code` is the
 * transport's own refusal code when it gave one. 'key-used': the key already names an earlier message with
 * other content, and that message is in the Inbox. An error without `sendOutcome` may have posted (a timeout,
 * a process that died, an answer that could not be read): only a retry of the same message tells.
 */
export type InboxSendOutcome = { readonly outcome: 'not-sent' | 'key-used'; readonly code: string | null };
/** A native review handoff names exact artifacts; the session, not wf, invokes its UI tools. */
export type ReviewPresentation = {
	readonly worktree: string;
	readonly document: string;
	readonly pages: readonly string[];
	readonly reviewFile: string;
} & (
	| { readonly kind: 'agreement' }
	| { readonly kind: 'review'; readonly base: string; readonly diffType: 'merge-base' }
);
/** Presentation instructions carry no verdict and never claim a native tool was executed. */
export type NativePresentation = {
	readonly guidance: string;
	readonly reviewHandoff: (review: ReviewPresentation) => string;
};
/**
 * A native session's bound workspace. `attached` says the host created a checkout of its own for this
 * session (T3's subagent worktree), as against the project root; absent: the host does not say.
 * `branch` is the host's metadata, not proof of Git's current branch.
 */
export type SessionWorkspace = { kind: 'bound'; path: string; branch: string | null; attached?: boolean } | { kind: 'unavailable'; why: string };
/**
 * What a wait asks of a round that runs itself (next.ts roundWait), from its state, not its wording:
 * `inbox`: every question is in the person's Inbox (`questions`: q3, q4), so the round ends its turn;
 * `send`: wf can send it, with `commands`, before the round ends its turn; `act`: the line asks the round
 * to read a reply and record it first; `stuck`: wf has no route to the person for it (#275 review, 2),
 * `needsInbox` when the person's Inbox would be the route and is not reachable here (re-review 2, M1).
 */
export type RoundWait =
	| { kind: 'inbox'; questions: string }
	| { kind: 'send'; commands: string[] }
	| { kind: 'act' }
	| { kind: 'stuck'; needsInbox?: true };
/**
 * What a round that runs as a host's subagent is told, so it runs itself to its open PR: it starts its own
 * fresh assessor and T2 agent and answers its parent only when the PR is open, when it is stuck, and after
 * the merge (T3: plugin/t3-round.ts). `thread` is the calling session's host thread: `wf new` records it as
 * the round's (state.round_thread) when it adopts the host's checkout, and only that thread gets the round's
 * lines; an assessor or T2 agent the round started gets its own (#275 review, 5).
 */
/** Why a review in the chat is refused in a host's subagent (review.ts; #275 re-review L1, M2). */
export type T2RefusalWhy = 'checkpoint' | 'person-base' | 'no-round-thread' | 'unconfirmed' | 'main-agent' | 'own';
export type SubagentRound = {
	/** After `wf claim`: what lets the person's reply wake this session, where the host needs it said; the line to print. */
	claimed?: (worktree: string) => string;
	/** The host's name in what wf says: T3, Pi Roam. */
	host: string;
	/** The thread the environment names (T3CODE_THREAD_ID, WF_PI_ROAM_CALLER): which lines to print. */
	thread: string;
	/** The thread the host says this session's credentials belong to, or null when it cannot say: who
	 * approves a T2 and who claims a round (T3: plugin/t3-workspace.ts readT3CallerThread; #275 re-review 2, M2;
	 * Pi Roam: plugin/pi-roam-round.ts readPiRoamCaller). */
	confirmedThread: () => Promise<string | null>;
	/** The lines under a `wf next` instruction, for the session that runs the round; null for none. `agentT2`:
	 * the project's agentT2Bases entry that lets an agent do this round's T2, or null (the person's). `wait`:
	 * what a `wait` line asks of the round, null for any other instruction. */
	next: (o: { say: string; worktree: string; branch: string; head: string | null; wf: string; base: string; agentT2: string | null; reviewInbox: boolean; wait: RoundWait | null }) => string | null;
	/** The handoff that ends `wf brief assess` for a reader that is not the round: the assessor it started. */
	assessHandoff: (o: { folder: string | null; assessmentFile: string }) => string;
	/** The T2 agent's steps that `WF_NO_OPEN=1 wf review` prints for a final review on an agentT2Bases base. */
	t2AgentSteps: (o: { wf: string; branch: string; base: string; file: string; agentT2: string }) => string;
	/** Why `WF_NO_OPEN=1 wf review` is refused here: a checkpoint (the person's), a base that keeps the
	 * person's T2 (`agentT2` null), a round that records no thread of its own, or a caller that runs or ran
	 * the round (`own`). */
	t2Refusal: (o: { wf: string; branch: string; base: string; agentT2: string | null; why: T2RefusalWhy }) => string;
	/** How the session that runs the round claims it (`wf claim`): under a `wf next` instruction in a round
	 * that records no thread, and (`building`) to a thread that is not the recorded one but runs the round's
	 * build commands, which then may not approve its T2 (`roundThread`: the recorded one, or null). */
	unclaimed: (o: { wf: string; roundThread?: string | null; building?: boolean }) => string;
};
export type Command = (argv: string[]) => unknown;
// One `gh` call for the remote wf delivers to: argv, the folder to run it in, and what it printed.
// The kit's default shells out to gh; a delivery test plugs a faithful fake so a retry can be proven
// without a production remote (deliver.ts, deliver-recovery.selfcheck.ts).
export type GhResult = { status: number | null; stdout: string; stderr: string };
export type Gh = (args: string[], cwd: string) => GhResult;
export type Seams = {
	/** Machine process probes must distinguish unavailable inventory from absence. */
	processes: { snapshot: typeof snapshotProcesses; kill: typeof killOwnedProcesses };
	entry: string;
	madeBy: string;
	/** The folder new worktrees go in, from the repository's folder (its main checkout, or the folder holding a bare repository); null: the kit's `<repository>/.claude/worktrees`. */
	worktreesHome: ((repository: string) => string) | null;
	createWorktree: ((o: { branch: string; base: string; log: string; path: string; repository?: string; setup?: 'project' | 'none'; port?: number }) => Worktree | Promise<Worktree>) | null;
	/** The project's setup in a checkout wf did not create (`wf new --here`); throws with the log on failure. */
	setupCheckout: ((o: { path: string; branch: string; port: number; log: string }) => void | Promise<void>) | null;
	/**
	 * `checkout: 'keep'`: release what the round started there but leave the checkout and its registration (a host owns it).
	 * `tools`: another checkout of the repository to run the project's teardown tools from, when `path` is gone (its host
	 * removed it); null: no checkout of the repository survives, so the project's tools run without one.
	 */
	removalPlan: ((o: { branch: string; path: string; slug: string; pid: number; checkout?: 'remove' | 'keep'; tools?: string | null }) => RemovalStep[] | Promise<RemovalStep[]>) | null;
	reviewUI: ReviewUI | null;
	reviewInbox: ReviewInbox | null;
	presentation: NativePresentation | null;
	/** Native session binding; null means no native session, unavailable must refuse, never downgrade. */
	sessionWorkspace: (() => Promise<SessionWorkspace> | null) | null;
	/** Session-owned binding instructions, never a second workspace allocation or a claim it opened. */
	workspaceHandoff: ((worktree: string) => string) | null;
	/** How this host starts the fresh reviewer `work assess` asks for, printed under that line; null when the
	 * host has nothing beyond the kit's "another session, harness or subagent". Never runs the reviewer. */
	reviewerHandoff: ((o: { worktree: string; branch: string; brief: string }) => string | null) | null;
	/** The round runs as a host's subagent and runs itself to its PR; null: it does not (the kit's text). */
	subagentRound: SubagentRound | null;
	inbox: QuestionInbox | null;
	/** Told when the round at `worktree` changed its step, who it waits on or its published PR, or was reaped; null: nobody listens.
	 * Called after the change is on disk. It must return at once and never throw into the round (noteRoundChanged). */
	roundChanged: ((worktree: string) => void) | null;
	commands: Record<string, Command>;
	// The remote CLI deliver inspects, creates, edits and merges PRs through: the kit's is `gh`.
	gh: Gh;
	opener: (() => Record<string, string> | null) | null;
	processCwds: (() => string[]) | null;
	// Typed by the project that reads it (projects/<name>/index.ts).
	project: object;
};

export const seams: Seams = {
	processes: { snapshot: snapshotProcesses, kill: killOwnedProcesses },
	// The wf.mjs every child process and prompt runs: the entry that started this one.
	entry: join(WF_ROOT, 'wf.mjs'),
	// Whose wf this is, recorded in each round it makes (state.ts entryGap): 'kit', or the env's name.
	madeBy: 'kit',
	// (repository) → the folder every new worktree goes in, as <that folder>/<slug>: creation, disposable
	// workspaces and everything that names the destination read it (worktree-registry.ts worktreesHome).
	// `repository` is the main checkout, or the folder holding a bare repository. null: the kit's
	// <repository>/.claude/worktrees, Claude Code Desktop's own place (kit and env plan, 2026-09-27).
	// Shay's env puts them in one folder per repository outside it (env/worktrees.ts, 2026-12-06).
	worktreesHome: null,
	// ({ branch, base, log, path }) → { path, branch }: allocates at wf's destination and sets it up.
	// null: the kit's plain git (git-worktree.ts).
	createWorktree: null,
	// ({ path, branch, port, log }) → the project's setup in an adopted checkout (`wf new --here`).
	// null: the kit's (git-worktree.ts setupCheckout), the same steps a created worktree gets. Shay's env
	// plugs no piece, on purpose (#261). Its created worktrees run the project's `setup` record through
	// worktrunk's pre-start hook: one `wf hook <step>` process per step (env/hook.ts), which needs the
	// `wt switch --create` an adopted checkout never has. The kit's runSetup runs the same record, every
	// step at once, inside the entry that called it, so with the env's machine pieces plugged in. The
	// logs agree: a created JewelryX worktree ran env, node, verify, tools and db (wf-new-chore-jx-1844…log,
	// 2026-11-28), and the PR #260 e2e adoption ran the same five (wf-new-bench-t3-adopt-fix2.log: skills
	// linked, both pnpm installs, .env sanitized, jewelryx_bench-t3-adopt-fix2 seeded). Differences that
	// remain: an in-process step prints to the console rather than the log, and gets the port as a number.
	// An env piece would only wrap the kit's again; it would earn its place when a machine's setup needs
	// more than the project's steps.
	setupCheckout: null,
	// ({ branch, path, slug, pid, checkout, tools }) → the ordered steps `wf reap` runs (reap.ts runs them).
	// null: the kit's plain git (git-worktree.ts).
	removalPlan: null,
	// { available(), annotate({ worktree, file, since }) }
	// → the one feedback line T1/T2 fold, or null. Without one, T1/T2 open the file in an editor.
	reviewUI: null,
	// T2 and checkpoint reviews sent to the person's inbox, verdict bound to the sent diff. Takes
	// precedence over presentation and reviewUI when available; null: the kit has none.
	reviewInbox: null,
	// Native tool instructions take precedence over an external review UI; null keeps kit defaults.
	presentation: null,
	// A shell's cwd is not a native session binding; the kit has no native reader.
	sessionWorkspace: null,
	// Native hosts supply their existing-checkout launch; terminal sessions use the printed path.
	workspaceHandoff: null,
	// The kit names no reviewer host; an env that has one (a tool that starts an agent) prints it.
	reviewerHandoff: null,
	// A host that runs a round as its subagent (T3: plugin/t3-round.ts) says how it runs itself to its PR.
	subagentRound: null,
	// Optional async question transport. Replies are saved by `wf inbox`, ruled on by `wf decide`.
	inbox: null,
	// (worktree) → a listener for a round's step, wait and reap, outside the round (Shay's: env/coordinator.ts keeps
	// the round's Inbox threads under his coordinator). The kit has none.
	roundChanged: null,
	// wf subcommands the env adds: name → (argv) => void.
	commands: {},
	// The kit's own remote CLI. A gh that fails is not an answer: deliver refuses rather than reading
	// it as "no PR" and creating a second one for the same branch.
	gh: (args, cwd) => {
		const r = spawnSync('gh', args, { cwd, encoding: 'utf8' });
		return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
	},
	// () → who is opening a worktree, recorded in its state as `opened_by` by `wf new`: the env's own
	// keys (Shay's: the pane and the agent session). null: nobody is recorded.
	opener: null,
	// () → the working folder of every running process, for `wf status`'s count of what still runs in
	// each worktree. null: no count.
	processCwds: null,
	// The project's machine pieces; the project's own folder says which it reads (projects/<name>/index.ts).
	project: {},
};

export function plug(pieces: Partial<Seams>) {
	Object.assign(seams, pieces);
}

/** Tell the env's listener (seams.roundChanged) that the round at `worktree` moved. A listener's failure is never the round's. */
export function noteRoundChanged(worktree: string): void {
	try {
		seams.roundChanged?.(worktree);
	} catch {
		// The listener keeps its own log (env/coordinator.ts); a round's command never fails or slows on it.
	}
}
