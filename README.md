# dsh-goal-verifier

简体中文 · [English](README.en.md)

为 DeepSeek Harness（DSH）增强 Goal 模式。主 Agent 持续执行任务，独立校验器（Verifier）判断目标是否达成，并在需要继续时生成下一轮的启动提示词。

已验证：DSH 0.3.0-rc.4（源码与自动化检查）；尚未完成 Desktop 实测。
Node.js 要求 `^22.19.0 || >=24.0.0`。

## 安装与使用

在 DSH 的 **插件 → 添加插件** 中粘贴以下 GitHub 地址，安装后重启 DSH。

```text
https://github.com/iBobby-DSH-Plugins/dsh-goal-verifier.git
```

输入 `/goal 修复导出时中文文件名乱码的问题，补充回归测试并验证` 即可启动。用 `/goal pause` 暂停、`/goal resume` 恢复、`/goal clear` 清除。

Verifier 默认跟随会话模型，可在 **设置 → 模型 → 目标检验模型** 单独指定。使用 dsh-codex 时，请关闭原生压缩或指定能返回文本摘要的压缩模型。

## Goal 特性

- 开启 Goal 后，主 Agent 自动持续执行。
- Verifier 在[独立上下文](prompts/verifier-system.md)中判定继续、完成或阻塞。
- Verifier 仅根据当前目标和新消息[判断是否更新目标](prompts/goal-adjustment.md)。
- 专用压缩提示词生成[执行检查点](prompts/goal-checkpoint.md)和[轮末摘要](prompts/goal-work-summary.md)。
- 主 Agent 根据最新目标和 Verifier 的交接提示词继续工作。
- 连续两轮无实质进展时，Verifier 提出新策略。
- 等待自动唤醒期间，插件暂缓校验。
- 外部任务无完成通知时，主 Agent 主动轮询。
- 在会话中可查看等待项和校验理由。

## 与其他 Agent 对比

| 对比项 | 本项目 | DSH 原生 | Codex | ZCode |
| --- | --- | --- | --- | --- |
| 谁判断完成 | 独立 Verifier，三态判定 | 主 Agent 调用 `update_goal` | 主 Agent 调用 `update_goal` | 独立 Verifier，判定是否通过 |
| 判断依据 | 当前 Goal 的精简记录 | 会话上下文和工具结果 | 主 Agent 逐项检查实际结果 | 校验请求复用会话历史 |
| 目标变更 | 自动识别用户消息，也可手动编辑 | 用户明确要求后可由主 Agent 编辑 | 用户编辑后通知主 Agent | 可用 `/goal replace` 替换 |
| 如何继续 | 最新目标和专用交接提示词 | 在原会话追加目标和轮次 | 提醒核对进展、预算和完成条件 | 在原会话追加判定理由和下一步建议 |
| 遇到阻塞 | 无法自主推进时可直接判定阻塞 | 默认要求同一障碍持续至少 3 轮 | 要求同一障碍连续出现至少 3 轮 | 判为未通过，给出解除阻塞的建议 |

## 代码来源、许可证与参考项目

本项目的原创代码、提示词和文档采用 [MITNC-1.0](LICENSE)。源自 DeepSeek Harness 的代码保留 MIT 许可证，不受 MITNC-1.0 的附加限制。上表依据以下源码版本。

- [DeepSeek Harness 0.3.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/tree/3c8592f5417a5cb74e52832ac656260f3a3b58ee/packages/goal) · 续跑调度部分改编自原生 Goal 驱动，保留 [DeepSeek 的 MIT 声明](docs/THIRD_PARTY_NOTICES.md)。
- [Codex ef5c017](https://github.com/openai/codex/tree/ef5c0178b76343c8727a907f4ea56066b95fc2a7/codex-rs/ext/goal) · 参考持续执行和完成审计设计。[Apache-2.0](https://github.com/openai/codex/blob/ef5c0178b76343c8727a907f4ea56066b95fc2a7/LICENSE)
- [ZCode 4.2.0](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/apps/zcode-cli/packages/core/src/runtime/methods/target-completion-verification.ts) · 参考独立校验和对话内校验记录设计。[Apache-2.0](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/LICENSE)
