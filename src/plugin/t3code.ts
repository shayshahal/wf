// t3code.ts — T3 Code owns the native tools; wf prepares their handoff, not an MCP session.
// 2026-10-19: T3's bundle sets T3CODE_PROJECT_ROOT only for project scripts, to the project root,
// not the thread worktree. Only thread-scoped Pi/ACP credentials establish native tool ownership.
import { basename } from 'node:path';
import type { NativePresentation, Seams } from '../seams.ts';
import { decisionSheetGuidance } from '../round/presentation.ts';
import { readT3BoundWorkspace } from './t3-workspace.ts';
import { t3SubagentRound } from './t3-round.ts';

/**
 * In a T3 thread that names itself (T3CODE_THREAD_ID), what expects the person's reply goes through wf, so the
 * reply can wake the thread after T3 stopped it. The T3 and Plannotator specifics live here, not in the portable
 * skill (AGENTS.md; #263 review N10).
 */
export const T3_INBOX_GUIDANCE = [
	'Inbox in a T3 thread: T3 stops a finished subagent at once and an idle session after 30 minutes. Everything that expects the person\'s reply goes through wf, which files it under this T3 thread, so the reply starts a new turn here even after T3 has stopped this session (a finished subagent included). The plannotator_inbox tool files under the agent session instead, whose reply waits until something starts that session again.',
	'Ask with `wf ask "<question>" --body <file>|- [--thread <name>] [--attach <path>]` (body: markdown with :::question blocks); it records q<n> and sends at once. If wf says q<n> was not sent (the Inbox refused it), correct it with `wf ask --q <n> --body <file>|- [--thread <name> | --reply-to <message id>]`, which replaces the unsent message, or drop it with `wf ask --withdraw <n> "<why>"`; never close it with `wf decide`, which records a decision. If wf says q<n> may have reached the Inbox (a timeout), retry it unchanged with `wf inbox`; do not replace or withdraw it.',
	'A reply arrives as a new turn that starts "Plannotator Inbox: <title> (<reply id>)"; the reply id is the `msg_…` in the parentheses. A reply to a `wf review` message (T2 or checkpoint) is its verdict: run the `wf review --done` that review printed, then `wf next`. A reply to the merge card wf sent in "PRs to merge" is the person\'s merge: run `wf deliver`, then `wf next`; never send a merge request yourself, or ask a parent to (2026-12-05: those sent with the Inbox tool went unanswered or reached the orchestrator). Any other reply: run `wf inbox` to save it, then record the ruling with `wf decide`. A reply that came after its question was decided is not saved by `wf inbox` (it reads only open questions): its words are in the wake; record what it changes with `wf decide`, or ask again with `wf ask --reply-to <reply id>`.',
	'Answer in that thread through wf with that reply id: `wf ask --reply-to <reply id> --body -` when you ask again, `wf inbox --reply-to <reply id> --body -` when you expect no answer. Never answer with the plannotator_inbox tool or any other Inbox tool of the harness: it files the message under the agent session, which ends with the task, and splits the thread across two senders. That tool is only for messages that expect no reply and belong to no wf thread.',
	'The wake needs the person\'s T3 sign-in (plannotator t3 login, 30 days). If wf says the Inbox did not confirm the wake, pass its sign-in line on to the person once; the question stays recorded. When you next work, read a question\'s reply with `wf inbox` and a review\'s verdict with the `wf review --done` that review printed. A reply wakes the thread that sent the message, not whichever thread resumes the round later. A parent that delegated this round gets one more task completion each time a reply wakes this thread: read it as the child\'s next result.',
].join(' ');

/** The same session without T3CODE_THREAD_ID: wf cannot name the thread, so nothing promises the wake. */
export const T3_INBOX_GUIDANCE_UNNAMED = 'Inbox in this T3 session: T3CODE_THREAD_ID is not set, so wf cannot file Inbox messages under this T3 thread and a reply wakes this session only while its process runs (T3 stops a finished subagent at once). Still ask through wf (`wf ask --body`), which records the question; read replies with `wf inbox` when you next work.';

/** The Inbox line of the T3 guidance: the wake is promised only where wf can name the thread (inboxSessionEnv). */
export const t3InboxGuidance = (env: NodeJS.ProcessEnv) => (env.T3CODE_THREAD_ID?.trim() ? T3_INBOX_GUIDANCE : T3_INBOX_GUIDANCE_UNNAMED);

const insideT3Session = (env: NodeJS.ProcessEnv) => Boolean(
	(env.T3_MCP_URL?.trim() && env.T3_MCP_BEARER_TOKEN?.trim())
	|| (env.T3_ACP_MCP_ENDPOINT?.trim() && env.T3_ACP_MCP_AUTHORIZATION?.trim()),
);

/** Select portable host capabilities without changing the round's configured entry or machine. */
export function t3SessionSeams(env: NodeJS.ProcessEnv): Pick<Seams, 'presentation' | 'sessionWorkspace' | 'workspaceHandoff' | 'subagentRound'> {
	return {
		presentation: t3Presentation(env),
		sessionWorkspace: insideT3Session(env) ? () => readT3BoundWorkspace(env) : null,
		workspaceHandoff: t3WorkspaceHandoff(env),
		// 2026-12-08: a round in a T3 subagent runs itself to its open PR (t3-round.ts).
		subagentRound: insideT3Session(env) ? t3SubagentRound(env) : null,
	};
}

/** Select native presentation from T3 session credentials; never output those credentials. */
export function t3Presentation(env: NodeJS.ProcessEnv): NativePresentation | null {
	if (!insideT3Session(env)) return null;
	return {
		guidance: [
			'## Native presentation — T3 Code',
			'Use the tools exposed in this session; discover their names and input schemas before calling them.',
			// 2026-10-19: JX-1426 linked .wf/ from a separate wf worktree into T3's chat workspace.
			'Workspace binding: this thread\'s worktree_status path must be the round checkout; verify its actual branch with Git. A shell cd does not move chat/Files. If mismatched, open/resume a session bound to that exact checkout before continuing.',
			// 2026-11-28: a subagent can only get the project root or a fresh T3 worktree; an existing-worktree
			// top-level thread never woke its parent. wf new (or --here) makes the subagent's own worktree the round.
			'A round in a subagent: the parent calls delegate_task with isolation "worktree" (a project with a normal checkout; T3 cannot make worktrees in a bare-repository project). The child, in its own T3 worktree, runs wf new <branch> --class A|B|C [--id <id>] there, then wf next: from a fresh T3 worktree wf adopts it, as --here does (--here asks for it explicitly). wf renames T3\'s branch to <branch>, fast-forwards a stale fresh checkout to the base, and runs the project setup; T3 keeps showing its old branch name, which wf accepts at that path only. A checkout with commits of its own is refused with the commands that set them aside; a branch published with an upstream of its own is refused (renaming it would orphan its remote branch and PR): adopt at the start, before any commit or push. A new worktree could never be this session\'s; to cut a round for another session on purpose, add --new-worktree.',
			'A running T3 thread cannot rebind. Without delegation (a bare-repository project, or no delegate_task), use the fallback: wf new <branch> from the project root, then thread_launch with workspaceStrategy.type existing_worktree and its exact worktreePath; discover the actual tool schema first. Keep the wf round branch unchanged there: omit optional branch metadata, which T3 may auto-rename for temporary-looking names. That launch does not wake its parent: read it with thread_wait.',
			'Existing-worktree launch reruns T3 project setup scripts: verify they are empty or safely repeatable before launching. Resume never runs wf new or repeats round initialization.',
			'Before reap, finish posting. A wf-made checkout: archive/leave all round-bound threads, launch a root-workspace cleanup session and run reap there; moving this shell is insufficient. The binding check knows only the calling thread, not sibling threads. An adopted checkout (wf new from a T3 worktree, or --here): reap may run in the bound thread itself; it releases the stack and project resources and removes .wf/, and leaves the T3 worktree and its branch for T3 to remove with the thread.',
			// 2026-11-29: T3 ends a delegated child's Pi process as soon as its task finishes, and an idle one after
			// 30 min. A reply to a message the agent's own Inbox tool sent (filed under that Pi session) waited
			// until something started the session again; one sent through wf (filed under this T3 thread) started a
			// new turn in the finished child 55 ms after the person sent it. The tag needs T3CODE_THREAD_ID, which
			// the credentials that select this presentation do not imply (an ACP route may lack it).
			t3InboxGuidance(env),
			'Keep absolute paths in handoffs and verify each file target exists before linking it. Native round presentation belongs in the session bound to that same worktree.',
			'Plans/agreements and reviews: show the compact decision sheet and relevant generated view inline in this chat. Use html_preview to inspect layout/console, then html_render before asking for a verdict. A file path or printed handoff is not a presentation.',
			'Live app: preview_open, then preview_navigate to the project URL or its environment-port target. Keep the returned tabId for subsequent actions; operate only your own tab.',
			'Use a native file/diff view when available. If a tool is absent or fails, show the exact markdown and verified artifact paths and name the limitation.',
			'Read the files before presenting them. A visual is a presentation of those files, not new scope, proof of a live app, or approval.',
		].join('\n'),
		reviewHandoff: (review) => {
			const { kind, document, pages, reviewFile, worktree } = review;
			return [
			`native review handoff: T3 Code — ${kind} (not opened by wf)`,
			`worktree: ${worktree}`,
			`read: ${document}`,
			...pages.map((page) => `view: ${page}`),
			`record: ${reviewFile}`,
			decisionSheetGuidance(),
			'Present a compact decision sheet and the relevant visual using this session\'s native tools. At T1 show the full Observed + Agreed material, including exclusions, choices and unrequested additions; keep source references accessible.',
			...(review.kind === 'review' ? [
				`comparison: ${review.base}...HEAD; diff-type: ${review.diffType} (committed changes only)`,
				'At T2 show this exact committed comparison, assessment findings, manual checks, evidence and unmeasured behavior. Verify the submitted base and diff type and the displayed implementation before recording the verdict; a tool default or switched view is not the requested range. An unbound UI response remains quoted feedback with a pending verdict until the person rules on the prepared identities.',
			] : []),
			'For HTML, read the page and resolve its local views/images before rendering; if native rendering cannot carry them faithfully, show those artifacts separately and retain the exact markdown.',
			'After the person actually rules, retain the identity header and append a note naming what was shown, their comments and their exact verdict in the record. Until then leave it pending; a generated control or tool success is not approval.',
			].join('\n');
		},
	};
}

/** Prepare an existing-checkout launch for the owning T3 session; wf executes no native write. */
export function t3WorkspaceHandoff(env: NodeJS.ProcessEnv): Seams['workspaceHandoff'] {
	if (!insideT3Session(env)) return null;
	return (worktree) => [
		'workspace handoff: T3 Code (not opened by wf)',
		`wf-owned checkout: ${worktree}`,
		'Before launch, save the complete request and scope answers in the round folder\'s TICKET.md (folder and entry are recorded in .wf/state.json).',
		'Discover the session\'s thread_launch input schema. Verify T3 project setup scripts are empty or safely repeatable: existing-worktree launch runs them again.',
		'Launch on this existing checkout, not a new worktree. Omit optional branch metadata so T3 preserves the Git branch. Carry any unsaved context into the launch message.',
		'This is the fallback route. Where delegation works (a project with a normal checkout), a subagent is better: delegate_task with isolation "worktree", and the child runs wf new <branch> in its own worktree (it adopts it, as --here); it wakes the parent when done, which this launch does not.',
		JSON.stringify({
			title: `wf ${basename(worktree)}`,
			workspaceStrategy: { type: 'existing_worktree', worktreePath: worktree },
			message: `Resume the existing wf round at ${worktree}; do not create or initialize another checkout. Read .wf/state.json for its configured entry and round folder, then the saved TICKET.md and round files. Verify the native workspace binding and actual Git branch, then run the recorded wf entry's next command from this checkout.`,
		}, null, 2),
		'Continue only in the newly bound thread. This handoff is not evidence that it was launched.',
	].join('\n');
}
