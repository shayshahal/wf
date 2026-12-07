// t1-fixture.ts — a class B round in a temp git repo, with the real `wf agree`, `wf inbox` and `wf next`
// run over a fake QuestionInbox kept in a JSON file (the transport is the only fake). For T1 selfchecks
// (agree-inbox-verdict.selfcheck.ts); not a selfcheck itself.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WF_ROOT } from '../paths.ts';
import { agreementSha } from '../round/agreement.ts';
import type { QuestionReply, State } from '../round/state.ts';

type Store = { n: number; mode?: string; posts: (Record<string, unknown> & { ref: string })[]; replies: Record<string, QuestionReply> };
export type Ran = { status: number | null; out: string };

export function t1Round(name: string) {
	const repo = mkdtempSync(join(tmpdir(), `wf-t1-${name}-`));
	const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8' });
	git('init', '-q', '-b', 'main');
	git('commit', '--allow-empty', '-qm', 'base');
	git('checkout', '-qb', 'fix/r');
	const folder = 'bug-reports/r';
	mkdirSync(join(repo, folder), { recursive: true });
	mkdirSync(join(repo, '.wf'), { recursive: true });
	writeFileSync(join(repo, '.wf/state.json'), JSON.stringify({ wf_version: 3, round: 'fix/r', base: 'main', class: 'B', step: 'agree', folder }));
	const agreement = join(repo, folder, 'AGREEMENT.md');
	const review = join(repo, folder, 'AGREEMENT-REVIEW.md');
	const setBehavior = (behavior: string) => writeFileSync(agreement, `# r\n## Observed\n- measured at a.txt:1\n## Agreed\n- Behavior: ${behavior}\n- **Not asked for.** none — the ticket names it\n- **T2 walk.** none — command-only fixture\n## Verification\n| # | case | files | check |\n|---|---|---|---|\n| 1 | behavior | a.txt | manual: check behavior |\n`);
	setBehavior('the requested change');
	const store = `${repo}-inbox.json`;
	const load = (): Store => (existsSync(store) ? JSON.parse(readFileSync(store, 'utf8')) : { n: 0, posts: [], replies: {} });
	const url = (file: string) => JSON.stringify(pathToFileURL(join(WF_ROOT, file)).href);
	const wf = (call: string, env: Record<string, string> = {}): Ran => {
		const code = `import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { plug } from ${url('src/seams.ts')};
const store = ${JSON.stringify(store)};
const load = () => existsSync(store) ? JSON.parse(readFileSync(store, 'utf8')) : { n: 0, posts: [], replies: {} };
plug({ inbox: {
	post: async (o) => { const s = load(); const known = s.posts.find((p) => p.key === o.key); if (known) return { ref: known.ref, url: 'http://inbox/#thread=' + known.ref };
		s.n++; const ref = 'msg_' + s.n; s.posts.push({ ...o, ref }); const timedOut = s.mode === 'timeout-landed'; delete s.mode; writeFileSync(store, JSON.stringify(s));
		if (timedOut) throw new Error('no answer within 30000 ms (the message landed)');
		return { ref, url: 'http://inbox/#thread=' + ref }; },
	read: async ({ ref }) => load().replies[ref] ?? null,
} });
${call}`;
		const childEnv: NodeJS.ProcessEnv = { ...process.env, ...env };
		if (!('WF_NO_OPEN' in env)) delete childEnv.WF_NO_OPEN;
		const out = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: repo, encoding: 'utf8', env: childEnv });
		return { status: out.status, out: `${out.stdout}${out.stderr}` };
	};
	return {
		repo, agreement, review, setBehavior, load,
		sha: () => agreementSha(repo, 'B', folder)!,
		state: (): State => JSON.parse(readFileSync(join(repo, '.wf/state.json'), 'utf8')),
		reviewText: () => (existsSync(review) ? readFileSync(review, 'utf8') : ''),
		/** The person answers the card of message `ref`: a pick (or none), and their words. */
		answer(ref: string, selected: string[] | null, words: string) {
			const s = load();
			s.n++;
			s.replies[ref] = { ref: `msg_${s.n}`, text: `Answered 1 question.\n\n${words}`, sequence: s.n, ...(selected ? { answers: [{ prompt: 'Approve the agreed material of `fix/r`?', selected }] } : {}) };
			writeFileSync(store, JSON.stringify(s));
		},
		/** The next post lands in the Inbox but the send reports no answer (a timeout). */
		timeoutNextPost: () => writeFileSync(store, JSON.stringify({ ...load(), mode: 'timeout-landed' })),
		agree: (env: Record<string, string> = {}) => wf(`const { runAgree } = await import(${url('src/gates/agree.ts')}); await runAgree(['fix/r']);`, env),
		verdict: (v: string, sha: string, note: string, env: Record<string, string> = {}) => wf(`const { runAgree } = await import(${url('src/gates/agree.ts')}); await runAgree(${JSON.stringify(['fix/r', '--verdict', v, '--sha', sha, '--note', note])});`, env),
		inbox: (env: Record<string, string> = {}) => wf(`const { runInbox } = await import(${url('src/round/inbox.ts')}); await runInbox([]);`, env),
		next: (env: Record<string, string> = {}) => wf(`const { runNext } = await import(${url('src/round/next.ts')}); await runNext();`, env),
		cleanup() {
			rmSync(repo, { recursive: true, force: true });
			rmSync(store, { force: true });
		},
	};
}
