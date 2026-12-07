// agree-inbox-verdict.selfcheck.ts — `wf agree --verdict` never lands over the person's T1 in the Inbox
// (second review of feat/t1-inbox, 2026-12-07). Three arms, each on its own round, each reported on its own:
//   F1  the person picked Changes requested on sha A, unread; the agent edits to B and records approved for B
//   F2  a T1 card for sha A waits; one word edited, WF_NO_OPEN=1, approved for B
//   F3  under WF_NO_OPEN=1 a T1 send in doubt sent the agent from the wait line to --verdict and back
import { agreementApprovalBinding } from './review-format.ts';
import { t1VerdictGap } from './agree.ts';
import { t1Source, t1WaitLine } from './agree-inbox.ts';
import type { Question } from '../round/state.ts';
import { t1Round } from './t1-fixture.ts';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
	console.log(cond ? `  ok   ${name}` : `  FAIL ${name}${detail ? ` — ${detail.slice(0, 600)}` : ''}`);
	if (!cond) failures++;
};
const arm = async (name: string, body: () => Promise<void> | void) => {
	try {
		await body();
	} catch (e) {
		check(`${name}: ran to the end`, false, (e as Error).stack ?? String(e));
	}
};
const NO_OPEN = { WF_NO_OPEN: '1' };

await arm('F1', () => {
	const r = t1Round('f1');
	try {
		const sent = r.agree();
		check('F1: T1 sent for sha A', sent.status === 0 && r.load().posts.length === 1, sent.out);
		const shaA = r.sha();
		r.answer('msg_1', ['Changes requested'], 'Not like this: keep the sidebar.');
		r.setBehavior('edited after the send');
		const shaB = r.sha();
		const shown = r.agree(NO_OPEN);
		check('F1: T1 for B prepared for the chat', shown.status === 0, shown.out);
		const ruled = r.verdict('approved', shaB, 'agent: approved in the chat', NO_OPEN);
		check('F1: --verdict approved for B is refused while the person\'s pick on A is unread', ruled.status === 2, ruled.out);
		check('F1: the person\'s words reach AGREEMENT-REVIEW.md', r.reviewText().includes('> Not like this: keep the sidebar.'), r.reviewText());
		const binding = agreementApprovalBinding(r.reviewText());
		check('F1: their changes-requested is recorded on the sha that was sent, and no approval', binding.verdict === 'changes-requested' && binding.agreementSha === shaA, JSON.stringify(binding));
	} finally {
		r.cleanup();
	}
});

await arm('F2', () => {
	const r = t1Round('f2');
	try {
		check('F2: T1 sent for sha A', r.agree().status === 0 && r.load().posts.length === 1);
		r.setBehavior('the requested change, one word edited');
		const shaB = r.sha();
		check('F2: T1 for B prepared for the chat', r.agree(NO_OPEN).status === 0);
		const posts = r.load().posts.length;
		const ruled = r.verdict('approved', shaB, 'agent: approved', NO_OPEN);
		check('F2: --verdict for B is refused while the card for A waits', ruled.status === 2 && /still waits in the person's Inbox/.test(ruled.out), ruled.out);
		check('F2: nothing recorded, the card left to the person', agreementApprovalBinding(r.reviewText()).verdict !== 'approved' && r.load().posts.length === posts && (r.state().questions ?? []).length === 1, JSON.stringify(r.state().questions));
	} finally {
		r.cleanup();
	}
});

await arm('F3', () => {
	const doubtful: Question = { n: 1, to: 'user', text: 't', source: t1Source('a'.repeat(64)), asked: 'x', inbox_message: { key: 'k', subject: 's', body: 'b' }, inbox_send: { at: 't', outcome: 'unknown' } };
	const line = t1WaitLine(doubtful, 'a'.repeat(64), 'wfk', 'fix/r', false);
	check('F3: under WF_NO_OPEN=1 the wait line for a send in doubt names wf inbox, not --verdict', /`wfk inbox` retries it/.test(line) && !/--verdict/.test(line), line);
	const gap = t1VerdictGap({ questions: [doubtful] }, 'a'.repeat(64), 'fix/r') ?? '';
	check('F3: --verdict on a send in doubt names wf inbox', /Retry it unchanged with wf inbox/.test(gap), gap);
	const r = t1Round('f3');
	try {
		r.timeoutNextPost();
		const timedOut = r.agree();
		check('F3: a T1 send that timed out (it landed) is in doubt', timedOut.status === 2 && !r.state().questions?.[0].inbox, timedOut.out);
		const waiting = r.next(NO_OPEN);
		check('F3: wf next under WF_NO_OPEN=1 says wf inbox retries it', /inbox` retries it unchanged/.test(waiting.out) && !/--verdict/.test(waiting.out), waiting.out);
		const retried = r.inbox(NO_OPEN);
		check('F3: wf inbox under WF_NO_OPEN=1 settles it: the landed message, no second post', retried.status === 0 && r.state().questions?.[0].inbox?.ref === 'msg_1' && r.load().posts.length === 1, retried.out);
		const after = r.next(NO_OPEN);
		check('F3: and wf next then shows T1 waiting in the Inbox', /in the person's Inbox \(q1/.test(after.out), after.out);
	} finally {
		r.cleanup();
	}
});

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall arms green');
process.exit(failures ? 1 : 0);
