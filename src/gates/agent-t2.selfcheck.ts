// agent-t2.selfcheck.ts — node src/gates/agent-t2.selfcheck.ts → exit 0 when green.
// Which round bases let an independent agent do T2 (project.ts agentT2Bases); every other base keeps the person's.
import assert from 'node:assert/strict';
import { agentT2Rule } from './agent-t2.ts';
import { agentT2Bases, baseBranch } from '../project.ts';

// The project's own rule: Shay's ruling of 2026-12-07 covers the refactor branch's rounds, not dev.
assert.deepEqual(agentT2Bases, ['refactor/business-transactions']);
assert.equal(agentT2Rule('origin/refactor/business-transactions'), 'refactor/business-transactions');
assert.equal(agentT2Rule('refactor/business-transactions'), 'refactor/business-transactions');
for (const base of [null, undefined, '', 'origin/dev', 'dev', `origin/${baseBranch}`, 'origin/v1.1', 'origin/refactor/business-transactions-2', 'origin/refactor/other'])
	assert.equal(agentT2Rule(base), null, `base ${String(base)} keeps the person's T2`);

// A glob names a family of bases; a name with regex characters matches only itself.
assert.equal(agentT2Rule('origin/refactor/x', ['refactor/*']), 'refactor/*');
assert.equal(agentT2Rule('origin/v1.1', ['v1.1']), 'v1.1');
assert.equal(agentT2Rule('origin/v1x1', ['v1.1']), null);
// No entry: T2 is the person's everywhere, the project base included.
assert.equal(agentT2Rule('origin/dev', []), null);
assert.equal(agentT2Rule(null, []), null);
console.log('agent-t2: green');
