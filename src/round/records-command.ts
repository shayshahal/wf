// records-command.ts — wf records [seed <ref> [--dry-run] | move]: a project's round records in their own
// repository (records.ts).
//   wf records          give this checkout its records at the rounds folder, or bring them up to date.
//                       Any checkout of the product: a round's worktree, a person's clone, a verification
//                       checkout. No round needed. The one command a teammate runs.
//   wf records seed <ref> [--dry-run]
//                       copy the record files of `<ref>:<roundsDir>/` (and the files the rest of the tree
//                       cites there) onto the records branch, in one commit, and push it. Adds only: a
//                       repeat adds what changed since, so it can top up after a late merge.
//   wf records move     move an open round's folder from the product branch into the records mount: its
//                       own commits lose their changes to the rounds folder, the branch goes onto the
//                       base that no longer carries the folder, and the folder moves into the mount. A T2
//                       approval that is current when it starts is carried (the same patch, the same
//                       record bytes); a stale one stays stale. Every step can be run again.
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { refuseCaller } from '../refusal.ts';
import { prBaseOf, repo as productRepo, roundRecordFile, roundsDir } from '../project.ts';
import { approvalIdentity, trackerNotePath } from '../gates/content-identity.ts';
import { approvalBinding } from '../gates/review-format.ts';
import { approvedIdentity } from '../gates/approval-carry.ts';
import { patchId } from '../gates/base-freshness.ts';
import { fetchBase } from '../gates/fetch-base.ts';
import { readState, toplevelOf, writeState } from './state.ts';
import { copyFolder, ensureClone, fetchRecords, isMounted, mountDir, mountRecords, recordsClonePath, recordsRepo, recordTree, repoName, slugOf, tracksRounds } from './records.ts';
import type { RecordsRepo } from './records.ts';

const git = (cwd: string, args: string[], o: { input?: string; env?: NodeJS.ProcessEnv } = {}): SpawnSyncReturns<string> =>
	spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', input: o.input, env: { ...process.env, ...o.env }, maxBuffer: 1024 * 1024 * 1024, windowsHide: true });
const said = (r: SpawnSyncReturns<string | Buffer>) => `${r.stderr ?? ''}`.trim().split('\n').filter(Boolean).at(-1) ?? `exit ${r.status ?? r.error?.message}`;
function must(cwd: string, args: string[], o: { input?: string; env?: NodeJS.ProcessEnv } = {}): string {
	const r = git(cwd, args, o);
	if (r.status !== 0) throw new Error(`git ${args.slice(0, 3).join(' ')}: ${said(r)}`);
	return (r.stdout ?? '').trim();
}

function requireRecords(): RecordsRepo {
	const records = recordsRepo();
	if (records) return records;
	console.error('wf records: this project keeps its round folders in its own repository (projects/<name>/index.ts names no records repository); nothing to do');
	return refuseCaller();
}

export async function runRecords(argv: string[]): Promise<void> {
	const [sub, ...rest] = argv;
	if (sub === 'seed') return runRecordsSeed(rest);
	if (sub === 'move') return runRecordsMove();
	if (sub !== undefined) {
		console.error('usage: wf records               mount (or refresh) this checkout\'s round records\n       wf records seed <ref> [--dry-run]\n       wf records move');
		refuseCaller();
	}
	const records = requireRecords();
	const top = toplevelOf();
	const result = mountRecords(top);
	if (result.kind === 'refused') {
		console.error(`wf records: ${result.why}`);
		process.exitCode = 1;
		return;
	}
	for (const line of result.lines) console.log(line);
	if (result.kind === 'refreshed') console.log(`records: ${roundsDir}/ is ${records.repo} at ${must(mountDir(top), ['rev-parse', '--short', 'HEAD'])}`);
}

// ── seed ────────────────────────────────────────────────────────────────────

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Pure: which of the rounds folder's files (`paths`, product paths) the records repository takes: every
 * file at the folder's root (README.md, shared notes), every round folder's record (the project's
 * roundRecordFile), and any other file the rest of the tree cites by path (`cited`), so no citation in
 * the product dangles. On JewelryX dev (2026-12-06): 6,724 of 20,772 files, 43 MB of 353, and 24 cited
 * files that are not record (junit XML, repro run output).
 */
export function seedSelection(paths: readonly string[], cited: ReadonlySet<string>): string[] {
	return paths.filter((path) => {
		if (!path.startsWith(`${roundsDir}/`)) return false;
		const rel = path.slice(roundsDir.length + 1);
		const slash = rel.indexOf('/');
		return slash === -1 || roundRecordFile(rel.slice(slash + 1)) || cited.has(path);
	});
}

/** Pure: the `<roundsDir>/…` paths `text` names, as written (trailing sentence punctuation dropped). */
export function citedPaths(text: string): Set<string> {
	return new Set([...text.matchAll(new RegExp(`${escapeRe(roundsDir)}/[A-Za-z0-9._/-]+`, 'g'))].map((m) => m[0].replace(/[.:]+$/, '')));
}

// A path in a fast-import command: quoted (C style) only when it must be.
const importPath = (p: string) => (/^"|[\n\\]/.test(p) ? JSON.stringify(p) : p);

async function runRecordsSeed(argv: string[]): Promise<void> {
	const records = requireRecords();
	const ref = argv.find((a) => !a.startsWith('-'));
	const dryRun = argv.includes('--dry-run');
	if (!ref) {
		console.error('usage: wf records seed <ref> [--dry-run]   (from a checkout of the product: <ref> is the commit whose round folders to copy)');
		refuseCaller();
	}
	const cwd = process.cwd();
	const source = git(cwd, ['rev-parse', '--verify', `${ref}^{commit}`]);
	if (source.status !== 0) { console.error(`wf records seed: ${ref} is not a commit here (${said(source)})`); process.exitCode = 1; return; }
	const sha = source.stdout.trim();
	const clone = ensureClone(cwd, records);
	if (clone.kind === 'refused') { console.error(`wf records seed: ${clone.why}`); process.exitCode = 1; return; }
	const fetched = fetchRecords(clone.path, true);
	if (fetched.kind === 'failed') { console.error(`wf records seed: could not fetch ${records.repo} (${fetched.why}); nothing was seeded`); process.exitCode = 1; return; }
	const entries = must(cwd, ['ls-tree', '-r', '-z', '--full-tree', sha, '--', `:(literal)${roundsDir}`]).split('\0').filter(Boolean).flatMap((entry) => {
		const tab = entry.indexOf('\t');
		const [mode, type, blob] = entry.slice(0, tab).split(' ');
		return type === 'blob' ? [{ mode, blob, path: entry.slice(tab + 1) }] : [];
	});
	const grep = git(cwd, ['grep', '-I', '-h', '-o', '-E', `${escapeRe(roundsDir)}/[A-Za-z0-9._/-]+`, sha, '--', '.', `:(exclude,literal)${roundsDir}`]);
	if (grep.status !== 0 && grep.status !== 1) { console.error(`wf records seed: could not search ${ref} for cited round files (${said(grep)})`); process.exitCode = 1; return; }
	const cited = citedPaths(grep.stdout ?? '');
	const chosen = new Set(seedSelection(entries.map((e) => e.path), cited));
	const tip = `refs/remotes/origin/${records.branch}`;
	const tipSha = git(clone.path, ['rev-parse', '--verify', '--quiet', `${tip}^{commit}`]).stdout.trim() || null;
	const existing = new Map<string, string>();
	if (tipSha) for (const entry of must(clone.path, ['ls-tree', '-r', '-z', '--full-tree', tipSha]).split('\0').filter(Boolean)) {
		const tab = entry.indexOf('\t');
		existing.set(entry.slice(tab + 1), entry.slice(0, tab));
	}
	const add = entries.filter((e) => chosen.has(e.path)).map((e) => ({ ...e, rel: e.path.slice(roundsDir.length + 1) })).filter((e) => existing.get(e.rel) !== `${e.mode} blob ${e.blob}`);
	const citedOnly = [...chosen].filter((p) => cited.has(p) && !roundRecordFile(p.slice(roundsDir.length + 1).split('/').slice(1).join('/')) && p.slice(roundsDir.length + 1).includes('/')).length;
	console.log(`wf records seed: ${ref} (${sha.slice(0, 12)}) has ${entries.length} file(s) under ${roundsDir}/; ${chosen.size} go to ${records.repo} (${citedOnly} of them cited elsewhere though not record), ${chosen.size - add.length} already there, ${add.length} to add`);
	if (!add.length || dryRun) {
		if (dryRun && add.length) console.log('(dry run: nothing written or pushed)');
		return;
	}
	// The blobs come from the product's object store in one cat-file and go into the records clone in one
	// fast-import: the product's history (912 MB packed) is never fetched into the records clone.
	const batch = spawnSync('git', ['-C', cwd, 'cat-file', '--batch'], { input: add.map((e) => `${e.blob}\n`).join(''), maxBuffer: 4 * 1024 * 1024 * 1024, windowsHide: true });
	if (batch.status !== 0) { console.error(`wf records seed: could not read the files from ${ref} (${said(batch)})`); process.exitCode = 1; return; }
	const out = batch.stdout as Buffer;
	const parts: Buffer[] = [];
	let at = 0;
	add.forEach((_, i) => {
		const nl = out.indexOf(10, at);
		const size = Number(out.subarray(at, nl).toString('utf8').split(' ')[2]);
		parts.push(Buffer.from(`blob\nmark :${i + 1}\ndata ${size}\n`), out.subarray(nl + 1, nl + 1 + size), Buffer.from('\n'));
		at = nl + 1 + size + 1;
	});
	const ident = must(clone.path, ['var', 'GIT_COMMITTER_IDENT']);
	const message = `records: seed from ${repoName(productRepo)}@${sha.slice(0, 12)} (${add.length} files)\n\nSeeded-From: ${repoName(productRepo)}@${sha}\n`;
	const seedRef = 'refs/wf/records-seed';
	git(clone.path, ['update-ref', '-d', seedRef]);
	parts.push(Buffer.from(`commit ${seedRef}\ncommitter ${ident}\ndata ${Buffer.byteLength(message)}\n${message}\n${tipSha ? `from ${tipSha}\n` : ''}${add.map((e, i) => `M ${e.mode} :${i + 1} ${importPath(e.rel)}\n`).join('')}\n`));
	const imported = spawnSync('git', ['-C', clone.path, 'fast-import', '--quiet'], { input: Buffer.concat(parts), maxBuffer: 1024 * 1024 * 1024, windowsHide: true });
	if (imported.status !== 0) { console.error(`wf records seed: the seed commit could not be written (${said(imported)}); nothing was pushed`); process.exitCode = 1; return; }
	const pushed = git(clone.path, ['push', '--quiet', 'origin', `${seedRef}:refs/heads/${records.branch}`]);
	const commit = must(clone.path, ['rev-parse', seedRef]);
	if (pushed.status !== 0) { console.error(`wf records seed: the push to ${records.repo} failed (${said(pushed)}); run it again: it adds only what the records branch lacks then`); process.exitCode = 1; return; }
	git(clone.path, ['update-ref', '-d', seedRef]);
	fetchRecords(clone.path, true);
	console.log(`wf records seed: ${add.length} file(s) pushed to ${records.repo} ${records.branch} at ${commit.slice(0, 12)}`);
}

// ── move ────────────────────────────────────────────────────────────────────

type MoveRecord = {
	phase: 'staged' | 'rebased' | 'mounted';
	original_head: string;
	old_base: string;
	onto: string;
	// A current T2 approval: the product patch (without the rounds folder) and the record's tree at the start.
	rebind: { patch: string; record: string | null } | null;
	at: string;
};

const paperwork = (folder: string): string[] => {
	const note = trackerNotePath(folder);
	return ['REVIEW.md', 'CHECKPOINT-REVIEW.md', ...(note ? [note.slice(folder.length + 1)] : [])];
};

// `commit`'s tree with the rounds folder as `base` has it: the round's own changes to it are dropped, and
// a base that had none gets none. In a throwaway index.
function withoutRoundsChanges(top: string, commit: string, base: string): string {
	const dir = mkdtempSync(join(tmpdir(), 'wf-records-move-'));
	const env = { GIT_INDEX_FILE: join(dir, 'index') };
	try {
		must(top, ['read-tree', commit], { env });
		must(top, ['rm', '-r', '--cached', '-q', '--ignore-unmatch', '--', `:(literal)${roundsDir}`], { env });
		const baseRounds = git(top, ['rev-parse', '--verify', '--quiet', `${base}:${roundsDir}`]).stdout.trim();
		if (baseRounds) must(top, ['read-tree', `--prefix=${roundsDir}/`, baseRounds], { env });
		return must(top, ['write-tree'], { env });
	} finally { rmSync(dir, { recursive: true, force: true }); }
}

async function runRecordsMove(): Promise<void> {
	const records = requireRecords();
	const top = toplevelOf();
	const state = readState(top);
	const folder = state?.folder?.replace(/\\/g, '/').replace(/\/$/, '') ?? null;
	const slug = slugOf(folder);
	if (!state || !folder || !slug) {
		console.error(`wf records move: no round here with a folder under ${roundsDir}/ (.wf/state.json); run it in the round's worktree. For any other checkout, \`wf records\` mounts the records`);
		refuseCaller();
	}
	const staging = join(dirname(recordsClonePath(top)), 'wf-records-move', slug.replace(/[\\/]/g, '-'));
	const file = join(staging, 'move.json');
	const save = (m: MoveRecord) => { mkdirSync(staging, { recursive: true }); writeFileSync(file, `${JSON.stringify(m, null, 2)}\n`); };
	let move: MoveRecord | null = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as MoveRecord : null;
	if (!move && isMounted(top)) {
		console.log(`wf records move: ${folder} is already in the records mount; nothing to move`);
		return;
	}
	if (!move) {
		const changed = git(top, ['status', '--porcelain=v1', '-z', '--untracked-files=no', '--no-renames']).stdout.split('\0').filter((e) => e.length > 3).map((e) => e.slice(3)).filter((p) => !p.startsWith(`${folder}/`));
		if (changed.length) {
			console.error(`wf records move: nothing moved — the checkout has uncommitted changes to tracked files (${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ', …' : ''}); commit them (or put them back) first. Do not \`git stash\` them: every worktree shares one stash stack`);
			process.exitCode = 1;
			return;
		}
		const baseBranch = prBaseOf(state.base);
		const fetched = fetchBase(top, baseBranch);
		if (fetched.status !== 0) { console.error(`wf records move: nothing moved — could not fetch ${baseBranch} (${said(fetched)})`); process.exitCode = 1; return; }
		const onto = must(top, ['rev-parse', `refs/remotes/origin/${baseBranch}^{commit}`]);
		if (tracksRounds(top, onto).length) {
			console.error(`wf records move: nothing moved — origin/${baseBranch} still carries ${roundsDir}/: the round folders have not left the repository on that base yet`);
			process.exitCode = 1;
			return;
		}
		const head = must(top, ['rev-parse', 'HEAD']);
		const oldBase = must(top, ['merge-base', onto, head]);
		if (must(top, ['rev-list', '--merges', `${oldBase}..${head}`])) {
			console.error(`wf records move: nothing moved — the branch has merge commits since ${oldBase.slice(0, 12)}; move it by hand (take ${roundsDir}/ out of its commits, rebase onto origin/${baseBranch}, then \`wf records\`)`);
			process.exitCode = 1;
			return;
		}
		// T2's approval carries only when it is current now, in today's encoding (the folder in the product),
		// and then only for the same patch and the same record bytes after the move.
		let rebind: MoveRecord['rebind'] = null;
		const reviewFile = join(top, folder, 'REVIEW.md');
		const binding = approvalBinding(existsSync(reviewFile) ? readFileSync(reviewFile, 'utf8') : '');
		if (binding.verdict === 'approved' && binding.contentSha && binding.headSha) {
			const current = approvedIdentity(binding, state.approval_carry, approvalIdentity(top, folder, trackerNotePath(folder), null));
			const patch = current ? patchId(top, oldBase, head) : null;
			if (current && patch) {
				rebind = { patch, record: recordTree(top, folder, paperwork(folder), 'worktree') };
				console.log('wf records move: T2\'s approval is current; it is carried if the patch and the record come through the move unchanged');
			} else console.log('wf records move: T2\'s approval does not match this worktree any more; the moved round needs a fresh `wf review` and T2');
		}
		copyFolder(join(top, folder), join(staging, 'folder'));
		move = { phase: 'staged', original_head: head, old_base: oldBase, onto, rebind, at: new Date().toISOString() };
		save(move);
	}
	if (move.phase === 'staged') {
		// The branch's own commits without their changes to the rounds folder (a commit left empty goes),
		// then onto the base that no longer carries the folder. Authors, dates and messages are kept.
		let parent = move.old_base;
		for (const commit of must(top, ['rev-list', '--reverse', `${move.old_base}..${move.original_head}`]).split('\n').filter(Boolean)) {
			const tree = withoutRoundsChanges(top, commit, move.old_base);
			if (tree === must(top, ['rev-parse', `${parent}^{tree}`])) continue;
			const [an, ae, ad, cn, ce, cd] = must(top, ['log', '-1', '--date=raw', '--format=%an%x00%ae%x00%ad%x00%cn%x00%ce%x00%cd', commit]).split('\0');
			const message = git(top, ['log', '-1', '--format=%B', commit]).stdout;
			parent = must(top, ['commit-tree', tree, '-p', parent, '-F', '-'], { input: message, env: { GIT_AUTHOR_NAME: an, GIT_AUTHOR_EMAIL: ae, GIT_AUTHOR_DATE: ad, GIT_COMMITTER_NAME: cn, GIT_COMMITTER_EMAIL: ce, GIT_COMMITTER_DATE: cd } });
		}
		must(top, ['reset', '-q', '--hard', parent]);
		const rebased = git(top, ['rebase', '-q', '--no-autostash', move.onto]);
		if (rebased.status !== 0) {
			git(top, ['rebase', '--abort']);
			git(top, ['reset', '-q', '--hard', move.original_head]);
			rmSync(file, { force: true });
			console.error(`wf records move: the branch does not rebase onto ${move.onto.slice(0, 12)} (${said(rebased)}); it is back at ${move.original_head.slice(0, 12)} and nothing moved. Rebase the product changes by hand first (a changed patch needs a fresh assessment and T2), then run wf records move again`);
			process.exitCode = 1;
			return;
		}
		move = { ...move, phase: 'rebased' };
		save(move);
	}
	if (move.phase === 'rebased') {
		const dir = mountDir(top);
		if (!isMounted(top)) {
			// What the rounds folder still holds (untracked and ignored files: this round's own, other rounds'
			// leftovers) is set aside whole; only this round's folder, from the copy taken first, goes into the mount.
			if (existsSync(dir)) renameSync(dir, join(staging, `leftover-${Date.now()}`));
			const mounted = mountRecords(top);
			if (mounted.kind === 'refused') { console.error(`wf records move: ${mounted.why}; run wf records move again`); process.exitCode = 1; return; }
			for (const line of mounted.lines) console.log(line);
		}
		copyFolder(join(staging, 'folder'), join(dir, ...slug.split('/')));
		move = { ...move, phase: 'mounted' };
		save(move);
	}
	if (move.rebind) {
		const reviewFile = join(top, folder, 'REVIEW.md');
		const binding = approvalBinding(existsSync(reviewFile) ? readFileSync(reviewFile, 'utf8') : '');
		const record = recordTree(top, folder, paperwork(folder), 'worktree');
		const patch = patchId(top, move.onto, 'HEAD');
		if (binding.contentSha && binding.headSha && patch === move.rebind.patch && record === move.rebind.record) {
			const to = approvalIdentity(top, folder, trackerNotePath(folder));
			writeState(top, () => ({ approval_carry: { from: { worktree: binding.contentSha!, head: binding.headSha! }, to, onto: move.onto, rebased_from: move.original_head, patch_id: patch } }));
			console.log(`wf records move: T2's approval carried (the same patch, patch-id ${patch.slice(0, 12)}, and the same record)`);
		} else console.log(`wf records move: T2's approval is not carried: ${patch !== move.rebind.patch ? 'the rebase changed the patch' : 'the record changed'}; run \`wf review\` and T2 again`);
	}
	rmSync(join(staging, 'folder'), { recursive: true, force: true });
	rmSync(file, { force: true });
	const left = existsSync(staging) ? readdirSync(staging) : [];
	if (!left.length) rmSync(staging, { recursive: true, force: true });
	console.log(`wf records move: ${folder} is in the records mount; the branch is on ${move.onto.slice(0, 12)} without ${roundsDir}/ changes${left.length ? `. What the old rounds folder still held is in ${staging}` : ''}. The product branch was rewritten: wf deliver replaces an earlier push of it`);
}
