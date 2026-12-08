// records.ts — a project's round records kept in a repository of their own, seen at the rounds folder.
// A project that names one (project.ts `records`) keeps every round folder out of its product repo: the
// product ignores `<roundsDir>/`, and every checkout of it gets its own git worktree of one bare clone of
// the records repository at that same path, so agents, skills and the product's own `<roundsDir>/…`
// citations read the same paths as before (Shay, 2026-12-06; the design is in the PR that added this). JewelryX
// had 353 MB in 20,772 files under bug-reports/ on dev, 93% of the lines the last 60 PRs added; its record
// files are 6,724 files and 43 MB (2026-12-06).
//
// Why a worktree per checkout, not a junction or symlink to one shared checkout: a round's repro code
// resolves through its physical path (22 JewelryX repro configs import ../../../../packages/…, every spec
// finds @playwright/test by walking up to the worktree's node_modules), and Node resolves a link to its
// target; rg and fd do not walk into links; and a deleter that follows a junction would remove every
// round's records. A worktree gives each round its own index and HEAD, while one fetch serves all.
//
// A project without `records` (null) keeps its rounds in the product repo, exactly as before: every
// function here is reached only when `recordsRepo()` is not null.
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { records as projectRecords, repo as productRepo, roundRecordFile, roundsDir } from '../project.ts';
import { excludeFromGit } from '../worktrees/worktree-registry.ts';

/** The records repository a project names: `repo` as `github.com/<owner>/<name>`, and the branch records land on. */
export type RecordsRepo = { readonly repo: string; readonly branch: string };

// A selfcheck's fixture project names its own records repository; wf itself reads the project's export.
// `undefined` restores the project's. The choice also goes to the wf processes a selfcheck starts, through
// WF_RECORDS_FOR_CHECK (JSON: a repository or null), which only selfchecks set.
const RECORDS_FOR_CHECK = 'WF_RECORDS_FOR_CHECK';
let forCheck: RecordsRepo | null | undefined;
export function recordsForCheck(records: RecordsRepo | null | undefined): void {
	forCheck = records;
	if (records === undefined) delete process.env[RECORDS_FOR_CHECK];
	else process.env[RECORDS_FOR_CHECK] = JSON.stringify(records);
}

/** The project's records repository, or null when its rounds live in the product repo. */
export function recordsRepo(): RecordsRepo | null {
	if (forCheck !== undefined) return forCheck;
	const inherited = process.env[RECORDS_FOR_CHECK];
	if (inherited !== undefined) return JSON.parse(inherited) as RecordsRepo | null;
	return projectRecords;
}

// git, resolving its repository from `-C`: a hook's GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE would point every
// command here at the product (content-identity.ts cleanEnv, 2026-10-06).
const cleanEnv = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => {
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[key];
	return { ...env, ...extra };
};
const BUFFER = 1024 * 1024 * 1024;
function git(cwd: string, args: string[], o: { input?: string | Buffer; env?: NodeJS.ProcessEnv; timeout?: number } = {}): SpawnSyncReturns<string> {
	return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', input: o.input, env: cleanEnv(o.env), maxBuffer: BUFFER, windowsHide: true, timeout: o.timeout });
}
const said = (r: SpawnSyncReturns<string>) => `${r.stderr ?? ''}${r.stdout ?? ''}`.trim().split('\n').filter(Boolean).at(-1) ?? `exit ${r.status ?? r.error?.message}`;
function must(cwd: string, args: string[], o: { input?: string | Buffer; env?: NodeJS.ProcessEnv } = {}): string {
	const r = git(cwd, args, o);
	if (r.status !== 0) throw new Error(`git ${args.slice(0, 3).join(' ')} in ${cwd}: ${said(r)}`);
	return (r.stdout ?? '').trim();
}
const norm = (p: string) => resolve(p).replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();

// ── where the records are ───────────────────────────────────────────────────

/** `owner/name` of a `github.com/owner/name` repository. */
export const repoName = (repo: string): string => repo.replace(/^https?:\/\//, '').replace(/^github\.com\//, '').replace(/\.git$/, '');
/** Pure: the host/owner/name a git remote URL names (https, ssh or scp form), lowercased, for comparing two of them. */
export const repositoryKey = (url: string): string => url.trim().replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]+@/, '').replace(':', '/').replace(/\.git$/i, '').replace(/\/+$/, '').toLowerCase();

/** Pure: the folder name wf sets a plain rounds folder aside under, beside it (mountRecords). */
export const asidePrefix = (rounds: string = roundsDir): string => `.${rounds.split('/').at(-1)}-wf-aside-`;

/** Pure: whether a repo-relative path is inside a rounds folder wf set aside (never the round's change). */
export const isRecordsAside = (path: string): boolean => path.replace(/\\/g, '/').split('/').some((part) => part.startsWith(asidePrefix()));

/** Pure: a list of names said in one line: the first few, then how many more (#275 smoke: hundreds in one line). */
export const someNames = (names: readonly string[], shown = 5): string => names.length <= shown ? names.join(', ') : `${names.slice(0, shown).join(', ')} and ${names.length - shown} more`;

/**
 * Why the rounds folder at `dir` must not be set aside, or null: it is a checkout of the records repository
 * that wf did not make. A session host makes one in each new thread when the project folder holds its own
 * clone of the records repository: T3 treats a folder with its own `.git` directory as a nested repository
 * and gives every thread a worktree of it at the same path (live smoke of #275, 2026-12-08: someone cloned
 * jeweleryx-memory into the T3 project folder, wf set T3's worktree aside, and T3 refused the next shared
 * child's turn: "The bug-reports folder holds a separate checkout instead of the thread's worktree").
 */
export function foreignRecordsCheckout(dir: string, records: RecordsRepo): string | null {
	if (!existsSync(join(dir, '.git'))) return null;
	const top = git(dir, ['rev-parse', '--show-toplevel']);
	if (top.status !== 0 || norm(top.stdout.trim()) !== norm(dir)) return null;
	// The configured URL, not get-url's: an insteadOf rewrite (a mirror, a local path) is not another repository.
	const origin = git(dir, ['config', '--get', 'remote.origin.url']);
	if (origin.status !== 0 || repositoryKey(origin.stdout) !== repositoryKey(records.repo)) return null;
	const owner = git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']).stdout.trim();
	// wf's own mount: a worktree of the records clone wf keeps beside the product's (recordsClonePath).
	if (/[\\/]wf-records\.git[\\/]?$/i.test(owner)) return null;
	return `${dir} is a checkout of ${records.repo} that wf did not make (its repository: ${owner || 'unknown'}), so wf leaves it in place: a session host made it, and moving it aside breaks the host's next turn. A host makes one in each new thread when the project folder holds its own clone of ${records.repo} at ${roundsDir}/ (T3 treats it as a nested repository). Fix the project folder: make its ${roundsDir}/ a wf mount (wf records there) instead of a clone, or tell the host to leave it out (T3: "ignoreRepositories": ["${roundsDir}"] in the project folder's t3.json). Then start the round in a new thread`;
}

export const cloneUrl = (records: RecordsRepo): string => `https://${records.repo.replace(/^https?:\/\//, '').replace(/\.git$/, '')}.git`;
/** Where a record folder is on GitHub, at a commit. */
export const recordUrl = (records: RecordsRepo, sha: string, slug: string): string => `https://${records.repo.replace(/^https?:\/\//, '').replace(/\.git$/, '')}/tree/${sha}/${slug.split('/').map(encodeURIComponent).join('/')}`;

/**
 * The bare clone of the records repository for the product clone `cwd` belongs to: in its common git
 * directory, so every worktree of the product finds it without configuration, in a bare layout and in a
 * plain clone alike, and it goes with the product clone.
 */
export function recordsClonePath(cwd: string): string {
	return join(must(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'wf-records.git');
}

/** The folder the records appear at in checkout `worktree`: the project's rounds folder. */
export const mountDir = (worktree: string): string => join(worktree, ...roundsDir.split('/'));

/** Pure: a round folder (`<roundsDir>/<slug>`) as its path in the records repository, or null when it is not under the rounds folder. */
export function slugOf(folder: string | null | undefined): string | null {
	const f = folder?.replace(/\\/g, '/').replace(/\/$/, '') ?? '';
	return f.startsWith(`${roundsDir}/`) && f.length > roundsDir.length + 1 ? f.slice(roundsDir.length + 1) : null;
}

/**
 * Whether `worktree`'s rounds folder is a worktree of the records clone. Read from its `.git` file (no
 * git launch): this is asked by every identity computation.
 */
export function isMounted(worktree: string): boolean {
	const dotGit = join(mountDir(worktree), '.git');
	try {
		if (!lstatSync(dotGit).isFile()) return false;
		const gitdir = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim();
		if (!gitdir) return false;
		return norm(gitdir).startsWith(`${norm(recordsClonePath(worktree))}/worktrees/`);
	} catch {
		// No .git file (no mount), or a checkout git cannot read: not mounted.
		return false;
	}
}

/** Ensure the bare clone exists; clone it when absent. Returns its path, or why it could not. */
export function ensureClone(cwd: string, records: RecordsRepo): { kind: 'ok'; path: string; cloned: boolean } | { kind: 'refused'; why: string } {
	const path = recordsClonePath(cwd);
	if (existsSync(join(path, 'HEAD'))) return { kind: 'ok', path, cloned: false };
	// Cloned beside and renamed: a second wf cloning at the same time finds a whole clone or none.
	const temp = `${path}.${process.pid}.tmp`;
	rmSync(temp, { recursive: true, force: true });
	const cloned = git(dirname(path), ['clone', '--bare', '--quiet', cloneUrl(records), temp], { timeout: 10 * 60_000 });
	if (cloned.status !== 0) {
		rmSync(temp, { recursive: true, force: true });
		return { kind: 'refused', why: `could not clone the records repository ${records.repo} (${said(cloned)}); you need read access to it` };
	}
	// A bare clone maps the remote's heads onto its own; worktrees here are detached at origin/<branch>,
	// so the remote's branches are fetched as remote-tracking refs and the copied local heads dropped.
	must(temp, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*']);
	if (process.platform === 'win32') must(temp, ['config', 'core.longpaths', 'true']);
	for (const ref of must(temp, ['for-each-ref', '--format=%(refname)', 'refs/heads']).split('\n').filter(Boolean)) must(temp, ['update-ref', '-d', ref]);
	const fetched = git(temp, ['fetch', '--quiet', 'origin'], { timeout: 10 * 60_000 });
	if (fetched.status !== 0) {
		rmSync(temp, { recursive: true, force: true });
		return { kind: 'refused', why: `could not fetch the records repository ${records.repo} (${said(fetched)})` };
	}
	try { renameSync(temp, path); } catch (error) {
		rmSync(temp, { recursive: true, force: true });
		if (!existsSync(join(path, 'HEAD'))) return { kind: 'refused', why: `could not move the records clone into ${path} (${error instanceof Error ? error.message : String(error)})` };
	}
	return { kind: 'ok', path, cloned: true };
}

// A fetch at most this often unless asked: `wf next` runs many times a round, and one fetch serves every
// round of the clone. FETCH_HEAD's time is the clone's last fetch.
const FETCH_EVERY_MS = 10 * 60_000;

/** Fetch the records clone; `force` skips the throttle. Never throws. */
export function fetchRecords(clone: string, force = false): { kind: 'fetched' | 'recent' } | { kind: 'failed'; why: string } {
	if (!force) {
		try { if (Date.now() - statSync(join(clone, 'FETCH_HEAD')).mtimeMs < FETCH_EVERY_MS) return { kind: 'recent' }; } catch { /* never fetched: fetch now */ }
	}
	let last: SpawnSyncReturns<string> | null = null;
	// Two wf processes fetching the shared clone at once: one loses the ref lock, and a retry wins it (fetch-base.ts, 2026-11-19).
	for (let n = 0; n < 3; n++) {
		last = git(clone, ['fetch', '--quiet', '--prune', 'origin'], { timeout: 120_000 });
		if (last.status === 0) return { kind: 'fetched' };
		if (!/cannot lock ref|unable to update local ref|\.lock/i.test(`${last.stderr}`)) break;
	}
	return { kind: 'failed', why: last ? said(last) : 'no fetch ran' };
}

const remoteRef = (records: RecordsRepo) => `refs/remotes/origin/${records.branch}`;

// ── mounting ────────────────────────────────────────────────────────────────

export type MountResult = { kind: 'mounted' | 'refreshed'; lines: string[] } | { kind: 'refused'; why: string };

/** Whether `ref` in checkout `cwd` still tracks the rounds folder (a base not yet cut over), as the paths it has there. */
export function tracksRounds(cwd: string, ref: string): string[] {
	return must(cwd, ['ls-tree', '--name-only', ref, '--', roundsDir]).split('\n').filter(Boolean);
}

/**
 * Give checkout `worktree` its records at the rounds folder, or bring an existing mount up to date. Any
 * checkout of the product: a round's worktree, a person's clone, a verification checkout. A plain
 * rounds folder already there (wf new's before a mount, a round being moved) is taken in: the entries
 * the records repo does not have move into the mount, the rest is kept aside and said.
 */
export function mountRecords(worktree: string, o: { forceFetch?: boolean } = {}): MountResult {
	const records = recordsRepo();
	if (!records) return { kind: 'refused', why: 'this project keeps its round folders in its own repository (projects/<name>/index.ts names no records repository)' };
	if (isMounted(worktree)) return refreshRecords(worktree, { force: o.forceFetch ?? true });
	const tracked = tracksRounds(worktree, 'HEAD');
	if (tracked.length) return { kind: 'refused', why: `this checkout still tracks ${roundsDir}/ (${tracked.length} entr${tracked.length === 1 ? 'y' : 'ies'} at HEAD): its branch is not on a base where the round folders left the repository; bring it onto that base first` };
	const clone = ensureClone(worktree, records);
	if (clone.kind === 'refused') return clone;
	const lines: string[] = [];
	if (!clone.cloned) {
		const fetched = fetchRecords(clone.path, o.forceFetch ?? true);
		if (fetched.kind === 'failed') lines.push(`records: could not fetch ${records.repo} (${fetched.why}); mounting this clone's copy`);
	}
	if (git(clone.path, ['rev-parse', '--verify', '--quiet', `${remoteRef(records)}^{commit}`]).status !== 0) return { kind: 'refused', why: `the records repository ${records.repo} has no branch ${records.branch}` };
	git(clone.path, ['worktree', 'prune']);
	const dir = mountDir(worktree);
	const foreign = foreignRecordsCheckout(dir, records);
	if (foreign) return { kind: 'refused', why: foreign };
	// A plain folder is set aside and taken back in after the mount: git adds a worktree only where nothing is.
	let aside: string | null = null;
	if (existsSync(dir)) {
		if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true });
		else {
			aside = mkdtempSync(join(dirname(dir), asidePrefix()));
			// Never the round's change: git ignores it, so a handoff does not ask to commit it (#275 smoke).
			excludeFromGit(worktree, `/${[...roundsDir.split('/').slice(0, -1), `${asidePrefix()}*`].join('/')}/`);
			rmSync(aside, { recursive: true, force: true });
			renameSync(dir, aside);
		}
	}
	mkdirSync(dirname(dir), { recursive: true });
	const added = git(clone.path, ['worktree', 'add', '--detach', '--quiet', dir, remoteRef(records)]);
	if (added.status !== 0) {
		if (aside) renameSync(aside, dir);
		return { kind: 'refused', why: `could not add the records worktree at ${dir} (${said(added)})` };
	}
	// The product's own .gitignore ignores the rounds folder once it is cut over; this covers a base that predates the line.
	excludeFromGit(worktree, `/${roundsDir}/`);
	if (aside) {
		const kept: string[] = [];
		for (const entry of readdirSync(aside)) {
			if (existsSync(join(dir, entry))) kept.push(entry);
			else renameSync(join(aside, entry), join(dir, entry));
		}
		if (kept.length) lines.push(`records: kept aside in ${aside} (git ignores it): ${kept.length} entr${kept.length === 1 ? 'y' : 'ies'} the records repository already has, ${someNames(kept)}`);
		else rmSync(aside, { recursive: true, force: true });
	}
	lines.unshift(`records: ${records.repo} at ${must(dir, ['rev-parse', '--short', 'HEAD'])} mounted at ${roundsDir}/`);
	return { kind: 'mounted', lines };
}

/**
 * Bring the mount to the fetched tip: a fast-forward over files the round has not committed (other
 * rounds' folders arrive; this round's own uncommitted folder stays). Skipped, and said, while the mount
 * has tracked changes or the fast-forward would overwrite an untracked file. Never throws.
 */
export function refreshRecords(worktree: string, o: { force?: boolean } = {}): MountResult {
	const records = recordsRepo();
	if (!records || !isMounted(worktree)) return { kind: 'refused', why: 'no records mount here' };
	const dir = mountDir(worktree);
	const lines: string[] = [];
	let clone: string;
	try { clone = recordsClonePath(worktree); } catch (error) { return { kind: 'refused', why: error instanceof Error ? error.message : String(error) }; }
	const fetched = fetchRecords(clone, o.force ?? false);
	if (fetched.kind === 'failed') lines.push(`records: could not fetch ${records.repo} (${fetched.why}); the mount stays where it is`);
	const tip = git(dir, ['rev-parse', '--verify', '--quiet', remoteRef(records)]);
	const head = git(dir, ['rev-parse', 'HEAD']);
	if (tip.status !== 0 || head.status !== 0) return { kind: 'refused', why: `the records mount at ${dir} cannot be read (${said(tip.status !== 0 ? tip : head)})` };
	if (tip.stdout.trim() === head.stdout.trim()) return { kind: 'refreshed', lines };
	const tracked = git(dir, ['status', '--porcelain', '--untracked-files=no']);
	if (tracked.status !== 0 || tracked.stdout.trim()) return { kind: 'refreshed', lines: [...lines, `records: the mount has tracked changes, so it stays at ${head.stdout.trim().slice(0, 12)} (origin is at ${tip.stdout.trim().slice(0, 12)})`] };
	const ahead = git(dir, ['merge-base', '--is-ancestor', 'HEAD', remoteRef(records)]).status === 0;
	const moved = ahead ? git(dir, ['merge', '--ff-only', '--quiet', remoteRef(records)]) : git(dir, ['rebase', '--quiet', remoteRef(records)]);
	if (moved.status !== 0) {
		if (!ahead) git(dir, ['rebase', '--abort']);
		return { kind: 'refreshed', lines: [...lines, `records: the mount stays at ${head.stdout.trim().slice(0, 12)}: ${ahead ? 'the fast-forward' : 'the rebase of its unpublished record'} did not apply (${said(moved)})`] };
	}
	return { kind: 'refreshed', lines };
}

/** Remove the mount from checkout `worktree` (reap, once its contents are kept). Returns what it says. */
export function unmountRecords(worktree: string): string | null {
	if (!recordsRepo() || !isMounted(worktree)) return null;
	const clone = recordsClonePath(worktree);
	const removed = git(clone, ['worktree', 'remove', '--force', mountDir(worktree)]);
	git(clone, ['worktree', 'prune']);
	return removed.status === 0 ? `records: unmounted ${roundsDir}/` : `records: could not unmount ${roundsDir}/ (${said(removed)}); it goes with the checkout`;
}

/** The commits the mount has that the records repository does not: an unpublished record. */
export function unpublishedRecords(worktree: string): string[] {
	const records = recordsRepo();
	if (!records || !isMounted(worktree)) return [];
	const r = git(mountDir(worktree), ['rev-list', '--format=%h %s', '--no-commit-header', `${remoteRef(records)}..HEAD`]);
	if (r.status !== 0) return [`(the mount's history cannot be read: ${said(r)})`];
	return r.stdout.split('\n').filter(Boolean);
}

/**
 * The mount's paths a round changed or added, as product paths (`<roundsDir>/…`): `dirty` from its
 * working tree (`ignored` too when asked), `committed` in its commits the records repository does not
 * have. Null when there is no mount.
 */
export function mountChanges(worktree: string, o: { ignored?: boolean } = {}): { dirty: string[]; committed: string[]; deleted: string[] } | null {
	const records = recordsRepo();
	if (!records || !isMounted(worktree)) return null;
	const dir = mountDir(worktree);
	// Not must(): it trims, and a status line's leading space is its first column.
	const read = git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', ...(o.ignored ? ['--ignored'] : [])]);
	if (read.status !== 0) throw new Error(`git status in ${dir}: ${said(read)}`);
	const status = read.stdout;
	const entries = status.split('\0').filter((e) => e.length > 3);
	const prefix = (p: string) => `${roundsDir}/${p}`;
	const deleted = entries.filter((e) => e[0] === 'D' || e[1] === 'D').map((e) => prefix(e.slice(3)));
	const dirty = entries.filter((e) => e[0] !== 'D' && e[1] !== 'D').map((e) => prefix(e.slice(3))).filter((p) => !p.endsWith('/'));
	const committed = must(dir, ['diff', '--name-only', '-z', '--no-renames', `${remoteRef(records)}...HEAD`]).split('\0').filter(Boolean).map(prefix);
	return { dirty, committed, deleted };
}

/** The mount's tracked files under `folder`, as product paths. */
export function mountTracked(worktree: string, folder: string): string[] {
	const slug = slugOf(folder);
	if (!slug || !isMounted(worktree)) return [];
	return must(mountDir(worktree), ['ls-files', '-z', '--', `:(literal)${slug}`]).split('\0').filter(Boolean).map((p) => `${roundsDir}/${p}`);
}

// ── earlier rounds ──────────────────────────────────────────────────────────

/** The round folders the records repository has, as the clone last fetched it. */
export function earlierFolders(cwd: string): string[] {
	const records = recordsRepo();
	if (!records) return [];
	const clone = recordsClonePath(cwd);
	const r = git(clone, ['ls-tree', '-d', '--name-only', remoteRef(records)]);
	return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : [];
}

/** A file of an earlier round (`<roundsDir>/<slug>/<file>`) as the records repository has it, or null. */
export function showEarlier(cwd: string, path: string): string | null {
	const records = recordsRepo();
	const slugPath = slugOf(path);
	if (!records || !slugPath) return null;
	const r = git(recordsClonePath(cwd), ['show', `${remoteRef(records)}:${slugPath}`]);
	return r.status === 0 ? r.stdout : null;
}

// ── the round's record as a tree ────────────────────────────────────────────

// Where a round folder's files are: in the mount (path `slug` in the records repo), or, before a round is
// moved, still in the product checkout (path `folder`). Either gives the same tree for the same bytes.
type Source = { repo: string; path: string; mounted: boolean };
function sourceOf(toplevel: string, folder: string): Source | null {
	const slug = slugOf(folder);
	if (!slug) return null;
	return isMounted(toplevel) ? { repo: mountDir(toplevel), path: slug, mounted: true } : { repo: toplevel, path: folder.replace(/\\/g, '/').replace(/\/$/, ''), mounted: false };
}

// Pure: whether `rel` (relative to the round folder) is in the record a person approves: the project's
// record files, minus the paperwork written after or about the approval (`exclude`).
const inRecord = (rel: string, exclude: ReadonlySet<string>) => roundRecordFile(rel) && !exclude.has(rel);

// The files under `dir`, relative to it with `/`. Links are not followed; a `.git` is not descended.
function walk(dir: string, within = ''): string[] {
	let entries;
	try { entries = readdirSync(join(dir, within), { withFileTypes: true }); } catch {
		// No folder: no files.
		return [];
	}
	return entries.flatMap((e) => {
		const rel = within ? `${within}/${e.name}` : e.name;
		if (e.isSymbolicLink() || e.name === '.git') return [];
		return e.isDirectory() ? walk(dir, rel) : e.isFile() ? [rel] : [];
	});
}

// One tree from `mode sha\tpath` lines, in a throwaway index of `repo`: the real index is never touched.
function treeOf(repo: string, lines: string[]): string | null {
	if (!lines.length) return null;
	const dir = mkdtempSync(join(tmpdir(), 'wf-record-'));
	try {
		const env = { GIT_INDEX_FILE: join(dir, 'index') };
		must(repo, ['update-index', '--add', '--index-info'], { input: lines.map((l) => `${l}\n`).join(''), env });
		return must(repo, ['write-tree', '--missing-ok'], { env });
	} finally { rmSync(dir, { recursive: true, force: true }); }
}

/**
 * The tree of the round's record (the project's record files under its folder, minus `exclude`, paths
 * relative to the folder), or null when it has none. `worktree`: the files on disk. `head`: what the
 * source's HEAD commits (the mount's; the product's before a move). `{ commit }`: a product commit's,
 * before a move; with a mount the mount's HEAD, since product commits carry no record.
 */
export function recordTree(toplevel: string, folder: string, exclude: readonly string[], side: 'worktree' | 'head' | { commit: string }): string | null {
	const source = sourceOf(toplevel, folder);
	if (!source) return null;
	const skip = new Set(exclude);
	if (side === 'worktree') {
		const files = walk(join(source.repo, ...source.path.split('/'))).filter((rel) => inRecord(rel, skip));
		if (!files.length) return null;
		// hash-object takes each path as git add would (its clean filters), relative to the repo.
		const shas = must(source.repo, ['hash-object', '-w', '--stdin-paths'], { input: files.map((rel) => `${source.path}/${rel}\n`).join('') }).split('\n');
		const exec = (rel: string) => process.platform !== 'win32' && (statSync(join(source.repo, source.path, rel)).mode & 0o111) !== 0;
		return treeOf(source.repo, files.map((rel, i) => `${exec(rel) ? '100755' : '100644'} ${shas[i]}\t${rel}`));
	}
	const commit = side === 'head' || source.mounted ? 'HEAD' : side.commit;
	const r = git(source.repo, ['ls-tree', '-r', '-z', '--full-tree', commit, '--', `:(literal)${source.path}`]);
	if (r.status !== 0) return null;
	const lines = r.stdout.split('\0').filter(Boolean).flatMap((entry) => {
		const tab = entry.indexOf('\t');
		const [mode, type, sha] = entry.slice(0, tab).split(' ');
		const rel = entry.slice(tab + 1).slice(source.path.length + 1);
		return type === 'blob' && inRecord(rel, skip) ? [`${mode} ${sha}\t${rel}`] : [];
	});
	return treeOf(source.repo, lines);
}

// The entries of a tree of `repo`: `mode type sha\tname`, with -z.
function entriesOf(repo: string, tree: string | null): { line: string; name: string }[] {
	if (!tree) return [];
	return must(repo, ['ls-tree', '-z', tree]).split('\0').filter(Boolean).map((line) => ({ line, name: line.slice(line.indexOf('\t') + 1) }));
}

/**
 * `root` (a product tree, without the rounds folder) with the record tree `record` at `folder`, as one
 * tree: the tree the same files would have made inside the product. Built with `mktree --missing`, so
 * the record's objects need not be in the product's object store; a tree's hash depends only on its
 * entries, so this is the hash the in-repository layout gave the same content.
 */
export function graftRecord(repo: string, root: string, folder: string, record: string): string {
	const put = (tree: string | null, segments: string[]): string => {
		const [name, ...rest] = segments;
		const entries = entriesOf(repo, tree);
		const existing = entries.find((e) => e.name === name && e.line.split(' ')[1] === 'tree');
		const child = rest.length ? put(existing ? existing.line.split(' ')[2].split('\t')[0] : null, rest) : record;
		const lines = [...entries.filter((e) => e.name !== name).map((e) => e.line), `040000 tree ${child}\t${name}`];
		return must(repo, ['mktree', '-z', '--missing'], { input: lines.map((l) => `${l}\0`).join('') });
	};
	return put(root, folder.replace(/\\/g, '/').replace(/\/$/, '').split('/'));
}

// ── publishing ──────────────────────────────────────────────────────────────

export type Publication = { kind: 'published'; sha: string; tree: string; landed: 'now' | 'earlier' } | { kind: 'refused'; why: string };

/**
 * Why the mount carries changes outside the round's own folder (another round's folder, a shared file),
 * or null. A round writes only its own folder; deliver commits only that.
 */
export function foreignMountChanges(toplevel: string, folder: string): string | null {
	const changes = mountChanges(toplevel);
	if (!changes) return null;
	const own = `${folder.replace(/\\/g, '/').replace(/\/$/, '')}/`;
	const outside = [...new Set([...changes.dirty, ...changes.deleted, ...changes.committed])].filter((p) => !p.startsWith(own));
	if (!outside.length) return null;
	const shown = outside.slice(0, 5).join(', ') + (outside.length > 5 ? ` and ${outside.length - 5} more` : '');
	return `the records mount changes ${outside.length} path(s) outside this round's folder (${shown}): a round writes only its own folder, and deliver publishes only that. Write the note in ${own} and link it, or commit it to the records repository yourself; then remove it from this mount (\`git -C ${roundsDir} checkout -- <path>\` or delete the file)`;
}

const PUSH_ATTEMPTS = 5;

/**
 * Commit the round's record in its mount and push it onto the records branch, before the product is
 * published. Safe to run again after any interruption: the record tree the records branch holds for the
 * folder is compared with the one on disk, so a push that landed (or may have) is never committed twice.
 * `exclude`: the round's paperwork that is not its record (REVIEW.md, the tracker note…), relative to the folder.
 */
export function publishRecord(o: { toplevel: string; folder: string; exclude: readonly string[]; subject: string; trailers: readonly string[] }): Publication {
	const records = recordsRepo();
	const slug = slugOf(o.folder);
	if (!records || !slug) return { kind: 'refused', why: `${o.folder} is not a round folder under ${roundsDir}/` };
	if (!isMounted(o.toplevel)) return { kind: 'refused', why: `${roundsDir}/ is not the records mount here; run \`wf records\` in this worktree` };
	const dir = mountDir(o.toplevel);
	const clone = recordsClonePath(o.toplevel);
	const tip = remoteRef(records);
	const fetch = (): string | null => { const f = fetchRecords(clone, true); return f.kind === 'failed' ? f.why : null; };
	const fetchFailed = fetch();
	if (fetchFailed) return { kind: 'refused', why: `could not fetch ${records.repo} (${fetchFailed}), so whether this record already landed cannot be told; nothing was published` };
	const local = recordTree(o.toplevel, o.folder, o.exclude, 'worktree');
	if (!local) return { kind: 'refused', why: `${o.folder} holds no record files; nothing was published` };
	const remoteRecord = (): string | null => {
		const r = git(dir, ['ls-tree', '-r', '-z', '--full-tree', tip, '--', `:(literal)${slug}`]);
		if (r.status !== 0) return null;
		const skip = new Set(o.exclude);
		const lines = r.stdout.split('\0').filter(Boolean).flatMap((entry) => {
			const tab = entry.indexOf('\t');
			const [mode, type, sha] = entry.slice(0, tab).split(' ');
			const rel = entry.slice(tab + 1).slice(slug.length + 1);
			return type === 'blob' && inRecord(rel, skip) ? [`${mode} ${sha}\t${rel}`] : [];
		});
		return treeOf(dir, lines);
	};
	// Landed already (this run's push answered late, or an earlier run's): the newest commit on the records
	// branch that changed the folder carries exactly this record.
	if (remoteRecord() === local) return { kind: 'published', sha: must(dir, ['log', '-1', '--format=%H', tip, '--', `:(literal)${slug}`]), tree: local, landed: 'earlier' };
	if (recordTree(o.toplevel, o.folder, o.exclude, 'head') !== local) {
		// The record files on disk and the ones HEAD has (a deletion is committed too), as literal pathspecs
		// on stdin: a folder named `r[1]` must not glob its sibling, and a record can pass 32K of command line.
		const skip = new Set(o.exclude);
		const onDisk = walk(join(dir, ...slug.split('/'))).filter((rel) => inRecord(rel, skip));
		const inHead = git(dir, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', 'HEAD', '--', `:(literal)${slug}`]).stdout.split('\0').filter(Boolean).map((p) => p.slice(slug.length + 1)).filter((rel) => inRecord(rel, skip));
		const paths = [...new Set([...onDisk, ...inHead])].map((rel) => `:(literal)${slug}/${rel}\0`).join('');
		const fromStdin = ['--pathspec-from-file=-', '--pathspec-file-nul'];
		must(dir, ['add', '-A', '-f', ...fromStdin], { input: paths });
		must(dir, ['commit', '-q', '-m', o.subject, ...(o.trailers.length ? ['-m', o.trailers.join('\n')] : []), ...fromStdin], { input: paths });
		if (recordTree(o.toplevel, o.folder, o.exclude, 'head') !== local) return { kind: 'refused', why: `the records commit in ${roundsDir}/ does not carry the record on disk; check \`git -C ${roundsDir} status\`; nothing was published` };
	}
	for (let n = 1; ; n++) {
		if (git(dir, ['merge-base', '--is-ancestor', tip, 'HEAD']).status !== 0) {
			const rebased = git(dir, ['rebase', '--quiet', tip]);
			if (rebased.status !== 0) {
				git(dir, ['rebase', '--abort']);
				return { kind: 'refused', why: `the record does not apply onto ${records.repo}'s ${records.branch} (${said(rebased)}): someone changed ${slug}/ there. Bring the two together in ${roundsDir}/ by hand, then run deliver again; nothing was published` };
			}
		}
		const pushed = git(dir, ['push', '--quiet', 'origin', `HEAD:refs/heads/${records.branch}`], { timeout: 120_000 });
		if (pushed.status === 0) break;
		const rejected = /non-fast-forward|fetch first|\[rejected\]|failed to push some refs/i.test(`${pushed.stderr}`);
		if (!rejected || n >= PUSH_ATTEMPTS) return { kind: 'refused', why: `the push of the record to ${records.repo} ${rejected ? `lost the race ${n} times` : 'failed'} (${said(pushed)}); it may or may not have landed: run deliver again, which looks before it pushes. The product was not published` };
		const again = fetch();
		if (again) return { kind: 'refused', why: `could not fetch ${records.repo} after a refused push (${again}); run deliver again. The product was not published` };
	}
	const after = fetch();
	if (after) return { kind: 'refused', why: `the record was pushed, but ${records.repo} could not be fetched to confirm it (${after}); run deliver again. The product was not published` };
	if (remoteRecord() !== local) return { kind: 'refused', why: `${records.repo}'s ${records.branch} does not hold this record after the push; run deliver again. The product was not published` };
	return { kind: 'published', sha: must(dir, ['rev-parse', 'HEAD']), tree: local, landed: 'now' };
}

/** Pure: the trailer a product commit carries for a published record. */
export const recordTrailer = (records: RecordsRepo, sha: string, slug: string): string => `Round-Record: ${repoName(records.repo)}@${sha}:${slug}`;
/** Pure: the line a PR body carries for a published record. */
export const prRecordLine = (records: RecordsRepo, sha: string, slug: string): { label: string; url: string } => ({ label: `${slug}@${sha.slice(0, 12)}`, url: recordUrl(records, sha, slug) });
/** Pure: the trailers of the records commit: which product and branch it is the record of. */
export const recordCommitTrailers = (branch: string): string[] => [`Product: ${repoName(productRepo)}`, `Product-Branch: ${branch}`];

/** Copy a folder (all files, record and evidence) to `to`. */
export function copyFolder(from: string, to: string): void {
	if (!existsSync(from)) return;
	mkdirSync(dirname(to), { recursive: true });
	cpSync(from, to, { recursive: true, force: true, verbatimSymlinks: true });
}
