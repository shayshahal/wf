// The wf record a Pi session writes to its Rex pane: pure mapping from round state, and the extension
// shell against a real Git checkout with a captured stdout. No live Rex or Pi.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import rexRoundStatus, { formatRoundRecord, roundBadge } from './rex-round-status.ts';

// The shell's checks capture stdout, so results print through the real writer.
const realWrite = process.stdout.write.bind(process.stdout);
let passed = 0;
function check(name: string, fn: () => void) { fn(); passed++; realWrite(`  ok ${name}
`); }
const decode = (sequence: string) => Object.fromEntries(sequence.replace(/^\x1b\]7501;/, '').replace(/\x1b\\$/, '').split(':').map((p) => p.split('=') as [string, string]));

check('a round waiting on Shay is blocked: question with an open question, permission otherwise', () => {
	assert.deepEqual(roundBadge({ id: 'BJEW-1', step: 'agree', waiting_on: 'user' }), { state: 'blocked', kind: 'permission', message: 'BJEW-1: waiting on you (agree)' });
	assert.equal(roundBadge({ id: 'BJEW-1', step: 'build', waiting_on: 'user', questions: [{ to: 'user', text: 'secret detail' }] })?.kind, 'question');
	assert.doesNotMatch(roundBadge({ id: 'BJEW-1', step: 'build', waiting_on: 'user', questions: [{ text: 'secret detail' }] })!.message, /secret/);
});
check('held is idle; running, agent waits and non-rounds report nothing', () => {
	assert.deepEqual(roundBadge({ round: 'r', step: 'held' }), { state: 'idle', message: 'r: held' });
	for (const s of [{ step: 'build', waiting_on: null }, { step: 'review', waiting_on: 'agent' }, null, {}, 'x', { waiting_on: 'user' }]) assert.equal(roundBadge(s), null);
});
check('the record is a child (id=wf) of Pi\'s, with base64 one-line text, and a null badge clears only it', () => {
	const fields = decode(formatRoundRecord({ state: 'blocked', kind: 'question', message: 'a\nb' }));
	assert.equal(fields.state, 'blocked'); assert.equal(fields.id, 'wf'); assert.equal(fields.app, 'wf'); assert.equal(fields.kind, 'question');
	assert.equal(Buffer.from(fields.msg, 'base64').toString('utf8'), 'a b');
	assert.equal(formatRoundRecord(null), '\x1b]7501;state=clear:id=wf\x1b\\');
	assert.equal(decode(formatRoundRecord({ state: 'idle', message: 'r: held' })).kind, undefined);
});

const root = mkdtempSync(join(tmpdir(), 'wf rex status '));
const writes: string[] = [];
const savedBlock = process.env.REX_BLOCK;
try {
	execFileSync('git', ['init', '-q', '-b', 'main', root]);
	mkdirSync(join(root, '.wf'));
	const save = (state: unknown) => writeFileSync(join(root, '.wf', 'state.json'), JSON.stringify(state));
	const harness = (env: string | undefined, mode = 'tui') => {
		if (env === undefined) delete process.env.REX_BLOCK; else process.env.REX_BLOCK = env;
		const handlers = new Map<string, (event: unknown, ctx: { cwd: string; mode?: string }) => unknown>();
		rexRoundStatus({ on: (event, handler) => { handlers.set(event, handler); } });
		const fire = (event: string) => handlers.get(event)?.({}, { cwd: join(root), mode });
		return { fire, registered: handlers.size };
	};
	process.stdout.write = ((chunk: string | Uint8Array) => { writes.push(String(chunk)); return true; }) as typeof process.stdout.write;
	check('outside Rex the extension registers nothing', () => {
		assert.equal(harness(undefined).registered, 0);
	});
	check('in print mode it writes nothing', () => {
		save({ id: 'R-1', step: 'agree', waiting_on: 'user' }); writes.length = 0;
		const h = harness('block:x', 'print'); h.fire('session_start'); h.fire('agent_settled');
		assert.equal(writes.length, 0);
	});
	check('it reports a wait, stays quiet while unchanged, and clears once the wait resolves and on shutdown', () => {
		save({ id: 'R-1', step: 'agree', waiting_on: 'user' }); writes.length = 0;
		const h = harness('block:x'); h.fire('session_start');
		assert.equal(writes.length, 1); assert.equal(decode(writes[0]).state, 'blocked');
		h.fire('agent_settled'); assert.equal(writes.length, 1);
		save({ id: 'R-1', step: 'build', waiting_on: null }); h.fire('agent_settled');
		assert.equal(writes.at(-1), formatRoundRecord(null));
		save({ id: 'R-1', step: 'review', waiting_on: 'user' }); h.fire('agent_settled'); assert.equal(decode(writes.at(-1)!).state, 'blocked');
		h.fire('session_shutdown'); assert.equal(writes.at(-1), formatRoundRecord(null));
	});
	check('a checkout without a round never writes, not even a clear', () => {
		rmSync(join(root, '.wf'), { recursive: true }); writes.length = 0;
		const h = harness('block:x'); h.fire('session_start'); h.fire('agent_settled'); h.fire('session_shutdown');
		assert.equal(writes.length, 0);
	});
} finally {
	process.stdout.write = realWrite;
	if (savedBlock === undefined) delete process.env.REX_BLOCK; else process.env.REX_BLOCK = savedBlock;
	rmSync(root, { recursive: true, force: true });
}
console.log(`${passed} Rex round-status checks green; captured stdout, not a live Rex tab`);
