# Worktree lifecycle

The contract for a round's workspace. The code is the source for the mechanics: `src/worktrees/`
(`worktree.ts`, `new.ts`, `adopt.ts`, `serve.ts`, `reap.ts`, `session-workspace.ts`), `src/seams.ts`,
`src/gates/deliver.ts`; their header comments hold the incidents.

## Placement and binding

- wf owns the creation, placement and cleanup of the round workspace. Every adapter uses one checkout:
  `<worktrees folder>/<slug>`. The kit's folder is `<repo>/.claude/worktrees`; a machine may choose one
  folder of its own (`worktreesHome`). The machine chooses how to allocate and remove it (`createWorktree`,
  `removalPlan`); the location does not change per host. Existing rounds keep their paths.
- Setup is the project's: `setup`, `serve`, `teardown` in `projects/<name>/index.ts`. A raw
  `git worktree add` skips it.
- One round has one checkout. The cwd, chat, file tools, implementation and evidence all refer to that
  worktree and its Git branch. Run `wf …` there, never in the clone it was cut from.
- A host with a pinned session workspace binds the session to the round checkout before work. A shell `cd`
  changes only the shell. A session that cannot rebind hands off: absolute worktree path, the wf entry, the
  working document, the next action. A binding that is missing or unverifiable is a blocker, not permission
  to work through links between worktrees.
- Resume in the same checkout with `wf next`. A new worktree or a repeated initialization is a new round.
- Cleanup: leave the bound session first, then reap from a surviving checkout. Deleting a pinned session's
  workspace breaks its resume. The reader verifies only the calling session; archive the siblings too.

## Create (`wf new <branch> --class A|B|C [--base <ref>] [--check] [--id <token>]...`)

- Default base `origin/<the project's base branch>`. It makes the worktree, runs the project's setup, then
  `wf step classify`. `--class` is required except for `--check` (an agreement-first round has no code).
  `classify` only upgrades the class (A→B→C); the class that binds is measured again from the declared
  scope and changed files (`wf next`).
- `--id <ticket id>` refuses when a round folder or a commit already names the id. Read that first.

## A host's own checkout (`wf new <branch>` from it, or `--here`)

T3's `delegate_task` with `isolation: "worktree"` gives a child a checkout and a branch T3 named. A running
thread cannot rebind, and the host cannot bind a subagent to a checkout wf made (measured 2026-11-28), so
the round goes to the checkout: `wf new` adopts it, renames the branch to `<branch>` and runs setup and
classify. Plain `wf new` from a checkout bound to this session that has no round and no work of its own
adopts it too; `--new-worktree` cuts a separate worktree on purpose.

- Refused before any change: no native session or an unavailable binding; a session bound to the project
  root; a shell outside the bound checkout; the main checkout; a detached HEAD; a base, release or deploy
  branch (as the checkout's branch or as `<branch>`); a checkout that is already a round; tracked or
  untracked changes; a branch published with an upstream of its own (the rename would orphan the remote
  branch and its PR; an upstream that is only the round's base is fine).
- The base is fetched first. Only a checkout with no commits of its own is adopted, and it is fast-forwarded
  (T3 cut a subagent's checkout from a local base months behind its remote, 2026-11-28). Commits the base
  lacks are refused with the commands to carry them over; wf never rewrites them. Before the fast-forward it
  refuses paths the base adds where this checkout has an ignored file or folder (`merge --ff-only`
  overwrites them with exit 0, measured 2026-11-28, git 2.54).
- Ports, hostnames, the database and the PR branch derive from the branch name. `.wf/state.json` records the
  old and new names as `adopted`; binding checks accept that old name at this exact path while Git is on the
  round's branch (the JX-1426 protection). The checkout is recorded as the host's in the common Git
  directory (`wf-host-owned/`) before the rename. A failure after the rename is resumed by running the same
  command again.
- Reap of an adopted round stops what the round started, runs teardown, archives the record and removes
  `.wf/`. Inside a T3 thread (its MCP credentials in the environment) reap then archives every active T3
  thread whose worktree is that checkout, children first (an archived thread cannot receive messages, so T3
  does not recreate the checkout), runs `git worktree remove` without `--force`, deletes a merged round's
  branch and forgets the record (src/worktrees/host-checkout.ts, src/plugin/t3-threads.ts). A refused
  archive, a dirty tree or a folder a live session holds (Windows) stops it with what to run again; the
  round's own reap keeps its checkout for the coordinator's `wf reap <branch>`; `wf reap --released` does
  every released checkout (dry unless `WF_FORCE_REAP=1`). T3's `worktreeSettledAfterDays` is not used: it
  removes a settled round that still waits on its merge (2026-12-12).
- Outside T3 the checkout and branch stay (the host made them, and Git cannot delete a checked-out branch);
  remove them through the host. There, no reap removes a recorded host checkout: not a repeat reap, a forced
  one, a journal recovery, a moved checkout (found by its branch), or a machine plan. Each plan step declares what
  it removes (`removes`, `seams.ts`); reap refuses a step that removes the checkout, or a folder holding it,
  or declares nothing. The guard fails closed on an omission, not on a false declaration.
- If the host removed the checkout first, `wf reap <branch>` still releases the stack, database and routes
  once, with the project's tools from a surviving checkout. The record (`wf-host-owned/<hash>.json`) is
  marked reaped, then deleted only when nothing keeps it (no registered worktree, no `.git`, no checked-out
  branch, only folders and links left). A plain worktree on a reaped record's branch is refused by
  `wf reap`; remove it with `git worktree remove`.
- Without delegation (a bare-repository project) the fallback is launching the existing worktree; it does
  not wake its parent.
- Asking the person from a child: T3 ends a delegated child as soon as its task finishes (0.4 s, measured
  2026-11-29), so a reply to a message sent with the agent's own Inbox tool waited for the parent. Everything
  that expects a reply goes through wf (`wf ask --body`, `wf agree`, `wf review`), which files it under the T3
  thread; the Inbox's T3 wake then puts the reply into the finished child as a new turn. The child answers
  through wf too (`wf ask --reply-to`, `wf inbox --reply-to`). It needs the person's `plannotator t3 login`.

## Ports and stacks

- Each branch has one hashed port P (`ports.ts`, 10000–19999); the project spreads its apps from there.
- No worktree is served from its creation (Shay, 2026-10-04: a stack per worktree was too much).
  `wf serve [--wait]` starts the project's `serve`; `wf brief assess`, `wf check` on a `stack` task and
  `wf review` run it themselves.
- `wf next` and `wf step` release idle stacks at classify, agreement, held, approved, merged and human waits
  that are not a review. Build, assessment, CI waits and T2 review keep theirs. `wf serve --stop` stops a
  recorded server tree without removing the checkout or database.
- Release verifies ownership before it stops, records descendants and creation times before it signals,
  confirms the processes are gone and the endpoints closed, and clears the PID record only then. An
  unavailable probe means unknown, never absence. A partial release keeps `.wf/serve-owner.json` and
  `serve.pid`; `wf serve --stop` retries, and an interrupted one finishes from its saved identity. A stop
  handle from an older start cannot release a replacement. A lock is reclaimed only when its creator is
  provably dead; otherwise inspect, never kill by path. An automatic release that fails warns and does not
  block the action; an explicit stop refuses and keeps the record.

## Checks

`wf check` runs under an owned supervisor with a 30-minute task timeout and recovery records in
`.wf/check-processes/`. Cancellation releases the observed descendants before it returns a failed
measurement; an unconfirmed release cannot supply green evidence, and leftovers that are unknown or running
refuse a new run.

## Reap

- `wf reap` refuses unless `.wf/state.json` says `step: "merged"`; `WF_FORCE_REAP=1` overrides (it discards
  the worktree and local branch). A worktree that never entered the workflow can be removed.
- It changes to a surviving checkout first, stops the tree's processes, runs the project's teardown while the
  worktree exists, removes the worktree, then runs teardown again. Every step tolerates "already gone".
- The recovery journal lives in the common git directory, outside the target. Rerun `wf reap <branch>` from a
  surviving checkout to continue it. The target's directory identity must match the journal: a replacement
  checkout is refused, and a journal without identity finishes only while the target is absent. A failed
  directory removal keeps the journal; a paperwork failure releases the lock and deletes nothing.

## Delivery and follow-up

- One round is one PR to the base branch. After T2, `wf deliver` publishes it and leaves it open; the project
  tracker note says the work is in the PR and awaits merge (none for a ticketless round). The worktree and
  branch stay until the person merges.
- `wf deliver` never pushes a branch behind its base: it fetches and rebases, so the pre-push hook checks the
  tree that will merge (2026-11-02: #662 merged 31 minutes behind a dev that had #657, and dev's svelte-check
  went red). An identical patch (`git patch-id`) keeps the T2 approval; a conflict or changed patch is put
  back and refused: rebase by hand, recheck, assess and approve again.
- After the merge, `wf deliver` again records the receipt, unlocks reap and runs the project's full check on
  the merged base in a temporary worktree. A red or unchecked base does not undo the delivery; deliver prints
  it and `wf next` tells the user.
- The round folder's record merges with the PR (JewelryX: the `.md` files, the seals, the `repro/` sources).
  The rest is raw evidence (run output, captures, dumps, videos): `wf deliver` never commits it and refuses to
  first publish a branch that does. T2's approval does not cover uncommitted evidence; evidence the branch
  commits stays covered. `wf reap` keeps a copy, gitignored files included, in `~/.cache/wf-reaped/<slug>/`.
- More product work starts a fresh branch: `wf new <new-branch> --reopen --class A|B|C --id <id>`;
  `EARLIER.md` links earlier deliveries and rulings. The new round has a fresh agreement, assessment and T2.
- A merged round refuses workflow mutations. Post and reap are not its next action when the product content
  differs from the delivered receipt (or from the bound T2 tree on a round before receipts). Older unbound
  rounds can post their saved note; cleanup needs the original evidence restored or `WF_FORCE_REAP=1`. The
  installed pre-remove hook enforces the same guard. `wf step merged` opens the reap gate.
