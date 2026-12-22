# dsh-goal-verifier

Replaces DeepSeek Harness's built-in `goal-round-driver` with a three-state post-turn verifier (`complete` / `blocked` / `continue`), removes `update_goal` (while keeping `create_goal` and `get_goal`), defers verification while any automatic wake-up source is active, and shows a live waiting indicator with hover details on the Goal bar.

## Compatibility

Verified: DSH 0.3.0-rc.2 (source review and automated checks). Desktop testing is still pending.

Node requirement: `^22.19.0 || >=24.0.0`.

The status stream and model settings require an authenticated owner on the local Web server.

## Persistent execution with Goal

Start a goal with `/goal <objective>` or explicitly ask the assistant to create one. An active, armed goal automatically enables persistent execution in the top-level session, even with the development preset set to **None**. The plugin keeps the selected provider, model and reasoning effort. It requires no special model setting.

The assistant tracks unfinished requests, checks the result against the user's constraints, and tries another approach when progress stalls. A goal grants no extra permissions. Use `/goal pause` to stop and `/goal resume` to continue. Completion, blocking, clearing or disarming withdraws execution guidance on the next prompt assembly. Plan Mode suspends execution. Reopened sessions require explicit reactivation.

The current objective is delivered as user-level context, separate from the execution instructions and the small round message. The first round starts the task. Each verified continuation starts from a fresh working context with a single handoff and a short completion audit. An unchanged objective stays in the model history without being re-appended. If the objective is missing or truncated the agent can use `get_goal`.

Clearing a goal cancels its verification and its current automatic turn. It preserves chat history, queued user input and independently running session jobs. A new goal starts with fresh round counts and verification evidence. Previous goal messages remain historical context for the main model. To replace a paused goal, run `/goal clear` and then `/goal <objective>`.

Editing a running goal updates the next admitted model step after the current tool batch has settled. Several edits before that step coalesce to the latest objective. Already dispatched work is not revoked. Changes that arrive as the model finishes trigger a same-turn follow-up before verification. A limit-only edit does not repeat the objective.

### Changes from user messages

Direct user messages reach the main agent immediately. A [separate request](prompts/goal-adjustment.md) to the configured verifier model receives just the current objective and the new user text. It has no conversation history, session ID, tools, logs, attachments, clock or verification evidence. It may propose a complete replacement for a clear, durable change. A progress question, unclear reference, malformed response or failed request leaves the objective intact. Review the Goal bar for the resulting objective and edit it directly if needed.

Adjacent inputs are grouped. Later batches run in order against the latest objective. The driver checks the Goal identity and revision before using the native edit operation and waits for pending interpretation at the stopping boundary. Pausing, clearing, replacing or manually editing the goal invalidates stale suggestions. An edit cannot cancel tools that have already started.

### Working context across rounds

- Each normally completed active work turn generates a [private work summary](prompts/goal-work-summary.md), regardless of pressure. The request mirrors DSH Basic's compaction envelope, including the routed system and conversation prefix, tools, tool history and summary model policy. Only the trailing instruction is specific to the work summary. The final answer is separate evidence. The prefix remains eligible for cache reuse. Actual reads depend on the provider.
- Native pressure and overflow recovery within a turn keep using the [Goal checkpoint](prompts/goal-checkpoint.md). Manual `/compact`, ordinary chat, Plan Mode and subagents retain their existing behavior.
- When work settles, the independent verifier compares the summaries and final answers with the user's requirements. Native wake-up sources continue to defer verification. Multiple turns awaiting a single review each retain their own summary.
- The verifier compares the last two completed work periods to earlier evidence. Repeated reports without progress on the same gap call for a different approach, a distinguishing observation and follow-through for either result. A new finding can be progress even without a file change. Monitoring and scope changes need separate consideration. This guidance uses the existing review, with no additional model call or automatic stop.
- Only a valid `continue` with a nonempty handoff can replace working history. On a matching automatic continuation the driver atomically replaces the previous surface after its system head with the handoff before the host refreshes instructions, skills and runtime context. DSH keeps the underlying history for display. The current objective is restored once. The next main request excludes the previous final answers, tool transcript, raw summaries, verdict reasons and the round budget. The verifier retains the budget.
- Completion, blocking, a failed summary or an invalid verdict does not perform this replacement. A summary failure disarms automatic execution. The summary route must produce readable text. If using dsh-codex, leave native opaque compaction off or choose a separate text summarization model. Use `/goal resume` to continue after fixing the error.

For external operations without completion notifications, the main model is instructed to keep the turn open, use available foreground tools to wait between status checks, and follow the operation to its outcome. This depends on model behavior and access to a status tool. If the model ends prematurely, the verifier can request immediate continuation. It never schedules a delayed round.

When the same tool and arguments produce identical results on three consecutive steps in under one second per call, the active agent receives a reminder to check the stopping condition, advance its cursor or wait. This reminder carries no tool data and cannot stop the operation. A changed observation or a real wait clears it.

DSH jobs, subagents and existing schedules retain their native wake-ups. An active recurring schedule targeting this session can defer verification indefinitely.

## Features

- **Goal creation** — the `create_goal` description tells the model to wait for an explicit request for persistent work. The tool keeps its original arguments, execution and permissions.

- **Three-state post-turn verifier (`complete` / `blocked` / `continue`)**:
  - Runs a read-only `ctx.llm.stream()` call with a dedicated system prompt and a single JSON evidence record. No verification prompt is written to the session.
  - The selected provider receives the current objective and round, direct user text, work summaries and final answers, edits and earlier verdicts for this goal. When the agent creates the goal, the request includes direct user input from the same turn. An idle `/goal` starts at creation, so include any essential earlier constraints in the objective.
  - The JSON starts with the chronological transcript, including immutable goal creation and edit events. The current objective, revision, round limits and clock appear in the final goal snapshot. This keeps earlier text eligible for prefix caching across rounds and edits on the same model.
  - On `openai-codex`, each completed turn ends a user message. Concatenating the text fragments restores the exact JSON, with the current snapshot in the last fragment. Other providers receive one user message. On `opencode-go`, the verifier uses a separate stable `x-opencode-session` header unless explicitly configured. Both routes retain the DSH session ID. Actual cache hits depend on the provider.
  - The transcript uses original session events even after compaction. Message and verdict identities prevent duplicate delivery while retaining distinct entries with the same text. The verifier receives no raw tool transcript, main system prompts, reasoning, attachments or earlier handoff prompts. Summaries and explicit reports can include relevant observations from tools. The verifier evaluates specific reports of work and cannot independently inspect files or command output.
  - `complete`: marks the goal complete via `ctx.goals.complete()`.
  - `blocked`: marks the goal blocked immediately via `ctx.goals.block(..., { code: 'verifier-blocked', message })` — when a required user decision or an unresolvable dependency prevents further independent work — without forcing three empty rounds.
  - `continue`: uses the verifier’s `continuationPrompt` for the next work context. The UI displays `reason`.
  - Stops a repeated loop with `verifier-no-progress` when two consecutive automatic turns use no tools and repeat the same answer, reason and handoff.
  - Skips verification once immediately after an idle `/goal` creation, edit, or resume so work executes before being verified; skips verification while Plan Mode is active; fails closed (`verifier-invalid-output` block or `disarm`) on invalid JSON, tool-call attempts, or transport failures.
- **Removes `update_goal` everywhere, preserves `create_goal` & `get_goal`**:
  - Applies per-agent `tools.restrict({ deny: ['update_goal'] })` plus a monotonic execution guard, replaces `get_goal`'s description with a clean read-only summary (`Read the current session goal and status.`), and suppresses upstream `tool:goal` prompt instructions with empty text across all agents (top-level and subagents).
- **Defers on all automatic wake-up sources**:
  - Defers verification and continuation whenever the session has running subagents (`subagent/start`..`subagent/end`), running/stopping background jobs (`ctx.jobs`: background `bash`, promoted `bash`, `workflow`, PTY), or active scheduled tasks targeting this session (`ctx.schedule`).
- **In-conversation goal verification divider (ZCode-style)**:
  - Mounts into `conversation.chat.turnTail` (ordered below each turn's action icons, outside whole-turn folding) and displays a centered hairline divider anchored to each verified turn:
    - Live shimmer while checking: `第 N 次迭代 · 目标校验中` (`Iteration N · Verifying goal`).
    - Settled status transitions in-place: `目标已完成，任务结束`, `目标未完成，任务继续`, `目标已阻塞`, `目标校验已中断`, or `目标校验失败`.
  - Clicking any divider toggles a compact inline detail panel showing the resolved model route, elapsed duration, verification reason and, for legacy records, the previous next action.
  - Persists per-session verification timelines atomically under `$DSH_HOME/plugin/data/goal-verifier/verifications/` including private work summaries for later reviews. Status and SSE responses omit those summaries.
- **Goal bar waiting badge + hover details**:
  - Inserts a `正在等待自动唤醒` (`Waiting for auto-wakeup`) pill directly to the left of the Goal bar's three right-aligned action buttons whenever auto-wakeup sources are holding the goal.
  - Hovering (or focusing) the badge opens a body-portaled popover listing every active subagent, background command/job, and scheduled task being waited on. While the verifier itself is running, displays `正在核验目标` (`Verifying goal`).
- **Dedicated goal verification model picker in Settings → Models**:
  - Appends a **目标检验模型** (`Goal verification model`) card to `settings.models.footer` at the bottom of the Models settings page.
  - Defaults to following the active session model, or lets you pick any configured provider/model (and optional reasoning effort when advertised by that model). Persists to `$DSH_HOME/plugin/data/goal-verifier/model-config.json` and takes effect immediately without restarting.

## Install or update

Development prompt selection and its settings are provided by `dsh-mode-mod`. Update both plugins together when upgrading from a version that included the picker here. Goal execution also works without the picker.

Install from GitHub into the target profile:

```sh
dsh plugin --profile web add git+https://github.com/iBobby-DSH-Plugins/dsh-goal-verifier.git
```

Append `#<commit-sha>` to pin an exact revision. For Desktop, quit Desktop first, install with its bundled CLI using `--profile desktop`, then relaunch Desktop and refresh the window. The plugin ships prebuilt JS in `lib/` and requires no build step during installation. For a local checkout, replace the spec with `link:/absolute/path/to/dsh-goal-verifier`.

## Configuration (optional)

By default the verifier follows the session's current provider and model. You can choose a dedicated verification model (and optional reasoning effort) directly at the bottom of **Settings → Models** (`目标检验模型`), which persists to `$DSH_HOME/plugin/data/goal-verifier/model-config.json` and takes precedence over static plugin config. Optional fallback config fields on the `goal-verifier` row in `cordis.patch.yml`:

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
