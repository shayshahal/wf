// pi-roam-round.ts — a round that runs in a Pi Roam session follows the rules of a round in a T3 subagent
// (t3-round.ts): it runs itself to its open PR, starts its own assessor and T2 agent, and never approves
// itself. Until 2026-12-23 wf could not tell one Pi Roam agent from another, so those rounds were made
// `--inbox-only` and every T2 waited for the person (10 minutes to 2 hours each, 5 rounds).
//
// How the caller is known: the wf bridge plugin in Pi Roam (shayshahal's pi-wf-bridge) sees which
// conversation makes a bash call. For one that names wf it sets WF_PI_ROAM_CALLER for that call,
// `<thread>#<ticket>`, and files the ticket's hash with the thread under ~/.local/state/wf/pi-roam-callers.
// The file goes when the call ends. wf takes the thread only when the file bears it out: a caller that
// outlived its call, or a thread name alone, is confirmed as nobody.
// A thread is `pi-roam:<session>/main`, or `pi-roam:<session>/<conversation>` for a subagent. Every branch of a
// session's main conversation is `main`: a branch is the round's own agent under a new id, not a fresh one. So is a
// subagent forked from it. A main agent never does a T2 (agent-t2.ts mainAgentThread): it may be the coordinator.
// A mark whose call ended marks nothing: a T3 or a pi CLI started from a marked call keeps its own rules.
// As in T3, this guards against a mistake or a shortcut, not against an agent that forges the file.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { SubagentRound } from '../seams.ts';
import { type RoundHost, subagentAssessHandoff, subagentNextLines, subagentT2AgentSteps, subagentT2Refusal, subagentUnclaimed } from './t3-round.ts';

/** The variable the wf bridge sets for one bash call: `<thread>#<ticket>`. */
export const PI_ROAM_CALLER = 'WF_PI_ROAM_CALLER';
/** Where the wf bridge files the tickets of the calls under way. */
export const piRoamCallersDir = (): string => join(homedir(), '.local', 'state', 'wf', 'pi-roam-callers');

const CALLER = /^(pi-roam:[\w-]+\/[\w-]+)#([\w-]{20,})$/;

/** Pure: the thread and ticket the environment names, or null outside a Pi Roam bash call. */
export function piRoamCaller(env: NodeJS.ProcessEnv): { thread: string; ticket: string } | null {
	const found = CALLER.exec(env[PI_ROAM_CALLER]?.trim() ?? '');
	return found ? { thread: found[1], ticket: found[2] } : null;
}

/** The thread Pi Roam filed the caller's ticket for, or null when it filed none (the call ended) or another. */
export function readPiRoamCaller(env: NodeJS.ProcessEnv, dir: string = piRoamCallersDir()): string | null {
	const caller = piRoamCaller(env);
	if (!caller) return null;
	try {
		const filed = JSON.parse(readFileSync(join(dir, `${createHash('sha256').update(caller.ticket).digest('hex')}.json`), 'utf8')) as { thread?: unknown };
		return filed.thread === caller.thread ? caller.thread : null;
	} catch { /* no such ticket, or not readable: nobody is confirmed */ return null; }
}

/** The words of a round in Pi Roam, where T3's name its own tools. */
export const PI_ROAM_HOST: RoundHost = {
	name: 'Pi Roam',
	who: 'round in Pi Roam:',
	delegate: '`pi__subagents__tools__spawn` with a name of its own, context "fresh", location this worktree, no `wait`, and the model your brief names for it',
	firstDelegate: '',
};

/** What "the parent" is for this agent and how it is told, and where a question for the person goes. */
export function piRoamRoute(thread: string): string {
	const parent = thread.endsWith('/main')
		? 'the parent is the session that briefed you; ending your turn tells it nothing, so message it with `pi__agent_to_agent__messages__send` (refused: `wf ask` puts it in the person\'s Inbox)'
		: 'the parent is your session\'s main agent; the answer that ends your turn reaches it';
	return `${PI_ROAM_HOST.who} ${parent}. A question for the person goes through \`wf ask\`, which puts it in their Inbox, never only to the parent or into this chat.`;
}

/** The rounds the wf bridge wakes when the person replies. */
export const piRoamRoundsFile = (): string => join(homedir(), '.config', 'wf', 'pi-roam-rounds.json');

/** Lists `worktree` as run by the thread's session, so the bridge wakes it; the line that says so. */
export function registerPiRoamRound(worktree: string, thread: string, file: string = piRoamRoundsFile()): string {
	const session = thread.slice('pi-roam:'.length).split('/')[0];
	const at = worktree.replace(/\\/g, '/');
	const entry = `{ "worktree": "${at}", "session": "${session}" }`;
	try {
		let rounds: { worktree?: unknown; session?: unknown }[] = [];
		let text: string | null = null;
		try { text = readFileSync(file, 'utf8'); } catch { /* no list yet: this is its first round */ }
		if (text !== null) {
			const filed = (JSON.parse(text) as { rounds?: unknown }).rounds;
			if (!Array.isArray(filed)) throw new Error('it has no `rounds` list');
			rounds = filed as typeof rounds;
		}
		mkdirSync(dirname(file), { recursive: true });
		const temp = `${file}.${process.pid}.tmp`;
		writeFileSync(temp, `${JSON.stringify({ rounds: [...rounds.filter((r) => r.worktree !== at), { worktree: at, session }] }, null, 2)}\n`);
		renameSync(temp, file);
		return "the person's Inbox replies wake this session (wf bridge)";
	} catch (e) {
		return `the person's Inbox replies will not wake this session: ${file} was not changed (${e instanceof Error ? e.message : String(e)}). Add ${entry} to its \`rounds\``;
	}
}

/** The pieces a Pi Roam agent gets; null outside a bash call the wf bridge marked, while it runs. */
export function piRoamRound(env: NodeJS.ProcessEnv, dir?: string): SubagentRound | null {
	const thread = readPiRoamCaller(env, dir);
	if (!thread) return null;
	return {
		host: PI_ROAM_HOST.name,
		thread,
		confirmedThread: async () => readPiRoamCaller(env, dir),
		claimed: (worktree) => registerPiRoamRound(worktree, thread),
		next: (o) => {
			const lines = subagentNextLines(o, PI_ROAM_HOST);
			return lines && /answer the parent/i.test(lines) ? `${lines}\n${piRoamRoute(thread)}` : lines;
		},
		assessHandoff: (o) => subagentAssessHandoff(o, PI_ROAM_HOST),
		t2AgentSteps: (o) => subagentT2AgentSteps({ ...o, thread }),
		t2Refusal: (o) => subagentT2Refusal(o, PI_ROAM_HOST),
		unclaimed: (o) => subagentUnclaimed(o, PI_ROAM_HOST),
	};
}
