// merge-card.selfcheck.ts — node merge-card.selfcheck.ts → exit 0 when green.
// Pure arms: the card's words, key and when one is due. Boundary arm: a round folder with a fake Inbox.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureMergeCard, MERGE_THREAD, mergeCardDue, mergeCardEnvelope, mergeCardKey, prNumberOf } from './merge-card.ts';
import { readState } from '../round/state.ts';
import type { QuestionInbox } from '../seams.ts';
import type { State } from '../round/state.ts';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
	console.log(cond ? `  ok   ${name}` : `  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
	if (!cond) failures++;
};

const url = 'https://github.com/o/r/pull/1163';
const head = 'a'.repeat(40);
const other = 'b'.repeat(40);

check('the PR number comes from its url', prNumberOf(url) === '1163' && prNumberOf('https://github.com/o/r') === null);
const card = mergeCardEnvelope({ worktree: '/w', url, head, ids: ['JX-1875'], title: 'newsletter no longer mails unsubscribed members', how: 'Use a merge commit.' });
check('the card is one :::action in the shared merge thread, naming the PR, its ticket and the merge rule',
	card.thread === MERGE_THREAD && /^:::action\nMerge PR #1163, JX-1875: newsletter no longer mails unsubscribed members\n/.test(card.body) && card.body.includes('Use a merge commit.') && card.body.includes(`Where: ${url}\n:::`) && card.subject.startsWith('Merge PR #1163'), card.body);
check('without a title the card names the ticket ids only', mergeCardEnvelope({ worktree: '/w', url, head, ids: ['JX-1', 'JX-2'], title: null, how: '' }).subject === 'Merge PR #1163, JX-1, JX-2');
check('the key is stable for one head and changes with a repaired head', mergeCardKey('/w', url, head) === mergeCardKey('/w', url, head) && mergeCardKey('/w', url, head) !== mergeCardKey('/w', url, other) && /^wf-m-[0-9a-f]{64}$/.test(mergeCardKey('/w', url, head)));

const handoff = { url, head, contentSha: `tree:${'c'.repeat(40)}` } as State['pr_handoff'];
const sent = { key: 'k', url, head, ref: 'msg_1', link: 'http://inbox/#1', at: '2026-12-05T00:00:00Z' };
check('a card is due for an open handoff without one', JSON.stringify(mergeCardDue({ pr_handoff: handoff })) === JSON.stringify({ url, head }));
check('no card once sent for that head, nor after delivery, nor without a handoff',
	mergeCardDue({ pr_handoff: handoff, merge_card: sent }) === null && mergeCardDue({ pr_handoff: handoff, delivery: handoff }) === null && mergeCardDue({}) === null && mergeCardDue(null) === null);
check('a repaired head is due a new card', mergeCardDue({ pr_handoff: { ...handoff!, head: other }, merge_card: sent })?.head === other);

// Boundary: the card goes through the round's transport once and is recorded; a refused send records
// nothing and says how it is retried, never "send it yourself".
const noTitle = () => null;
const work = mkdtempSync(join(tmpdir(), 'wf-merge-card-'));
try {
	mkdirSync(join(work, '.wf'));
	writeFileSync(join(work, '.wf', 'state.json'), JSON.stringify({ version: 4, step: 'pr', id: 'JX-1875', folder: 'bug-reports/x', pr_handoff: handoff }));
	const posts: { key: string; thread?: string }[] = [];
	const inbox: QuestionInbox = { post: async (o) => { posts.push({ key: o.key, thread: o.thread }); return { ref: 'msg_01ABC', url: 'http://inbox/#msg_01ABC' }; }, read: async () => null };
	const first = await ensureMergeCard(work, inbox, noTitle);
	const again = await ensureMergeCard(work, inbox, noTitle);
	const state = readState(work);
	check('the card is sent once, into the merge thread, and recorded', posts.length === 1 && posts[0].thread === MERGE_THREAD && state?.merge_card?.ref === 'msg_01ABC' && state.merge_card.head === head && /sent to "PRs to merge"/.test(first ?? '') && again === null, `${first} / ${JSON.stringify(posts)}`);
	writeFileSync(join(work, '.wf', 'state.json'), JSON.stringify({ version: 4, step: 'pr', id: 'JX-1875', folder: 'bug-reports/x', pr_handoff: handoff }));
	const refusing: QuestionInbox = { post: async () => { throw new Error('validation_error: no'); }, read: async () => null };
	const refused = await ensureMergeCard(work, refusing, noTitle);
	check('a refused card records nothing and is retried by wf, not sent by the agent', readState(work)?.merge_card === undefined && /not sent \(validation_error: no\); wf next or wf deliver retries it/.test(refused ?? '') && /Do not send it with the harness's Inbox tool/.test(refused ?? ''), refused ?? '');
	check('no Inbox: nothing is said or recorded (wf next already names the open PR)', (await ensureMergeCard(work, null, noTitle)) === null && readState(work)?.merge_card === undefined);
} finally {
	rmSync(work, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall arms green');
process.exit(failures ? 1 : 0);
