// content-identity.ts — the implementation a T2 approval or a `wf check` measured, as one identity
// (#106, 2026-10-09; strict HEAD binding 2026-10-09 review). approve → change a product file → `wf
// review --done` used to advance to delivery, and a green check outlived the implementation it
// checked, because nothing named the content.
//
// Two scopes share one exclusion encoding:
//   approval — the bytes a person judged: everything but wf's own metadata, REVIEW.md, the tracker
//     note, the repro's live login and the round's raw evidence. TICKET.md, AGREEMENT.md, ASSESSMENT.md,
//     an optional call stack and a round folder's repro sources all bind, so a change to any invalidates.
//     The evidence (run logs, captures, dumps: every round-folder file the project's roundRecordFile
//     does not call record) is never committed by deliver (deliver.ts), so uncommitted evidence is not
//     in the approval either: the approved bytes are exactly the ones deliver commits, and a screenshot
//     retaken after T2 does not make the approval stale (2026-12-06). Evidence HEAD already commits and
//     the worktree has not changed (committedEvidence) stays bound, as it was before: it ships with the
//     branch whatever deliver commits. 9 of the 10 rounds at step pr on 2026-12-06 carried evidence an older
//     deliver had committed (7 to 60 files each); leaving it out moved their identity and made 6 of the
//     7 current approvals stale (#269 review).
//   row — the product and tests OUTSIDE the round folder that a verification case or suite measured.
//     This is a check's scope, not a planned-commit/dispatch row. The round folder's paper is committed
//     only at deliver; excluding it keeps paperwork from changing the measured product identity. The
//     round folder's repro is NOT in this scope (it is untracked until deliver); the approval scope
//     above covers it, so a repro change blocks the merge even though it does not block `wf next`.
// The identity is a git tree hash, so modes and symlinks come through git's own encoding. It is
// computed on a throwaway index: the real index and the working files are never touched.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { roundRecordFile, roundsDir, trackerNote } from '../project.ts';
import { graftRecord, recordsRepo, recordTree } from '../round/records.ts';
import type { RecordsRepo } from '../round/records.ts';

// wf's own files, by exact path (never the whole .wf folder: a stray executable there stays part of
// the identity). The names come from state.ts, check.ts, serve.ts and review.ts. The lock and its
// acquisition guard are state.ts's own (issue #107): a concurrent
// writeState leaves them while another command reads the implementation, so they are wf's, not it.
const WF_METADATA = [
	'.wf/.gitignore',
	'.wf/state.json',
	'.wf/state.json.lock',
	'.wf/state.json.lock.acquiring',
	'.wf/checks.log',
	'.wf/events.log',
	'.wf/serve.pid',
	'.wf/serve-owner.json',
	'.wf/serve.lock',
	'.wf/check-processes',
	'.wf/logs',
	'.wf/review', // the diff and guide an inbox review sends (review.ts)
	'.wf/before-after.html',
	'.wf/AGREEMENT.html',
	'.wf/AGREEMENT-T1.md',
	'.wf/AGREEMENT-T1.html',
];

// wf's own atomic writes, and the token each writes after `<pid>`:
//   state.ts's writeStateFileAtomically / writeLockBody: `<stem>.<pid>.<seq>.tmp`, seq is digits.
//   deliver.ts's writeAtomic (the tracker note, #108): `<note>.<pid>.<base36 random>.tmp`.
// The pid is always digits. A state stem's token must be digits too, so a temp the #107 writer cannot
// produce (`.wf/state.json.1234.2evil.tmp`) is not treated as wf's; only the note's token may be
// alphanumeric. A hand-made `state.json.1evil.2evil.tmp` is not wf's either and stays in the identity.
// A git-glob `[0-9]*` matched such names (a digit then anything), which made the pure predicate and
// the tree hash disagree and hid unowned content; one owner rule, applied to both, instead
// (composition review, 2026-10-09).
type WriterKind = 'state' | 'note';
const writerTemp = (file: string, stem: string, kind: WriterKind): boolean => {
	const prefix = `${stem}.`;
	if (!file.startsWith(prefix) || !file.endsWith('.tmp')) return false;
	const middle = file.slice(prefix.length, -'.tmp'.length);
	const dot = middle.indexOf('.');
	if (dot <= 0 || dot >= middle.length - 1) return false;
	if (!/^\d+$/.test(middle.slice(0, dot))) return false;
	const token = middle.slice(dot + 1);
	return kind === 'state' ? /^\d+$/.test(token) : /^[a-z0-9]+$/.test(token);
};

// The stems wf's atomic writes create a temp beside, and which token each writes: the state file, the
// lock and its acquisition guard (publishLock writes the guard through writeLockBody too), and — when
// the round has one — the tracker note the #108 atomic write replaces. Literal strings, so a note
// path with glob characters is matched as a path, not a pattern.
const tempStems = (notePath: string | null): { stem: string; kind: WriterKind }[] => [
	{ stem: '.wf/state.json', kind: 'state' },
	{ stem: '.wf/state.json.lock', kind: 'state' },
	{ stem: '.wf/state.json.lock.acquiring', kind: 'state' },
	...(notePath ? [{ stem: notePath.replace(/\\/g, '/'), kind: 'note' as const }] : []),
];
const producerTemp = (file: string, notePath: string | null): boolean => tempStems(notePath).some(({ stem, kind }) => writerTemp(file, stem, kind));

// A round's checkpoint review (`CHECKPOINT-REVIEW.md`) is review paperwork like REVIEW.md: the person
// writes a chunk's verdict into it after its header bound the identity, so binding it would make the
// checkpoint stale the moment it was written. Matched by exact name directly in the round folder, so a
// lookalike elsewhere stays bound.
const checkpointReviewRecord = (file: string, folder: string | null): boolean => {
	const f = folder?.replace(/\\/g, '/');
	return !!f && file === `${f}/CHECKPOINT-REVIEW.md`;
};

// Pure: whether `file` (repo-relative) is the round's raw evidence: under the round folder, and not a
// file the project calls the round's record (project.ts roundRecordFile). deliver commits the record
// only; the approval identity leaves out the evidence HEAD does not carry unchanged, and reap keeps a
// copy of it.
export function roundEvidenceFile(file: string, folder: string | null): boolean {
	const f = folder?.replace(/\\/g, '/').replace(/\/$/, '');
	const p = file.replace(/\\/g, '/');
	return !!f && p.startsWith(`${f}/`) && !roundRecordFile(p.slice(f.length + 1));
}

// The identity of the content a scope covers, for a check line and for the review header.
export type ContentScope = 'approval' | 'row';
// The worktree bytes and the HEAD bytes. deliver pushes HEAD, so both must be the approved ones.
export type ContentIdentity = { worktree: string; head: string };

// The project's own tracker note under the round folder, from the project (never core naming it).
// The note is written after the merge; excluding it lets an interrupted delivery (#108) resume
// without its own note reading as an implementation change.
export function trackerNotePath(folder: string | null): string | null {
	if (!folder) return null;
	return `${folder.replace(/\\/g, '/')}/${trackerNote({ ids: [], url: '' }).file}`;
}

// The one exclusion encoding, per scope. `approval`: wf metadata + REVIEW.md + the tracker note + the
// repro's live login. `row`: wf metadata + the whole round folder (verification measures product/tests,
// not the paper committed at deliver).
export function approvalExclusions(folder: string | null, notePath: string | null, scope: ContentScope = 'approval'): string[] {
	const f = folder?.replace(/\\/g, '/') ?? null;
	const meta = [...WF_METADATA, ...(notePath ? [notePath.replace(/\\/g, '/')] : [])];
	if (scope === 'row') return [...meta, ...(f ? [f] : [])];
	return [...meta, ...(f ? [`${f}/REVIEW.md`, `${f}/repro/.auth`] : ['REVIEW.md'])];
}

const pathIn = (file: string, excluded: string[], notePath: string | null) => {
	const p = file.replace(/\\/g, '/');
	return excluded.some((e) => p === e || p.startsWith(`${e}/`)) || producerTemp(p, notePath);
};

// Pure: whether `file` is outside the approval scope (wf metadata, REVIEW.md, the note, live auth,
// the round's raw evidence).
// The same owner predicate and exact list drive the identity's literal pathspecs, so the predicate
// and the tree hash cannot drift — an unowned file is never hidden.
// `committed` is committedEvidence's set: committed, unchanged evidence stays in.
export function approvalPaperworkExcluded(file: string, folder: string | null, notePath: string | null = null, committed: ReadonlySet<string> = NONE): boolean {
	return pathIn(file, approvalExclusions(folder, notePath, 'approval'), notePath) || checkpointReviewRecord(file.replace(/\\/g, '/'), folder) || uncommittedEvidence(file, folder, committed);
}

const NONE: ReadonlySet<string> = new Set();
const uncommittedEvidence = (file: string, folder: string | null, committed: ReadonlySet<string>) => roundEvidenceFile(file, folder) && !committed.has(file.replace(/\\/g, '/'));

// The round's evidence HEAD tracks and the worktree has not changed (`git diff HEAD` names none of it):
// it stays in the approval identity, on the worktree, HEAD and commit sides alike, so deliver's
// record-only commit leaves the identity where T2 saw it. Read-only: `git diff` never writes the index.
export function committedEvidence(toplevel: string, folder: string | null): ReadonlySet<string> {
	if (!folder) return NONE;
	const list = (args: string[]) => execFileSync('git', ['-C', toplevel, ...args, '--', folder], { env: cleanEnv(), encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).split('\0').filter(Boolean);
	let tracked: string[];
	try { tracked = list(['ls-tree', '-r', '-z', '--name-only', 'HEAD']).filter((file) => roundEvidenceFile(file, folder)); } catch {
		// No HEAD yet (an unborn branch) commits nothing; an unreadable HEAD fails the tree hash that follows.
		return NONE;
	}
	if (!tracked.length) return NONE;
	const changed = new Set(list(['diff', '--name-only', '-z', '--no-renames', 'HEAD']));
	return new Set(tracked.filter((file) => !changed.has(file)));
}

// git runs with GIT_DIR set in a hook (absolute in a linked worktree), and a `-C toplevel` command
// then reads the wrong repository (src/selfcheck.ts, 2026-10-06): resolve the repo from the path.
const cleanEnv = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => {
	const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
	delete env.GIT_DIR;
	delete env.GIT_WORK_TREE;
	return env;
};
const gitEnv = (index: string) => cleanEnv({ GIT_INDEX_FILE: index });

const realIndexPath = (toplevel: string) => execFileSync('git', ['-C', toplevel, 'rev-parse', '--path-format=absolute', '--git-path', 'index'], { encoding: 'utf8', env: cleanEnv() }).trim();

// One tree hash over a throwaway index `fill` builds. The temp index is always removed.
function tempTree(toplevel: string, fill: (env: NodeJS.ProcessEnv) => void): string {
	const dir = mkdtempSync(join(tmpdir(), 'wf-content-'));
	const index = join(dir, 'index');
	const env = gitEnv(index);
	try {
		fill(env);
		return `tree:${execFileSync('git', ['-C', toplevel, 'write-tree'], { env, encoding: 'utf8' }).trim()}`;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const dropExcluded = (toplevel: string, env: NodeJS.ProcessEnv, excluded: string[]) => {
	// An excluded path is added with the rest and dropped here, by `literal` path: a round folder named
	// `r[1]` must not glob its sibling `r1` out of the identity. It is not left out of `add -A` by an
	// `:(exclude)` pathspec because git 2.54 exits 1 on one that names a gitignored path (`.wf`, `*.log`),
	// which failed every `wf check` and `wf review` (2026-10-12).
	execFileSync('git', ['-C', toplevel, 'rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...excluded.map((p) => `:(literal)${p}`)], { env });
};

// The writer temps wf's own atomic writes left in the throwaway index, and the round's uncommitted raw
// evidence (roundEvidenceFile, minus committedEvidence). Enumerated from the index and removed by literal
// path through the same owner predicates approvalPaperworkExcluded uses, so the working, HEAD and commit
// hashes exclude exactly what they name — no glob to drift from. An unreadable
// index throws, so the identity fails closed rather than hashing without the exclusions. The whole
// file list is read, so the buffer is base-freshness.ts's: JewelryX's is 1.68 MB, past Node's 1 MiB
// default (spawnSync git ENOBUFS failed every wf review, check and deliver, 2026-11-19).
const dropProducerTemps = (toplevel: string, env: NodeJS.ProcessEnv, notePath: string | null, folder: string | null, committed: ReadonlySet<string>) => {
	const owned = execFileSync('git', ['-C', toplevel, 'ls-files', '-z'], { env, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 })
		.split('\0')
		.filter((file) => file && (producerTemp(file, notePath) || checkpointReviewRecord(file, folder) || uncommittedEvidence(file, folder, committed)));
	// On stdin, not argv: a round's evidence runs to hundreds of files, past Windows' 32K command line.
	if (owned.length) execFileSync('git', ['-C', toplevel, 'rm', '-r', '-q', '--cached', '--ignore-unmatch', '--pathspec-from-file=-', '--pathspec-file-nul'], { env: { ...env, GIT_LITERAL_PATHSPECS: '1' }, input: owned.map((file) => `${file}\0`).join('') });
};

// The worktree's identity in a scope: tracked and untracked-not-ignored files, minus the exclusions.
export function worktreeContentSha(toplevel: string, folder: string | null, notePath: string | null, scope: ContentScope, records: RecordsRepo | null = recordsRepo()): string {
	const excluded = records ? [...approvalExclusions(folder, notePath, scope), roundsDir] : approvalExclusions(folder, notePath, scope);
	const committed = scope === 'approval' && !records ? committedEvidence(toplevel, folder) : NONE;
	const product = tempTree(toplevel, (env) => {
		const index = env.GIT_INDEX_FILE!;
		try { copyFileSync(realIndexPath(toplevel), index); } catch { /* no index yet: `add -A` fills an empty one */ }
		execFileSync('git', ['-C', toplevel, 'add', '-A', '--', '.'], { env });
		dropExcluded(toplevel, env, excluded);
		dropProducerTemps(toplevel, env, notePath, folder, committed);
	});
	return records ? withRecord(toplevel, product, folder, notePath, scope, 'worktree') : product;
}

// HEAD's identity in a scope: the committed bytes (what a push ships), minus the exclusions.
export function headContentSha(toplevel: string, folder: string | null, notePath: string | null, scope: ContentScope, records: RecordsRepo | null = recordsRepo()): string {
	const excluded = records ? [...approvalExclusions(folder, notePath, scope), roundsDir] : approvalExclusions(folder, notePath, scope);
	const committed = scope === 'approval' && !records ? committedEvidence(toplevel, folder) : NONE;
	const product = tempTree(toplevel, (env) => {
		execFileSync('git', ['-C', toplevel, 'read-tree', 'HEAD'], { env });
		dropExcluded(toplevel, env, excluded);
		dropProducerTemps(toplevel, env, notePath, folder, committed);
	});
	return records ? withRecord(toplevel, product, folder, notePath, scope, 'head') : product;
}

// A commit's identity in a scope: what a row commit carried, for binding a row's green to it.
export function commitContentSha(toplevel: string, sha: string, folder: string | null, notePath: string | null, scope: ContentScope, records: RecordsRepo | null = recordsRepo()): string {
	const excluded = records ? [...approvalExclusions(folder, notePath, scope), roundsDir] : approvalExclusions(folder, notePath, scope);
	const committed = scope === 'approval' && !records ? committedEvidence(toplevel, folder) : NONE;
	const product = tempTree(toplevel, (env) => {
		execFileSync('git', ['-C', toplevel, 'read-tree', sha], { env });
		dropExcluded(toplevel, env, excluded);
		dropProducerTemps(toplevel, env, notePath, folder, committed);
	});
	return records ? withRecord(toplevel, product, folder, notePath, scope, { commit: sha }) : product;
}

// With a records repository (records.ts), the round folder is not in the product tree: the product's
// identity leaves the rounds folder out entirely, and the approval scope grafts the round's own record
// back at its folder (`graftRecord`), from the mount (or, before a round is moved, from the folder still
// in the product). The result is the tree the same bytes made in the repository, so REVIEW.md's binding,
// approval-carry and every comparison stay one `tree:` hash. Other rounds' folders are in neither:
// a later round arriving in the mount moves nothing here. The round's evidence never is.
// The record's own paperwork (REVIEW.md, CHECKPOINT-REVIEW.md, the tracker note) stays out, as above.
function withRecord(toplevel: string, product: string, folder: string | null, notePath: string | null, scope: ContentScope, side: 'worktree' | 'head' | { commit: string }): string {
	if (scope !== 'approval' || !folder) return product;
	const f = folder.replace(/\\/g, '/').replace(/\/$/, '');
	const note = notePath?.replace(/\\/g, '/');
	const exclude = ['REVIEW.md', 'CHECKPOINT-REVIEW.md', ...(note?.startsWith(`${f}/`) ? [note.slice(f.length + 1)] : [])];
	const record = recordTree(toplevel, f, exclude, side);
	return record ? `tree:${graftRecord(toplevel, product.slice('tree:'.length), f, record)}` : product;
}

// The approved worktree bytes (what the person saw) and the approved HEAD bytes (what was committed
// when they saw it). Both are recorded in REVIEW.md and both are enforced at every boundary.
export function approvalIdentity(toplevel: string, folder: string | null, notePath: string | null, records: RecordsRepo | null = recordsRepo()): ContentIdentity {
	return { worktree: worktreeContentSha(toplevel, folder, notePath, 'approval', records), head: headContentSha(toplevel, folder, notePath, 'approval', records) };
}
