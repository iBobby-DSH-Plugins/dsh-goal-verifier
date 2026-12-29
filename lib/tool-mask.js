import { goalExecutionActive } from "./host-contract.js";
import { NativeToolRegistry } from "@deepseek-ai/dsh-tools/pipeline";
import { bindScopeParent, createScope, scopeOf, scopeParentOf } from "@deepseek-ai/dsh-scope";
// src/tool-mask.ts
/**
* Per-agent tool mask & upstream prompt/description cleanup:
* - Hides update_goal from every agent that inherits it (via scoped
*   tools.restrict({ deny: ['update_goal'] }) + monotonic tools.guard).
* - Limits create_goal guidance to explicit requests, without changing execution.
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
const CREATE_GOAL = "create_goal";
const CREATE_GOAL_DESCRIPTION = "Create a persistent goal only when the user explicitly asks you to keep working across turns or to enable a \"goal\" or \"目标\". Complexity or multiple steps alone do not qualify.";
const TOOL_GOAL_SECTION = "tool:goal";
/**
* Clean read-only description for get_goal, removing upstream tool-goal's
* reference to update_goal while preserving exact tool behavior.
*/
const GET_GOAL_DESCRIPTION = "Read the current session goal and status.";
const GOAL_TODO_DESCRIPTION = "Required during an active goal. Before substantive work, write the complete current goal checklist. Give independently testable outcomes, named scenarios and later deliverables their own items with pass conditions. Never group independent requirements into one remaining-work item. Include applicable constraints. Every write replaces the whole list. Retain unfinished work and verified completions until scope changes. When one item passes, mark the next actionable item in_progress in the same write and continue it immediately.";
const GOAL_TODO_REMINDER = "Reconcile this snapshot with the latest goal and evidence. Use todo_write with the full replacement list. Keep all applicable unfinished work, add missing acceptance checks and retain verified completions. Split bundled requirements into separately verifiable items. Mark the next actionable item in_progress. Drop obsolete items. Never clear the list while work remains. Keep this reminder internal and continue the work.";
const TODO_HEAD = "Record and update a task list to plan multi-step work and show progress; skip it for trivial single-step tasks. Add one todo per concrete step before you start. ";
function goalTodoReminder(message) {
	const { source, content } = message;
	if (source.kind !== "todo-reminder" || source.form !== "snapshot" || source.sections.length !== 1 || source.sections[0]?.name !== "todo-reminder" || content.length !== 1 || content[0]?.type !== "text") return message;
	const original = content[0].text;
	const boundary = original.indexOf("\nCurrent todo list:\n");
	if (boundary < 0 || !original.startsWith("<system-reminder>\n") || original !== source.sections[0].text) return message;
	const text = "<system-reminder>\nReconcile this snapshot with the latest goal and evidence. Use todo_write with the full replacement list. Keep all applicable unfinished work, add missing acceptance checks and retain verified completions. Split bundled requirements into separately verifiable items. Mark the next actionable item in_progress. Drop obsolete items. Never clear the list while work remains. Keep this reminder internal and continue the work." + original.slice(boundary).replace("\n[todo items outside this excerpt omitted; rebuild or clear the list instead of guessing their contents]", "\n[Partial list. Rebuild missing items from the current goal and evidence.]");
	return {
		...message,
		content: [{
			type: "text",
			text
		}],
		source: {
			...source,
			sections: [{
				...source.sections[0],
				text
			}]
		}
	};
}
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
			const view = createScope(agent.ctx, {});
			const registrations = new NativeToolRegistry();
			view.ctx.tools.setRoot(registrations);
			const offReminder = agentCtx.on("agent/pre-step", async ({ agent: owner, signal }, next) => {
				const decision = await next();
				if (owner !== agent || signal.aborted || decision.kind !== "enter" || !decision.messages.some((m) => m.source.kind === "todo-reminder") || !goalExecutionActive(ctx, agent)) return decision;
				return {
					...decision,
					messages: decision.messages.map(goalTodoReminder)
				};
			}, { prepend: true });
			const liftMask = tools.restrict({ deny: [UPDATE_GOAL] });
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
			const describe = (name, guidance) => {
				let shadow;
				const release = () => {
					const current = shadow;
					shadow = void 0;
					current?.release();
				};
				const refresh = () => {
					const source = registrations.get(name, scopeParentOf(scope));
					const visible = registrations.get(name, probe);
					const description = typeof guidance === "string" ? guidance : source && guidance(source);
					if (shadow) {
						if (source === shadow.source && visible === shadow.tool && description === shadow.tool.description) return;
						release();
						return;
					}
					if (!description || !source || source.description === description || visible !== source || registrations.get(name, scope) !== source) return;
					const tool = {
						...source,
						description
					};
					try {
						shadow = {
							source,
							tool,
							release: tools.register(tool)
						};
					} catch (error) {
						ctx.logger.warn(`goal-verifier: cannot override ${name} for agent ${agent.id}: ${String(error)}`);
					}
				};
				return {
					release,
					refresh
				};
			};
			const descriptions = [
				describe(CREATE_GOAL, CREATE_GOAL_DESCRIPTION),
				describe(GET_GOAL, GET_GOAL_DESCRIPTION),
				describe("todo_write", (source) => source.description?.startsWith(TODO_HEAD) && goalExecutionActive(ctx, agent) ? "Required during an active goal. Before substantive work, write the complete current goal checklist. Give independently testable outcomes, named scenarios and later deliverables their own items with pass conditions. Never group independent requirements into one remaining-work item. Include applicable constraints. Every write replaces the whole list. Retain unfinished work and verified completions until scope changes. When one item passes, mark the next actionable item in_progress in the same write and continue it immediately. " + source.description.slice(161) : void 0)
			];
			const refresh = () => {
				for (const item of descriptions) item.refresh();
			};
			const detach = () => {
				tracked.delete(agent);
				offReminder();
				liftMask();
				for (const item of descriptions) item.release();
				releaseGuard();
				releaseSection?.();
				view.dispose();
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
	const offGoal = ctx.on("goal/changed", sync);
	const offActivation = ctx.on("goal/activation-changed", sync);
	const offPlan = ctx.on("session/event", (_session, event) => {
		if (event.type === "plan/mode") sync();
	});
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
		offGoal();
		offActivation();
		offPlan();
		for (const entry of [...tracked.values()]) entry.detach();
		tracked.clear();
	};
}
export { CREATE_GOAL_DESCRIPTION, GET_GOAL_DESCRIPTION, GOAL_TODO_DESCRIPTION, GOAL_TODO_REMINDER, goalTodoReminder, installGoalToolMask };

//# sourceMappingURL=tool-mask.js.map