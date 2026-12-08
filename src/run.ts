// run.ts — the dispatcher: run(argv, pieces). wf.mjs calls it with the kit's defaults, an env's
// entry with its own pieces plugged into the seams (seams.ts).
// Commands: next, brief, step, status, new, serve, check, models, classify, agree + review
// (human touchpoints), the project's own (project.ts commands: JewelryX's seed, show) and the env's.
import { plug, seams } from './seams.ts';
import type { Command, Seams } from './seams.ts';
import { refusalKind, refuseCaller } from './refusal.ts';
import { deliveredCommandGap } from './round/delivered-round.ts';
import { t3SessionSeams } from './plugin/t3code.ts';

// A wf command that exits non-zero inside a round goes to .wf/events.log, for the line reap prints
// (friction.ts): a refusal was only in the session's scrollback until 2026-09-28. Its message is the
// last console.error line; the exit handler has to write synchronously. `kind` is `caller` for the
// refusals wf makes before it reads the round (refusal.ts), which the record counts apart.
async function logRefusals(argv: string[]) {
	if (['hook', 'update', 'skill'].includes(argv[0])) return;
	const { refusalLine } = await import('./round/friction.ts');
	const { appendFileSync, existsSync } = await import('node:fs');
	const { join } = await import('node:path');
	const { toplevelOf } = await import('./round/state.ts');
	let message = '';
	const error = console.error;
	console.error = (...args: unknown[]) => {
		message = args.join(' ');
		error(...args);
	};
	process.on('exit', (code) => {
		const line = refusalLine({ ts: new Date().toISOString(), argv, code, message, kind: refusalKind() });
		if (!line) return;
		try {
			const dir = join(toplevelOf(), '.wf');
			if (existsSync(join(dir, 'state.json'))) appendFileSync(join(dir, 'events.log'), `${line}\n`);
		} catch { /* not in a git tree: no round to log for */ }
	});
}

// Pure: whether argv asks for help. No command reads --help, so each took it as one more argument
// and ran: `wf serve --help` started a worktree's stack (2026-10-06, an agent looking for usage).
export const wantsHelp = (argv: string[]) => argv[0] === 'help' || argv.some((a) => a === '--help' || a === '-h');

async function usage() {
	const { commands } = await import('./project.ts');
	const own = Object.keys({ ...commands, ...seams.commands });
	return `usage: wf <new|serve|next|brief|notes|skill|step|prompt|check|models|deliver|ask|decide|correct|inbox|status|reap|records|claim|ticket|classify|agree|review${own.map((c) => `|${c}`).join('')}> [...]`;
}

/** Pure: whether a command-line `wf step <name>` records its T3 thread as a builder of the round. */
export const stepRecordsBuilder = (step: string | undefined): boolean => Boolean(step) && step !== 'classify';

export async function run(argv: string[], pieces: Partial<Seams> = {}) {
	// JX-1433: the skill enters the kit, not the machine entry. Host capabilities belong to both.
	plug({ ...t3SessionSeams({ ...process.env }), ...pieces });
	const [cmd, ...rest] = argv;
	if (wantsHelp(argv)) {
		console.log(`${await usage()}\nPortable skill: wf skill export <new-directory>\nStart by reading the round SKILL.md; wf notes prints project guidance and workflow references.`);
		return;
	}
	// Windows .cmd shims (portless, pnpm) need shell: true, and Node then prints DEP0190 on every spawn
	// that passes args (reap printed it on every run). Every argv wf spawns is one it built itself.
	process.noDeprecation = true;
	await logRefusals(argv);
	let roundWorktree: string | null = null;
	// Environment hooks/update and skill packaging are not round mutations.
	// Releasing a verified stack needs no round schema/entry permission: old rounds leak too.
	if (!['hook', 'update', 'skill'].includes(cmd) && !(cmd === 'serve' && rest.includes('--stop'))) {
		const { CorruptStateError, entryGap, legacyStateGap, readState, toplevelOf } = await import('./round/state.ts');
		let gap = null;
		try {
			const top = toplevelOf();
			const state = readState(top);
			if (state) roundWorktree = top;
			// A state from the old runtime is refused before any mutating command reads it (finish-before-
			// release, #110): `wf next` steps the round and records questions, so it refuses too. `status`
			// and `classify` are read-only and may still inspect an old round. `entryGap` (a round made by
			// another entry) is not applied to `next`, which a resumed session runs from the same entry.
			const legacy = ['status', 'classify'].includes(cmd) ? null : legacyStateGap(state);
			const entry = ['status', 'next'].includes(cmd) ? null : entryGap(state, seams.madeBy);
			gap = legacy ?? entry ?? deliveredCommandGap(state, argv);
		} catch (e) {
			// A state file that is not the round's is the round's: report it and stop, instead of running
			// the command as if there were no round here (issue #107).
			if (e instanceof CorruptStateError) { console.error(`wf: ${e.message}`); process.exit(1); }
			/* not in a git tree: no round to check the entry of */
		}
		if (gap) {
			console.error(`wf: ${gap}`);
			process.exit(1);
		}
	}
	// Named human gates check their resolved target themselves, not the caller's current worktree.
	// Keep this outside the Git/state catch: a binding reader failure is never "not in a git tree".
	if (roundWorktree && !['status', 'classify', 'notes', 'models', 'new', 'reap', 'agree', 'review'].includes(cmd)) {
		const { roundWorkspaceGap } = await import('./worktrees/session-workspace.ts');
		const gap = await roundWorkspaceGap(roundWorktree);
		if (gap) {
			console.error(`wf: ${gap}`);
			process.exit(1);
		}
	}
	// Upgrade existing rounds too: each round's ignore rule is local, so another worktree
	// changing shared Git excludes cannot expose our metadata mid-check (JX-1239, 2026-10-12).
	if (['next', 'brief', 'step', 'check', 'deliver'].includes(cmd)) {
		const { readState, toplevelOf } = await import('./round/state.ts');
		let top: string | null = null;
		try { top = toplevelOf(); } catch { /* outside a worktree: the command reports its own usage */ }
		if (top && readState(top)?.folder) {
			const { excludeWfFolder } = await import('./worktrees/worktree.ts');
			excludeWfFolder(top);
		}
	}
	if (cmd === 'step') {
		const { runStep, stepPositional } = await import('./round/step.ts');
		await runStep(rest);
		// A step typed by a session works the round: a T3 thread other than the round's is recorded as a
		// builder (claim.ts; #275 re-review 3, M1), whatever the step but classify (wf new's, before a round
		// has a thread). Not wf next's own steps: an assessor runs those.
		if (stepRecordsBuilder(stepPositional(rest))) {
			const { noteBuilderThread } = await import('./round/claim.ts');
			const { toplevelOf } = await import('./round/state.ts');
			const line = await noteBuilderThread(toplevelOf());
			if (line) console.error(line);
		}
	} else if (cmd === 'new') {
		const { runNew } = await import('./worktrees/new.ts');
		await runNew(rest);
	} else if (cmd === 'serve') {
		const { runServe } = await import('./worktrees/serve.ts');
		await runServe(rest);
	} else if (cmd === 'status') {
		const { runStatus } = await import('./round/status.ts');
		await runStatus(rest);
	} else if (cmd === 'next') {
		const { runNext } = await import('./round/next.ts');
		await runNext();
	} else if (cmd === 'notes') {
		const { runNotes } = await import('./round/notes.ts');
		runNotes();
	} else if (cmd === 'skill') {
		const { runSkillExport } = await import('./skill/skill-export.ts');
		await runSkillExport(rest);
	} else if (cmd === 'brief') {
		const { runBrief } = await import('./round/brief.ts');
		await runBrief(rest);
	} else if (cmd === 'prompt') {
		const { runPrompt } = await import('./round/prompt.ts');
		runPrompt(rest);
	} else if (cmd === 'check') {
		const { runCheck } = await import('./gates/check.ts');
		await runCheck(rest);
	} else if (cmd === 'models') {
		const { runModels } = await import('./models.ts');
		runModels(seams.models, seams.resolveModel);
	} else if (cmd === 'deliver') {
		const { runDeliver } = await import('./gates/deliver.ts');
		await runDeliver();
	} else if (cmd === 'ask') {
		const { runAsk } = await import('./round/ask.ts');
		await runAsk(rest);
	} else if (cmd === 'decide') {
		const { runDecide } = await import('./round/ask.ts');
		await runDecide(rest);
	} else if (cmd === 'correct') {
		const { runCorrect } = await import('./round/corrections.ts');
		runCorrect(rest);
	} else if (cmd === 'inbox') {
		const { runInbox } = await import('./round/inbox.ts');
		await runInbox(rest);
	} else if (cmd === 'reap') {
		const { runReap } = await import('./worktrees/reap.ts');
		await runReap(rest);
	} else if (cmd === 'ticket') {
		const { runTicket } = await import('./round/ticket.ts');
		runTicket(rest);
	} else if (cmd === 'claim') {
		const { runClaim } = await import('./round/claim.ts');
		await runClaim(rest);
	} else if (cmd === 'records') {
		const { runRecords } = await import('./round/records-command.ts');
		await runRecords(rest);
	} else if (cmd === 'classify') {
		// The command's arguments belong to runClassify; only importing the module ran nothing
		// (its standalone guard keys on argv[1], which is wf.mjs here) and exited 0 (2026-10-09).
		const { runClassify } = await import('./gates/classify.ts');
		runClassify(rest);
	} else if (cmd === 'agree') {
		const { runAgree } = await import('./gates/agree.ts');
		await runAgree(rest);
	} else if (cmd === 'review') {
		const { runReview } = await import('./gates/review.ts');
		await runReview(rest);
	} else {
		const { commands } = await import('./project.ts');
		const all: Record<string, Command> = { ...commands, ...seams.commands };
		if (Object.hasOwn(all, cmd)) await all[cmd](rest);
		else {
			console.log(await usage());
			refuseCaller();
		}
	}
}
