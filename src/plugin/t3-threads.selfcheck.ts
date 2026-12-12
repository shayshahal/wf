// Archiving a checkout's T3 threads against a local fixture of the four T3 tools (t3-fixture.ts): which
// threads are on the checkout, the order, every way it stops, and what it never takes.
import assert from 'node:assert/strict';
import { archiveOrder, archiveThreadsOn, sameWorktreePath, t3ThreadArchiver } from './t3-threads.ts';
import { fakeT3, FIXTURE_TOKEN } from './t3-fixture.ts';
import type { FakeThread } from './t3-fixture.ts';

// ── pure arms ────────────────────────────────────────────────────────────────
assert.equal(sameWorktreePath('C:\\Users\\Shay\\wt\\t3-aaaa', 'C:/Users/Shay/wt/t3-aaaa/'), true, 'slashes and a trailing slash');
assert.equal(sameWorktreePath('C:/Users/Shay/wt/t3-aaaa', 'c:/users/shay/wt/t3-aaaa', true), true, 'case folds on Windows');
assert.equal(sameWorktreePath('/a/t3-aaaa', '/a/T3-AAAA', false), false, 'and only there');
assert.equal(sameWorktreePath('/a/t3-aaaa', '/a/t3-aaaa-2', false), false, 'a prefix is another checkout');
const ids = (threads: { id: string }[]) => threads.map((t) => t.id).join();
assert.equal(ids(archiveOrder([{ id: 'p', title: '', parent: null }, { id: 'c', title: '', parent: 'p' }, { id: 'g', title: '', parent: 'c' }])), 'g,c,p', 'grandchild, child, parent');
assert.equal(ids(archiveOrder([{ id: 'a', title: '', parent: 'elsewhere' }])), 'a', 'a parent off this checkout is no ancestor');
assert.equal(ids(archiveOrder([{ id: 'a', title: '', parent: 'b' }, { id: 'b', title: '', parent: 'a' }])).length, 3, 'a cycle ends (both listed)');

// ── against the fixture ──────────────────────────────────────────────────────
const CHECKOUT = 'C:\\Users\\Shay\\work\\wt\\jeweleryx-rounds\\t3-aaaa';
const OTHER = 'C:\\Users\\Shay\\work\\wt\\jeweleryx-rounds\\t3-bbbb';
const on = (id: string, extra: Partial<FakeThread> = {}): FakeThread => ({ id, title: `thread ${id}`, worktreePath: CHECKOUT.replace(/\\/g, '/'), ...extra });
const archivedIds = (server: Awaited<ReturnType<typeof fakeT3>>) => server.threads.filter((t) => t.archived).map((t) => t.id).sort().join();

async function withServer(threads: FakeThread[], options: Parameters<typeof fakeT3>[1], check: (server: Awaited<ReturnType<typeof fakeT3>>) => Promise<void>) {
	const server = await fakeT3(threads, options);
	try { await check(server); } finally { await server.close(); }
}

// No credentials: nothing is asked.
assert.deepEqual(await archiveThreadsOn(CHECKOUT, {}), { kind: 'no-credentials' });

// A parent with a delegated child and a grandchild archive child first (the fixture refuses a parent over an
// open child, as T3 does), threads on other checkouts and none are left alone, and already archived ones are
// not listed again. Paging: 250 other threads force three pages.
await withServer([
	on('parent'), on('child', { parent: 'parent' }), on('grandchild', { parent: 'child' }),
	{ id: 'elsewhere', title: 'elsewhere', worktreePath: OTHER },
	{ id: 'rootless', title: 'project root thread', worktreePath: null },
	on('old', { archived: true }),
	...Array.from({ length: 250 }, (_, i): FakeThread => ({ id: `filler-${i}`, title: 'filler', worktreePath: OTHER })),
], { current: 'coordinator' }, async (server) => {
	const outcome = await archiveThreadsOn(CHECKOUT, server.env);
	assert.equal(outcome.kind, 'archived');
	assert.deepEqual(outcome.kind === 'archived' ? outcome.threads.map((t) => t.id) : [], ['grandchild', 'child', 'parent']);
	assert.equal(archivedIds(server), 'child,grandchild,old,parent');
	assert.equal(server.calls.filter((c) => c.tool === 't3_thread_list').length, 3, 'three pages of 100');
	assert.equal(new Set(server.calls.map((c) => c.session)).size, 1, 'one MCP session for the whole archive');
	assert.equal(server.calls.filter((c) => c.tool === 't3_thread_read').length, 255, 'each active thread was read once');
	// Reaping it again finds nothing active on it.
	const again = await archiveThreadsOn(CHECKOUT, server.env);
	assert.deepEqual(again, { kind: 'archived', threads: [] });
});

// Case differs on Windows between T3's path and git's.
await withServer([on('a', { worktreePath: 'c:/users/shay/work/wt/jeweleryx-rounds/T3-AAAA' })], {}, async (server) => {
	const outcome = await archiveThreadsOn(CHECKOUT, server.env);
	assert.equal(outcome.kind, 'archived');
	assert.equal(archivedIds(server), process.platform === 'win32' ? 'a' : '', 'only on Windows is it the same checkout');
});

// The calling thread is on the checkout: nothing is archived, not even its siblings.
await withServer([on('me'), on('sibling')], { current: 'me' }, async (server) => {
	const outcome = await archiveThreadsOn(CHECKOUT, server.env);
	assert.equal(outcome.kind, 'own-thread');
	assert.equal(archivedIds(server), '');
});

// A thread whose read fails might be on the checkout: nothing is archived.
await withServer([on('a'), on('b', { worktreePath: OTHER, readFails: `Thread b is not readable with ${FIXTURE_TOKEN}` })], {}, async (server) => {
	const outcome = await archiveThreadsOn(CHECKOUT, server.env);
	assert.equal(outcome.kind, 'refused');
	assert.match(outcome.kind === 'refused' ? outcome.why : '', /none was archived: t3_thread_read b was refused: Thread b is not readable with \[redacted\]/, 'the server\'s words, without the credential');
	assert.doesNotMatch(JSON.stringify(outcome), new RegExp(FIXTURE_TOKEN));
	assert.equal(archivedIds(server), '');
});

// An archive T3 refuses stops there; the ones before it stay archived, and the outcome names them.
await withServer([on('parent'), on('child-1', { parent: 'parent' }), on('child-2', { parent: 'parent', archiveFails: 'Thread child-2 cannot be archived: it is running' })], {}, async (server) => {
	const outcome = await archiveThreadsOn(CHECKOUT, server.env);
	assert.equal(outcome.kind, 'refused');
	if (outcome.kind !== 'refused') return;
	assert.match(outcome.why, /t3_thread_organize archive child-2 was refused: Thread child-2 cannot be archived: it is running \(thread "thread child-2"\)/);
	assert.ok(['', 'child-1'].includes(archivedIds(server)), 'the parent was not archived over an open child');
	assert.equal(outcome.archived.length, archivedIds(server) ? 1 : 0, 'the outcome names what was archived');
	assert.equal(server.calls.filter((c) => c.tool === 't3_thread_organize').length, outcome.archived.length + 1, 'no archive was tried after the refusal');
});

// A server that is not there, or refuses the credential: refused, with no endpoint or token in the text.
{
	const outcome = await archiveThreadsOn(CHECKOUT, { T3_MCP_URL: 'http://127.0.0.1:9/mcp?thread=secret-endpoint', T3_MCP_BEARER_TOKEN: 'secret-token' });
	assert.equal(outcome.kind, 'refused');
	assert.doesNotMatch(JSON.stringify(outcome), /secret-endpoint|secret-token|127\.0\.0\.1/);
}
await withServer([on('a')], {}, async (server) => {
	const outcome = await archiveThreadsOn(CHECKOUT, { ...server.env, T3_MCP_BEARER_TOKEN: 'wrong' });
	assert.equal(outcome.kind, 'refused');
	assert.match(outcome.kind === 'refused' ? outcome.why : '', /authorization was refused/);
	assert.equal(archivedIds(server), '');
});

// One archiver reads the server once for many checkouts (wf reap --released).
await withServer([on('a'), on('b', { worktreePath: OTHER }), { id: 'c', title: 'c', worktreePath: 'C:/Users/Shay/work/wt/jeweleryx-rounds/t3-cccc' }], {}, async (server) => {
	const archiver = t3ThreadArchiver(server.env);
	assert.equal((await archiver.archiveOn(CHECKOUT)).kind, 'archived');
	assert.equal((await archiver.archiveOn(OTHER)).kind, 'archived');
	assert.equal(archivedIds(server), 'a,b');
	assert.equal(server.calls.filter((c) => c.tool === 't3_thread_read').length, 3, 'three threads read in all, not six');
});
