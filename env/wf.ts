// env/wf.ts — Shay's wf: the kit (../src/run.ts) with his machine plugged into its seams (../src/seams.ts):
// worktrunk and its hooks, the one MongoDB the worktrees' databases share, portless, plannotator,
// rex, herdr, and self-update from shayshahal/wf. ~/bin/wf and worktrunk's hooks run it
// through env/wf.mjs; the team's plugin runs the kit's own ../wf.mjs (kit and env plan, 2026-09-27).
import { run } from '../src/run.ts';
import { herdrWorkspaceHandoff, runHerdrWorkspaces } from './adapters/herdr-workspaces.ts';
import { sessionOpener } from './adapters/opener.ts';
import { processCwds } from './adapters/processes.ts';
import { rexReviewerHandoff, rexWorkspaceHandoff, runRexWorkspaces } from './adapters/rex-workspaces.ts';
import { annotateFile, isPlannotatorPresent } from './adapters/plannotator.ts';
import { createQuestionInbox, createReviewInbox, questionInboxOptions, reviewInboxOptions } from './adapters/plannotator-inbox.ts';
import { coordinatorRoundChanged, trackRoundThread } from './coordinator.ts';
import { plannotatorReviewGuidance, reviewDiff } from './adapters/plannotator-review.ts';
import * as jewelryx from './projects/jewelryx/index.ts';
import { autoUpdate } from './update.ts';
import { createWorktree, removalPlan, worktreesHome } from './worktrees.ts';

// `entry` is env/wf.mjs, the file ~/bin/wf and the hooks call: autoUpdate re-runs it, the hooks name it.
export async function runEnvWf(entry: string, argv: string[]) {
	// The installed copy follows shayshahal/wf main: a pushed change is live on the next run (update.ts).
	// Not under a hook: wt runs the pre-start steps in parallel, and an update swaps the installed
	// folder while the others are still loading from it.
	// `hook install` is run by hand, not by wt: it updates first, so the hooks it writes call the newest
	// copy (it did not, 2026-09-24: installed from the old copy after a push).
	// Nor under the coordinator's drain: it runs detached beside a round's commands (coordinator.ts).
	const background = argv[0] === 'coordinator' && argv[1] === 'drain';
	if (!background && (argv[0] !== 'hook' || argv[1] === 'install')) autoUpdate(entry, argv);

	const env = { ...process.env };
	// Herdr first: a Herdr terminal inside a Rex pane is still driven through Herdr's spaces (Shay, 2026-12-12).
	const workspaceHandoff = herdrWorkspaceHandoff(env) ?? rexWorkspaceHandoff(env);
	const reviewerHandoff = rexReviewerHandoff(env);
	await run(argv, {
		entry,
		madeBy: 'env',
		worktreesHome: (repository) => worktreesHome(repository),
		createWorktree,
		removalPlan,
		reviewUI: { available: isPlannotatorPresent, annotate: annotateFile, reviewDiff, diffGuidance: plannotatorReviewGuidance },
		// A thread a round's send starts goes under Shay's Inbox coordinator, when he has one (coordinator.ts).
		reviewInbox: createReviewInbox({ ...reviewInboxOptions, onThread: (o) => trackRoundThread(o) }),
		inbox: createQuestionInbox({ ...questionInboxOptions, onThread: (o) => trackRoundThread(o) }),
		roundChanged: (worktree) => coordinatorRoundChanged(worktree),
		opener: () => sessionOpener(process.env),
		...(workspaceHandoff ? { workspaceHandoff } : {}),
		...(reviewerHandoff ? { reviewerHandoff } : {}),
		processCwds,
		commands: {
			herdr: runHerdrWorkspaces,
			rex: runRexWorkspaces,
			hook: async (a) => (await import('./hook.ts')).runHook(a),
			update: async () => (await import('./update.ts')).runUpdate(),
			coordinator: async (a) => (await import('./coordinator.ts')).runCoordinator(a),
		},
		project: jewelryx.pieces,
	});
}
