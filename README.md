# dsh-goal-verifier

Provides development prompt presets and automatic goal verification. Replaces DeepSeek Harness's built-in `goal-round-driver` with a three-state post-turn verifier (`complete` / `blocked` / `continue`), removes `update_goal` (while keeping `create_goal` and `get_goal`), defers verification while any automatic wake-up source is active, and shows a live waiting indicator with hover details on the Goal bar.

## Compatibility

Verified: DSH 0.3.0-rc.2 (source review and automated checks). Desktop testing is still pending.

Node requirement: `^22.19.0 || >=24.0.0`.

The status stream, development presets and model settings require an authenticated owner on the local Web server.

## Features

- **[Development prompts](docs/development-prompts.md)** — choose one of seven built-in presets or create your own in Settings → System prompt management. Use the star in New Session to set the project default. Switch presets from the conversation header. The choice changes how the agent approaches work and does not start an automatic verification loop.
- **Goal creation** — the `create_goal` description tells the model to wait for an explicit request for persistent work. The tool keeps its original arguments, execution and permissions.

- **Three-state post-turn verifier (`complete` / `blocked` / `continue`)**:
  - Runs a cache-reusing no-tool `ctx.llm.stream()` verification call after a turn settles (`purpose: 'goal-verifier'`, reusing the session's derived messages, header tools, and `toolHistory()`, without mutating session history).
  - `complete`: marks the goal complete via `ctx.goals.complete()`.
  - `blocked`: marks the goal blocked immediately via `ctx.goals.block(..., { code: 'verifier-blocked', message })` — including when the assistant asks the user for confirmation/authorization or hits an unresolvable blocker — without forcing three empty rounds.
  - `continue`: injects the next `<goal_round>` with the verifier's gap `reason` and `nextAction`.
  - Skips verification once immediately after an idle `/goal` creation, edit, or resume so work executes before being verified; skips verification while Plan Mode is active; fails closed (`verifier-invalid-output` block or `disarm`) on invalid JSON, tool-call attempts, or transport failures.
- **Removes `update_goal` everywhere, preserves `create_goal` & `get_goal`**:
  - Applies per-agent `tools.restrict({ deny: ['update_goal'] })` plus a monotonic execution guard, replaces `get_goal`'s description with a clean read-only summary (`Read the current session goal and status.`), and suppresses upstream `tool:goal` prompt instructions with empty text across all agents (top-level and subagents).
- **Defers on all automatic wake-up sources**:
  - Defers verification and continuation whenever the session has running subagents (`subagent/start`..`subagent/end`), running/stopping background jobs (`ctx.jobs`: background `bash`, promoted `bash`, `workflow`, PTY), or active scheduled tasks targeting this session (`ctx.schedule`).
- **In-conversation goal verification divider (ZCode-style)**:
  - Mounts into `conversation.chat.turnTail` (ordered below each turn's action icons, outside whole-turn folding) and displays a centered hairline divider anchored to each verified turn:
    - Live shimmer while checking: `第 N 次迭代 · 目标校验中` (`Iteration N · Verifying goal`).
    - Settled status transitions in-place: `目标已完成，任务结束`, `目标未完成，任务继续`, `目标已阻塞`, `目标校验已中断`, or `目标校验失败`.
  - Clicking any divider toggles a compact inline detail panel showing the resolved model route, elapsed duration, verification reason, and next action.
  - Persists per-session verification timelines atomically under `$DSH_HOME/plugin/data/goal-verifier/verifications/` without mutating DSH's session log format, so dividers restore automatically after refresh or reopening historical sessions.
- **Goal bar waiting badge + hover details**:
  - Inserts a `正在等待自动唤醒` (`Waiting for auto-wakeup`) pill directly to the left of the Goal bar's three right-aligned action buttons whenever auto-wakeup sources are holding the goal.
  - Hovering (or focusing) the badge opens a body-portaled popover listing every active subagent, background command/job, and scheduled task being waited on. While the verifier itself is running, displays `正在核验目标` (`Verifying goal`).
- **Dedicated goal verification model picker in Settings → Models**:
  - Appends a **目标检验模型** (`Goal verification model`) card to `settings.models.footer` at the bottom of the Models settings page.
  - Defaults to following the active session model (reusing prefix cache), or lets you pick any configured provider/model (and optional reasoning effort when advertised by that model). Persists to `$DSH_HOME/plugin/data/goal-verifier/model-config.json` and takes effect immediately without restarting.

## Install or update

Install from GitHub into the target profile:

```sh
dsh plugin --profile web add git+https://github.com/iBobby-DSH-Plugins/dsh-goal-verifier.git
```

Append `#<commit-sha>` to pin an exact revision. For Desktop, quit Desktop first, install with its bundled CLI using `--profile desktop`, then relaunch Desktop and refresh the window. The plugin ships prebuilt JS in `lib/` and requires no build step during installation. For a local checkout, replace the spec with `link:/absolute/path/to/dsh-goal-verifier`.

## Configuration (optional)

By default the verifier follows the session's current provider and model for warm KV prefix-cache reuse. You can choose a dedicated verification model (and optional reasoning effort) directly at the bottom of **Settings → Models** (`目标检验模型`), which persists to `$DSH_HOME/plugin/data/goal-verifier/model-config.json` and takes precedence over static plugin config. Optional fallback config fields on the `goal-verifier` row in `cordis.patch.yml`:

- `defaultGoal` sets the global development prompt. Use a built-in ID (default `prototype`) or `none`.
- `verifierProvider` (`string`, default `""`): optional provider override (must be paired with `verifierModel`).
- `verifierModel` (`string`, default `""`): optional model override.
- `verifierReasoningEffort` (`string`, default `""`): optional reasoning effort for the dedicated verifier model.
- `maxTokens` (`integer >= 64`, default `4096`): output token cap for verifier JSON responses.

## Development

- `pnpm typecheck` — strict Host + Client TypeScript checks.
- `pnpm build:runtime` — rebuild `lib/` Host ESM modules and Client `__ModuleLoader__` bundle.
- `pnpm test` — candidate-built unit, tool-mask, HTTP/SSE, Client, and real-DSH E2E tests.
- `pnpm check:dist` — verify committed `lib/` matches source, inspect packed tarball, and verify clean tarball + Git installation.
- `pnpm check` — full `typecheck` + `test` + `check:dist`.
