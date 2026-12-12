// Real machine entry + real Git, with a filesystem-backed external Rex CLI peer. No live tabs or focus.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { insideRex, reviewerAgentName, rexReviewerHandoff, roundAgentName, rexTabLabel, rexTabsLabelled, rexWorkspaceHandoff } from './rex-workspaces.ts';

const root = mkdtempSync(join(tmpdir(), 'wf rex peer '));
const repo = join(root, 'repo');
const checkout = join(root, "existing $ ' checkout");
const detached = join(root, 'detached');
const bin = join(root, 'bin');
const peer = join(root, 'peer.mjs');
const stateFile = join(root, 'peer.json');
const entry = fileURLToPath(new URL('../wf.mjs', import.meta.url));
const kit = fileURLToPath(new URL('../../wf.mjs', import.meta.url));
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let passed = 0;
function check(name: string, fn: () => void) { fn(); passed++; console.log(`  ok ${name}`); }
try {
	mkdirSync(repo); mkdirSync(bin);
	git('init', '-q', '-b', 'main');
	git('-c', 'user.name=wf', '-c', 'user.email=wf@test', 'commit', '--allow-empty', '-qm', 'fixture');
	git('worktree', 'add', '-b', 'fixture-existing', checkout);
	git('worktree', 'add', '--detach', detached);
	mkdirSync(join(checkout, 'sub'));
	const authority = git('worktree', 'list', '--porcelain');
	const head = git('rev-parse', 'HEAD');
	const label = 'wf:fixture-existing';
	const fresh = (mode = 'good', windows: { window_id: string; label: string }[] = [{ window_id: 'window:home', label: 'shell' }]) => ({ mode, windows, opens: 0, inspects: 0 });
	const save = (value: unknown) => writeFileSync(stateFile, JSON.stringify(value));
	const state = () => JSON.parse(readFileSync(stateFile, 'utf8'));
	// A renamed real Node executable speaks the CLI through a preload, so argv crosses shell:false on
	// Windows with spaces, quotes and metacharacters intact. Node reads the first
	// argument as its script and resolves it to a path, so the peer takes that word back by basename.
	const executable = join(bin, process.platform === 'win32' ? 'rex.exe' : 'rex');
	copyFileSync(process.execPath, executable); chmodSync(executable, 0o755);
	writeFileSync(peer, `import {basename} from 'node:path'; import {readFileSync,writeFileSync} from 'node:fs';
if (basename(process.execPath).toLowerCase().startsWith('rex')) {
 const file=${JSON.stringify(stateFile)}; const s=JSON.parse(readFileSync(file,'utf8')); const a=[basename(process.argv[1]),...process.argv.slice(2)];
 const fail=()=>{writeFileSync(file,JSON.stringify(s));console.error('private-provider-detail-must-not-leak');process.exit(1);};
 const reply=(v)=>{writeFileSync(file,JSON.stringify(s));console.log(JSON.stringify(v));process.exit(0);};
 if(s.mode==='unavailable')fail();
 if(a[0]==='whoami') reply(s.mode==='no-session'?{}:{session_id:'session:fixture'});
 if(a[0]==='session'&&a[1]==='inspect'){s.inspects++; if(s.mode==='bad-view')reply({session_id:a[2],windows:'nope'}); reply({session_id:a[2],windows:s.windows});}
 if(a[0]==='window'&&a[1]==='new'){s.opens++;s.newArgv=a; const id='window:w'+s.opens; s.windows.push({window_id:id,label:a[2]}); if(s.mode==='lost')fail(); if(s.mode==='bad-ack')reply({}); reply({window_id:id,block_ids:['block:b'+s.opens]});}
 fail();
}
`);
	const env = { ...process.env, HC_TERMINAL_ID: '', REX_BLOCK: 'block:fixture', PATH: `${bin}${delimiter}${process.env.PATH}`, NODE_OPTIONS: `--import=${pathToFileURL(peer).href}` };
	const invoke = (argv: string[], extra: NodeJS.ProcessEnv = {}, target = entry) => spawnSync(process.execPath, [target, ...argv], { cwd: repo, env: { ...env, ...extra }, encoding: 'utf8', timeout: 30_000 });
	const output = (result: ReturnType<typeof invoke>) => `${result.stdout}\n${result.stderr}`;
	check('pure: label, discovery parse and the Rex-terminal test', () => {
		assert.equal(rexTabLabel({ path: checkout, branch: 'feat/x' }), 'wf:feat/x');
		assert.equal(rexTabLabel({ path: detached, branch: null }), 'wf:detached');
		assert.deepEqual(rexTabsLabelled({ session_id: 's', windows: [{ window_id: 'w1', label: 'wf:a' }, { window_id: 'w2', label: 'b' }] }, 'wf:a'), [{ session: 's', window: 'w1', label: 'wf:a' }]);
		for (const bad of [null, [], { windows: [] }, { session_id: 's', windows: 'x' }, { session_id: 's', windows: [{ label: 'wf:a' }] }]) assert.equal(rexTabsLabelled(bad, 'wf:a'), null);
		assert.equal(insideRex({}), false); assert.equal(insideRex({ REX_BLOCK: 'block:x' }), true);
	});
	check('machine command discoverable; kit has no Rex dependency', () => {
		assert.match(invoke(['--help']).stdout, /\|rex\b/);
		assert.doesNotMatch(invoke(['--help'], {}, kit).stdout, /\|rex\b/);
	});
	check('outside Rex never calls the CLI', () => {
		save(fresh()); const r = invoke(['rex', 'open', checkout], { REX_BLOCK: '' }); assert.equal(r.status, 1); assert.match(output(r), /not inside Rex/); assert.equal(state().inspects, 0);
	});
	check('open is background-only, in the caller\'s session, and a repeated open reuses the one tab', () => {
		save(fresh()); const first = invoke(['rex', 'open', checkout]); assert.equal(first.status, 0, output(first));
		const opened = JSON.parse(first.stdout); assert.equal(opened.disposition, 'opened'); assert.equal(opened.tab.label, label); assert.equal(opened.tab.session, 'session:fixture');
		const argv = state().newArgv as string[];
		assert.ok(argv.includes('--focus=false')); assert.equal(argv[argv.indexOf('-s') + 1], 'session:fixture'); assert.equal(argv[2], label);
		assert.equal(argv[argv.indexOf('-c') + 1].toLowerCase().replace(/\\/g, '/'), checkout.toLowerCase().replace(/\\/g, '/'));
		const again = invoke(['rex', 'open', checkout]); assert.equal(again.status, 0, output(again)); assert.equal(JSON.parse(again.stdout).disposition, 'reused'); assert.equal(state().opens, 1);
	});
	check('relative and case path aliases reuse the same tab', () => {
		save(fresh()); assert.equal(invoke(['rex', 'open', join('..', "existing $ ' checkout")]).status, 0);
		const alias = process.platform === 'win32' ? checkout.toUpperCase() : checkout;
		assert.equal(invoke(['rex', 'open', alias]).status, 0); assert.equal(state().opens, 1);
	});
	check('a detached checkout is labelled by its folder', () => {
		save(fresh()); const r = invoke(['rex', 'open', detached]); assert.equal(r.status, 0, output(r)); assert.equal(JSON.parse(r.stdout).tab.label, 'wf:detached');
	});
	check('missing, unregistered, subfolder and bare paths and unsupported actions never open', () => {
		for (const argv of [['rex', 'open', join(root, 'missing')], ['rex', 'open', root], ['rex', 'open', join(checkout, 'sub')], ['rex', 'create', checkout], ['rex', 'remove', checkout], ['rex', 'open'], ['rex', 'open', checkout, '--focus']]) {
			save(fresh()); const r = invoke(argv); assert.equal(r.status, 1, output(r)); assert.equal(state().opens, 0); assert.ok(!existsSync(join(root, 'missing')));
		}
	});
	check('no session, a malformed view, duplicate labels and an unavailable CLI refuse without leaking detail', () => {
		for (const fixture of [fresh('no-session'), fresh('bad-view'), fresh('unavailable'), fresh('good', [{ window_id: 'w1', label }, { window_id: 'w2', label }])]) {
			save(fixture); const r = invoke(['rex', 'open', checkout]); assert.equal(r.status, 1, output(r)); assert.equal(state().opens, 0); assert.doesNotMatch(output(r), /private-provider-detail/);
		}
	});
	check('a lost or malformed create reply is uncertain, never retried, and reused on the next open', () => {
		for (const mode of ['lost', 'bad-ack']) {
			save(fresh(mode)); const r = invoke(['rex', 'open', checkout]); assert.equal(r.status, 1, output(r)); assert.match(output(r), /uncertain/); assert.equal(state().opens, 1);
			save({ ...state(), mode: 'good' }); const retry = invoke(['rex', 'open', checkout]); assert.equal(retry.status, 0, output(retry)); assert.equal(JSON.parse(retry.stdout).disposition, 'reused'); assert.equal(state().opens, 1);
		}
	});
	check('opening does not change Git identity', () => {
		assert.equal(git('worktree', 'list', '--porcelain'), authority); assert.equal(git('rev-parse', 'HEAD'), head);
	});
	check('handoff is inert outside Rex; inside it, leads with a rex_agent start in the checkout, then the shell tab, and keeps a native binding first', () => {
		assert.equal(rexWorkspaceHandoff({}), null);
		const handoff = rexWorkspaceHandoff({ REX_BLOCK: 'block:x' }); assert.ok(handoff); const text = handoff(checkout);
		assert.match(text, /not opened by wf/); assert.match(text, /without taking focus/); assert.match(text, /not wf reap/);
		// 2026-12-06: the round's agent must start inside the worktree, and a finished one must release it (EPERM on reap).
		const start = /start a Pi agent there with the rex_agent tool: rex_agent (\{.*\})$/m.exec(text);
		assert.ok(start, text);
		const call = JSON.parse(start[1]) as Record<string, unknown>;
		assert.deepEqual([call.action, call.cwd, call.placement, call.closeWhenDone, call.name], ['start', checkout.replace(/\\/g, '/'), 'float', true, roundAgentName(checkout)]);
		assert.match(String(call.prompt), /run wf next \(wfk next\) from this worktree/);
		assert.match(text, /EPERM/);
		const shell = text.indexOf(JSON.stringify(['wfk', 'rex', 'open', checkout.replace(/\\/g, '/')]));
		assert.ok(shell > text.indexOf('rex_agent {'), 'the shell tab is the second option');
		const native = rexWorkspaceHandoff({ REX_BLOCK: 'block:x', T3_MCP_URL: 'http://unused', T3_MCP_BEARER_TOKEN: 'fixture-secret' }); assert.ok(native);
		assert.ok(native(checkout).indexOf('T3 Code') < native(checkout).indexOf('Rex (not opened')); assert.doesNotMatch(native(checkout), /fixture-secret/);
	});
	check('reviewer handoff: inert outside Rex; inside it, a rex_agent call that starts a Pi reviewer on the brief in this worktree', () => {
		assert.equal(rexReviewerHandoff({}), null);
		const handoff = rexReviewerHandoff({ REX_BLOCK: 'block:x' }); assert.ok(handoff);
		const text = handoff({ worktree: checkout, branch: 'feat/BJEW-12_Big Thing!', brief: 'wfk brief assess' })!;
		const call = JSON.parse(/rex_agent (\{.*\})$/m.exec(text)![1]) as Record<string, unknown>;
		assert.deepEqual([call.action, call.kind, call.name, call.cwd, call.closeWhenDone], ['start', undefined, 'review-bjew-12_big-thing', checkout.replace(/\\/g, '/'), true]);
		assert.match(String(call.prompt), /Run `wfk brief assess` in this worktree and do exactly what it prints/);
		assert.match(text, /ask the user to answer it in its float/); assert.match(text, /Then run wf next/);
	});
	check('reviewer and round agent names always fit rex_agent\'s name rule', () => {
		for (const b of ['main', 'feat/x', 'A/B/C', '---', 'x'.repeat(80), 'fix/ÜML', '9lives']) assert.match(reviewerAgentName(b), /^[a-z][a-z0-9_-]{0,31}$/, b);
		for (const p of ['C:/Users/Shay/work/wt/jeweleryx/fix-jx-1865-auction', 'C:\\wt\\x\\', '/', "existing $ ' checkout", 'y'.repeat(80)]) assert.match(roundAgentName(p), /^[a-z][a-z0-9_-]{0,31}$/, p);
		assert.equal(roundAgentName('C:/Users/Shay/work/wt/jeweleryx/fix-jx-1865'), 'round-fix-jx-1865');
	});
	console.log(`${passed} existing-checkout Rex checks green; controlled CLI peer, not a live UI/focus claim`);
} finally { rmSync(root, { recursive: true, force: true }); }
