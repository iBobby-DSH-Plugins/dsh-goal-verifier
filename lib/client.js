window.__ModuleLoader__.load({
	id: "dsh-goal-verifier",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		// \0rolldown/runtime.js
		var __create = Object.create;
		var __defProp = Object.defineProperty;
		var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
		var __getOwnPropNames = Object.getOwnPropertyNames;
		var __getProtoOf = Object.getPrototypeOf;
		var __hasOwnProp = Object.prototype.hasOwnProperty;
		var __copyProps = (to, from, except, desc) => {
			if (from && typeof from === "object" || typeof from === "function") for (var keys = __getOwnPropNames(from), i = 0, n = keys.length, key; i < n; i++) {
				key = keys[i];
				if (!__hasOwnProp.call(to, key) && key !== except) __defProp(to, key, {
					get: ((k) => from[k]).bind(null, key),
					enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
				});
			}
			return to;
		};
		var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(isNodeMode || !mod || !mod.__esModule || !__hasOwnProp.call(mod, "default") ? __defProp(target, "default", {
			value: mod,
			enumerable: true
		}) : target, mod));
		let react = require("react");
		react = __toESM(react, 1);
		let react_dom = require("react-dom");
		let react_jsx_runtime = require("react/jsx-runtime");
		// src/client.tsx
		/**
		* dsh-goal-verifier Client entry.
		*
		* 1. Mounts a session-scoped observer in conversation.input.dock that locates
		*    the sibling GoalBar ([data-goal-bar]) and portals a "正在等待自动唤醒" badge
		*    immediately to the left of the three right-aligned GoalBar action buttons
		*    whenever the goal is waiting on subagents, background jobs, or session
		*    schedules. Hovering the badge opens a body-portaled popover detailing each
		*    active auto-wakeup source.
		* 2. Mounts a ZCode-style post-turn goal verification divider in
		*    conversation.chat.turnTail (ordered below MessageIconActions) showing live
		*    shimmering verification progress ("第 N 次迭代 · 目标校验中") and settled
		*    outcomes with click-to-expand summary details, backed by a shared
		*    reference-counted per-session SSE/status store.
		* 3. Mounts a "目标检验模型" (Goal verification model) card in
		*    settings.models.footer (bottom of Settings -> Models) so users can pick a
		*    dedicated model and optional reasoning effort for post-turn goal
		*    verification instead of always following the current session model.
		* 4. Adds a "目标状态" section to the official Session Panel showing live goal
		*    duration, rounds used/limit, and an SVG chart of requests or elapsed time per
		*    admitted goal round.
		* @module dsh-goal-verifier/client
		*/
		const { useCallback, useEffect, useRef, useState } = react;
		const LABELS_ZH = {
			waitingBadge: "正在等待自动唤醒",
			verifyingBadge: "正在核验目标",
			popoverTitle: (count) => `正在等待以下任务完成后自动唤醒（${count}）`,
			verifyingTitle: "正在核验当前目标状态",
			verifyingBody: "本轮已结束且无待唤醒任务，核验器正在判断目标是否已完成、被阻塞或需要继续下一轮。",
			kindSubagent: "子代理",
			kindJobBash: "后台命令",
			kindJobWorkflow: "后台工作流",
			kindJobTerminal: "后台终端",
			kindJobOther: "后台任务",
			kindSchedule: "定时唤醒",
			statusRunning: "运行中",
			statusStopping: "停止中",
			statusActive: "等待触发",
			nextTrigger: "下次唤醒：",
			modelCardTitle: "目标检验模型",
			modelCardTagFollow: "跟随当前模型",
			modelCardTagCustom: "专用模型",
			modelCardTagUnavailable: "模型不可用",
			modelCardDescFollow: "默认使用当前会话模型，也可指定专用模型。校验模型只会收到当前目标的文字记录。",
			modelCardDescCustom: "下方所选模型将收到当前目标的用户消息、助手文字回复和历史校验结果。",
			modelSelectLabel: "检验模型",
			modelFollowOption: "跟随当前会话模型（默认）",
			modelEffortLabel: "推理强度",
			modelEffortDefault: "自动选择",
			modelEffortDefaultWith: (name) => `自动选择（${name}）`,
			modelEffortLoading: "正在读取该模型支持的推理强度…",
			modelUnavailableOption: (provider, model) => `${provider} / ${model}（当前不可用）`,
			modelUnavailableWarn: (provider, model) => `当前所选模型 ${provider} / ${model} 未在已启用供应商列表中，检验时可能失败。请切换模型或先启用对应供应商。`,
			modelEffortUnsupportedOption: (effort) => `${effort}（当前模型未声明）`,
			modelResetButton: "跟随当前模型",
			modelRefreshButton: "刷新",
			modelRetryButton: "重试",
			modelLoading: "正在加载可用模型列表…",
			modelEmpty: "暂无可用模型，请先在上方配置至少一个模型提供商。",
			modelPartialProviders: (names) => `部分供应商模型列表暂不可用：${names}`,
			modelSaving: "正在保存…",
			modelSaved: "已保存",
			modelLoadError: "无法读取目标检验模型配置",
			modelSaveError: "保存目标检验模型配置失败",
			verifyIteration: (count) => `第 ${count} 次迭代`,
			verifyRetry: (n) => `（第 ${n} 次重试）`,
			verifyChecking: "目标校验中",
			verifyComplete: "目标已完成，任务结束",
			verifyIncomplete: "目标未完成，任务继续",
			verifyBlocked: "目标已阻塞",
			verifyCancelled: "目标校验已中断",
			verifyFailed: "目标校验失败",
			verifyRunningDetail: "正在根据当前对话与工具证据校验目标完成情况…",
			verifyReasonLabel: "校验说明",
			verifyHandoffLabel: "续轮提示词",
			verifyNextActionLabel: "下一步行动",
			verifyModelLabel: "检验模型",
			verifyDurationLabel: "耗时",
			panelTitle: "目标状态",
			panelDurationLabel: "持续时间",
			panelRoundsLabel: "轮数",
			panelDurationHint: "自目标创建以来的时间（含暂停时间）",
			panelChartTitle: "每轮请求数",
			panelTimeTitle: "每轮耗时",
			panelAutoRounds: "自动轮数",
			panelTimeMax: (value) => `最长 ${value}`,
			panelTimePoint: (round, value) => `第 ${round} 轮耗时 ${value}`,
			panelChartEmpty: "暂无轮次数据",
			panelChartMax: (count) => `最高 ${count} 次`,
			panelChartAria: (rounds, maxRequests) => `每轮请求数折线图：共 ${rounds} 轮，单轮最多 ${maxRequests} 次请求`,
			panelChartPoint: (round, requests) => `第 ${round} 轮：${requests} 次请求`
		};
		const LABELS_EN = {
			waitingBadge: "Waiting for auto-wakeup",
			verifyingBadge: "Verifying goal",
			popoverTitle: (count) => `Waiting for automatic wake-up (${count})`,
			verifyingTitle: "Verifying goal state",
			verifyingBody: "No wake-up tasks remain; the post-turn verifier is checking whether the goal is complete, blocked, or needs another round.",
			kindSubagent: "Subagent",
			kindJobBash: "Command",
			kindJobWorkflow: "Workflow",
			kindJobTerminal: "Terminal",
			kindJobOther: "Job",
			kindSchedule: "Schedule",
			statusRunning: "Running",
			statusStopping: "Stopping",
			statusActive: "Scheduled",
			nextTrigger: "Next run: ",
			modelCardTitle: "Goal verification model",
			modelCardTagFollow: "Follow session",
			modelCardTagCustom: "Dedicated",
			modelCardTagUnavailable: "Unavailable",
			modelCardDescFollow: "Use the session model or choose a dedicated model. Verification uses a text-only record of the current goal.",
			modelCardDescCustom: "The selected model receives user messages, assistant text and prior reviews for the current goal.",
			modelSelectLabel: "Verification model",
			modelFollowOption: "Follow current session model (default)",
			modelEffortLabel: "Reasoning effort",
			modelEffortDefault: "Automatic",
			modelEffortDefaultWith: (name) => `Automatic (${name})`,
			modelEffortLoading: "Loading supported reasoning efforts…",
			modelUnavailableOption: (provider, model) => `${provider} / ${model} (unavailable)`,
			modelUnavailableWarn: (provider, model) => `The selected model ${provider} / ${model} is not in the currently enabled providers. Switch models or enable its provider above.`,
			modelEffortUnsupportedOption: (effort) => `${effort} (not advertised)`,
			modelResetButton: "Use session model",
			modelRefreshButton: "Refresh",
			modelRetryButton: "Retry",
			modelLoading: "Loading available models…",
			modelEmpty: "No configured models are available yet. Add a provider above first.",
			modelPartialProviders: (names) => `Model lists unavailable for: ${names}`,
			modelSaving: "Saving…",
			modelSaved: "Saved",
			modelLoadError: "Failed to load goal verification model settings",
			modelSaveError: "Failed to save goal verification model settings",
			verifyIteration: (count) => `Iteration ${count}`,
			verifyRetry: (n) => ` (retry ${n})`,
			verifyChecking: "Verifying goal",
			verifyComplete: "Goal complete, ending task",
			verifyIncomplete: "Goal incomplete, continuing",
			verifyBlocked: "Goal blocked",
			verifyCancelled: "Goal verification interrupted",
			verifyFailed: "Goal verification failed",
			verifyRunningDetail: "Evaluating goal completion against the conversation and tool evidence…",
			verifyReasonLabel: "Reason",
			verifyHandoffLabel: "Continuation prompt",
			verifyNextActionLabel: "Next action",
			verifyModelLabel: "Model",
			verifyDurationLabel: "Duration",
			panelTitle: "Goal status",
			panelDurationLabel: "Duration",
			panelRoundsLabel: "Rounds",
			panelDurationHint: "Time since goal creation, including pauses",
			panelChartTitle: "Requests per round",
			panelTimeTitle: "Time per round",
			panelAutoRounds: "Automatic rounds",
			panelTimeMax: (value) => `Longest ${value}`,
			panelTimePoint: (round, value) => `Round ${round} took ${value}`,
			panelChartEmpty: "No rounds yet",
			panelChartMax: (count) => `Max ${count}`,
			panelChartAria: (rounds, maxRequests) => `Line chart of requests per round: ${rounds} rounds, at most ${maxRequests} requests in one round`,
			panelChartPoint: (round, requests) => `Round ${round}: ${requests} ${requests === 1 ? "request" : "requests"}`
		};
		function readActiveLabels() {
			const lang = typeof document !== "undefined" && document.documentElement?.lang || typeof navigator !== "undefined" && navigator.language || "";
			return String(lang).toLowerCase().startsWith("zh") ? LABELS_ZH : LABELS_EN;
		}
		function useActiveLabels() {
			const [labels, setLabels] = useState(() => readActiveLabels());
			useEffect(() => {
				if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
				const update = () => setLabels(readActiveLabels());
				const observer = new MutationObserver(update);
				observer.observe(document.documentElement, {
					attributes: true,
					attributeFilter: ["lang"]
				});
				return () => observer.disconnect();
			}, []);
			return labels;
		}
		function resolveApiUrl(path) {
			if (typeof document === "undefined") return path;
			try {
				return new URL(path.replace(/^\//, ""), document.baseURI).href;
			} catch {
				return path;
			}
		}
		const STYLE_TAG_ID = "dsh-goal-verifier-styles";
		const STYLE_CSS = [
			"[data-goal-verifier-slot] { display: inline-flex; align-items: center; flex: none; margin-right: 2px; }",
			".dgv-badge { display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 9px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.12)); background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.06)); color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.78)); font-size: 12px; line-height: 18px; font-weight: 500; white-space: nowrap; cursor: default; user-select: none; transition: background 120ms ease, color 120ms ease, border-color 120ms ease; }",
			".dgv-badge:hover, .dgv-badge:focus-visible { background: var(--dsw-alias-interactive-bg-active, rgba(255,255,255,0.11)); color: var(--dsw-alias-label-primary, #fff); border-color: var(--dsw-alias-border-l2, rgba(255,255,255,0.22)); outline: none; }",
			".dgv-dot { width: 6px; height: 6px; border-radius: 999px; flex: none; background: var(--dsw-alias-state-warning-primary, #f59e0b); animation: dgv-pulse 1.8s ease-in-out infinite; }",
			".dgv-dot-verifying { background: var(--dsw-alias-brand-primary, #4d6bfe); }",
			"@keyframes dgv-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.42; transform: scale(0.82); } }",
			".dgv-popover { position: fixed; z-index: 9999; width: min(380px, calc(100vw - 24px)); max-height: min(320px, calc(100vh - 32px)); overflow-y: auto; box-sizing: border-box; padding: 10px 12px; border-radius: var(--dsw-radius-md, 12px); border: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.12)); background: var(--dsw-specific-menu, rgba(28, 30, 38, 0.96)); backdrop-filter: var(--dsw-menu-backdrop-filter, blur(18px)); -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter, blur(18px)); box-shadow: var(--dsw-elevation-panel, 0 8px 28px rgba(0,0,0,0.32)); color: var(--dsw-alias-label-primary, #f3f4f6); font-size: 12px; line-height: 18px; }",
			".dgv-popover-title { font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-primary, #f3f4f6); margin-bottom: 8px; }",
			".dgv-popover-body { font-size: 12px; color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.75)); }",
			".dgv-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }",
			".dgv-item { display: flex; flex-direction: column; gap: 2px; padding: 6px 8px; border-radius: 8px; background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.05)); }",
			".dgv-item-head { display: flex; align-items: center; gap: 6px; min-width: 0; }",
			".dgv-tag { flex: none; padding: 0 6px; height: 18px; line-height: 18px; border-radius: 999px; font-size: 11px; font-weight: 500; background: var(--dsw-alias-interactive-bg-active, rgba(255,255,255,0.1)); color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.82)); }",
			".dgv-item-title { flex: 1; min-width: 0; font-weight: 500; color: var(--dsw-alias-label-primary, #f3f4f6); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
			".dgv-item-meta { font-size: 11px; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
			".dgv-settings-card { box-sizing: border-box; width: 100%; border: 0.5px solid var(--dsw-alias-settings-card-stroke, rgba(255,255,255,0.12)); background: var(--dsw-alias-settings-card-fill, rgba(255,255,255,0.03)); border-radius: var(--dsw-radius-xl, 12px); padding: 14px 16px; display: flex; flex-direction: column; gap: 14px; color: var(--dsw-alias-label-primary, #f3f4f6); }",
			".dgv-settings-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }",
			".dgv-settings-identity { display: inline-flex; align-items: center; gap: 8px; min-width: 0; }",
			".dgv-settings-title { margin: 0; font-size: 14px; line-height: 22px; font-weight: 500; color: var(--dsw-alias-label-primary, #f3f4f6); }",
			".dgv-settings-tag { display: inline-flex; align-items: center; gap: 5px; flex: none; padding: 1px 7px; border: 0.5px solid var(--dsw-alias-border-l3, rgba(255,255,255,0.16)); border-radius: var(--dsw-radius-xs, 6px); font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72)); }",
			".dgv-settings-status-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }",
			".dgv-settings-status-dot-ok { background: var(--dsw-alias-state-success-primary, #22c55e); }",
			".dgv-settings-status-dot-warn { background: var(--dsw-alias-state-warn-label, #f59e0b); }",
			".dgv-settings-actions { display: inline-flex; align-items: center; gap: 6px; margin-left: auto; }",
			".dgv-settings-btn { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; height: 28px; padding: 0 10px; border-radius: var(--dsw-radius-md, 8px); border: 0.5px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.16)); background: transparent; color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.82)); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; transition: background 120ms ease, color 120ms ease, border-color 120ms ease; }",
			".dgv-settings-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08)); color: var(--dsw-alias-label-primary, #fff); border-color: var(--dsw-alias-border-l3, rgba(255,255,255,0.24)); }",
			".dgv-settings-btn:disabled { opacity: 0.45; cursor: not-allowed; }",
			".dgv-settings-desc { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); }",
			".dgv-settings-fields { display: flex; flex-direction: column; gap: 12px; }",
			".dgv-settings-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }",
			".dgv-settings-label { font-size: 12px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.78)); }",
			".dgv-settings-select { box-sizing: border-box; width: 100%; min-height: 36px; padding: 7px 10px; border-radius: var(--dsw-radius-md, 8px); border: 0.5px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.14)); background: var(--dsw-alias-bg-module-platform, rgba(255,255,255,0.05)); color: var(--dsw-alias-label-primary, #f3f4f6); font: inherit; font-size: 13px; line-height: 20px; cursor: pointer; outline: none; transition: border-color 120ms ease, background 120ms ease; }",
			".dgv-settings-select:hover:not(:disabled) { border-color: var(--dsw-alias-border-l3, rgba(255,255,255,0.24)); }",
			".dgv-settings-select:focus-visible { border-color: var(--dsw-alias-brand-primary, #4d6bfe); }",
			".dgv-settings-select:disabled { opacity: 0.55; cursor: not-allowed; }",
			".dgv-settings-meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; min-height: 18px; }",
			".dgv-settings-note { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); }",
			".dgv-settings-warn { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-warn-label, #f59e0b); }",
			".dgv-settings-saved { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-success-primary, #22c55e); }",
			".dgv-settings-error { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-error-primary, #ef4444); display: flex; align-items: center; gap: 8px; }",
			".dgv-turn-dividers { order: 99; display: flex; flex-direction: column; gap: 8px; width: 100%; min-width: 0; margin-top: -2px; }",
			".dgv-divider-item { display: flex; flex-direction: column; width: 100%; min-width: 0; }",
			".dgv-divider-row { display: flex; align-items: center; gap: 12px; width: 100%; min-width: 0; padding: 4px 0; border: none; background: transparent; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.55)); font: inherit; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta, 0px)); text-align: center; }",
			".dgv-divider-btn { cursor: pointer; border-radius: var(--dsw-radius-sm, 6px); transition: color 120ms ease; }",
			".dgv-divider-btn:hover, .dgv-divider-btn:focus-visible { color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.82)); outline: none; }",
			".dgv-divider-btn:hover .dgv-divider-label-static, .dgv-divider-btn:focus-visible .dgv-divider-label-static { text-decoration: underline; text-underline-offset: 4px; }",
			".dgv-divider-line { flex: 1 1 0; min-width: 24px; border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.14)); }",
			".dgv-divider-caption { flex: 0 1 auto; display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-width: 0; max-width: 85%; }",
			".dgv-divider-icon { flex: none; width: calc(14px + var(--dsh-content-font-delta, 0px)); height: calc(14px + var(--dsh-content-font-delta, 0px)); color: currentColor; }",
			".dgv-divider-chevron { flex: none; width: 12px; height: 12px; opacity: 0.55; transition: transform 140ms ease, opacity 120ms ease; }",
			".dgv-divider-btn:hover .dgv-divider-chevron, .dgv-divider-btn:focus-visible .dgv-divider-chevron, .dgv-divider-chevron-open { opacity: 0.9; }",
			".dgv-divider-chevron-open { transform: rotate(90deg); }",
			".dgv-divider-label-static { min-width: 0; overflow-wrap: anywhere; }",
			".dgv-divider-label-running { display: inline-block; min-width: 0; overflow-wrap: anywhere; font-weight: 500; color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.78)); background: linear-gradient(90deg, var(--dsw-alias-label-primary, #f3f4f6) 0%, var(--dsw-alias-label-primary, #f3f4f6) 34%, color-mix(in srgb, var(--dsw-alias-label-primary, #f3f4f6) 24%, transparent) 50%, var(--dsw-alias-label-primary, #f3f4f6) 66%, var(--dsw-alias-label-primary, #f3f4f6) 100%); background-size: 300% 100%; background-clip: text; -webkit-background-clip: text; -webkit-text-fill-color: transparent; animation: dgv-gradient-flow 3.2s linear infinite; will-change: background-position; }",
			"@keyframes dgv-gradient-flow { 0% { background-position: 100% 0; } 55% { background-position: 0% 0; } 100% { background-position: 0% 0; } }",
			"@media (prefers-reduced-motion: reduce) { .dgv-divider-label-running { animation: none; background: none; -webkit-text-fill-color: currentColor; } }",
			".dgv-divider-panel { margin: 4px auto 2px; width: 100%; max-width: 600px; box-sizing: border-box; padding: 10px 12px; border-radius: var(--dsw-radius-md, 10px); border: 0.5px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.1)); background: var(--dsw-alias-settings-card-fill, rgba(255,255,255,0.03)); color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.78)); font-size: 12px; line-height: 18px; display: flex; flex-direction: column; gap: 6px; text-align: left; }",
			".dgv-divider-panel-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.56)); }",
			".dgv-divider-panel-kv { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }",
			".dgv-divider-panel-section { display: flex; flex-direction: column; gap: 2px; }",
			".dgv-divider-panel-heading { font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); }",
			".dgv-divider-panel-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--dsw-alias-label-primary, #f3f4f6); }",
			"[data-goal-verifier-handoff] .dgv-divider-panel-text { max-height: min(40vh, 360px); overflow-y: auto; user-select: text; }",
			".dgv-divider-panel-note { margin: 0; color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72)); }",
			".dgv-goal-panel { display: flex; flex-direction: column; gap: 8px; min-width: 0; padding: 0 6px 2px; color: var(--dsw-alias-label-primary, #f3f4f6); }",
			".dgv-goal-panel-summary { display: flex; flex-direction: column; min-width: 0; }",
			".dgv-goal-panel-row { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; min-width: 0; min-height: 28px; padding: 4px 0; box-sizing: border-box; }",
			".dgv-goal-panel-row + .dgv-goal-panel-row { border-top: 0.5px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.1)); }",
			".dgv-goal-panel-label { flex: none; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); }",
			".dgv-goal-panel-value { min-width: 0; font-size: 13px; line-height: 20px; font-weight: 500; color: var(--dsw-alias-label-primary, #f3f4f6); font-variant-numeric: tabular-nums; text-align: right; overflow-wrap: anywhere; }",
			".dgv-goal-panel-limit { font-weight: 400; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); }",
			".dgv-goal-panel-chart { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding-top: 8px; border-top: 0.5px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.1)); }",
			".dgv-goal-panel-chart-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; }",
			".dgv-goal-metrics { display: flex; padding: 2px; gap: 2px; background: var(--dsw-alias-settings-card-fill, rgba(128,128,128,0.1)); border-radius: 8px; }",
			".dgv-goal-metrics button { font: inherit; font-size: 12px; line-height: 18px; padding: 4px 7px; cursor: pointer; border: 0; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); }",
			".dgv-goal-metrics button[aria-pressed=true] { background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.15)); box-shadow: 0 1px 3px rgba(0,0,0,0.12); color: var(--dsw-alias-label-primary); font-weight: 600; }",
			".dgv-goal-metrics button:focus-visible { outline: 2px solid currentColor; }",
			".dgv-goal-panel-chart-max { flex: none; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); font-variant-numeric: tabular-nums; }",
			".dgv-goal-chart-svg { display: block; width: 100%; height: auto; overflow: visible; color: var(--dsw-alias-brand-primary, #4d6bfe); }",
			".dgv-goal-chart-grid { stroke: var(--dsw-alias-border-l1, rgba(255,255,255,0.1)); stroke-width: 0.75; }",
			".dgv-goal-chart-grid-mid { stroke-dasharray: 2 3; }",
			".dgv-goal-chart-axis-label { fill: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); font-size: 10px; font-variant-numeric: tabular-nums; user-select: none; }",
			".dgv-goal-chart-area { fill: currentColor; opacity: 0.08; }",
			".dgv-goal-chart-line { fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }",
			".dgv-goal-chart-dot { fill: var(--dsw-alias-bg-layer-1, #ffffff); stroke: currentColor; stroke-width: 1.5; }",
			".dgv-goal-chart-dot-latest { fill: currentColor; stroke: none; }",
			".dgv-goal-chart-empty { display: flex; align-items: center; justify-content: center; min-height: 72px; margin: 0; box-sizing: border-box; padding: 8px; border: 0.5px dashed var(--dsw-alias-border-l1, rgba(255,255,255,0.12)); border-radius: var(--dsw-radius-sm, 6px); font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); }"
		].join("\n");
		let styleRefCount = 0;
		function acquireStyles() {
			if (typeof document === "undefined") return () => {};
			styleRefCount += 1;
			if (document.getElementById(STYLE_TAG_ID) === null) {
				const el = document.createElement("style");
				el.id = STYLE_TAG_ID;
				el.textContent = STYLE_CSS;
				document.head.appendChild(el);
			}
			return () => {
				styleRefCount = Math.max(0, styleRefCount - 1);
				if (styleRefCount === 0) document.getElementById(STYLE_TAG_ID)?.remove();
			};
		}
		/** Encode one provider/model pair into a stable select option value. */
		function encodeModelKey(provider, model) {
			return JSON.stringify([provider, model]);
		}
		/** Decode an option value back into provider/model, or null for follow-session. */
		function decodeModelKey(key) {
			if (!key) return null;
			try {
				const parsed = JSON.parse(key);
				if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === "string" && typeof parsed[1] === "string" && parsed[0].length > 0 && parsed[1].length > 0) return {
					provider: parsed[0],
					model: parsed[1]
				};
			} catch {}
			return null;
		}
		/** Whether a custom provider/model route exists in the currently advertised catalog. */
		function isModelInCatalog(providers, provider, model) {
			if (!provider || !model) return false;
			const found = providers.find((p) => p.id === provider);
			if (found === void 0) return false;
			return found.models.some((m) => m.id === model);
		}
		/** Kind badge text for one waiting wakeup source. */
		function kindLabelFor(item, labels) {
			if (item.kind === "subagent") return labels.kindSubagent;
			if (item.kind === "schedule") return labels.kindSchedule;
			if (item.jobKind === "workflow") return labels.kindJobWorkflow;
			if (item.jobKind === "terminal") return labels.kindJobTerminal;
			if (item.jobKind === "bash" || item.jobKind === "pwsh") return labels.kindJobBash;
			return labels.kindJobOther;
		}
		/** Secondary metadata text for one waiting wakeup source. */
		function metaLineFor(item, labels) {
			if (item.kind === "schedule") {
				const when = item.scheduledAtLocal || item.scheduledAt || item.detail || "";
				return when ? `${labels.nextTrigger}${when}` : labels.statusActive;
			}
			const statusText = item.status === "stopping" ? labels.statusStopping : labels.statusRunning;
			if (item.kind === "subagent") return item.detail ? `${item.detail} · ${statusText}` : statusText;
			return item.id ? `${item.id} · ${statusText}` : statusText;
		}
		/**
		* Locate the GoalBar view-mode row and its right-aligned action container within
		* the same dock stack as our anchor element. Returns null while hidden or editing.
		*/
		function findGoalBarActionInsertionPoint(anchor) {
			if (anchor === null) return null;
			let container = anchor.parentElement;
			let goalBarRoot = null;
			for (let depth = 0; depth < 4 && container !== null; depth += 1) {
				goalBarRoot = container.querySelector("[data-goal-bar]");
				if (goalBarRoot !== null) break;
				container = container.parentElement;
			}
			if (goalBarRoot === null) return null;
			if (goalBarRoot.querySelector("textarea, input, [contenteditable=\"true\"]") !== null) return null;
			const bar = goalBarRoot.firstElementChild;
			if (bar === null) return null;
			const actions = bar.lastElementChild;
			if (actions === null || actions.tagName !== "DIV") return null;
			if (actions.querySelectorAll("button").length < 2) return null;
			return {
				bar,
				actions
			};
		}
		/** Compute viewport-clamped fixed coordinates and max-height for the hover popover. */
		function computePopoverPosition(rect) {
			const width = Math.min(380, window.innerWidth - 24);
			const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
			const spaceAbove = Math.max(0, rect.top - 16);
			const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - 16);
			if (spaceAbove >= 160 || spaceAbove >= spaceBelow) return {
				left: `${Math.round(left)}px`,
				bottom: `${Math.round(window.innerHeight - rect.top + 8)}px`,
				maxHeight: `${Math.round(Math.min(320, Math.max(96, spaceAbove)))}px`
			};
			return {
				left: `${Math.round(left)}px`,
				top: `${Math.round(rect.bottom + 8)}px`,
				maxHeight: `${Math.round(Math.min(320, Math.max(96, spaceBelow)))}px`
			};
		}
		function WaitStatusBadge({ snapshot, labels }) {
			const badgeRef = useRef(null);
			const closeTimerRef = useRef(null);
			const [open, setOpen] = useState(false);
			const [popoverStyle, setPopoverStyle] = useState({});
			const clearCloseTimer = useCallback(() => {
				if (closeTimerRef.current !== null) {
					clearTimeout(closeTimerRef.current);
					closeTimerRef.current = null;
				}
			}, []);
			const openPopover = useCallback(() => {
				clearCloseTimer();
				const el = badgeRef.current;
				if (el !== null) setPopoverStyle(computePopoverPosition(el.getBoundingClientRect()));
				setOpen(true);
			}, [clearCloseTimer]);
			const scheduleClose = useCallback(() => {
				clearCloseTimer();
				closeTimerRef.current = setTimeout(() => {
					closeTimerRef.current = null;
					setOpen(false);
				}, 120);
			}, [clearCloseTimer]);
			useEffect(() => () => clearCloseTimer(), [clearCloseTimer]);
			const isWaiting = snapshot.phase === "waiting" && snapshot.items.length > 0;
			const isVerifying = snapshot.phase === "verifying";
			if (!snapshot.goalActive || !isWaiting && !isVerifying) return null;
			const badgeLabel = isWaiting ? labels.waitingBadge : labels.verifyingBadge;
			const popover = open && typeof document !== "undefined" ? (0, react_dom.createPortal)(/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "dgv-popover",
				role: "tooltip",
				"data-goal-verifier-popover": true,
				style: popoverStyle,
				onMouseEnter: openPopover,
				onMouseLeave: scheduleClose,
				children: isWaiting ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "dgv-popover-title",
					children: labels.popoverTitle(snapshot.items.length)
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
					className: "dgv-list",
					children: snapshot.items.map((item) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", {
						className: "dgv-item",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dgv-item-head",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dgv-tag",
								children: kindLabelFor(item, labels)
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dgv-item-title",
								title: item.title,
								children: item.title
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "dgv-item-meta",
							children: metaLineFor(item, labels)
						})]
					}, `${item.kind}:${item.id}`))
				})] }) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "dgv-popover-title",
					children: labels.verifyingTitle
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "dgv-popover-body",
					children: labels.verifyingBody
				})] })
			}), document.body) : null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
				ref: badgeRef,
				className: "dgv-badge",
				tabIndex: 0,
				"data-goal-verifier-badge": snapshot.phase,
				"aria-label": badgeLabel,
				onMouseEnter: openPopover,
				onMouseLeave: scheduleClose,
				onFocus: openPopover,
				onBlur: scheduleClose,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					className: isVerifying ? "dgv-dot dgv-dot-verifying" : "dgv-dot",
					"aria-hidden": "true"
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: badgeLabel })]
			}), popover] });
		}
		const sessionStatusRegistry = /* @__PURE__ */ new Map();
		const EMPTY_VERIFICATIONS = [];
		function notifySessionEntry(entry) {
			for (const listener of [...entry.listeners]) try {
				listener();
			} catch {}
		}
		function getSessionStatusSnapshot(sessionId) {
			if (!sessionId) return null;
			return sessionStatusRegistry.get(sessionId)?.snapshot ?? null;
		}
		/**
		* Reference-counted per-session SSE/status subscription shared by GoalBar and
		* every TurnTailNodeView divider in the same session (one EventSource per session).
		*/
		function subscribeSessionStatus(sessionId, listener) {
			let entry = sessionStatusRegistry.get(sessionId);
			if (entry === void 0) {
				const abort = typeof AbortController !== "undefined" ? new AbortController() : null;
				entry = {
					snapshot: null,
					receivedSse: false,
					listeners: /* @__PURE__ */ new Set(),
					source: null,
					abort,
					refCount: 0
				};
				sessionStatusRegistry.set(sessionId, entry);
				const statusUrl = resolveApiUrl(`/api/goal-verifier/status?session=${encodeURIComponent(sessionId)}`);
				const eventsUrl = resolveApiUrl(`/api/goal-verifier/events?session=${encodeURIComponent(sessionId)}`);
				if (typeof fetch === "function") fetch(statusUrl, abort ? { signal: abort.signal } : void 0).then((res) => res.ok ? res.json() : null).then((data) => {
					if (data === null || entry === void 0 || entry.refCount === 0 || entry.receivedSse) return;
					entry.snapshot = data;
					notifySessionEntry(entry);
				}).catch(() => {});
				if (typeof EventSource !== "undefined") {
					const source = new EventSource(eventsUrl);
					entry.source = source;
					source.onmessage = (event) => {
						if (entry === void 0 || entry.refCount === 0) return;
						try {
							const parsed = JSON.parse(event.data);
							entry.receivedSse = true;
							entry.snapshot = parsed;
							notifySessionEntry(entry);
						} catch {}
					};
				}
			}
			entry.refCount += 1;
			entry.listeners.add(listener);
			let released = false;
			return () => {
				if (released) return;
				released = true;
				const current = sessionStatusRegistry.get(sessionId);
				if (current === void 0) return;
				current.listeners.delete(listener);
				current.refCount = Math.max(0, current.refCount - 1);
				if (current.refCount === 0) {
					current.abort?.abort();
					current.source?.close();
					sessionStatusRegistry.delete(sessionId);
				}
			};
		}
		function useSessionStatus(sessionId) {
			const [snapshot, setSnapshot] = useState(() => getSessionStatusSnapshot(sessionId));
			useEffect(() => {
				if (!sessionId) {
					setSnapshot(null);
					return;
				}
				setSnapshot(getSessionStatusSnapshot(sessionId));
				return subscribeSessionStatus(sessionId, () => {
					setSnapshot(getSessionStatusSnapshot(sessionId));
				});
			}, [sessionId]);
			return snapshot;
		}
		function sameTurnVerifications(left, right) {
			if (left === right) return true;
			if (left.length !== right.length) return false;
			for (let i = 0; i < left.length; i += 1) {
				const a = left[i];
				const b = right[i];
				if (a === void 0 || b === void 0) return false;
				if (a.id !== b.id || a.outcome !== b.outcome || a.iteration !== b.iteration || a.retryCount !== b.retryCount || a.turn !== b.turn || a.provider !== b.provider || a.model !== b.model || a.reasoningEffort !== b.reasoningEffort || a.reason !== b.reason || a.compacting !== b.compacting || JSON.stringify(a.compactions) !== JSON.stringify(b.compactions) || a.handoffRows?.trigger !== b.handoffRows?.trigger || a.handoffRows?.checkpoint !== b.handoffRows?.checkpoint || a.completionCheckpoint !== b.completionCheckpoint || a.continuationPrompt !== b.continuationPrompt || a.nextAction !== b.nextAction || a.startedAt !== b.startedAt || a.finishedAt !== b.finishedAt) return false;
			}
			return true;
		}
		function selectTurnVerifications(snapshot, turnNumber) {
			if (snapshot === null || turnNumber === void 0 || turnNumber <= 0) return EMPTY_VERIFICATIONS;
			const list = snapshot.verifications;
			if (!Array.isArray(list) || list.length === 0) return EMPTY_VERIFICATIONS;
			const matched = list.filter((record) => record.turn === turnNumber || record.compactions?.some((item) => item.turn === turnNumber));
			return matched.length === 0 ? EMPTY_VERIFICATIONS : matched;
		}
		function useTurnVerifications(sessionId, turnNumber) {
			const [records, setRecords] = useState(() => selectTurnVerifications(getSessionStatusSnapshot(sessionId), turnNumber));
			const latestRef = useRef(records);
			latestRef.current = records;
			useEffect(() => {
				if (!sessionId || turnNumber === void 0 || turnNumber <= 0) {
					if (latestRef.current.length > 0) setRecords(EMPTY_VERIFICATIONS);
					return;
				}
				const sync = () => {
					const next = selectTurnVerifications(getSessionStatusSnapshot(sessionId), turnNumber);
					if (!sameTurnVerifications(latestRef.current, next)) setRecords(next);
				};
				sync();
				return subscribeSessionStatus(sessionId, sync);
			}, [sessionId, turnNumber]);
			return records;
		}
		/** Localized status caption for one verification divider outcome. */
		function outcomeLabelFor(outcome, labels) {
			switch (outcome) {
				case "running": return labels.verifyChecking;
				case "complete": return labels.verifyComplete;
				case "incomplete": return labels.verifyIncomplete;
				case "blocked": return labels.verifyBlocked;
				case "cancelled": return labels.verifyCancelled;
				case "failed": return labels.verifyFailed;
			}
		}
		/** Format resolved verifier route as "provider / model" (with optional effort suffix). */
		function formatVerificationRoute(record) {
			const base = record.provider && record.model ? `${record.provider} / ${record.model}` : record.model || record.provider || "";
			if (!base) return "";
			return record.reasoningEffort ? `${base} (${record.reasoningEffort})` : base;
		}
		/** Format settled verification elapsed duration cleanly (e.g. "3.4s", "1m 12s"). */
		function formatVerificationDuration(startedAt, finishedAt) {
			if (finishedAt === void 0 || finishedAt < startedAt) return "";
			const ms = finishedAt - startedAt;
			if (ms < 100) return "<0.1s";
			if (ms < 6e4) return `${(ms / 1e3).toFixed(1)}s`;
			const totalSeconds = Math.round(ms / 1e3);
			const minutes = Math.floor(totalSeconds / 60);
			const seconds = totalSeconds % 60;
			return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
		}
		function finiteNumber(value) {
			return typeof value === "number" && Number.isFinite(value) ? value : void 0;
		}
		function nonNegativeInteger(value) {
			return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : void 0;
		}
		function positiveInteger(value) {
			return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : void 0;
		}
		/** Validate the goal projection before showing durable counts in the panel. */
		function normalizeGoalProjection(projection) {
			const raw = projection?.goal;
			if (raw === void 0 || raw === null) return null;
			if (typeof raw.id !== "string" || raw.id.length === 0) return null;
			const createdAt = finiteNumber(projection?.createdAt);
			const roundsStarted = nonNegativeInteger(projection?.roundsStarted);
			const maxGoalRounds = positiveInteger(raw.maxGoalRounds);
			if (createdAt === void 0 || roundsStarted === void 0 || maxGoalRounds === void 0) return null;
			const rawUpdatedAt = finiteNumber(projection?.updatedAt);
			const updatedAt = rawUpdatedAt !== void 0 && rawUpdatedAt >= createdAt ? rawUpdatedAt : createdAt;
			return {
				id: raw.id,
				phase: typeof raw.phase === "string" ? raw.phase : "active",
				createdAt,
				updatedAt,
				roundsStarted,
				maxGoalRounds
			};
		}
		/** Human-readable elapsed time for the goal card (e.g. "<1s", "42s", "2m 7s", "1h 3m"). */
		function formatGoalDuration(ms) {
			if (!Number.isFinite(ms) || ms < 0) return "0s";
			const totalSeconds = Math.floor(ms / 1e3);
			if (totalSeconds < 1) return "<1s";
			if (totalSeconds < 60) return `${totalSeconds}s`;
			const totalMinutes = Math.floor(totalSeconds / 60);
			const seconds = totalSeconds % 60;
			if (totalMinutes < 60) return seconds === 0 ? `${totalMinutes}m` : `${totalMinutes}m ${seconds}s`;
			const hours = Math.floor(totalMinutes / 60);
			const minutes = totalMinutes % 60;
			return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
		}
		/** Completed goals stop at their completion timestamp; every other phase follows the live clock. */
		function goalDurationMs(goal, now) {
			const end = goal.phase === "complete" ? goal.updatedAt : Math.max(goal.createdAt, Number.isFinite(now) ? now : goal.createdAt);
			return Math.max(0, end - goal.createdAt);
		}
		const EMPTY_GOAL_ROUNDS = [];
		function normalizeGoalRounds(rounds) {
			if (!Array.isArray(rounds) || rounds.length === 0) return EMPTY_GOAL_ROUNDS;
			let changed = false;
			const valid = [];
			for (const point of rounds) {
				const round = positiveInteger(point?.round);
				const requests = nonNegativeInteger(point?.requests);
				if (round === void 0 || requests === void 0) {
					changed = true;
					continue;
				}
				if (round !== point.round || requests !== point.requests) changed = true;
				valid.push({
					...point,
					round,
					requests
				});
			}
			if (!changed) return rounds;
			return valid.sort((a, b) => a.round - b.round);
		}
		/** Build the chart path, points, ticks and baseline for the current round counts. */
		function buildGoalChart(rounds, metric, now, width = 280, height = 116) {
			const points = normalizeGoalRounds(rounds).flatMap((point) => {
				if (metric === "requests") return [{
					round: point.round,
					value: point.requests
				}];
				if (point.startedAt === void 0) return [];
				return [{
					round: point.round,
					value: Math.max(0, (point.endedAt ?? now) - point.startedAt)
				}];
			});
			const left = metric === "time" ? 58 : 30;
			const right = 10;
			const top = 10;
			const bottom = 22;
			const plotWidth = Math.max(1, width - left - right);
			const plotHeight = Math.max(1, height - top - bottom);
			const baseline = top + plotHeight;
			const maxValue = points.length === 0 ? 0 : Math.max(...points.map((point) => point.value));
			const scaleMax = Math.max(1, maxValue);
			const plotted = points.map((point, index) => ({
				round: point.round,
				value: point.value,
				x: points.length === 1 ? left + plotWidth / 2 : left + plotWidth * index / (points.length - 1),
				y: baseline - point.value / scaleMax * plotHeight
			}));
			const linePath = plotted.map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(" ");
			const first = plotted[0];
			const last = plotted[plotted.length - 1];
			const areaPath = plotted.length > 1 && first !== void 0 && last !== void 0 ? `${linePath} L${last.x.toFixed(1)} ${baseline.toFixed(1)} L${first.x.toFixed(1)} ${baseline.toFixed(1)} Z` : "";
			const yTicks = [];
			if (maxValue === 0) yTicks.push({
				value: 0,
				y: baseline,
				mid: false
			});
			else {
				yTicks.push({
					value: maxValue,
					y: top,
					mid: false
				});
				const mid = Math.ceil(maxValue / 2);
				if (mid > 0 && mid < maxValue && (metric === "requests" || mid >= 1e3)) yTicks.push({
					value: mid,
					y: baseline - mid / scaleMax * plotHeight,
					mid: true
				});
				yTicks.push({
					value: 0,
					y: baseline,
					mid: false
				});
			}
			const tickIndexes = /* @__PURE__ */ new Set();
			if (plotted.length <= 6) for (let index = 0; index < plotted.length; index += 1) tickIndexes.add(index);
			else {
				for (let step = 0; step < 5; step += 1) tickIndexes.add(Math.round(step * (plotted.length - 1) / 4));
				tickIndexes.add(0);
				tickIndexes.add(plotted.length - 1);
			}
			return {
				width,
				height,
				left,
				right,
				baseline,
				points: plotted,
				linePath,
				areaPath,
				yTicks,
				xTicks: [...tickIndexes].sort((a, b) => a - b).flatMap((index) => {
					const point = plotted[index];
					return point === void 0 ? [] : [{
						round: point.round,
						x: point.x
					}];
				}),
				maxValue
			};
		}
		function GoalRoundChart({ geometry, labels, time }) {
			const describe = (point) => time ? labels.panelTimePoint(point.round, formatGoalDuration(point.value)) : labels.panelChartPoint(point.round, point.value);
			const pointCount = geometry.points.length;
			if (pointCount === 0) return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
				className: "dgv-goal-chart-empty",
				children: labels.panelChartEmpty
			});
			const lastIndex = pointCount - 1;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
				className: "dgv-goal-chart-svg",
				viewBox: `0 0 ${geometry.width} ${geometry.height}`,
				preserveAspectRatio: "xMidYMid meet",
				role: "img",
				"aria-label": time ? geometry.points.map(describe).join(", ") : labels.panelChartAria(pointCount, geometry.maxValue),
				"data-goal-verifier-chart": true,
				children: [
					geometry.yTicks.map((tick) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("g", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("line", {
						className: tick.mid ? "dgv-goal-chart-grid dgv-goal-chart-grid-mid" : "dgv-goal-chart-grid",
						x1: geometry.left,
						x2: geometry.width - geometry.right,
						y1: tick.y,
						y2: tick.y
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("text", {
						className: "dgv-goal-chart-axis-label",
						x: geometry.left - 5,
						y: tick.y,
						textAnchor: "end",
						dominantBaseline: "middle",
						children: time ? tick.value === 0 ? "0s" : formatGoalDuration(tick.value) : tick.value
					})] }, `y:${tick.value}:${tick.mid ? "m" : "e"}`)),
					geometry.areaPath !== "" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
						className: "dgv-goal-chart-area",
						d: geometry.areaPath
					}) : null,
					pointCount === 1 && geometry.points[0] ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("rect", {
						x: geometry.points[0].x - 12,
						y: geometry.points[0].y,
						width: 24,
						height: geometry.baseline - geometry.points[0].y,
						rx: 4,
						fill: "currentColor",
						opacity: .3,
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("title", { children: describe(geometry.points[0]) })
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
						className: "dgv-goal-chart-line",
						d: geometry.linePath
					}),
					geometry.points.map((point, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
						className: index === lastIndex ? "dgv-goal-chart-dot dgv-goal-chart-dot-latest" : "dgv-goal-chart-dot",
						cx: point.x,
						cy: point.y,
						r: index === lastIndex ? 2.8 : 2,
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("title", { children: describe(point) })
					}, `${point.round}:${index}`)),
					geometry.xTicks.map((tick, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("text", {
						className: "dgv-goal-chart-axis-label",
						x: tick.x,
						y: geometry.height - 4,
						textAnchor: "middle",
						children: tick.round
					}, `x:${tick.round}:${index}`))
				]
			});
		}
		/** Pure presentational goal-status section body for the official Session Panel. */
		function GoalStatusPanelView({ labels, goal, rounds, initialWork, now }) {
			react.useLayoutEffect(acquireStyles, []);
			const [metric, setMetric] = useState("requests");
			const time = metric === "time";
			const geometry = buildGoalChart(rounds, metric, now);
			const duration = formatGoalDuration(goalDurationMs(goal, now));
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dgv-goal-panel",
				"data-goal-verifier-panel": true,
				"data-goal-phase": goal.phase,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "dgv-goal-panel-summary",
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dgv-goal-panel-row",
						"data-goal-verifier-metric": "duration",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "dgv-goal-panel-label",
							children: labels.panelDurationLabel
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "dgv-goal-panel-value",
							title: labels.panelDurationHint,
							children: duration
						})]
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dgv-goal-panel-row",
						"data-goal-verifier-metric": "rounds",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "dgv-goal-panel-label",
							children: initialWork ? labels.panelAutoRounds : labels.panelRoundsLabel
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
							className: "dgv-goal-panel-value",
							children: [goal.roundsStarted, /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dgv-goal-panel-limit",
								children: ` / ${goal.maxGoalRounds}`
							})]
						})]
					})]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "dgv-goal-panel-chart",
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dgv-goal-panel-chart-head",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dgv-goal-metrics",
							role: "group",
							"aria-label": labels.panelTitle,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								"aria-pressed": !time,
								onClick: () => setMetric("requests"),
								children: labels.panelChartTitle
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								"aria-pressed": time,
								onClick: () => setMetric("time"),
								children: labels.panelTimeTitle
							})]
						}), geometry.points.length > 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "dgv-goal-panel-chart-max",
							children: time ? labels.panelTimeMax(formatGoalDuration(geometry.maxValue)) : labels.panelChartMax(geometry.maxValue)
						})]
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(GoalRoundChart, {
						geometry,
						labels,
						time
					})]
				})]
			});
		}
		/** Session Panel section: live goal duration, round count, and per-round metrics. */
		function GoalStatusPanelSection({ useProjection }) {
			const labels = useActiveLabels();
			const goalProjection = useProjection ? useProjection("goal") : void 0;
			const requestsProjection = useProjection ? useProjection("goalRoundRequests") : void 0;
			const goal = goalProjection?.goal?.phase === "complete" || requestsProjection?.goalId === null ? null : normalizeGoalProjection(goalProjection);
			const [now, setNow] = useState(() => Date.now());
			const goalId = goal?.id;
			useEffect(() => {
				if (goalId === void 0) return;
				setNow(Date.now());
				const timer = setInterval(() => setNow(Date.now()), 1e3);
				return () => clearInterval(timer);
			}, [goalId]);
			if (goal === null) return null;
			const rounds = requestsProjection?.goalId === goal.id ? requestsProjection.rounds : EMPTY_GOAL_ROUNDS;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(GoalStatusPanelView, {
				labels,
				goal,
				rounds,
				now,
				initialWork: requestsProjection?.goalId === goal.id && requestsProjection.initialWork
			});
		}
		function GoalMarkerIcon() {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
				className: "dgv-divider-icon",
				viewBox: "0 0 24 24",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: "1.8",
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": "true",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M12 13V2l8 4-8 4" }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M20.561 10.222a9 9 0 1 1-12.55-5.29" }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M8.002 9.997a5 5 0 1 0 8.9 2.02" })
				]
			});
		}
		function ChevronIcon({ open }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
				className: open ? "dgv-divider-chevron dgv-divider-chevron-open" : "dgv-divider-chevron",
				viewBox: "0 0 24 24",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: "2",
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": "true",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "m9 18 6-6-6-6" })
			});
		}
		/**
		* Pure ZCode-style centered hairline divider for one post-turn goal verification
		* record, with shimmer text while running and click-to-expand details.
		*/
		function GoalVerificationDividerItem({ record, labels, defaultExpanded = false }) {
			const [expanded, setExpanded] = useState(defaultExpanded);
			const running = record.outcome === "running";
			const iterationText = labels.verifyIteration(record.iteration);
			const statusText = outcomeLabelFor(record.outcome, labels) + (record.retryCount ? labels.verifyRetry(record.retryCount) : "");
			const routeText = formatVerificationRoute(record);
			const durationText = formatVerificationDuration(record.startedAt, record.finishedAt);
			const hasDetails = running || Boolean(record.reason || record.continuationPrompt || record.nextAction || routeText || durationText);
			const inner = /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
				/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					className: "dgv-divider-line",
					"aria-hidden": "true"
				}),
				/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
					className: "dgv-divider-caption",
					children: [
						running ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(GoalMarkerIcon, {}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
							className: running ? "dgv-divider-label-running" : "dgv-divider-label-static",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: iterationText }),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									"aria-hidden": "true",
									children: " · "
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: statusText })
							]
						}),
						hasDetails ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ChevronIcon, { open: expanded }) : null
					]
				}),
				/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					className: "dgv-divider-line",
					"aria-hidden": "true"
				})
			] });
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dgv-divider-item",
				"data-goal-verifier-divider": record.id,
				"data-goal-verifier-outcome": record.outcome,
				"data-goal-verifier-iteration": record.iteration,
				children: [hasDetails ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					className: "dgv-divider-row dgv-divider-btn",
					"aria-expanded": expanded,
					onClick: () => setExpanded((prev) => !prev),
					children: inner
				}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "dgv-divider-row",
					role: "separator",
					"aria-label": `${iterationText} · ${statusText}`,
					children: inner
				}), expanded && hasDetails ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "dgv-divider-panel",
					"data-goal-verifier-divider-panel": true,
					children: [
						routeText || durationText ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dgv-divider-panel-meta",
							children: [routeText ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
								className: "dgv-divider-panel-kv",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [labels.verifyModelLabel, ":"] }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: routeText })]
							}) : null, durationText ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
								className: "dgv-divider-panel-kv",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [labels.verifyDurationLabel, ":"] }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: durationText })]
							}) : null]
						}) : null,
						running ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: "dgv-divider-panel-note",
							children: labels.verifyRunningDetail
						}) : null,
						record.reason ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dgv-divider-panel-section",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dgv-divider-panel-heading",
								children: labels.verifyReasonLabel
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: "dgv-divider-panel-text",
								children: record.reason
							})]
						}) : null,
						record.outcome === "incomplete" && record.continuationPrompt && !record.handoffRows ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dgv-divider-panel-section",
							"data-goal-verifier-handoff": true,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dgv-divider-panel-heading",
								children: labels.verifyHandoffLabel
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: "dgv-divider-panel-text",
								children: record.continuationPrompt
							})]
						}) : record.outcome === "incomplete" && record.nextAction ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dgv-divider-panel-section",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dgv-divider-panel-heading",
								children: labels.verifyNextActionLabel
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: "dgv-divider-panel-text",
								children: record.nextAction
							})]
						}) : null
					]
				}) : null]
			});
		}
		/** Use DSH's own progress and completed rows. The private summary has no
		* session event, so load it on click using its actual review and turn. */
		function NativeSummary({ ctx, sessionId, t, turn, record }) {
			const Native = ctx.slots.entries?.("conversation.chat.node").find((entry) => entry.options.key === "compaction" && !entry.options.priority)?.component;
			const sidebar = ctx.get?.("sidebarRight");
			const openCompaction = useCallback(async (_seq, signal) => {
				if (!sidebar) return null;
				const query = new URLSearchParams({
					session: sessionId,
					record: record.id,
					turn: String(turn)
				});
				const response = await fetch(resolveApiUrl("/api/goal-verifier/summary?" + query), { signal });
				if (!response.ok) return t("message.compaction.readFailed");
				const { text } = await response.json();
				if (typeof text !== "string" || !text) return t("message.compaction.notFound");
				if (!signal.aborted) sidebar.openContent("compaction-summary", { summaryMarkdown: text }, { key: JSON.stringify([
					"goal-summary",
					sessionId,
					record.id,
					turn
				]) });
				return null;
			}, [
				sidebar,
				sessionId,
				record.id,
				turn,
				t
			]);
			if (!Native) return null;
			const summary = record.compactions?.find((item) => item.turn === turn);
			const data = summary ? {
				kind: "compaction",
				seq: -turn,
				summaryEventSeq: -turn,
				shadowedItemCount: summary.items ?? null,
				shadowedTokenCount: summary.tokens ?? null
			} : {
				kind: "compaction-progress",
				seq: -turn,
				status: "running"
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				"data-goal-compaction": true,
				"data-goal-input-tokens": summary?.inputTokens,
				"data-goal-output-tokens": summary?.outputTokens,
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Native, {
					sessionId,
					node: { data },
					t,
					openCompaction,
					useCompactionPreview: () => Boolean(sidebar)
				})
			});
		}
		const forkTargetChanged = "goal-fork-target-changed";
		function ForkTarget({ checkpoint }) {
			const ref = useRef(null);
			react.useLayoutEffect(() => {
				const flow = ref.current?.closest("[data-chat-flow]");
				const notify = () => {
					flow?.dispatchEvent(new Event(forkTargetChanged));
				};
				notify();
				return () => {
					queueMicrotask(notify);
				};
			}, [checkpoint]);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				ref,
				style: { display: "contents" },
				"data-goal-fork-target": checkpoint
			});
		}
		function PositionedFork({ node, children }) {
			const marker = useRef(null);
			const [target, setTarget] = useState(null);
			const { seq, summarySeq } = node.data;
			react.useLayoutEffect(() => {
				const flow = marker.current?.closest("[data-chat-flow]");
				if (!flow || !Number.isSafeInteger(seq) || summarySeq !== seq - 2) {
					setTarget(null);
					return;
				}
				const sync = () => setTarget(flow.querySelector(`[data-goal-fork-target="${seq - 1}"]`));
				sync();
				flow.addEventListener(forkTargetChanged, sync);
				return () => flow.removeEventListener(forkTargetChanged, sync);
			}, [seq, summarySeq]);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				hidden: true,
				ref: marker
			}), target ? (0, react_dom.createPortal)(children, target) : children] });
		}
		/** Pure presentational wrapper rendering all verification dividers anchored to one Turn. */
		function GoalVerificationTurnList({ turn, records, labels, defaultExpanded = false, compaction }) {
			if (records.length === 0) return null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dgv-turn-dividers",
				"data-goal-verifier-turn": turn,
				children: [
					compaction,
					compaction && records.map((record) => {
						if (record.turn !== turn || !record.compactions?.some((item) => item.turn === turn)) return null;
						const checkpoint = record.outcome === "complete" ? record.completionCheckpoint : record.outcome === "incomplete" && record.continuationPrompt ? record.handoffRows?.checkpoint : void 0;
						return checkpoint === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ForkTarget, { checkpoint }, record.id);
					}),
					records.filter((record) => record.turn === turn && !record.compacting).map((record) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(GoalVerificationDividerItem, {
						record,
						labels,
						defaultExpanded
					}, record.id))
				]
			});
		}
		/** Session-scoped conversation.chat.turnTail entry rendering post-turn verification dividers. */
		function GoalVerifierTurnDivider({ sessionId, turn, ctx, t }) {
			const turnNumber = typeof turn?.turn === "number" && Number.isSafeInteger(turn.turn) && turn.turn > 0 ? turn.turn : void 0;
			const records = useTurnVerifications(sessionId, turnNumber);
			const labels = useActiveLabels();
			const hasRecords = records.length > 0;
			useEffect(() => {
				if (!hasRecords) return;
				return acquireStyles();
			}, [hasRecords]);
			if (!hasRecords || turnNumber === void 0) return null;
			const record = records.find((item) => item.compactions?.some((summary) => summary.turn === turnNumber)) ?? records.find((item) => item.compacting);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(GoalVerificationTurnList, {
				turn: turnNumber,
				records,
				labels,
				compaction: record && sessionId && /* @__PURE__ */ (0, react_jsx_runtime.jsx)(NativeSummary, {
					ctx,
					sessionId,
					t,
					turn: turnNumber,
					record
				})
			});
		}
		/** Session-scoped dock controller: subscribes to Host SSE and portals badge into GoalBar. */
		function GoalVerifierDockObserver({ sessionId, useProjection }) {
			const anchorRef = useRef(null);
			const labels = useActiveLabels();
			const snapshot = useSessionStatus(sessionId);
			const [portalTarget, setPortalTarget] = useState(null);
			const projection = useProjection ? useProjection("goal") : void 0;
			const projectedActive = projection?.goal?.phase === "active";
			const shouldShow = snapshot !== null && snapshot.goalActive && (projectedActive || projection === void 0) && (snapshot.phase === "waiting" && snapshot.items.length > 0 || snapshot.phase === "verifying");
			useEffect(() => {
				if (!shouldShow || typeof document === "undefined") {
					setPortalTarget(null);
					return;
				}
				const releaseStyles = acquireStyles();
				const hostEl = document.createElement("span");
				hostEl.setAttribute("data-goal-verifier-slot", "true");
				const syncPlacement = () => {
					const target = findGoalBarActionInsertionPoint(anchorRef.current);
					if (target === null) {
						if (hostEl.parentElement !== null) hostEl.remove();
						setPortalTarget(null);
						return;
					}
					if (hostEl.parentElement !== target.bar || hostEl.nextSibling !== target.actions) target.bar.insertBefore(hostEl, target.actions);
					setPortalTarget(hostEl);
				};
				syncPlacement();
				const observeRoot = anchorRef.current?.parentElement?.parentElement ?? anchorRef.current?.parentElement ?? document.body;
				const observer = typeof MutationObserver !== "undefined" ? new MutationObserver(syncPlacement) : null;
				observer?.observe(observeRoot, {
					childList: true,
					subtree: true
				});
				return () => {
					observer?.disconnect();
					hostEl.remove();
					setPortalTarget(null);
					releaseStyles();
				};
			}, [shouldShow]);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				ref: anchorRef,
				"data-goal-verifier-anchor": true,
				style: { display: "none" }
			}), shouldShow && portalTarget !== null && snapshot !== null ? (0, react_dom.createPortal)(/* @__PURE__ */ (0, react_jsx_runtime.jsx)(WaitStatusBadge, {
				snapshot,
				labels
			}), portalTarget) : null] });
		}
		/** Pure presentational card for Settings -> Models footer (also unit-testable in SSR). */
		function GoalVerifierModelCardView({ labels, loading, saving, savedNotice, error, selection, providers, efforts, loadingEfforts, onSelectModelKey, onSelectEffort, onResetFollow, onRefresh }) {
			const isCustom = selection.mode === "custom" && selection.provider.length > 0 && selection.model.length > 0;
			const selectedKey = isCustom ? encodeModelKey(selection.provider, selection.model) : "";
			const routeAvailable = !isCustom || isModelInCatalog(providers, selection.provider, selection.model);
			const providersWithModels = providers.filter((p) => p.models.length > 0);
			const failedProviders = providers.filter((p) => typeof p.error === "string" && p.error.length > 0);
			const effortOptions = efforts?.efforts ?? [];
			const defaultEffortLabel = efforts?.defaultEffort ? effortOptions.find((e) => e.id === efforts.defaultEffort)?.name ?? efforts.defaultEffort : "";
			const selectedEffortKnown = selection.reasoningEffort.length === 0 || effortOptions.some((e) => e.id === selection.reasoningEffort);
			const showEffortField = isCustom && (loadingEfforts || effortOptions.length > 0 || selection.reasoningEffort.length > 0);
			const modelSelectId = "dgv-verifier-model-select";
			const effortSelectId = "dgv-verifier-effort-select";
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "dgv-settings-card",
				"data-goal-verifier-model-card": true,
				"aria-busy": loading || saving,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dgv-settings-head",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dgv-settings-identity",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
								className: "dgv-settings-title",
								children: labels.modelCardTitle
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
								className: "dgv-settings-tag",
								"data-goal-verifier-model-mode": selection.mode,
								children: [isCustom ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: routeAvailable ? "dgv-settings-status-dot dgv-settings-status-dot-ok" : "dgv-settings-status-dot dgv-settings-status-dot-warn",
									"aria-hidden": "true"
								}) : null, /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: !isCustom ? labels.modelCardTagFollow : routeAvailable ? labels.modelCardTagCustom : labels.modelCardTagUnavailable })]
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dgv-settings-actions",
							children: [isCustom ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dgv-settings-btn",
								disabled: loading || saving,
								onClick: onResetFollow,
								children: labels.modelResetButton
							}) : null, /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dgv-settings-btn",
								disabled: loading || saving,
								onClick: onRefresh,
								children: labels.modelRefreshButton
							})]
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "dgv-settings-desc",
						children: isCustom ? labels.modelCardDescCustom : labels.modelCardDescFollow
					}),
					loading && providers.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "dgv-settings-note",
						role: "status",
						children: labels.modelLoading
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dgv-settings-fields",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dgv-settings-field",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
								htmlFor: modelSelectId,
								className: "dgv-settings-label",
								children: labels.modelSelectLabel
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
								id: modelSelectId,
								className: "dgv-settings-select",
								value: selectedKey,
								disabled: loading || saving,
								onChange: (event) => onSelectModelKey(event.target.value),
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
										value: "",
										children: labels.modelFollowOption
									}),
									isCustom && !routeAvailable ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
										value: selectedKey,
										disabled: true,
										children: labels.modelUnavailableOption(selection.provider, selection.model)
									}) : null,
									providersWithModels.map((provider) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("optgroup", {
										label: provider.name,
										children: provider.models.map((model) => {
											const key = encodeModelKey(provider.id, model.id);
											return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
												value: key,
												children: `${provider.name} / ${model.name || model.id}`
											}, key);
										})
									}, provider.id))
								]
							})]
						}), showEffortField ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dgv-settings-field",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
								htmlFor: effortSelectId,
								className: "dgv-settings-label",
								children: labels.modelEffortLabel
							}), loadingEfforts && effortOptions.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: "dgv-settings-note",
								role: "status",
								children: labels.modelEffortLoading
							}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
								id: effortSelectId,
								className: "dgv-settings-select",
								value: selection.reasoningEffort,
								disabled: loading || saving || loadingEfforts,
								onChange: (event) => onSelectEffort(event.target.value),
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
										value: "",
										children: defaultEffortLabel ? labels.modelEffortDefaultWith(defaultEffortLabel) : labels.modelEffortDefault
									}),
									!selectedEffortKnown ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
										value: selection.reasoningEffort,
										disabled: true,
										children: labels.modelEffortUnsupportedOption(selection.reasoningEffort)
									}) : null,
									effortOptions.map((opt) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
										value: opt.id,
										children: opt.name || opt.id
									}, opt.id))
								]
							})]
						}) : null]
					}),
					!loading && providersWithModels.length === 0 && failedProviders.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "dgv-settings-note",
						children: labels.modelEmpty
					}) : null,
					isCustom && !loading && !routeAvailable ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "dgv-settings-warn",
						role: "status",
						children: labels.modelUnavailableWarn(selection.provider, selection.model)
					}) : null,
					failedProviders.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "dgv-settings-note",
						children: labels.modelPartialProviders(failedProviders.map((p) => p.name).join("、"))
					}) : null,
					error || saving || savedNotice ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dgv-settings-meta",
						children: error ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dgv-settings-error",
							role: "alert",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: error }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dgv-settings-btn",
								onClick: onRefresh,
								children: labels.modelRetryButton
							})]
						}) : saving ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: "dgv-settings-note",
							role: "status",
							children: labels.modelSaving
						}) : savedNotice ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: "dgv-settings-saved",
							role: "status",
							children: labels.modelSaved
						}) : null
					}) : null
				]
			});
		}
		const DEFAULT_SELECTION = {
			mode: "follow-session",
			provider: "",
			model: "",
			reasoningEffort: "",
			source: "default"
		};
		function createGoalVerifierModelCard(remoteBus) {
			return function GoalVerifierModelCard() {
				const labels = useActiveLabels();
				const [loading, setLoading] = useState(true);
				const [saving, setSaving] = useState(false);
				const [savedNotice, setSavedNotice] = useState(false);
				const [error, setError] = useState("");
				const [selection, setSelection] = useState(DEFAULT_SELECTION);
				const [providers, setProviders] = useState([]);
				const [efforts, setEfforts] = useState(null);
				const [loadingEfforts, setLoadingEfforts] = useState(false);
				const [reloadTick, setReloadTick] = useState(0);
				const saveSeqRef = useRef(0);
				const confirmedSelectionRef = useRef(DEFAULT_SELECTION);
				const confirmedEffortsRef = useRef(null);
				const savedTimerRef = useRef(null);
				const effortAbortRef = useRef(null);
				const mountedRef = useRef(true);
				useEffect(() => {
					mountedRef.current = true;
					const releaseStyles = acquireStyles();
					return () => {
						mountedRef.current = false;
						if (savedTimerRef.current !== null) clearTimeout(savedTimerRef.current);
						effortAbortRef.current?.abort();
						releaseStyles();
					};
				}, []);
				useEffect(() => {
					if (typeof remoteBus?.$on !== "function") return;
					const trigger = () => setReloadTick((v) => v + 1);
					const offs = [
						remoteBus.$on("llm/adapters-updated", trigger),
						remoteBus.$on("llm/models-updated", trigger),
						remoteBus.$on("settings/document-updated", trigger)
					];
					return () => {
						for (const off of offs) off?.();
					};
				}, []);
				useEffect(() => {
					const controller = new AbortController();
					setLoading(true);
					setError("");
					fetch(resolveApiUrl("/api/goal-verifier/model-config"), { signal: controller.signal }).then(async (res) => {
						if (!res.ok) throw new Error(`HTTP ${res.status}`);
						return await res.json();
					}).then((data) => {
						if (controller.signal.aborted || !mountedRef.current) return;
						confirmedSelectionRef.current = data.config;
						confirmedEffortsRef.current = data.selectedEfforts;
						setSelection(data.config);
						setProviders(data.providers);
						setEfforts(data.selectedEfforts);
						setLoading(false);
					}).catch((err) => {
						if (controller.signal.aborted || !mountedRef.current) return;
						const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
						setError(`${labels.modelLoadError}${detail}`);
						setLoading(false);
					});
					return () => controller.abort();
				}, [reloadTick, labels.modelLoadError]);
				const flashSaved = useCallback(() => {
					if (savedTimerRef.current !== null) clearTimeout(savedTimerRef.current);
					setSavedNotice(true);
					savedTimerRef.current = setTimeout(() => {
						savedTimerRef.current = null;
						if (mountedRef.current) setSavedNotice(false);
					}, 2200);
				}, []);
				const persistSelection = useCallback((next) => {
					const seq = ++saveSeqRef.current;
					effortAbortRef.current?.abort();
					setError("");
					setSavedNotice(false);
					setSaving(true);
					setSelection({
						...next,
						source: "stored"
					});
					if (next.mode === "follow-session") {
						setEfforts(null);
						setLoadingEfforts(false);
					} else setLoadingEfforts(true);
					fetch(resolveApiUrl("/api/goal-verifier/model-config"), {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(next)
					}).then(async (res) => {
						if (!res.ok) throw new Error(`HTTP ${res.status}`);
						return await res.json();
					}).then((data) => {
						if (!mountedRef.current || saveSeqRef.current !== seq) return;
						confirmedSelectionRef.current = data.config;
						confirmedEffortsRef.current = data.selectedEfforts;
						setSelection(data.config);
						setEfforts(data.selectedEfforts);
						setLoadingEfforts(false);
						setSaving(false);
						flashSaved();
					}).catch((err) => {
						if (!mountedRef.current || saveSeqRef.current !== seq) return;
						const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
						setSelection(confirmedSelectionRef.current);
						setEfforts(confirmedEffortsRef.current);
						setError(`${labels.modelSaveError}${detail}`);
						setLoadingEfforts(false);
						setSaving(false);
					});
				}, [flashSaved, labels.modelSaveError]);
				const handleSelectModelKey = useCallback((key) => {
					const decoded = decodeModelKey(key);
					if (decoded === null) {
						persistSelection({
							mode: "follow-session",
							provider: "",
							model: "",
							reasoningEffort: ""
						});
						return;
					}
					persistSelection({
						mode: "custom",
						provider: decoded.provider,
						model: decoded.model,
						reasoningEffort: ""
					});
				}, [persistSelection]);
				const handleSelectEffort = useCallback((effort) => {
					if (selection.mode !== "custom" || !selection.provider || !selection.model) return;
					persistSelection({
						mode: "custom",
						provider: selection.provider,
						model: selection.model,
						reasoningEffort: effort
					});
				}, [
					persistSelection,
					selection.mode,
					selection.model,
					selection.provider
				]);
				const handleResetFollow = useCallback(() => {
					persistSelection({
						mode: "follow-session",
						provider: "",
						model: "",
						reasoningEffort: ""
					});
				}, [persistSelection]);
				const handleRefresh = useCallback(() => {
					setReloadTick((v) => v + 1);
				}, []);
				return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(GoalVerifierModelCardView, {
					labels,
					loading,
					saving,
					savedNotice,
					error,
					selection,
					providers,
					efforts,
					loadingEfforts,
					onSelectModelKey: handleSelectModelKey,
					onSelectEffort: handleSelectEffort,
					onResetFollow: handleResetFollow,
					onRefresh: handleRefresh
				});
			};
		}
		function handoffForRow(records, key, data) {
			if (!Number.isSafeInteger(data.seq)) return;
			if (key === "compaction") return records?.find((record) => record.outcome === "complete" ? record.completionCheckpoint === data.seq : record.outcome === "incomplete" && record.continuationPrompt && record.handoffRows?.checkpoint === data.seq);
			return records?.find((record) => record.outcome === "incomplete" && record.continuationPrompt && record.handoffRows?.trigger === data.seq && data.source?.kind === "goal" && data.source.goalId === record.goalId && data.source.revision === record.revision);
		}
		function isGoalSetupRow(key, data) {
			if (key === "command") return data.name === "goal" && data.outcome?.kind === "success" && data.outcome.text?.startsWith("Goal created\nStatus: ") === true;
			if (key === "context") return data.source?.kind === "goal-objective" && data.source.revision === 1;
			return key === "turn-trigger" && data.source?.kind === "goal" && data.source.round === 1 && data.content?.length === 1 && data.content[0]?.type === "text" && data.content[0].text === "<goal_execution>\nBegin the active goal. Use get_goal if the objective is missing or incomplete.\n</goal_execution>";
		}
		function installGoalGrouping(events) {
			const restore = /* @__PURE__ */ new Map();
			function sync() {
				const entries = events.entries();
				for (const [entry, undo] of restore) {
					if (entries.includes(entry)) continue;
					undo();
					restore.delete(entry);
				}
				for (const entry of entries) {
					if (entry.target !== "chat" || restore.has(entry)) continue;
					if (entry.kind !== "goal-command-input" && entry.kind !== "command") continue;
					const original = entry.buildViewNode;
					if (!original || Object.isFrozen(entry)) continue;
					const build = function(context) {
						const node = original.call(this, context);
						if (node?.kind === "command-input" && entry.kind === "goal-command-input") return node.groupTree ? node : {
							...node,
							groupTree: "input"
						};
						if (node?.kind !== "command" || node.data.name !== "goal") return node;
						if (isGoalSetupRow("command", node.data)) return {
							...node,
							visibility: "hidden"
						};
						return node.groupTree ? node : {
							...node,
							groupTree: "turn"
						};
					};
					entry.buildViewNode = build;
					restore.set(entry, () => {
						if (entry.buildViewNode === build) entry.buildViewNode = original;
					});
				}
			}
			const unsubscribe = events.subscribe(sync);
			sync();
			return () => {
				unsubscribe();
				for (const undo of restore.values()) undo();
				restore.clear();
			};
		}
		function registerGoalRows(slots) {
			const name = "conversation.chat.node";
			if (!slots.entries || !slots.subscribe) return;
			for (const key of [
				"turn-trigger",
				"compaction",
				"context",
				"fork-after-compaction"
			]) slots.inject(name, () => {
				let native;
				let remove;
				function sync() {
					const entry = slots.entries(name).find((item) => item.options.key === key && !item.options.priority);
					if (native === entry) return;
					native = entry;
					remove?.();
					remove = void 0;
					if (!entry) return;
					const Native = entry.component;
					const spec = {
						name,
						key,
						priority: -10,
						locale: entry.locale,
						inject: entry.inject
					};
					if (key === "fork-after-compaction") {
						remove = slots.register(spec, (props) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(PositionedFork, {
							node: props.node,
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Native, { ...props })
						}));
						return;
					}
					if (key === "context") {
						remove = slots.register(spec, (props) => isGoalSetupRow(key, props.node.data) ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Native, { ...props }));
						return;
					}
					remove = slots.register(spec, function GoalRow(props) {
						const { sessionId, node, t } = props;
						const subscribe = useCallback((notify) => subscribeSessionStatus(sessionId, notify), [sessionId]);
						const record = react.useSyncExternalStore(subscribe, () => handoffForRow(getSessionStatusSnapshot(sessionId)?.verifications, key, node.data), () => void 0);
						const labels = useActiveLabels();
						if (key === "compaction" && record) return null;
						if (!record?.continuationPrompt) return isGoalSetupRow(key, node.data) ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Native, { ...props });
						const data = {
							...node.data,
							content: [{
								type: "text",
								text: record.continuationPrompt
							}]
						};
						return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Native, {
							...props,
							node: {
								...node,
								data
							},
							t: (id, ...args) => id === "message.trigger.explanation" ? labels.verifyHandoffLabel : t(id, ...args)
						});
					});
				}
				const unsubscribe = slots.subscribe(name, sync);
				sync();
				return () => {
					unsubscribe();
					remove?.();
				};
			});
		}
		const inject = ["slots", "uiConversation"];
		function apply(ctx) {
			ctx.effect?.(() => installGoalGrouping(ctx.uiConversation.events), "goal command grouping");
			registerGoalRows(ctx.slots);
			ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({
				name: "conversation.input.dock",
				id: "goal-verifier-status",
				order: 11
			}, GoalVerifierDockObserver));
			ctx.slots.inject("conversation.chat.turnTail", () => ctx.slots.register({
				name: "conversation.chat.turnTail",
				id: "goal-verifier-turn-divider",
				locale: "chat",
				order: 99
			}, (props) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(GoalVerifierTurnDivider, {
				...props,
				ctx
			})));
			const remoteBus = ctx.get?.("remote");
			const GoalVerifierModelCard = createGoalVerifierModelCard(remoteBus);
			ctx.slots.inject("settings.models.footer", () => ctx.slots.register({
				name: "settings.models.footer",
				id: "goal-verifier-model",
				order: 10
			}, GoalVerifierModelCard));
			ctx.slots.inject("conversation.session.panel.section", () => ctx.slots.register({
				name: "conversation.session.panel.section",
				id: "goal-verifier-goal-status",
				order: 20,
				label: () => readActiveLabels().panelTitle
			}, GoalStatusPanelSection));
		}
		exports.GoalStatusPanelSection = GoalStatusPanelSection;
		exports.GoalStatusPanelView = GoalStatusPanelView;
		exports.GoalVerificationDividerItem = GoalVerificationDividerItem;
		exports.GoalVerificationTurnList = GoalVerificationTurnList;
		exports.GoalVerifierDockObserver = GoalVerifierDockObserver;
		exports.GoalVerifierModelCardView = GoalVerifierModelCardView;
		exports.GoalVerifierTurnDivider = GoalVerifierTurnDivider;
		exports.LABELS_EN = LABELS_EN;
		exports.LABELS_ZH = LABELS_ZH;
		exports.WaitStatusBadge = WaitStatusBadge;
		exports.apply = apply;
		exports.buildGoalChart = buildGoalChart;
		exports.decodeModelKey = decodeModelKey;
		exports.encodeModelKey = encodeModelKey;
		exports.findGoalBarActionInsertionPoint = findGoalBarActionInsertionPoint;
		exports.formatGoalDuration = formatGoalDuration;
		exports.formatVerificationDuration = formatVerificationDuration;
		exports.formatVerificationRoute = formatVerificationRoute;
		exports.goalDurationMs = goalDurationMs;
		exports.handoffForRow = handoffForRow;
		exports.inject = inject;
		exports.isGoalSetupRow = isGoalSetupRow;
		exports.isModelInCatalog = isModelInCatalog;
		exports.kindLabelFor = kindLabelFor;
		exports.metaLineFor = metaLineFor;
		exports.normalizeGoalProjection = normalizeGoalProjection;
		exports.outcomeLabelFor = outcomeLabelFor;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map