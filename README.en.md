# dsh-goal-verifier

[简体中文](README.md) · English

Extends Goal mode in DeepSeek Harness (DSH). The main agent works toward the objective. An independent verifier checks the result and writes the prompt for the next round when work remains.

Verified with DSH 0.3.0-rc.2 through source review and automated checks. Desktop testing is pending.
Requires Node.js `^22.19.0 || >=24.0.0`.

## Install and use

In DSH, open **Plugins → Add plugin**, paste the GitHub URL below, install the plugin and restart DSH.

```text
https://github.com/iBobby-DSH-Plugins/dsh-goal-verifier.git
```

Try `/goal Fix garbled Chinese filenames in exports, add a regression test and verify the fix`. Use `/goal pause`, `/goal resume` and `/goal clear` to manage the goal.

The verifier uses the session model by default. Choose a dedicated model under **Settings → Models → Goal verification model**. With dsh-codex, disable native compaction or select a summarization model that returns text.

## Goal features

- Starting a goal enables persistent execution.
- In a [separate context](prompts/verifier-system.md), the verifier decides whether to continue, complete or block the goal.
- The verifier [checks for changes](prompts/goal-adjustment.md) using only the current goal and new user messages.
- Dedicated prompts generate [checkpoints](prompts/goal-checkpoint.md) and [end-of-turn summaries](prompts/goal-work-summary.md).
- The main agent resumes from the latest goal and the verifier’s handoff.
- After two rounds without meaningful progress, the verifier suggests a new approach.
- Verification pauses while the session awaits an automatic wake-up.
- The main agent polls external tasks that lack completion notifications.
- The chat shows pending tasks and the reasons for each verdict.

## Comparison with other agents

| Aspect | This plugin | Native DSH | Codex | ZCode |
| --- | --- | --- | --- | --- |
| Completion decision | Independent three-way verdict | Main agent calls `update_goal` | Main agent calls `update_goal` | Independent pass/fail verdict |
| Evidence | Condensed record for this goal | Session context and tool results | Main agent checks actual results against each requirement | Verifier reuses session history |
| Goal changes | Automatic from user messages or manual edits | Main agent can edit on explicit request | User edits notify the main agent | Users can run `/goal replace` |
| Continuation | Latest objective and a dedicated handoff | Appends objective and round count to the session | Prompts for progress, budget and completion checks | Appends the reason and suggested next action to the session |
| Blockers | Can block as soon as independent work is exhausted | Same blocker for at least 3 consecutive rounds by default | Same blocker for at least 3 consecutive turns | Failed check with a suggested way to unblock |

## Code sources, licenses and design references

Original code, prompts and documentation are licensed under [MITNC-1.0](LICENSE). The upstream portions from DeepSeek Harness retain their MIT license and are exempt from the additional MITNC-1.0 restrictions. The comparison uses the following source revisions.

- [DeepSeek Harness 0.3.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/tree/3c8592f5417a5cb74e52832ac656260f3a3b58ee/packages/goal) · Parts of the continuation scheduler are adapted from the native Goal driver. See [DeepSeek’s MIT notice](docs/THIRD_PARTY_NOTICES.md).
- [Codex ef5c017](https://github.com/openai/codex/tree/ef5c0178b76343c8727a907f4ea56066b95fc2a7/codex-rs/ext/goal) · Design reference for persistence and completion audits. [Apache-2.0](https://github.com/openai/codex/blob/ef5c0178b76343c8727a907f4ea56066b95fc2a7/LICENSE)
- [ZCode 4.2.0](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/apps/zcode-cli/packages/core/src/runtime/methods/target-completion-verification.ts) · Design reference for independent verification and inline verification history. [Apache-2.0](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/LICENSE)
