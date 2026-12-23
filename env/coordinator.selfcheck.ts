// env/coordinator.selfcheck.ts — node env/coordinator.selfcheck.ts → exit 0 when green.
// The round's Inbox threads under Shay's coordinator (coordinator.ts), with a fake CLI and temp folders: no real
// Inbox call, no process started, Shay's config and ledger never read.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plug, seams } from '../src/seams.ts';
import { writeState } from '../src/round/state.ts';
import {
	applied, callArgs, chatSessions, coordinatorCall, coordinatorEnv, coordinatorPlace, coordinatorRoundChanged, coordinatorTrouble, drain, entryLine, MAX_FAILURES, nextCall, outcomeOf,
	parseConfig, posterSession, pullRef, readLedger, trackRoundThread, wantedOf, worktreeKey,
} from './coordinator.ts';
import type { CallResult, CoordinatorCall, CoordinatorPlace, ThreadEntry } from './coordinator.ts';

let failures = 0;
const check = (name: string, cond: unknown, detail = '') => {
	console.log(cond ? `  ok   ${name}` : `  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
	if (!cond) failures++;
};

const SESSION = 'pi:01a27384-a40d-735d-b3d4-66aede5ef77a';
const CHAT = 'msg_01M9SRCEKWXPAC3DJY75FNRP0V';

// ── pure
check('a config names the coordinator chat\'s session and thread', JSON.stringify(parseConfig(JSON.stringify({ session: SESSION, thread: CHAT }))) === JSON.stringify({ session: SESSION, thread: CHAT }));
check('a config without a host in its session, or with another id as its thread, is refused with why', 'why' in parseConfig(JSON.stringify({ session: '01a2', thread: CHAT })) && 'why' in parseConfig(JSON.stringify({ session: SESSION, thread: 'x' })) && 'why' in parseConfig('{'));
check('the default place is ~/.config/wf/coordinator.json and ~/.local/state/wf/coordinator; the environment names others', coordinatorPlace({}, '/h').config.replace(/\\/g, '/') === '/h/.config/wf/coordinator.json' && coordinatorPlace({}, '/h').dir.replace(/\\/g, '/') === '/h/.local/state/wf/coordinator' && coordinatorPlace({ WF_COORDINATOR_CONFIG: '/c.json', WF_COORDINATOR_DIR: '/d' }, '/h').config === '/c.json');
check('git\'s C:/… and resolve\'s C:\\… are one worktree on Windows', process.platform !== 'win32' || worktreeKey('C:/Users/Shay/work/wt/x') === worktreeKey('c:\\Users\\Shay\\work\\wt\\x\\'));

const entry = (over: Partial<ThreadEntry> = {}): ThreadEntry => ({ thread: 'msg_A', worktree: '/w', round: 'fix/jx-1', added: '2026-12-14T00:00:00.000Z', ...over });
const live = (step: string, waiting: string | null = null) => ({ kind: 'live' as const, round: 'fix/jx-1', step, waiting });
check('the line says the step and whether the round waits on the person (open-questions.py\'s words)', wantedOf(entry(), live('build'))?.line === 'fix/jx-1: step build; nothing waits on you' && wantedOf(entry(), live('agree', 'user'))?.line === 'fix/jx-1: step agree; waits on you');
check('merged is done', JSON.stringify(wantedOf(entry(), live('merged'))) === JSON.stringify({ line: 'fix/jx-1: merged; nothing waits on you', done: true }));
check('no round record (reaped), or another round in the same checkout, is done', wantedOf(entry(), { kind: 'gone' })?.done === true && wantedOf(entry(), { kind: 'live', round: 'fix/jx-2', step: 'build', waiting: null })?.line === 'fix/jx-1: reaped; nothing waits on you');
check('an unreadable record changes nothing', wantedOf(entry(), { kind: 'unreadable', why: 'x' }) === null);
check('a line is cut at the Inbox\'s 120 characters', (wantedOf(entry({ round: 'r'.repeat(200) }), live('build'))?.line.length ?? 0) === 120);

const want = (step: string, waiting: string | null = null) => wantedOf(entry(), live(step, waiting));
const now = Date.parse('2026-12-14T12:00:00.000Z');
check('first adopt, then the line, then nothing while the round works', JSON.stringify(nextCall(entry(), want('build'), now)) === JSON.stringify({ verb: 'adopt', thread: 'msg_A' })
	&& JSON.stringify(nextCall(entry({ adopted: 'x' }), want('build'), now)) === JSON.stringify({ verb: 'status', thread: 'msg_A', line: 'fix/jx-1: step build; nothing waits on you' })
	&& nextCall(entry({ adopted: 'x', line: 'fix/jx-1: step build; nothing waits on you' }), want('build'), now) === null);
check('a step change is a new line; merged is the line, then done', nextCall(entry({ adopted: 'x', line: 'fix/jx-1: step build; nothing waits on you' }), want('assess'), now) !== null
	&& nextCall(entry({ adopted: 'x', line: 'fix/jx-1: step build; nothing waits on you' }), want('merged'), now) !== null
	&& JSON.stringify(nextCall(entry({ adopted: 'x', line: 'fix/jx-1: merged; nothing waits on you' }), want('merged'), now)) === JSON.stringify({ verb: 'done', thread: 'msg_A' }));
check('done or ended: nothing; put off: nothing until then', nextCall(entry({ adopted: 'x', done: 'y' }), want('build'), now) === null && nextCall(entry({ ended: { at: 'x', why: 'y' } }), want('build'), now) === null
	&& nextCall(entry({ retry_at: new Date(now + 1000).toISOString() }), want('build'), now) === null && nextCall(entry({ retry_at: new Date(now - 1).toISOString() }), want('build'), now) !== null);
check('a round that finished before its thread was adopted is left alone', nextCall(entry(), wantedOf(entry(), { kind: 'gone' }), now) === 'unadopted');

const ran = (status: number | null, stderr = '', error?: string): CallResult => ({ status, stdout: '', stderr, ...(error ? { error } : {}) });
check('exit 0 is ok', outcomeOf(ran(0)).kind === 'ok');
check('rate_limited waits as long as the Inbox says, a second more', JSON.stringify(outcomeOf(ran(1, 'rate_limited: Too many in a minute. It works again in 12 s.'))) === JSON.stringify({ kind: 'later', afterS: 13, why: 'rate_limited: Too many in a minute. It works again in 12 s.' }) && (outcomeOf(ran(1, 'rate_limited: One tell per thread a minute. It works again in 2 min.')) as { afterS: number }).afterS === 121);
check('a thread the coordinator no longer holds, or that is not this computer\'s, is left alone', outcomeOf(ran(1, 'thread_not_managed: msg_A is not on your list')).kind === 'stop' && outcomeOf(ran(1, 'thread_not_found: msg_A is not a thread')).kind === 'stop' && outcomeOf(ran(2, 'usage')).kind === 'stop');
check('a refusal that may pass (not a coordinator now, a shell naming a session) or a CLI that did not run is tried again', outcomeOf(ran(1, 'not_a_coordinator: Your session is not')).kind === 'retry' && outcomeOf(ran(1, 'session_mismatch: --session …')).kind === 'retry' && outcomeOf(ran(null, '', 'spawnSync plannotator ETIMEDOUT')).kind === 'retry');
const adopt: CoordinatorCall = { verb: 'adopt', thread: 'msg_A' };
let backed = entry();
const waits: number[] = [];
for (let i = 0; i < MAX_FAILURES; i++) {
	backed = applied(backed, adopt, { kind: 'retry', why: 'Inbox not answering' }, now);
	if (backed.retry_at) waits.push((Date.parse(backed.retry_at) - now) / 60_000);
}
check(`a failure backs off 1, 2, 4 … minutes, and the ${MAX_FAILURES}th ends it, with why`, waits.slice(0, 4).join() === '1,2,4,8' && Boolean(backed.ended?.why.includes('Inbox not answering')), JSON.stringify(backed));
check('success clears the backoff', applied(entry({ failures: 3, retry_at: 'x', last_error: 'y' }), adopt, { kind: 'ok' }, now).failures === undefined && applied(entry({ retry_at: 'x' }), adopt, { kind: 'ok' }, now).retry_at === undefined);
const env = coordinatorEnv({ T3CODE_THREAD_ID: 't', PI_SESSION_ID: 'p', PLANNOTATOR_SESSION_TAG: 'x', CODEX_THREAD_ID: 'c', PATH: '/bin' });
check('a coordinator call names no session of the round\'s shell (else session_mismatch), and keeps the rest', JSON.stringify(env) === JSON.stringify({ PATH: '/bin' }));
check('the call runs as the coordinator\'s session', callArgs({ verb: 'status', thread: 'msg_A', line: 'fix/jx-1: step build; nothing waits on you' }, SESSION).join('|') === `inbox|coordinator|status|msg_A|fix/jx-1: step build; nothing waits on you|--session|${SESSION}`);
check('wf coordinator lists a thread with its state and line', entryLine(entry({ adopted: 'x', line: 'l' })) === 'msg_A · fix/jx-1 · adopted · line: l');

// ── the round's PR on its threads
check('a GitHub PR url is the Inbox ref owner/repo#N; anything else is none', pullRef('https://github.com/raynw/jewelryx/pull/1272') === 'raynw/jewelryx#1272' && pullRef('https://gitlab.com/a/b/-/merge_requests/1') === null && pullRef(null) === null);
check('the poster is the T3 thread first, as the Inbox adapter names it; else the tag, Pi, Codex', posterSession({ T3CODE_THREAD_ID: 'mcp:abc', PI_SESSION_ID: 'p' }) === 't3:mcp:abc' && posterSession({ PLANNOTATOR_SESSION_TAG: 'claude-code:x', PI_SESSION_ID: 'p' }) === 'claude-code:x' && posterSession({ PI_SESSION_ID: 'p' }) === 'pi:p' && posterSession({}) === null);
const withPr = { kind: 'live' as const, round: 'fix/jx-1', step: 'pr', waiting: null, pr: 'raynw/jewelryx#9' };
const posted = entry({ adopted: 'x', line: 'fix/jx-1: step pr; nothing waits on you', poster: 't3:mcp:abc' });
check('a published PR is attached as the thread\'s poster, after adopt and before the line', JSON.stringify(nextCall(posted, wantedOf(posted, withPr), now)) === JSON.stringify({ verb: 'pulls', thread: 'msg_A', ref: 'raynw/jewelryx#9', session: 't3:mcp:abc' })
	&& (nextCall({ ...posted, adopted: undefined }, wantedOf(posted, withPr), now) as CoordinatorCall).verb === 'adopt'
	&& (nextCall({ ...posted, line: 'old' }, wantedOf(posted, withPr), now) as CoordinatorCall).verb === 'pulls');
check('a PR already attached, one given up on, a thread with no poster, or a merged round: no PR call', nextCall({ ...posted, pr: 'raynw/jewelryx#9' }, wantedOf(posted, withPr), now) === null
	&& nextCall({ ...posted, pr_skipped: { ref: 'raynw/jewelryx#9', why: 'x' } }, wantedOf(posted, withPr), now) === null
	&& nextCall({ ...posted, poster: null }, wantedOf(posted, withPr), now) === null
	&& (nextCall(posted, wantedOf(posted, { ...withPr, step: 'merged' }), now) as CoordinatorCall).verb !== 'pulls');
check('a PR call runs `plannotator inbox pulls add` as the poster, not as the coordinator', callArgs({ verb: 'pulls', thread: 'msg_A', ref: 'raynw/jewelryx#9', session: 't3:mcp:abc' }, SESSION).join(' ') === 'inbox pulls add --session t3:mcp:abc msg_A raynw/jewelryx#9');
const pulls: CoordinatorCall = { verb: 'pulls', thread: 'msg_A', ref: 'raynw/jewelryx#9', session: 't3:mcp:abc' };
const refused = applied(posted, pulls, outcomeOf(ran(1, 'not_in_thread: Only the person or an agent in this thread can change its PRs.')), now);
check('a PR the poster may not attach is left off, and the thread goes on (not ended)', refused.pr_skipped?.ref === 'raynw/jewelryx#9' && !refused.ended && nextCall(refused, wantedOf(refused, withPr), now) === null);
let pullBacked = posted;
for (let i = 0; i < MAX_FAILURES; i++) pullBacked = applied(pullBacked, pulls, { kind: 'retry', why: 'Inbox not answering' }, now);
check('a PR that keeps failing is given up quietly; the thread is not ended', Boolean(pullBacked.pr_skipped) && !pullBacked.ended && !pullBacked.retry_at);
check('an attached PR shows in wf coordinator', entryLine({ ...posted, pr: 'raynw/jewelryx#9' }).endsWith('· PR raynw/jewelryx#9'));

// ── the round's side and the drain, in temp folders
const root = mkdtempSync(join(tmpdir(), 'wf-coordinator-'));
try {
	const place: CoordinatorPlace = { config: join(root, 'coordinator.json'), dir: join(root, 'state') };
	let kicks = 0;
	const hooks = { place, kick: () => { kicks++; } };
	// The round's shell, as T3 gives it: the poster of its threads.
	process.env.T3CODE_THREAD_ID = 'mcp:round-thread';
	const round = join(root, 'round');
	mkdirSync(round);
	writeState(round, () => ({ round: 'fix/jx-1', step: 'build', waiting_on: null }));

	trackRoundThread({ worktree: round, thread: 'msg_A' }, hooks);
	check('no config: nothing is recorded and no drain starts', readLedger(place.dir).length === 0 && kicks === 0);
	writeFileSync(place.config, JSON.stringify({ session: SESSION, thread: CHAT }));
	trackRoundThread({ worktree: round, thread: CHAT }, hooks);
	check('the coordinator\'s own chat is never tracked', readLedger(place.dir).length === 0);
	trackRoundThread({ worktree: round, thread: 'msg_A' }, hooks);
	trackRoundThread({ worktree: round, thread: 'msg_A' }, hooks);
	const tracked = readLedger(place.dir);
	check('a thread a round started is recorded once, with its round and its poster, and the drain is started', tracked.length === 1 && tracked[0].round === 'fix/jx-1' && tracked[0].poster === 't3:mcp:round-thread' && tracked[0].worktree === worktreeKey(round) && kicks === 2, JSON.stringify(tracked));
	// A round run from Pi Roam: its shell names no session the Inbox knows (JX-1879, 2026-12-21).
	const named = { T3CODE_THREAD_ID: process.env.T3CODE_THREAD_ID, PLANNOTATOR_SESSION_TAG: process.env.PLANNOTATOR_SESSION_TAG, PI_SESSION_ID: process.env.PI_SESSION_ID, CODEX_THREAD_ID: process.env.CODEX_THREAD_ID };
	for (const key of Object.keys(named)) delete process.env[key];
	trackRoundThread({ worktree: round, thread: 'msg_Z' }, hooks);
	check('a thread no known session posted is not the coordinator\'s: not recorded, no drain', readLedger(place.dir).length === 1 && kicks === 2);
	for (const [key, value] of Object.entries(named)) if (value !== undefined) process.env[key] = value;

	// Another session took over the coordinator's chat (2026-12-17): wf finds it, saves it and goes on.
	const agentRow = (id: string, thread: string, seen: string) => ({ id, host: 'pi', thread: { id: thread }, last_seen_at: seen });
	const agents = JSON.stringify({ agents: [agentRow('old', CHAT, '2026-12-17'), agentRow('new', CHAT, '2026-12-23'), agentRow('ended', CHAT, '2026-12-24'), agentRow('other', 'msg_X', '2026-12-25')] });
	check('the chat\'s sessions, the last seen first, and none of another chat\'s', chatSessions(agents, CHAT).join() === 'pi:ended,pi:new,pi:old' && chatSessions('not json', CHAT).length === 0);
	const takenOver: CoordinatorPlace = { config: join(root, 'taken-over.json'), dir: join(root, 'taken-over') };
	const ranArgs: string[][] = [];
	const inbox = (coordinator: string | null) => (args: string[]): CallResult => {
		ranArgs.push(args);
		if (args[1] === 'agents') return { status: 0, stdout: agents, stderr: '' };
		return args[args.indexOf('--session') + 1] === coordinator ? ran(0) : ran(1, 'not_a_coordinator: Your session is not a coordinator\'s chat agent.');
	};
	writeFileSync(takenOver.config, JSON.stringify({ session: 'pi:old', thread: CHAT, note: 'kept' }));
	const follow = coordinatorCall({ session: 'pi:old', thread: CHAT }, takenOver, inbox('pi:new'));
	check('refused as the coordinator: the call is made again as the session that is', follow({ verb: 'adopt', thread: 'msg_A' }).status === 0);
	check('the new session is saved, the rest of the config kept', readFileSync(takenOver.config, 'utf8') === `${JSON.stringify({ session: 'pi:new', thread: CHAT, note: 'kept' }, null, 2)}\n`);
	ranArgs.length = 0;
	check('the next call goes out as it at once', follow({ verb: 'done', thread: 'msg_A' }).status === 0 && ranArgs.length === 1);
	ranArgs.length = 0;
	const none = coordinatorCall({ session: 'pi:old', thread: CHAT }, takenOver, inbox(null));
	none({ verb: 'adopt', thread: 'msg_A' });
	const looks = ranArgs.length;
	const refused = none({ verb: 'adopt', thread: 'msg_B' });
	check('no session is the coordinator: the refusal stands, the config is left, and wf looks once', outcomeOf(refused).kind === 'retry' && ranArgs.length === looks + 1 && readFileSync(takenOver.config, 'utf8').includes('pi:new'));
	ranArgs.length = 0;
	coordinatorCall({ session: 'pi:old', thread: CHAT }, takenOver, inbox('pi:new'))({ verb: 'pulls', thread: 'msg_A', ref: 'o/r#1', session: 't3:x' });
	check('a PR refused to its poster looks for no coordinator', ranArgs.length === 1);
	check('a round is told when the last thread was refused, and not once one went through', coordinatorTrouble([entry({ last_error: 'not_a_coordinator: x' })]) !== null && coordinatorTrouble([entry({ last_error: 'not_a_coordinator: x' }), entry({ adopted: 'now' })]) === null && coordinatorTrouble([]) === null);

	const calls: string[] = [];
	let clock = Date.now();
	let answer: (c: CoordinatorCall) => CallResult = () => ran(0);
	const deps = () => ({ config: { session: SESSION, thread: CHAT }, dir: place.dir, now: () => clock, sleep: async (ms: number) => { clock += ms; }, call: (c: CoordinatorCall) => { calls.push(c.verb === 'status' ? `status ${c.line}` : c.verb === 'pulls' ? `pulls ${c.ref} as ${c.session}` : c.verb); return answer(c); } });
	await drain(deps());
	check('the drain adopts the thread and sets its line', calls.join(' | ') === 'adopt | status fix/jx-1: step build; nothing waits on you', calls.join(' | '));
	calls.length = 0;
	await drain(deps());
	check('nothing changed: no call', calls.length === 0);

	// The round moves: writeState tells seams.roundChanged, which starts the drain for a worktree with threads.
	const told: string[] = [];
	const before = seams.roundChanged;
	plug({ roundChanged: (w) => { told.push(w); coordinatorRoundChanged(w, hooks); } });
	try {
		writeState(round, () => ({ ids: ['JX-1'] }));
		check('a write that keeps the step and the wait tells no one', told.length === 0);
		kicks = 0;
		writeState(round, () => ({ step: 'agree', waiting_on: 'user' }));
		check('a new step or wait is told, after the write, and starts the drain', told.length === 1 && kicks === 1);
		plug({ roundChanged: () => { throw new Error('listener down'); } });
		writeState(round, () => ({ waiting_on: null }));
		check('a listener that throws never fails the round\'s write', true);
	} finally {
		plug({ roundChanged: before });
	}
	coordinatorRoundChanged(join(root, 'elsewhere'), hooks);
	check('a worktree with no tracked thread starts no drain', kicks === 1);

	writeState(round, () => ({ step: 'agree', waiting_on: 'user' }));
	// A rate limit puts the call off; the drain sleeps until then and tries again.
	let limited = 1;
	answer = () => (limited-- > 0 ? ran(1, 'rate_limited: Too many in a minute. It works again in 30 s.') : ran(0));
	const start = clock;
	await drain(deps());
	check('rate-limited: the drain waits the time the Inbox gave and sets the line then', calls.join(' | ') === 'status fix/jx-1: step agree; waits on you | status fix/jx-1: step agree; waits on you' && clock - start >= 31_000 && readLedger(place.dir)[0].line === 'fix/jx-1: step agree; waits on you', calls.join(' | '));
	calls.length = 0;
	answer = () => ran(0);

	// deliver publishes the PR: the write tells the listener, and the drain attaches it as the thread's poster, once.
	const toldPr: string[] = [];
	plug({ roundChanged: (w) => { toldPr.push(w); } });
	try {
		writeState(round, () => ({ step: 'pr', waiting_on: null }));
		toldPr.length = 0;
		writeState(round, () => ({ pr_handoff: { url: 'https://github.com/raynw/jewelryx/pull/9', head: 'a'.repeat(40), contentSha: `tree:${'b'.repeat(40)}` } }));
		check('publishing the PR is told to the listener', toldPr.length === 1);
	} finally {
		plug({ roundChanged: before });
	}
	await drain(deps());
	check('the PR is attached to the thread as its poster, then the line', calls.join(' | ') === 'pulls raynw/jewelryx#9 as t3:mcp:round-thread | status fix/jx-1: step pr; nothing waits on you' && readLedger(place.dir)[0].pr === 'raynw/jewelryx#9', calls.join(' | '));
	calls.length = 0;
	await drain(deps());
	check('the PR is attached once', calls.length === 0);

	writeState(round, () => ({ step: 'merged', waiting_on: null }));
	await drain(deps());
	check('merged: the line says so, then done', calls.join(' | ') === 'status fix/jx-1: merged; nothing waits on you | done' && Boolean(readLedger(place.dir)[0].done), calls.join(' | '));
	calls.length = 0;
	await drain(deps());
	check('a done thread gets no more calls', calls.length === 0);

	// Reaped: the round record goes; an adopted thread is told so and done. One never adopted is left alone.
	const second = join(root, 'second');
	mkdirSync(second);
	writeState(second, () => ({ round: 'fix/jx-2', step: 'build', waiting_on: null }));
	trackRoundThread({ worktree: second, thread: 'msg_B' }, hooks);
	trackRoundThread({ worktree: second, thread: 'msg_C' }, hooks);
	answer = (c) => (c.thread === 'msg_C' ? ran(1, 'thread_not_found: msg_C is not a thread on this computer.') : ran(0));
	await drain(deps());
	check('a refusal that will not change ends that thread, and the others go on', readLedger(place.dir).find((t) => t.thread === 'msg_C')?.ended?.why.startsWith('adopt: thread_not_found') === true && Boolean(readLedger(place.dir).find((t) => t.thread === 'msg_B')?.adopted));
	calls.length = 0;
	rmSync(join(second, '.wf'), { recursive: true, force: true });
	await drain(deps());
	check('reaped: the line says so, then done', calls.join(' | ') === 'status fix/jx-2: reaped; nothing waits on you | done', calls.join(' | '));
	const third = join(root, 'third');
	mkdirSync(third);
	writeState(third, () => ({ round: 'fix/jx-3', step: 'build', waiting_on: null }));
	trackRoundThread({ worktree: third, thread: 'msg_D' }, hooks);
	rmSync(join(third, '.wf'), { recursive: true, force: true });
	calls.length = 0;
	await drain(deps());
	check('a round reaped before its thread was adopted: no call, the thread is left alone', calls.length === 0 && Boolean(readLedger(place.dir).find((t) => t.thread === 'msg_D')?.ended));

	// One drain at a time: a live holder keeps it; a dead one's lock is taken.
	const fourth = join(root, 'fourth');
	mkdirSync(fourth);
	writeState(fourth, () => ({ round: 'fix/jx-4', step: 'build', waiting_on: null }));
	trackRoundThread({ worktree: fourth, thread: 'msg_E' }, hooks);
	const lock = join(place.dir, 'drain.lock');
	mkdirSync(lock);
	writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
	calls.length = 0;
	await drain(deps());
	check('another drain running: this one leaves at once, no call', calls.length === 0);
	writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: 2 ** 22 + 12345, at: new Date().toISOString() }));
	await drain(deps());
	check('a drain that died: its lock is taken, and the thread is adopted', calls[0] === 'adopt', calls.join(' | '));
	// A call that throws (the CLI could not run) is a failure to back off from, never a crash.
	writeState(fourth, () => ({ step: 'assess' }));
	answer = () => { throw new Error('spawn EACCES'); };
	calls.length = 0;
	await drain({ ...deps(), lifetimeMs: 1000 });
	const e = readLedger(place.dir).find((t) => t.thread === 'msg_E');
	check('a call that throws is put off with its error', e?.failures === 1 && e.last_error === 'spawn EACCES' && Boolean(e.retry_at), JSON.stringify(e));
} finally {
	rmSync(root, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall arms green');
process.exit(failures ? 1 : 0);
