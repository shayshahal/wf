// Real machine entry + real Git, with a filesystem-backed external `hc` peer. No live Herdr window or terminals.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { herdrAgentArgv, herdrRunArgv, herdrTerminalFor, herdrTerminals, herdrWorkspaceHandoff, insideHerdr } from './herdr-workspaces.ts';
import { sessionOpener } from './opener.ts';

const root = mkdtempSync(join(tmpdir(), 'wf herdr peer '));
const repo = join(root, 'repo');
const checkout = join(root, "existing $ ' checkout");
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
	mkdirSync(join(checkout, 'sub'));
	const authority = git('worktree', 'list', '--porcelain');
	type Term = { address: string; name: string; labels: Record<string, string> };
	const fresh = (mode = 'good', terminals: Term[] = [{ address: 't1', name: '', labels: {} }]) => ({ mode, terminals, runs: 0, lists: 0, runArgv: [] as string[] });
	const save = (value: unknown) => writeFileSync(stateFile, JSON.stringify(value));
	const state = () => JSON.parse(readFileSync(stateFile, 'utf8'));
	// A renamed real Node executable speaks the CLI through a preload (as in the Rex check), so argv
	// crosses shell:false on Windows with spaces, quotes and metacharacters intact.
	const executable = join(bin, process.platform === 'win32' ? 'hc.exe' : 'hc');
	copyFileSync(process.execPath, executable); chmodSync(executable, 0o755);
	writeFileSync(peer, `import {basename} from 'node:path'; import {readFileSync,writeFileSync} from 'node:fs';
if (basename(process.execPath).toLowerCase().startsWith('hc')) {
 const file=${JSON.stringify(stateFile)}; const s=JSON.parse(readFileSync(file,'utf8')); const a=[basename(process.argv[1]),...process.argv.slice(2)];
 const fail=()=>{writeFileSync(file,JSON.stringify(s));console.error('private-provider-detail-must-not-leak');process.exit(1);};
 const reply=(v)=>{writeFileSync(file,JSON.stringify(s));console.log(JSON.stringify(v));process.exit(0);};
 const labels=(args)=>{const out={};const end=args.indexOf('--');const head=end<0?args:args.slice(0,end);for(let i=0;i<head.length;i++)if(head[i]==='--label'){const [k,...v]=head[i+1].split('=');out[k]=v.join('=');}return out;};
 if(s.mode==='unavailable')fail();
 if(a[0]==='ls'){s.lists++; if(s.mode==='bad-ls')reply({terminals:'nope'}); const want=labels(a); reply({hidden_finished:0,terminals:s.terminals.filter(t=>Object.entries(want).every(([k,v])=>t.labels[k]===v)).map(({address,name})=>({address,name,state:'live'}))});}
 if(a[0]==='run'){s.runs++;s.runArgv=a; const address='t'+(100+s.runs); const name=a[a.indexOf('--name')+1]; s.terminals.push({address,name,labels:labels(a)}); if(s.mode==='lost')fail(); if(s.mode==='bad-ack')reply({}); reply({address,name,state:'live'});}
 fail();
}
`);
	const env = { ...process.env, HC_TERMINAL_ID: 't7', REX_BLOCK: '', PI_PROVIDER: 'fixture-provider', PI_MODEL: 'fixture-model', PATH: `${bin}${delimiter}${process.env.PATH}`, NODE_OPTIONS: `--import=${pathToFileURL(peer).href}` };
	const invoke = (argv: string[], extra: NodeJS.ProcessEnv = {}, target = entry) => spawnSync(process.execPath, [target, ...argv], { cwd: repo, env: { ...env, ...extra }, encoding: 'utf8', timeout: 30_000 });
	const output = (result: ReturnType<typeof invoke>) => `${result.stdout}\n${result.stderr}`;
	const slash = (p: string) => p.replace(/\\/g, '/');
	check('pure: names, labels, run argv, ls parse and the Herdr-terminal test', () => {
		const agent = herdrTerminalFor('C:/wt/jeweleryx/fix-jx-1865', 'agent');
		assert.deepEqual(agent, { space: 'wf-fix-jx-1865', name: 'round-fix-jx-1865', labels: ['herdr.space=wf-fix-jx-1865', 'wf.checkout=C:/wt/jeweleryx/fix-jx-1865', 'wf.kind=agent'] });
		assert.equal(herdrTerminalFor('C:\\wt\\jeweleryx\\fix-jx-1865', 'shell').name, 'shell-fix-jx-1865');
		assert.equal(herdrTerminalFor('C:\\wt\\jeweleryx\\fix-jx-1865', 'shell').space, agent.space, 'agent and shell share one space');
		const run = herdrRunArgv('C:/wt/x/y', 'agent');
		assert.deepEqual(run.slice(0, 5), ['run', '--bg', '--json', '--no-parent', '--no-notify']);
		assert.deepEqual(run.slice(run.indexOf('--') + 1, run.indexOf('--') + 2), ['pi']); assert.match(run.at(-1)!, /run wf next \(wfk next\) from this worktree/);
		assert.ok(!herdrRunArgv('C:/wt/x/y', 'shell').includes('--'), 'a shell runs hc\'s default program');
		assert.deepEqual(herdrAgentArgv('C:/wt/x', { PI_PROVIDER: 'anthropic', PI_MODEL: 'claude-opus-5-5' }).slice(0, 6), ['pi', '--provider', 'anthropic', '--model', 'claude-opus-5-5', '--']);
		assert.deepEqual(herdrAgentArgv('C:/wt/x', { PI_PROVIDER: 'anthropic' }).slice(0, 2), ['pi', '--']);
		for (const p of ['C:/Users/Shay/work/wt/jeweleryx/fix-jx-1865-auction-very-long-branch-name', "existing $ ' checkout", '/']) for (const k of ['agent', 'shell'] as const) assert.match(herdrTerminalFor(p, k).name, /^[a-z][a-z0-9_-]{0,31}$/);
		assert.deepEqual(herdrTerminals({ terminals: [{ address: 't1', name: 'a' }, { address: 't2' }] }), [{ address: 't1', name: 'a' }, { address: 't2', name: '' }]);
		for (const bad of [null, [], {}, { terminals: 'x' }, { terminals: [{ name: 'a' }] }]) assert.equal(herdrTerminals(bad), null);
		assert.equal(insideHerdr({}), false); assert.equal(insideHerdr({ HC_TERMINAL_ID: 't7' }), true);
	});
	check('opener keeps the Pi session and, inside Herdr, the hc terminal', () => {
		assert.equal(sessionOpener({}), null);
		assert.deepEqual(sessionOpener({ PI_SESSION_ID: 's1' }), { session: 's1' });
		assert.deepEqual(sessionOpener({ PI_SESSION_ID: 's1', HC_TERMINAL_ID: 't7' }), { session: 's1', hc_terminal: 't7' });
	});
	check('machine command discoverable; kit has no Herdr dependency', () => {
		assert.match(invoke(['--help']).stdout, /\|herdr\b/);
		assert.doesNotMatch(invoke(['--help'], {}, kit).stdout, /\|herdr\b/);
	});
	check('outside Herdr never calls hc', () => {
		save(fresh()); const r = invoke(['herdr', 'open', checkout], { HC_TERMINAL_ID: '' }); assert.equal(r.status, 1); assert.match(output(r), /not inside Herdr/); assert.equal(state().lists, 0);
	});
	check('open starts the agent in the background, with no parent, in the checkout\'s space; a repeated open reuses it', () => {
		save(fresh()); const first = invoke(['herdr', 'open', checkout]); assert.equal(first.status, 0, output(first));
		const opened = JSON.parse(first.stdout); assert.equal(opened.disposition, 'opened'); assert.equal(opened.what, 'agent'); assert.equal(opened.terminal.address, 't101');
		const argv = state().runArgv as string[];
		for (const flag of ['--bg', '--no-parent']) assert.ok(argv.includes(flag), flag);
		assert.equal(slash(argv[argv.indexOf('--cwd') + 1]).toLowerCase(), slash(checkout).toLowerCase());
		assert.equal(argv[argv.indexOf('--') + 1], 'pi');
		assert.equal(argv[argv.indexOf('--provider') + 1], 'fixture-provider'); assert.equal(argv[argv.indexOf('--model') + 1], 'fixture-model');
		assert.ok(argv.some((a) => a.startsWith('herdr.space=wf-')));
		const again = invoke(['herdr', 'open', checkout]); assert.equal(again.status, 0, output(again)); assert.equal(JSON.parse(again.stdout).disposition, 'reused'); assert.equal(state().runs, 1);
	});
	check('--shell opens a shell beside the agent in the same space, and is reused on its own', () => {
		save(fresh()); assert.equal(invoke(['herdr', 'open', checkout]).status, 0);
		const sh = invoke(['herdr', 'open', checkout, '--shell']); assert.equal(sh.status, 0, output(sh));
		const opened = JSON.parse(sh.stdout); assert.equal(opened.disposition, 'opened'); assert.equal(opened.what, 'shell'); assert.equal(state().runs, 2);
		assert.ok(!(state().runArgv as string[]).includes('pi'));
		assert.equal(JSON.parse(invoke(['herdr', 'open', checkout, '--shell']).stdout).disposition, 'reused'); assert.equal(state().runs, 2);
	});
	check('relative and case path aliases reuse the same terminal', () => {
		save(fresh()); assert.equal(invoke(['herdr', 'open', join('..', "existing $ ' checkout")]).status, 0);
		const alias = process.platform === 'win32' ? checkout.toUpperCase() : checkout;
		const r = invoke(['herdr', 'open', alias]); assert.equal(r.status, 0, output(r)); assert.equal(state().runs, 1);
	});
	check('missing, unregistered, subfolder paths and unsupported actions never start a terminal', () => {
		for (const argv of [['herdr', 'open', join(root, 'missing')], ['herdr', 'open', root], ['herdr', 'open', join(checkout, 'sub')], ['herdr', 'create', checkout], ['herdr', 'open'], ['herdr', 'open', checkout, '--focus'], ['herdr', 'list']]) {
			save(fresh()); const r = invoke(argv); assert.equal(r.status, 1, output(r)); assert.equal(state().runs, 0); assert.ok(!existsSync(join(root, 'missing')));
		}
	});
	check('a malformed ls, duplicates and an unavailable hc refuse without leaking detail', () => {
		const dup = (n: string) => ({ address: n, name: n, labels: { 'wf.checkout': slash(checkout), 'wf.kind': 'agent' } });
		// The duplicate fixture must match the checkout path wf resolves; on Windows realpath may change case, so take it from a first open.
		save(fresh()); invoke(['herdr', 'open', checkout]); const real = (state().terminals as Term[]).at(-1)!.labels['wf.checkout'];
		for (const fixture of [fresh('bad-ls'), fresh('unavailable'), fresh('good', [{ ...dup('t1'), labels: { 'wf.checkout': real, 'wf.kind': 'agent' } }, { ...dup('t2'), labels: { 'wf.checkout': real, 'wf.kind': 'agent' } }])]) {
			save(fixture); const r = invoke(['herdr', 'open', checkout]); assert.equal(r.status, 1, output(r)); assert.equal(state().runs, 0); assert.doesNotMatch(output(r), /private-provider-detail/);
		}
	});
	check('a lost or malformed start reply is uncertain, never retried, and reused on the next open', () => {
		for (const mode of ['lost', 'bad-ack']) {
			save(fresh(mode)); const r = invoke(['herdr', 'open', checkout]); assert.equal(r.status, 1, output(r)); assert.match(output(r), /uncertain/); assert.equal(state().runs, 1);
			save({ ...state(), mode: 'good' }); const retry = invoke(['herdr', 'open', checkout]); assert.equal(retry.status, 0, output(retry)); assert.equal(JSON.parse(retry.stdout).disposition, 'reused'); assert.equal(state().runs, 1);
		}
	});
	check('opening does not change Git identity', () => {
		assert.equal(git('worktree', 'list', '--porcelain'), authority);
	});
	check('handoff is inert outside Herdr; inside it, leads with wfk herdr open, then the shell, names the reap step, and keeps a native binding first', () => {
		assert.equal(herdrWorkspaceHandoff({}), null);
		const handoff = herdrWorkspaceHandoff({ HC_TERMINAL_ID: 't7' }); assert.ok(handoff); const text = handoff(checkout);
		const open = text.indexOf(JSON.stringify(['wfk', 'herdr', 'open', slash(checkout)]));
		const shell = text.indexOf(JSON.stringify(['wfk', 'herdr', 'open', slash(checkout), '--shell']));
		assert.ok(open > 0 && shell > open, text);
		assert.match(text, /not opened by wf/); assert.match(text, /does not take focus/); assert.match(text, /EPERM/); assert.match(text, /hc kill round-/);
		const native = herdrWorkspaceHandoff({ HC_TERMINAL_ID: 't7', T3_MCP_URL: 'http://unused', T3_MCP_BEARER_TOKEN: 'fixture-secret' }); assert.ok(native);
		assert.ok(native(checkout).indexOf('T3 Code') < native(checkout).indexOf('Herdr (not opened')); assert.doesNotMatch(native(checkout), /fixture-secret/);
	});
	console.log(`${passed} existing-checkout Herdr checks green; controlled hc peer, not a live window/focus claim`);
} finally { rmSync(root, { recursive: true, force: true }); }
