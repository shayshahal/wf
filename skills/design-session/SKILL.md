---
name: design-session
description: Run T1, the design session on a Class B or C round that produces the working agreement — ground the current behavior, decide the one consequential choice, cover the exclusions and the verification promise, and get T1's approval on the agreed material's sha. Use when a round is classified B or C, when someone asks for a working agreement or a design session, or when an AGREEMENT-REVIEW.md has come back and the agreement must be revised.
user-invocable: false
---

# Design session

Read `../../process/AGREEMENT-TEMPLATE.md` relative to this skill folder — it is the whole process, and it wins
over this file. Its formats: `CALL-STACK-FORMAT.md` (diff-syntax stacks) and `SHOW-ME.md` (the views
that carry a shape a stack cannot); what comes back from T1 is `REVIEW-FORMAT.md`.

You write `<round folder>/AGREEMENT.md` with the person: `## Observed` (facts, each sourced),
`## Agreed` (behavior, exclusions, the consequential choices stated as decisions, biggest first, each
with lettered alternatives, the verification promise, and **Not asked for.**: every addition no source asked for) and `## Verification` (one row
per case: what is checked, the command or assertion, and a `manual:` row where only a person can
judge). Agree any human checkpoints under `## Agreed`; the builder owns implementation steps and
delegation. Then `wf agree <round>` shows them the agreed material and folds their verdict
into `AGREEMENT-REVIEW.md`. The build starts only when that verdict is `approved` on the agreement's
current material sha.
