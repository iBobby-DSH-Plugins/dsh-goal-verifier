import { goalExecutionActive } from "./host-contract.js";
import { defineTool } from "@deepseek-ai/dsh-tools";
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
const GOAL_TODO_DESCRIPTION = "Required during an active goal. Update only the status of existing checklist IDs with updates. Send only changed items. Include evidence for completed and a concrete dependency or failed attempt in reason for blocked. Omit those fields for other statuses. You can reopen an item when evidence changes. Keep working on independent outcomes. Mark the next actionable item in_progress.";
const GOAL_TODO_REMINDER = "Check these statuses against current evidence. Use todo_write to update existing IDs only. Include evidence for completed and reason for blocked. Mark the next actionable item in_progress. Keep this reminder internal and continue the full objective. The native panel groups blocked items under pending. Respect the latest blocker review.";
const managed = /* @__PURE__ */ new WeakSet();
function managesPlan(agent) {
	const tool = agent.ctx.get("tools")?.getRegistration("todo_write", agent);
	return !!tool && managed.has(tool);
}
function managedTool(agent, description, update) {
	const parallel = description.includes("several only when work runs in parallel");
	const definition = defineTool({
		name: "todo_write",
		host: "independent",
		description,
		parameters: { updates: {
			type: "array",
			required: true,
			items: {
				type: "object",
				additionalProperties: false,
				properties: {
					id: {
						type: "string",
						required: true
					},
					status: {
						type: "string",
						required: true,
						enum: [
							"pending",
							"in_progress",
							"completed",
							"blocked"
						]
					},
					evidence: {
						type: "string",
						description: "Required only for completed."
					},
					reason: {
						type: "string",
						description: "Required only for blocked."
					}
				}
			}
		} },
		output: {
			schema: { type: "string" },
			render: (_, value) => [{
				type: "text",
				text: String(value)
			}]
		},
		async execute(args, exec) {
			exec.signal?.throwIfAborted();
			if (exec.agent !== agent) throw new Error("Invalid checklist owner");
			return update(agent, args, parallel);
		}
	});
	managed.add(definition);
	return definition;
}
const TODO_HEAD = "Record and update a task list to plan multi-step work and show progress; skip it for trivial single-step tasks. Add one todo per concrete step before you start. ";
function goalTodoReminder(message) {
	const { source, content } = message;
	if (source.kind !== "todo-reminder" || source.form !== "snapshot" || source.sections.length !== 1 || source.sections[0]?.name !== "todo-reminder" || content.length !== 1 || content[0]?.type !== "text") return message;
	const original = content[0].text;
	const boundary = original.indexOf("\nCurrent todo list:\n");
	if (boundary < 0 || !original.startsWith("<system-reminder>\n") || original !== source.sections[0].text) return message;
	const text = "<system-reminder>\nCheck these statuses against current evidence. Use todo_write to update existing IDs only. Include evidence for completed and reason for blocked. Mark the next actionable item in_progress. Keep this reminder internal and continue the full objective. The native panel groups blocked items under pending. Respect the latest blocker review." + original.slice(boundary).replace("\n[todo items outside this excerpt omitted; rebuild or clear the list instead of guessing their contents]", "\n[Partial list. Refer to the current Goal checklist for omitted IDs.]");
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
function installGoalToolMask(ctx, update) {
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
					const tool = name === "todo_write" && update ? managedTool(agent, description, update) : {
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
				describe("todo_write", (source) => source.description?.startsWith(TODO_HEAD) && goalExecutionActive(ctx, agent) ? "Required during an active goal. Update only the status of existing checklist IDs with updates. Send only changed items. Include evidence for completed and a concrete dependency or failed attempt in reason for blocked. Omit those fields for other statuses. You can reopen an item when evidence changes. Keep working on independent outcomes. Mark the next actionable item in_progress. " + source.description.slice(161) : void 0)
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
export { CREATE_GOAL_DESCRIPTION, GET_GOAL_DESCRIPTION, GOAL_TODO_DESCRIPTION, GOAL_TODO_REMINDER, goalTodoReminder, installGoalToolMask, managesPlan };

//# sourceMappingURL=tool-mask.js.map