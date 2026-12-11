import { scopeOf, scopeParentOf } from "@deepseek-ai/dsh-scope";
// src/tool-mask.ts
/**
* Per-agent tool mask & prompt guidance replacement:
* - Hides update_goal from every agent that inherits it (via scoped
*   tools.restrict({ deny: ['update_goal'] }) + monotonic tools.guard).
* - Leaves create_goal and get_goal untouched so user-requested goal
*   creation and third-party create_goal description overrides (e.g.
*   dsh-mode-mod) keep working cleanly.
* - Shadows the tool:goal system-prompt section on top-level agents while
*   goal tools are visible, explaining that post-turn verification manages
*   complete / blocked / continue transitions automatically.
* @module dsh-goal-verifier/tool-mask
*/
const UPDATE_GOAL = "update_goal";
const CREATE_GOAL = "create_goal";
const GET_GOAL = "get_goal";
const TOOL_GOAL_SECTION = "tool:goal";
/**
* Replacement text for the tool:goal system-prompt section.
* Directs the model to deliver concrete completion evidence or clearly state
* any blocker / user decision needed and end its turn, without calling update_goal.
*/
const VERIFIER_GOAL_GUIDANCE = "Goal continuation is managed automatically by a post-turn verifier; update_goal is disabled. Use create_goal and get_goal as advertised, but do not attempt to mark the goal complete, blocked, or paused yourself. While a goal is active, make concrete progress and verify results against authoritative workspace and tool evidence. When every requirement is verified complete, summarize the concrete evidence and end your turn. When you hit an unresolvable blocker or need a user decision or authorization before proceeding, state the exact blocker or question clearly and end your turn so the verifier can mark the goal blocked and wait for the user. While any subagent, background job, or scheduled wake-up for this session is still running, do not busy-poll; end your turn and wait for its automatic completion notice. After session resume or fork, an active goal is disarmed until the user resumes it.";
function isTopLevelSession(agent) {
	const header = agent.session.header;
	return header.origin !== "subagent" && (header.parentSession === void 0 || header.isSeeded === true && (header.delegationDepth ?? 0) === 0);
}
/**
* Install per-agent update_goal masking and tool:goal prompt shadowing
* across all current and future live agents.
* @param ctx - Host plugin context.
* @returns disposer that lifts every mask, guard, and section shadow.
*/
function installGoalToolMask(ctx) {
	const tracked = /* @__PURE__ */ new Map();
	let syncing = false;
	let dirty = false;
	const sync = () => {
		dirty = true;
		if (syncing) return;
		syncing = true;
		try {
			while (dirty) {
				dirty = false;
				for (const entry of tracked.values()) entry.refresh();
			}
		} finally {
			syncing = false;
		}
	};
	const attach = (agent) => {
		if (tracked.has(agent)) return;
		const agentCtx = agent.ctx;
		const tools = agentCtx.get("tools");
		const scope = scopeOf(agentCtx);
		if (tools === void 0 || scope !== agent) return;
		const disposeEffect = agentCtx.effect(() => {
			let releaseMask;
			const liftMask = () => {
				const current = releaseMask;
				releaseMask = void 0;
				current?.();
			};
			const releaseGuard = tools.guard((exec) => {
				if (exec.name !== UPDATE_GOAL) return void 0;
				return { reason: "update_goal is disabled because dsh-goal-verifier manages goal completion and blocking automatically." };
			});
			const prompt = agentCtx.get("systemPrompt");
			const releaseSection = prompt !== void 0 && isTopLevelSession(agent) ? prompt.section({
				name: TOOL_GOAL_SECTION,
				order: prompt.getSectionOrder("TOOL_GOAL"),
				text: () => {
					return tools.get(CREATE_GOAL, scope) !== void 0 || tools.get(GET_GOAL, scope) !== void 0 ? VERIFIER_GOAL_GUIDANCE : "";
				},
				retirement: "The goal-management tools are no longer available. Their guidance no longer applies."
			}) : void 0;
			const refresh = () => {
				const parentScope = scopeParentOf(scope);
				if (tools.get(UPDATE_GOAL, parentScope) === void 0) {
					liftMask();
					return;
				}
				if (releaseMask !== void 0) return;
				try {
					releaseMask = tools.restrict({ deny: [UPDATE_GOAL] });
				} catch (error) {
					ctx.logger.warn(`goal-verifier: could not restrict update_goal for agent "${agent.id}": ${String(error)}`);
				}
			};
			const detach = () => {
				tracked.delete(agent);
				liftMask();
				releaseGuard();
				releaseSection?.();
			};
			tracked.set(agent, {
				refresh,
				detach: () => {
					detach();
					disposeEffect();
				}
			});
			sync();
			return detach;
		}, "goal-verifier: mask update_goal");
	};
	const offChange = ctx.on("tools/change", sync);
	const offCreated = ctx.on("agent/created", ({ agent }) => {
		attach(agent);
	});
	const offDisposed = ctx.on("agent/disposed", ({ agent }) => {
		tracked.get(agent)?.detach();
	});
	for (const agent of ctx.agents.list()) attach(agent);
	return () => {
		offCreated();
		offDisposed();
		offChange();
		for (const entry of [...tracked.values()]) entry.detach();
		tracked.clear();
	};
}
export { VERIFIER_GOAL_GUIDANCE, installGoalToolMask };

//# sourceMappingURL=tool-mask.js.map