# Working on wf

wf is Shay's agent workflow (README.md). This file is for changing wf itself.

## A push to `main` is live

The installed copy (`~/.local/share/wf`) updates itself on the next `wf` command after `main`
moves. There is no staging and no CI. The full selfcheck suite is manual, not a pre-push gate.
Before publishing, report which checks ran and any known failures:

- for a change to worktree creation, the hooks or a project's `setup`/`serve`/`teardown`: one real
  cycle from the editing clone, through Shay's entry: `node env/wf.mjs hook install` (points
  worktrunk at this clone), `node env/wf.mjs new bench/<x>`, check the stack answers,
  `WF_FORCE_REAP=1 node env/wf.mjs reap bench/<x>`,
  then `wf hook install` from the installed copy to point worktrunk back
- never run wf from this clone for real rounds: `~/bin/wf` runs the installed copy

## Development feedback

Use `node src/selfcheck.ts <relative.selfcheck.ts>...` during edit loops: selected checks plus tsc
and eslint. Label this evidence focused, not a complete-suite result. Run the full suite manually
when useful; publication does not require it. When a check fails, isolate it and capture diagnostic
evidence before another full run. A later green alone does not explain an intermittent failure.

A throwaway Plannotator Inbox for a test runs with `PLANNOTATOR_INBOX_CONNECT=0` and
`PLANNOTATOR_DATA_DIR` in a temp dir: without the first, `plannotator inbox` registers itself in the
machine's agent configs (`~/.codex/config.toml`, `~/.codex/AGENTS.md`,
`~/.gemini/config/mcp_config.json`), whatever the data dir (measured by the #266 reviewer,
2026-11-29). Never send to Shay's running Inbox from a test.

## Core and projects

- Core (everything outside `projects/` and `env/`) names no project and no project technology: no
  app, port offset, database, language tool, tracker or person other than Shay. What a project
  differs in, it gets from `src/project.ts`.
- The kit (core and `projects/`) is what the team runs, alone. It never imports `env/` and never
  names Shay's machine (`src/boundary.selfcheck.ts`). What differs between machines goes through a
  seam (`src/seams.ts`), with Shay's piece in `env/` and plugged in by `env/wf.mjs`.
- `projects/<name>/index.ts` is the only file core imports from a project folder. Its exports are
  what the project needed, not a designed interface: add one when core needs something
  project-specific, and do not add fields "for later".
- A project's facts that hold without wf (layout, test conventions, seed data, tracker ids) live in
  that project's own repo (JewelryX: `docs/agents/`). wf reads them from the round's worktree and
  keeps no copy.
- Examples taken from past rounds (BJEW-…, TJEW-…) are history and stay where they illustrate.

## Portable skill

- `skills/round/SKILL.md` and its `references/` are the one workflow source. The current agent may
  agree and build; assessment still needs a fresh independent context. Harness delegation, agent
  names, model choices, callback tools and review UIs are optional execution conveniences.
- `wf skill export <new-directory>` packages those instructions with the kit's executable tools.
  Generated exports are not maintained copies. Verify the exported folder after relocating it,
  without this checkout, plugins, `env/` or runtime npm dependencies. Keep checks, questions,
  implementation-bound approval and interrupted-delivery recovery intact.
- Runtime templates (`prompts/*.md.in`) are anchored when read, not at installation. The `.in`
  suffix protects the first upgrade through the previous markdown-anchoring installer. A machine
  installer may anchor its optional helper profiles, but must not bake paths into portable templates.

## Style

- Code lives in `src/`, by area: `round/`, `gates/`, `worktrees/`, `plugin/`, `skill/`. A module that names
  one of wf's own files (prompts, process docs, the entry) starts from `WF_ROOT` (`src/paths.ts`),
  never from its own folder.
- One module per command, each with a `*.selfcheck.ts` beside it: pure functions checked there, the
  side-effecting shell around them kept thin.
- Comments say why, with the incident or measurement that decided it (date, round, number).
- TypeScript that Node runs as is: erasable syntax only (no `enum`, `namespace`, parameter
  properties), and imports name their `.ts` file. Node never reads the types, so only `tsc` in
  `src/selfcheck.ts` catches a wrong one. The two entries, `wf.mjs` and `env/wf.mjs`, stay JavaScript:
  the plugin, `~/bin/wf` and the hooks call them by name, and `wf.mjs` must still load on an old Node
  to say it is too old.
- No runtime dependencies: wf runs on Node alone. Its dev dependencies (package.json) are for
  `src/selfcheck.ts` only: `typescript` and `@types/node` for `tsc`, `eslint` and `lint-kit` for
  lint-kit's error-handling set (`eslint.config.js`). A `catch` that drops the error says why in a
  comment inside it, or handles the error.
