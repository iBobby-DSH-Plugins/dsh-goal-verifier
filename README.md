# Goal 持续执行

简体中文 · [English](https://github.com/iBobby-DSH-Plugins/dsh-goal-verifier/blob/main/README.en.md)

让主 Agent 持续推进任务，由独立校验器判断是否完成并规划后续工作。

已验证 DSH 0.4.0-rc.1 的源码、自动化检查及隔离 Web 加载，尚未在该版 Desktop 实测。

插件声明的 Node.js 版本范围 `^22.19.0 || >=24.0.0`

## 安装与使用

在 DSH Desktop 的「插件 → 添加插件 → Git 仓库」中粘贴以下地址，安装后完全退出并重新打开 DSH。

```text
https://github.com/iBobby-DSH-Plugins/dsh-goal-verifier.git
```

在会话中输入以下命令。使用 `/goal pause` 暂停、`/goal resume` 恢复、`/goal clear` 清除。

```text
/goal 修复导出时中文文件名乱码的问题，补充回归测试并验证
```

准备长任务时，可将 [Goal Prompt 生成指南](docs/goal-prompt-guide.md) 交给模型，结合需求生成可直接粘贴的目标正文。

在已有会话中新建目标时，插件会先调用一次压缩模型，保留原请求前缀，在末尾附加执行要求和新目标，生成与当前目标相关的交接。即使只剩上次的压缩摘要也会重新整理。空白会话直接开始。压缩失败时保留历史并停止自动执行，可在排查后恢复目标。

启动压缩复用 DSH 的进度行和摘要侧栏。安装配套的状态栏增强插件后，启动压缩和校验前摘要会显示模型上报的输入合计与输出，例如 `12.3K→2.3K tokens`。缺少用量时保留 DSH 的估算显示。

目标执行期间，主 Agent 的提示词和原生 `todo_write` 描述要求完整列出目标要求和验收项，分列可独立验证的场景，并在更新时保留全部适用项。暂停、结束或清除目标后恢复工具描述。若宿主已启用 TODO 长期未更新提醒，插件只调整提醒内容，沿用宿主频率。工具不可用时在内部维护同等计划。插件不拦截 TODO 调用，也不强制修改项目中的 TODO 文件。

当前目标的清单还有待办或进行中的事项时，插件会暂存主 Agent 的输出，遇到工具调用就放行。若模型直接收尾，插件会在同一步附上清单重新请求，沿用原有系统提示词。被拦截的答复正文不进入聊天、会话日志或校验器，仍会消耗 token。判断前，进度文字和思考的显示可能延迟。

提醒要求主 Agent 对照完整目标拆开合并的事项，调用 `todo_write` 更新整份清单，把下一项标为 `in_progress` 并继续执行。工作中保留证据，按用户要求交付，避免每完成一项就重复展示文件和整理最终报告。这些要求只通过提示词传达。

有用户消息排队或后台任务会自动唤醒时，插件让宿主正常处理。提醒后直接再次收尾会交给校验器。成功执行工作工具后可以再次拦截，连续最多三次。一次提醒后，如果三个不同步骤分别成功执行了不同的工具或参数组合，连续次数归零。单个 Turn 总计最多拦截九次。PTC 模式按实际子调用判断，每步最多计一次。失败、仅更新清单、查询目标或展示文件均不计入。这只衡量工具活动，目标是否达成仍由校验器判断。编辑目标后等待新清单，清单全部完成时沿用正常校验。

![校验器确认日历标题满足目标](https://raw.githubusercontent.com/iBobby-DSH-Plugins/dsh-goal-verifier/main/docs/images/verified-goal.webp)

点击目标校验前的「上下文已压缩」，可在 DSH 侧栏查看交给校验器的工作摘要。展开「继续执行目标」可查看校验器生成的续轮提示词。目标尚未完成时，主模型按续轮提示词和当前目标继续工作，不会收到原始工作摘要。

校验通过后，插件复用最后一轮工作摘要生成 DSH 上下文检查点，保留最后一条答复原文。后续普通对话和新目标的启动压缩都从这份精简历史开始。此操作不额外调用模型，也不删除聊天记录。如果摘要对应的上下文已变化，插件保留现有上下文。

校验会额外调用模型，默认跟随会话模型。可在「插件 → 我的 → Goal 持续执行 → 设置 → 目标检验模型」单独指定。使用 dsh-codex 时请关闭原生压缩，或另选能返回文本摘要的压缩模型。

## 校验与失败恢复

校验和目标调整请求不设置插件级输出上限，仍受模型和服务商限制。未指定推理强度时，按 `high > xhigh > medium > max > low > off` 选择模型支持的第一项。已有手动选择和跟随会话时明确指定的强度优先。要让已选 `max` 的独立校验器采用新策略，请改选「自动选择」。

启动压缩、轮末工作摘要或校验请求失败时，插件自动重试一次。仍失败时，点击原有的「继续目标」或使用 `/goal resume`。启动压缩失败会重新压缩，轮末摘要失败会重新生成摘要再校验，校验失败会复用已有摘要和最终答复。恢复前编辑目标或开始新的工作轮会使旧校验失效。普通暂停和校验明确判定的阻塞仍按常规恢复。达到 DSH 轮数上限时需要先调整上限。

校验只接受单一明确的判定。多个互相冲突的 JSON、重复字段会触发重试，连续失败后目标进入阻塞状态。服务商单方面中止请求也会重试，用户主动暂停或清除目标则不会重试。多个工作回合一起校验时，插件保留成功的摘要，只回放并补做缺失回合的摘要。无法还原原始回合时停止校验。

续轮交接在宿主接受执行步骤后才替换历史。准备期间清除目标或拒绝执行会保留先前的上下文。检查定时任务时会读取所有活跃任务分页。若连续两次读取失败，插件会停止自动执行，恢复服务后可继续目标。

请求失败日志按会话写入 `$DSH_HOME/plugin/data/goal-verifier/errors/`，记录阶段、尝试次数、结束原因、耗时和服务商返回的用量，不记录请求或回复正文。

校验时间线保存在 `$DSH_HOME/plugin/data/goal-verifier/verifications/`，包含工作摘要、判定理由和续轮交接。插件只展示固定的失败说明，过滤旧失败记录里的服务商错误原文。读取不会改写旧文件。下次保存时会去掉这些原文，并在支持 POSIX 权限的系统上以 `0600` 写入时间线文件。关闭会话后，插件等待写盘结束再释放缓存，重新打开时按需加载。

## 会话面板目标状态

打开会话面板的「目标状态」，可在「每轮请求数」和「每轮耗时」之间切换。首轮运行时显示单柱，从第二轮起显示折线。每个模型步骤（`step/start`）计一次请求。每轮从首个步骤开始计时，到该轮工作结束为止，不含轮后的压缩和目标校验。目标总持续时间从创建起算，包含暂停时间。

如果模型通过 `create_goal` 创建目标，图表从创建时开始计时，创建后的步骤计入第 1 轮。此时「自动轮数」仍按宿主的自动续轮额度显示，不包含创建目标的这一轮。目标完成或清除后，分区随目标栏隐藏。

## 目标调整日志

新用户消息一进入队列，插件立即取消进行中的目标调整。只有正式进入会话的文字才会用于调整。排队消息全部送达或撤回后，插件重新计时 75 毫秒，忽略已撤回的内容。期间没有新消息后，按原顺序合并全部未提交消息，用原目标重新判断，无需等待旧请求返回。被替代的请求记录为 `superseded`，新请求会再次记录此前的消息 ID。手动编辑、暂停或清除目标会取消请求并清空队列。

每批用户消息触发的目标调整请求结束后，插件在 `$DSH_HOME/plugin/data/goal-verifier/adjustments/` 下按会话追加一行 JSONL。用 `messageIds` 关联原消息，查看请求开始时间、耗时（毫秒）、模型、目标版本和 Token 用量。模型判定见 `decision`，实际结果见 `outcome`。例如 `unchanged` 表示模型明确保留目标，`invalid_output`、`timeout` 和 `request_failed` 表示未获得有效判定。成功修改后记录 `appliedRevision`。未返回用量时 `usage` 为 `null`。日志不包含消息正文、目标原文或模型回复。

## 与 DSH 原生 Goal 对比

| 行为 | 本插件 | DSH 原生 0.4.0-rc.1 |
|---|---|---|
| 完成判定 | 独立校验器判断继续、完成或阻塞 | 主 Agent 调用 `update_goal` |
| 中途补充要求 | 单独判断新消息是否改变目标 | 用户明确要求后由主 Agent 编辑 |
| 继续工作 | 根据最新目标和交接提示继续 | 在原会话追加目标与轮次 |

[专用摘要](https://github.com/iBobby-DSH-Plugins/dsh-goal-verifier/blob/main/prompts/goal-work-summary.md)和最终答复交给[校验器](https://github.com/iBobby-DSH-Plugins/dsh-goal-verifier/blob/main/prompts/verifier-system.md)。连续两次没有实质进展时，校验器会建议换策略。外部任务没有完成通知时，主 Agent 会主动轮询。

<details>
<summary>与 Codex 和 ZCode 的完整对比</summary>

| 对比项 | 本项目 | DSH 原生 | Codex | ZCode |
| --- | --- | --- | --- | --- |
| 谁判断完成 | 独立 Verifier，三态判定 | 主 Agent 调用 `update_goal` | 主 Agent 调用 `update_goal` | 独立 Verifier，判定是否通过 |
| 判断依据 | 当前 Goal 的精简记录 | 会话上下文和工具结果 | 主 Agent 逐项检查实际结果 | 校验请求复用会话历史 |
| 目标变更 | 自动识别用户消息，也可手动编辑 | 用户明确要求后可由主 Agent 编辑 | 用户编辑后通知主 Agent | 可用 `/goal replace` 替换 |
| 如何继续 | 最新目标和专用交接提示词 | 在原会话追加目标和轮次 | 提醒核对进展、预算和完成条件 | 在原会话追加判定理由和下一步建议 |
| 遇到阻塞 | 无法自主推进时可直接判定阻塞 | 默认要求同一障碍持续至少 3 轮 | 要求同一障碍连续出现至少 3 轮 | 判为未通过，给出解除阻塞的建议 |

</details>

## 来源与许可

本项目的原创代码、提示词和文档采用 [MITNC-1.0](LICENSE)。源自 DeepSeek Harness 的代码保留 MIT 许可证，不受 MITNC-1.0 的附加限制。上表依据以下源码版本。

- [DeepSeek Harness 0.3.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/tree/3c8592f5417a5cb74e52832ac656260f3a3b58ee/packages/goal) · 续跑调度部分改编自原生 Goal 驱动，保留 [DeepSeek 的 MIT 声明](https://github.com/iBobby-DSH-Plugins/dsh-goal-verifier/blob/main/docs/THIRD_PARTY_NOTICES.md)。
- [Codex ef5c017](https://github.com/openai/codex/tree/ef5c0178b76343c8727a907f4ea56066b95fc2a7/codex-rs/ext/goal) · 参考持续执行和完成审计设计。[Apache-2.0](https://github.com/openai/codex/blob/ef5c0178b76343c8727a907f4ea56066b95fc2a7/LICENSE)
- [ZCode 4.2.0](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/apps/zcode-cli/packages/core/src/runtime/methods/target-completion-verification.ts) · 参考独立校验和对话内校验记录设计。[Apache-2.0](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/LICENSE)
