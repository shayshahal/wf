// t3-round.ts — a round that runs as a T3 subagent runs itself to its open PR (Shay, 2026-12-08).
// Before this, the round ended its turn at every wait and at `work assess`; T3 reported each turn to the
// coordinating session that delegated it, which relayed "waiting for Shay" (stale seconds later) and had
// to start every assessor, repair and T2 agent itself, so it sat in the round's critical path. The
// coordinator pasted the rules into each brief by hand (jx-race-audit/round-runs-itself.md); wf says
// them now, only where they apply: in a T3 subagent's thread. Rex, plain Pi and Claude Code keep their
// text (t3SessionSeams plugs nothing for them).
//
// What wf enforces, and what it only says (checked 2026-12-08):
// - enforced: an assessment covers the current HEAD and is a new report after each build or repair
//   (assessment_baseline, next.ts); a T2 approval is bound to the implementation it judged (content and
//   HEAD identity, review.ts) and needs a finished assessment; deliver needs that approval.
// - said, not enforced: that the assessor and the T2 agent built none of the work, that each repair gets
//   a new assessor, and that only the project's agentT2Bases let an agent record T2. wf cannot tell which
//   context wrote ASSESSMENT.md or REVIEW.md (round skill, references/review.md).
import type { SubagentRound } from '../seams.ts';

/**
 * T3 gives a delegated child a thread id of this shape (T3CODE_THREAD_ID, measured 2026-11-29 and again on
 * 2026-12-08: `thread:delegated-task:command%3Amcp%3A…%3Adelegate-task%3A<client id>`); a top-level
 * thread's id is not. If T3 changes the shape, a subagent round gets the top-level text: the coordinator
 * is back in the loop, nothing is lost.
 */
export const T3_DELEGATED_THREAD = /^thread:delegated-task:/;

/** Pure: whether a T3 session (its credentials checked by the caller) is a delegated subagent. */
export const isT3Subagent = (env: NodeJS.ProcessEnv) => T3_DELEGATED_THREAD.test(env.T3CODE_THREAD_ID?.trim() ?? '');

const WHO = 'round in a T3 subagent (for the session that runs this round; an assessor or T2 agent it started ignores this):';

/** The delegate_task settings every fresh context the round starts uses: it works in this worktree, and its completion wakes the round. */
const DELEGATE = 'delegate_task with role "review", isolation "shared" (it works in this worktree) and mode "async"';

/** The lines under a `wf next` instruction, for the round's own session; null where it has nothing to add. */
export function subagentNextLines(o: Parameters<SubagentRound['next']>[0]): string | null {
	const { say, worktree, branch, head, wf, base, agentT2, reviewInbox } = o;
	const first = say.split('\n')[0];
	if (first.startsWith('work assess:')) return [
		`${WHO} you run this round to its open PR yourself; the parent that started you is not in the loop.`,
		`- Start the assessor yourself (wf asks you to): call orchestrator_capabilities once in this thread before your first delegate_task, then ${DELEGATE}. Its task, whole: "You are the independent assessor of the wf round ${branch} in ${worktree}${head ? `, at HEAD ${head}` : ''}. You built none of this work. Run \`${wf} brief assess\` in that worktree and do exactly what it prints. Fix nothing." Add what to check hardest.`,
		'- Every assessment gets a new assessor: never this session, never one you started before. After a repair, start a new one the same way.',
		`- Then end your turn without a report to the parent. The assessor's completion wakes you: run \`${wf} next\`.`,
	].join('\n');
	if (first.startsWith('review: T2')) {
		if (agentT2) return [
			`${WHO} T2 on ${base} may be done by an independent agent (project rule agentT2Bases: ${agentT2}).`,
			`- Start it yourself, as you started the assessor: ${DELEGATE}. Its task, whole: "You are T2 for the wf round ${branch} in ${worktree}, under the project rule that an independent agent may do T2 on ${base}. You built none of this round and wrote none of its assessments. Run \`WF_NO_OPEN=1 ${wf} review ${branch}\` in that worktree and do what it prints."`,
			'- Never this session, an assessor or an earlier T2 agent.',
			`- Then end your turn without a report to the parent. Its completion wakes you: run \`${wf} next\` (approved: deliver; changes requested: build again, then a new assessor).`,
		].join('\n');
		if (reviewInbox) return `${WHO} T2 is the person's. Run \`${wf} review ${branch}\` yourself: it sends T2 to their Inbox (the first run asks for a guide, the next one sends it). Then end your turn without a report to the parent; their verdict wakes this thread: run the \`${wf} review ${branch} --done\` it printed, then \`${wf} next\`.`;
		return `${WHO} T2 is the person's, and this wf has no Inbox to send it to. Answer the parent: what was built, what the assessments found, and that T2 waits on the person (\`${wf} review ${branch}\`).`;
	}
	if (first.startsWith('wait user: PR ')) return `${WHO} the PR is open and wf sent the merge card. If you have not yet, answer the parent now, once: what was built, what the assessments and T2 found, the PR URL and head, and the exact \`${wf} next\`. Then end your turn. The person's "done" on the merge card wakes this thread: run \`${wf} deliver\`, then \`${wf} next\`.`;
	if (first.startsWith('wait ')) return `${WHO} a wait for the person goes to their Inbox, never to the parent. If the line names the command that sends it (\`${wf} agree\`, \`${wf} ask\`, \`${wf} inbox\`), run it; then end your turn without a report: their reply wakes this thread. Answer the parent only when you are stuck on something the rules do not let you solve (a question for someone wf cannot reach, a missing tool, access or authority): what blocks, what you tried, and the exact \`${wf} next\`.`;
	if (first.startsWith('done:')) return `${WHO} the merge is reconciled. Answer the parent once more: the merge, the merged-base result, and this \`done:\` line. Leave the reap to the parent.`;
	return null;
}

/** The end of `wf brief assess` in a T3 subagent: its reader is the assessor the round started. */
export function subagentAssessHandoff({ folder, assessmentFile }: Parameters<SubagentRound['assessHandoff']>[0]): string {
	return `\n## Handoff\n\nYou are the assessor a wf round started as a T3 subagent. You built none of this work; if you did, stop and say so. Fix nothing, start no agents, and send nothing to the person. After writing \`${folder}/${assessmentFile}\` as specified above, run \`wf next\` once to check that wf takes it: if it prints \`work assess\` again, correct the assessment as it says. Then end your turn with your verdict and the first line \`wf next\` printed. Your completion wakes the round, which acts on it: the other lines \`wf next\` prints are for the round, not for you.\n`;
}

/** What `WF_NO_OPEN=1 wf review` (the final review) says in a T3 subagent, for the T2 agent or against one. */
export function subagentReviewLines(o: Parameters<SubagentRound['review']>[0] & { thread: string }): string {
	const { wf, branch, base, file, agentT2, thread } = o;
	if (!agentT2) return `T2 on ${base} is the person's: no project rule lets an agent record it (agentT2Bases). If you are an agent asked to do this T2, stop and say so. The round sends T2 to the person with \`${wf} review ${branch}\`, without WF_NO_OPEN.`;
	return [
		`T2 by an independent agent (project rule agentT2Bases: ${agentT2}; round base ${base}). This T2 is yours only if you built none of this round and wrote none of its assessments; otherwise stop, and say so.`,
		'- Judge what the person would judge at T2 (the round skill, references/review.md, Final T2): the comparison above, the agreement, the assessment, the evidence, and what stays not measured. The presentation steps for a person do not apply: nobody else reads this chat.',
		`- In ${file}, under its newest header (do not edit the header): your comments, one \`path:line — text\` line each, then the line \`t2-by: agent ${thread}, project rule agentT2Bases ${agentT2}\`, then replace \`verdict: pending …\` with \`verdict: approved\` or \`verdict: changes-requested\`.`,
		`- Run \`${wf} review ${branch} --done\`, then end your turn with its output and your verdict. Do not deliver, post, merge or start agents: the round that started you does that.`,
	].join('\n');
}

/** The pieces a T3 subagent round gets; null outside a delegated T3 thread (the caller checks the credentials). */
export function t3SubagentRound(env: NodeJS.ProcessEnv): SubagentRound | null {
	if (!isT3Subagent(env)) return null;
	const thread = env.T3CODE_THREAD_ID!.trim();
	return {
		next: subagentNextLines,
		assessHandoff: subagentAssessHandoff,
		review: (o) => subagentReviewLines({ ...o, thread }),
	};
}
