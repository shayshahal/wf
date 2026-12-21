#!/usr/bin/env node
// new.ts — wf new <branch> [--base <ref>] [--class B|C] [--check] [--inbox-only] [--id <token>]... [--here | --new-worktree]
// --inbox-only: only the person's Inbox reply approves the round's T2 and checkpoints, as in T3 (state.approvals).
// Create the worktree (worktree.ts createWorktree), or adopt the checkout the session host created for
// this session (adopt.ts), then classify it. Plain `wf new` adopts that checkout by itself while it is
// fresh (adopt.ts adoptsOwnCheckout, 2026-12-06); --here asks for the adoption explicitly, and refuses
// where it cannot. --new-worktree cuts a new worktree from such a session on purpose: a round for
// another session (the existing-worktree launch). --class asserts the class at creation (sticky,
// see step.ts). --id <ticket id> refuses to cut the worktree when a
// round for that id already exists (a round folder or a commit naming it) —
// BJEW-585 was fixed under a sibling item and the round burned 26 min rediscovering
// it (pilot note 10). To proceed anyway, rerun without --id.
// --id records id + folder in the new worktree's state
// and creates <folder>, then the project adds what a round starts with (project.ts newRound) —
// that folder is what every `wf prompt` substitutes. --check makes the round a check: wf next stops
// after research, waiting on Shay (next.ts).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { refuseCaller } from '../refusal.ts';
import { baseBranch, newRound, releaseBaseCheck, releaseBranches, roundBranches, roundsDir, secretsGap, stackUrls } from '../project.ts';
import { WF_ROOT } from '../paths.ts';
import { chooseNewPort } from './port-claim.ts';
import { createWorktree, excludeFromGit, listWorktrees, mainCheckout, slugForBranch, urlLines } from './worktree.ts';
import { seams } from '../seams.ts';
import { writeState, WF_STATE_VERSION } from '../round/state.ts';
import { adoptCheckout, adoptionGap, adoptsOwnCheckout, checkoutFacts } from './adopt.ts';
import type { Adoption, CheckoutFacts } from './adopt.ts';
import { earlierFolders, ensureClone, fetchRecords, mountRecords, recordsRepo, showEarlier, tracksRounds } from '../round/records.ts';

type LaunchJson = { version?: string; configurations?: { name?: string; url?: string }[] };

// Where round work lives: the base branch and the round branches. Not --all: the tooling branches
// (tools/*, wf2/*) write *about* rounds in their subjects without being one (BJEW-603, 2026-09-23).
const ROUND_REFS = [`origin/${baseBranch}`, ...roundBranches.flatMap((b) => [`--branches=${b}`, `--remotes=origin/${b}`]), ...releaseBranches.map((b) => `--remotes=origin/${b}`)];

// The round folders are read from `base` in git, not from the folder wf runs in: that is Shay's bare
// repo's root (no rounds folder) or a teammate's clone on main, where no round is merged.
// Pure: whether text (a folder, a commit subject) names the id. Punctuation between the id's letters
// and numbers is optional: a round's folder is named from its branch, fix-tjew682-auction-pickers, and
// "tjew-682" never matched it (TJEW-682 reopen, 2026-09-27). A number never continues into another
// digit: TJEW-670.1 is not TJEW-670.10, BJEW-46 is not BJEW-461 (a subitem round's id, 2026-09-28).
export function namesId(text: string, id: string) {
	const parts = id.toLowerCase().match(/[a-z]+|[0-9]+/g) ?? [];
	return parts.length > 0 && new RegExp(`(?<![0-9])${parts.join('[^a-z0-9]*')}(?![0-9])`).test(text.toLowerCase());
}

export function findExistingRounds(ids: string[], base: string) {
	const hits = [];
	let folders: string[] = [];
	// With a records repository (records.ts) the round folders are read from it, as the clone last fetched
	// it (wf new fetches it first): every delivered round's, merged or not, since deliver publishes there.
	if (recordsRepo()) folders = earlierFolders(process.cwd());
	else try { folders = execFileSync('git', ['ls-tree', '-d', '--name-only', `${base}:${roundsDir}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean); } catch { /* no rounds folder on the base */ }
	for (const id of ids) {
		for (const f of folders) if (namesId(f, id)) hits.push(`${roundsDir}/${f}`);
		// Work on an id names it in the subject ("BJEW-461 - ...", "Merge ... fix/bjew461-..."). A body that
		// only mentions it ("found in the BJEW-603 round") is not work on it (BJEW-603, 2026-09-23).
		const log = execFileSync('git', ['log', ...ROUND_REFS, '--format=%h %s', '-i', `--grep=${id}`, `--grep=${id.replace(/-/g, '')}`], { encoding: 'utf8' }).trim();
		for (const line of log.split('\n').filter(Boolean)) if (namesId(line.slice(line.indexOf(' ') + 1), id)) hits.push(`commit ${line}`);
	}
	return hits;
}

// Pure: the lines of a working agreement's `## Decisions` (wf decide writes them), or none.
export function decisionsOf(planText: string | null) {
	const section = /^## Decisions[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec((planText ?? '').replace(/\r\n/g, '\n'))?.[1] ?? '';
	return section.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- '));
}

// Pure: EARLIER.md links a fresh round to earlier deliveries without inheriting their approval.
// TJEW-682, 2026-09-27: unread earlier rulings were asked again; JX-1350, 2026-10-13: follow-up
// work reused a merged round. The current ticket decides whether earlier behavior still applies.
export function earlierText({ ids, dupes, rulings }: { ids: string[]; dupes: string[]; rulings: { folder: string; lines: string[] }[] }) {
	const ruled = rulings.filter((r) => r.lines.length);
	return [
		`# Earlier work on ${ids.join(', ')}`, '', 'Read these earlier rounds before agreeing this follow-up. Their assessments and approvals cover only their deliveries, not this round; refresh the ticket and scope for the new work.', '',
		...dupes.map((d) => `- ${d.trim()}`),
		...(ruled.length ? ['', '## Earlier rulings', '', 'Earlier working agreements\' `## Decisions`, verbatim (legacy PLAN.md where applicable). Reuse only where the current scope still agrees.', '', ...ruled.flatMap((r) => [`${r.folder}:`, ...r.lines, ''])] : ['']),
	].join('\n').replace(/\n+$/, '\n');
}

// Pure: the worktree's .claude/launch.json for Claude Code Desktop's Browser pane: one entry per app
// in attach mode (a url, no command), so the pane shows the stack wf started and never starts its own
// (kit and env plan, step 3). Desktop takes a localhost url as a bare origin only.
export function launchConfig(urls: Record<string, string>) {
	return `${JSON.stringify({ version: '0.0.1', configurations: Object.entries(urls).map(([name, url]) => ({ name, url: new URL(url).origin })) }, null, 2)}\n`;
}

// Pure: the person's clone's .claude/launch.json with this round's apps in it, as "<slug> <app>" (urls
// null: the round's entries taken out, for reap), or null when the file is not JSON wf can edit.
// Claude Code Desktop reads launch.json from the folder the session opened, the clone, never from the
// worktree EnterWorktree moved it to: TJEW-670's T2 (2026-09-28) could not start the pane by name,
// and by URL it keeps no login.
export function cloneLaunch(text: string, slug: string, urls: Record<string, string> | null) {
	let json: LaunchJson = { version: '0.0.1', configurations: [] };
	if (text?.trim()) {
		try { json = JSON.parse(text); } catch { /* a launch.json wf cannot parse is someone's: left as it is */ return null; }
	}
	const others = (json.configurations ?? []).filter((c) => !String(c.name ?? '').startsWith(`${slug} `));
	const ours = urls ? Object.entries(urls).map(([app, url]) => ({ name: `${slug} ${app}`, url: new URL(url).origin })) : [];
	return `${JSON.stringify({ ...json, configurations: [...others, ...ours] }, null, 2)}\n`;
}

// Writes cloneLaunch's result into the main checkout, when there is one (not a bare layout).
export function writeCloneLaunch(slug: string, urls: Record<string, string> | null) {
	const main = mainCheckout(listWorktrees());
	if (!main) return;
	const file = join(main, '.claude', 'launch.json');
	if (!urls && !existsSync(file)) return;
	const next = cloneLaunch(existsSync(file) ? readFileSync(file, 'utf8') : '', slug, urls);
	if (!next) return console.error(`wf: ${file} is not JSON, left as it is`);
	mkdirSync(join(main, '.claude'), { recursive: true });
	writeFileSync(file, next);
	excludeFromGit(main, '/.claude/launch.json');
}

// Pure: the `git fetch` that brings `base` up to date first, or null when it is not a remote branch
// (a local ref or a sha is what the person asked for).
export function fetchFor(base: string) {
	const m = /^origin\/(.+)$/.exec(base);
	return m ? ['fetch', '--quiet', 'origin', m[1]] : null;
}

// Pure: what a refusal says where this machine has its own entry: env/wf.mjs beside the kit (Shay's
// layout) or ~/bin/wf. Only where one is there, because a machine without one is sent after a file it
// does not have. The kit's entry cannot ask that entry anything, so it looks for it and says this.
export function ownEntryHint(exists: (path: string) => boolean = existsSync): string | null {
	const own = [join(WF_ROOT, 'env', 'wf.mjs'), join(homedir(), 'bin', 'wf')].filter(exists);
	return own.length ? 'this machine has its own entry: run ~/bin/wf (env/wf.mjs) instead of the bare kit entry' : null;
}

export async function runNew(argv: string[]) {
	const branch = argv[0];
	// A flag first is not a branch: `wf new --help` went to git as one and printed git branch's usage (TJEW-670).
	if (!branch || branch.startsWith('-')) { console.error('usage: wf new <branch> --class A|B|C [--base <ref>] [--check] [--inbox-only] [--id <token>]... [--here | --new-worktree]\n  from a session host\'s own fresh checkout, wf new adopts it (as --here); --new-worktree cuts a separate worktree instead'); refuseCaller(); }
	if (argv.includes('--here') && argv.includes('--new-worktree')) { console.error('wf new: --here adopts this checkout and --new-worktree cuts another; choose one'); refuseCaller(); }
	// wt defaults --base to the repo's default branch; rounds branch off the project's base branch.
	const bi = argv.indexOf('--base');
	const base = bi === -1 ? `origin/${baseBranch}` : argv[bi + 1];
	if (!base) { console.error('wf new: --base needs a ref'); refuseCaller(); }
	const ci = argv.indexOf('--class');
	const klass = ci === -1 ? null : argv[ci + 1];
	if ((!argv.includes('--check') && ci === -1) || (ci !== -1 && !['A', 'B', 'C'].includes(klass ?? ''))) {
		// JX-1239, 2026-10-12: the scope already required an API change, but an empty diff
		// defaulted to A. Classification is a pre-build decision, not a post-build discovery.
		console.error('wf new: choose --class A|B|C from the ticket and scope before building (B for a contract change, C for an owed product decision); an empty diff is not a classification');
		refuseCaller();
	}
	const ids = argv.flatMap((a, i) => (a === '--id' && argv[i + 1] ? [argv[i + 1]] : []));
	// The session's bound workspace decides whether this checkout is adopted or a new one is cut, before
	// anything is fetched or created (adopt.ts). A terminal has no binding: unchanged.
	const binding = (await seams.sessionWorkspace?.()) ?? null;
	let adoption: Extract<Adoption, { kind: 'adopt' }> | null = null;
	let here = argv.includes('--here');
	if (!here && binding?.kind === 'bound' && binding.attached === true && !argv.includes('--new-worktree')) {
		let facts: CheckoutFacts | null = null;
		try { facts = checkoutFacts(process.cwd(), base); } catch { /* not in a git tree: creation reports its own error */ }
		here = adoptsOwnCheckout(binding, facts, branch);
		if (here) console.log(`wf new: adopting this checkout, as with --here: it is this session's own host checkout, with no round and no work of its own (--new-worktree cuts a separate worktree instead)`);
	}
	if (here) {
		let judged: Adoption;
		try { judged = adoptionGap({ binding, facts: checkoutFacts(process.cwd(), base), branch }); } catch (e) {
			judged = { kind: 'refused', why: `cannot read this checkout (${(e as Error).message.split('\n')[0]})` };
		}
		if (judged.kind === 'refused') { console.error(`wf new --here: nothing changed — ${judged.why}`); process.exit(1); }
		adoption = judged;
		if (judged.resume) console.log(`wf new --here: resuming the adoption of this checkout as ${branch} (an earlier run stopped before the round folder)`);
	}
	// What a round copies its secrets from is a machine fact, so it is asked before anything is fetched or
	// cut. 2026-10-25: the bare kit entry ran in a repository with no main checkout (a bare layout) and
	// setup's env step was the last of six to fail — after the worktree, the database and two pnpm builds.
	const secrets = secretsGap(process.cwd());
	if (secrets) {
		const own = seams.madeBy === 'kit' ? ownEntryHint() : null;
		console.error(`wf new: nothing created — ${secrets}${own ? `\n${own}` : ''}`);
		process.exit(1);
	}
	// Neither wt nor git fetches: a clone days behind branched its round off a stale base (the kit
	// plan's step 3 review, 2026-09-27). Offline, the round starts from the base this clone has.
	const fetch = fetchFor(base);
	if (fetch) {
		const r = spawnSync('git', fetch, { encoding: 'utf8' });
		if (r.status !== 0) console.error(`wf new: could not fetch ${base} (${(r.stderr ?? '').trim().split('\n').at(-1)}); branching off this clone's copy`);
	}
	// A ticket labelled v1.1 is built on origin/v1.1: a round cut off dev would put its PR on dev.
	const release = await releaseBaseCheck(ids, base);
	if (release.gap) { console.error(`wf new: nothing created — ${release.gap}`); process.exit(1); }
	if (release.unchecked) console.error(`wf new: ${release.unchecked}`);
	// A project whose round folders live in a records repository (records.ts): the base must no longer
	// carry the rounds folder (the round's folder is a mount there), and the records must be reachable,
	// both asked before anything is created.
	const records = recordsRepo();
	if (records) {
		let carried: string[];
		try { carried = tracksRounds(process.cwd(), base); } catch (e) {
			console.error(`wf new: nothing created — cannot read ${base} (${(e as Error).message.split('\n')[0]})`);
			process.exit(1);
		}
		if (carried.length) { console.error(`wf new: nothing created — ${base} still carries ${roundsDir}/, and this project's round folders live in ${records.repo}: cut that base over first (remove ${roundsDir}/ from it and ignore it), or start the round from a base that has been`); process.exit(1); }
		const clone = ensureClone(process.cwd(), records);
		if (clone.kind === 'refused') { console.error(`wf new: nothing created — ${clone.why}`); process.exit(1); }
		if (!clone.cloned) {
			const fetched = fetchRecords(clone.path, true);
			if (fetched.kind === 'failed') console.error(`wf new: could not fetch ${records.repo} (${fetched.why}); earlier rounds and the mount come from this clone's copy`);
		}
	}
	const dupes = findExistingRounds(ids, base);
	// --reopen: the ticket came back (Failed QA). Earlier work is the research input, not a stop.
	const reopen = argv.includes('--reopen');
	if (dupes.length && !reopen) {
		console.error(`wf new: work for ${ids.join(', ')} already exists — read it before cutting a round:\n  ${dupes.join('\n  ')}\n(--reopen if the ticket came back; rerun without --id to cut the worktree anyway)`);
		process.exit(1);
	}
	const log = join(tmpdir(), `wf-new-${branch.replace(/[^A-Za-z0-9.-]/g, '-')}.log`);
	// Probed before the worktree exists: setup writes the port into its files and its database step.
	const chosen = await chooseNewPort(branch);
	if (chosen.line) console.log(chosen.line);
	const port = chosen.port;
	let path;
	try {
		if (adoption) {
			// The first state, written by adoptCheckout right after the rename, with the entry fields of the
			// full write below: the binding check and the entry and version gaps read it as this wf's round.
			const first = adoption;
			await adoptCheckout({ adoption, base, port, log, recordState: (adopted) => writeState(first.path, (current) => ({ wf_version: WF_STATE_VERSION, made_by: seams.madeBy, entry: seams.entry.replace(/\\/g, '/'), adopted: current.adopted?.branch === adopted.branch ? current.adopted : adopted })) });
			path = adoption.path;
		} else ({ path } = await createWorktree({ branch, base, log, port }));
	} catch (e) {
		console.error(`wf new${adoption ? ' --here' : ''}: ${(e as Error).message}`);
		process.exit(1);
	}
	console.log(`wf new: ${adoption ? 'checkout adopted' : 'worktree ready'} (hook log: ${log})`);
	// The wf that was invoked (seams.entry: the env's or the kit's), not the round's copy: a round is
	// cut from dev, which may not carry wf at all (BJEW-603, 2026-09-23: MODULE_NOT_FOUND after every
	// hook had passed).
	// Its state line is not printed: wf new writes more below and prints the state it ends with (#275 live smoke 4:
	// the printed state lacked round_thread and t3).
	execFileSync('node', [seams.entry, 'step', 'classify', '--base', base, ...(klass ? ['--class', klass] : [])], { stdio: ['ignore', 'pipe', 'inherit'], cwd: path });
	const folder = `${roundsDir}/${slugForBranch(branch)}`;
	// The round's records mount, before its folder: in every checkout, however it was made (the kit's,
	// a machine's createWorktree, a host's adopted checkout). A mount that fails leaves a plain folder,
	// which `wf records` takes in later; deliver refuses until it has.
	if (records) {
		const mounted = mountRecords(path, { forceFetch: false });
		if (mounted.kind === 'refused') console.error(`wf new: the round folder is not yet in ${records.repo}: ${mounted.why}. Run \`wf records\` in ${path} once it can be`);
		else for (const line of mounted.lines) console.log(line);
	}
	mkdirSync(join(path, folder), { recursive: true });
	const notes = newRound({ worktree: path, folder, port });
	const openedBy = seams.opener?.() ?? null;
	// A subagent that adopts its own host checkout is the session that runs the round (state.round_thread):
	// the thread T3 confirms from its credentials, else the environment's. Any round a T3 subagent makes is
	// a T3 round (`t3`), adopted or not (#275 re-review 2, M3).
	const roundThread = adoption && seams.subagentRound ? (await seams.subagentRound.confirmedThread()) ?? seams.subagentRound.thread : null;
	const t3 = Boolean(seams.subagentRound);
	// An adopted round's `adopted` is already in the state (adoptCheckout's first write); the merge keeps it.
	const made = writeState(path, () => ({ wf_version: WF_STATE_VERSION, id: ids[0] ?? branch, ...(ids.length > 1 ? { ids } : {}), folder, made_by: seams.madeBy, entry: seams.entry.replace(/\\/g, '/'), ...(openedBy ? { opened_by: openedBy } : {}), ...(roundThread ? { round_thread: roundThread } : {}), ...(t3 ? { t3: true as const } : {}), ...(argv.includes('--check') ? { check: true } : {}), ...(argv.includes('--inbox-only') ? { approvals: 'inbox' as const } : {}), ...(chosen.moved ? { port } : {}) }));
	console.log(JSON.stringify(made));
	if (reopen && dupes.length) {
		const decisions = (folder: string) => ['AGREEMENT.md', 'TICKET.md', 'PLAN.md'].flatMap((file) => {
			if (records) return decisionsOf(showEarlier(path, `${folder}/${file}`));
			try { return decisionsOf(execFileSync('git', ['show', `${base}:${folder}/${file}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); }
			catch { /* an earlier round need not have every working-document variant */ return []; }
		});
		const rulings = dupes.filter((d) => d.startsWith(`${roundsDir}/`)).map((folder) => ({ folder, lines: [...new Set(decisions(folder))] }));
		writeFileSync(join(path, folder, 'EARLIER.md'), earlierText({ ids, dupes, rulings }));
	}
	const urls = stackUrls({ slug: slugForBranch(branch), port });
	mkdirSync(join(path, '.claude'), { recursive: true });
	writeFileSync(join(path, '.claude', 'launch.json'), launchConfig(urls));
	writeCloneLaunch(slugForBranch(branch), urls);
	console.log(`Round folder: ${folder}`);
	console.log(urlLines(urls));
	for (const line of notes) console.log(line);
	console.log(`Worktree: ${path}`);
	if (adoption) {
		console.log(`Workspace owner: the session host (adopted, as with --here). This session is already bound here: run wf next from this checkout. Reap releases the stack and the project's resources and leaves this checkout and branch ${branch} to the host.`);
		return;
	}
	console.log('Workspace owner: wf — bind the session to this existing checkout; resume here, and reap from a surviving session after leaving it.');
	if (seams.workspaceHandoff) console.log(seams.workspaceHandoff(path));
}

// Direct use (node new.ts <branch>) and wf.mjs (which imports runNew) share this module.
if (process.argv[1]?.endsWith('new.ts')) runNew(process.argv.slice(2));
