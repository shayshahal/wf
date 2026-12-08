import assert from 'node:assert/strict';
import { pendingCompletion, sectionSha, sectionsOf, trackerCompletionGap } from './post-completion.ts';
import { isTicketless } from './tracker-id.ts';
import type { State } from '../../src/round/state.ts';

const delivery = {url:'https://github.com/o/r/pull/191',head:'a'.repeat(40),contentSha:'tree:'+'b'.repeat(40)};
const note = (keys: string[]) => keys.map((key) => `## ${key} (posted)\nnotification\npictures: none\nPR: ${delivery.url}\n`).join('\n');
const text = note(['X-1', 'X-2']);
const sections = sectionsOf(text);
const completed: State = {step:'merged',ids:['X-1','X-2'],delivery,post_completion:{delivery,sections:sections.map((s)=>({key:s.key,sha:sectionSha(s)}))}};
assert.equal(trackerCompletionGap(completed,text),null);
assert.match(trackerCompletionGap({...completed,post_completion:undefined},text) ?? '',/pending/);
assert.match(trackerCompletionGap({...completed,delivery:undefined},text) ?? '',/receipt missing/);
assert.match(trackerCompletionGap(completed,null) ?? '',/unknown/);
assert.match(trackerCompletionGap(completed,note(['X-1'])) ?? '',/missing/);
assert.match(trackerCompletionGap(completed,note(['X-1','X-1'])) ?? '',/unknown/);
assert.match(trackerCompletionGap(completed,text.replaceAll('/pull/191','/pull/1910')) ?? '',/pending/);
assert.match(trackerCompletionGap(completed,text.replace('## X-1 (posted)','## X-1')) ?? '',/pending/);
assert.match(trackerCompletionGap({...completed,delivery:{...delivery,head:'d'.repeat(40)}},text) ?? '',/pending/);
assert.match(trackerCompletionGap({...completed,delivery:{...delivery,contentSha:'tree:'+'e'.repeat(40)}},text) ?? '',/pending/);
assert.equal(trackerCompletionGap({...completed,step:'pr',delivery:undefined},text),null,'OPEN never requires delivered status');
assert.equal(trackerCompletionGap(completed,text.replace(/\n/g,'\r\n')),null,'legacy CRLF retains exact section meaning');
// Every subset of acknowledgements leaves exactly the other tickets pending; section order is irrelevant.
for(let mask=0;mask<16;mask++) {
	const keys=['X-1','X-2','X-3','X-4'];
	const text=note(keys);
	const acknowledged=sectionsOf(text).filter((_,n)=>mask & (1<<n)).map((s)=>({key:s.key,sha:sectionSha(s)}));
	const state: State={step:'merged',ids:keys,delivery,...(acknowledged.length?{post_completion:{delivery,sections:acknowledged}}:{})};
	assert.deepEqual(pendingCompletion(state,text).map((s)=>s.key),keys.filter((_,n)=>!(mask & (1<<n))));
	assert.equal(trackerCompletionGap(state,text)===null,mask===15);
	assert.equal(trackerCompletionGap(state,note([...keys].reverse()))===null,mask===15);
}
// A ticketless round (no ids, no key in id/round/branch) has no note to complete; a key anywhere is a ticket (#234).
assert.equal(trackerCompletionGap({step:'merged',id:'chore/x',round:'chore/x',delivery},null),null,'ticketless merged round has no tracker completion');
assert.equal(trackerCompletionGap({step:'merged',id:'JX-1934',round:'fix/jx-1934-thing',ticketless:true,delivery},null),null,'a round wf ticket none cleared has no tracker completion');
assert.match(trackerCompletionGap({step:'merged',id:'fix/JX-1534-gap',round:'fix/JX-1534-gap',delivery},null) ?? '',/unknown/,'a key in the branch still needs its note');
for (const [state, branch, expected] of [
	[{ id: 'chore/verify-suite-in-round' }, undefined, true],
	[{ round: 'chore/verify-suite-in-round' }, 'chore/verify-suite-in-round', true],
	[{}, undefined, true],
	[{ id: 'fix/jx-1449' }, undefined, false],
	[{ id: 'chore/x', round: 'fix/JX-1534-gap' }, undefined, false],
	[{ id: 'chore/x' }, 'fix/JX-1534-gap', false],
	[{ id: 'chore/x', ids: [] }, undefined, false],
	[{ id: 'JX-1534', ids: ['JX-1534'] }, undefined, false],
	[null, undefined, false],
	[{ id: 'chore/verify-tool-gaps-2' }, 'chore/verify-tool-gaps-2', true],
	[{ id: 'jx-274-short-pages-min-height' }, undefined, false],
	[{ id: 'feat/foo-JX-12' }, undefined, false],
	// Only JX keys name a ticket (#275 follow-up): `bz-0` and other `<word>-<n>` do not.
	[{ id: 'docs/bz-0-cr-einat-answers' }, 'docs/bz-0-cr-einat-answers', true],
	[{ id: 'chore/abc-12-x' }, 'chore/abc-12-x', true],
	[{ id: 'fix/BJEW-12-old' }, undefined, true],
	[{ id: 'feat/fooJX-12' }, undefined, true],
	[{ id: 'docs/jx-0-notes' }, undefined, false],
	// `wf ticket none`: no ticket, whatever the id or branch names.
	[{ id: 'JX-1934', ticketless: true }, 'fix/jx-1934-thing', true],
] as const) assert.equal(isTicketless(state, branch), expected, JSON.stringify([state, branch]));
console.log('tracker completion routing, identity and acknowledgement subset checks green');
