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

- `wf.mjs`: the kit's entry. The code is under `src/`, one module per command; the pure functions are
  checked by the `*.selfcheck.ts` files `src/selfcheck.ts` runs (beside the module that owns them):
  - `src/run.ts` is the dispatcher; `src/paths.ts` says where wf's own files are (`WF_ROOT`)
  - `src/models.ts`: optional helper profiles' effort level (`low` for the read-only judges, `medium` for the
    rest) and `wf models`, the model each level runs on here. Agent files say `effort:`, never a
    model: Claude Code's aliases are the kit's, pi's patterns are Shay's (`env/models.ts`)
  - `src/seams.ts`: what differs between machines (worktrees, the database, review screen,
    notifications, the model for each effort level) and the kit's defaults for it. An env's own
    entry plugs its pieces in: `env/wf.mjs` is Shay's.
  - `src/project.ts` → `projects/<name>/`: everything project-specific. See *Projects* below.
  - `src/round/`: a round's state and its loop. `state.ts` is `.wf/state.json` (versioned; an
    old-route round is refused before mutation); `next.ts` is `wf next`, the current work or unmet condition
    from its state and files (no model selection or agent dispatch); `agreement.ts` is the working
    agreement (which file it is, the agreed-material sha T1 binds, the verification cases);
    `brief.ts` + `prompt.ts` are `wf brief <phase>`, what a phase agent runs first. Each build-to-assess
    handoff records the previous assessment's content identity: a fresh report is needed even if only
    the evidence changed and HEAD stayed the same. Each report records `assessed-at`; touching an old
    report cannot send the completed build back to repair. Legacy visits without a recorded identity
    get one fresh assessment rather than guessing from file timestamps. Build reasons survive in
    state, served briefs and `wf status --inspect`. A cleared handoff gap re-evaluates the existing
    assessment for freshness and T2 instead of requiring an empty rebuild;
    `step`, `ask`/`decide` (`decide --revise` sends a round back to `agree` for a new T1),
    `inbox` (posts user questions through the env's optional transport and saves replies; `decide`
    records the ruling), `corrections.ts` (`wf correct`, durable authored instructions, explicit
    disposition and source deduplication), `status` and `notes`.
    Builders and assessors receive the prior assessment and recorded question answers plainly; the
    builder chooses verification and repairs and the independent assessor judges the evidence, with
    no prescribed repair-response records or verification-ruling receipts. `clean` goes to T2,
    `repair` returns to build within a bounded budget, and `blocked` (or exhausted repairs) records
    one contextual user question. wf does not derive those outcomes from assessment prose.
  - `src/gates/`: `classify`, T1 (`agree.ts`), final T2 and optional checkpoints (`review.ts`),
    review/approval identity (`review-format.ts`, `content-identity.ts`) and safe resumable delivery.
    `wf check` is an optional project affected-check runner, not handoff authorization. Agents run
    normal project commands through their harness; final review judges the evidence. Supervised
    execution and isolated baseline helpers retain resource ownership without assertion/proof policy.
  - `src/worktrees/`: `worktree.ts` is the one interface to worktrees: list, ports and slugs
    (`ports.ts`), create (`wf new`), remove (`wf reap`). wf chooses one folder for every allocator:
    `<repo>/.claude/worktrees/`, or the env's `worktreesHome` (Shay's: `~/work/wt/<repo>/`); envs
    may plug in allocation mechanics, not a different host's workspace.
    Native sessions bind to this existing checkout; `session-workspace.ts` refuses mismatched round
    work and cleanup of the calling session's workspace. Existing rounds keep their paths.
    No worktree is served from its
    creation: `wf serve` (`serve.ts`) runs the stack in the background (pid and logs in the
    worktree's `.wf/`), started by the phases that use it (`wf brief assess`, `wf review`, or a
    person running `wf serve` for the repro or a live check). `wf next`/`wf step` release
    idle stacks at classify, agreement, held, approved or merged boundaries and non-review human waits;
    build, assessment, CI waits and T2 review keep theirs. `wf serve --stop` closes only the recorded server
    tree, without reaping the checkout or database; use it after a helper checkout's live work.
    Stops verify process identity and working directory, rather than trusting a recycled PID, and await
    shutdown before clearing the record. Unverified ownership warns at a phase boundary without blocking
    its action; an explicit stop refuses and preserves the record.
  - `src/skill/skill-export.ts`: exports the self-contained skill from the canonical instructions and kit;
  - `src/plugin/`: `plugin.ts` writes `claude/agents/` from `agents/`; `anchor.ts` fills the paths
    in text (below); `t3code.ts` + `t3-workspace.ts` supply portable native presentation and workspace binding
  - `src/selfcheck.ts` runs every selfcheck and tsc; `src/boundary.selfcheck.ts` fails if the kit
    reaches into `env/`
- `env/`: Shay's machine, which the kit never imports: worktrunk and its hooks (`env/hook.ts`,
  `env/worktrees.ts`), self-update (`env/update.ts`), plannotator, Rex and Herdr (`env/adapters/`), and
  per project where the worktrees' databases live (JewelryX: one MongoDB) and portless
  (`env/projects/`).
  `env/projects/jewelryx/rework.ts` measures how much of each change's code is changed again within N days, and by
  what (a fix, a revert, a sweep, other work): wf rounds against other ticket work and other PRs
- `skills/round/SKILL.md`: the portable workflow skill ("start 662", "resume 662"); `skills/design-session/` for T1; `skills/show-me/` for a view
- `prompts/*.md.in`: pristine templates for `agree`, `build` and `assess` (`wf prompt <phase>` prints them). The `.in` suffix also protects the first upgrade through an older installer's markdown anchoring.
- `.claude-plugin/` + `claude/`: the optional Claude Code packaging (manifest, marketplace and helper profiles)
- `agents/`: `round-worker` (optional bounded help), `codebase-locator` and `codebase-analyzer` (optional read-only discovery), `harness-fixer` (harness trouble, outside the round)
- `process/`: lifecycle, classes, the agreement template (`AGREEMENT-TEMPLATE.md`), the views an agreement carries (`SHOW-ME.md`), review format, touchpoints, standards
- `docs/plans/2026-09-17-workflow-v2.md`: the plan wf was built from (history; done)
- `docs/research/papers-and-first-principles.md`: what wf is for, and the five papers read after it was built
- `docs/research/show-me-maintainability-papers.html`: five papers on what happens to agent code after it merges, against wf (notes per paper in `docs/research/papers/`)

Runtime templates name wf's files as `{{wf}}/…` and project notes as `{{project}}/…`.
`wf prompt` / `wf brief` and `wf notes` fill in the current paths when read (`anchor.ts`); installation
keeps those templates relocatable. Phase briefs inline the canonical decision-sheet rules from
`process/SHOW-ME.md` before ticket context, rather than relying on the agent to follow a style link.
Skill references are relative. Only machine-installed optional helper profiles have their installed
location filled in ahead of time.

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

wf runs rounds on one project at a time, named in `project.ts`. Its folder, `projects/<name>/`,
holds everything wf knows about it, and `index.ts` there is the only file the rest of wf imports:

- names, ports and URLs of its apps; which changed files are pages
- `setup` (the pre-start steps), `serve`, `teardown`
- `checks`: the commands `wf check` runs for a diff
- `waitForVerificationReady`: execution readiness for app-driven checks, separate from status's
  reachability probe. JewelryX's verification and repro runners share buyer/seller/admin auth setup,
  so they wait for successful GET responses from the storefront and admin roots and the API's
  `/openapi.json`, using the URLs passed to the runner. The same helpers are available to isolated
  baseline work. Missing URLs, connection failures and HTTP errors identify the dependency and dev
  log; they do not establish a product defect. Checks without a running-app dependency do not start
  or probe the stack. Newly acquired narrow servers are temporary; borrowed stacks are not stopped. Baseline cleanup retains server diagnostics in the surviving
  `.wf/logs/baseline-redbase.log`; failed retention preserves the scratch for recovery.
  Readiness does not certify login, scenario data or test outcomes.
- its round folder, base branch, round branches, people, contract-paths file, tracker note
- `agentT2Bases`: the round bases (the PR's base branch; `*` matches within one path segment) where an independent agent may do
  the final T2 instead of the person (`src/gates/agent-t2.ts`). Every other base keeps the person's
  T2. JewelryX: `refactor/business-transactions` only (Shay, 2026-12-07); `dev` stays with Shay
- `records`: the repository its round folders live in, or null while they live in the product repo
  (below)
- `guidance`: the folder of its notes for agents, in its own repo. A note whose frontmatter has
  `globs:` (Amp's AGENTS.md form, from the repo root) is put in the build and assessment briefs when
  an actual changed file matches (`src/round/guidance.ts`); the rest are
  named by the phase prompts
- `commands`: wf subcommands only this project has (JewelryX: `seed`, `show`)

Next to it: `ROUND.md` (tracker, statuses, people, branches: read by the round skill),
`prompts/<phase>.md` (appended to that phase's prompt) and whatever implements the above.

### Round records in their own repository

A project that names `records` (`{ repo, branch }`) keeps its round folders out of the product: the
product ignores the rounds folder, and every checkout of it sees the records at that same path, as a
git worktree of one bare clone of the records repository (`<git-common-dir>/wf-records.git`,
`src/round/records.ts`). Agents, skills and the product's own `<roundsDir>/…` citations read the same
paths as before.

- `wf new` refuses a base that still tracks the rounds folder, mounts the records in the new
  checkout (any way it was made: the kit's, a machine's, a host's `--here`), and reads earlier rounds
  and their rulings from the records branch. `wf next` fast-forwards the mount.
- `wf deliver` commits the round's record (the project's record files) in the mount and pushes it
  onto the records branch before the product, safe to repeat; the product gets an empty commit with
  `Round-Record: <repo>@<sha>:<slug>` and the PR body a `Round record:` link.
- T2's approval stays one `tree:` hash: the product without the rounds folder, with the round's own
  record grafted back at its folder, which is the hash the same bytes made in the repository.
- A plain rounds folder already in the checkout is taken in; what the records repository already has
  is kept aside in `.<rounds>-wf-aside-*`, which git ignores and no handoff counts as the round's change.
  A checkout of the records repository that wf did not make is left in place and refused with its cause:
  a session host makes one in each new thread when the project folder holds its own clone of the records
  repository (T3 treats it as a nested repository, and refuses a shared child's turn once wf moves it;
  live smoke of #275, 2026-12-08). Keep such a clone out of the host (T3: `"ignoreRepositories":
  ["bug-reports"]` in the project folder's `t3.json`), or make the project folder's copy a wf mount.
- `wf reap` refuses while the mount holds an unpublished record commit, keeps the mount's uncommitted
  files in `~/.cache/wf-reaped`, and removes the mount.
- `wf ticket` says the round's tracker ticket ids; `wf ticket JX-1 [JX-2 …]` corrects them, and
  `wf ticket none` marks the round ticketless (no tracker note, nothing for `wf post`), whatever its id
  or branch names. JewelryX takes only `JX-<n>` keys, and refuses `none` on a `fix/*` branch, whose
  commit-msg hook needs a key in every subject. Each change is kept (`ticket_changes`) and shown in
  REVIEW.md's header and the PR body. Before `wf review` any change is taken; while T2 reviews or has
  approved it is refused. Once the PR is open or merged, and nothing has reached the tracker (no
  `(posted)` section, no `post_completion`), `none` moves the unposted note to `.wf/unposted-notes/`
  and a corrected key (one for one) re-keys it; `wf ticket` prints the line to add to the PR's
  description. Once anything was posted, or while a merge is under way, it is refused. It says when
  TICKET.md's heading, which titles the PR, still names the old ticket.
- `wf records` mounts (or refreshes) the records in any checkout, a round or not: the one command a
  teammate runs. `wf records seed <ref> [--dry-run]` copies a commit's record files into the records
  repository (adds only); `wf records move` moves an open round's folder out of its branch, carrying a
  current T2 approval only for the same patch and record.

JewelryX names none yet (`records: null`): with it null, every round works as before.

Rounds still use JewelryX. A second, narrower binding supports tool-only lint-kit diagnostics;
it does not add lint-kit rounds or arbitrary-project dispatch.

## Tool-only baseline diagnostics

A caller can run one diagnostic in a new disposable checkout without a ticket, class, round
documents, `wf next`, or behavioral skill installation. This uses the same Git allocation,
dependency lease and guarded cleanup owners as the round workflow; it does not bypass round
approval or delivery guards.

```text
caller: repository + ref + new branch + explicit probes + native argv/env + surviving log
  → runBaselineDiagnostic
    → exclusive allocation → explicit project setup → required dependency admission
    → owned diagnostic execution → retain output → release
  ← execution + none/owned/borrowed + exact source identity + cleanup/recovery outcome

round: new / serve / reap → the same allocation, lease and cleanup mechanics
       round policy still owns approval, retention, tracker and delivery
```

The public consumer is [`src/gates/baseline-diagnostic.ts`](src/gates/baseline-diagnostic.ts).
It accepts a `BaselineDiagnosticInput`. Supply an explicit `WorkspaceProject` from the project's
`index.ts`; the operation does not infer it from an active round. The requested ref is resolved
to a commit before allocation. Probe files come from the supplied repository and keep their
relative paths. Git metadata and managed execution records are not probe inputs: put such data
under a test fixture path instead. The log must be outside the disposable checkout.

Two runnable examples, from the kit root:

```text
node projects/lint-kit/baseline-example.mjs <repository> <commit> <new-branch> <surviving-log>
node projects/jewelryx/baseline-example.mjs <repository> <commit> <new-branch> <surviving-log>
```

| Binding | Setup | Execution dependency / example |
|---|---|---|
| `lintKitWorkspaceProject` | Project's frozen pnpm install, lifecycle scripts disabled | **none**; one explicit Node test file. No JewelryX stack/database. |
| `createJewelryxWorkspaceProject(...)` | Existing environment, builds, verification packages and seeded database; no behavioral links/shims or package lifecycle hooks | Only the requested verification profile. The example requests **API** and reads its OpenAPI schema. API-only execution is not API-only setup. |

JewelryX still needs its actual machine prerequisites. The kit example uses the kit's project
binding. On Shay's machine, run the corresponding `env/workspace-baseline-example.mjs` from
the JewelryX repository root; it wires machine capabilities explicitly. The kit never imports
that entry. In an exported skill, the same kit examples live under `scripts/runtime/projects/`;
no wf checkout, plugin, `env/`, or runtime npm packages are required by the exported kit itself.
The target project's own install prerequisites still apply.

Read the outcome as separate facts:

- `kind: 'unavailable'` means acquisition or admission did not complete. Inspect `why`, the
  surviving log, and any retained receipt; do not turn this into a product failure.
- `kind: 'observed'` includes `execution`, `retention`, dependency disposition, exact ref/path, owner receipt
  path and `cleanup`. A nonzero diagnostic exit can accompany successful cleanup. A null exit
  is not a passing check. Readiness and a zero exit do not certify the caller's product claim.
- Only `cleanup.kind: 'complete'` reports complete release. On `incomplete` or `refused`, retain
  the returned identity and follow the reason. An ownership receipt is in the repository's Git
  common directory, outside the checkout. Completed cleanup removes it; its returned path is
  then only a historical reference.

Release is memoized: repeating it does not silently retry an incomplete operation. After fixing
a reported blocker, use explicit recovery with the same repository and project binding:

```text
node projects/lint-kit/baseline-example.mjs --recover <repository> <baseline-branch>
node projects/jewelryx/baseline-example.mjs --recover <repository> <baseline-branch>
```

A lease's `runDiagnostic` owns one command. It persists pending intent before execution, then
confirms a fallback output file and its digest before appending to the surviving log. Release waits
for the diagnostic. A failed retention leaves the checkout and authority intact. Recovery can
retain confirmed fallback output after the destination is repaired; pending/unconfirmed output
stays uncertain and never reruns the command. A lost append acknowledgement can repeat a log
block on recovery; the transcript is at-least-once, not an exactly-once event stream.

The underlying capability is `acquireDisposableWorkspace` / `recoverDisposableWorkspace` in
[`src/worktrees/disposable-workspace.ts`](src/worktrees/disposable-workspace.ts). Recovery checks
persisted acquisition authority and the shared cleanup journal. It never adopts an existing
round, changed branch, replacement directory/resource, unreadable authority or an unresolved
process. Unconfirmed mutation outcomes remain uncertain and can require inspection instead of
automatic deletion. Never delete the receipt to force a retry. Borrowed resources are not released
as owned resources. No scenario reset, arbitrary-project round support, host continuation or
product certification is implied.

The measured proof and its limits are recorded in
[`docs/reviews/194/BUILD.md`](docs/reviews/194/BUILD.md). This is a bounded caller/ownership
contract, not a plugin registry or a universal workflow API.

## Install (Shay's machine, the kit with `env/`)

The team installs the kit alone (docs/plans/2026-09-27-kit-and-env.md, step 5). Needs: git, node ≥ 22.18, [worktrunk](https://github.com/max-sixty/worktrunk) (`wt`), `gh`, pi and/or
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

The portable-skill release changes `next` from harness dispatch lines to `work <phase>:` packets.
Reload the round skill (or start a new session) before continuing an active task. Version-2 task
records and their evidence/approval identities are unchanged; resume using the entry that created
that task. This does not convert legacy pipeline state or make environment configurations equivalent.

After a push to `main`, the next `wf` command installs it by itself and prints
`wf: updated <old> → <new>`. `wf update` fetches first. After changing `env/hook.ts` or the project's
`setup` steps: `wf hook install` again.

## Follow-up after delivery

A merged round owns one PR. More work on the same ticket starts a fresh branch with
`wf new <new-branch> --reopen --class A|B|C --id <id>`; `EARLIER.md` links earlier work and rulings,
not reusable approval. wf preserves the first delivery's identity and refuses to build on its merged
state. Refresh the ticket/scope and obtain fresh assessment and T2 for the follow-up.
`WF_FORCE_REAP=1` remains an explicit discard of the worktree and local branch; product changes are
not archived. Older rounds without a content binding can post their saved note, but cleanup requires
restored original evidence or that explicit discard.

## Corrections after approval

Give the instruction normally. The receiving agent records it with `wf correct`, preserving its
source, author, scope and words; `wf next`, actual build/assessment context and `status --inspect`
carry it independently of REVIEW.md. Reading or dispatching does not address it. Pending or blocked
instructions prevent delivery even before file bytes change. Historical approval remains intact;
changed reviewed content requires fresh T2, while an unchanged transient interruption can resume.
A correction racing an attempted merge waits for remote reconciliation; confirmed delivered product
work uses a fresh follow-up, never the old approval. Worker wake/launch is not provided here (#159).

For an idle published round, `wf next` refreshes the exact PR through the delivery owner before
reporting that it awaits human merge. A confirmed conflict records a system correction bound to the
PR, head and observed base commit; `wf deliver` checks the same boundary. Repeated observations do
not duplicate or reopen resolved corrections. A still-conflicting candidate cannot be reported ready
for merge. Unknown mergeability or an unavailable/mismatched remote produces explicit retry guidance,
not an inferred conflict or successful handoff. Holds and open questions retain their route. This is
an invocation-time check, not background polling. Project guidance owns integration/regeneration;
changed reviewed content still requires checks, independent assessment and fresh T2. Merge remains
human-owned.

## Async round questions

On Shay's entry, `wf inbox` sends open `wf ask` questions addressed to `user` to Plannotator
Inbox (CLI 0.28.9+). The round skill runs it when a question waits, and again on a reply or resume.
Each question has a retry-safe message reference in `.wf/state.json`; replies are saved there
until the agent records the person's ruling with `wf decide --q <n>`. Agreement changes still
use `--revise`; T1/T2 still use `wf agree`/`wf review`. `wf next` reads the Inbox only for a sent T1
(below).

## T1 in the Inbox

With an Inbox configured (Shay's entry) and `WF_NO_OPEN` unset, `wf agree` sends T1 to it instead of
opening the annotate page: one `:::question` (Approve / Changes requested) with the agreed material
attached (`.wf/t1/<sha>/AGREEMENT-T1.md`), recorded as a question whose `source` binds it to the
agreed-material sha (`AGREEMENT-REVIEW.md#agreement-sha:<sha>`, src/gates/agree-inbox.ts). The pick the
person sends on that card is the verdict: `wf next` (it reads the Inbox for a sent T1 only) or
`wf inbox` writes it into AGREEMENT-REVIEW.md, bound to the sent sha, with their reply quoted, and closes
the question; `wf decide` refuses it. An approval of material that changed since the send is not
recorded; `wf agree` sends the current material into the same thread and supersedes the old card. A
reply with no pick stays open for the agent to read. `wf agree --verdict` (a verdict given in the chat)
reads the Inbox first and records a pick sent there; it is refused while any sent T1 card waits,
whatever material it was sent for, or a reply carries a pick not recorded. Once T1 was not sent, or its
reply picked neither choice, it records the verdict, closes the question and closes the card in the
Inbox with a note that supersedes it (a card it cannot close keeps its question open, and the same
command retries). `wf agree` after T1 was approved for the current material sends nothing. Known gap: a
T1 sent by hand with `wf ask` (before this) is an ordinary question to wf, so `wf agree` beside it sends
a second card; answer or withdraw the hand-sent one first. Before this (2026-12-07) T1 was only prepared, and subagent rounds JX-1891 and
JX-1892 waited at a T1 the person never saw.

An agent asks in its own words with `wf ask --body <file>|- [--thread <name> | --reply-to <message id>]
[--attach <path>]...`: the question is recorded with its message before it is sent, and a retry
posts once. `wf inbox --reply-to <message id> --body -` answers in a thread with a message that
expects no reply. An empty `--reply-to`, or one that is another flag (an unset variable), is
refused. A message the Inbox refuses leaves its question recorded and unsent without holding up the
others: `wf ask --q <n> --body …` (or the same words again) replaces the unsent message, and
`wf ask --withdraw <n> "<why>"` drops it without recording a decision. A send whose outcome is
unknown (a timeout, a process cut off after the post) may already be in the person's Inbox: it is
retried unchanged, and wf refuses to replace or withdraw it until a retry says sent or refused
(`--withdraw <n> --even-if-sent` overrides, on purpose). A question the round asked (BLOCKED.md, an
assessment ruling) is never replaced or withdrawn. In a T3 thread wf files these messages under the
thread, so a reply wakes a finished subagent (the T3 plugin's guidance; `process/LIFECYCLE.md`).
The Inbox's own notes that Plannotator 0.29.7 marks (a 👍, set aside, reopened, ship, moved, Tidy,
a scheduled run's note) are not read as the person's answer; a note kind a later release adds is
read as a reply until the adapter learns it.

## T2 in the Inbox

With Plannotator's Inbox code review on (Settings → Capabilities → Code review, 0.29+), `wf review`
on Shay's entry sends T2 and checkpoint reviews to the Inbox instead of opening a review page. The
first run writes the committed `base...HEAD` diff to `.wf/review/diff.patch` and asks the agent for
a guide (chapters, from the Inbox's guide brief) in `.wf/review/guide.json`; the next run sends that
exact diff with the guide (`submit_guide`, `review: true`) and records the message id and the diff's
sha-256 under the identity header. The person's Approve or Send feedback is their reply to that
message, and only Plannotator's reply route can carry it (`review_verdict`). `wf review --done`
reads it and records it as the verdict: approved moves on, changes requested returns to build with
the comments quoted. An approval is refused once `git diff base...HEAD` prints another diff. A
review after changes covers the whole diff again. `WF_NO_OPEN=1` reviews in the chat instead;
without the Inbox's code review, the review page below is used.

Inbox and T2 code review use the shared Plannotator data directory; T1 document annotation keeps
worktree-local logs. T2 therefore sees the person's analysis settings and managed engines.
`wf review` on Shay's entry, without the Inbox's code review, opens the repository-backed committed `base...HEAD` comparison
(`--diff-type merge-base`), unless native presentation owns the handoff or `WF_NO_OPEN=1` is set.
Native sessions get the exact base/mode and tool guidance instead of a blocking external launch.

Plannotator's **Semantic changes** lists changed entities; **Call flow** adds inferred call paths,
source navigation and inline comments. Call flow is experimental and opt-in in Settings → Analysis;
its toggle consents to installing Plannotator's managed runtime and needed language packs. wf does
not change those settings or install engines. These are navigation aids, not runtime traces or a
substitute for the independent assessment and proof. An Inbox Guided Review is a walkthrough, not
the live analysis surface or delivery approval.

The external T2 adapter retains the session's structured decision/message as quoted feedback,
not automatic approval. Plannotator 0.28.45 does not include the submitted comparison/snapshot in
that response; its shared archive cannot prove which session submitted a record. Thus even a UI
Approve leaves `verdict: pending`. The session must verify the displayed comparison and evidence
with the person and obtain their ruling on the prepared implementation identities before recording
it. If it cannot, review stays pending. Failed reopens invalidate older approval, and changed content
or HEAD trees cannot receive the returned feedback's identity. Only `wf review --done` advances
the human gate. Automatic verdict import needs an upstream session-owned snapshot contract.
Pi's enabled Inbox integration wakes the sending session; after a session ends, `wf inbox` in
the round's worktree retrieves its replies. The kit without a transport, or an unavailable CLI,
falls back to asking directly and `wf decide`. No runtime packages are needed.

## A round in a T3 subagent

A coordinating T3 session starts a round as a `delegate_task` subagent with its own worktree. Since
2026-12-08 wf tells the round how to run itself to its open PR, so the coordinator is no longer in its
critical path. wf says it only to the T3 thread that runs the round: the delegated thread
(`T3CODE_THREAD_ID` starts `thread:delegated-task:`, with T3's credentials) whose own checkout `wf new`
adopted, recorded as `round_thread` in `.wf/state.json` (`src/plugin/t3-round.ts`). The assessor and T2
agent it starts are T3 subagents too and get only their own text. Rex, plain Pi, Claude Code and a
top-level T3 thread get the same text as before. A round that records no `round_thread` (started before
this change, or made by a subagent that cut a worktree instead of adopting its own checkout) also keeps
its old text, plus one line in a T3 subagent: run `wf claim` if you run or resume this round. An agent
may not do its T2 until a thread claims it. A session that resumes a round in a new T3 thread runs
`wf claim` first: the thread it replaces is kept in `former_round_threads`, and no thread that ran the
round may approve its T2.

wf's output is not the round's task, and T3 tells a child to start no subagents unless its task says so.
The coordinator's round brief therefore keeps one line: "this task allows you to start the assessor and
T2 agents wf tells you to". The rest of `jx-race-audit/round-runs-itself.md` is what wf now says.

| `wf next` says | The round in a T3 subagent |
|---|---|
| `work assess:` | starts a fresh assessor itself (`delegate_task`, role `review`, isolation `shared`, mode `async`), its task given whole with the brief command and HEAD, unless one it started for this HEAD still runs; a new one after each repair; ends its turn with `round <branch>: assessor running — nothing for you`; the assessor's completion wakes it |
| `review: T2` | on a base in `agentT2Bases`: starts a fresh T2 agent the same way (`… T2 agent running …`); elsewhere: sends T2 to the person's Inbox with `wf review` (`… T2 waiting on the person's Inbox …`) |
| other `wait` | what the round's open questions say, not the line's words: every question in the Inbox → ends its turn with `round <branch>: waiting on the person's Inbox (q3) — nothing for you`; recorded but not sent → `wf inbox` (T1: `wf agree`), then `wf next` again; a reply to record → records it; no route to the person (a question for someone else, no Inbox, a held round, a repro decision, …) → answers the parent with the line |
| `wait user: PR …` | with the merge card named in the line: answers the parent once (what was built, what the assessments and T2 found, the PR URL and head, the exact `wf next`); without it: tells the parent nothing will wake the round after the merge |
| `done:` | answers the parent once more after the merge is reconciled; leaves the reap to the parent |

`wf brief assess` read by any other delegated thread ends with the assessor's handoff: it built none of
the work, fixes nothing, starts no agents, sends nothing to the person (a question goes in its report as
`Verdict: blocked`), checks its report with one `wf next` and ends its turn with its verdict.
`WF_NO_OPEN=1 wf review` (the final review) in a delegated thread gives the T2 agent its steps on an
agent-T2 base: judge the same material as the person, write the comments, a
`t2-by: agent <thread>, project rule …` line and the verdict in REVIEW.md, run `wf review --done`,
deliver nothing. It refuses before the round moves: on another base, in a round with no `round_thread`,
in a thread that runs or ran the round, and for any checkpoint (`wf review --checkpoint` without
`WF_NO_OPEN` sends a checkpoint to the person's Inbox).

What wf enforces, and against whom. wf guards against an agent that cooperates but makes mistakes or
takes a shortcut: it reuses a stale reply, approves its own work, points at the wrong round, or acts on
a line meant for another session. wf does not promise to stop a hostile agent that forges files or
environment variables in its own worktree: `.wf/state.json`, REVIEW.md, `.wf/review/` and the
environment are all the agent's to write.

Enforced, against that threat:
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
