# Questions and blockers

Use the entry and cwd rules in `../SKILL.md`. A decision lives in the task record. Never keep it
only in chat or in an Inbox message.

## Record, ask, resume

1. **Register the question.**
   - For a new unresolved decision, run `wf ask`. Add `--to <person>` when the decision belongs to
     someone else.
   - To ask the person in your own words, run
     `wf ask --body <file>|- [--thread <name> | --reply-to <message id>] [--attach <path>]...`.
     The body is markdown with `:::question` blocks. Without `"<question>"`, the first question
     prompt is the recorded text. It records `q<n>` and sends it at once. A retry with the same
     words reuses `q<n>` and its idempotency key. It never posts twice.
   - A builder that cannot proceed writes the `BLOCKED.md` of the brief with a `Question:` line.
     Before the handover, register that question with `wf ask --blocked`.
   - An existing `q<n>` question stays mapped to the same question. On resume, do not create
     duplicates.
2. **Ask the person.**
   - Run `wf inbox`. It sends through the configured optional transport and saves the replies.
     `wf ask --body` has sent its question already.
   - If it is not available, use the question tool of this harness, or ask in chat. Quote the
     question with its round id.
   - A transport failure does not authorize the default answer.
3. **Wait.**
   - While you wait, do only independent authorized work that needs no such ruling. Examples:
     read-only investigation, or separately authorized tasks.
   - The open-question gates of the round still apply. Do not force a blocked brief or handoff.
   - When nothing useful remains, save the handover and end the turn.
   - Wakeups are optional. On each later resume, run `wf inbox` to get the replies before `wf next`.
4. **Record the ruling.**
   - Run `wf decide --q <n> "<their words>"`. Then run `wf next`.
   - A skipped, ambiguous or conflicting answer stays open. Ask for clarification in the same thread.

Done when the actual ruling is saved against its original question, and the next action of the
task shows it. An Inbox reply alone is not a decision record. It is not T1 or T2 approval, except the verdict
that `wf review --done` reads from the person's reply to a review `wf review` sent, and the pick on
the T1 card `wf agree` sent, which `wf next` and `wf inbox` record (review.md § T1).

## The Inbox

One thread has one sender: the transport of wf.
- Send everything that expects a reply through wf: `wf ask`, `wf agree`, `wf review`.
- If wf says `q<n>` was not sent (the Inbox refused it), the question stays recorded and the
  others still go out. Do not close it with `wf decide`: that records a decision. Instead:
  - Correct it: `wf ask --q <n> --body <file>|- [--thread <name> | --reply-to <message id>]`. The
    same words asked again do the same. It replaces the unsent message and keeps `q<n>`. To
    change the question's words, name it with `--q <n>`: other words without it open a new question.
  - Or drop it: `wf ask --withdraw <n> "<why>"`. It is recorded as withdrawn, not as a decision.
- If wf says `q<n>` may have reached the Inbox (the send timed out or was cut off), retry it
  unchanged: `wf inbox`. Do not replace or withdraw it: the person may already have it, and wf
  refuses both until a retry says sent or refused.
- If wf says `q<n>` is already in the Inbox under its key, the person has an earlier message.
  Do not ask it again; record their reply with `wf decide`.
- A question the round asked (`wf ask --blocked`, an assessment ruling) keeps its words: it
  closes with its answer, never with `--q` or `--withdraw`.
- A reply can wake the session. Its wake line names the reply id; the harness guidance that wf
  prints shows the line. Then:
  1. A reply to a review that `wf review` sent is its verdict: run the `wf review --done` that
     the review printed, then `wf next`.
  2. Any other reply: run `wf inbox` to save it, then record the ruling with `wf decide`.
  3. A reply that came after its question was decided is not saved by `wf inbox`. Its words are
     in the wake. Record what it changes with `wf decide`, or ask again with
     `wf ask --reply-to <reply id>`.
  4. Answer in the same thread through wf, with that reply id:
     - `wf ask --reply-to <reply id> --body -` when you ask again.
     - `wf inbox --reply-to <reply id> --body -` when you expect no answer.
- `--reply-to` takes the id itself. An empty value, or one that is another flag (`--reply-to $ID
  --body -` with `ID` unset), is refused: it is an unset variable, not a new thread. Quote variables.
- Do not answer with the Inbox tool of the harness. It can send as another sender. The thread
  splits, and your thread list shows only one half.
- Use the Inbox tool only for a message that expects no reply and belongs to no wf thread.
- Some harnesses end a finished subagent's session at once. The harness guidance that wf prints
  says whether a reply to a message wf sent still wakes it there, and what to tell the person when
  it cannot.

## Changed agreement

- An answer that changes the scope or the agreed behavior: run
  `wf decide --revise --q <n> "<renewed behavior>"`.
- An agreement change that nobody asked for: run the same command without `--q`.
- Rework the changed agreed material and get it approved before the dependent implementation.
- To accept an agreed behavior that is not met is an agreement change. It is not an exception that
  lives only in chat.

For a `fix or accept` ruling, record the `fix …` or `accept …` answer of the person. Do not record
the headings of the transport. Record `default` only when the person chose that default.

## Missing execution capability

Separate an engineering decision from a gap in a tool, a fixture, a runtime or a permission.
Record:
- the exact operation that failed
- the evidence
- the owner
- the smallest recovery or rerun action

Do not charge a product repair for a harness capability that is not available. Use `capabilities.md`
to choose a real fallback.

Use the existing authorized setup where possible. These are separate work and need authority:
- a change of shared configuration
- a repair of unrelated infrastructure
- a change to an account
- a new paid service

Do not grow the task into a fix of every missing prerequisite. Keep the task so that another
session can continue.
