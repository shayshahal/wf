// records.selfcheck.ts — node records.selfcheck.ts → exit 0 when green.
// A project's round records in their own repository, mounted at the rounds folder (records.ts), against
// real git: a local bare records remote reached through a GitHub url (url.<path>.insteadOf, as
// deliver-recovery.selfcheck.ts does for origin), a product repository and its worktrees. Nothing here
// contacts GitHub. The fixture project names its records repository with recordsForCheck; the real
// project's stays null, and the in-repository checks elsewhere run with it null.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { approvalIdentity, trackerNotePath } from '../gates/content-identity.ts';
import { foreignApprovalGap } from '../gates/foreign-paperwork.ts';
import { findExistingRounds } from '../worktrees/new.ts';
import { keepRoundPaperwork, recordsUnpublishedGap } from '../worktrees/reap.ts';
import { changedFiles } from '../gates/check.ts';
import { earlierFolders, foreignRecordsCheckout, isRecordsAside, repositoryKey, someNames, foreignMountChanges, graftRecord, isMounted, mountDir, mountRecords, publishRecord, recordsClonePath, recordsForCheck, recordTree, refreshRecords, showEarlier, slugOf, tracksRounds, unmountRecords, unpublishedRecords } from './records.ts';

const ROOT = mkdtempSync(join(tmpdir(), 'wf-records-'));
for (const key of Object.keys(process.env)) if (key.startsWith('GIT_') || key.startsWith('T3_') || key.startsWith('T3CODE_')) delete process.env[key];
process.env.GIT_CONFIG_GLOBAL = join(ROOT, 'gitconfig');
process.env.GIT_CONFIG_SYSTEM = process.env.GIT_CONFIG_GLOBAL;
const REMOTE = join(ROOT, 'records.git');
const URL_ = 'https://github.com/o/memory.git';
writeFileSync(process.env.GIT_CONFIG_GLOBAL, `[user]\n\tname = wf\n\temail = wf@selfcheck\n[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n[url "${pathToFileURL(REMOTE).href}"]\n\tinsteadOf = ${URL_}\n`);
recordsForCheck({ repo: 'github.com/o/memory', branch: 'main' });

let failures = 0;
const check = (name: string, ok: unknown, detail = '') => {
	console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${ok ? '' : ` — ${detail}`}`);
	if (!ok) failures++;
};
const git = (cwd: string, ...args: string[]) => {
	const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
	if (r.status !== 0) throw new Error(`git ${args.join(' ')} in ${cwd}: ${r.stderr}`);
	return r.stdout.trim();
};
const write = (path: string, text: string) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); };
const mainCount = () => Number(git(REMOTE, 'rev-list', '--count', 'main'));

try {
	// The records remote: one earlier round on main.
	git(ROOT, 'init', '-q', '--bare', REMOTE);
	const seed = join(ROOT, 'seed');
	git(ROOT, 'init', '-q', '-b', 'main', seed);
	write(join(seed, 'fix-old', 'AGREEMENT.md'), '# old\n\n## Decisions\n- keep the old rule\n');
	git(seed, 'add', '-A');
	git(seed, 'commit', '-qm', 'old round');
	git(seed, 'push', '-q', REMOTE, 'main');

	// The product: dev without a rounds folder (cut over), and a round's worktree on fix/x.
	const product = join(ROOT, 'product');
	git(ROOT, 'init', '-q', '-b', 'dev', product);
	write(join(product, 'README.md'), 'product\n');
	git(product, 'add', '-A');
	git(product, 'commit', '-qm', 'base');
	git(product, 'update-ref', 'refs/remotes/origin/dev', 'HEAD');
	const wt = join(ROOT, 'wt');
	git(product, 'worktree', 'add', '-q', '-b', 'fix/x', wt);
	const FOLDER = 'bug-reports/fix-x';
	const NOTE = trackerNotePath(FOLDER);

	check('slugOf: a folder under the rounds folder is its records path; anything else is not', slugOf(FOLDER) === 'fix-x' && slugOf('docs/x') === null && slugOf('bug-reports') === null);
	check('tracksRounds: a cut-over base carries no rounds folder', tracksRounds(product, 'dev').length === 0);

	// ── mount ──
	const mounted = mountRecords(wt);
	check('mountRecords clones the records repository into the common git dir and mounts it', mounted.kind === 'mounted' && existsSync(join(recordsClonePath(wt), 'HEAD')) && isMounted(wt), JSON.stringify(mounted));
	check('…as a real directory: a worktree of the records clone, detached at origin/main', existsSync(join(mountDir(wt), 'fix-old', 'AGREEMENT.md')) && git(mountDir(wt), 'rev-parse', 'HEAD') === git(REMOTE, 'rev-parse', 'main') && git(mountDir(wt), 'branch', '--show-current') === '');
	check('…and the product sees no change (the rounds folder is excluded)', git(wt, 'status', '--porcelain') === '');
	check('a second mount is a refresh, not a second worktree', mountRecords(wt).kind === 'refreshed');
	check('earlier rounds come from the records clone', earlierFolders(product).includes('fix-old') && (showEarlier(product, 'bug-reports/fix-old/AGREEMENT.md') ?? '').includes('keep the old rule'));
	process.chdir(product);
	check('findExistingRounds reads the round folders from the records repository', findExistingRounds(['old'], 'origin/dev').includes('bug-reports/fix-old'));

	// ── the record and the approval identity ──
	write(join(wt, FOLDER, 'TICKET.md'), '# JX-1 — x\n');
	write(join(wt, FOLDER, 'AGREEMENT.md'), '# agreement\n');
	write(join(wt, FOLDER, 'repro', 'x.spec.ts'), 'test\n');
	write(join(wt, FOLDER, 'REVIEW.md'), 'verdict: approved\n');
	write(join(wt, FOLDER, 'JIRA.md'), '## JX-1\n');
	write(join(wt, FOLDER, 'proof', 'after-1.png'), 'png');
	write(join(wt, FOLDER, 'run.log'), 'log\n');
	const EXCLUDE = ['REVIEW.md', 'CHECKPOINT-REVIEW.md', 'JIRA.md'];
	const local = recordTree(wt, FOLDER, EXCLUDE, 'worktree');
	check('the record tree is the record files only (no REVIEW.md, tracker note or evidence)', !!local && git(mountDir(wt), 'ls-tree', '-r', '--name-only', local!).split('\n').sort().join(',') === 'AGREEMENT.md,TICKET.md,repro/x.spec.ts', local ? git(mountDir(wt), 'ls-tree', '-r', '--name-only', local) : 'none');
	check('…and HEAD has none of it before deliver', recordTree(wt, FOLDER, EXCLUDE, 'head') === null);
	check('the mount carries nothing outside the round\'s folder', foreignMountChanges(wt, FOLDER) === null);

	// The same bytes inside the product (today's layout, no records repository) give the same identity.
	const inTree = join(ROOT, 'in-tree');
	git(ROOT, 'init', '-q', '-b', 'dev', inTree);
	write(join(inTree, 'README.md'), 'product\n');
	git(inTree, 'add', '-A');
	git(inTree, 'commit', '-qm', 'base');
	for (const f of ['TICKET.md', 'AGREEMENT.md', 'repro/x.spec.ts', 'REVIEW.md', 'JIRA.md', 'proof/after-1.png', 'run.log']) write(join(inTree, FOLDER, f), readFileSync(join(wt, FOLDER, f), 'utf8'));
	const mountedId = approvalIdentity(wt, FOLDER, NOTE);
	const inTreeId = approvalIdentity(inTree, FOLDER, NOTE, null);
	check('the composite identity (product + mounted record) equals the in-repository identity of the same bytes', mountedId.worktree === inTreeId.worktree, `${mountedId.worktree} vs ${inTreeId.worktree}`);
	const productOnly = approvalIdentity(wt, FOLDER, NOTE, null);
	check('…and HEAD\'s side is the product alone before the record is committed', mountedId.head === inTreeId.head && productOnly.head === mountedId.head);

	write(join(mountDir(wt), 'fix-old', 'AGREEMENT.md'), '# old, edited by another round\n');
	check('an edit to another round\'s folder in the mount does not move this round\'s identity', approvalIdentity(wt, FOLDER, NOTE).worktree === mountedId.worktree);
	check('…but deliver refuses it as outside the round\'s folder', (foreignMountChanges(wt, FOLDER) ?? '').includes('bug-reports/fix-old/AGREEMENT.md'), String(foreignMountChanges(wt, FOLDER)) + git(mountDir(wt), 'status', '--porcelain'));
	git(mountDir(wt), 'checkout', '--', 'fix-old/AGREEMENT.md');
	write(join(wt, FOLDER, 'proof', 'after-2.png'), 'png2');
	write(join(wt, FOLDER, 'REVIEW.md'), 'verdict: approved\nnote\n');
	check('evidence and REVIEW.md do not move it', approvalIdentity(wt, FOLDER, NOTE).worktree === mountedId.worktree);
	write(join(wt, FOLDER, 'AGREEMENT.md'), '# agreement, changed\n');
	check('a change to the record moves it', approvalIdentity(wt, FOLDER, NOTE).worktree !== mountedId.worktree);
	write(join(wt, FOLDER, 'AGREEMENT.md'), '# agreement\n');

	// Another round's approval record in the mount is refused (the mount's worktrees share a stash stack).
	write(join(mountDir(wt), 'fix-old', 'REVIEW.md'), 'verdict: approved (another round)\n');
	check('foreignApprovalGap refuses another round\'s REVIEW.md in the mount', (foreignApprovalGap(wt, FOLDER, 'dev') ?? '').includes('bug-reports/fix-old/REVIEW.md'));
	spawnSync(process.execPath, ['-e', `require('fs').rmSync(${JSON.stringify(join(mountDir(wt), 'fix-old', 'REVIEW.md'))})`]);

	// ── publish ──
	const before = mainCount();
	const first = publishRecord({ toplevel: wt, folder: FOLDER, exclude: EXCLUDE, subject: 'JX-1: round record fix-x', trailers: ['Product: o/product', 'Product-Branch: fix/x'] });
	check('publishRecord commits the record in the mount and pushes it onto main', first.kind === 'published' && first.landed === 'now' && mainCount() === before + 1 && git(REMOTE, 'rev-parse', 'main') === (first.kind === 'published' ? first.sha : ''), JSON.stringify(first));
	check('…the record files only, with the product trailers', git(REMOTE, 'ls-tree', '-r', '--name-only', 'main', '--', 'fix-x').split('\n').sort().join(',') === 'fix-x/AGREEMENT.md,fix-x/TICKET.md,fix-x/repro/x.spec.ts' && git(REMOTE, 'log', '-1', '--format=%B', 'main').includes('Product-Branch: fix/x'));
	const second = publishRecord({ toplevel: wt, folder: FOLDER, exclude: EXCLUDE, subject: 'x', trailers: [] });
	check('a repeat finds it landed: no second commit, the same sha', second.kind === 'published' && second.landed === 'earlier' && first.kind === 'published' && second.sha === first.sha && mainCount() === before + 1, JSON.stringify(second));
	check('after publishing, the head side carries the record: the identity is the approved worktree\'s', approvalIdentity(wt, FOLDER, NOTE).head === approvalIdentity(wt, FOLDER, NOTE).worktree);
	check('the published record leaves nothing unpublished', unpublishedRecords(wt).length === 0 && recordsUnpublishedGap(wt) === null);

	// A records commit made, the push never run (the process died between them): the next run pushes it.
	write(join(wt, FOLDER, 'AGREEMENT.md'), '# agreement v2\n');
	git(mountDir(wt), 'add', '--', 'fix-x/AGREEMENT.md');
	git(mountDir(wt), 'commit', '-qm', 'JX-1: round record fix-x');
	check('an unpushed record commit is reported, and reap refuses to remove it', unpublishedRecords(wt).length === 1 && (recordsUnpublishedGap(wt) ?? '').includes('record commit'));
	const n = mainCount();
	const resumed = publishRecord({ toplevel: wt, folder: FOLDER, exclude: EXCLUDE, subject: 'x', trailers: [] });
	check('the next run pushes that commit and makes none of its own', resumed.kind === 'published' && resumed.landed === 'now' && mainCount() === n + 1 && git(REMOTE, 'log', '-1', '--format=%s', 'main') === 'JX-1: round record fix-x', JSON.stringify(resumed));

	// Two rounds publishing at once: the other lands between this one's fetch and its push.
	const wt2 = join(ROOT, 'wt2');
	git(product, 'worktree', 'add', '-q', '-b', 'fix/y', wt2);
	check('a second round gets its own mount', mountRecords(wt2).kind === 'mounted' && isMounted(wt2));
	write(join(wt2, 'bug-reports/fix-y', 'TICKET.md'), '# y\n');
	write(join(wt, FOLDER, 'AGREEMENT.md'), '# agreement v3\n');
	const hook = join(recordsClonePath(wt), 'hooks', 'pre-push');
	const marker = join(ROOT, 'raced');
	const racer = join(ROOT, 'racer');
	git(ROOT, 'clone', '-q', REMOTE, racer);
	write(hook, `#!/bin/sh\nunset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX GIT_QUARANTINE_PATH\nif [ ! -f '${marker.replace(/\\/g, '/')}' ]; then\n  touch '${marker.replace(/\\/g, '/')}'\n  cd '${racer.replace(/\\/g, '/')}' && git pull -q && mkdir -p fix-z && echo z > fix-z/TICKET.md && git add -A && git commit -qm race && git push -q origin HEAD:main\nfi\nexit 0\n`);
	spawnSync('chmod', ['+x', hook]);
	const raced = publishRecord({ toplevel: wt, folder: FOLDER, exclude: EXCLUDE, subject: 'JX-1: round record fix-x', trailers: [] });
	check('a push that loses the race is rebased and pushed again', raced.kind === 'published' && raced.landed === 'now' && existsSync(marker) && git(REMOTE, 'log', '--format=%s', '-2', 'main').split('\n').join(',') === 'JX-1: round record fix-x,race', JSON.stringify(raced) + existsSync(marker) + git(REMOTE, 'log', '--format=%s', '-3', 'main'));
	writeFileSync(hook, '#!/bin/sh\nexit 0\n');
	const y = publishRecord({ toplevel: wt2, folder: 'bug-reports/fix-y', exclude: EXCLUDE, subject: 'JX-2: round record fix-y', trailers: [] });
	check('the other round publishes onto the moved main', y.kind === 'published' && git(REMOTE, 'ls-tree', '--name-only', 'main').split('\n').includes('fix-y'), JSON.stringify(y));

	// A remote that cannot be reached: refused before anything is committed.
	write(join(wt, FOLDER, 'AGREEMENT.md'), '# agreement v4\n');
	const head = git(mountDir(wt), 'rev-parse', 'HEAD');
	renameSync(REMOTE, `${REMOTE}.away`);
	const offline = publishRecord({ toplevel: wt, folder: FOLDER, exclude: EXCLUDE, subject: 'x', trailers: [] });
	renameSync(`${REMOTE}.away`, REMOTE);
	check('an unreachable records remote is refused, and nothing is committed', offline.kind === 'refused' && /could not fetch/.test(offline.why) && git(mountDir(wt), 'rev-parse', 'HEAD') === head, JSON.stringify(offline));
	write(join(wt, FOLDER, 'AGREEMENT.md'), '# agreement v3\n');

	// ── refresh ──
	const refreshed = refreshRecords(wt, { force: true });
	check('refresh brings in rounds published since the mount was made', refreshed.kind === 'refreshed' && existsSync(join(mountDir(wt), 'fix-y', 'TICKET.md')) && existsSync(join(mountDir(wt), 'fix-z', 'TICKET.md')), JSON.stringify(refreshed) + git(mountDir(wt), 'log', '--oneline', '-3') + ' | ' + git(mountDir(wt), 'ls-tree', '--name-only', 'HEAD'));
	const wt3 = join(ROOT, 'wt3');
	git(product, 'worktree', 'add', '-q', '-b', 'fix/w', wt3);
	mountRecords(wt3);
	write(join(mountDir(wt3), 'fix-old', 'AGREEMENT.md'), 'tracked change\n');
	write(join(wt2, 'bug-reports/fix-y', 'TICKET.md'), '# y v2\n');
	publishRecord({ toplevel: wt2, folder: 'bug-reports/fix-y', exclude: EXCLUDE, subject: 'JX-2: y v2', trailers: [] });
	const skipped = refreshRecords(wt3, { force: true });
	check('a mount with tracked changes is not moved, and says so', skipped.kind === 'refreshed' && skipped.lines.some((l) => l.includes('tracked changes')) && readFileSync(join(mountDir(wt3), 'fix-y', 'TICKET.md'), 'utf8') === '# y\n', JSON.stringify(skipped));

	// ── reap ──
	const cache = join(ROOT, 'cache');
	const kept = keepRoundPaperwork(wt, 'fix-x', FOLDER, cache);
	check('reap keeps the mount\'s uncommitted files (paperwork, evidence) under their product paths', ['REVIEW.md', 'JIRA.md', 'proof/after-1.png', 'run.log'].every((f) => kept.files.includes(`${FOLDER}/${f}`) && existsSync(join(cache, 'fix-x', FOLDER, f))), kept.files.join(', '));
	check('…and names the committed record as in git', (kept.committed ?? []).includes(`${FOLDER}/TICKET.md`), JSON.stringify(kept.committed));
	const said = unmountRecords(wt);
	check('unmount removes the mount and its registration', !isMounted(wt) && !existsSync(mountDir(wt)) && !git(recordsClonePath(wt), 'worktree', 'list').includes('/wt/bug-reports') && (said ?? '').includes('unmounted'), `${said} ${git(recordsClonePath(wt), 'worktree', 'list')}`);

	// ── taking in a plain folder; refusing a checkout that still tracks the rounds folder ──
	const wt4 = join(ROOT, 'wt4');
	git(product, 'worktree', 'add', '-q', '-b', 'fix/p', wt4);
	write(join(wt4, 'bug-reports', 'fix-p', 'TICKET.md'), '# p\n');
	write(join(wt4, 'bug-reports', 'fix-old', 'stray.txt'), 'stray\n');
	const adopted = mountRecords(wt4);
	check('a plain rounds folder is taken into the mount; what the records repository already has is kept aside and said', adopted.kind === 'mounted' && isMounted(wt4) && readFileSync(join(wt4, 'bug-reports', 'fix-p', 'TICKET.md'), 'utf8') === '# p\n' && adopted.lines.some((l) => l.includes('kept aside') && l.includes('fix-old')), JSON.stringify(adopted));
	// Live smoke of #275 (2026-12-08): the folder set aside is never the round's change, and the line is short.
	check('git ignores the folder set aside, so the handoff does not ask to commit it', !git(wt4, 'status', '--porcelain', '--untracked-files=all').includes('wf-aside'), git(wt4, 'status', '--porcelain', '--untracked-files=all'));
	check('changedFiles leaves out a folder set aside, even one git would show', isRecordsAside('.bug-reports-wf-aside-abc/fix-old/stray.txt') && !isRecordsAside('src/bug-reports-wf-aside.ts') && !changedFiles(wt4).some((f) => f.includes('wf-aside')), JSON.stringify(changedFiles(wt4)));
	check('a long list of names is cut to the first few and a count', someNames(Array.from({ length: 300 }, (_, i) => `r${i}`)) === 'r0, r1, r2, r3, r4 and 295 more' && someNames(['a', 'b']) === 'a, b');
	check('the kept-aside line says how many, not every name', adopted.kind === 'mounted' && adopted.lines.some((l) => /kept aside in .* \(git ignores it\): 1 entry the records repository already has, fix-old$/.test(l)), JSON.stringify(adopted));
	check('repository keys compare https, ssh and scp forms', repositoryKey('https://github.com/O/Memory.git') === 'github.com/o/memory' && repositoryKey('git@github.com:o/memory.git') === 'github.com/o/memory' && repositoryKey('ssh://git@github.com/o/memory') === 'github.com/o/memory' && repositoryKey('github.com/o/memory') === 'github.com/o/memory' && repositoryKey('https://github.com/o/other.git') !== 'github.com/o/memory');

	// A checkout of the records repository a host made (T3 makes one per thread when the project folder holds
	// its own clone of it): left in place and refused with the cause, never set aside.
	const projectClone = join(ROOT, 'project-clone');
	git(ROOT, 'clone', '-q', URL_, projectClone);
	const wt6 = join(ROOT, 'wt6');
	git(product, 'worktree', 'add', '-q', '-b', 'fix/host', wt6);
	git(projectClone, 'worktree', 'add', '-q', '-b', 't3/thread', join(wt6, 'bug-reports'));
	const foreign = mountRecords(wt6);
	check('a host\'s checkout of the records repository is refused, with the cause and the fix', foreign.kind === 'refused' && foreign.why.includes('a checkout of github.com/o/memory that wf did not make') && foreign.why.includes('"ignoreRepositories": ["bug-reports"]') && foreign.why.includes('start the round in a new thread'), JSON.stringify(foreign));
	check('…and left where it is', !isMounted(wt6) && git(join(wt6, 'bug-reports'), 'branch', '--show-current') === 't3/thread' && !readdirSync(wt6).some((n) => n.includes('wf-aside')), readdirSync(wt6).join(','));
	check('a clone of another repository there is set aside as before', foreignRecordsCheckout(join(wt4, 'bug-reports'), { repo: 'github.com/o/other', branch: 'main' }) === null);
	// #275 re-review 2, L2: wf's own mount, a worktree of its wf-records.git clone, is never foreign.
	check('wf\'s own mount is mounted here', isMounted(wt4));
	check('wf\'s own mount is not foreign', foreignRecordsCheckout(mountDir(wt4), { repo: 'github.com/o/memory', branch: 'main' }) === null, String(foreignRecordsCheckout(mountDir(wt4), { repo: 'github.com/o/memory', branch: 'main' })));
	const legacy = join(ROOT, 'legacy');
	git(ROOT, 'init', '-q', '-b', 'dev', legacy);
	write(join(legacy, 'bug-reports', 'fix-a', 'TICKET.md'), 'a\n');
	git(legacy, 'add', '-A');
	git(legacy, 'commit', '-qm', 'legacy');
	const refused = mountRecords(legacy);
	check('a checkout whose HEAD still tracks the rounds folder is refused', refused.kind === 'refused' && refused.why.includes('still tracks bug-reports/'), JSON.stringify(refused));

	// The graft builds the tree the in-repository layout made, through any depth of rounds folder.
	const rec = recordTree(wt2, 'bug-reports/fix-y', EXCLUDE, 'worktree')!;
	const root = git(product, 'rev-parse', 'HEAD^{tree}');
	const grafted = graftRecord(product, root, 'a/b/fix-y', rec);
	check('graftRecord nests a record tree at a deep folder', git(product, 'rev-parse', `${grafted}:a/b/fix-y`) === rec && git(product, 'rev-parse', `${grafted}:README.md`) === git(product, 'rev-parse', `${root}:README.md`));

	recordsForCheck(null);
	check('with no records repository, nothing is mounted and nothing is unpublished', mountRecords(wt2).kind === 'refused' && unpublishedRecords(wt2).length === 0 && foreignMountChanges(wt2, 'bug-reports/fix-y') === null);
	recordsForCheck(undefined);
} catch (error) {
	failures++;
	console.log(`  FAIL threw: ${error instanceof Error ? error.stack : String(error)}`);
}
process.chdir(tmpdir());
if (failures) { console.log(`${failures} failure(s); fixtures left in ${ROOT}`); process.exit(1); }
console.log('records: green');
