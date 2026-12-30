# Goal Runner

[简体中文](README.md) · English

Keep the main agent working while a separate verifier checks completion and plans the next steps.

DSH 0.4.0-rc.1 verified by source review, automated checks and isolated Web loading. Desktop testing on this version is pending.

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

### Verifier-managed checklist

When the main agent inherits the native DSH TODO tool, the selected verifier model creates the acceptance checklist after startup compaction. Execution-order corrections can reuse the current list. Scope changes and manual edits request only additions, updates and removals. The host retains unchanged statuses, evidence and outstanding reviews. New or rewritten outcomes start pending. While the planner creates or updates TODOs, a divider above the goal bar shows the operation and elapsed time. It disappears on completion or cancellation and does not count as a verification iteration. At the end of a turn the same verification request reviews completion evidence, reopens unsupported items and supplies the checklist and handoff. The handoff suggests where to start. The full objective, including later priorities and deliverables, remains in force.

During an active goal, Native and PTC callers use `todo_write` with an `updates` array. Each entry identifies an existing item by `id` and sets `status`. Use `pending` or `in_progress` for open work. Supply `evidence` for `completed` and `reason` for `blocked`. The agent cannot change item text, add or remove items. Pausing, clearing or ending the goal restores the original tool. Custom tools and restrictions are respected. Without the inherited native tool the agent tracks the objective internally.

Reporting blockers immediately starts a separate review for the batch. The current PTC batch can finish. The next model request waits until the agent receives the decision and rationale, including the previous and revised items on rewrites or splits. Confirmed blockers remain blocked. Actionable items return to pending. Mixed cases split into independently executable work and blocked dependencies. The native panel counts both ⏳ awaiting review and ⛔ confirmed blockers as pending. Only unconfirmed blockers and actionable work participate in premature stop interception. Existing optional stale reminders keep their original frequency.

The current checklist, evidence and blocker decisions are stored per session in `$DSH_HOME/plugin/data/goal-verifier/plans/`. The plugin checks the goal ID and objective before reuse. Planning and blocker review use separate tool-free requests with stream timeouts of 180 and 90 seconds respectively and one retry. Validation retries and error logs include a safe category and an identifiable TODO ID when available, without raw responses. If a strictly additive adjustment exhausts retries, the agent keeps its existing list and receives a reminder to cover the added scope. Resume the goal to retry other planning failures. Exhausting blocker review retries stops execution. Resume retries pending reviews before further model work.

When the current goal has pending or in-progress items, the plugin buffers the main agent’s output until it sees a tool call or the response ends. A normal text-only stop triggers a retry in the same step with the checklist and the existing system prompt. Discarded replies stay out of chat, the session log and verifier input. They still consume tokens. Progress and reasoning may appear later while the plugin waits for a tool call.

Queued messages and automatic wakeups take priority. An immediate second stop goes to the verifier. Successful tool work allows another retry, up to three consecutive retries. Three distinct successful tool and argument combinations in separate steps after a single reminder reset that counter. A turn allows at most nine retries overall. PTC uses actual subcalls, with at most one credit per step. Failures, checklist updates, goal lookups and file presentations do not count. This measures activity only. The verifier still judges completion. The latest applicable checklist controls retries after an edit. A fully completed list follows the usual verification path.

![Verifier accepts the calendar headings](https://raw.githubusercontent.com/iBobby-DSH-Plugins/dsh-goal-verifier/main/docs/images/verified-goal.webp)

Click “Context compacted” before the goal review to open the work summary in the DSH sidebar. Expand “Continuing goal” to read the verifier’s continuation prompt. While the goal is incomplete, the main model resumes with the handoff and current objective. The work summary stays out of that continuation request.

On verified completion, the plugin reuses the last work summary as a DSH checkpoint and retains the final reply verbatim. Ordinary follow-ups and the next goal’s startup compaction use this shorter history. This requires no additional model call and preserves the chat log. If the summarized context has changed, the plugin leaves the current context intact.

Verification uses additional model calls and defaults to the session model. Choose a separate verifier in Plugins → My Plugins → Goal Runner → Settings. With dsh-codex, disable native compaction or choose a compaction model that returns text.

## Verification and recovery

Verification and goal adjustment use the provider's output limits. Automatic reasoning effort selects the first supported option in `high > xhigh > medium > max > low > off` order. Explicit choices, including inherited session effort, take priority. Select Automatic to replace a previously saved max setting.

Startup compaction, work summaries and verification each retry once on request failure. After a second failure, use Resume or `/goal resume`. A failed compaction runs again. A failed verification reuses the work summary and final answer unless the objective changed or new work began. Ordinary pauses and valid blocked decisions resume normally. DSH still enforces its round limit.

The verifier accepts one unambiguous verdict. Conflicting objects and duplicate keys trigger a retry. Repeated invalid results block the goal. Provider aborts are retried, while pausing or clearing cancels the request. When several work turns are reviewed together, successful summaries are retained and only missing turns are replayed. Verification stops if the original turn cannot be reconstructed.

The handoff replaces history only after the host accepts the continuation step. Clearing during preparation or rejecting the step preserves the previous context. The driver reads every page of active schedules. Two failed reads stop automatic execution until you resume the goal.

Per-session logs under `$DSH_HOME/plugin/data/goal-verifier/errors/` record failed attempts, phase, finish reason, duration and available usage without prompt or response content.

Verification timelines under `$DSH_HOME/plugin/data/goal-verifier/verifications/` include work summaries, verdict reasons and handoffs. The plugin shows fixed failure descriptions and filters raw provider errors from older failed entries on read. Reading leaves the original file intact. The next save omits these errors and uses mode `0600` on POSIX systems. Closing a session releases its cache after pending writes finish. Reopening loads the history on demand.

## Goal status in the Session panel

In the Session panel, open Goal status and switch between Requests per round and Time per round. A single bar shows the first round as it runs. A line chart appears from the second round onward. Each model step (`step/start`) counts as one request. Round timing runs from the first step until work ends, excluding subsequent compaction and verification. Total goal duration includes pauses.

When the model calls `create_goal`, the chart starts timing at creation and counts subsequent steps as round 1. Automatic rounds still shows the host’s budget usage, which excludes the creating turn. The section hides when the goal is completed or cleared.

## Goal adjustment logs

Queuing user input immediately cancels any in-flight adjustment. The 75 ms timer restarts once queued input is admitted or withdrawn. Only admitted messages enter the adjustment request. After that quiet period the plugin rechecks all uncommitted messages in order against the original objective, without waiting for the old response. Superseded requests log `superseded`. The replacement request includes the earlier message IDs again. Manual edits, pausing and goal removal cancel the request and clear the queue.

Each finished adjustment batch appends one JSONL record per request under `$DSH_HOME/plugin/data/goal-verifier/adjustments/`, grouped by session. Use `messageIds` to match messages to the start time, duration in milliseconds, model, goal revision and token usage. Compare the model's `decision` with the actual `outcome`. An explicit `unchanged` differs from `invalid_output`, `timeout` or `request_failed`. Successful edits include `appliedRevision`. Missing `usage` is recorded as `null`. Logs omit message bodies, objectives and model replies.

## Compared with native Goal

| Behavior | Goal Runner | Native DSH 0.4.0-rc.1 |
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
