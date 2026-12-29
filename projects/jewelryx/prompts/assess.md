## This project (JewelryX)

The round's stack: `wf serve --wait` starts it, or confirms it is up. `wf serve --stop` stops it.
To restart, run `--stop`, then `--wait`. Never kill server pids by hand: that leaves
`serve-owner.json` stale. cjx (`node docs/agents/verify-jewelryx/control-jewelryx.mjs`) drives this
stack. `cjx stack up` and `cjx stack down` are for checkouts outside a round. In a round,
`stack down` does nothing, and `wf serve` refuses beside a `stack up` stack.

When available, use `docs/agents/verify-jewelryx/SKILL.md`, its feature index and matching recipes
to judge the user path. Direct stack origins: B2B `{{b2b}}`, Admin `{{admin}}`.
Run `control-jewelryx doctor` before relying on live observations; failed setup or requests do not
establish product behavior.

For UI work with a Figma frame, judge the page against `design/JewelryX.fig` read with figlens
(`docs/agents/design.md`), never the Figma MCP, API or browser: frame numbers from `inspect`/`nodes`,
its render to compare captures against.

Inspect assertions and relevant captures against each important claim. A new accessibility
attribute does not alone prove value/reset behavior; a CSS class does not prove rendered clipping.
Use the project's testing notes and feature recipes for state setup and measurement.

Explain what you drove, observed and could not measure, with command/capture references.
Keep useful captures in `{{folder}}/proof/` with matching descriptive before/after labels.
Restore any state you changed and use the project's cleanup helper.

Addressable product or evidence gaps are repair findings. A missing authority or a real scope
decision is blocked. Your explicit verdict owns that judgment; wf does not infer it from
per-line status words. Read-only means product code, committed assets and other people's data, not
this checkout: its stack and its own database (`jewelryx_<round>`) are disposable, so build the
state your check needs with the project's tools, and put it back with `wf seed --reset` when a run
dirties it (it restarts the running backend and ends every login; the stack stays up). Identify any
protected verification asset change for its authorized owner rather than weakening the check.

When the round's change shows in a UI or an API response, measure at least one agreed case again,
live, with cjx on the round's stack. Write the command and its output in `{{folder}}/{{assessmentFile}}`,
or `NOT MEASURED — <why>`. Proof PNGs and unit tests alone do not replace this. A refactor whose
agreement says "no UI or API change" does not need it.
