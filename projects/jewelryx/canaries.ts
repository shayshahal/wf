// canaries.ts — the flow canaries as a deliver gate (`wf canaries`, deliverGap).
//
// JewelryX's e2e helpers (verification/tests/support/) fell behind the product because no round ran a
// browser test: 139 tests went stale in seven groups, each behind one product PR that ran none
// (jx-race-audit/e2e-speed-1219/staleness.md, 19.12). The repo keeps about 25 "flow canaries", one
// existing test per shared helper flow (verification/smoke/flow-canaries.txt). A round runs them on its
// own stack with `wf canaries`: the repo's `control-jewelryx verify --test-list … --against-base` runs the
// list with no retries and re-runs every red one at the round's merge-base on a second stack. A canary
// that is green on the base and red here is NEW; delivery is refused while one is, naming it. A canary
// that is red on the base too does not block (the round did not make it red), and is named.
//
// The verdict is bound to the 'row' content identity (product and tests, without the round folder's
// paper), so a code change after the run needs a new run, and a paperwork edit does not. It is kept in
// .wf/logs/, which every content identity leaves out.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { worktreeContentSha } from '../../src/gates/content-identity.ts';
import { changedFiles } from '../../src/gates/check.ts';
import { readState, resolveRoundBase, roundOf, toplevelOf } from '../../src/round/state.ts';

export const CANARY_LIST = 'verification/smoke/flow-canaries.txt';
const RECORD = '.wf/logs/canaries.json';
const LOG = '.wf/logs/canaries.log';

// What can break a helper flow: product code, the helpers, the suite's seed, the runner. A round that
// changes only docs or its own paper runs no canary.
const CANARY_PATHS = /^(packages\/|verification\/tests\/support\/|verification\/playwright\.config\.ts$|JewelryX-Tools\/Doc-to-Tests\/gate\/|docs\/agents\/verify-jewelryx\/)/;
export const needsCanaries = (changed: string[]): boolean => changed.some((f) => CANARY_PATHS.test(f.replace(/\\/g, '/')));

/** What one `verify --test-list … --against-base` run said. */
export type CanaryVerdict =
	| { kind: 'green'; summary: string }
	| { kind: 'base-red'; summary: string; baseRed: string[] }
	| { kind: 'new'; summary: string; fresh: string[]; baseRed: string[] }
	| { kind: 'unknown'; summary: string };

/** The record `wf canaries` leaves for deliver. */
export type CanaryRecord = { ts: string; base: string; mergeBase: string | null; content: string | null; verdict: CanaryVerdict };

// Pure: the verdict from verify's output and exit code (docs/agents/verify-jewelryx/verify-suite.mjs:
// `FAILED <id>` a red test; after the base run, `NEW <id>` one the base runs green, and a closing
// `N new · M already failing on base · K not on base · U no base verdict`; exit 1 when one is new, 2 when
// a base verdict is missing or the run could not start).
export function canaryVerdict(output: string, exit: number | null): CanaryVerdict {
	const lines = output.split(/\r?\n/);
	const total = [...lines].reverse().find((l) => /^\d+ tests · /.test(l)) ?? '';
	const counts = [...lines].reverse().find((l) => /^\d+ new · \d+ already failing on base/.test(l));
	const failed = lines.filter((l) => l.startsWith('FAILED ')).map((l) => l.slice('FAILED '.length).trim());
	const fresh = lines.filter((l) => /^NEW \[/.test(l)).map((l) => l.slice('NEW '.length).trim());
	if (exit === 0 && /no failures: nothing to compare with the base/.test(output)) return { kind: 'green', summary: total };
	if (!counts) {
		const last = lines.map((l) => l.trim()).filter(Boolean).at(-1) ?? '';
		return { kind: 'unknown', summary: `verify exited ${exit ?? 'without a code'} before it compared with the base: ${last}` };
	}
	const baseRed = failed.filter((id) => !fresh.includes(id));
	if (fresh.length) return { kind: 'new', summary: `${total} — ${counts}`, fresh, baseRed };
	// Exit 2 with no new one: a base verdict is missing, so a red canary may still be this round's.
	if (exit !== 0) return { kind: 'unknown', summary: `${total} — ${counts}` };
	return { kind: 'base-red', summary: `${total} — ${counts}`, baseRed };
}

// Pure: why delivery waits on the canaries, or null. `changed` is the round's diff with its base;
// `content` the 'row' identity now.
export function canaryGap({ hasList, changed, record, content }: { hasList: boolean; changed: string[]; record: CanaryRecord | null; content: string | null }): string | null {
	if (!hasList || !needsCanaries(changed)) return null;
	const run = `run \`wf canaries\` with the round's stack up (about 11 min; ${CANARY_LIST})`;
	if (!record) return `the flow canaries have not run on this round: ${run}, then wf deliver again`;
	if (!content || record.content !== content) return `the flow canaries ran on other code (${(record.content ?? 'unknown').slice(0, 17)}, now ${(content ?? 'unknown').slice(0, 17)}): ${run} again, then wf deliver again`;
	const v = record.verdict;
	if (v.kind === 'new') return `${v.fresh.length} flow canar${v.fresh.length === 1 ? 'y is' : 'ies are'} green on ${record.base} and red on this branch:\n  ${v.fresh.join('\n  ')}\nFix the product change, or the helper under verification/tests/support/ that drives the changed screen (a helper holds no requirement assertion), then \`wf canaries\` again. The run: ${LOG}`;
	if (v.kind === 'unknown') return `the flow canaries gave no verdict (${v.summary}); ${run} again. The run: ${LOG}`;
	return null;
}

const readRecord = (toplevel: string): CanaryRecord | null => {
	try { return JSON.parse(readFileSync(join(toplevel, RECORD), 'utf8')) as CanaryRecord; } catch { return null; /* never ran here, or a cut-off write: the gate asks for a run */ }
};

const rowContent = (toplevel: string, folder: string | null): string | null => {
	try { return worktreeContentSha(toplevel, folder, null, 'row'); } catch { return null; /* git cannot name the tree: no verdict can be bound to it */ }
};

/** deliver's question: why the canaries hold delivery, or null. */
export function canaryDeliverGap({ toplevel, folder, baseRef }: { toplevel: string; folder: string | null; baseRef: string }): string | null {
	const hasList = existsSync(join(toplevel, CANARY_LIST));
	if (!hasList) return null;
	let changed: string[];
	try { changed = changedFiles(toplevel, baseRef); } catch (error) { return `flow canaries: could not read the round's diff with ${baseRef}: ${error instanceof Error ? error.message : String(error)}`; }
	return canaryGap({ hasList, changed, record: readRecord(toplevel), content: rowContent(toplevel, folder) });
}

// `wf canaries`: run the list against the round's stack and its base, keep the verdict for deliver.
export async function runCanaries(argv: string[]): Promise<void> {
	if (argv.length) { console.error('wf canaries: takes no arguments; it runs verification/smoke/flow-canaries.txt against the round base'); process.exitCode = 2; return; }
	const toplevel = toplevelOf();
	const state = readState(toplevel);
	const { folder } = roundOf(state, toplevel);
	const { ref: baseRef, base: mergeBase } = resolveRoundBase(toplevel, state);
	if (!existsSync(join(toplevel, CANARY_LIST))) { console.log(`wf canaries: no ${CANARY_LIST} in this checkout (its base predates the canaries); nothing to run, and deliver asks for none`); return; }
	if (!mergeBase) { console.error(`wf canaries: the round's base \`${baseRef}\` does not resolve; fetch it first`); process.exitCode = 2; return; }
	const start = rowContent(toplevel, folder);
	console.log(`wf canaries: ${CANARY_LIST} on this stack, and every red one again at ${baseRef} (merge-base ${mergeBase.slice(0, 10)}) on a second stack`);
	const args = [join(toplevel, 'docs', 'agents', 'verify-jewelryx', 'control-jewelryx.mjs'), 'verify', '--test-list', CANARY_LIST, '--against-base', '--base', baseRef];
	mkdirSync(join(toplevel, '.wf', 'logs'), { recursive: true });
	let output = '';
	const exit = await new Promise<number | null>((resolve) => {
		const child = spawn(process.execPath, args, { cwd: toplevel, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
		const take = (to: NodeJS.WriteStream) => (chunk: Buffer) => { output += chunk.toString('utf8'); to.write(chunk); };
		child.stdout.on('data', take(process.stdout));
		child.stderr.on('data', take(process.stderr));
		child.on('error', (error) => { output += `\n${error.message}\n`; resolve(null); });
		child.on('close', (code) => resolve(code));
	});
	writeFileSync(join(toplevel, LOG), output);
	const end = rowContent(toplevel, folder);
	let verdict = canaryVerdict(output, exit);
	if (start !== end) verdict = { kind: 'unknown', summary: 'the code changed while the canaries ran' };
	const record: CanaryRecord = { ts: new Date().toISOString(), base: baseRef, mergeBase, content: end, verdict };
	writeFileSync(join(toplevel, RECORD), `${JSON.stringify(record, null, 2)}\n`);
	console.log('');
	if (verdict.kind === 'green') console.log(`wf canaries: green (${verdict.summary})`);
	if (verdict.kind === 'base-red') console.log(`wf canaries: nothing new (${verdict.summary}). Red on ${baseRef} as well, so not this round's; its helper needs a fix of its own:\n  ${verdict.baseRed.join('\n  ')}`);
	if (verdict.kind === 'new') console.error(`wf canaries: NEW red, delivery waits: green on ${baseRef}, red here:\n  ${verdict.fresh.join('\n  ')}`);
	if (verdict.kind === 'unknown') console.error(`wf canaries: no verdict: ${verdict.summary}`);
	process.exitCode = verdict.kind === 'new' ? 1 : verdict.kind === 'unknown' ? 2 : 0;
}
