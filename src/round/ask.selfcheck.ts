// ask.selfcheck.ts — node ask.selfcheck.ts → exit 0 when green.
// Pure arms: a question opens, the round waits on its person, an answer closes it, the gate holds.
import { preAgreementDecisions } from './prompt.ts';
import { addAskedQuestion, addQuestion, appendAnswer, blockedQuestion, closeQuestion, openQuestionGate, openRevisions, parseArgs, questionLines, reviseState } from './ask.ts';

let failures = 0;
const check = (name: string, cond: boolean, detail: unknown = '') =>
  (console.log(cond ? `  ok   ${name}` : `  FAIL ${name}${detail ? ` — ${detail}` : ''}`) as unknown) || (cond || failures++);

const t = '2026-09-24T09:00:00.000Z';
const base = { round: 'fix/x', step: 'plan', waiting_on: null, since: '2026-09-24T08:00:00.000Z' };
const one = addQuestion(base, { to: 'user', text: 'soft-delete or hide?', dflt: 'hide' }, t);
check('a question gets q1 and its asker waits', one.questions[0].n === 1 && one.waiting_on === 'user' && one.since === t, JSON.stringify(one));
check('the default is kept', one.questions[0].default === 'hide');
const two = addQuestion(one, { to: 'einat', text: 'error wording?' }, t);
check('a second question is q2; the round still waits on the oldest', two.questions[1].n === 2 && two.waiting_on === 'user', JSON.stringify(two));
check('the other fields are kept', two.round === 'fix/x' && two.step === 'plan');
// wf ask --body: the question and its Inbox envelope are one record; a retry of the same ask is the same q.
const own = addAskedQuestion(two, '/w', { to: 'user', text: 'which queue?' }, { body: ':::question\nwhich queue?\n:::', thread: 'T' }, t);
check('an asked question with a body is q3, waits like any question, and carries its envelope', own.question.n === 3 && !own.reused && own.state.questions?.[2].inbox_message?.thread === 'T' && own.state.waiting_on === 'user', JSON.stringify(own.state.questions?.[2]));
const ownAgain = addAskedQuestion(own.state, '/w', { to: 'user', text: 'which queue?' }, { body: ':::question\nwhich queue?\n:::', thread: 'T' }, 'later');
check('the same ask again reuses q3 and changes nothing', ownAgain.reused && ownAgain.question.n === 3 && ownAgain.state === own.state);
check('the gate names it like any open question', openQuestionGate(own.state)?.includes('q3 → user: which queue?') === true, openQuestionGate(own.state));

let threw = '';
try { closeQuestion(two, null); } catch (e) { threw = (e as Error).message; }
check('two open and no --q → refused, naming both', threw.includes('q1') && threw.includes('q2'), threw);
const after1 = closeQuestion(two, 1, t);
check('closing q1 returns it and leaves q2', after1.question.text === 'soft-delete or hide?' && after1.state.questions.length === 1, JSON.stringify(after1));
check('the round now waits on q2\'s person', after1.state.waiting_on === 'einat', after1.state.waiting_on);
const ruled = closeQuestion(two, 1, t, 'soft-delete');
check('a closed question keeps its answer, for wf next to act on', ruled.state.answered.at(-1)!.n === 1 && ruled.state.answered.at(-1)!.answer === 'soft-delete', JSON.stringify(ruled.state.answered));
const after2 = closeQuestion(after1.state, null, t);
check('the last question closes without --q; nobody is waited on', after2.state.questions.length === 0 && after2.state.waiting_on === null, JSON.stringify(after2.state));
threw = '';
try { closeQuestion(after1.state, 7); } catch (e) { threw = (e as Error).message; }
check('an unknown q is refused', threw.includes('q7'), threw);
check('a closed question number is not reused', addQuestion(after1.state, { to: 'user', text: 'x' }, t).questions.at(-1)!.n === 3);
check('not even once every question is closed', addQuestion(after2.state, { to: 'user', text: 'x' }, t).questions.at(-1)!.n === 3, JSON.stringify(addQuestion(after2.state, { to: 'user', text: 'x' }, t).questions));

const args = parseArgs(['--q', '2', 'hide', 'them'], ['q']);
check('a valued flag and the words', args.q === '2' && args.positionals.join(' ') === 'hide them', JSON.stringify(args));
check('a boolean flag', parseArgs(['--blocked'], ['to'], ['blocked']).blocked === true);
const refused = (argv: string[]) => { try { parseArgs(argv, ['q']); return ''; } catch (e) { return (e as Error).message; } };
check('an unknown flag is refused, not read as the answer', refused(['--q2', 'x']) === 'unknown flag --q2', refused(['--q2', 'x']));
check('a valued flag with no value is refused', refused(['hide', '--q']) === '--q needs a value', refused(['hide', '--q']));

check('no open question → no gate', openQuestionGate(base) === null && openQuestionGate(after2.state) === null && openQuestionGate(null) === null);
const gate = openQuestionGate(two)!;
check('an open question gates, naming each and the way out', gate.includes('q1 → user: soft-delete or hide?') && gate.includes('q2 → einat') && gate.includes('wf decide'), gate);

const blocked = '# BJEW-1 — blocked on commit 2\r\nTried: x\r\nQuestion: may the fix touch orders.py?\r\n';
check('the Question line of a BLOCKED.md', blockedQuestion(blocked) === 'may the fix touch orders.py?', String(blockedQuestion(blocked)));
check('no Question line → null', blockedQuestion('# b\nTried: x\n') === null);
check('an answer lands under a new ## Answer', appendAnswer(blocked, 'yes, only cancel()', '2026-09-24').endsWith('Question: may the fix touch orders.py?\n\n## Answer\n2026-09-24 yes, only cancel()\n'), JSON.stringify(appendAnswer(blocked, 'yes, only cancel()', '2026-09-24')));
check('a second answer appends under the same ## Answer', appendAnswer('# b\n\n## Answer\n2026-09-23 no\n', 'yes after all', '2026-09-24') === '# b\n\n## Answer\n2026-09-23 no\n2026-09-24 yes after all\n');

check('status lines show who, the question and the default', questionLines(two).join('|') === '? q1 → user: soft-delete or hide? (default: hide)|? q2 → einat: error wording?', questionLines(two).join('|'));
check('no questions → no lines', questionLines(base).length === 0 && questionLines(null).length === 0);

// wf decide --revise: an answer that says the agreement must change, from any step (BJEW-461).
const t2 = '2026-09-24T10:00:00.000Z';
const implementing = { ...base, step: 'implement', history: [{ step: 'implement', at: t }] };
const sent = reviseState(implementing, '  the confirm opens behind the modal ', 'sha-a', t2);
check('the round goes back to agree, with the answer kept (trimmed)', sent.step === 'agree' && sent.revisions?.length === 1 && sent.revisions[0].text === 'the confirm opens behind the modal' && sent.revisions[0].at === t2 && sent.revisions[0].sha === 'sha-a' && sent.history?.at(-1)?.step === 'agree', JSON.stringify(sent));
check('a second answer is added, not replacing the first', reviseState(sent, 'and again', 'sha-b', t2).revisions?.length === 2);
check('an open question still holds the round on its person', reviseState({ ...implementing, questions: [{ n: 5, to: 'einat', text: 'x', asked: t }] }, 'y', 'sha-c', t2).waiting_on === 'einat');
check('R-3: a revision is open while the material sha is unchanged, answered once it moves', openRevisions(sent.revisions, 'sha-a').length === 1 && openRevisions(sent.revisions, 'sha-z').length === 0 && openRevisions(undefined, 'sha-a').length === 0);
check('--revise is a flag of decide', parseArgs(['--revise', '--q', '2', 'x'], ['q'], ['revise']).revise === true);

const pre = preAgreementDecisions([{ text: 'q1 → einat: wizard falls back to X' }], 'earlier');
check('pre-agreement decisions reach the agree brief', pre.includes('- q1 → einat: wizard falls back to X') && pre.includes('## Decisions') && preAgreementDecisions([], '') === '');

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall arms green');
process.exit(failures ? 1 : 0);
