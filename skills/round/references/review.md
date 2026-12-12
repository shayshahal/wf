# Independent and human review

Use the entry and cwd rules in `../SKILL.md`. When you write the review records, read the
review-format guidance and the agreement guidance that `wf notes` links. Use `process/SHOW-ME.md`
from the wf root for the visual presentation (show, don't narrate; ASD-STE100).

- A configured native presentation adapter has priority over an external review UI. It prints a
  handoff. The session executes that handoff.
- For a UI-owning harness or a remote harness that is not configured, set `WF_NO_OPEN=1`.

## Independent assessment

The builder can agree and implement in the current context. The assessment needs a fresh reviewer
context that did not build the implementation.
- Use an available subagent, another session or another harness.
- A round that runs as a subagent starts its own assessor, as the host lines of `wf next` say. Each
  assessment gets a new assessor, also after a repair.
- These do not establish independence: an agent name, a different model, a rewritten report.
- If no independent context is available, save this handoff. Report that blocker.

Give the reviewer:
- the worktree
- the wf entry
- the current `wf brief assess` command

The brief supplies the agreement, the scope, the corrections and the evidence locations. The
reviewer reads the actual files and the diff. The reviewer does not read the conversation of the
builder.

The reviewer:
- is read-only for product code
- writes the assessment that the brief names
- judges intent, behavior and evidence, design, and project standards
- separates the findings by axis

Done when the fresh report covers the current checked implementation, and its findings or its
clean verdict are on disk. The commands enforce the freshness of the report and of the content.
They do not check the provenance of an LLM context. The task owner must choose an independent
reviewer.

After the assessment:
- An ordinary finding inside the agreement returns to implementation. Stay inside the repair budget.
- The builder answers it in the working document and supplies new evidence. The builder keeps the
  assessment unchanged.
- After a repair, a new assessment is needed. This is true also when only the evidence changed and
  HEAD stayed the same.

## T1: consequential agreement

For B/C work, run `wf agree <branch>` when the agreement is ready.
- Give the decision first. Then give short facts and a relevant view.
- Show all of these: the observed facts, the agreed behavior, the exclusions, the consequential
  choices and the verification. The supporting logs can stay linked.
- The verdict of the person is bound to the sha of the agreed material in `AGREEMENT-REVIEW.md`.

Send it and record the response:
- With a configured Inbox, `wf agree <branch>` sends T1 to the person's Inbox itself: one question
  (Approve / Changes requested) bound to the agreed-material sha, the material attached, recorded
  as a T1 question `q<n>`. Do not show T1 in your own thread or send it with `wf ask` or the Inbox
  tools: a subagent's thread is not where the person looks. `wf next` names the sent T1 and its link.
- The person's pick on that card is their verdict. `wf next` or `wf inbox` reads their reply and
  records it in `AGREEMENT-REVIEW.md` (the bound sha, their reply quoted, the verdict). No
  `wf decide`: it refuses a T1 question. Then follow `wf next`.
- An approval of material that changed after the send is not recorded. Run `wf agree <branch>`
  again: it sends the current material in the same thread and closes the old card. A reply that
  picked neither choice stays open: read it, then record what the person decided (below) or ask
  again with `wf agree <branch>`.
- A reply such as `2B` is Changes requested: wf records it so. Read it as: the decisions before 2
  stand, decision 2 becomes its alternative B, and 3 and later are unread. Answer the reply with how
  you read it (`wf inbox --reply-to <its id>`), for example `Read 2B as: 1 kept, 2 → B (credit on
  payment), 3–4 unread.` Then revise the agreement that way and run `wf agree` again.
- If T1 was not sent (the Inbox refused it), retry with `wf agree <branch>`, or show it in the chat
  with `WF_NO_OPEN=1 wf agree <branch>`.
- Without an Inbox, a configured review UI folds the response. With `WF_NO_OPEN=1` no UI opens:
  show the prepared material in the chat. Then, or after a `dismissed` result, obtain the person's
  actual verdict. Record it with `wf agree <branch> --verdict <approved|changes-requested|dismissed> --sha <agreement-sha> --note "<the person's words>"`. Use the sha from the prepared review. A dismissal is not approval.
- `--verdict` first reads the Inbox, and records a pick the person sent there. It is refused while
  any T1 card waits in the Inbox, for this material or an earlier one, or while a reply there carries
  a pick that is not recorded: the person answers the card, or a plain `wf agree <branch>` sends the
  current material and closes it. It is accepted when T1 was not sent or the reply picked neither
  choice; it then closes the T1 card in the Inbox. A send in doubt is settled by `wf inbox` first.
- Once T1 is approved for the current material, `wf agree <branch>` sends nothing: run `wf next`.
- Write only the actual ruling of the person. Editing the file is a transport. It does not give an
  agent permission to approve its own work.
- After the verdict is recorded, run `wf next`.

Done when the current agreed material has the approval of the person, or the requested changes
have returned to agreement. The T2 walk bullet and its indented recipe are working detail: a
recipe-only edit does not renew T1. A behavior change does. Final T2 still binds the full recipe.

## T2 and agreed checkpoints

### Agreed checkpoints

Before you cross a checkpoint that a human agreed, show its intended diff and the evidence for that
intermediate work.
The independent final assessment and final T2 walk are not checkpoint prerequisites.

1. Run `wf review <branch> --checkpoint [--base <ref>]`.
2. Show the prepared material. Keep its identity header. With a configured review inbox, follow
   the inbox steps of the final T2 below.
3. Record only the actual comments and verdict of the person.
4. Run `wf review <branch> --checkpoint --done`. Then run `wf next`.

`CHECKPOINT-REVIEW.md` records the outcome. Approval resumes the build. It never resumes delivery.

### Final T2

1. **Inspect.** Inspect the current agreement, the implementation diff and the independent
   assessment.
   - Run the preview or walk command of the project from `wf notes`, with the setup recipe of the
     agreement.
   - Use the native browser tools of the session. If they are not available, use an external UI,
     or give the exact URL and setup.
   - Start the presentation with: result, change, evidence, limits, and the next action of the
     person.
   - Keep a missing live verification visible. A screenshot or a reading of the code is not an
     automatic substitute.
   - For a UI change, check the required before/after PR images against the actual diff. Use
     `process/SHOW-ME.md#ui-changes-required-pr-images`. Complete the missing pairs before the T2
     handoff. After delivery, verify that both images render in the PR description.
2. **Prepare the record.** Run `wf review <branch>`. It prepares the bound review record and the
   inspection artifacts.
   - With a configured review inbox, the review goes to the person's inbox. The first run writes
     the exact diff and prints how to write the guide for it. Write the guide to the file it names,
     then run `wf review <branch>` again: wf sends the diff and the guide itself. Do not send the
     review with the inbox tools yourself. After the person asked for changes, the next review
     still covers the whole diff; its first chapter covers the changes they asked for, whatever an
     inbox recheck prompt suggests. The person's Approve or Send feedback is their reply to that
     review. Step 3 reads it; do not write the verdict into the file.
   - Otherwise use the configured UI. A native presentation handoff takes priority: the session opens its
     review tool and waits for feedback; wf has not opened that tool. Otherwise the configured diff
     adapter can open the review. `WF_NO_OPEN=1` keeps the external launch off.
   - Show the exact committed `base...HEAD` comparison (`merge-base` mode), using the base in the
     record. Check the submitted comparison too: a changed base or view needs a new review.
   - Use available entity and inferred call-path analysis as navigation, then inspect the text diff
     and proof. Inferred paths are not runtime traces or verification. Runtime installation and
     analysis settings remain opt-in. An unavailable analysis does not prevent ordinary review.
   - A UI response without a verified submitted snapshot is feedback only. Keep it quoted in the
     record with `verdict: pending`; verify the displayed comparison and evidence with the person
     and obtain their ruling on the prepared identities. If that cannot be established, stay pending.
   - Without a review UI, show the named files and obtain the person's actual comments and verdict.
   - Keep the reviewed identity header. It does not approve later product or test changes. A new
     review starts pending; a failed launch or unverified comparison cannot reuse older approval.
3. **Record the verdict.** After the person submits the verdict, run `wf review <branch> --done`.
   For an inbox review it reads the person's reply to the sent review and records it; it refuses
   an approval when the diff changed after it was sent. Then run `wf next`. If the person requested changes, the round returns to build. Its corrections
   and screenshots stay as obligations.

Done when the verdict is recorded on the actual material that you showed, and the tool accepted it.
- An agreed checkpoint permits the next agreed part of the work. It never permits a merge.
- The final T2 approves the delivery through `wf deliver`. That command rechecks freshness and
  reconciles the remote effects. It rebases onto a moved base. Only an identical patch keeps the
  approval.

### Agent T2

The person does T2. The project can name round bases where an independent agent can do the final
T2 instead (`agentT2Bases` in the project's `index.ts`). On every other base, T2 stays with the
person. A checkpoint review always stays with the person.

The T2 agent:
- did not build the round and did not write its assessments
- runs `WF_NO_OPEN=1 wf review <branch>` in the worktree of the round, and does what it prints
- judges the same material as the person: the diff, the agreement, the assessment, the evidence and
  what is not measured
- writes its comments, a `t2-by:` line that names itself and the project rule, and its verdict in
  `REVIEW.md`, then runs `wf review <branch> --done`
- does not deliver, post or merge

An approval is the person's Inbox reply only when wf recorded it under the review it sent
(`inbox-review:`), and the Inbox still gives that reply at `wf review --done`, for a review filed under
`wf review <round>` of the round's diff now. Never write an `inbox-verdict:` line yourself.

`wf review --done` refuses these approvals:
- an approval with a `t2-by: agent` line on a base that the project does not name
- an agent's approval of a checkpoint
- in a T3 round (a host's subagent, or a round that records its thread), an approval that is not the
  person's Inbox reply, on a base that the project does not name, and for every checkpoint
- in a T3 round, on a named base: an approval without the `t2-by:` line, one in a round that records
  no thread (`wf claim` records one), one whose thread T3 does not confirm, one whose `t2-by:` line
  names another thread, and one from a session that runs or ran the round or ran its build commands

Only `wf review --done` moves the round to delivery: never run `wf step pr` yourself.

A T3 round with the Inbox's code review off has no route for T2: the person turns it on, then the round
runs `wf review`.

wf guards against an agent that makes mistakes or takes a shortcut, not against one that forges the
round's files or environment. wf cannot tell which context wrote a verdict. That the T2 agent built
none of the round is the responsibility of the session that starts it.
