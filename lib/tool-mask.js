import { bindScopeParent, scopeOf, scopeParentOf } from "@deepseek-ai/dsh-scope";
// src/tool-mask.ts
/**
* Per-agent tool mask & upstream prompt/description cleanup:
* - Hides update_goal from every agent that inherits it (via scoped
*   tools.restrict({ deny: ['update_goal'] }) + monotonic tools.guard).
* - Leaves create_goal untouched so user-requested goal creation and
*   third-party create_goal description overrides (e.g. dsh-mode-mod) keep
*   working cleanly.
* - Replaces get_goal's upstream description (which references update_goal)
*   with a clean read-only description, only on scopes where get_goal is
*   already visible through the agent's full mask chain.
* - Suppresses upstream tool:goal system-prompt instructions (text: '')
*   on every agent (including subagents) via per-agent scoped section shadow,
*   matching ZCode's clean system prompt so no update_goal or goal-driver
*   prose leaks into ordinary turns.
* @module dsh-goal-verifier/tool-mask
*/
const UPDATE_GOAL = "update_goal";
const GET_GOAL = "get_goal";
const TOOL_GOAL_SECTION = "tool:goal";
/**
* Clean read-only description for get_goal, removing upstream tool-goal's
* reference to update_goal while preserving exact tool behavior.
*/
const GET_GOAL_DESCRIPTION = "Read the current session goal and status.";
/**
* Install per-agent update_goal masking, get_goal description cleanup, and
* empty tool:goal section suppression across all current and future agents.
* @param ctx - Host plugin context.
* @returns disposer that lifts every mask, guard, tool shadow, and section shadow.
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
			const probe = {};
			bindScopeParent(probe, scope);
			let releaseMask;
			const liftMask = () => {
				const current = releaseMask;
				releaseMask = void 0;
				current?.();
			};
			let getGoalShadow;
			const releaseGetGoalShadow = () => {
				const current = getGoalShadow;
				getGoalShadow = void 0;
				current?.release();
			};
			const releaseGuard = tools.guard((exec) => {
				if (exec.name !== UPDATE_GOAL) return void 0;
				return { reason: "Goal status updates are managed automatically by the runtime." };
			});
			const prompt = agentCtx.get("systemPrompt");
			const releaseSection = prompt !== void 0 ? prompt.section({
				name: TOOL_GOAL_SECTION,
				order: prompt.getSectionOrder("TOOL_GOAL"),
				text: ""
			}) : void 0;
			const refreshUpdateMask = () => {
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
			const refreshGetGoalShadow = () => {
				const source = tools.executable(GET_GOAL, scopeParentOf(scope));
				const visible = tools.get(GET_GOAL, probe);
				if (getGoalShadow !== void 0) {
					if (source === getGoalShadow.source && visible === getGoalShadow.tool) return;
					releaseGetGoalShadow();
					return;
				}
				if (source === void 0 || source.description === "Read the current session goal and status." || visible !== source || tools.get(GET_GOAL, scope) !== source) return;
				const tool = {
					...source,
					description: GET_GOAL_DESCRIPTION
				};
				try {
					getGoalShadow = {
						source,
						tool,
						release: tools.register(tool)
					};
				} catch (error) {
					ctx.logger.warn(`goal-verifier: could not override get_goal description for agent "${agent.id}": ${String(error)}`);
				}
			};
			const refresh = () => {
				refreshUpdateMask();
				refreshGetGoalShadow();
			};
			const detach = () => {
				tracked.delete(agent);
				liftMask();
				releaseGetGoalShadow();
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
export { GET_GOAL_DESCRIPTION, installGoalToolMask };

//# sourceMappingURL=tool-mask.js.map