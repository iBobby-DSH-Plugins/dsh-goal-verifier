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
		// src/client/preset-contract.ts
		const primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		// src/errors.ts
		function errorDetails(error) {
			if (error === null || typeof error !== "object" && typeof error !== "function") return {};
			const value = error;
			return {
				...typeof value.message === "string" ? { message: value.message } : {},
				...typeof value.code === "string" ? { code: value.code } : {}
			};
		}
		// src/client/development-goals.ts
		const { useEffect: useEffect$1, useRef: useRef$1, useState: useState$1 } = react;
		const { Menu, IconChevronDownOutlineRegular, IconGoalOutlineRegular } = primitives;
		const API = {
			state: (sessionId) => "/api/goal-verifier/state?session=" + encodeURIComponent(sessionId),
			goal: "/api/goal-verifier/goal",
			project: "/api/goal-verifier/project",
			prompts: "/api/goal-verifier/prompts",
			prompt: "/api/goal-verifier/prompt"
		};
		function resolveApiUrl$1(path) {
			if (typeof document === "undefined") return path;
			try {
				return new URL(path.replace(/^\//, ""), document.baseURI).href;
			} catch {
				return path;
			}
		}
		async function fetchJson(url, init) {
			const response = await fetch(resolveApiUrl$1(url), init);
			let body = null;
			try {
				body = await response.json();
			} catch {}
			if (!response.ok) {
				const error = new Error(body && body.error || "HTTP " + response.status);
				error.status = response.status;
				throw error;
			}
			return body;
		}
		function loadState(sessionId) {
			return fetchJson(API.state(sessionId));
		}
		function post(path, sessionId, value) {
			return fetchJson(path, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					session: sessionId,
					value
				})
			});
		}
		function listPrompts() {
			return fetchJson(API.prompts);
		}
		function postPrompts(body, keepalive) {
			const payload = JSON.stringify(body);
			let bytes = payload.length;
			try {
				bytes = new TextEncoder().encode(payload).length;
			} catch {}
			return fetchJson(API.prompt, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: payload,
				keepalive: keepalive === true && bytes < 61440
			});
		}
		const LABELS_ZH$1 = {
			goal: "系统提示词预设",
			none: "无预设",
			noneDesc: "不向系统提示词叠加目标文本",
			session: "本会话",
			project: "项目默认",
			globalTier: "全局默认",
			inherit: "(继承)",
			unselect: "未选择",
			setStar: "设为项目默认",
			clearStar: "取消项目默认",
			starHint: "☆ = 项目默认,不影响本会话",
			manageTitle: "系统提示词管理",
			manageIntro: "管理叠加到系统提示词上的预设。内置预设只读；自定义预设自动保存。",
			builtinGroup: "内置预设",
			customGroup: "自定义预设",
			builtinBadge: "内置 · 只读",
			customBadge: "自定义",
			draftBadge: "草稿",
			untitled: "未命名",
			add: "新增系统提示词",
			newTitle: "新的系统提示词",
			emptySelection: "从左侧选择一个预设，或新增一个。",
			noCustom: "还没有自定义预设。",
			titleLabel: "标题",
			titlePlaceholder: "例如：数据管道审查",
			descriptionLabel: "描述",
			descriptionPlaceholder: "一行说明，显示在预设选择器里",
			promptLabel: "系统提示词",
			promptPlaceholder: "输入要叠加到系统提示词中的完整文本…",
			draftHint: "标题和系统提示词都填写后，才会出现在会话的预设选择器中。",
			saved: "已保存",
			saving: "保存中…",
			dirty: "未保存",
			saveFailed: "保存失败",
			loading: "加载中…",
			loadFailed: "加载系统提示词失败。",
			retry: "重试",
			deletePreset: "删除预设",
			deleteConfirm: "确认删除这个预设？",
			deleteYes: "确认删除",
			cancel: "取消",
			deleteNotice: "预设已删除。已经使用它的会话会保留当前系统提示词，直到你为会话选择新的预设。",
			deletedSuffix: "（已删除）"
		};
		const LABELS_EN$1 = {
			goal: "System-prompt preset",
			none: "None",
			noneDesc: "Layer no goal text onto the system prompt",
			session: "session",
			project: "project default",
			globalTier: "global default",
			inherit: "(inherited)",
			unselect: "unselected",
			setStar: "Set as project default",
			clearStar: "Clear project default",
			starHint: "☆ = project default; does not change this session",
			manageTitle: "System prompt management",
			manageIntro: "Manage the presets layered onto the system prompt. Built-in presets are read-only; custom presets save automatically.",
			builtinGroup: "Built-in presets",
			customGroup: "Custom presets",
			builtinBadge: "Built-in · read-only",
			customBadge: "Custom",
			draftBadge: "Draft",
			untitled: "Untitled",
			add: "Add system prompt",
			newTitle: "New system prompt",
			emptySelection: "Select a preset on the left, or add one.",
			noCustom: "No custom presets yet.",
			titleLabel: "Title",
			titlePlaceholder: "e.g. Data pipeline review",
			descriptionLabel: "Description",
			descriptionPlaceholder: "One line, shown in the preset picker",
			promptLabel: "System prompt",
			promptPlaceholder: "Enter the full text to layer onto the system prompt…",
			draftHint: "A preset appears in the session picker once both its title and system prompt are filled in.",
			saved: "Saved",
			saving: "Saving…",
			dirty: "Unsaved",
			saveFailed: "Save failed",
			loading: "Loading…",
			loadFailed: "Failed to load system prompt presets.",
			retry: "Retry",
			deletePreset: "Delete preset",
			deleteConfirm: "Delete this preset?",
			deleteYes: "Delete",
			cancel: "Cancel",
			deleteNotice: "Preset deleted. Sessions already using it keep their current system prompt until you choose a new preset for them.",
			deletedSuffix: " (deleted)"
		};
		function labelsFromEnvironment() {
			const source = typeof document !== "undefined" && document.documentElement && document.documentElement.lang || typeof navigator !== "undefined" && navigator.language || "";
			return String(source).toLowerCase().startsWith("zh") ? LABELS_ZH$1 : LABELS_EN$1;
		}
		let cachedLabels = null;
		let labelVersion = 0;
		const labelListeners = /* @__PURE__ */ new Set();
		function activeLabels() {
			return cachedLabels || (cachedLabels = labelsFromEnvironment());
		}
		function refreshLabels() {
			const next = labelsFromEnvironment();
			if (next === cachedLabels) return;
			cachedLabels = next;
			labelVersion += 1;
			for (const notify of labelListeners) notify();
		}
		function chineseLabelsActive() {
			return activeLabels() === LABELS_ZH$1;
		}
		const L = new Proxy({}, { get: (_target, key) => activeLabels()[key] });
		let labelObserver;
		function subscribeLabels(notify) {
			if (!labelListeners.size && typeof document !== "undefined" && typeof MutationObserver !== "undefined" && document.documentElement) {
				labelObserver = new MutationObserver(refreshLabels);
				labelObserver.observe(document.documentElement, {
					attributes: true,
					attributeFilter: ["lang"]
				});
				refreshLabels();
			}
			labelListeners.add(notify);
			return () => {
				labelListeners.delete(notify);
				if (!labelListeners.size) {
					labelObserver?.disconnect();
					labelObserver = void 0;
				}
			};
		}
		function labelVersionSnapshot() {
			return labelVersion;
		}
		function useLabels() {
			return react.useSyncExternalStore(subscribeLabels, labelVersionSnapshot, labelVersionSnapshot);
		}
		const ZH_GOAL_DESCRIPTIONS = {
			research: "科学研究与算法实验。",
			prototype: "快速原型与可行性验证。",
			utility: "小型脚本与个人工具。",
			"host-extension": "宿主插件与应用扩展。",
			library: "库与包的开发维护。",
			software: "完整软件功能开发。",
			"agent-runtime": "代理运行时行为调整。"
		};
		function goalDescription(id, fallback) {
			return chineseLabelsActive() && ZH_GOAL_DESCRIPTIONS[id] || fallback;
		}
		function alignBesideModeControl(node) {
			if (!node) return;
			let el = node.parentElement;
			for (let depth = 0; el && depth < 4; depth++, el = el.parentElement) if ((typeof el.className === "string" ? el.className : "").indexOf("heroOptions") !== -1 || getComputedStyle(el).marginLeft === "auto") {
				el.style.marginLeft = "0";
				return;
			}
		}
		function tierName(state) {
			if (state.retiredGoalName) return state.retiredGoalName + L.deletedSuffix;
			if (state.sessionValue !== null) return state.sessionValueName ?? L.none;
			if (state.projectValue !== null) return (state.projectValueName ?? L.none) + " " + L.inherit;
			if (state.globalValue !== null) return (state.globalValueName ?? L.none) + " " + L.inherit;
			return L.none;
		}
		const STAR_PATH = "M8 1.7l1.85 3.74 4.12.6-2.99 2.91.71 4.11L8 11.08l-3.69 1.98.71-4.11-2.99-2.91 4.12-.6z";
		function StarIcon({ filled }) {
			return react.createElement("svg", {
				width: "14",
				height: "14",
				viewBox: "0 0 16 16",
				"aria-hidden": true,
				fill: filled ? "currentColor" : "none",
				stroke: filled ? "none" : "currentColor",
				strokeWidth: "1.3",
				strokeLinejoin: "round"
			}, react.createElement("path", { d: STAR_PATH }));
		}
		function menuRow(name, description, star) {
			return react.createElement("span", { style: {
				display: "flex",
				alignItems: "center",
				gap: "8px",
				width: "100%",
				minWidth: 0
			} }, react.createElement("span", { style: {
				display: "flex",
				flexDirection: "column",
				gap: "2px",
				flex: "1",
				maxWidth: "280px",
				minWidth: 0
			} }, react.createElement("span", { style: {
				fontSize: "13px",
				lineHeight: "20px",
				color: "var(--dsw-alias-label-primary)"
			} }, name), react.createElement("span", { style: {
				fontSize: "12px",
				lineHeight: "16px",
				color: "var(--dsw-alias-label-caption)",
				whiteSpace: "normal"
			} }, description)), star);
		}
		const NONE_ID = "__none__";
		function DevelopmentGoalPicker({ sessionId, developmentGoals, seat }) {
			useLabels();
			const headerSeat = seat === "header";
			const [state, setState] = useState$1(null);
			const [busy, setBusy] = useState$1(false);
			const [goalOpen, setGoalOpen] = useState$1(false);
			const [hover, setHover] = useState$1(false);
			const [starHover, setStarHover] = useState$1(void 0);
			const buttonRef = useRef$1(null);
			const reloadRef = useRef$1(() => {});
			useEffect$1(() => {
				let alive = true;
				let pending = 0;
				let attempts = 0;
				const load = () => {
					clearTimeout(pending);
					developmentGoals.load(sessionId).then((next) => {
						if (!alive) return;
						setState(next);
						if (next.known !== true && attempts < 5) pending = setTimeout(load, 700 * ++attempts);
					}).catch(() => {
						if (alive) setState((current) => current ?? { known: false });
					});
				};
				load();
				reloadRef.current = load;
				const onVisible = () => {
					if (document.visibilityState !== "hidden") load();
				};
				window.addEventListener("focus", load);
				document.addEventListener("visibilitychange", onVisible);
				return () => {
					alive = false;
					clearTimeout(pending);
					window.removeEventListener("focus", load);
					document.removeEventListener("visibilitychange", onVisible);
				};
			}, [sessionId, developmentGoals]);
			if (state === null) return null;
			const pick = async (value) => {
				if (busy) return;
				setBusy(true);
				try {
					setState(await developmentGoals.goal(sessionId, value));
				} catch {} finally {
					setBusy(false);
				}
			};
			const runProject = async (value) => {
				if (busy) return;
				setBusy(true);
				try {
					setState(await developmentGoals.project(sessionId, value));
				} catch {} finally {
					setBusy(false);
				}
			};
			const title = state.known !== true ? L.goal + " · " + L.none : L.goal + " · " + L.session + ": " + tierName(state) + " | " + L.project + ": " + (state.projectValue === null ? L.unselect : state.projectValueName ?? L.none) + " | " + L.globalTier + ": " + (state.globalValueName ?? L.none) + "  ·  " + L.starHint;
			const triggerStyle = headerSeat ? {
				display: "inline-flex",
				alignItems: "center",
				gap: "4px",
				height: "22px",
				padding: "0 4px 0 2px",
				border: "none",
				borderRadius: "var(--dsw-radius-xs)",
				background: hover || goalOpen ? "var(--dsw-alias-interactive-bg-hover)" : "var(--dsw-alias-fill-tsp-secondary)",
				color: busy ? "var(--dsw-alias-label-quaternary)" : hover || goalOpen ? "var(--dsw-alias-label-primary)" : "var(--dsw-alias-label-tertiary)",
				fontSize: "12px",
				lineHeight: "22px",
				fontWeight: 500,
				whiteSpace: "nowrap",
				cursor: busy ? "default" : "pointer",
				maxWidth: "180px"
			} : {
				display: "inline-flex",
				alignItems: "center",
				gap: "4px",
				minHeight: "28px",
				padding: "0 8px",
				border: "none",
				borderRadius: "var(--dsw-radius-sm)",
				background: hover || goalOpen ? "var(--dsw-alias-interactive-bg-hover)" : "transparent",
				color: busy ? "var(--dsw-alias-label-quaternary)" : "var(--dsw-alias-label-primary)",
				fontSize: "13px",
				lineHeight: "20px",
				fontWeight: 500,
				whiteSpace: "nowrap",
				cursor: busy ? "default" : "pointer",
				maxWidth: "min(100%, 240px)",
				marginLeft: "6px"
			};
			const trigger = react.createElement("button", {
				type: "button",
				ref: (node) => {
					buttonRef.current = node;
					if (!headerSeat) alignBesideModeControl(node);
				},
				onClick: () => setGoalOpen((open) => {
					if (!open) reloadRef.current();
					return !open;
				}),
				onMouseEnter: () => setHover(true),
				onMouseLeave: () => setHover(false),
				disabled: busy,
				"aria-haspopup": "menu",
				"aria-expanded": goalOpen,
				"aria-label": L.goal,
				title,
				style: triggerStyle
			}, react.createElement(IconGoalOutlineRegular, {
				key: "icon",
				size: headerSeat ? 14 : 16
			}), react.createElement("span", {
				key: "label",
				style: {
					minWidth: 0,
					overflow: "hidden",
					textOverflow: "ellipsis",
					whiteSpace: "nowrap"
				}
			}, state.retiredGoalName ? state.retiredGoalName + L.deletedSuffix : state.effectiveGoalName ?? L.none), react.createElement("span", {
				key: "chevron",
				style: {
					flex: "none",
					display: "inline-flex",
					color: "var(--dsw-alias-label-caption)"
				}
			}, react.createElement(IconChevronDownOutlineRegular, null)));
			const goalIds = new Set((state.goals ?? []).map((goal) => goal.id));
			const starredValue = state.projectValue !== null && (state.projectValue === "none" || goalIds.has(state.projectValue)) ? state.projectValue : null;
			const starFor = (value, isSelected) => {
				if (headerSeat) return null;
				const starred = starredValue === value;
				return react.createElement("span", {
					"aria-label": starred ? L.clearStar : L.setStar,
					title: starred ? L.clearStar : L.setStar,
					onMouseEnter: () => setStarHover(value),
					onMouseLeave: () => setStarHover((current) => current === value ? void 0 : current),
					onClick: (event) => {
						event.stopPropagation();
						event.preventDefault();
						if (busy) return;
						runProject(starred ? null : value);
					},
					style: {
						flex: "none",
						display: "inline-flex",
						padding: "4px",
						marginLeft: "auto",
						marginRight: isSelected ? "4px" : "24px",
						cursor: busy ? "default" : "pointer",
						color: starred ? "var(--dsw-static-amber-500, var(--dsw-alias-label-primary))" : starHover === value ? "var(--dsw-alias-label-primary)" : "var(--dsw-alias-label-quaternary)"
					}
				}, react.createElement(StarIcon, { filled: starred }));
			};
			const goalItems = [{
				id: NONE_ID,
				label: menuRow(L.none, L.noneDesc, starFor("none", (state.effectiveGoal ?? null) === null))
			}].concat((state.goals ?? []).map((goal) => ({
				id: goal.id,
				label: menuRow(goal.name, goalDescription(goal.id, goal.description), starFor(goal.id, state.effectiveGoal === goal.id))
			})));
			return react.createElement(Menu, {
				open: goalOpen,
				onClose: () => setGoalOpen(false),
				items: goalItems,
				selectedId: state.retiredGoalName ? "__retired__" : state.effectiveGoal ?? NONE_ID,
				onSelect: (id) => {
					setGoalOpen(false);
					pick(id === NONE_ID ? "none" : id);
				},
				align: headerSeat ? "end" : "start",
				portal: true,
				anchor: trigger
			});
		}
		const PROMPT_LIMITS = {
			title: 80,
			description: 200,
			prompt: 65536
		};
		const managerStyles = {
			page: {
				display: "flex",
				flexDirection: "column",
				gap: "12px",
				minWidth: 0,
				maxWidth: "760px",
				height: "100%",
				minHeight: 0,
				boxSizing: "border-box",
				color: "var(--dsw-alias-label-primary, #0f1115)"
			},
			header: {
				display: "flex",
				flexDirection: "column",
				gap: "12px",
				flexShrink: 0
			},
			title: {
				margin: 0,
				fontSize: "18px",
				fontWeight: 600
			},
			intro: {
				margin: 0,
				fontSize: "13px",
				color: "var(--dsw-alias-label-tertiary, #81858c)"
			},
			body: {
				display: "flex",
				gap: "16px",
				alignItems: "stretch",
				flexWrap: "wrap",
				minWidth: 0,
				flex: "1 1 auto",
				minHeight: 0
			},
			list: {
				flex: "0 0 190px",
				minWidth: "160px",
				display: "flex",
				flexDirection: "column",
				minHeight: 0
			},
			listScroll: {
				display: "flex",
				flexDirection: "column",
				gap: "3px",
				paddingRight: "2px",
				flex: "1 1 auto",
				minHeight: 0,
				overflowY: "auto"
			},
			listFooter: {
				flexShrink: 0,
				paddingTop: "6px"
			},
			editor: {
				flex: "1 1 300px",
				minWidth: "240px",
				display: "flex",
				flexDirection: "column",
				gap: "12px",
				minHeight: 0
			},
			preset: {
				display: "flex",
				flexDirection: "column",
				gap: "12px",
				minWidth: 0,
				flex: "1 1 auto",
				minHeight: 0
			},
			group: {
				display: "flex",
				alignItems: "center",
				gap: "6px",
				padding: "6px 8px 2px",
				fontSize: "11px",
				lineHeight: "16px",
				letterSpacing: "0.03em",
				color: "var(--dsw-alias-label-caption, #adb2b8)"
			},
			rowTitle: {
				flex: "1 1 auto",
				minWidth: 0,
				overflow: "hidden",
				textOverflow: "ellipsis",
				whiteSpace: "nowrap",
				fontSize: "13px",
				lineHeight: "18px",
				fontWeight: 500
			},
			rowDesc: {
				overflow: "hidden",
				textOverflow: "ellipsis",
				whiteSpace: "nowrap",
				fontSize: "11px",
				lineHeight: "16px",
				color: "var(--dsw-alias-label-caption, #adb2b8)"
			},
			badge: {
				flex: "none",
				padding: "0 6px",
				borderRadius: "999px",
				fontSize: "10px",
				lineHeight: "16px",
				color: "var(--dsw-alias-label-tertiary, #81858c)",
				background: "var(--dsw-alias-bg-module-platform, #f5f6f7)"
			},
			hint: {
				fontSize: "12px",
				lineHeight: "18px",
				color: "var(--dsw-alias-label-tertiary, #81858c)"
			},
			error: {
				fontSize: "12px",
				lineHeight: "18px",
				color: "var(--dsw-alias-state-error-primary, #ec1313)"
			},
			banner: {
				fontSize: "12px",
				lineHeight: "18px",
				padding: "8px 10px",
				borderRadius: "8px",
				border: "1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))",
				background: "var(--dsw-alias-bg-module-platform, #f5f6f7)",
				color: "var(--dsw-alias-label-secondary, #61666b)"
			},
			field: {
				display: "flex",
				flexDirection: "column",
				gap: "6px",
				minWidth: 0,
				flexShrink: 0
			},
			label: {
				fontSize: "13px",
				lineHeight: "18px",
				color: "var(--dsw-alias-label-secondary, #61666b)"
			},
			input: {
				boxSizing: "border-box",
				width: "100%",
				height: "34px",
				padding: "0 10px",
				border: "1px solid transparent",
				borderRadius: "8px",
				background: "var(--dsw-alias-bg-module-platform, #f5f6f7)",
				color: "var(--dsw-alias-label-primary, #0f1115)",
				font: "inherit",
				fontSize: "13px",
				lineHeight: "20px",
				outline: "none"
			},
			textarea: {
				boxSizing: "border-box",
				width: "100%",
				minHeight: "160px",
				maxHeight: "420px",
				padding: "10px",
				border: "1px solid transparent",
				borderRadius: "8px",
				background: "var(--dsw-alias-bg-module-platform, #f5f6f7)",
				color: "var(--dsw-alias-label-primary, #0f1115)",
				font: "inherit",
				fontSize: "13px",
				lineHeight: "20px",
				outline: "none",
				resize: "vertical",
				flexShrink: 0
			},
			button: {
				display: "inline-flex",
				alignItems: "center",
				justifyContent: "center",
				gap: "4px",
				height: "32px",
				padding: "0 12px",
				border: "1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))",
				borderRadius: "8px",
				background: "transparent",
				color: "var(--dsw-alias-label-primary, #0f1115)",
				font: "inherit",
				fontSize: "13px",
				cursor: "pointer"
			},
			danger: {
				display: "inline-flex",
				alignItems: "center",
				justifyContent: "center",
				gap: "4px",
				height: "32px",
				padding: "0 12px",
				border: "1px solid transparent",
				borderRadius: "8px",
				background: "transparent",
				color: "var(--dsw-alias-state-error-primary, #ec1313)",
				font: "inherit",
				fontSize: "13px",
				cursor: "pointer"
			}
		};
		function promptKey(entry) {
			return entry.kind + ":" + entry.id;
		}
		function statusText(status, message) {
			if (status === "saving") return L.saving;
			if (status === "dirty") return L.dirty;
			if (status === "error") return message ? L.saveFailed + ": " + message : L.saveFailed;
			return L.saved;
		}
		function PromptListRow({ entry, selected, onSelect }) {
			useLabels();
			const [hover, setHover] = useState$1(false);
			const draft = entry.kind === "custom" && (!entry.title.trim() || !entry.prompt.trim());
			const description = entry.kind === "builtin" ? goalDescription(entry.id, entry.description) : entry.description;
			return react.createElement("button", {
				type: "button",
				onClick: onSelect,
				onMouseEnter: () => setHover(true),
				onMouseLeave: () => setHover(false),
				title: description || entry.title || L.untitled,
				"aria-pressed": selected,
				style: {
					display: "flex",
					flexDirection: "column",
					alignItems: "stretch",
					gap: "1px",
					width: "100%",
					padding: "7px 9px",
					textAlign: "left",
					border: "1px solid " + (selected ? "var(--dsw-alias-border-l2, rgba(0,0,0,.1))" : "transparent"),
					borderRadius: "8px",
					background: selected || hover ? "var(--dsw-alias-interactive-bg-hover, rgba(38,49,72,.06))" : "transparent",
					color: "inherit",
					font: "inherit",
					cursor: "pointer",
					minWidth: 0
				}
			}, react.createElement("span", { style: {
				display: "flex",
				alignItems: "center",
				gap: "6px",
				minWidth: 0
			} }, react.createElement("span", { style: managerStyles.rowTitle }, entry.title || L.untitled), draft ? react.createElement("span", { style: managerStyles.badge }, L.draftBadge) : null), react.createElement("span", { style: managerStyles.rowDesc }, description || " "));
		}
		function PromptTextField({ label, value, placeholder, maxLength, readOnly, multiline, fill, onChange, onBlur }) {
			const [focused, setFocused] = useState$1(false);
			const focusStyle = focused && !readOnly ? {
				borderColor: "var(--dsw-alias-state-business-primary, #4176e6)",
				background: "var(--dsw-alias-bg-layer-1, #fff)"
			} : null;
			const base = multiline ? managerStyles.textarea : managerStyles.input;
			const style = Object.assign({}, base, fill && multiline ? {
				flexGrow: 1,
				flexShrink: 1,
				flexBasis: "auto",
				height: "auto",
				minHeight: "160px",
				maxHeight: "none",
				resize: "none"
			} : null, focusStyle, readOnly ? { color: "var(--dsw-alias-label-secondary, #61666b)" } : null);
			const fieldStyle = fill ? Object.assign({}, managerStyles.field, {
				flexGrow: 1,
				flexShrink: 1,
				flexBasis: "auto",
				minHeight: 0
			}) : managerStyles.field;
			const common = {
				value: value === void 0 || value === null ? "" : value,
				placeholder,
				maxLength,
				readOnly,
				"aria-label": label,
				onFocus: () => setFocused(true),
				onBlur: () => {
					setFocused(false);
					if (onBlur) onBlur();
				},
				onChange: onChange ? (event) => onChange(event.target.value) : void 0,
				style
			};
			return react.createElement("label", { style: fieldStyle }, react.createElement("span", { style: managerStyles.label }, label), multiline ? react.createElement("textarea", common) : react.createElement("input", Object.assign({ type: "text" }, common)));
		}
		function BuiltinPresetView({ preset }) {
			useLabels();
			return react.createElement("div", { style: managerStyles.preset }, react.createElement("div", { style: {
				display: "flex",
				alignItems: "center",
				gap: "8px",
				minWidth: 0
			} }, react.createElement("span", { style: {
				fontSize: "14px",
				lineHeight: "22px",
				fontWeight: 600,
				overflow: "hidden",
				textOverflow: "ellipsis",
				whiteSpace: "nowrap"
			} }, preset.title), react.createElement("span", { style: managerStyles.badge }, L.builtinBadge)), react.createElement(PromptTextField, {
				label: L.titleLabel,
				value: preset.title,
				readOnly: true
			}), react.createElement(PromptTextField, {
				label: L.descriptionLabel,
				value: goalDescription(preset.id, preset.description),
				readOnly: true
			}), react.createElement(PromptTextField, {
				label: L.promptLabel,
				value: preset.prompt,
				readOnly: true,
				multiline: true,
				fill: true
			}));
		}
		function CustomPresetEditor({ preset, onLocalChange, onDeleted }) {
			useLabels();
			const [draft, setDraft] = useState$1({
				title: preset.title,
				description: preset.description,
				prompt: preset.prompt
			});
			const [status, setStatus] = useState$1("saved");
			const [message, setMessage] = useState$1("");
			const [confirming, setConfirming] = useState$1(false);
			const [deleting, setDeleting] = useState$1(false);
			const draftRef = useRef$1(draft);
			const dirtyRef = useRef$1(false);
			const aliveRef = useRef$1(true);
			const timerRef = useRef$1(null);
			const chainRef = useRef$1(Promise.resolve());
			const deletedRef = useRef$1(false);
			const flush = (keepalive) => {
				if (deletedRef.current) return;
				if (timerRef.current !== null) {
					clearTimeout(timerRef.current);
					timerRef.current = null;
				}
				if (!dirtyRef.current) return;
				dirtyRef.current = false;
				const payload = draftRef.current;
				if (aliveRef.current) setStatus("saving");
				const run = async () => {
					try {
						await postPrompts({
							action: "update",
							id: preset.id,
							preset: payload
						}, keepalive);
						if (!aliveRef.current) return;
						setStatus(dirtyRef.current ? "dirty" : "saved");
						setMessage("");
					} catch (error) {
						dirtyRef.current = true;
						if (aliveRef.current) {
							setStatus("error");
							setMessage(errorDetails(error).message ?? "");
						}
					}
				};
				chainRef.current = chainRef.current.then(run, run);
			};
			const change = (field, value) => {
				const next = Object.assign({}, draftRef.current, { [field]: value });
				draftRef.current = next;
				dirtyRef.current = true;
				setDraft(next);
				setStatus("dirty");
				onLocalChange(next);
				if (timerRef.current !== null) clearTimeout(timerRef.current);
				timerRef.current = setTimeout(() => flush(false), 500);
			};
			useEffect$1(() => {
				aliveRef.current = true;
				return () => {
					aliveRef.current = false;
					flush(true);
				};
			}, []);
			const remove = async () => {
				if (deleting) return;
				setDeleting(true);
				deletedRef.current = true;
				if (timerRef.current !== null) {
					clearTimeout(timerRef.current);
					timerRef.current = null;
				}
				try {
					onDeleted(await postPrompts({
						action: "delete",
						id: preset.id
					}));
				} catch (error) {
					deletedRef.current = false;
					setDeleting(false);
					setStatus("error");
					setMessage(errorDetails(error).message ?? "");
				}
			};
			const incomplete = !draft.title.trim() || !draft.prompt.trim();
			return react.createElement("div", { style: managerStyles.preset }, react.createElement("div", { style: {
				display: "flex",
				alignItems: "center",
				gap: "8px",
				minWidth: 0
			} }, react.createElement("span", { style: {
				fontSize: "14px",
				lineHeight: "22px",
				fontWeight: 600,
				overflow: "hidden",
				textOverflow: "ellipsis",
				whiteSpace: "nowrap"
			} }, draft.title.trim() || L.untitled), react.createElement("span", { style: managerStyles.badge }, L.customBadge), react.createElement("span", { style: { flex: 1 } }), react.createElement("span", {
				style: status === "error" ? managerStyles.error : managerStyles.hint,
				title: message || void 0
			}, statusText(status, message))), react.createElement(PromptTextField, {
				label: L.titleLabel,
				value: draft.title,
				placeholder: L.titlePlaceholder,
				maxLength: PROMPT_LIMITS.title,
				onChange: (value) => change("title", value),
				onBlur: () => flush(false)
			}), react.createElement(PromptTextField, {
				label: L.descriptionLabel,
				value: draft.description,
				placeholder: L.descriptionPlaceholder,
				maxLength: PROMPT_LIMITS.description,
				onChange: (value) => change("description", value),
				onBlur: () => flush(false)
			}), react.createElement(PromptTextField, {
				label: L.promptLabel,
				value: draft.prompt,
				placeholder: L.promptPlaceholder,
				maxLength: PROMPT_LIMITS.prompt,
				multiline: true,
				fill: true,
				onChange: (value) => change("prompt", value),
				onBlur: () => flush(false)
			}), incomplete ? react.createElement("div", { style: managerStyles.hint }, L.draftHint) : null, react.createElement("div", { style: {
				display: "flex",
				alignItems: "center",
				gap: "8px",
				justifyContent: "flex-end",
				flexWrap: "wrap",
				paddingTop: "2px"
			} }, confirming ? react.createElement(react.Fragment, null, react.createElement("span", { style: managerStyles.hint }, L.deleteConfirm), react.createElement("button", {
				type: "button",
				style: managerStyles.button,
				onClick: () => setConfirming(false),
				disabled: deleting
			}, L.cancel), react.createElement("button", {
				type: "button",
				style: managerStyles.danger,
				onClick: remove,
				disabled: deleting
			}, deleting ? L.saving : L.deleteYes)) : react.createElement("button", {
				type: "button",
				style: managerStyles.danger,
				onClick: () => setConfirming(true),
				disabled: deleting
			}, L.deletePreset)));
		}
		function PromptManagerSection() {
			useLabels();
			const [data, setData] = useState$1(null);
			const [selectedKey, setSelectedKey] = useState$1(null);
			const [loading, setLoading] = useState$1(true);
			const [error, setError] = useState$1("");
			const [notice, setNotice] = useState$1("");
			const [creating, setCreating] = useState$1(false);
			const load = () => {
				setLoading(true);
				listPrompts().then((next) => {
					setData(next);
					setError("");
				}).catch((failure) => setError(errorDetails(failure).message || L.loadFailed)).finally(() => setLoading(false));
			};
			useEffect$1(() => {
				load();
			}, []);
			const builtins = data ? data.builtins : [];
			const custom = data ? data.custom : [];
			const entries = builtins.map((item) => Object.assign({}, item, { kind: "builtin" })).concat(custom.map((item) => Object.assign({}, item, { kind: "custom" })));
			useEffect$1(() => {
				if (data === null) return;
				if (selectedKey !== null && entries.some((entry) => promptKey(entry) === selectedKey)) return;
				const next = custom[0] ? "custom:" + custom[0].id : builtins[0] ? "builtin:" + builtins[0].id : null;
				setSelectedKey(next);
			}, [data, selectedKey]);
			const add = async () => {
				if (creating) return;
				setCreating(true);
				setError("");
				setNotice("");
				try {
					const next = await postPrompts({
						action: "create",
						preset: {
							title: L.newTitle,
							description: "",
							prompt: ""
						}
					});
					setData({
						builtins: next.builtins,
						custom: next.custom
					});
					setSelectedKey("custom:" + next.createdId);
				} catch (failure) {
					setError(errorDetails(failure).message || L.saveFailed);
				} finally {
					setCreating(false);
				}
			};
			const handleLocalChange = (id, next) => {
				setData((current) => current === null ? current : Object.assign({}, current, { custom: current.custom.map((item) => item.id === id ? Object.assign({}, item, next) : item) }));
			};
			const handleDeleted = (response) => {
				const remaining = response.custom;
				setData({
					builtins: response.builtins,
					custom: remaining
				});
				const next = remaining[0] ? "custom:" + remaining[0].id : response.builtins[0] ? "builtin:" + response.builtins[0].id : null;
				setSelectedKey(next);
				setNotice(L.deleteNotice);
			};
			const selected = entries.find((entry) => promptKey(entry) === selectedKey) || null;
			return react.createElement("div", { style: managerStyles.page }, react.createElement("div", { style: managerStyles.header }, react.createElement("h2", { style: managerStyles.title }, L.manageTitle), react.createElement("p", { style: managerStyles.intro }, L.manageIntro)), error ? react.createElement("div", { style: Object.assign({}, managerStyles.banner, managerStyles.error) }, error, data === null ? react.createElement("button", {
				type: "button",
				style: Object.assign({}, managerStyles.button, {
					marginLeft: "8px",
					height: "26px",
					color: "inherit"
				}),
				onClick: load
			}, L.retry) : null) : null, notice ? react.createElement("div", { style: managerStyles.banner }, notice) : null, data === null ? react.createElement("div", { style: managerStyles.hint }, loading ? L.loading : L.loadFailed) : react.createElement("div", { style: managerStyles.body }, react.createElement("div", { style: managerStyles.list }, react.createElement("div", { style: managerStyles.listScroll }, react.createElement("div", { style: managerStyles.group }, L.builtinGroup), builtins.map((entry) => react.createElement(PromptListRow, {
				key: "builtin:" + entry.id,
				entry: Object.assign({}, entry, { kind: "builtin" }),
				selected: selectedKey === "builtin:" + entry.id,
				onSelect: () => {
					setSelectedKey("builtin:" + entry.id);
					setNotice("");
				}
			})), react.createElement("div", { style: Object.assign({}, managerStyles.group, { marginTop: "4px" }) }, L.customGroup), custom.length === 0 ? react.createElement("div", { style: Object.assign({}, managerStyles.hint, { padding: "2px 9px" }) }, L.noCustom) : custom.map((entry) => react.createElement(PromptListRow, {
				key: "custom:" + entry.id,
				entry: Object.assign({}, entry, { kind: "custom" }),
				selected: selectedKey === "custom:" + entry.id,
				onSelect: () => {
					setSelectedKey("custom:" + entry.id);
					setNotice("");
				}
			}))), react.createElement("div", { style: managerStyles.listFooter }, react.createElement("button", {
				type: "button",
				onClick: add,
				disabled: creating,
				style: {
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
					width: "100%",
					height: "34px",
					border: "1px dashed var(--dsw-alias-border-l2, rgba(0,0,0,.18))",
					borderRadius: "8px",
					background: "transparent",
					color: creating ? "var(--dsw-alias-label-caption, #adb2b8)" : "var(--dsw-alias-label-secondary, #61666b)",
					font: "inherit",
					fontSize: "12px",
					cursor: creating ? "default" : "pointer"
				}
			}, "+ " + L.add))), react.createElement("div", { style: managerStyles.editor }, selected === null ? react.createElement("div", { style: managerStyles.hint }, L.emptySelection) : selected.kind === "builtin" ? react.createElement(BuiltinPresetView, { preset: selected }) : react.createElement(CustomPresetEditor, {
				key: "custom:" + selected.id,
				preset: selected,
				onLocalChange: (next) => handleLocalChange(selected.id, next),
				onDeleted: handleDeleted
			}))));
		}
		function registerDevelopmentGoals(ctx) {
			const face = {
				load: loadState,
				goal: (sessionId, value) => post(API.goal, sessionId, value),
				project: (sessionId, value) => post(API.project, sessionId, value)
			};
			ctx.slots.inject("conversation.hero.options", () => ctx.slots.register({
				name: "conversation.hero.options",
				id: "goal-verifier-goal-picker",
				order: 0,
				inject: (sessionId) => ({
					developmentGoals: {
						...face,
						labels: L
					},
					seat: "hero"
				})
			}, DevelopmentGoalPicker));
			ctx.slots.inject("conversation.session.header.actions", () => ctx.slots.register({
				name: "conversation.session.header.actions",
				id: "goal-verifier-goal-switch",
				order: 0,
				inject: (sessionId) => ({
					developmentGoals: {
						...face,
						labels: L
					},
					seat: "header"
				})
			}, DevelopmentGoalPicker));
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "goal-verifier-prompts",
				order: 25,
				label: () => L.manageTitle
			}, PromptManagerSection));
		}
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
			modelCardDescFollow: "默认跟随当前会话模型以复用前缀缓存；也可在此指定专用模型执行回合后目标检验。",
			modelCardDescCustom: "回合后目标检验将始终使用下方所选专用模型，不再跟随当前会话模型。",
			modelSelectLabel: "检验模型",
			modelFollowOption: "跟随当前会话模型（默认）",
			modelEffortLabel: "推理强度",
			modelEffortDefault: "跟随模型默认",
			modelEffortDefaultWith: (name) => `跟随模型默认（${name}）`,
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
			verifyChecking: "目标校验中",
			verifyComplete: "目标已完成，任务结束",
			verifyIncomplete: "目标未完成，任务继续",
			verifyBlocked: "目标已阻塞",
			verifyCancelled: "目标校验已中断",
			verifyFailed: "目标校验失败",
			verifyRunningDetail: "正在根据当前对话与工具证据校验目标完成情况…",
			verifyReasonLabel: "校验说明",
			verifyNextActionLabel: "下一步行动",
			verifyModelLabel: "检验模型",
			verifyDurationLabel: "耗时"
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
			modelCardDescFollow: "Follows the active session model by default to reuse prefix cache, or choose a dedicated model for post-turn goal verification.",
			modelCardDescCustom: "Post-turn goal verification will always use the dedicated model below instead of following the session model.",
			modelSelectLabel: "Verification model",
			modelFollowOption: "Follow current session model (default)",
			modelEffortLabel: "Reasoning effort",
			modelEffortDefault: "Model default",
			modelEffortDefaultWith: (name) => `Model default (${name})`,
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
			verifyChecking: "Verifying goal",
			verifyComplete: "Goal complete, ending task",
			verifyIncomplete: "Goal incomplete, continuing",
			verifyBlocked: "Goal blocked",
			verifyCancelled: "Goal verification interrupted",
			verifyFailed: "Goal verification failed",
			verifyRunningDetail: "Evaluating goal completion against the conversation and tool evidence…",
			verifyReasonLabel: "Reason",
			verifyNextActionLabel: "Next action",
			verifyModelLabel: "Model",
			verifyDurationLabel: "Duration"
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
			".dgv-divider-panel-note { margin: 0; color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72)); }"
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
				if (a.id !== b.id || a.outcome !== b.outcome || a.iteration !== b.iteration || a.turn !== b.turn || a.provider !== b.provider || a.model !== b.model || a.reasoningEffort !== b.reasoningEffort || a.reason !== b.reason || a.nextAction !== b.nextAction || a.startedAt !== b.startedAt || a.finishedAt !== b.finishedAt) return false;
			}
			return true;
		}
		function selectTurnVerifications(snapshot, turnNumber) {
			if (snapshot === null || turnNumber === void 0 || turnNumber <= 0) return EMPTY_VERIFICATIONS;
			const list = snapshot.verifications;
			if (!Array.isArray(list) || list.length === 0) return EMPTY_VERIFICATIONS;
			const matched = list.filter((record) => record.turn === turnNumber);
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
			const statusText = outcomeLabelFor(record.outcome, labels);
			const routeText = formatVerificationRoute(record);
			const durationText = formatVerificationDuration(record.startedAt, record.finishedAt);
			const hasDetails = running || Boolean(record.reason || record.nextAction || routeText || durationText);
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
						record.outcome === "incomplete" && record.nextAction ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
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
		/** Pure presentational wrapper rendering all verification dividers anchored to one Turn. */
		function GoalVerificationTurnList({ turn, records, labels, defaultExpanded = false }) {
			if (records.length === 0) return null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "dgv-turn-dividers",
				"data-goal-verifier-turn": turn,
				children: records.map((record) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(GoalVerificationDividerItem, {
					record,
					labels,
					defaultExpanded
				}, record.id))
			});
		}
		/** Session-scoped conversation.chat.turnTail entry rendering post-turn verification dividers. */
		function GoalVerifierTurnDivider({ sessionId, turn }) {
			const turnNumber = typeof turn?.turn === "number" && Number.isSafeInteger(turn.turn) && turn.turn > 0 ? turn.turn : void 0;
			const records = useTurnVerifications(sessionId, turnNumber);
			const labels = useActiveLabels();
			const hasRecords = records.length > 0;
			useEffect(() => {
				if (!hasRecords) return;
				return acquireStyles();
			}, [hasRecords]);
			if (!hasRecords || turnNumber === void 0) return null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(GoalVerificationTurnList, {
				turn: turnNumber,
				records,
				labels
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
		const inject = ["slots"];
		function apply(ctx) {
			ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({
				name: "conversation.input.dock",
				id: "goal-verifier-status",
				order: 11
			}, GoalVerifierDockObserver));
			ctx.slots.inject("conversation.chat.turnTail", () => ctx.slots.register({
				name: "conversation.chat.turnTail",
				id: "goal-verifier-turn-divider",
				order: 99
			}, GoalVerifierTurnDivider));
			const remoteBus = ctx.get?.("remote");
			const GoalVerifierModelCard = createGoalVerifierModelCard(remoteBus);
			ctx.slots.inject("settings.models.footer", () => ctx.slots.register({
				name: "settings.models.footer",
				id: "goal-verifier-model",
				order: 10
			}, GoalVerifierModelCard));
			registerDevelopmentGoals(ctx);
		}
		exports.GoalVerificationDividerItem = GoalVerificationDividerItem;
		exports.GoalVerificationTurnList = GoalVerificationTurnList;
		exports.GoalVerifierDockObserver = GoalVerifierDockObserver;
		exports.GoalVerifierModelCardView = GoalVerifierModelCardView;
		exports.GoalVerifierTurnDivider = GoalVerifierTurnDivider;
		exports.LABELS_EN = LABELS_EN;
		exports.LABELS_ZH = LABELS_ZH;
		exports.WaitStatusBadge = WaitStatusBadge;
		exports.apply = apply;
		exports.decodeModelKey = decodeModelKey;
		exports.encodeModelKey = encodeModelKey;
		exports.findGoalBarActionInsertionPoint = findGoalBarActionInsertionPoint;
		exports.formatVerificationDuration = formatVerificationDuration;
		exports.formatVerificationRoute = formatVerificationRoute;
		exports.inject = inject;
		exports.isModelInCatalog = isModelInCatalog;
		exports.kindLabelFor = kindLabelFor;
		exports.metaLineFor = metaLineFor;
		exports.outcomeLabelFor = outcomeLabelFor;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map