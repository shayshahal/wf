// diff-size.ts — the size of a round's diff, production code and tests apart, for the person at T2.
// A reviewer knows roughly how large a change should be; +800 lines of tests can be fine where +800 of
// production code for a small ask is not, and one total hides which it is (Lucas Meijer, AI Engineer
// 2026, "diff stats"). Shown, never gated: the person judges it.
import { execFileSync } from 'node:child_process';
import { testPathPattern } from '../project.ts';

/** Where a changed file counts. */
export type SizeBucket = 'code' | 'tests' | 'docs';

/** Test files by convention in most repositories; a project adds its own (testPathPattern). */
const COMMON_TESTS = /(^|\/)(tests?|__tests__|e2e|specs?)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]+\.py$|_test\.(py|go)$/;
const DOCS = /\.(md|mdx|txt)$/i;

/** Pure: the bucket a repository-relative path counts in. */
export function bucketOf(path: string, projectTests: RegExp | null = testPathPattern): SizeBucket {
	const p = path.replace(/\\/g, '/');
	if (COMMON_TESTS.test(p) || projectTests?.test(p)) return 'tests';
	if (DOCS.test(p)) return 'docs';
	return 'code';
}

type Totals = Record<SizeBucket, { added: number; removed: number; files: number }>;

/** Pure: `git diff --numstat` output summed per bucket. A binary file (`-\t-`) counts as a file only. */
export function sizeOf(numstat: string, projectTests: RegExp | null = testPathPattern): Totals {
	const totals: Totals = { code: { added: 0, removed: 0, files: 0 }, tests: { added: 0, removed: 0, files: 0 }, docs: { added: 0, removed: 0, files: 0 } };
	for (const line of numstat.split('\n')) {
		const [a, r, ...rest] = line.split('\t');
		if (!rest.length) continue;
		// A rename is `old => new` or `dir/{old => new}/f`; the new path decides the bucket.
		const path = rest.join('\t').replace(/\{[^}]*=> ([^}]*)\}/, '$1').replace(/^.* => /, '');
		const t = totals[bucketOf(path, projectTests)];
		t.files++;
		t.added += Number(a) || 0;
		t.removed += Number(r) || 0;
	}
	return totals;
}

/** Pure: one line for the person, e.g. `size: code +120 −30 (4 files) · tests +400 −0 (3 files)`. */
export function sizeLine(t: Totals): string {
	const parts = (['code', 'tests', 'docs'] as const).filter((b) => t[b].files).map((b) => `${b} +${t[b].added} −${t[b].removed} (${t[b].files} file${t[b].files === 1 ? '' : 's'})`);
	return `size: ${parts.length ? parts.join(' · ') : 'no changes'}`;
}

/** The size line of `base...HEAD` in a worktree, or null when git cannot read it. */
export function diffSizeLine(worktree: string, base: string): string | null {
	try {
		return sizeLine(sizeOf(execFileSync('git', ['-C', worktree, 'diff', '--numstat', `${base}...HEAD`], { encoding: 'utf8' })));
	} catch {
		// The size is a hint for the person; without it the review still shows the whole diff.
		return null;
	}
}
