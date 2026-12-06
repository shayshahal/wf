// git-worktree.ts — the kit's worktrees, where no env plugs its own in (seams.ts): plain git,
// in <repo>/.claude/worktrees/<slug>, Claude Code Desktop's own place (kit and env plan, step 3), or
// wherever the machine's seams.worktreesHome puts them.
//   create: git worktree add, the project's setup steps side by side (no stack: the phases that use one
//           start it, serve.ts ensureServers)
//   remove: stop the stack, close the show browser, the project's teardown while the worktree is still
//           there, then the folder
import { closeSync, openSync, readFileSync } from 'node:fs';
import { addWorktree } from './workspace-allocation.ts';
import { spawn } from 'node:child_process';
import { setup, stopCheckoutStack, teardown } from '../project.ts';
import type { RemovalStep, Seams, Worktree } from '../seams.ts';
import { stopWorktreeServers } from './serve.ts';
import { stopShowBrowser } from './show-browser.ts';
import { stopWorktreeProcesses } from './worktree-processes.ts';
import { basePortForBranch, excludeWfFolder, excludeWorktreesHome, slugForBranch } from './worktree.ts';

// The project's setup steps all at once, as worktrunk runs them: a command runs in a shell, its
// output in the log; a function is awaited here. Returns the failed steps.
async function runSetup({ worktree, slug, port, fd }: { worktree: string; slug: string; port: number; fd: number }) {
	const runs = Object.entries(setup).map(([name, step]) => (typeof step === 'string'
		? new Promise<string | null>((resolve) => spawn(step, { cwd: worktree, shell: true, stdio: ['ignore', fd, fd] })
			.on('error', (e) => resolve(`${name}: ${e.message}`))
			.on('exit', (code) => resolve(code === 0 ? null : `${name} (exit ${code})`)))
		: Promise.resolve().then(() => step({ worktree, slug, port })).then(() => null, (e) => `${name}: ${e.message}`)));
	return (await Promise.all(runs)).filter(Boolean);
}

export { addWorktree } from './workspace-allocation.ts';

/** Create at the supplied destination; failed setup leaves the worktree for inspection and `wf reap`. */
export async function createWorktree({ branch, base, log, path, repository, setup: setupMode, port }: Parameters<NonNullable<Seams['createWorktree']>>[0]): Promise<Worktree> {
	addWorktree({ branch, path, base, cwd: repository, hooks: setupMode === 'none' ? 'disabled' : undefined });
	if (setupMode === 'none') return { path, branch };
	await setupCheckout({ path, branch, port: port ?? basePortForBranch(branch), log });
	return { path, branch };
}

/** The project's setup in an existing checkout: a created worktree's, and an adopted one's (`wf new --here`). */
export async function setupCheckout({ path, branch, port, log }: Parameters<NonNullable<Seams['setupCheckout']>>[0]): Promise<void> {
	excludeWfFolder(path);
	// The person's clone must not show the rounds as untracked files: JewelryX's main branch ignores
	// no .claude/ (its .gitignore was five weeks behind dev's, 2026-09-27), and a clone on main is
	// where a teammate starts. Only when the worktrees folder is inside the clone (worktreesHomeExclude).
	excludeWorktreesHome(path);
	const fd = openSync(log, 'w');
	const failed = await runSetup({ worktree: path, slug: slugForBranch(branch), port, fd });
	closeSync(fd);
	if (failed.length) throw new Error(`${readFileSync(log, 'utf8').trimEnd().split('\n').slice(-40).join('\n')}\nsetup failed: ${failed.join(', ')} (log: ${log}; worktree left at ${path})`);
}

// Pure but for the pid file: the ordered steps. The project's teardown runs before the folder goes:
// dropping the database takes the worktree's own python. No `git worktree remove`: rm and prune do
// the same without a path through the shell reap runs commands in. `checkout: 'keep'` (a checkout a
// session host created, adopted by `wf new --here`) ends after the teardown: the host owns the folder.
// Each step declares what it removes (seams.ts RemovalStep): prune drops the registration of `path`.
export function removalPlan({ path, slug, checkout, tools }: Pick<Parameters<NonNullable<Seams['removalPlan']>>[0], 'path' | 'slug' | 'pid' | 'checkout' | 'tools'>): RemovalStep[] {
	return [
		...releaseCheckoutSteps(path),
		...teardown({ slug, worktree: path, ...(tools !== undefined ? { tools } : {}) }),
		...(checkout === 'keep' ? [] : [
			{ label: 'rm -rf worktree', rm: path },
			{ label: 'git worktree prune', cmd: 'git', args: ['worktree', 'prune'], removes: [path] },
		]),
	];
}

/** What a round started from its checkout, stopped before the project's teardown: every machine's plan opens with these. */
export function releaseCheckoutSteps(path: string): RemovalStep[] {
	return [
		{ label: 'stop owned servers', removes: [], run: async () => {
			const result = await stopWorktreeServers(path);
			if (result.kind === 'refused') throw new Error(result.why);
			if (result.kind === 'stopped' && result.leftovers !== undefined) console.log(`the recorded server ${result.pid} had exited; stopped ${result.leftovers} process(es) it left`);
			// And what the project's own tools started here: it holds the folder the same way (2026-11-19).
			const stopped = stopCheckoutStack(path);
			if (stopped) console.log(stopped);
			// And what anyone else started from the worktree's own files: a Playwright daemon the round's
			// agent ran from its node_modules held the folder (2026-11-22).
			const swept = stopWorktreeProcesses(path);
			if (swept) console.log(swept);
		} },
		// The window `wf show` opened outlives wf and holds the folder on Windows: release it before
		// teardown and rm, or reap's delete fails with EPERM (#180).
		{ label: 'close the show browser', removes: [], run: async () => {
			const result = await stopShowBrowser(path);
			if (result.kind === 'refused') throw new Error(result.why);
			// The step's own say is just "ok": name what it stopped, so a reap shows the window is gone.
			if (result.kind === 'stopped' && result.stopped) console.log(`closed ${result.stopped} browser process(es) wf show opened`);
		} },
	];
}
