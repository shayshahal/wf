// content-identity.selfcheck.ts — node content-identity.selfcheck.ts → exit 0 when green.
// #106 (2026-10-09): the implementation a T2 approval and a `wf check` name, and the boundaries that
// refuse when it changes. Pure arms for the two scopes, the exclusion encoding and the verdict
// binding; real temp-repo CLI arms for approve → change → refuse, unchanged → eligible, the committed-
// but-restored worktree hole, a staged change the round-folder commit must not sweep, a repro
// mutation, a permitted paperwork change, a check that mutates what it measures, and a push hook that
// mutates after approval. The stack a `wf review` opens is served by a throwaway HTTP server on the
// branch's port (a LOCAL seam): this process must not block on spawnSync while it answers, so the CLI
// runs through async spawn.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wfAsync } from '../in-process-wf.ts';
import { pathToFileURL } from 'node:url';
import { approvalBinding, approvalContentGap, needsFreshReviewHeader, renderSkeleton, lastField } from './review-format.ts';
import { approvalIdentity, approvalPaperworkExcluded, commitContentSha, headContentSha, roundEvidenceFile, trackerNotePath, worktreeContentSha } from './content-identity.ts';
import { t2Gap } from './deliver.ts';
import { identityGap } from './check.ts';
import { checkRunLine } from './checks-log.ts';
import { verificationCases } from '../round/agreement.ts';
import { basePortForBranch } from '../worktrees/worktree.ts';
import { WF_ROOT } from '../paths.ts';

// These checks exercise round folders kept in the product repository (in-tree mode), whatever the
// project's records setting, here and in the wf processes they start (records.ts recordsForCheck);
// deliver-records.selfcheck.ts covers the records repository.
process.env.WF_RECORDS_FOR_CHECK = 'null';

let failures = 0;
const check = (name: string, cond: unknown, detail = '') =>
	(console.log(cond ? `  ok   ${name}` : `  FAIL ${name}${detail ? ` — ${detail}` : ''}`) as unknown) || (cond || failures++);

// ── the exclusion encoding ───────────────────────────────────────────────────

const folder = 'bug-reports/r';
check('wf metadata, REVIEW.md, the tracker note and live auth are not the implementation', ['.wf/state.json', '.wf/AGREEMENT.html', `${folder}/REVIEW.md`, `${folder}/JIRA.md`, `${folder}/repro/.auth`].every((f) => approvalPaperworkExcluded(f, folder, `${folder}/JIRA.md`)));
check('the round folder is NOT paperwork: a repro/test inside it binds the approval', !approvalPaperworkExcluded(`${folder}/repro/x.spec.ts`, folder) && !approvalPaperworkExcluded(`${folder}/proof/CALL-STACK-AS-BUILT.md`, folder));
check('what the approval was judged against stays bound', !approvalPaperworkExcluded(`${folder}/PLAN.md`, folder) && !approvalPaperworkExcluded(`${folder}/SPEC.md`, folder));
check('a stray executable in .wf is not hidden by a blanket folder exclusion', !approvalPaperworkExcluded('.wf/evil.sh', folder));
// The state lock, its acquisition guard and the atomic-write temps are state.ts's own (issue #107):
// another command reading the implementation must not see a concurrent write as a product change.
check('the state lock, its guard and the state atomic-write temps are wf metadata', ['.wf/state.json.lock', '.wf/state.json.lock.acquiring', '.wf/state.json.1234.5.tmp', '.wf/state.json.lock.1234.5.tmp'].every((f) => approvalPaperworkExcluded(f, folder, `${folder}/JIRA.md`)));
check('deliver\u2019s atomic note temp is wf paperwork too', approvalPaperworkExcluded(`${folder}/JIRA.md.1234.ab12cd.tmp`, folder, `${folder}/JIRA.md`));
check('a hand-made temp-shaped file in .wf is not hidden', !approvalPaperworkExcluded('.wf/state.json.evil.tmp', folder, `${folder}/JIRA.md`) && !approvalPaperworkExcluded('.wf/state.json.tmp', folder));
// The owner rule is exact, not a glob (composition review, 2026-10-09): a temp is wf's only with a
// numeric pid and a dotless token, so `state.json.1evil.2evil.tmp` is source. A git glob `[0-9]*`
// matched it (a digit then anything), hiding unowned content from the identity.
const noteStem = `${folder}/JIRA.md`;
check('the acquisition-guard atomic-write temp is wf metadata', approvalPaperworkExcluded('.wf/state.json.lock.acquiring.1234.5.tmp', folder, noteStem));
check('an unowned numeric-prefix state or lock temp is not hidden', ['.wf/state.json.1evil.2evil.tmp', '.wf/state.json.lock.1evil.2evil.tmp', '.wf/state.json.1.2.3.tmp'].every((f) => !approvalPaperworkExcluded(f, folder, noteStem)));
// The state writer's seq is digits (state.ts): a numeric pid with a non-numeric seq is not a temp
// the #107 writer can produce, so it is source. Only the #108 note temp's token may be alphanumeric.
check('a state temp the #107 writer cannot produce (numeric pid, alphanumeric seq) is not hidden', !approvalPaperworkExcluded('.wf/state.json.1234.2evil.tmp', folder, noteStem) && !approvalPaperworkExcluded('.wf/state.json.lock.1234.2evil.tmp', folder, noteStem));
// Since 2026-12-06 a file in the round folder the project does not call record is raw evidence, never
// committed and never bound, so an unowned note-shaped temp there is left out as evidence, not as wf's.
check('an unowned numeric-prefix note temp in the round folder is evidence, not the implementation', [`${folder}/JIRA.md.1evil.2evil.tmp`, `${folder}/JIRA.md.1.2.3.tmp`].every((f) => approvalPaperworkExcluded(f, folder, noteStem) && roundEvidenceFile(f, folder)));
check('a glob-like note stem is matched literally: its own temp is wf\u2019s, the sibling\u2019s is not', approvalPaperworkExcluded('bug-reports/r[1]/JIRA.md.1234.ab12cd.tmp', 'bug-reports/r[1]', 'bug-reports/r[1]/JIRA.md') && !approvalPaperworkExcluded('bug-reports/r1/JIRA.md.1234.ab12cd.tmp', 'bug-reports/r[1]', 'bug-reports/r[1]/JIRA.md'));
check('a lookalike sibling round is not this round\'s REVIEW.md', !approvalPaperworkExcluded('bug-reports/r2/REVIEW.md', folder));
// A checkpoint review (CHECKPOINT-REVIEW.md) is review paperwork like REVIEW.md: the person writes
// its verdict after the header bound the identity, so binding it would make the checkpoint stale the
// moment it was written. The name is exact and directly in the round folder, so a lookalike elsewhere
// or a differently-named file still binds.
check('a checkpoint review is review paperwork', approvalPaperworkExcluded(`${folder}/CHECKPOINT-REVIEW.md`, folder, `${folder}/JIRA.md`));
check('a checkpoint-review lookalike elsewhere or by another name still binds', !approvalPaperworkExcluded('other/CHECKPOINT-REVIEW.md', folder) && !approvalPaperworkExcluded(`${folder}/sub/CHECKPOINT-REVIEW.md`, folder) && !approvalPaperworkExcluded(`${folder}/CHECKPOINT-REVIEW-old.md`, folder));

// The round's raw evidence (2026-12-06): every round-folder file the project's roundRecordFile does not
// call record. deliver never commits it, so the approval does not bind it either.
check('run output, captures, dumps and downloads in the round folder are evidence, not the implementation', [`${folder}/proof/after-1.png`, `${folder}/proof/run.log`, `${folder}/repro/red-on-dev.txt`, `${folder}/attachments/x.gif`, `${folder}/einat-repro.mp4`, `${folder}/repro/test-results/.last-run.json`, `${folder}/repro/.auth/buyer.json`].every((f) => approvalPaperworkExcluded(f, folder, noteStem) && roundEvidenceFile(f, folder)));
check('the round\'s record binds: its .md files, seals and repro sources', [`${folder}/TICKET.md`, `${folder}/AGREEMENT.md`, `${folder}/proof/CALL-STACK-AS-BUILT.md`, `${folder}/FROZEN.txt`, `${folder}/repro/x.spec.ts`, `${folder}/repro/fixtures/order.json`, `${folder}/repro/run.sh`].every((f) => !approvalPaperworkExcluded(f, folder, noteStem) && !roundEvidenceFile(f, folder)));
check('evidence is this round folder\'s only: a sibling round, a lookalike prefix and product files bind', !roundEvidenceFile('bug-reports/r2/out.txt', folder) && !roundEvidenceFile('bug-reports/r-x/out.txt', folder) && !roundEvidenceFile('src/out.txt', folder) && !roundEvidenceFile(`${folder}/out.txt`, null));
check('the project\'s tracker note path is the project\'s own file name', trackerNotePath(folder) === `${folder}/JIRA.md` && trackerNotePath(null) === null);

// ── the identities on a real repo ────────────────────────────────────────────

const repoOf = () => {
	const repo = mkdtempSync(join(tmpdir(), 'wf-content-'));
	const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
	git('init', '-q', '-b', 'main');
	git('config', 'core.autocrlf', 'false');
	writeFileSync(join(repo, 'src.ts'), 'a\n');
	git('add', '-A');
	git('commit', '-q', '-m', 'base');
	mkdirSync(join(repo, folder, 'repro'), { recursive: true });
	writeFileSync(join(repo, folder, 'PLAN.md'), 'plan\n');
	writeFileSync(join(repo, folder, 'repro/x.spec.ts'), 'test\n');
	writeFileSync(join(repo, folder, 'REVIEW.md'), 'review\n');
	return { repo, git };
};
{
	const { repo, git } = repoOf();
	const note = trackerNotePath(folder);
	const base = approvalIdentity(repo, folder, note);
	check('the identity is a git tree hash for both the worktree and HEAD', /^tree:[0-9a-f]+$/.test(base.worktree) && /^tree:[0-9a-f]+$/.test(base.head), JSON.stringify(base));
	// A pure paperwork commit (REVIEW.md, the note, .wf state) leaves both unchanged.
	writeFileSync(join(repo, folder, 'REVIEW.md'), 'review\nverdict: approved\n');
	writeFileSync(join(repo, folder, 'JIRA.md'), 'note\n');
	mkdirSync(join(repo, '.wf'), { recursive: true });
	writeFileSync(join(repo, '.wf', 'state.json'), '{}\n');
	git('add', '-A');
	git('commit', '-q', '-m', 'docs: round folder');
	const afterPaper = approvalIdentity(repo, folder, note);
	check('a pure paperwork commit leaves the worktree identity alone', afterPaper.worktree === base.worktree, JSON.stringify(afterPaper));
	check('the HEAD identity follows the commit: the paper is now committed', afterPaper.head !== base.head);
	// A product change moves the worktree; the HEAD only moves once committed.
	writeFileSync(join(repo, 'src.ts'), 'b\n');
	const uncommitted = approvalIdentity(repo, folder, note);
	check('an uncommitted product change moves the worktree identity only', uncommitted.worktree !== afterPaper.worktree && uncommitted.head === afterPaper.head);
	git('add', '-A');
	git('commit', '-q', '-m', 'fix(x): evil');
	writeFileSync(join(repo, 'src.ts'), 'a\n');
	const restored = approvalIdentity(repo, folder, note);
	check('a committed change hidden by a restored worktree shows in the HEAD identity', restored.worktree === afterPaper.worktree && restored.head !== afterPaper.head, JSON.stringify(restored));
	// The row scope excludes the whole round folder: product/tests only, so it equals a row commit.
	git('add', '-A');
	git('commit', '-q', '-m', 'restore');
	const rowWorktree = worktreeContentSha(repo, folder, null, 'row');
	const rowCommit = commitContentSha(repo, 'HEAD', folder, null, 'row');
	check('the row scope ignores the round folder', rowWorktree === rowCommit);
	// A repro mutation moves the approval identity but not the row identity.
	writeFileSync(join(repo, folder, 'repro/x.spec.ts'), 'test changed\n');
	check('a repro mutation moves the approval identity but not the row identity', approvalIdentity(repo, folder, note).worktree !== restored.worktree && worktreeContentSha(repo, folder, null, 'row') === rowCommit);
	writeFileSync(join(repo, folder, 'repro/x.spec.ts'), 'test\n');
	// A symlink change moves it (git records the link itself).
	let symlinked = false;
	try { symlinkSync('src.ts', join(repo, 'link.ts')); symlinked = true; } catch { /* symlinks need privileges on Windows: skip */ }
	if (symlinked) {
		check('a new symlink moves the identity', worktreeContentSha(repo, folder, note, 'approval') !== restored.worktree);
		rmSync(join(repo, 'link.ts'));
	}
	if (process.platform !== 'win32') {
		chmodSync(join(repo, 'src.ts'), 0o755);
		check('a mode change moves the identity', worktreeContentSha(repo, folder, note, 'approval') !== restored.worktree);
	}
	// The state lock and its atomic-write temps (issue #107) are wf's own; a file wf did not write
	// under .wf still moves the identity (there is no blanket .wf exclusion).
	writeFileSync(join(repo, '.wf', 'state.json.lock'), '{"pid":1}\n');
	writeFileSync(join(repo, '.wf', 'state.json.1234.5.tmp'), 'x\n');
	check('the state lock and its temps are not the implementation', approvalIdentity(repo, folder, note).worktree === restored.worktree);
	writeFileSync(join(repo, '.wf', 'evil.sh'), 'x\n');
	check('another file under .wf is the implementation', approvalIdentity(repo, folder, note).worktree !== restored.worktree);
	rmSync(join(repo, '.wf', 'evil.sh'));
	writeFileSync(join(repo, `${folder}/JIRA.md.1234.ab12cd.tmp`), 'x\n');
	check('deliver\u2019s atomic note temp is not the implementation', approvalIdentity(repo, folder, note).worktree === restored.worktree);
	rmSync(join(repo, `${folder}/JIRA.md.1234.ab12cd.tmp`));
	rmSync(repo, { recursive: true, force: true });
}

// The identity hides exactly what the one owner predicate calls wf's, on the working tree, HEAD and a
// commit: an owned writer temp moves none of them, an unowned numeric-prefix name moves all three.
{
	const { repo, git } = repoOf();
	const note = trackerNotePath(folder);
	mkdirSync(join(repo, '.wf'), { recursive: true });
	git('add', '-A');
	git('commit', '-q', '-m', 'paper');
	const clean = () => ({ w: worktreeContentSha(repo, folder, note, 'approval'), h: headContentSha(repo, folder, note, 'approval'), c: commitContentSha(repo, 'HEAD', folder, note, 'approval') });
	const baseline = clean();
	const owned = ['.wf/state.json.1234.5.tmp', '.wf/state.json.lock.1234.5.tmp', '.wf/state.json.lock.acquiring.1234.5.tmp', `${folder}/JIRA.md.1234.ab12cd.tmp`];
	for (const f of owned) writeFileSync(join(repo, f), 'x\n');
	check('owned writer temps are hidden from the worktree and HEAD identity', clean().w === baseline.w && clean().h === baseline.h, JSON.stringify({ baseline, now: clean() }));
	git('add', '-A');
	git('commit', '-q', '-m', 'owned writer temps');
	check('owned writer temps are hidden from a commit identity too', clean().h === baseline.h && clean().c === baseline.c);
	// The unowned shapes the old `[0-9]*` glob hid: a numeric first character, then anything.
	for (const f of ['.wf/state.json.1evil.2evil.tmp', '.wf/state.json.lock.1evil.2evil.tmp', 'bug-reports/r2/JIRA.md.1evil.2evil.tmp', '.wf/state.json.1.2.3.tmp', '.wf/state.json.1234.2evil.tmp']) {
		mkdirSync(join(repo, 'bug-reports/r2'), { recursive: true });
		writeFileSync(join(repo, f), 'x\n');
		check(`unowned ${f} moves the worktree identity (not hidden)`, worktreeContentSha(repo, folder, note, 'approval') !== baseline.w);
		git('add', '-A');
		git('commit', '-q', '-m', `unowned ${f}`);
		check(`unowned ${f} moves the HEAD and commit identity`, headContentSha(repo, folder, note, 'approval') !== baseline.h && commitContentSha(repo, 'HEAD', folder, note, 'approval') !== baseline.c);
		rmSync(join(repo, f));
		git('add', '-A');
		git('commit', '-q', '-m', `drop ${f}`);
		check(`removing unowned ${f} restores the identity`, JSON.stringify(clean()) === JSON.stringify(baseline));
	}
	rmSync(repo, { recursive: true, force: true });
}

// The round's raw evidence on a real repo (2026-12-06): a capture retaken after T2 moves no identity,
// committed or not; a record or repro-source change still does. The approved worktree identity is what
// deliver's record-only commit makes HEAD, with the evidence still on disk and uncommitted. 600 evidence
// files with long names pass the drop through stdin, not argv: on Windows a command line stops at 32K
// characters. Evidence HEAD commits stays bound (#269 review): committing it moves the identity, and a
// changed committed file leaves both sides, so worktree and HEAD still agree.
{
	const { repo, git } = repoOf();
	const note = trackerNotePath(folder);
	git('add', '--', 'src.ts');
	const approved = approvalIdentity(repo, folder, note);
	mkdirSync(join(repo, folder, 'proof'), { recursive: true });
	writeFileSync(join(repo, folder, 'proof/after-1.gif'), 'gif\n');
	writeFileSync(join(repo, folder, 'repro/red-on-dev.txt'), 'FAIL\n');
	check('new evidence in the round folder moves no identity', JSON.stringify(approvalIdentity(repo, folder, note)) === JSON.stringify(approved));
	writeFileSync(join(repo, folder, 'repro/red-on-dev.txt'), 'PASS\n');
	check('rewritten evidence moves no identity', JSON.stringify(approvalIdentity(repo, folder, note)) === JSON.stringify(approved));
	git('add', '--', `${folder}/PLAN.md`, `${folder}/repro/x.spec.ts`);
	git('commit', '-q', '-m', 'round folder: record only');
	const delivered = approvalIdentity(repo, folder, note);
	check('a record-only commit makes HEAD the approved worktree, the evidence still uncommitted', delivered.head === approved.worktree && delivered.worktree === approved.worktree && git('status', '--porcelain', '--untracked-files=all', '--', `${folder}/proof`).includes('after-1.gif'), JSON.stringify({ approved, delivered }));
	const long = 'a-capture-with-a-long-descriptive-name-from-a-real-round-of-work';
	mkdirSync(join(repo, folder, 'proof/runs'), { recursive: true });
	for (let i = 0; i < 600; i++) writeFileSync(join(repo, folder, `proof/runs/${long}-${i}.txt`), `${i}\n`);
	let many: string | null = null;
	try { many = worktreeContentSha(repo, folder, note, 'approval'); } catch (e) { many = `threw: ${(e as Error).message.split('\n')[0]}`; }
	check('600 uncommitted evidence files are dropped from the worktree identity (stdin, not argv)', many === delivered.worktree, String(many));
	git('add', '-f', '--', `${folder}/proof`);
	git('commit', '-q', '-m', 'evidence committed by hand');
	const committedNow = approvalIdentity(repo, folder, note);
	check('committed evidence is bound: committing it moves the identity, worktree and HEAD alike', committedNow.worktree !== delivered.worktree && committedNow.head === committedNow.worktree, JSON.stringify(committedNow));
	writeFileSync(join(repo, folder, `proof/runs/${long}-7.txt`), 'retaken\n');
	const changedCommitted = approvalIdentity(repo, folder, note);
	check('a changed committed evidence file leaves worktree and HEAD alike, so a record-only commit keeps them equal', changedCommitted.worktree === changedCommitted.head && changedCommitted.worktree !== committedNow.worktree, JSON.stringify(changedCommitted));
	writeFileSync(join(repo, folder, `proof/runs/${long}-7.txt`), '7\n');
	writeFileSync(join(repo, folder, 'PLAN.md'), 'plan changed\n');
	check('a record change still moves the identity', approvalIdentity(repo, folder, note).worktree !== delivered.worktree);
	writeFileSync(join(repo, folder, 'PLAN.md'), 'plan\n');
	writeFileSync(join(repo, folder, 'repro/fixture.json'), '{}\n');
	check('a new repro source still moves the identity', approvalIdentity(repo, folder, note).worktree !== delivered.worktree);
	rmSync(repo, { recursive: true, force: true });
}

// An approval recorded under the identity before #269 (every round-folder file but REVIEW.md bound) on a
// round whose folder carries evidence committed earlier — the base's, or an older deliver's — stays
// current after the switch: committed, unchanged evidence is still bound. On 2026-12-06 9 of the 10 rounds at
// step pr were such rounds; leaving all evidence out made 6 of their 7 current approvals stale.
{
	const { repo, git } = repoOf();
	const note = trackerNotePath(folder);
	mkdirSync(join(repo, folder, 'proof'), { recursive: true });
	writeFileSync(join(repo, folder, 'proof/run.log'), 'inherited run\n');
	writeFileSync(join(repo, folder, 'proof/after-1.gif'), 'gif\n');
	git('add', '--', folder, `:(exclude)${folder}/REVIEW.md`);
	git('commit', '-q', '-m', 'round folder, evidence and all (the deliver before #269)');
	writeFileSync(join(repo, 'src.ts'), 'fixed\n');
	git('add', 'src.ts');
	git('commit', '-q', '-m', 'fix');
	// The identity as it was before #269, built here by hand: every file but REVIEW.md, in a throwaway index.
	const before = (tree: 'worktree' | 'head') => {
		const index = join(mkdtempSync(join(tmpdir(), 'wf-legacy-')), 'index');
		const env = { ...process.env, GIT_INDEX_FILE: index };
		if (tree === 'head') execFileSync('git', ['-C', repo, 'read-tree', 'HEAD'], { env }); else execFileSync('git', ['-C', repo, 'add', '-A', '--', '.'], { env });
		execFileSync('git', ['-C', repo, 'rm', '-q', '--cached', '--ignore-unmatch', '--', `${folder}/REVIEW.md`], { env });
		return `tree:${execFileSync('git', ['-C', repo, 'write-tree'], { env, encoding: 'utf8' }).trim()}`;
	};
	const review = `content-sha: ${before('worktree')}\nhead-sha: ${before('head')}\n\nverdict: approved\n`;
	check('an approval recorded before #269, with committed evidence in the folder, stays current', approvalContentGap(review, approvalIdentity(repo, folder, note)) === null, String(approvalContentGap(review, approvalIdentity(repo, folder, note))));
	writeFileSync(join(repo, folder, 'proof/retaken.png.txt'), 'new capture\n');
	check('…and a capture added after it does not make it stale', approvalContentGap(review, approvalIdentity(repo, folder, note)) === null);
	rmSync(repo, { recursive: true, force: true });
}

// A glob-like round folder's note temp is matched as a path: `r[1]`\u2019s stem must not hide the
// sibling `r1`\u2019s temp (a stem used as a glob would).
{
	const repo = mkdtempSync(join(tmpdir(), 'wf-note-stem-'));
	const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
	git('init', '-q', '-b', 'main');
	git('config', 'core.autocrlf', 'false');
	writeFileSync(join(repo, 'src.ts'), 'a\n');
	git('add', '-A');
	git('commit', '-q', '-m', 'base');
	const globFolder = 'bug-reports/r[1]';
	mkdirSync(join(repo, globFolder), { recursive: true });
	mkdirSync(join(repo, 'bug-reports/r1'), { recursive: true });
	const note = trackerNotePath(globFolder);
	writeFileSync(join(repo, `${globFolder}/JIRA.md.1234.ab12cd.tmp`), 'x\n');
	writeFileSync(join(repo, 'bug-reports/r1/JIRA.md.1234.ab12cd.tmp'), 'y\n');
	const withBoth = worktreeContentSha(repo, globFolder, note, 'approval');
	rmSync(join(repo, `${globFolder}/JIRA.md.1234.ab12cd.tmp`));
	const withoutOwn = worktreeContentSha(repo, globFolder, note, 'approval');
	check('a glob-like round folder\u2019s own note temp is hidden', withoutOwn === withBoth);
	rmSync(join(repo, 'bug-reports/r1/JIRA.md.1234.ab12cd.tmp'));
	check('\u2026but the sibling\u2019s same-shaped temp is source, not hidden by the stem as a glob', worktreeContentSha(repo, globFolder, note, 'approval') !== withBoth);
	rmSync(repo, { recursive: true, force: true });
}

// git 2.54 exits 1 on `add -A` with an `:(exclude)` pathspec naming a gitignored path (`.wf`, `*.log`):
// the identity must still compute, with ignored and excluded files out of the tree and a source file in.
{
	const { repo, git } = repoOf();
	writeFileSync(join(repo, '.gitignore'), '.wf/\n*.log\n');
	git('add', '-A');
	git('commit', '-q', '-m', 'ignore');
	mkdirSync(join(repo, '.wf'), { recursive: true });
	const note = trackerNotePath(folder);
	let before = '';
	try { before = worktreeContentSha(repo, folder, note, 'approval'); } catch (error) { check('the identity computes when excluded paths are gitignored', false, String(error).split('\n')[0]); }
	if (before) {
		writeFileSync(join(repo, '.wf/checks.log'), 'log\n');
		writeFileSync(join(repo, '.wf/state.json'), '{}\n');
		writeFileSync(join(repo, 'build.log'), 'ignored\n');
		check('ignored and excluded files stay out of the tree', worktreeContentSha(repo, folder, note, 'approval') === before);
		writeFileSync(join(repo, 'src.ts'), 'changed\n');
		check('\u2026while a source change still moves it', worktreeContentSha(repo, folder, note, 'approval') !== before);
	}
	rmSync(repo, { recursive: true, force: true });
}

// ── binding the verdict to the identities, in its own section ────────────────

const reviewText = (worktree: string, head: string) => `round: r\nbase: main\ncontent-sha: ${worktree}\nhead-sha: ${head}\n\nverdict: approved\n`;
const same = { worktree: 'tree:w', head: 'tree:h' };
check('an approval that names the current worktree and HEAD passes', approvalContentGap(reviewText('tree:w', 'tree:h'), same) === null);
check('a worktree change is refused, naming both', /working tree changed after T2 approved it/.test(approvalContentGap(reviewText('tree:w', 'tree:h'), { worktree: 'tree:x', head: 'tree:h' }) ?? ''));
check('a committed change a restored worktree hides is refused', /committed implementation changed after T2 approved it/.test(approvalContentGap(reviewText('tree:w', 'tree:h'), { worktree: 'tree:w', head: 'tree:e' }) ?? ''));
check('a review with no shas in its section (legacy) is refused rather than trusted', /no content-sha\/head-sha/.test(approvalContentGap('round: r\nverdict: approved\n', same) ?? ''));
check('a later verdict uses its own section\'s shas', approvalContentGap(`content-sha: tree:a\nhead-sha: tree:a\nverdict: approved\n\n## 2026-10-09\ncontent-sha: tree:w\nhead-sha: tree:h\nverdict: approved\n`, same) === null);
check('a verdict cannot borrow a later header\'s shas across a section boundary', approvalContentGap(`content-sha: tree:w\nhead-sha: tree:h\nverdict: approved\n\n## 2026-10-09\ncontent-sha: tree:z\nhead-sha: tree:z\n`, { worktree: 'tree:z', head: 'tree:z' })?.includes('changed after T2') === true);
check('approvalBinding pairs the verdict with its own section', JSON.stringify(approvalBinding(`content-sha: tree:w\nhead-sha: tree:h\nverdict: approved\n\n## 2026-10-09\ncontent-sha: tree:z\nhead-sha: tree:z\nverdict: pending (…)\n`)) === JSON.stringify({ verdict: 'approved', contentSha: 'tree:w', headSha: 'tree:h' }) && approvalBinding('no verdict\n').verdict === null);

check('deliver: T2 approved the current worktree and HEAD → eligible', t2Gap({ step: 'pr' }, reviewText('tree:w', 'tree:h'), same) === null);
check('deliver: the worktree moved → refused', t2Gap({ step: 'pr' }, reviewText('tree:w', 'tree:h'), { worktree: 'tree:x', head: 'tree:h' })?.includes('working tree changed') === true);
check('deliver: HEAD moved under a restored worktree → refused', t2Gap({ step: 'pr' }, reviewText('tree:w', 'tree:h'), { worktree: 'tree:w', head: 'tree:e' })?.includes('committed implementation changed') === true);
check('deliver: an approved review with no shas → refused', t2Gap({ step: 'pr' }, 'verdict: approved\n', same)?.includes('no content-sha/head-sha') === true);
check('deliver: a caller without an identity still gets the verdict-only arm', t2Gap({ step: 'pr' }, 'verdict: approved\n') === null);

const skel = renderSkeleton({ round: 'r', klass: 'A', base: 'main', contentSha: 'tree:w', headSha: 'tree:h', files: [] });
check('the review header names the worktree and HEAD the verdict binds to', lastField(skel, 'content-sha') === 'tree:w' && lastField(skel, 'head-sha') === 'tree:h', skel);
check('a T1 skeleton (no diff) carries no content-sha', lastField(renderSkeleton({ round: 'r', files: [] }), 'content-sha') === null);
check('a re-open needs a fresh header when either identity moved', needsFreshReviewHeader(null, 'tree:w', 'tree:h') && needsFreshReviewHeader({ contentSha: 'tree:w', headSha: 'tree:e' }, 'tree:w', 'tree:h') && needsFreshReviewHeader({ contentSha: 'tree:x', headSha: 'tree:h' }, 'tree:w', 'tree:h') && !needsFreshReviewHeader({ contentSha: 'tree:w', headSha: 'tree:h' }, 'tree:w', 'tree:h'));

check('a check line records the content when it has one and omits the field when not', JSON.parse(checkRunLine({ ts: 't', row: 1, rowCheck: 'x', tasks: [], result: 'green', content: 'tree:a' })).content === 'tree:a' && !('content' in JSON.parse(checkRunLine({ ts: 't', row: 1, rowCheck: 'x', tasks: [], result: 'green' }))));
check('an unreadable before/after snapshot is `unavailable`, not green and not silently unchanged', identityGap(undefined, 'tree:a') === 'unavailable' && identityGap('tree:a', undefined) === 'unavailable' && identityGap('tree:a', 'tree:b') === 'changed' && identityGap('tree:a', 'tree:a') === null);

// ── real CLI arms ────────────────────────────────────────────────────────────

// In-process (a worker thread, ~0.1 s) unless the arm needs a real process: NODE_OPTIONS (the fake-gh
// preload below) is read only at process start.
const runCli = (cwd: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}) => new Promise<{ status: number | null; out: string }>((resolve) => {
	const env: NodeJS.ProcessEnv = { ...process.env, CLAUDECODE: '1', ...extraEnv };
	for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
	if (!extraEnv.NODE_OPTIONS) {
		void wfAsync(args, { cwd, env }).then((r) => resolve({ status: r.status, out: r.stdout + r.stderr }));
		return;
	}
	const child = spawn(process.execPath, [join(WF_ROOT, 'wf.mjs'), ...args], { cwd, env });
	let out = '';
	child.stdout.on('data', (d) => { out += d; });
	child.stderr.on('data', (d) => { out += d; });
	child.on('close', (status) => resolve({ status, out }));
});
// The two `wf deliver` arms below reach the remote half, which with the real seams would shell out to
// the person's `gh` and read a production remote. A preload plugs seams.gh in the child before run.ts
// so the PR lookup answers [] (no PR) and nothing contacts GitHub; both arms stop before a merge. The
// file lives outside every fixture repo: an untracked file inside one would move the identity #106
// binds the approval to.
const FAKE_GH_DIR = mkdtempSync(join(tmpdir(), 'wf-fake-gh-'));
const fakeGhEnv = (name: string) => {
	const file = join(FAKE_GH_DIR, `${name}.mjs`);
	writeFileSync(file, `import { plug } from ${JSON.stringify(pathToFileURL(join(WF_ROOT, 'src', 'seams.ts')).href)};\nplug({ gh: () => ({ status: 0, stdout: '[]', stderr: '' }) });\n`);
	return { NODE_OPTIONS: `--import=${pathToFileURL(file).href}` };
};
// The stack `wf review` starts: an HTTP server on the branch's port answers its probe, so no servers start.
const withStack = async <T>(branch: string, fn: () => Promise<T>): Promise<T> => {
	const server = createServer((_req, res) => { res.writeHead(200); res.end('ok'); });
	await new Promise<void>((resolve) => server.listen(basePortForBranch(branch), resolve));
	try { return await fn(); } finally { server.close(); }
};
const cliRepo = (branch: string) => {
	const repo = mkdtempSync(join(tmpdir(), 'wf-cli-'));
	const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
	git('init', '-q', '-b', 'main');
	git('config', 'core.autocrlf', 'false');
	mkdirSync(join(repo, 'src'), { recursive: true });
	writeFileSync(join(repo, 'src/x.ts'), 'a\n');
	git('add', '-A');
	git('commit', '-q', '-m', 'base');
	git('checkout', '-q', '-b', branch);
	// The project's oracle guard reads origin/<baseBranch>; a round hands off only when it resolves.
	git('update-ref', 'refs/remotes/origin/dev', 'HEAD');
	mkdirSync(join(repo, folder, 'repro'), { recursive: true });
	writeFileSync(join(repo, folder, 'repro/run.spec.ts'), 'test\n');
	writeFileSync(join(repo, folder, 'TICKET.md'), '# 106 - ticket\n\n## Intent\n\n- "x": fix the thing\n\n## Notes\n- **T2 walk.** none — the review CLI fixture\n');
	writeFileSync(join(repo, folder, 'ASSESSMENT.md'), `# 106 - assessment\nVerdict: clean\n\nhead: ${git('rev-parse', 'HEAD').trim()}\n\n## Intent\n- "x": met: src/x.ts:1 - before: a - after: b\n`);
	mkdirSync(join(repo, '.wf'), { recursive: true });
	writeFileSync(join(repo, '.wf', 'state.json'), `${JSON.stringify({ wf_version: 3, round: '106', id: 'WF-106', folder, base: 'main', step: 'review', class: 'A' }, null, 2)}\n`);
	// These approval tests start after verification; the handoff gate is tested in next.selfcheck.ts.
	writeFileSync(join(repo, '.wf', 'checks.log'), `${JSON.stringify({ row: null, result: 'green', content: worktreeContentSha(repo, folder, null, 'row'), tasks: [] })}\n`);
	return { repo, git };
};
const approve = async (repo: string, branch: string) => {
	await runCli(repo, ['review', branch]);
	writeFileSync(join(repo, folder, 'REVIEW.md'), `${readFileSync(join(repo, folder, 'REVIEW.md'), 'utf8')}\nverdict: approved\n`);
};

// approve → change → refuse; unchanged → eligible; repro mutation refuses; a REVIEW-only change passes.
{
	const branch = 'feat/106';
	const { repo } = cliRepo(branch);
	const reviewFile = join(repo, folder, 'REVIEW.md');
	await withStack(branch, async () => {
		await runCli(repo, ['review', branch]);
		check('wf review opens and records the worktree and HEAD it is judging', readFileSync(reviewFile, 'utf8').includes('content-sha: tree:') && readFileSync(reviewFile, 'utf8').includes('head-sha: tree:'));
		writeFileSync(reviewFile, `${readFileSync(reviewFile, 'utf8')}\nverdict: approved\n`);
		const eligible = await runCli(repo, ['review', branch, '--done']);
		check('unchanged after approval → eligible', eligible.status === 0, eligible.out);
		writeFileSync(join(repo, 'src/x.ts'), 'b\n');
		const changed = await runCli(repo, ['review', branch, '--done']);
		check('a product change after approval → refused', changed.status === 2 && changed.out.includes('the working tree changed after T2 approved it'), changed.out);
		writeFileSync(join(repo, 'src/x.ts'), 'a\n');
		writeFileSync(join(repo, folder, 'repro/run.spec.ts'), 'test changed\n');
		const repro = await runCli(repo, ['review', branch, '--done']);
		check('a repro mutation after approval → refused', repro.status === 2 && repro.out.includes('the working tree changed after T2 approved it'), repro.out);
		writeFileSync(join(repo, folder, 'repro/run.spec.ts'), 'test\n');
		writeFileSync(reviewFile, `${readFileSync(reviewFile, 'utf8')}\ncomments:\nsrc/x.ts:1 — keep this\n`);
		const paperwork = await runCli(repo, ['review', branch, '--done']);
		check('a REVIEW.md-only change keeps the approval', paperwork.status === 0, paperwork.out);
	});
	rmSync(repo, { recursive: true, force: true });
}

// the HIGH hole: commit a change, restore the working tree — the approval must not pass.
{
	const branch = 'feat/106h';
	const { repo, git } = cliRepo(branch);
	await withStack(branch, async () => {
		await approve(repo, branch);
		const ok = await runCli(repo, ['review', branch, '--done']);
		check('the HIGH arm: approved and eligible first', ok.status === 0, ok.out);
		// Commit EVIL, then restore the working tree to the approved bytes.
		writeFileSync(join(repo, 'src/x.ts'), 'evil\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'fix(x): evil');
		writeFileSync(join(repo, 'src/x.ts'), 'a\n');
		const done = await runCli(repo, ['review', branch, '--done']);
		check('a committed change hidden by a restored worktree → refused', done.status === 2 && done.out.includes('the committed implementation changed after T2 approved it'), done.out);
		writeFileSync(join(repo, '.wf', 'state.json'), `${JSON.stringify({ wf_version: 3, round: '106', id: 'WF-106', folder, base: 'main', step: 'pr', class: 'A' }, null, 2)}\n`);
		const delivered = await runCli(repo, ['deliver']);
		check('deliver refuses it before any remote', delivered.status === 2 && delivered.out.includes('the committed implementation changed after T2 approved it') && !delivered.out.includes('git push'), delivered.out);
	});
	rmSync(repo, { recursive: true, force: true });
}

// A staged (index-only) product change is not committed or shipped: the round-folder commit is
// path-limited and the index is not what HEAD carries (N-2, #106/#109).
{
	const branch = 'feat/106s';
	const { repo, git } = cliRepo(branch);
	// A github.com origin deliver can pin, with git's transport rewritten to a path that is not a repo:
	// the round-folder commit, then the base fetch fails before any push (#108 reads origin before any
	// mutation, so an origin-less repo would be refused before that commit).
	execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git'], { encoding: 'utf8' });
	execFileSync('git', ['-C', repo, 'config', `url.${pathToFileURL(join(repo, 'nowhere.git')).href}.insteadOf`, 'https://github.com/o/r.git'], { encoding: 'utf8' });
	await withStack(branch, async () => {
		await approve(repo, branch);
		const ok = await runCli(repo, ['review', branch, '--done']);
		check('the staged arm: approved and eligible first', ok.status === 0, ok.out);
	});
	// Stage EVIL, restore the working tree to the approved bytes: the index differs, the worktree is HEAD.
	writeFileSync(join(repo, 'src/x.ts'), 'evil\n');
	git('add', 'src/x.ts');
	writeFileSync(join(repo, 'src/x.ts'), 'a\n');
	const delivered = await runCli(repo, ['deliver'], fakeGhEnv('staged'));
	check('a staged (index-only) product change never reaches the remote', delivered.status !== 0 && !delivered.out.includes('FAILED: gh'), delivered.out);
	const committed = execFileSync('git', ['-C', repo, 'show', 'HEAD:src/x.ts'], { encoding: 'utf8' });
	check('the staged product was not committed (no round-folder commit swept it)', committed === 'a\n', `${delivered.out}\nHEAD:src/x.ts = ${JSON.stringify(committed)}`);
	rmSync(repo, { recursive: true, force: true });
}

// deliver refuses a stale approval before it touches a remote.
{
	const branch = 'feat/106d';
	const { repo } = cliRepo(branch);
	execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://127.0.0.1:1/nope.git'], { encoding: 'utf8' });
	await withStack(branch, async () => {
		await approve(repo, branch);
	});
	const approved = await runCli(repo, ['review', branch, '--done']);
	check('the stale-deliver arm: approved and eligible first', approved.status === 0, approved.out);
	writeFileSync(join(repo, 'src/x.ts'), 'b\n');
	const stale = await runCli(repo, ['deliver']);
	check('deliver refuses a stale approval before any remote contact', stale.status === 2 && stale.out.includes('the working tree changed after T2 approved it') && !stale.out.includes('git push') && !stale.out.includes('FAILED: gh'), stale.out);
	// A review from before the field is refused rather than trusted.
	writeFileSync(join(repo, folder, 'REVIEW.md'), 'round: 106\nbase: main\nverdict: approved\n');
	const legacy = await runCli(repo, ['deliver']);
	check('deliver refuses an approval with no shas', legacy.status === 2 && legacy.out.includes('no content-sha/head-sha'), legacy.out);
	rmSync(repo, { recursive: true, force: true });
}

// a round folder that looks like a glob must not drop its sibling from the identity.
{
	const repo = mkdtempSync(join(tmpdir(), 'wf-glob-'));
	const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
	git('init', '-q', '-b', 'main');
	git('config', 'core.autocrlf', 'false');
	writeFileSync(join(repo, 'src.ts'), 'a\n');
	mkdirSync(join(repo, 'bug-reports/r1'), { recursive: true });
	writeFileSync(join(repo, 'bug-reports/r1/PLAN.md'), 'sibling\n');
	git('add', '-A');
	git('commit', '-q', '-m', 'base');
	const globFolder = 'bug-reports/r[1]';
	mkdirSync(join(repo, globFolder), { recursive: true });
	writeFileSync(join(repo, globFolder, 'PLAN.md'), 'plan\n');
	// The row scope excludes the whole round folder; its pathspec must be literal, or `r[1]` globs
	// the sibling `r1` out of the identity.
	const before = worktreeContentSha(repo, globFolder, null, 'row');
	writeFileSync(join(repo, 'bug-reports/r1/PLAN.md'), 'sibling changed\n');
	check('a glob-like round folder does not drop its sibling from the identity', worktreeContentSha(repo, globFolder, null, 'row') !== before);
	rmSync(repo, { recursive: true, force: true });
}

// re-opening review after a committed change records the new content and does not reuse the verdict.
{
	const branch = 'feat/106re';
	const { repo, git } = cliRepo(branch);
	const reviewFile = join(repo, folder, 'REVIEW.md');
	await withStack(branch, async () => {
		await approve(repo, branch);
		const first = await runCli(repo, ['review', branch, '--done']);
		check('re-open arm: the first approval is eligible', first.status === 0, first.out);
		writeFileSync(join(repo, 'src/x.ts'), 'b\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'fix(x): two');
		// A repaired implementation must be checked and assessed again before reopening T2.
		writeFileSync(join(repo, '.wf/checks.log'), `${JSON.stringify({ row: null, result: 'green', content: worktreeContentSha(repo, folder, null, 'row'), tasks: [] })}\n`);
		writeFileSync(join(repo, folder, 'ASSESSMENT.md'), `# 106\nVerdict: clean\nhead: ${git('rev-parse', 'HEAD').trim()}\n## Intent\n- "x": met: src/x.ts:1 · before: a · after: b\n`);
		const reopened = await runCli(repo, ['review', branch]);
		check('re-opening after a committed change records the new content', reopened.status === 0 && readFileSync(reviewFile, 'utf8').split('head-sha: ').at(-1)!.startsWith('tree:'), reopened.out);
		const staleAgain = await runCli(repo, ['review', branch, '--done']);
		check('a reopened review awaits a fresh verdict, not the old approval', staleAgain.status === 2 && staleAgain.out.includes('no verdict yet'), staleAgain.out);
		writeFileSync(reviewFile, `${readFileSync(reviewFile, 'utf8')}\nverdict: approved\n`);
		const again = await runCli(repo, ['review', branch, '--done']);
		check('a fresh verdict on the changed content is eligible', again.status === 0, again.out);
	});
	rmSync(repo, { recursive: true, force: true });
}

// uncommitted product is refused at review opening: the review screen shows the committed branch.
{
	const branch = 'feat/106u';
	const { repo } = cliRepo(branch);
	writeFileSync(join(repo, 'src/x.ts'), 'uncommitted\n');
	await withStack(branch, async () => {
		const opened = await runCli(repo, ['review', branch]);
		check('uncommitted product is refused at review opening', opened.status === 2 && opened.out.includes('changed but not committed'), opened.out);
	});
	rmSync(repo, { recursive: true, force: true });
}

// a push hook that mutates after approval cannot keep the approval and reach a merge.
{
	const branch = 'feat/106hk';
	const { repo } = cliRepo(branch);
	const bare = mkdtempSync(join(tmpdir(), 'wf-bare-'));
	execFileSync('git', ['init', '-q', '--bare', bare], { encoding: 'utf8' });
	// A github.com origin deliver can pin, with git's transport rewritten to the local bare repo (#108):
	// the trusted local remap keeps working, and the real push runs the hook below.
	execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git'], { encoding: 'utf8' });
	execFileSync('git', ['-C', repo, 'config', `url.${pathToFileURL(bare).href}.insteadOf`, 'https://github.com/o/r.git'], { encoding: 'utf8' });
	// The PR base is on origin, as GitHub requires: deliver fetches it to refuse a stale branch (base-freshness.ts).
	execFileSync('git', ['-C', repo, 'push', '-q', 'origin', 'main'], { encoding: 'utf8' });
	writeFileSync(join(repo, folder, 'PLAN.md'), '# plan\n\n## Commits\n\n| # | message | files | check |\n|---|---|---|---|\n| 1 | fix(x): one | src/x.ts | — |\n');
	// The round is docs-only for `wf check` (no product change in the diff), so deliver reaches the push;
	// the hook below mutates a product file after the approval, which the approval recheck must catch.
	await withStack(branch, async () => {
		await approve(repo, branch);
	});
	writeFileSync(join(repo, '.wf', 'state.json'), `${JSON.stringify({ wf_version: 3, round: '106', id: 'WF-106', folder, base: 'main', step: 'pr', class: 'A' }, null, 2)}\n`);
	const hook = join(repo, '.git', 'hooks', 'pre-push');
	mkdirSync(join(repo, '.git', 'hooks'), { recursive: true });
	writeFileSync(hook, '#!/bin/sh\necho h >> src/x.ts\n');
	try { chmodSync(hook, 0o755); } catch { /* Windows: git-for-windows runs the hook without the bit */ }
	const delivered = await runCli(repo, ['deliver'], fakeGhEnv('hook'));
	check('a push hook that mutates after approval is refused before the PR/merge', delivered.status === 2 && delivered.out.includes('the push hook changed the implementation T2 approved') && !delivered.out.includes('FAILED: gh'), delivered.out);
	rmSync(repo, { recursive: true, force: true });
	rmSync(bare, { recursive: true, force: true });
}

// ── a checkpoint review (review.ts) ─────────────────────────────────────────
// A checkpoint is a person-chosen review of a named diff, appended to CHECKPOINT-REVIEW.md and bound
// `scope: checkpoint`. Approving or requesting changes both return the round to build — never pr; a
// checkpoint verdict copied into REVIEW.md cannot approve delivery. Driven through the public CLI on a
// real repo, as the single-round arms above are.
const checkpointAgreement = `# 9 — checkpoint

## Intent

- "x": fix the thing
`;
const checkpointRepo = (branch: string) => {
	const repo = mkdtempSync(join(tmpdir(), 'wf-checkpoint-'));
	const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
	git('init', '-q', '-b', 'main');
	git('config', 'core.autocrlf', 'false');
	mkdirSync(join(repo, 'src'), { recursive: true });
	writeFileSync(join(repo, 'src/x.ts'), 'a\n');
	git('add', '-A');
	git('commit', '-q', '-m', 'base');
	git('checkout', '-q', '-b', branch);
	mkdirSync(join(repo, folder), { recursive: true });
	writeFileSync(join(repo, folder, 'TICKET.md'), checkpointAgreement);
	writeFileSync(join(repo, 'src/x.ts'), 'b\n');
	git('add', '-A');
	git('commit', '-q', '-m', 'fix(x): one');
	mkdirSync(join(repo, '.wf'), { recursive: true });
	writeFileSync(join(repo, '.wf', 'state.json'), `${JSON.stringify({ wf_version: 3, round: '9', id: '9', folder, base: 'main', step: 'build', class: 'A' }, null, 2)}\n`);
	return { repo };
};
const checkpointFile = (repo: string) => join(repo, folder, 'CHECKPOINT-REVIEW.md');
const stateOf = (repo: string) => JSON.parse(readFileSync(join(repo, '.wf', 'state.json'), 'utf8')) as { step?: string; waiting_on?: string | null };
const checkpointDone = async (repo: string, branch: string, verdict: string, edit: (text: string) => string = (t) => t) => {
	const opened = await runCli(repo, ['review', branch, '--checkpoint']);
	const file = checkpointFile(repo);
	if (!existsSync(file)) return { status: opened.status, out: `review wrote no ${file}\n${opened.out}` };
	writeFileSync(file, `${edit(readFileSync(file, 'utf8'))}\nverdict: ${verdict}\n`);
	return runCli(repo, ['review', branch, '--checkpoint', '--done']);
};

// An approved checkpoint returns the round to build; it never delivers.
{
	const branch = 'feat/checkpoint-ok';
	const { repo } = checkpointRepo(branch);
	await withStack(branch, async () => {
		const done = await checkpointDone(repo, branch, 'approved');
		const state = stateOf(repo);
		check('approving a checkpoint returns to build', done.status === 0 && state.step === 'build' && state.waiting_on === null, `${done.out}\n${JSON.stringify(state)}`);
		check('the checkpoint header is scoped checkpoint', readFileSync(checkpointFile(repo), 'utf8').includes('scope: checkpoint'));
	});
	rmSync(repo, { recursive: true, force: true });
}
// changes-requested also returns to build (never pr).
{
	const branch = 'feat/checkpoint-cr';
	const { repo } = checkpointRepo(branch);
	await withStack(branch, async () => {
		const back = await checkpointDone(repo, branch, 'changes-requested');
		const state = stateOf(repo);
		check('changes-requested also returns to build', back.status === 0 && state.step === 'build', `${back.out}\n${JSON.stringify(state)}`);
	});
	rmSync(repo, { recursive: true, force: true });
}
// A product change after the checkpoint's approval makes it stale.
{
	const branch = 'feat/checkpoint-stale';
	const { repo } = checkpointRepo(branch);
	await withStack(branch, async () => {
		const opened = await runCli(repo, ['review', branch, '--checkpoint']);
		const file = checkpointFile(repo);
		writeFileSync(file, `${readFileSync(file, 'utf8')}\nverdict: approved\n`);
		writeFileSync(join(repo, 'src/x.ts'), 'evil\n');
		const stale = await runCli(repo, ['review', branch, '--checkpoint', '--done']);
		check('a product change after a checkpoint approval is refused', stale.status === 2 && stale.out.includes('working tree changed after T2 approved it'), stale.out);
		check('the checkpoint review opened its own file', opened.status === 0 && existsSync(file), opened.out);
	});
	rmSync(repo, { recursive: true, force: true });
}
// A checkpoint verdict copied into REVIEW.md still carries scope: checkpoint; delivery refuses it.
{
	const branch = 'feat/checkpoint-copy';
	const { repo } = checkpointRepo(branch);
	await withStack(branch, async () => {
		const done = await checkpointDone(repo, branch, 'approved');
		// Copy the checkpoint's verdict section into REVIEW.md, as a by-hand paste would.
		writeFileSync(join(repo, folder, 'REVIEW.md'), readFileSync(checkpointFile(repo), 'utf8'));
		const copied = await runCli(repo, ['review', branch, '--done']);
		check('a copied checkpoint verdict cannot approve delivery', done.status === 0 && copied.status === 2 && copied.out.includes('only the final review'), copied.out);
	});
	rmSync(repo, { recursive: true, force: true });
}

// A repository whose file list is over Node's default 1 MiB spawn buffer (JewelryX: 1.68 MB,
// 2026-11-19): listing the index for wf's own temps ran out of buffer (spawnSync git ENOBUFS), and
// every wf review, check and deliver failed. The commit is built by plumbing: no files on disk.
{
	const repo = mkdtempSync(join(tmpdir(), 'wf-big-index-'));
	const g = (args: string[], input?: string) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', input, maxBuffer: 1024 * 1024 * 1024 });
	g(['init', '-q']);
	const blob = g(['hash-object', '-w', '--stdin'], 'x\n').trim();
	const dir = 'd'.repeat(80);
	g(['update-index', '--index-info'], Array.from({ length: 15_000 }, (_, i) => `100644 ${blob}\t${dir}/${String(i).padStart(6, '0')}.txt\n`).join(''));
	const tree = g(['write-tree']).trim();
	const commit = g(['-c', 'user.name=wf', '-c', 'user.email=wf@selfcheck', 'commit-tree', tree, '-m', 'big'], '').trim();
	g(['update-ref', 'HEAD', commit]);
	let identity = '';
	try { identity = headContentSha(repo, null, null, 'approval'); } catch (e) { identity = String((e as Error).message); }
	check('a file list over 1 MiB still gives an identity', identity === `tree:${tree}`, identity.slice(0, 200));
	rmSync(repo, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall arms green');
process.exit(failures ? 1 : 0);
