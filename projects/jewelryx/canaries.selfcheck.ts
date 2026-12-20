// Checks canaryVerdict (verify's output → a verdict) and canaryGap (when the flow canaries hold delivery).
import { canaryGap, canaryVerdict, needsCanaries } from './canaries.ts';
import type { CanaryRecord } from './canaries.ts';

let failed = 0;
const check = (name: string, ok: boolean, detail = '') => { if (!ok) { failed++; console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`); } };

// verify's own lines (docs/agents/verify-jewelryx/verify-suite.mjs), as a 2026-12-20 run printed them.
const A = '[marketplace] › marketplace-auction.spec.ts › MKT-030-auc-bid-notify — a raise updates the seller';
const B = '[user-orders] › orders-placed.spec.ts › ORD-015-int-processing — J-PL-INT opens at «הזמנה בטיפול»';
const green = ['test list verification/smoke/flow-canaries.txt: 25 ids, each matched', '25 tests · 25 passed · 0 failed · 0 flaky · 0 skipped/did not run · 655 s', '', 'no failures: nothing to compare with the base'].join('\n');
const compared = (verdicts: string[], counts: string) => ['25 tests · 23 passed · 2 failed · 0 flaky · 0 skipped/did not run · 700 s', `FAILED ${A}`, '       Error: bid-accepted-dialog', `FAILED ${B}`, '       Error: cart toast', '', 'failure                                                       verdict', ...verdicts, '', counts].join('\n');

const v1 = canaryVerdict(green, 0);
check('a green run is green', v1.kind === 'green' && v1.summary.startsWith('25 tests'), JSON.stringify(v1));

const v2 = canaryVerdict(compared([`NEW ${A}`, '      → NEW — not failing on base (base: passed)', `    ${B}`, '      → already failing on base (base: failed: cart toast)'], '1 new · 1 already failing on base · 0 not on base · 0 no base verdict'), 1);
check('a canary green on the base and red here is new; the other is the base\'s', v2.kind === 'new' && v2.fresh.length === 1 && v2.fresh[0] === A && v2.kind === 'new' && v2.baseRed.length === 1 && v2.baseRed[0] === B, JSON.stringify(v2));

const v3 = canaryVerdict(compared([`    ${A}`, '      → already failing on base', `    ${B}`, '      → already failing on base'], '0 new · 2 already failing on base · 0 not on base · 0 no base verdict'), 0);
check('reds the base shares are not new', v3.kind === 'base-red' && v3.baseRed.length === 2, JSON.stringify(v3));

const v4 = canaryVerdict(compared([`    ${A}`, '      → no base verdict', `    ${B}`, '      → already failing on base'], '0 new · 1 already failing on base · 0 not on base · 1 no base verdict'), 2);
check('a missing base verdict is no verdict', v4.kind === 'unknown', JSON.stringify(v4));

const v5 = canaryVerdict('control-jewelryx verify: --test-list verification/smoke/flow-canaries.txt: 1 of 25 ids match no test (renamed, moved or removed?); nothing ran:\n  [x] › y › z', 2);
check('a list that matches no test is no verdict, and says why', v5.kind === 'unknown' && v5.summary.includes('[x] › y › z'), JSON.stringify(v5));

const v6 = canaryVerdict('control-jewelryx verify: no stack URLs: set B2B_URL …', 2);
check('a run with no stack is no verdict', v6.kind === 'unknown' && v6.summary.includes('no stack URLs'), JSON.stringify(v6));

check('product code needs the canaries', needsCanaries(['packages/frontend/b2b/src/routes/cart/+page.svelte']));
check('a helper needs the canaries', needsCanaries(['verification/tests/support/cart-pay.ts']));
check('the suite seed needs the canaries', needsCanaries(['JewelryX-Tools/Doc-to-Tests/gate/seed-b2b-owner.py']));
check('docs alone need none', !needsCanaries(['docs/agents/jira.md', 'AGENTS.md']));

const record = (verdict: CanaryRecord['verdict'], content = 'tree:abc'): CanaryRecord => ({ ts: '2026-12-20T00:00:00Z', base: 'origin/refactor/business-transactions', mergeBase: 'a7038afac9', content, verdict });
const product = ['packages/backend/app/x.py'];
check('no list in the checkout: no gate', canaryGap({ hasList: false, changed: product, record: null, content: 'tree:abc' }) === null);
check('a docs-only round: no gate', canaryGap({ hasList: true, changed: ['docs/x.md'], record: null, content: 'tree:abc' }) === null);
const g1 = canaryGap({ hasList: true, changed: product, record: null, content: 'tree:abc' });
check('never ran: refused, naming wf canaries', !!g1 && g1.includes('wf canaries'), String(g1));
const g2 = canaryGap({ hasList: true, changed: product, record: record({ kind: 'green', summary: '' }, 'tree:old'), content: 'tree:new' });
check('ran on other code: refused', !!g2 && g2.includes('other code'), String(g2));
check('green on this code: delivers', canaryGap({ hasList: true, changed: product, record: record({ kind: 'green', summary: '' }), content: 'tree:abc' }) === null);
check('red only where the base is red too: delivers', canaryGap({ hasList: true, changed: product, record: record({ kind: 'base-red', summary: '', baseRed: [B] }), content: 'tree:abc' }) === null);
const g3 = canaryGap({ hasList: true, changed: product, record: record({ kind: 'new', summary: '', fresh: [A], baseRed: [] }), content: 'tree:abc' });
check('a new red: refused, naming the test', !!g3 && g3.includes(A) && g3.includes('green on origin/refactor/business-transactions'), String(g3));
const g4 = canaryGap({ hasList: true, changed: product, record: record({ kind: 'unknown', summary: 'no stack URLs' }), content: 'tree:abc' });
check('no verdict: refused', !!g4 && g4.includes('no verdict'), String(g4));
check('an unreadable identity: refused', canaryGap({ hasList: true, changed: product, record: record({ kind: 'green', summary: '' }), content: null }) !== null);

if (failed) { console.log(`${failed} FAILURE(S)`); process.exit(1); }
console.log('canaries: all checks passed');
