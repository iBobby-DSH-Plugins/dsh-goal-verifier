# Goal Runner

[简体中文](README.md) · English

Keep the main agent working while a separate verifier checks completion and plans the next steps.

DSH 0.3.0-rc.4 verified by source review, automated checks and isolated Web loading. Desktop testing on this version is pending.

Plugin Node.js range `^22.19.0 || >=24.0.0`

## Install and use

In DSH Desktop, open Plugins → Add plugin → Git repository and paste this URL. Quit and reopen DSH after installation.

```text
https://github.com/iBobby-DSH-Plugins/dsh-goal-verifier.git
```

Try the command below. Use `/goal pause` to pause, `/goal resume` to resume and `/goal clear` to clear the goal.

```text
/goal Fix garbled Chinese filenames on export, add a regression test and verify the fix.
```

For longer tasks, use the [Goal prompt writing guide (Chinese)](docs/goal-prompt-guide.md) to draft the objective from your requirements.

Creating a goal in an existing conversation adds one compaction request. It preserves the previous request prefix and appends the execution instructions and new objective to produce a focused handoff. Even a lone checkpoint is compacted again. Empty sessions start directly. If compaction fails, history stays intact and automatic execution stops until you resume the goal.

Startup compaction uses the native DSH progress row and summary sidebar. With the matching Status Bar Plus plugin, startup and pre-verification summaries show provider-reported total input and output, for example `12.3K→2.3K tokens`. Missing usage leaves the DSH estimate intact.

While the goal runs, the main agent’s prompt and native `todo_write` description require full coverage, separate items for independently testable cases and a complete list on every update. Pausing, ending or clearing the goal restores the description. If DSH already sends stale TODO reminders, the plugin adapts their wording at the same interval. When the tool is unavailable the agent keeps an internal plan. The plugin imposes no TODO call restrictions and requires no changes to project TODO files.

![Verifier accepts the calendar headings](https://raw.githubusercontent.com/iBobby-DSH-Plugins/dsh-goal-verifier/main/docs/images/verified-goal.webp)

Click “Context compacted” before the goal review to open the work summary in the DSH sidebar. Expand “Continuing goal” to read the verifier’s continuation prompt. The main model resumes with the handoff and current objective. The work summary stays out of its next request.

Verification uses additional model calls and defaults to the session model. Choose a separate verifier in Settings → Models. With dsh-codex, disable native compaction or choose a compaction model that returns text.

## Verification and recovery

Verification and goal adjustment use the provider's output limits. Automatic reasoning effort selects the first supported option in `high > xhigh > medium > max > low > off` order. Explicit choices, including inherited session effort, take priority. Select Automatic to replace a previously saved max setting.

Startup compaction, work summaries and verification each retry once on request failure. After a second failure, use Resume or `/goal resume`. A failed compaction runs again. A failed verification reuses the work summary and final answer unless the objective changed or new work began. Ordinary pauses and valid blocked decisions resume normally. DSH still enforces its round limit.

Per-session logs under `$DSH_HOME/plugin/data/goal-verifier/errors/` record failed attempts, phase, finish reason, duration and available usage without prompt or response content.

## Goal status in the Session panel

The official Session panel now includes a Goal status section with the live goal duration, rounds used / limit, and a line chart of model requests per round. Duration ticks from goal creation and stops at completion; with no rounds yet it shows an empty state. Each round counts the model steps (`step/start`) it carries, and an in-progress round is counted immediately. Replacing or clearing the goal resets the chart.

## Goal adjustment logs

Each user message appended to the session cancels any in-flight adjustment and restarts a 75 ms timer. After that quiet period the plugin rechecks all uncommitted messages in order against the original objective, without waiting for the old response. Superseded requests log `superseded`. The replacement request includes the earlier message IDs again. Manual edits, pausing and goal removal cancel the request and clear the queue.

Each finished adjustment batch appends one JSONL record per request under `$DSH_HOME/plugin/data/goal-verifier/adjustments/`, grouped by session. Use `messageIds` to match messages to the start time, duration in milliseconds, model, goal revision and token usage. Compare the model's `decision` with the actual `outcome`. An explicit `unchanged` differs from `invalid_output`, `timeout` or `request_failed`. Successful edits include `appliedRevision`. Missing `usage` is recorded as `null`. Logs omit message bodies, objectives and model replies.

## Compared with native Goal

| Behavior | Goal Runner | Native DSH 0.3.0-rc.2 |
|---|---|---|
| Completion | Separate verifier decides whether to continue, complete or report a blocker | Main agent calls `update_goal` |
| Follow-up requests | Separate check for changes to the objective | Main agent edits on explicit request |
| Resuming | Updated objective and handoff | Goal and turn reminder appended to the conversation |

[Work summaries](https://github.com/iBobby-DSH-Plugins/dsh-goal-verifier/blob/main/prompts/goal-work-summary.md) and final answers go to the [verifier](https://github.com/iBobby-DSH-Plugins/dsh-goal-verifier/blob/main/prompts/verifier-system.md). After two attempts without substantive progress it suggests a different strategy. The agent polls external work when completion notifications are unavailable.

<details>
<summary>Full comparison with Codex and ZCode</summary>

| Aspect | This plugin | Native DSH | Codex | ZCode |
| --- | --- | --- | --- | --- |
| Completion decision | Independent three-way verdict | Main agent calls `update_goal` | Main agent calls `update_goal` | Independent pass/fail verdict |
| Evidence | Condensed record for this goal | Session context and tool results | Main agent checks actual results against each requirement | Verifier reuses session history |
| Goal changes | Automatic from user messages or manual edits | Main agent can edit on explicit request | User edits notify the main agent | Users can run `/goal replace` |
| Continuation | Latest objective and a dedicated handoff | Appends objective and round count to the session | Prompts for progress, budget and completion checks | Appends the reason and suggested next action to the session |
| Blockers | Can block as soon as independent work is exhausted | Same blocker for at least 3 consecutive rounds by default | Same blocker for at least 3 consecutive turns | Failed check with a suggested way to unblock |

</details>

## Sources and licensing

Original code, prompts and documentation are licensed under [MITNC-1.0](LICENSE). The upstream portions from DeepSeek Harness retain their MIT license and are exempt from the additional MITNC-1.0 restrictions. The comparison uses the following source revisions.

- [DeepSeek Harness 0.3.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/tree/3c8592f5417a5cb74e52832ac656260f3a3b58ee/packages/goal) · Parts of the continuation scheduler are adapted from the native Goal driver. See [DeepSeek’s MIT notice](https://github.com/iBobby-DSH-Plugins/dsh-goal-verifier/blob/main/docs/THIRD_PARTY_NOTICES.md).
- [Codex ef5c017](https://github.com/openai/codex/tree/ef5c0178b76343c8727a907f4ea56066b95fc2a7/codex-rs/ext/goal) · Design reference for persistence and completion audits. [Apache-2.0](https://github.com/openai/codex/blob/ef5c0178b76343c8727a907f4ea56066b95fc2a7/LICENSE)
- [ZCode 4.2.0](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/apps/zcode-cli/packages/core/src/runtime/methods/target-completion-verification.ts) · Design reference for independent verification and inline verification history. [Apache-2.0](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/LICENSE)
