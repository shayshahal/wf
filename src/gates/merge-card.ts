// merge-card.ts — the person's merge request for a round's open PR, sent by wf through the round's Inbox
// transport (seams.inbox), never by the agent.
// 2026-12-05 (Rounds orchestrator, jeweleryx): the orchestrator's briefs told each round to send its own
// `:::action` «Merge PR #N» with the harness's Inbox tool. That tool files the message under the agent's
// Pi session, which T3 ends 0.4 s after a delegated task finishes: of 16 replies to such messages since
// 2026-11-29, 5 were never delivered (the "Done, merged" answers in "PRs to merge") and 2 went to the
// orchestrator, the only live Pi session in the project, which then acted for the round. Every one of the
// 65 replies to messages wf sent (filed under the T3 thread) woke the round that sent them. So wf sends
// the card when it leaves the PR open for human merge, and the person's "Done" wakes the round, whose
// `wf next` reconciles the merge (refreshPublishedDelivery) as it does for any open handoff.
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { mergeHow } from '../project.ts';
import { seams } from '../seams.ts';
import type { QuestionInbox } from '../seams.ts';
import { readState, writeState } from '../round/state.ts';
import type { InboxEnvelope, State } from '../round/state.ts';

// One thread for every round's merge requests: the person merges in one place, in the order the cards
// came. A thread with this name joins the open one (the Inbox's rule), so rounds never fork it.
export const MERGE_THREAD = 'PRs to merge';

/** The card wf sent for one published head: a repaired PR (a new head) gets a new card. */
export type MergeCard = { key: string; url: string; head: string; ref: string; link: string; at: string };

// Pure: stable across retries of the same PR head from the same worktree, distinct otherwise.
export function mergeCardKey(worktree: string, url: string, head: string): string {
	const path = resolve(worktree).replace(/\\/g, '/');
	const identity = [process.platform === 'win32' ? path.toLowerCase() : path, url, head];
	return `wf-m-${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`;
}

// Pure: the PR number in a GitHub PR url, or null.
export const prNumberOf = (url: string): string | null => /\/pull\/(\d+)(?:[/?#]|$)/.exec(url)?.[1] ?? null;

// Pure: the card. Its first line is the action the person ticks; `Where:` opens the PR. `how` is the
// project's merge rule (project.ts mergeHow), said where the person merges.
export function mergeCardEnvelope({ worktree, url, head, ids, title, how }: { worktree: string; url: string; head: string; ids: readonly string[]; title: string | null; how: string }): InboxEnvelope {
	const n = prNumberOf(url);
	const pr = n ? `PR #${n}` : 'the PR';
	const label = [ids.join(', '), title?.trim()].filter(Boolean).join(': ');
	const action = `Merge ${pr}${label ? `, ${label}` : ''}`.replace(/\s+/g, ' ').slice(0, 200);
	const body = [
		':::action',
		action,
		'',
		`T2 is approved and the PR is open at ${head.slice(0, 10)}. ${how.trim()}`.trim(),
		'When you mark it done, the round that sent this records the merge and finishes its tracker step.',
		'',
		`Where: ${url}`,
		':::',
	].join('\n');
	return { key: mergeCardKey(worktree, url, head), subject: action, body, thread: MERGE_THREAD };
}

// Pure: whether the round still owes the person a card for its open handoff.
export function mergeCardDue(state: State | null): { url: string; head: string } | null {
	const handoff = state?.pr_handoff;
	if (!handoff || state?.delivery) return null;
	const card = state.merge_card;
	return card && card.url === handoff.url && card.head === handoff.head ? null : { url: handoff.url, head: handoff.head };
}

// The PR's title for the card, or null when gh cannot say: the card then names the ticket ids only.
function prTitle(url: string, cwd: string): string | null {
	const answer = seams.gh(['pr', 'view', url, '--json', 'title', '--jq', '.title'], cwd);
	return answer.status === 0 && answer.stdout.trim() ? answer.stdout.trim().split('\n')[0] : null;
}

/**
 * Send the merge card for the round's open handoff when it has none for that head, and record it. Never
 * fails the caller: delivery is already durable, and a card that could not be sent is retried by the next
 * `wf next` or `wf deliver` (both call this). Returns the line to print, or null when nothing was due.
 */
export async function ensureMergeCard(toplevel: string, inbox: QuestionInbox | null = seams.inbox, titleOf: (url: string, cwd: string) => string | null = prTitle): Promise<string | null> {
	const state = readState(toplevel);
	const due = mergeCardDue(state);
	if (!due) return null;
	// No Inbox (the bare kit): `wf next` already says the PR waits for the human merge.
	if (!inbox) return null;
	const ids = state?.ids?.length ? state.ids : state?.id ? [state.id] : [];
	const envelope = mergeCardEnvelope({ worktree: toplevel, url: due.url, head: due.head, ids, title: titleOf(due.url, toplevel), how: mergeHow });
	try {
		const { ref, url: link, notice } = await inbox.post({ worktree: toplevel, ...envelope });
		const card: MergeCard = { key: envelope.key, url: due.url, head: due.head, ref, link, at: new Date().toISOString() };
		// Only for the handoff it was sent for: a handoff that moved meanwhile gets its own card next time.
		writeState(toplevel, (current) => (current.pr_handoff?.url === due.url && current.pr_handoff.head === due.head ? { merge_card: card } : {}));
		return `merge card: sent to "${MERGE_THREAD}": ${link} (${ref}); the person's "done" wakes this session — then run wf next${notice ? `\n${notice}` : ''}`;
	} catch (e) {
		const why = e instanceof Error ? e.message.split('\n')[0] : String(e);
		return `merge card: not sent (${why}); wf next or wf deliver retries it. Do not send it with the harness's Inbox tool: its reply would not wake this session`;
	}
}
