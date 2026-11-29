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
that `wf review --done` reads from the person's reply to a review `wf review` sent.

## The Inbox

One thread has one sender: the transport of wf.
- Send everything that expects a reply through wf: `wf ask`, `wf agree`, `wf review`.
- A reply can wake the session. It starts with `Plannotator Inbox: <title> (<reply id>)`. Then:
  1. Run `wf inbox` to save the reply.
  2. Record the ruling with `wf decide`.
  3. Answer in the same thread through wf, with that reply id:
     - `wf ask --reply-to <reply id> --body -` when you ask again.
     - `wf inbox --reply-to <reply id> --body -` when you expect no answer.
- Do not answer with the Inbox tool of the harness (`plannotator_inbox`). It sends as another
  sender. The thread splits, and your thread list shows only one half.
- Use the Inbox tool only for a message that expects no reply and belongs to no wf thread.

In a T3 thread (`T3CODE_THREAD_ID` is set), this is required:
- T3 stops a finished subagent at once, and an idle session after 30 minutes.
- wf files its messages under the T3 thread. The reply then starts a new turn in that thread,
  also after T3 stopped it. The Inbox tool files under the agent session. Its reply waits until
  something starts that session again.
- The parent gets one more task completion for each reply that wakes a child. Read it as the next
  result of that child.
- The wake needs the T3 sign-in of the person, which lasts 30 days. When wf says that the Inbox
  did not confirm the wake, tell the person once: the window says what to do
  (`plannotator t3 login --url <T3 MCP URL>`). The question stays recorded. Read the reply with
  `wf inbox` when you work next.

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
