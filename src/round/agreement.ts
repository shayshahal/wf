// agreement.ts — the round's working agreement: what the round will do and how it will be verified.
// This is where the old mandatory research → plan → design → replan chain went (#111, 2026-10-09):
// one agreement, one T1.
//
//   Class A (ordinary): TICKET.md is the agreement. It is the sole human working document and the
//     agreement (#110), so no AGREEMENT.md is written; a `## Repro` and a `## Verification` section
//     may be added to TICKET.md by the working session.
//   Class B/C (consequential): AGREEMENT.md, with `## Observed` (facts, each sourced `path:line` or
//     a command), `## Agreed` (behavior, exclusions, the consequential choice with one rejected
//     alternative, the verification promise) and `## Verification` (the cases `wf check` proves).
//     T1 approves a frozen AGREEMENT.md sha into AGREEMENT-REVIEW.md (gates/agree.ts).
//
// Verification cases replace PLAN.md's commit rows: a named assertion `wf check` runs, with the
// files the case may touch (scopeprot won't let unrelated edits through). A commit is not a case:
// there is no per-commit dispatch or token (#112).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agreementCaseGap, walkGap } from '../project.ts';
import type { RoundClass } from './state.ts';

export const AGREEMENT_FILE = 'AGREEMENT.md';
export const AGREEMENT_REVIEW_FILE = 'AGREEMENT-REVIEW.md';
export const ASSESSMENT_FILE = 'ASSESSMENT.md';
export const REVIEW_FILE = 'REVIEW.md';
/** A human-agreed checkpoint review, appended to a round that may have several; never the final. */
export const CHECKPOINT_REVIEW_FILE = 'CHECKPOINT-REVIEW.md';
export const TICKET_FILE = 'TICKET.md';

// Consequential work: class B (a contract path) or C (a design whose approach T1 decides).
export const consequential = (klass: RoundClass | null | undefined): boolean => klass === 'B' || klass === 'C';

// The file that is this round's agreement. Class A's is the ticket: no AGREEMENT.md stands beside it.
export const agreementFile = (klass: RoundClass | null | undefined): string => (consequential(klass) ? AGREEMENT_FILE : TICKET_FILE);

export function agreementPath(toplevel: string, klass: RoundClass | null | undefined, folder: string | null | undefined): string {
	return join(toplevel, folder ?? '', agreementFile(klass));
}

// Pure: the body of `## <name>` in `text`, or null. One section reader for the agreement's parts.
export function section(text: string | null | undefined, name: string): string | null {
	const m = new RegExp(`^## ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[ \\t]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec((text ?? '').replace(/\r\n?/g, '\n'));
	return m ? m[1] : null;
}

/** Read anticipated repo-relative paths from Scope's `paths:` lines and the optional Files hint. */
export function anticipatedPaths(text: string | null | undefined): string[] {
	// #132: explicit path hints classify known scope without interpreting exclusions or requiring a plan.
	const scope = (section(text, 'Scope') ?? '').split('\n')
		.flatMap((line) => line.match(/^[ \t]*(?:-[ \t]+)?paths:[ \t]*(.*)$/i)?.[1] ?? []);
	const files = (section(text, 'Files') ?? '').split('\n').map((line) => line.replace(/^[ \t]*-[ \t]+/, ''));
	return [...new Set([...scope, ...files].flatMap((line) => line.split(/[\s,]+/))
		.map((path) => path.replace(/`/g, '').replace(/\\/g, '/').replace(/^\.\//, ''))
		.filter(Boolean))];
}

/** The `## Agreed` bullet labelled `label` (plain or bold) and its indented continuations; never
 * sibling facts or headings. Class A has no `## Agreed`, so its ticket is read whole. */
function agreedBulletBlocks(body: string, label: string): { rows: number[]; lines: string[] }[] {
	const bullet = new RegExp(`^([ \\t]*)[-*][ \\t]+(?:\\*\\*${label}[.:]?\\*\\*|${label})[.:]?(?:[ \\t]+(.*)|$)`, 'i');
	const rows = body.split('\n');
	const blocks: { rows: number[]; lines: string[] }[] = [];
	for (let i = 0; i < rows.length; i++) {
		const marker = bullet.exec(rows[i]);
		if (!marker) continue;
		const owned = [i];
		const lines = [(marker[2] ?? '').trim()];
		while (i + 1 < rows.length && !(i + 1 === rows.length - 1 && rows[i + 1] === '')) {
			const raw = rows[i + 1];
			if (raw.trim() && (raw.length - raw.trimStart().length <= marker[1].length || /^\s*#{1,6}\s/.test(raw))) break;
			i++;
			// Blank separators are not recipe bytes, even when parsing continues after them (#234 review).
			if (!raw.trim()) continue;
			owned.push(i);
			lines.push(raw.trimStart().replace(/^[-*]\s+/, ''));
		}
		blocks.push({ rows: owned, lines: lines.filter((line) => line && !line.startsWith('<!--')) });
	}
	return blocks;
}

function agreedBulletLines(text: string | null | undefined, label: string): string[] {
	const normalized = (text ?? '').replace(/\r\n?/g, '\n');
	return agreedBulletBlocks(section(normalized, 'Agreed') ?? normalized, label).flatMap((block) => block.lines);
}

/** Remove only the T2 walk blocks under Agreed, preserving every other byte for assessment reuse. */
export function withoutT2Walk(text: string): string {
	const rows = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
	const heading = rows.findIndex((line) => /^## Agreed[ \t]*(?:\r?\n)?$/.test(line));
	if (heading < 0) return text;
	const start = heading + 1;
	const next = rows.findIndex((line, i) => i >= start && /^## /.test(line));
	const end = next < 0 ? rows.length : next;
	const body = rows.slice(start, end).map((line) => line.replace(/\r?\n$/, '')).join('\n');
	const removed = new Set<number>();
	for (const block of agreedBulletBlocks(body, 'T2 walk')) {
		for (const i of block.rows) if (start + i < end) removed.add(start + i);
	}
	return rows.filter((_, i) => !removed.has(i)).join('');
}

/** The explicit T2 walk bullet and its indented continuations. */
export const agreementT2WalkLines = (text: string | null | undefined): string[] => agreedBulletLines(text, 'T2 walk');

// The agreement owns the walk boundary (2026-10-10 F1: sibling facts must not execute) and labels;
// the project owns command syntax. Plain labels failed on two delivered rounds, 2026-10-13.
export function walkLines(text: string | null | undefined, key: RegExp): string[] {
	const command = new RegExp(`^${key.source}[ \\t]*(.*)$`, 'i');
	return agreementT2WalkLines(text).flatMap((line) => {
		const match = command.exec(line);
		if (!match) return [];
		const value = match[1].trim();
		return [value.startsWith('`') && value.endsWith('`') && value.length > 1 ? value.slice(1, -1) : value];
	});
}

const NONE_WITH_REASON = /^none\s*(?:—|[-:])\s*\S/i;

/** The `**Choice.**` decisions, in the agreement's order (biggest first), as T1 lists them. Lucas Meijer
 * (AI Engineer 2026): a person nearly always takes the recommendation, so the agent states each one as a
 * decision and the person reads down until they disagree, instead of weighing options per question. */
export const decisions = (text: string | null | undefined): string[] =>
	agreedBulletLines(text, 'Choice').map((line) => line.replace(/^\d+[.)]\s*/, '')).filter((line) => line && !NONE_WITH_REASON.test(line));

/** The `**Not asked for.**` items: what the agreement adds that no source asked for — the ticket, the
 * spec it cites, or a ruling of the person's. Empty for `none — <why>`, and when the bullet is absent.
 * 2026-10-18, JX-1367: the ticket asked to hold VAT with the bid; the agreement also put a new
 * "amount held" line on the bid form that neither the ticket nor the pricing spec (JX-696) described.
 * It sat as one clause of an approved `## Agreed`, and Shay did not catch it at T1. Listing the
 * additions apart makes each one a decision of its own. */
export const notAskedFor = (text: string | null | undefined): string[] =>
	agreedBulletLines(text, 'Not asked for').filter((line) => !NONE_WITH_REASON.test(line));

/** Pure: why the agreement cannot go to T1 for want of a `**Not asked for.**` bullet, or null. */
export function notAskedForGap(text: string | null | undefined): string | null {
	const lines = agreedBulletLines(text, 'Not asked for');
	if (lines.length && !lines.some((line) => /^none\b/i.test(line) && !NONE_WITH_REASON.test(line))) return null;
	return `${AGREEMENT_FILE} needs a \`**Not asked for.**\` bullet under \`## Agreed\`: one sub-bullet per behavior, screen, text or contract change no source asked for (the ticket, the spec it cites, a ruling), each with why it is needed; or \`none — <why>\``;
}

export const CONCISE = { observedBullets: 5, observedWords: 20, agreedWords: 25, verificationRows: 6 } as const;

/**
 * Pure: the lines of a class B/C agreement that are longer than the agreement may be, or null. T1
 * binds `## Observed` + `## Agreed`, and a person reads all of it: `## Observed` is at most
 * CONCISE.observedBullets bullets of CONCISE.observedWords words, each `## Agreed` bullet (a sub-bullet
 * is its own) CONCISE.agreedWords words, and `## Verification` at most CONCISE.verificationRows rows.
 * The T2 walk's recipe lines are exempt: they are commands, not prose.
 */
export function concisenessGap(text: string | null | undefined): string | null {
	const words = (line: string) => line.replace(/^\s*[-*]\s+/, '').split(/\s+/).filter(Boolean).length;
	const items = (body: string | null) => {
		const out: { text: string; walk: boolean }[] = [];
		for (const line of (body ?? '').split('\n')) {
			if (/^\s*[-*]\s+/.test(line)) out.push({ text: line, walk: /^\s*[-*]\s+\**T2 walk\b/i.test(line) });
			else if (line.trim() && out.length) out.at(-1)!.text += ` ${line.trim()}`;
		}
		return out;
	};
	const clip = (t: string) => `${t.replace(/^\s*[-*]\s+/, '').slice(0, 60)}…`;
	const gaps: string[] = [];
	const observed = items(section(text, 'Observed'));
	if (observed.length > CONCISE.observedBullets) gaps.push(`## Observed has ${observed.length} bullets (at most ${CONCISE.observedBullets}): keep the facts the decision rests on`);
	for (const i of observed) if (words(i.text) > CONCISE.observedWords) gaps.push(`## Observed, ${words(i.text)} words (at most ${CONCISE.observedWords}): ${clip(i.text)}`);
	for (const i of items(section(text, 'Agreed'))) if (!i.walk && words(i.text) > CONCISE.agreedWords) gaps.push(`## Agreed, ${words(i.text)} words (at most ${CONCISE.agreedWords}): ${clip(i.text)}`);
	const rows = (section(text, 'Verification') ?? '').split('\n').filter((l) => /^\|\s*\d+\s*\|/.test(l)).length;
	if (rows > CONCISE.verificationRows) gaps.push(`## Verification has ${rows} rows (at most ${CONCISE.verificationRows}): merge the cases that prove the same thing`);
	return gaps.length ? `${AGREEMENT_FILE} is longer than the person reads at T1:\n  - ${gaps.join('\n  - ')}` : null;
}

/** Pure: true when the round declares a T2 walk `wf show` can follow: an `open:` target or the
 * explicit `none — <why>`. Class A's bullet lives in TICKET.md (there is no `## Agreed` to scope it),
 * B/C's under `## Agreed`; agreementT2WalkLines reads both. Shared by agreementGap (B/C before T1)
 * and `wf next` (class A before T2, #139 JX-1068: a class A round reached T2 with no walk at all). */
export function hasT2Walk(text: string | null | undefined): boolean {
	return agreementT2WalkLines(text).some((line) => /^open:/i.test(line) || NONE_WITH_REASON.test(line)) && t2WalkRecipeGap(text) === null;
}

/** Pure: why the declared T2 walk's target or preparation would be refused at T2, or null. The
 * grammar is the project's (`wf show` runs the recipe); reading it here means the handoff refuses a
 * malformed line while the build is still here to fix it. JX-436 (2026-10-25): `setup: cd packages/…
 * && uv run python …` passed build and assessment, and only `wf show` refused it at T2. */
export function t2WalkRecipeGap(text: string | null | undefined): string | null {
	if (!agreementT2WalkLines(text).length) return null;
	return walkGap({ open: walkLines(text, /open:/i), none: agreementT2WalkLines(text).some((line) => NONE_WITH_REASON.test(line)), ready: walkLines(text, /ready:/i), reset: walkLines(text, /reset:/i), setup: walkLines(text, /setup:/i) });
}

// A verification case: a table row under `## Verification` whose first cell is the case number. A
// named assertion for `wf check` (check.ts checkCellTarget), the files it may touch (the fence) and
// the repro it carries. Replaces PLAN.md's `## Commits` row.
export type VerificationCase = { n: number; line: string; message: string; files: string; check: string };

// Pure: the `## Verification` cases of an agreement, in order. Header and `|---|` rows are not cases.
export function verificationCases(text: string | null | undefined): VerificationCase[] {
	const body = section(text, 'Verification');
	if (!body) return [];
	const cases: VerificationCase[] = [];
	for (const line of body.split('\n')) {
		if (!line.trim().startsWith('|')) continue;
		const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
		if (!/^\d+$/.test(cells[0])) continue;
		cases.push({ n: Number(cells[0]), line: line.trimEnd(), message: cells[1] ?? '', files: cells[2] ?? '', check: cells[3] ?? '' });
	}
	return cases;
}

// Whitespace- or comma-separated paths in a case's `files` cell, backticks stripped.
export const caseFiles = (c: Pick<VerificationCase, 'files'> | null | undefined): string[] =>
	(c?.files ?? '').split(/[\s,]+/).map((f) => f.replace(/`/g, '').trim()).filter(Boolean);

// Pure: `Class:` in an agreement, or null. A declared class can only upgrade the measured one.
export function agreementClass(text: string | null | undefined): RoundClass | null {
	const m = /^Class:[ \t]*([ABC])\b/m.exec((text ?? '').replace(/\r\n?/g, '\n'));
	return m ? (m[1] as RoundClass) : null;
}

// Pure: sha256 of the agreement's *agreed material* — the bytes T1 approves. It binds `## Observed`
// and `## Agreed`, never the mutable working detail (`## Verification` cases, a `## Files`
// hint), nor the explicit T2 walk bullet and its indented continuations: adding a helper to a case,
// correcting a walk recipe, or refreshing progress must not invalidate unchanged direction
// (#111.5). A genuinely new behavior changes `## Agreed` and so the sha. Null when the file is absent.
export function agreementSha(toplevel: string, klass: RoundClass | null | undefined, folder: string | null | undefined): string | null {
	const file = agreementPath(toplevel, klass, folder);
	if (!existsSync(file)) return null;
	const text = readFileSync(file, 'utf8');
	// #234: only the explicit recipe block is working detail; sibling direction stays T1-bound.
	const material = consequential(klass) ? [section(text, 'Observed'), section(withoutT2Walk(text), 'Agreed')].join('\n---\n') : section(text, 'Intent') ?? text;
	return createHash('sha256').update(material).digest('hex');
}

// The sha a `wf decide --revise` records and `openRevisions` compares. B/C: the agreed material. Class A:
// agreementSha binds `## Intent`, which the agree phase may not edit, so a revision keyed on it never
// closed (JX-1096: `wf next` dispatched agree forever). A's revision answers when the ticket's agreed
// sections (`## Agreed`, `## Verification`) change; `## Decisions`, which `wf decide` appends, is not in.
export function revisionSha(toplevel: string, klass: RoundClass | null | undefined, folder: string | null | undefined): string | null {
	if (consequential(klass)) return agreementSha(toplevel, klass, folder);
	const file = agreementPath(toplevel, klass, folder);
	if (!existsSync(file)) return null;
	const text = readFileSync(file, 'utf8');
	return createHash('sha256').update([section(text, 'Agreed'), section(text, 'Verification')].map((x) => (x ?? '').trim()).join('\n---\n')).digest('hex');
}

/** Return the agreement gap before build: class A needs a ticket with intent; B/C also needs
 * observed facts, agreed behavior, verification cases and a T2 walk before approval. */
export function agreementGap(text: string | null | undefined, klass: RoundClass | null | undefined, branch: string | null = null): string | null {
	// #184 (2026-10-20): next skipped the ticket and step build refused it. Share the minimum here
	// so dispatch and direct build cannot disagree about a missing ticket or empty intent.
	if (!consequential(klass)) {
		if (text == null) return `no ${TICKET_FILE}`;
		return section(text, 'Intent')?.trim() ? null : `${TICKET_FILE} has no \`## Intent\` — the requester's words, verbatim and attributed`;
	}
	if (text == null) return `no ${AGREEMENT_FILE}`;
	const observed = (section(text, 'Observed') ?? '').split('\n').filter((l) => l.trim() && !l.trim().startsWith('<!--')).length;
	if (!observed) return `${AGREEMENT_FILE} has no \`## Observed\` facts — each with its source (path:line or a command)`;
	const agreed = (section(text, 'Agreed') ?? '').split('\n').filter((l) => l.trim() && !l.trim().startsWith('<!--')).length;
	if (!agreed) return `${AGREEMENT_FILE} has no \`## Agreed\` behavior — what changes, what is excluded, the choice, the verification promise`;
	const cases = verificationCases(text);
	if (!cases.length) return `${AGREEMENT_FILE} has no \`## Verification\` cases — one table row per case \`| # | case | files | check |\``;
	const walk = t2WalkRecipeGap(text);
	if (walk) return walk;
	if (!hasT2Walk(text)) return `${AGREEMENT_FILE} needs a T2 walk: open: <the review target>, or none — <why no walk is needed>; plain or bold labels are accepted`;
	// The project's own rule on what a case may touch (projects/<name>/index.ts agreementCaseGap): a fix/ case
	// listing a protected oracle file is refused, so the oracle tests cannot be edited (the test helpers may be).
	return agreementCaseGap({ branch, rows: cases.map((c) => ({ n: c.n, message: c.message, files: caseFiles(c) })) });
}

// Pure: ASSESSMENT.md's `Verdict:` line — clean | repair | blocked — or null.
export function assessmentVerdict(text: string | null | undefined): string | null {
	return /^Verdict:[ \t]*(clean|repair|blocked)\b/m.exec((text ?? '').replace(/\r\n?/g, '\n'))?.[1] ?? null;
}

// Pure: the HEAD the assessment measured (its `head:` line), or null on a file from before the field.
export const assessmentHead = (text: string | null | undefined): string | null => {
	const m = /^head:[ \t]*(\S+)[ \t]*$/m.exec((text ?? '').replace(/\r\n?/g, '\n'));
	return m ? m[1] : null;
};

/** Only explicit reviewer outcome and measured head are machine-checked; evidence is reviewer judgment. */
export function assessmentGap(text: string | null | undefined): string | null {
	if (text == null) return `no ${ASSESSMENT_FILE}`;
	if (!assessmentVerdict(text)) return `${ASSESSMENT_FILE} has no \`Verdict: clean | repair | blocked\` line`;
	if (!assessmentHead(text)) return `${ASSESSMENT_FILE} has no \`head: <commit>\` line — the assessment names the tree it judged`;
	return null;
}

/** Assessment answers stay outside the agreement's approved material. */
export function isAssessmentRulingSource(source: string | undefined): boolean {
	return /^ASSESSMENT\.md(?:#|$)/.test(source ?? '');
}

/** Bind a durable reviewer question to its assessed head, not the checkout. */
export function assessmentRulingSource(text: string | null): string {
	return `${ASSESSMENT_FILE}#${assessmentHead(text) ?? 'unknown'}`;
}

/** Content identity ignores checkout newline conversion, never filesystem timestamps. */
export function assessmentContentSha(text: string | null): string | null {
	return text === null ? null : createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
}
