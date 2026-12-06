// env/worktrees.ts — Shay's worktrees: worktrunk creates them (with wf's hooks, env/hook.ts) and
// removes them. Plugged into the kit's createWorktree and removalPlan seams by env/wf.mjs.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, dirname } from 'node:path';
import { withGitHooksDisabled } from '../src/worktrees/git-hooks.ts';
import { teardown } from '../src/project.ts';
import { releaseCheckoutSteps } from '../src/worktrees/git-worktree.ts';
import { excludeWfFolder, excludeWorktreesHome, resolveWorktree, listWorktrees } from '../src/worktrees/worktree.ts';
import type { RemovalStep, Seams, Worktree } from '../src/seams.ts';

// Pure: Shay's folder for a repository's worktrees, ~/work/wt/<repository name>, the same for rounds
// made in Rex pi and in T3 (Shay, 2026-12-06, Inbox thread "Worktrees without herdr": no more herdr,
// one folder instead of <repo>/.claude/worktrees). `repository` is the main checkout or the folder
// holding a bare repository (C:/Users/Shay/work/jeweleryx/.bare → jeweleryx). Plugged into
// seams.worktreesHome by env/wf.ts.
/** Every worktree of a repository in one folder outside it: <home>/work/wt/<repository name>. */
export function worktreesHome(repository: string, home: string = homedir()): string {
	return `${home.replace(/\\/g, '/').replace(/\/+$/, '')}/work/wt/${basename(repository.replace(/\\/g, '/').replace(/\/+$/, ''))}`;
}

// Created with no hooks, then only wf's (`wt hook <type> user:`) run inside it. worktrunk reads the
// project's hooks from the folder the command runs in, and 20 older checkouts still carry the
// .config/wt.toml that left JewelryX in #222: from one of them, `wt switch --create` ran those too,
// against scripts the new checkout no longer has, and the create failed (2026-09-24).
// No post-start hook: nothing serves the worktree from here (serve.ts ensureServers starts the stack
// when a phase needs it; until 2026-10-04 wt's post-start tether ran it). wt's output goes to a log
// file. Returns the worktree, or throws with the log.
/** Allocate at wf's destination without changing saved wt config; verify placement before any setup. */
export function createWorktree({ branch, base, log, path, repository, setup: setupMode, port }: Parameters<NonNullable<Seams['createWorktree']>>[0]): Worktree {
	const fd = openSync(log, 'w');
	try {
		const step = (label: string, args: string[], cwd?: string, env?: NodeJS.ProcessEnv) => {
			const r = spawnSync('wt', args, { stdio: ['ignore', fd, fd], cwd, env });
			if (r.status === 0) return;
			throw new Error(`${readFileSync(log, 'utf8').trimEnd()}\n${label} failed (exit ${r.status})`);
		};
		// 2026-10-19: wt's global destination belongs to other tools. A TOML basic string
		// uses JSON's escapes; slash normalization avoids Windows backslashes being escapes.
		const destination = JSON.stringify(path.replace(/\\/g, '/')).replace(/\x7f/g, '\\u007f');
		const create = (env?: NodeJS.ProcessEnv) => step('wt switch --create', ['switch', '--create', branch, '--base', base, '--yes', '--no-cd', '--no-hooks', '--config-set', `worktree-path=${destination}`], repository, env);
		// The folder ~/work/wt/<repository> (worktreesHome) does not exist before the repository's first
		// round; git makes a destination's parents, but wt's own checks run first.
		mkdirSync(dirname(path), { recursive: true });
		// --no-hooks suppresses Worktrunk hooks, not Git's post-checkout/reference hooks.
		if (setupMode === 'none') withGitHooksDisabled(create);
		else create();
		const tree = resolveWorktree(branch, listWorktrees(repository));
		const canonical = (p: string) => {
			const resolved = realpathSync.native(p);
			return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
		};
		if (!existsSync(path) || canonical(tree.path) !== canonical(path)) throw new Error(`wt allocation destination mismatch: requested ${path}; registered ${tree.path}. Worktree left untouched; setup not run`);
		// Neutral callers perform explicit adapter setup in-process, never the ambient project hooks.
		if (setupMode === 'none') return tree;
		excludeWfFolder(tree.path);
		// Hides the worktrees folder only where it is inside the clone (the kit's .claude/worktrees). Shay's
		// is outside every repository (worktreesHome below, 2026-12-06), so this adds nothing there; kept so
		// that dropping the env's placement never leaves the clone listing rounds as untracked files.
		excludeWorktreesHome(tree.path);
		// wt hands the hooks its own hash_port; WF_BASE_PORT is the one wf chose (env/hook.ts), which differs when the hashed one was held.
		step('pre-start hooks', ['hook', 'pre-start', 'user:', '--yes'], tree.path, port === undefined ? undefined : { ...process.env, WF_BASE_PORT: String(port) });
		return tree;
	} finally { closeSync(fd); }
}

// Pure: the ordered steps. `rm` is done in-process (fs.rmSync), so it carries no cmd. `platform` is
// kept in the signature so the selfcheck can check Windows's plan on any machine (it read
// process.platform and was red everywhere but Windows, 2026-10-03).
export function removalPlan({ branch, path, slug, checkout, tools }: Parameters<NonNullable<Seams['removalPlan']>>[0], platform: NodeJS.Platform = process.platform): RemovalStep[] {
	// Verified release must succeed before the project's teardown can remove scenario data.
	// The safe cwd and recovery journal belong to reap, outside the directory wt may unregister.
	// `checkout: 'keep'`: a session host's checkout adopted by `wf new --here`. wt never made it, and
	// the host owns its folder and branch, so the plan ends after the teardown.
	return [
		...releaseCheckoutSteps(path),
		...teardown({ slug, worktree: path, ...(tools !== undefined ? { tools } : {}) }),
		...(checkout === 'keep' ? [] : [
			{ label: 'wt remove', cmd: 'wt', args: ['remove', branch, '--no-delete-branch', '--force', '--foreground', '-y'], removes: [path] },
			{ label: 'rm -rf worktree', rm: path },
			{ label: 'git worktree prune', cmd: 'git', args: ['worktree', 'prune'], removes: [path] },
		]),
	];
}
