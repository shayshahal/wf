# wf

A portable skill for taking a project task through agreement, implementation and verification,
independent review, human approval and safe delivery. The agent uses whichever harness it has;
wf does not select its model, spawn its workers or require a particular terminal UI.

The skill owns the workflow instructions. Small executable tools prepare workspaces, measure results,
retain decisions and enforce approval/delivery safeguards. Project facts and verification recipes live
in the project's repository; each task keeps its durable memory in its worktree (JewelryX:
`bug-reports/<round>/`, plus `.wf/` machine records). The previous chat is not required to resume.

## Use as one skill folder

From this checkout, with Node >=22.18:

```sh
node wf.mjs skill export /path/to/skills/round
```

Choose a new destination. The command refuses to overwrite an existing directory. Give the exported
folder to a harness that supports skills, or tell any agent to read its `SKILL.md` explicitly:

```text
round/
├── SKILL.md
├── references/             # Branch-specific intake, review, questions and fallback guidance
└── scripts/
    ├── wf.mjs              # The portable entry
    └── runtime/            # Generated from the kit's one source, not another implementation
```

Run its tools as `node "/path/to/skills/round/scripts/wf.mjs" <command>` from the project/round.
No plugin, globally installed `wf`, runtime npm dependencies or named agent profiles are required.
The folder includes the currently configured project adapter (JewelryX); it is portable between
harnesses, not a claim that arbitrary projects or operating-system prerequisites need no setup.
The kit exports no `env/`, secrets, sessions, task state, git metadata or development dependencies.
It can be moved or re-exported without keeping this checkout.

Start with `notes` for the project's prerequisites and workflow references. `next` identifies the
current allowed work; `brief agree|build|assess` supplies its context and handoff. Each brief identifies
the exact workspace, configured entry, saved request and full working document to read; inline excerpts
are orientation, not a replacement for verification/evidence records. Phase procedures apply to the
current assignment; agreed scope, decisions and corrections survive session changes. Agreement/build
can run in the current session. Assessment requires a fresh independent context, supplied by this or
another harness; it reports repairs rather than rewriting the builder's agreement. The tools enforce
report freshness but cannot prove an LLM context's independence.
Missing capabilities produce an explicit blocker/handover, not a silently weaker completion standard.

A configured machine launcher is still useful for machine-specific infrastructure. Keep using the
entry that created an existing task: changing harnesses does not authorize changing its environment.
`WF_NO_OPEN=1` suppresses external editor/browser windows for a remote or UI-owning harness.
Both the kit (including installed/exported skill bootstraps) and machine entries detect authenticated
T3 Code sessions and supply native-tool handoffs ahead of external review UI. This keeps the round's
entry and machine identity unchanged; the session executes the tools and records the actual ruling. Claude Code retains its
no-external-window default. Human-facing documents use compact decision sheets and visual views
(`process/SHOW-ME.md`); generated UI presents the files, never replaces their approval identity. Inbox,
review UI, delegation, wakeups and durable execution are optional conveniences; plain sessions save
and resume rather than claiming to run after exit.

**Changing wf:** [DIRECTION.md](DIRECTION.md) records the consolidation goal. The skill is
`skills/round/SKILL.md`; [AGENTS.md](AGENTS.md) governs changes to the tools.

## Where things are

`wf.mjs` is the kit's entry. The code is under `src/`, one module per command, each with a `*.selfcheck.ts`
beside it. Each module's header comment holds the incident behind its rules.

- `src/run.ts` dispatches; `src/paths.ts` says where wf's own files are (`WF_ROOT`).
- `src/seams.ts`: what differs between machines (worktrees, database, review screen, notifications) and the
  kit's defaults. An env's own entry plugs its pieces in: `env/wf.mjs` is Shay's.
- `src/project.ts` → `projects/<name>/`: everything project-specific (below).
- `src/round/`: a round's state and loop. `state.ts` is `.wf/state.json` (versioned; an old-route round is
  refused before mutation); `next.ts` is `wf next` (the current
  work or unmet condition, no model selection or agent dispatch); `agreement.ts`; `brief.ts` + `prompt.ts`
  (`wf brief <phase>`); `step`, `ask`/`decide`, `inbox`, `corrections.ts` (`wf correct`), `claim`,
  `records*.ts`, `status`, `notes`; `wait.ts` (`wf wait <log>`: returns when a background run writes its
  end line, instead of a fixed `sleep`).
- `src/gates/`: `classify`, T1 (`agree.ts`), T2 and checkpoints (`review.ts`), approval identity
  (`review-format.ts`, `content-identity.ts`), `agent-t2.ts`, `deliver.ts` (safe, resumable delivery),
  `check.ts` (an optional affected-check runner, not handoff authorization).
- `src/worktrees/`: `worktree.ts` is the one interface to worktrees: list, ports and slugs, create
  (`wf new`), adopt a session host's checkout (`adopt.ts`), serve (`wf serve`), remove (`wf reap`). All
  worktrees live in `<repo>/.claude/worktrees/` or the env's `worktreesHome`. `src/worktrees/disposable-workspace.ts`
  is the guarded allocation and cleanup capability under them (limits: `docs/reviews/194/BUILD.md`).
- `src/skill/skill-export.ts` exports the portable skill; `src/plugin/` writes `claude/agents/` from
  `agents/`, fills paths into text (`anchor.ts`) and supplies T3 Code's native handoffs.
- `src/selfcheck.ts` runs every selfcheck, tsc and eslint; `src/boundary.selfcheck.ts` fails if the kit
  reaches into `env/`.
- `env/`: Shay's machine, which the kit never imports: worktrunk and its hooks, self-update
  (`env/update.ts`), plannotator, Rex and Herdr adapters, per-project databases and portless (`env/projects/`).
  `env/coordinator.ts` puts every Inbox thread a round starts under the Inbox coordinator named in
  `~/.config/wf/coordinator.json` (`{session, thread}`; none: off), keeps its status line on the round's step,
  attaches the round's PR once published, and marks it done at merged or reap. When another session takes over
  that chat, wf finds it in the Inbox and saves it there. `wf coordinator` lists what it looks after; its log is in
  `~/.local/state/wf/coordinator/`.
- `skills/round/SKILL.md` (+ `references/`): the one workflow source ("start 662", "resume 662");
  `skills/design-session/` for T1; `skills/show-me/` for views.
- `prompts/*.md.in`: pristine templates for `agree`, `build` and `assess` (`wf prompt <phase>`). They
  name wf's files as `{{wf}}/…` and project notes as `{{project}}/…`; `wf prompt`, `wf brief` and
  `wf notes` fill in the paths when read (`anchor.ts`), so installation keeps them relocatable. The `.in`
  suffix also protects the first upgrade through an older installer's markdown anchoring.
- `.claude-plugin/` + `claude/`, `agents/`: the optional Claude Code packaging and helper profiles
  (`round-worker`, `codebase-locator`, `codebase-analyzer`, `harness-fixer`).
- `process/`: `LIFECYCLE.md` (worktree contract), `CLASSES.md`, `AGREEMENT-TEMPLATE.md`, `REVIEW-FORMAT.md`,
  `SHOW-ME.md` (the views a document carries), `CALL-STACK-FORMAT.md`.

## Install (the team: the Claude Code plugin)

The kit alone, as a Claude Code plugin: this repo is its marketplace (`.claude-plugin/`).

- **Install:** in Claude Code Desktop, add the marketplace `shayshahal/wf` and install `wf`; or
  `claude plugin marketplace add shayshahal/wf` then `claude plugin install wf@wf`.
- **It carries:**
  - the skills `wf:round`, `wf:design-session` and `wf:show-me`;
  - optional helpers `wf:round-worker`, `wf:codebase-locator`, `wf:codebase-analyzer` and
    `wf:harness-fixer` (generated by `node src/plugin/plugin.ts`). There are no dispatch, fork
    restriction or handback hooks; the same skill works without these profiles.
- **Needs:** git, gh, node ≥ 22.18 (wf is TypeScript, which Node runs as is from 22.18), the project's own tools (JewelryX: pnpm, uv), and one MongoDB
  (`MONGO_URL`, default `mongodb://127.0.0.1:27017`; JewelryX: unset and down, wf brings up the repo's
  own with Docker). The project's `.env` files sit in the
  person's clone, where they keep them to run the app; every round's worktree copies them.
- **Try a change without installing:** `claude --plugin-dir <this clone>`.
- **Updates:** turn on auto-update for the `wf` marketplace (`/plugin` → Marketplaces → wf →
  Enable auto-update). It is off for every marketplace but Anthropic's, and the plugin then stays at
  the version first installed (BJEW-562, 2026-09-27: 0.1.0 ran the round after 0.1.2 merged). A
  push reaches the team only with a new `version` in `.claude-plugin/plugin.json`: that bump is the
  release. Auto-update runs inside a session, up to ten minutes after its first message, and the
  session keeps the version it started with: a merge reaches the session after next (BJEW-602,
  2026-09-27: started 15 minutes after 0.1.6 merged, it ran 0.1.4 and posted to Monday before T2).
  To start a round on what was just merged: `claude plugin update wf@wf` in a shell first.
- **A round's session:** open the clone as it is: its own branch in the branch picker, the
  *worktree* box off. `wf new` makes the round's branch and worktree, and the session moves into
  it; `resume <id>` does the same. Picking the round's branch fails (git: it is checked out in the
  round's worktree), and a Desktop worktree is one the round never uses.
- **Does it reproduce?** `/wf:round check <id>`: a round that measures the ticket's `## Repro` and
  stops, with the tracker untouched. "go" turns it into the round; "stop" reaps it.

## Projects

wf runs rounds on one project at a time, named in `project.ts`. `projects/<name>/index.ts` is the only
file the rest of wf imports from it. It gives wf:

- names, ports and URLs of its apps; which changed files are pages
- `setup`, `serve`, `teardown`; `checks` (the commands `wf check` runs); `waitForVerificationReady`
  (execution readiness for app-driven checks; it does not certify login, data or test outcomes)
- its round folder, base branch, round branches, people, contract-paths file, tracker note
- `agentT2Bases`: the round bases (the PR's base branch; `*` matches within one path segment) where an
  independent agent may do T2 instead of the person (`src/gates/agent-t2.ts`). JewelryX:
  `refactor/business-transactions` only (Shay, 2026-12-07); `dev` stays with Shay
- `records`: the repository its round folders live in, or null while they live in the product repo
- `guidance`: its notes for agents, in its own repo. A note with `globs:` frontmatter goes into the build
  and assessment briefs when a changed file matches (`src/round/guidance.ts`)
- `commands`: wf subcommands only this project has (JewelryX: `seed`, `show`)

Next to it: `ROUND.md` (tracker, statuses, people, branches), `prompts/<phase>.md` (appended to that
phase's prompt).

### Round records in their own repository

A project that names `records` (`{ repo, branch }`) keeps round folders out of the product. Every checkout
sees them at the same path, as a git worktree of one bare clone of the records repository
(`<git-common-dir>/wf-records.git`, `src/round/records.ts`). Details are in that file's header.

- `wf new` refuses a base that still tracks the rounds folder and mounts the records. `wf deliver`
  commits the round's record in the mount and pushes it before the product (safe to repeat); the product
  gets an empty commit with `Round-Record: <repo>@<sha>:<slug>`.
- T2's approval stays one `tree:` hash: the product without the rounds folder, with the round's own
  record grafted back.
- `wf reap` refuses while the mount holds an unpublished record commit.
- `wf records` mounts or refreshes the records in any checkout; `wf records seed` and `wf records move`
  copy or move a round's files.
- `wf ticket` says the round's tracker ids; `wf ticket JX-1 [JX-2 …]` corrects them and `wf ticket none`
  marks the round ticketless. Each change is kept (`ticket_changes`); once the note is posted, it is refused.

JewelryX names none yet (`records: null`): with it null, every round works as before.

## Install (Shay's machine, the kit with `env/`)

The team installs the kit alone. Needs: git, node ≥ 22.18, [worktrunk](https://github.com/max-sixty/worktrunk) (`wt`), `gh`, pi and/or
Claude Code, plus what the project's `setup` runs (JewelryX: pnpm, uv, docker, portless).

1. `git clone https://github.com/shayshahal/wf ~/work/wf`: the editing clone. Never run wf from it.
   Run `npm ci` in it for the manual self-check tools (wf itself needs no packages).
2. `node ~/work/wf/env/update.ts`: installs the committed code into `~/.local/share/wf`, and wf's
   agents into pi (`~/.pi/agent/agents`). Claude Code gets wf from the plugin, as the team does:
   nothing of wf goes into `~/.claude/`, where a user-level agent or skill would outrank the plugin's.
3. Put `wf` on the PATH through Shay's entry: `~/bin/wf` is
   `exec node "$HOME/.local/share/wf/env/wf.mjs" "$@"`, and `~/bin/wf.cmd` is
   `@node "%USERPROFILE%\.local\share\wf\env\wf.mjs" %*`.
   The installer also puts the agents' short command, `wfk`, beside them (`env/shim.ts`: `~/bin/wfk` and
   `~/bin/wfk.cmd`, for bash, cmd and PowerShell). `wfk` runs the entry that made the round (from
   `.wf/state.json`), and this copy's `env/wf.mjs` outside a round. `next`, `brief` and the prompts print
   `wfk` when it is on the PATH and would run the same entry, else the full `node "<entry>"` line.
   `WF_FULL_COMMAND=1` keeps the full line. Windows also has `WF.msc`, which is why `wf` is not the agents' name.
   The team kit has no `env/`: put a shim that runs `node <kit>/bin/wfk.mjs "$@"` on the PATH.
4. Skills: add `~/.local/share/wf/skills/round`, `~/.local/share/wf/skills/design-session` and
   `~/.local/share/wf/skills/show-me` to pi's `settings.json` `skills`. Each path is a stable entry
   point: the skill's directory keeps its name across releases, so a registered path never dangles
   (its folder and its frontmatter `name:` move together).
5. `wf hook install`: worktrunk's user config gets the project's hooks, calling the installed copy's
   `env/wf.mjs`.
6. The project's clone: a bare repo, and a worktree for its base branch (JewelryX):
   ```
   git clone --bare https://github.com/Raynw-MediaTech/jeweleryx ~/work/jeweleryx/.bare
   echo 'gitdir: ./.bare' > ~/work/jeweleryx/.git
   git -C ~/work/jeweleryx/.bare config remote.origin.fetch '+refs/heads/*:refs/remotes/origin/*'
   git -C ~/work/jeweleryx/.bare fetch origin      # a bare clone has no origin/dev until this
   git -C ~/work/jeweleryx/.bare worktree add ~/work/wt/jeweleryx/dev dev
   ```
7. The project's secrets, on this machine (JewelryX: the four `.env` files `.worktreeinclude` names,
   from `.env.example` plus the real values) at the same paths under `~/.config/wf/<project>/`.
   Every new worktree copies them from there.

## Update

After a push to `main`, the next `wf` command installs it by itself and prints
`wf: updated <old> → <new>`. `wf update` fetches first. After changing `env/hook.ts` or the project's
`setup` steps: `wf hook install` again.

A merged round owns one PR. More work on the ticket starts a fresh branch: `wf new <new-branch> --reopen
--class A|B|C --id <id>`. `WF_FORCE_REAP=1` explicitly discards a worktree and local branch.

## What wf enforces

wf guards against an agent that cooperates but makes mistakes or takes a shortcut: it reuses a stale
reply, approves its own work, points at the wrong round, or acts on a line meant for another session.
It does not promise to stop a hostile agent that forges files or environment variables in its own
worktree (`.wf/state.json`, REVIEW.md, `.wf/review/` and the environment are all the agent's to write).
Phase procedures, the Inbox flows (T1, T2, questions), corrections and the T3 subagent round are in
`skills/round/`, and in the header comments of `agree-inbox.ts`, `inbox.ts`, `corrections.ts` and
`src/plugin/t3-round.ts`.

Enforced:
- an assessment must name the current HEAD and be a new report after each build or repair;
- a T2 approval is bound to the implementation it judged and needs a finished assessment; deliver
  needs that approval. Only `wf review --done` moves a round to step pr (a `wf step pr` from the
  command line is refused), and it records what it checked (`t2_approval` in `.wf/state.json`: the
  person's Inbox reply, the T2 agent's confirmed thread, or the chat outside T3, with the approved
  content). A `wf step` back drops it; a correction keeps it, and deliver ties it to the content. In a
  T3 round deliver requires that record for REVIEW.md's approval and checks who approved again;
- an approval is the person's Inbox reply only when wf recorded it under the review it sent
  (`inbox-review: <ref>`), and the Inbox, read again at `wf review --done`, still gives that reply with
  that verdict. What the Inbox stores with the review binds it, not REVIEW.md's lines: its thread must
  be `wf review <round>`, and its `guide.input_sha256` must equal the hash of the guide wf kept for
  that review (`.wf/review/guide.<ref>.json`) and the round's diff now. A reply to an earlier diff of the
  round (before a repair) or to another round's review is refused, at its import and at every `--done`
  in a T3 round. A hand-written `inbox-verdict:` line is not the person's;
- `wf review --done` refuses an approval marked `t2-by: agent` off `agentT2Bases`, and an agent's
  checkpoint approval;
- in a T3 round it refuses every approval that is not the person's Inbox reply, except an agent's T2
  on an `agentT2Bases` base (`src/gates/agent-t2.ts`). A T3 round is one run from a T3 subagent, or one
  whose state says it runs in T3 (`round_thread`, or `t3: true`, which `wf new` writes for any round it
  makes in a T3 subagent, adopted or not), whatever a later caller's environment says. The agent's T2
  needs a recorded `round_thread`, the `t2-by:` line, and a caller whose thread T3 itself confirms
  (`orchestrator_capabilities` answers with the thread the session's T3 credentials belong to), that
  the `t2-by:` line names, and that has never run the round (`round_thread`, `former_round_threads`)
  nor its build commands (`wf brief agree`, `wf brief build`, or any command-line `wf step` but
  `classify`: `builder_threads`). A
  thread that runs build commands without being the round's is told to `wf claim` the round;
- a T3 round with no Inbox, or with its code review off or unreachable, has no other route: `wf review`
  says the person's Inbox with code review is needed, and nothing in the environment bypasses it;
- a round made with `wf new --inbox-only` (state `approvals: inbox`) keeps the same rules from a harness
  that is not T3, Pi Roam for one: T2 and checkpoint approvals come only from the person's Inbox reply, and
  deliver needs the approval `--done` recorded, except an agent's T2 where the harness confirms the caller. Outside T3 and Pi Roam, a round made without it
  still takes a chat verdict as the person's;
- in Pi Roam the wf bridge plugin marks each bash call that names wf with the conversation that made it, by a
  ticket that ends with the call (`src/plugin/pi-roam-round.ts`). A round made or claimed there is held to the
  T3 round's rules: `wf claim` in the session that runs it, then its own fresh assessor and T2 agent. All branches
  of a session's main conversation are one thread, so a round cannot approve itself from another branch, nor can an agent
  forked from it or any session's main agent. `wf claim` also lists the round for the bridge, which wakes the session
  on the person's replies;
- merge stays the person's: `wf deliver` never merges, and a pending or blocked correction (`wf correct`)
  prevents delivery even before file bytes change; changed reviewed content needs a fresh T2, and a
  historical approval is never edited;
- a PR that still conflicts, or whose base is stale, is not reported ready for merge; unknown mergeability
  or an unavailable remote gives retry guidance, not an inferred conflict or a handoff;
- one round's paperwork is never committed into another's (`foreign-paperwork.ts`), and a round with
  raw evidence in its commits is refused (`wf deliver` commits only the round's record);
- REVIEW.md and ASSESSMENT.md are read with any line ending (LF, CRLF, a lone CR), and a record wf
  reads that holds U+FFFD (a character lost in an encoding) is warned about.

Said, not enforced:
- that the assessor and the T2 agent built none of the work, and that each repair gets a new assessor:
  wf cannot tell which context wrote ASSESSMENT.md or REVIEW.md;
- anything a hostile agent forges: a fake `T3_MCP_URL` server or another thread's T3 credentials, a
  rewritten `.wf/state.json` (its `round_thread`, `former_round_threads`, `builder_threads`, `t3` or
  `t2_approval`, or its `step`), or a guide file and REVIEW.md section matched to a reply;
- rounds made before `t3: true` existed (2026-12-08) that record no `round_thread`: with the T3
  environment cleared, wf takes them for rounds outside T3.


## Self-checks

From this folder: `node src/selfcheck.ts` (every `*.selfcheck.ts`, wf's and the projects', `tsc`, and
lint-kit's error-handling rules through `eslint`, in parallel; `npm ci` first). Pure checks, no network;
`review.selfcheck.ts` needs a git checkout (this one). Each completed check prints its elapsed time.
The suite is manual: wf has no mandatory selfcheck pre-push hook.

For an edit loop, pass explicit relative selfcheck paths:

```sh
node src/selfcheck.ts src/round/next.selfcheck.ts src/round/ask.selfcheck.ts
```

`node src/selfcheck.ts --changed [ref]` selects the checks whose static imports reach a file changed since
`ref` (default `origin/main`) or in the working tree, plus tsc and eslint. A change to a core module such as
`src/models.ts` reaches most checks; a change to a leaf reaches few. A check that only drives `wf.mjs` is not
followed through the CLI: name it too. The run is bounded: `WF_SELFCHECK_JOBS` checks at a time (default
min(6, cpus/4)) and `WF_SELFCHECK_TIMEOUT_S` seconds each (default 300), after which a check is killed with its
children and reported `TIMEOUT`. Each result line ends with `[done/total]`.

A selfcheck that drives the CLI uses `wfSync(args, { cwd, env })` (or `wfAsync` when the check serves HTTP
from its own thread for wf to probe) from `src/in-process-wf.ts`, not `spawnSync(node wf.mjs ...)`: it runs the
same `run()` in a worker thread (about 0.1 s against ~1 s for a process here). Use a real process to test the
entry files themselves (`wf.mjs`, `env/wf.mjs`, an exported skill's `scripts/wf.mjs`, the hooks), anything that
needs `NODE_OPTIONS` (read at process start), and a command that must change into another directory.

This runs those files plus tsc and eslint, and labels the result **focused**, not full delivery
proof. Unknown paths refuse the whole selection before any checks start. No arguments still runs
every check, when you choose to run the complete suite. Report which checks ran and any known
failures when publishing. On failure, use the printed check path to isolate it and collect diagnostics
before another full-suite attempt.
