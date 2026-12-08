#!/usr/bin/env node
// step.ts — wf step <name> [--waiting-on user|<the project's people>|ci] [--round TJEW-xxx] [--base <ref>] [--class A|B|C]
// The steps of the smaller route (#111): classify → agree → build → assess → review → pr → merged.
// `step classify` runs classify.ts; the measured class can only UPGRADE the stored one (A→B→C). A
// class asserted by --class (wf new --class B) is sticky.
// `step agree` parks the round on the person for T1 (gates/agree.ts writes AGREEMENT-REVIEW.md).
// `step build` on a B/C round requires the agreement's agreed material to be approved by T1: a
// re-agreement is a re-T1.
// `step assess` is how a build worker says implementation is done; `wf next` then dispatches one
// independent assessment.
// Writes <git-toplevel>/.wf/state.json = { round, class, base, step, waiting_on, since }.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { refuseCaller } from '../refusal.ts';
import { CLASSIFY } from '../paths.ts';
import { currentBranch } from '../git-head.ts';
import { agreementFile, agreementGap, agreementPath, agreementSha, AGREEMENT_REVIEW_FILE, ASSESSMENT_FILE, consequential, t2WalkRecipeGap } from './agreement.ts';
import { agreementApprovalBinding } from '../gates/review-format.ts';
import { people, proofNamingGap } from '../project.ts';
import { roundFile, readState, writeState, WF_STATE_VERSION } from './state.ts';
import type { RoundClass, State, T2Approval } from './state.ts';
import { stepHistory } from './friction.ts';
import { changedFiles, isRoundPaperwork } from '../gates/check.ts';
import { assessmentContentSha } from './agreement.ts';
import { deliveredCommandGap } from './delivered-round.ts';
import { correctionGate, correctionStateSha, outstandingCorrections } from './corrections.ts';
import { shouldStopRoundServers } from './round-servers.ts';
import { stopWorktreeServers } from '../worktrees/serve.ts';
import { someNames } from './records.ts';
import { seams } from '../seams.ts';

// #138: judge root proof files at both handoffs, while the capture's owner can still repair it.
function proofHandoffGap(toplevel: string, state: State): string | null {
	if (!state.folder) return null;
	const dir = join(toplevel, state.folder, 'proof');
	if (!existsSync(dir)) return null;
	try {
		return proofNamingGap(readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name));
	} catch (error) {
		return `proof handoff: cannot read ${state.folder}/proof: ${error instanceof Error ? error.message : String(error)}`;
	}
}

/** All build handoff gates, shared by direct step and next's recovery before it mutates state. */
export function assessmentHandoffGap(toplevel: string, state: State): string | null {
	// changedFiles leaves out a records folder wf set aside (#275 smoke: it counted, several hundred names in one line).
	const dirty = changedFiles(toplevel).filter((f) => !isRoundPaperwork(f, state.folder ?? null));
	if (dirty.length) return `commit the implementation before handoff: ${someNames(dirty, 10)}`;
	// The handoff itself is mechanical: a committed tree and named proof. The project's protected-oracle
	// rule is enforced at delivery (deliver.ts), where it reads the base the shipping branch carries.
	const proof = proofHandoffGap(toplevel, state);
	if (proof) return proof;
	// JX-436 (2026-10-25): `wf show` was the first reader of the walk's `setup:` line, so a shell line
	// there passed build and assessment and stopped T2. The same project validator runs here, where the
	// build can still rewrite the walk it wrote.
	const agreement = agreementPath(toplevel, state.class ?? null, state.folder ?? null);
	const walk = existsSync(agreement) ? t2WalkRecipeGap(readFileSync(agreement, 'utf8')) : null;
	return walk ? `${agreementFile(state.class ?? null)}: ${walk} — fix the walk before the handoff` : null;
}

export const STEPS = ['classify', 'agree', 'build', 'assess', 'review', 'pr', 'merged', 'held'];
const WAITING = ['user', ...people, 'ci'];
const CLASSES = ['A', 'B', 'C'];
// A `step` refused by a gate that reads the state under the write lock (class/agreement). Thrown from
// inside the updater so the gate and the write are one decision (issue #107).
class StepGateError extends Error {}
// null = T1 approved the agreement's agreed material as it now stands; otherwise the one-line reason.
export function t1Gap(toplevel: string, state: State | null): string | null {
	const klass = state?.class ?? 'A';
	if (!consequential(klass)) return null;
	const current = agreementSha(toplevel, klass, state?.folder ?? null);
	if (!current) return `no ${agreementPath(toplevel, klass, state?.folder ?? null)}`;
	let text: string;
	try { text = readFileSync(roundFile(toplevel, AGREEMENT_REVIEW_FILE), 'utf8'); } catch { return `no ${AGREEMENT_REVIEW_FILE}`; }
	const { agreementSha: reviewed, verdict } = agreementApprovalBinding(text);
	if (reviewed !== current) return `${AGREEMENT_REVIEW_FILE} is of ${reviewed ?? 'no sha'}, the agreement is now ${current}`;
	if (verdict !== 'approved') return `${AGREEMENT_REVIEW_FILE} verdict is ${verdict ?? 'pending'}`;
	return null;
}
export const higherClass = (a: RoundClass | null, b: RoundClass): RoundClass => (CLASSES.indexOf(a ?? 'A') >= CLASSES.indexOf(b ?? 'A') ? a ?? 'A' : b);

const sh = (args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();

export const agreementPathOf = (toplevel: string, state: State | null) => agreementPath(toplevel, state?.class ?? null, state?.folder ?? null);

// `wf decide` (ask.ts) writes an answer Shay gave where the implementer will read it: the agreement's
// `## Decisions` section.
export function appendDecision(agreementText: string, text: string, date = new Date().toISOString().slice(0, 10)) {
	const line = `- ${date} ${text.trim()}`;
	const body = agreementText.replace(/\r\n/g, '\n');
	if (!/^## Decisions[ \t]*$/m.test(body)) return `${body.trimEnd()}\n\n## Decisions\n${line}\n`;
	return body.replace(/^## Decisions[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m, (m, section: string) => `## Decisions\n${section.trimEnd() ? `${section.trimEnd()}\n` : ''}${line}\n\n`).trimEnd() + '\n';
}

/**
 * Pure: why a command-line `wf step pr` is refused, said for where the round is (#275 live smoke 4): already
 * at pr (nothing to do), the round's own T3 thread (its T2 is never its own step), or else the command that
 * records T2's verdict.
 */
export function stepPrRefusal(o: { round: string; at: string | null; ownThread: boolean; recorded?: boolean }): string {
	// Only a recorded approval is said to be one: a round moved to pr by hand has none (deliver refuses it).
	if (o.at === 'pr') return o.recorded ? `the round is already at step pr: \`wf review ${o.round} --done\` recorded T2's approval; run \`wf next\`` : `the round is already at step pr, with no approval \`wf review ${o.round} --done\` recorded; run \`wf next\``;
	if (o.ownThread) return `this thread runs the round, and step pr is T2's approval, which it never gives itself: it comes from \`wf review ${o.round} --done\` on the person's Inbox reply or a fresh T2 agent's verdict (\`wf next\` says which)`;
	return `step pr is T2's approval: run \`wf review ${o.round} --done\`, which records the verdict and moves the round there`;
}

/** Pure: the step a `wf step` command line names, its first positional (flag values skipped). */
export function stepPositional(argv: readonly string[]): string | undefined {
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === '--waiting-on' || argv[i] === '--round' || argv[i] === '--base' || argv[i] === '--class') i++;
		else if (!argv[i].startsWith('-')) return argv[i];
	}
	return undefined;
}

/** Transition the round under its gates; next may resume a cleared handoff without replacing its baseline. */
// `t2Approval`: the approval `wf review --done` recorded, which alone moves a round to step pr (#275 re-review 3, H1).
export async function runStep(argv: string[], { quiet = false, buildReason, resumeAssessment, expectedCorrections, t2Approval }: { quiet?: boolean; buildReason?: State['build_reason']; resumeAssessment?: true; expectedCorrections?: string; t2Approval?: T2Approval } = {}) {
	const flag = (name: string) => {
		const i = argv.indexOf(`--${name}`);
		return i >= 0 ? argv[i + 1] : null;
	};
	const step = stepPositional(argv);
	if (step === undefined || !STEPS.includes(step)) {
		console.error(`invalid step "${step ?? ''}" — one of: ${STEPS.join(' ')}`);
		refuseCaller();
	}
	const waitingOn = flag('waiting-on') ?? (step === 'agree' ? 'user' : null);
	if (waitingOn && !WAITING.includes(waitingOn)) {
		console.error(`invalid --waiting-on "${waitingOn}" — one of: ${WAITING.join(' ')}`);
		refuseCaller();
	}
	const asserted = flag('class');
	if (asserted && !CLASSES.includes(asserted)) {
		console.error(`invalid --class "${asserted}" — one of: ${CLASSES.join(' ')}`);
		refuseCaller();
	}
	const toplevel = sh(['rev-parse', '--show-toplevel']);
	// agree and build are gated below by the agreement; classify is what measures.
	const round = flag('round') ?? currentBranch(toplevel);
	const assertedClass = (asserted ?? null) as RoundClass | null;
	const prev = readState(toplevel) ?? {};
	// --class is an assertion and wins outright; a measurement can only upgrade what is stored.
	let measured: RoundClass | null = null;
	if (step === 'classify') {
		const measureBase = flag('base') ?? prev.base ?? null;
		// A missing contract-path list makes classify exit 2 with one line; report that line, not a stack.
		let out: string;
		try {
			// Capture stderr explicitly: execFileSync otherwise prints it before the catch reports it again.
			out = execFileSync('node', [CLASSIFY, '--json', ...(measureBase ? ['--base', measureBase] : [])], { encoding: 'utf8', stdio: 'pipe' });
		} catch (e) {
			const said = ((e as { stderr?: string }).stderr ?? '').trim();
			console.error(said || `wf step classify: ${(e as Error).message}`);
			process.exit(2);
		}
		measured = JSON.parse(out).class as RoundClass;
		const kept = higherClass(assertedClass ?? prev.class ?? null, measured);
		if ((assertedClass ?? prev.class) && kept !== measured) console.error(`wf step classify: paths measure ${measured}, keeping asserted ${kept} (a class never downgrades)`);
	}
	const since = new Date().toISOString();
	// Direct review/step callers must obey the same assessment rulings as wf next, not bypass it.
	const reviewPolicy = step === 'review' ? await import('./next.ts') : null;
	let state: State;
	let reasonlessBuild = false;
	try {
		state = writeState(toplevel, (current) => {
			if (expectedCorrections !== undefined && correctionStateSha(current) !== expectedCorrections) throw new StepGateError('corrections changed since dispatch; run wf next again rather than applying a stale transition');
			if (current.merge_attempt && step !== 'merged' && step !== 'held') throw new StepGateError('merge outcome is uncertain; run wf deliver to reconcile it before changing activity');
			if (step === 'pr' && current.step === 'held') throw new StepGateError('the round is held; approval completion cannot resume it implicitly');
			if (step === 'assess' || step === 'review' || step === 'pr') {
				const correction = correctionGate(current);
				if (correction) throw new StepGateError(correction);
			}
			// Step pr is the T2 approval: only `wf review --done` records it, after its checks. A `wf step pr`
			// from the command line skipped them (#275 re-review 3, H1: a T3 round whose approval --done refused
			// moved itself to pr, and deliver published it).
			if (step === 'pr' && !t2Approval) throw new StepGateError(stepPrRefusal({ round, at: current.step ?? null, recorded: Boolean(current.t2_approval), ownThread: Boolean(seams.subagentRound && current.round_thread && seams.subagentRound.thread === current.round_thread) }));
			reasonlessBuild = step === 'build' && !buildReason && !outstandingCorrections(current).length;
			const delivered = deliveredCommandGap(current, ['step', ...argv]);
			if (delivered) throw new StepGateError(delivered);
			const klass: RoundClass | null = step === 'classify'
				? higherClass(assertedClass ?? current.class ?? null, measured as RoundClass)
				: assertedClass ?? current.class ?? null;
			// A consequential round's T1 approval is re-asserted at every step that moves the work forward
			// (build, assess, review): an agent running `wf step assess` directly cannot advance past a
			// changed `## Agreed` on the old approval (#111.4).
			if ((step === 'build' || step === 'assess' || step === 'review') && consequential(klass)) {
				const reason = t1Gap(toplevel, { ...current, class: klass });
				if (reason) throw new StepGateError(`class ${klass} round, ${reason} — T1 (wf agree) must approve the agreement material ${step === 'build' ? 'that is about to be built' : `before \`${step}\``}`);
			}
			const agreement = agreementPath(toplevel, klass, current.folder);
			// The handoff past the build: a committed, un-fenced tree with named proof. `wf check` is the
			// build's own tool, not a gate here; a person or the independent reviewer owns whether it ran.
			if (step === 'assess' || step === 'review') {
				const gap = assessmentHandoffGap(toplevel, { ...current, class: klass });
				if (gap) throw new StepGateError(gap);
			}
			if (reviewPolicy) {
				const decision = reviewPolicy.nextAction({ ...reviewPolicy.snapshotOf(toplevel), step: 'assess' });
				if (!decision.say.startsWith('review: T2')) throw new StepGateError(`${decision.say} — run wf next to record or resolve it before T2`);
			}
			// A build needs an agreement to build from. Class A's is TICKET.md; B/C's is AGREEMENT.md.
			if (step === 'build') {
				const file = agreementPath(toplevel, klass, current.folder ?? null);
				if (!existsSync(file)) throw new StepGateError(`no ${file} — the agreement is what the build works from`);
				const gap = agreementGap(readFileSync(file, 'utf8'), klass, round);
				if (gap) throw new StepGateError(gap);
			}
			const base = flag('base') ?? current.base ?? null;
			const assessmentFile = ASSESSMENT_FILE;
			const assessmentPath = current.folder ? join(toplevel, current.folder, assessmentFile) : null;
			const baseline = step === 'assess' && !(resumeAssessment && current.build_reason?.kind === 'handoff' && current.assessment_baseline?.file === assessmentFile) && (current.step !== 'assess' || current.assessment_baseline?.file !== assessmentFile)
				? { assessment_baseline: { file: assessmentFile, sha: assessmentContentSha(assessmentPath && existsSync(assessmentPath) ? readFileSync(assessmentPath, 'utf8') : null) } }
				: {};
			return {
				...baseline,
				// The approval goes with step pr: a `wf step` back drops it; a correction keeps it, and deliver ties
				// it to the content (agent-t2.ts t2RecordGap: REVIEW.md's approved content-sha).
				t2_approval: step === 'pr' ? t2Approval : undefined,
				build_reason: step === 'build' ? buildReason ?? (outstandingCorrections(current).length ? current.build_reason ?? null : null) : null,
				wf_version: WF_STATE_VERSION,
				round, class: klass, base, step, since,
				waiting_on: waitingOn ?? current.questions?.[0]?.to ?? null,
				history: stepHistory(current.history, step, since),
			};
		});
	} catch (e) {
		if (!(e instanceof StepGateError)) throw e;
		console.error(`wf step ${step}: ${e.message}`);
		process.exit(2);
	}
	if (shouldStopRoundServers({ step: state.step, waitingOn: state.waiting_on })) {
		const stopped = await stopWorktreeServers(toplevel);
		// Cleanup cannot invalidate a phase already committed; explicit serve --stop still refuses.
		if (stopped.kind === 'refused') console.error(stopped.why);
		else if (stopped.kind === 'stopped') console.error(`wf serve: released idle server tree ${stopped.pid}`);
	}
	if (!quiet && reasonlessBuild) console.error('wf step build: warning — no new correction or dispatch reason recorded; the brief carries no new assignment. Record an actual instruction with wf correct rather than rewriting a review verdict.');
	if (!quiet) console.log(JSON.stringify(state));
}
