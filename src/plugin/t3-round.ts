// t3-round.ts — a round that runs as a T3 subagent runs itself to its open PR (Shay, 2026-12-08).
// Before this, the round ended its turn at every wait and at `work assess`; T3 reported each turn to the
// coordinating session that delegated it, which relayed "waiting for Shay" (stale seconds later) and had
// to start every assessor, repair and T2 agent itself, so it sat in the round's critical path. The
// coordinator pasted the rules into each brief by hand (jx-race-audit/round-runs-itself.md); wf says them
// now, only where they apply: in the T3 thread that runs the round (state.round_thread, recorded when `wf
// new` adopts that thread's own checkout). Its assessor and T2 agent are T3 subagents too: they get only
// their own text (#275 review, 5). Rex, plain Pi, Claude Code and a top-level T3 thread keep their text
// (t3SessionSeams plugs nothing for them). The coordinator's brief still grants the round leave to start
// these agents: T3 tells a child to start none unless its task says so, and wf's output is not the task.
//
// What wf enforces, and what it only says (#275 reviews). The threat is an agent that cooperates but makes
// mistakes or takes a shortcut (a stale reply, its own approval, the wrong round), not one that forges
// the round's files or environment in its own worktree (README, "What wf enforces").
// - enforced: an assessment covers the current HEAD and is a new report after each build or repair
//   (assessment_baseline, next.ts); a T2 approval is bound to the implementation it judged (content and
//   HEAD identity, review.ts) and needs a finished assessment; deliver needs that approval. Off the
//   project's agentT2Bases an approval marked `t2-by: agent` is refused, and in a T3 round (review.ts
//   isT3Round) so is any approval that is not the person's Inbox reply, bound to this round's review of
//   its diff now by what the Inbox stores; on those bases the thread that runs or ran the round cannot
//   approve its T2, the caller's thread is the one T3 confirms from its credentials (t3-workspace.ts
//   readT3CallerThread), and a checkpoint approval is only ever the person's (gates/agent-t2.ts).
// - said, not enforced: that the assessor and the T2 agent built none of the work, and that each repair
//   gets a new assessor; anything a hostile agent forges (a fake T3 MCP server, another thread's
//   credentials, a rewritten .wf/state.json). wf cannot tell which context wrote ASSESSMENT.md or REVIEW.md.
import type { RoundWait, SubagentRound } from '../seams.ts';
import { readT3CallerThread } from './t3-workspace.ts';
import { INBOX_NEEDED } from '../gates/agent-t2.ts';

/**
 * T3 gives a delegated child a thread id of this shape (T3CODE_THREAD_ID, measured 2026-11-29 and again on
 * 2026-12-08: `thread:delegated-task:command%3Amcp%3A…%3Adelegate-task%3A<client id>`); a top-level
 * thread's id is not. If T3 changes the shape, a subagent round gets the top-level text: the coordinator
 * is back in the loop, nothing is lost.
 */
export const T3_DELEGATED_THREAD = /^thread:delegated-task:/;

/** Pure: whether a T3 session (its credentials checked by the caller) is a delegated subagent. */
export const isT3Subagent = (env: NodeJS.ProcessEnv) => T3_DELEGATED_THREAD.test(env.T3CODE_THREAD_ID?.trim() ?? '');

/** What the lines say differently from host to host (T3 here, Pi Roam in pi-roam-round.ts). */
export type RoundHost = {
	name: string;
	/** What starts each line for the round. */
	who: string;
	/** How a fresh context is started: it works in this worktree, and its completion wakes the round. */
	delegate: string;
	/** What must be called once before the first one, with its trailing `, then `; empty for nothing. */
	firstDelegate: string;
};

export const T3_HOST: RoundHost = {
	name: 'T3',
	who: 'round in a T3 subagent:',
	delegate: 'delegate_task with role "review", isolation "shared" (it works in this worktree) and mode "async"',
	firstDelegate: 'call orchestrator_capabilities once in this thread before your first delegate_task, then ',
};

/** The one line a turn of the round ends with while it waits: T3 reports every turn's end to the parent (#275 review, 6). */
export const finalLine = (branch: string, what: string) => `round ${branch}: ${what} — nothing for you`;
/** A started agent whose completion is a failure, not a report: stuck, not a reason to start another (live smoke of #275). */
const FAILED = (who: string, wf: string) => `If its completion says it failed (an error from the host or the agent, and no ${who}), you are stuck: do not start another one; answer the parent with that error and \`${wf} next\`, then end your turn.`;

/**
 * The one rule for the parent, said once where the round starts running itself (#275 live smoke 3, note 4:
 * "the parent is not in the loop" beside "answer the parent" read as two rules).
 */
export const PARENT_RULE = 'Your parent hears from you three times only: when the PR is open, when you are stuck (a failed assessor, T2 agent or wf command counts), and after the merge. Nothing else goes to it, a wait included.';


const endWith = (branch: string, what: string, lead = 'End') => `${lead} your turn with exactly this line and nothing else: \`${finalLine(branch, what)}\`.`;

/** What the round does at a wait, by what the wait asks of it (next.ts roundWait). */
function waitLines(wait: RoundWait, o: { branch: string; wf: string }, WHO: string): string {
	const { branch, wf } = o;
	switch (wait.kind) {
		case 'inbox': return `${WHO} this wait is in the person's Inbox (${wait.questions}); their reply wakes this thread. ${endWith(branch, `waiting on the person's Inbox (${wait.questions})`)}`;
		case 'send': return `${WHO} this wait is not in the person's Inbox yet. Run ${wait.commands.map((c) => `\`${c}\``).join(', then ')}, then \`${wf} next\` again; do not end your turn before it is sent. If a command fails, you are stuck: answer the parent with its error and \`${wf} next\`, then end your turn.`;
		case 'act': return `${WHO} this wait needs you first: do what the line says (a reply to read and record), then run \`${wf} next\` again.`;
		case 'stuck': return wait.needsInbox
			? `${WHO} this wait goes to the person's Inbox, and the Inbox is not reachable here (Plannotator not installed, or not answering). Answer the parent: this line, that the person's Inbox is needed, and \`${wf} next\`. Then end your turn.`
			: `${WHO} wf has no route to the person for this wait, and the rules do not let you settle it yourself. Answer the parent: this line, what you tried, and \`${wf} next\`. Then end your turn.`;
	}
}

/** The lines under a `wf next` instruction, for the thread that runs the round; null where it has nothing to add. */
export function subagentNextLines(o: Parameters<SubagentRound['next']>[0], host: RoundHost = T3_HOST): string | null {
	const { who: WHO, delegate: DELEGATE } = host;
	const { say, worktree, branch, head, wf, base, agentT2, reviewInbox, wait } = o;
	const first = say.split('\n')[0];
	if (first.startsWith('work assess:')) return [
		`${WHO} you run this round to its open PR yourself. ${PARENT_RULE}`,
		`- Start the assessor yourself, unless one you started for this HEAD is still running: ${host.firstDelegate}${DELEGATE}. Its task, whole: "You are the independent assessor of the wf round ${branch} in ${worktree}${head ? `, at HEAD ${head}` : ''}. You built none of this work. Run \`${wf} brief assess\` in that worktree and do exactly what it prints. Fix nothing." Add what to check hardest.`,
		'- Each assessment gets a new assessor: never this session, and never an assessor that already reported. After a repair, start a new one the same way.',
		`- Then ${endWith(branch, 'assessor running', 'end')} The assessor's completion wakes you: run \`${wf} next\`. ${FAILED('assessment written', wf)}`,
	].join('\n');
	if (first.startsWith('review: T2')) {
		if (agentT2) return [
			`${WHO} T2 on ${base} may be done by an independent agent (project rule agentT2Bases: ${agentT2}).`,
			`- Start it yourself, unless one you started is still running: ${DELEGATE}. Its task, whole: "You are T2 for the wf round ${branch} in ${worktree}, under the project rule that an independent agent may do T2 on ${base}. You built none of this round and wrote none of its assessments. Run \`WF_NO_OPEN=1 ${wf} review ${branch}\` in that worktree and do what it prints."`,
			'- Never this session, an assessor, or a T2 agent that already reported.',
			`- Then ${endWith(branch, 'T2 agent running', 'end')} Its completion wakes you: run \`${wf} next\` (approved: deliver; changes requested: build again, then a new assessor). ${FAILED('verdict recorded', wf)}`,
		].join('\n');
		if (reviewInbox) return `${WHO} T2 is the person's. Run \`${wf} review ${branch}\` yourself: it sends T2 to their Inbox (the first run asks for a guide, the next one sends it). Then ${endWith(branch, "T2 waiting on the person's Inbox", 'end')} Their verdict wakes this thread: run the \`${wf} review ${branch} --done\` it printed, then \`${wf} next\`.`;
		return `${WHO} T2 is the person's, and in a ${host.name} round wf records only their reply in the Inbox, whose code review is off or not reachable here. ${INBOX_NEEDED} Answer the parent: what was built, what the assessments found, and that the person's Inbox with code review is needed: turn it on, then \`${wf} review ${branch}\`. Then end your turn.`;
	}
	if (first.startsWith('wait user: PR ')) {
		// #275 review, 3: the card is in the line only when wf sent it (next.ts), and only the card wakes the round.
		const report = 'what was built, what the assessments and T2 found, the PR URL and head, and the exact';
		if (first.includes('(merge card: ')) return `${WHO} the PR is open and wf sent the merge card. If you have not yet, answer the parent now, once: ${report} \`${wf} next\`. ${endWith(branch, "PR open, waiting on the person's merge", 'Otherwise end')} The person's "done" on the merge card wakes this thread: run \`${wf} deliver\`, then \`${wf} next\`.`;
		return `${WHO} the PR is open, but wf has not sent the merge card, so nothing will wake this thread after the merge. Run \`${wf} next\` once more (it sends the card when it can). If the line still names no merge card, answer the parent: ${report} \`${wf} next\`, and that the parent must resume this round after the merge (\`${wf} deliver\`, then \`${wf} next\`).`;
	}
	if (first.startsWith('wait ')) return wait ? waitLines(wait, { branch, wf }, WHO) : null;
	if (first.startsWith('done:')) return `${WHO} the merge is reconciled. Answer the parent once more: the merge, the merged-base result, and this \`done:\` line. Leave the reap to the parent.`;
	return null;
}

/** The end of `wf brief assess` for a reader that is not the round: the assessor the round started. */
export function subagentAssessHandoff({ folder, assessmentFile }: Parameters<SubagentRound['assessHandoff']>[0], host: RoundHost = T3_HOST): string {
	return `\n## Handoff\n\nYou are the assessor a wf round started as a ${host.name} subagent. You built none of this work; if you did, stop and say so. Fix nothing, start no agents, and send nothing to the person: no \`wf ask\`, \`wf agree\` or \`wf review\`, whatever the steps above say about registering a question. A question or a blocker for the person goes in your report as \`Verdict: blocked\`, with the question in it; the round asks it. After writing \`${folder}/${assessmentFile}\` as specified above, run \`wf next\` once to check that wf takes it: if it prints \`work assess\` again, correct the assessment as it says. Then end your turn with your verdict and the first line \`wf next\` printed. Your completion wakes the round, which acts on it.\n`;
}

/** The T2 agent's steps that `WF_NO_OPEN=1 wf review` prints on an agentT2Bases base. */
export function subagentT2AgentSteps(o: Parameters<SubagentRound['t2AgentSteps']>[0] & { thread: string }): string {
	const { wf, branch, base, file, agentT2, thread } = o;
	return [
		`T2 by an independent agent (project rule agentT2Bases: ${agentT2}; round base ${base}). This T2 is yours only if you built none of this round and wrote none of its assessments; otherwise stop, and say so.`,
		'- Judge what the person would judge at T2 (the round skill, references/review.md, Final T2): the comparison above, the agreement, the assessment, the evidence, and what stays not measured. The presentation steps for a person do not apply: nobody else reads this chat.',
		`- In ${file}, under its newest header (do not edit the header): your comments, one \`path:line — text\` line each, then the line \`t2-by: agent ${thread}, project rule agentT2Bases ${agentT2}\`, then replace \`verdict: pending …\` with \`verdict: approved\` or \`verdict: changes-requested\`. \`wf review --done\` refuses an approval without that line.`,
		`- Run \`${wf} review ${branch} --done\`, then end your turn with its output and your verdict. Do not deliver, post, merge or start agents: the round that started you does that.`,
	].join('\n');
}

/** Why `WF_NO_OPEN=1 wf review` is refused in a T3 subagent (review.ts; #275 review 4 and 5, re-review L1 and M2). */
export function subagentT2Refusal({ wf, branch, base, agentT2, why }: Parameters<SubagentRound['t2Refusal']>[0], host: RoundHost = T3_HOST): string {
	const person = `send it to the person with \`${wf} review ${branch}${why === 'checkpoint' ? ' --checkpoint' : ''}\`, without WF_NO_OPEN`;
	switch (why) {
		case 'checkpoint': return `a checkpoint review is the person's, and in ${host === T3_HOST ? 'a T3 subagent' : host.name} only their Inbox reply is recorded: ${person}.`;
		case 'person-base': return `T2 on ${base} is the person's: no project rule lets an agent record it (agentT2Bases). If you are an agent asked to do this T2, stop and say so. The round should ${person}.`;
		case 'no-round-thread': return `this round records no thread that runs it, so wf cannot tell a T2 agent from the round itself and an agent may not do its T2. If you are an agent asked to do this T2, stop and say so. The round should claim itself with \`${wf} claim\` in its own session, or ${person}.`;
		case 'unconfirmed': return `${host.name} did not confirm which thread this is (it reads the thread from this session's ${host.name} credentials), so wf cannot tell a T2 agent from the round itself and an agent may not do this T2 now. If you are an agent asked to do this T2, stop and say so. The round can ${person}.`;
		case 'main-agent': return `this is a session's main agent, and only a fresh subagent of the round's session may do its T2: the round starts one as \`${wf} next\` says, or should ${person}.`;
		case 'own': return `this thread runs or ran the round (or ran its build commands), so it cannot be its own T2: start a fresh T2 agent as \`${wf} next\` says, or ${person}.`;
	}
}

/** The line for a round that records no thread that runs it (next.ts subagentRoundLines; #275 re-review M2). */
export function subagentUnclaimed({ wf, roundThread = null, building = false }: Parameters<SubagentRound['unclaimed']>[0], host: RoundHost = T3_HOST): string {
	if (building) return `${host.who} this thread runs the round's build commands, and ${roundThread ? `the thread recorded as running the round is another (${roundThread})` : 'the round records no thread that runs it'}. wf recorded this thread as one that built the round: it may not approve the round's T2. If your parent started you to run or resume this round, run \`${wf} claim\`, then \`${wf} next\`. An assessor or T2 agent does not run build commands.`;
	return `${host.who} this round records no thread that runs it, so it runs as before: the parent starts its assessor, and its T2 is the person's. If your parent started you to run or resume this round, run \`${wf} claim\`, then \`${wf} next\`: the claimed thread runs the round to its open PR itself. An assessor or T2 agent ignores this.`;
}

/** The pieces a T3 subagent gets; null outside a delegated T3 thread (the caller checks the credentials). */
export function t3SubagentRound(env: NodeJS.ProcessEnv, readThread: (env: NodeJS.ProcessEnv) => Promise<string | null> = readT3CallerThread): SubagentRound | null {
	if (!isT3Subagent(env)) return null;
	const thread = env.T3CODE_THREAD_ID!.trim();
	let confirmed: Promise<string | null> | null = null;
	return {
		host: T3_HOST.name,
		thread,
		confirmedThread: () => (confirmed ??= readThread(env)),
		next: (o) => subagentNextLines(o),
		assessHandoff: (o) => subagentAssessHandoff(o),
		t2AgentSteps: (o) => subagentT2AgentSteps({ ...o, thread }),
		t2Refusal: (o) => subagentT2Refusal(o),
		unclaimed: (o) => subagentUnclaimed(o),
	};
}
