// env/wf.ts — Shay's wf: the kit (../src/run.ts) with his machine plugged into its seams (../src/seams.ts):
// worktrunk and its hooks, the one MongoDB the worktrees' databases share, portless, plannotator,
// herdr, rex, and self-update from shayshahal/wf. ~/bin/wf and worktrunk's hooks run it
// through env/wf.mjs; the team's plugin runs the kit's own ../wf.mjs (kit and env plan, 2026-09-27).
import { run } from '../src/run.ts';
import { herdrOpener } from './adapters/herdr.ts';
import { herdrWorkspaceHandoff, runHerdrWorkspaces } from './adapters/herdr-workspaces.ts';
import { processCwds } from './adapters/processes.ts';
import { rexReviewerHandoff, rexWorkspaceHandoff, runRexWorkspaces } from './adapters/rex-workspaces.ts';
import { annotateFile, isPlannotatorPresent } from './adapters/plannotator.ts';
import { questionInbox, reviewInbox } from './adapters/plannotator-inbox.ts';
import { plannotatorReviewGuidance, reviewDiff } from './adapters/plannotator-review.ts';
import { piModelsForProvider, resolvePi } from './models.ts';
import * as jewelryx from './projects/jewelryx/index.ts';
import { autoUpdate } from './update.ts';
import { createWorktree, removalPlan } from './worktrees.ts';

// `entry` is env/wf.mjs, the file ~/bin/wf and the hooks call: autoUpdate re-runs it, the hooks name it.
export async function runEnvWf(entry: string, argv: string[]) {
	// The installed copy follows shayshahal/wf main: a pushed change is live on the next run (update.ts).
	// Not under a hook: wt runs the pre-start steps in parallel, and an update swaps the installed
	// folder while the others are still loading from it.
	// `hook install` is run by hand, not by wt: it updates first, so the hooks it writes call the newest
	// copy (it did not, 2026-09-24: installed from the old copy after a push).
	if (argv[0] !== 'hook' || argv[1] === 'install') autoUpdate(entry, argv);

	const env = { ...process.env };
	const models = piModelsForProvider(env.PI_PROVIDER);
	// Herdr first: a Herdr pane inside a Rex terminal is still driven through Herdr's workspaces.
	const workspaceHandoff = herdrWorkspaceHandoff(env) ?? rexWorkspaceHandoff(env);
	const reviewerHandoff = rexReviewerHandoff(env);
	await run(argv, {
		entry,
		madeBy: 'env',
		createWorktree,
		removalPlan,
		reviewUI: { available: isPlannotatorPresent, annotate: annotateFile, reviewDiff, diffGuidance: plannotatorReviewGuidance },
		reviewInbox,
		inbox: questionInbox,
		opener: herdrOpener,
		...(workspaceHandoff ? { workspaceHandoff } : {}),
		...(reviewerHandoff ? { reviewerHandoff } : {}),
		processCwds,
		commands: {
			herdr: runHerdrWorkspaces,
			rex: runRexWorkspaces,
			hook: async (a) => (await import('./hook.ts')).runHook(a),
			update: async () => (await import('./update.ts')).runUpdate(),
		},
		project: jewelryx.pieces,
		models,
		resolveModel: resolvePi,
	});
}
