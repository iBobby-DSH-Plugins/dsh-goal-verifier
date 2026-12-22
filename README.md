# dsh-goal-verifier

Provides development prompt presets and automatic goal verification. Replaces DeepSeek Harness's built-in `goal-round-driver` with a three-state post-turn verifier (`complete` / `blocked` / `continue`), removes `update_goal` (while keeping `create_goal` and `get_goal`), defers verification while any automatic wake-up source is active, and shows a live waiting indicator with hover details on the Goal bar.

## Compatibility

Verified: DSH 0.3.0-rc.2 (source review and automated checks). Desktop testing is still pending.

Node requirement: `^22.19.0 || >=24.0.0`.

The status stream, development presets and model settings require an authenticated owner on the local Web server.

## Persistent execution with Goal

Start a goal with `/goal <objective>` or explicitly ask the assistant to create one. An active, armed goal automatically enables persistent execution in the top-level session, even with the development preset set to **None**. The plugin keeps the selected provider, model and reasoning effort. It requires no special model setting.

The assistant tracks unfinished requests, checks the result against the user's constraints, and tries another approach when progress stalls. A goal grants no extra permissions. Use `/goal pause` to stop and `/goal resume` to continue. Completion, blocking, clearing or disarming withdraws execution guidance on the next prompt assembly. Plan Mode suspends execution. Reopened sessions require explicit reactivation.

The current objective is delivered as user-level context, separate from the execution instructions and the small round message. The first round starts the task. Later rounds repeat a short completion audit and include the latest verifier feedback once. An unchanged objective stays in the model history without being re-appended. If the objective is missing or truncated the agent can use `get_goal`.

Clearing a goal cancels its verification and its current automatic turn. It preserves chat history, queued user input and independently running session jobs. A new goal starts with fresh round counts and verification evidence. Previous goal messages remain historical context for the main model. To replace a paused goal, run `/goal clear` and then `/goal <objective>`.

Editing a running goal updates the next admitted model step after the current tool batch has settled. Several edits before that step coalesce to the latest objective. Already dispatched work is not revoked. Changes that arrive as the model finishes trigger a same-turn follow-up before verification. A limit-only edit does not repeat the objective.

Verifier suggestions give the assistant a starting point. The assistant should continue past intermediate milestones within the same turn, report progress briefly and finish when the requested outcome is verified or an applicable stopping condition is reached. Round counts track automatic rounds and impose no per-turn time limit.

With DSH Basic automatic compaction enabled, a stopping Goal turn checks pressure at 85% of the routed model's effective threshold. The driver tries host tool-result pruning first. Below normal pressure it requests at most one early summary, preserving the system prompt, paired tool calls and results, the last response and the configured recent tail. It skips early summarization if the eligible history excluding an existing checkpoint is smaller than the 15% reserve. Native step checks and overflow recovery stay enabled. Large steps can still trigger mid-turn compaction.

On Desktop the driver resolves the compaction engine and tool-result pruner from the agent's own preset. During an active Goal, early summaries, native pressure checks and overflow recovery use a [Goal checkpoint instruction](prompts/goal-checkpoint.md) in place of DSH Basic's trailing summary request. The conversation prefix, tool definitions and routing stay intact. Explicit `/compact`, ordinary chat, Plan Mode and subagents retain their usual summary instructions.

Summary state is historical. The checkpoint preserves user constraints, evidence, pending work and failed attempts without carrying forward a duty to report at each milestone. The next admitted step restores any missing objective with the live round count. A summary alone never requests another turn or replaces the verifier's original evidence.

For external operations without completion notifications, the main model is instructed to keep the turn open, use available foreground tools to wait between status checks, and follow the operation to its outcome. This depends on model behavior and access to a status tool. If the model ends prematurely, the verifier can request immediate continuation. It never schedules a delayed round.

When the same tool and arguments produce identical results on three consecutive steps in under one second per call, the active agent receives a reminder to check the stopping condition, advance its cursor or wait. This reminder carries no tool data and cannot stop the operation. A changed observation or a real wait clears it.

DSH jobs, subagents and existing schedules retain their native wake-ups. An active recurring schedule targeting this session can defer verification indefinitely.

## Features

- **[Development prompts](docs/development-prompts.md)** — choose one of seven built-in presets or create your own in Settings → System prompt management. Use the star in New Session to set the project default. Switch presets from the conversation header. The choice changes how the agent approaches work and does not start an automatic verification loop.
- **Goal creation** — the `create_goal` description tells the model to wait for an explicit request for persistent work. The tool keeps its original arguments, execution and permissions.

- **Three-state post-turn verifier (`complete` / `blocked` / `continue`)**:
  - Runs a read-only `ctx.llm.stream()` call with a dedicated system prompt and a single JSON evidence record. No verification prompt is written to the session.
  - The selected provider receives the current objective and round, direct user text, visible assistant updates and final answers, edits and earlier verdicts for this goal. When the agent creates the goal, the request includes direct user input from the same turn. An idle `/goal` starts at creation, so include any essential earlier constraints in the objective.
  - The JSON starts with the chronological transcript, including immutable goal creation and edit events. The current objective, revision, round limits and clock appear in the final goal snapshot. This keeps earlier text eligible for prefix caching across rounds and edits on the same model.
  - On `openai-codex`, each completed turn ends a user message. Concatenating the text fragments restores the exact JSON, with the current snapshot in the last fragment. Other providers receive one user message. On `opencode-go`, the verifier uses a separate stable `x-opencode-session` header unless explicitly configured. Both routes retain the DSH session ID. Actual cache hits depend on the provider.
  - The transcript uses original session events even after compaction. Message and verdict identities prevent duplicate delivery while retaining distinct entries with the same text. It excludes other goals, system prompts, synthetic messages, reasoning, attachments, tool schemas, arguments and results. Text quoted by a user or assistant is still included. The verifier evaluates specific reports of work and cannot independently inspect files or command output.
  - `complete`: marks the goal complete via `ctx.goals.complete()`.
  - `blocked`: marks the goal blocked immediately via `ctx.goals.block(..., { code: 'verifier-blocked', message })` — when a required user decision or an unresolvable dependency prevents further independent work — without forcing three empty rounds.
  - `continue`: injects the next `<goal_round>` with the verifier's gap `reason` and `nextAction`.
  - Stops a repeated loop with `verifier-no-progress` when two consecutive automatic turns use no tools and repeat the same answer, reason and immediate next action.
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
  - Defaults to following the active session model, or lets you pick any configured provider/model (and optional reasoning effort when advertised by that model). Persists to `$DSH_HOME/plugin/data/goal-verifier/model-config.json` and takes effect immediately without restarting.

## Install or update

Install from GitHub into the target profile:

```sh
dsh plugin --profile web add git+https://github.com/iBobby-DSH-Plugins/dsh-goal-verifier.git
```

Append `#<commit-sha>` to pin an exact revision. For Desktop, quit Desktop first, install with its bundled CLI using `--profile desktop`, then relaunch Desktop and refresh the window. The plugin ships prebuilt JS in `lib/` and requires no build step during installation. For a local checkout, replace the spec with `link:/absolute/path/to/dsh-goal-verifier`.

## Configuration (optional)

By default the verifier follows the session's current provider and model. You can choose a dedicated verification model (and optional reasoning effort) directly at the bottom of **Settings → Models** (`目标检验模型`), which persists to `$DSH_HOME/plugin/data/goal-verifier/model-config.json` and takes precedence over static plugin config. Optional fallback config fields on the `goal-verifier` row in `cordis.patch.yml`:

- `defaultGoal` sets the global development prompt. Use a built-in ID (default `prototype`) or `none`.
- `verifierProvider` (`string`, default `""`): optional provider override (must be paired with `verifierModel`).
- `verifierModel` (`string`, default `""`): optional model override.
- `verifierReasoningEffort` (`string`, default `""`): optional reasoning effort for the dedicated verifier model.
- `maxTokens` (`integer >= 64`, default `4096`): output token cap for verifier JSON responses.

## Development

- `pnpm typecheck` — strict Host + Client TypeScript checks.
- `pnpm build:runtime` — rebuild `lib/` Host ESM modules and Client `__ModuleLoader__` bundle.
- `pnpm prompts:format` — format static prompt Markdown under `prompts/` to 80 columns before rebuilding.
- `pnpm test` — candidate-built unit, tool-mask, HTTP/SSE, Client, and real-DSH E2E tests.
- `pnpm check:dist` — verify committed `lib/` matches source, inspect packed tarball, and verify clean tarball + Git installation.
- `pnpm check` — full `typecheck` + `test` + `check:dist`.
