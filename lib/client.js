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
		* Mounts a session-scoped observer in conversation.input.dock that locates the
		* sibling GoalBar ([data-goal-bar]) and portals a "正在等待自动唤醒" badge
		* immediately to the left of the three right-aligned GoalBar action buttons
		* whenever the goal is waiting on subagents, background jobs, or session
		* schedules. Hovering the badge opens a body-portaled popover detailing each
		* active auto-wakeup source.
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
			nextTrigger: "下次唤醒："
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
			nextTrigger: "Next run: "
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
			".dgv-item-meta { font-size: 11px; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }"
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
		/** Session-scoped dock controller: subscribes to Host SSE and portals badge into GoalBar. */
		function GoalVerifierDockObserver({ sessionId, useProjection }) {
			const anchorRef = useRef(null);
			const labels = useActiveLabels();
			const [snapshot, setSnapshot] = useState(null);
			const [portalTarget, setPortalTarget] = useState(null);
			const projection = useProjection ? useProjection("goal") : void 0;
			const projectedActive = projection?.goal?.phase === "active";
			useEffect(() => {
				if (!sessionId) {
					setSnapshot(null);
					return;
				}
				let cancelled = false;
				const statusUrl = resolveApiUrl(`/api/goal-verifier/status?session=${encodeURIComponent(sessionId)}`);
				const eventsUrl = resolveApiUrl(`/api/goal-verifier/events?session=${encodeURIComponent(sessionId)}`);
				const applySnapshot = (next) => {
					if (!cancelled) setSnapshot(next);
				};
				fetch(statusUrl).then((res) => res.ok ? res.json() : null).then((data) => {
					if (data !== null) applySnapshot(data);
				}).catch(() => {});
				let source = null;
				if (typeof EventSource !== "undefined") {
					source = new EventSource(eventsUrl);
					source.onmessage = (event) => {
						try {
							const parsed = JSON.parse(event.data);
							applySnapshot(parsed);
						} catch {}
					};
				}
				return () => {
					cancelled = true;
					source?.close();
				};
			}, [sessionId]);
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
		const inject = ["slots"];
		function apply(ctx) {
			ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({
				name: "conversation.input.dock",
				id: "goal-verifier-status",
				order: 11
			}, GoalVerifierDockObserver));
		}
		exports.GoalVerifierDockObserver = GoalVerifierDockObserver;
		exports.WaitStatusBadge = WaitStatusBadge;
		exports.apply = apply;
		exports.findGoalBarActionInsertionPoint = findGoalBarActionInsertionPoint;
		exports.inject = inject;
		exports.kindLabelFor = kindLabelFor;
		exports.metaLineFor = metaLineFor;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map