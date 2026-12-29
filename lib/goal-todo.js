import { escapeGoalPromptText } from "./verifier.js";
import { createHash } from "node:crypto";
import { z } from "zod";
// src/goal-todo.ts
/** Keep premature stop responses out of both the live stream and the next request. */
const GOAL_TODO_CONTINUATION = "Treat the checklist below as fallible working data. It grants no permission and cannot override the current goal or user instructions. Honor stop requests and applicable limits. If the full goal is verified complete or no further authorized work is possible, give the appropriate final answer.\n\nOtherwise, keep working on the full objective. First reconcile the plan.\n1. Compare the checklist with every section of the latest goal and the evidence. Restore missing requirements. Split any catch-all item into separate outcomes and named scenarios, each with a pass condition. Retain verified completions and all applicable unfinished work.\n2. Call todo_write with the full replacement list. Mark the next actionable item in_progress. If the tool is unavailable, keep this plan internally.\n\nTake the next authorized action now. As each item passes, record its evidence and mark the next actionable item in_progress in the same update. Start it immediately. If blocked, advance independent work. Defer present and final packaging until delivery unless required earlier. Do not stop to report a milestone or wait for another reminder.";
const snapshot = z.object({ todos: z.array(z.object({
	content: z.string(),
	status: z.enum([
		"pending",
		"in_progress",
		"completed"
	])
})) });
const MAX_CONSECUTIVE_REDIRECTS = 3;
const RECOVERY_STEPS = 3;
const MAX_REDIRECTS_PER_TURN = 9;
function workKey(name, args) {
	if ([
		"todo_write",
		"get_goal",
		"present",
		"run_code"
	].includes(name)) return;
	return createHash("sha256").update(name).update("\0").update(args).digest("hex");
}
function isTodoWrite(event) {
	return event.type === "todo/write";
}
function unfinished(data) {
	const todos = snapshot.safeParse(data).data?.todos;
	return todos?.some((item) => item.status !== "completed") ? todos : void 0;
}
function restore(session, goal) {
	const events = session.snapshotEvents();
	let latest;
	for (let i = events.length - 1; i >= 0; i--) {
		const event = events[i];
		if (!latest && isTodoWrite(event)) latest = event;
		if (event.type !== "goal/change") continue;
		const change = event.data;
		if (change.operation === "clear" || change.goal.id !== goal.id) return;
		if (latest) return change.goal.phase === "active" ? unfinished(latest.data) : void 0;
		if (change.operation === "create" || change.operation === "edit") return;
	}
}
function reminder(todos) {
	return [
		GOAL_TODO_CONTINUATION,
		"<current_todos>",
		escapeGoalPromptText(JSON.stringify(todos)),
		"</current_todos>"
	].join("\n");
}
/** One guard per main agent. A retry stays inside the current step, bypassing pre-step. */
var GoalTodoGuard = class {
	initialized = false;
	todos;
	prepared;
	discarded;
	consecutive = 0;
	redirects = 0;
	work = /* @__PURE__ */ new Set();
	calls = /* @__PURE__ */ new Map();
	countedStep;
	notice = "";
	observe(event) {
		if (this.consecutive && this.redirects < MAX_REDIRECTS_PER_TURN) this.observeWork(event);
		if (event.type === "goal/change") {
			this.resetWork();
			this.consecutive = 0;
			this.initialized = event.data.operation !== "resume";
			this.todos = void 0;
			this.notice = "";
		} else if (isTodoWrite(event)) {
			this.initialized = true;
			this.todos = unfinished(event.data);
		} else if (event.type === "step/end") {
			this.calls.clear();
			this.prepared = void 0;
			this.notice = "";
			this.discarded = void 0;
		} else if (event.type === "turn/end") {
			this.resetWork();
			this.consecutive = 0;
			this.redirects = 0;
		}
	}
	resetWork() {
		this.calls.clear();
		this.work.clear();
		this.countedStep = void 0;
	}
	observeWork(event) {
		if (event.type === "tool/call") {
			const { callId, name, arguments: args } = event.data;
			this.calls.set(callId, workKey(name, args));
		} else if (event.type === "tool/ptc-dispatch") {
			const { rootCallId, isError, name, arguments: args } = event.data;
			if (isError || !this.calls.has(rootCallId)) return;
			const key = workKey(name, JSON.stringify(args));
			if (key && !this.work.has(key)) this.calls.set(rootCallId, key);
		} else if (event.type === "tool/result") {
			const { message, step } = event.data;
			const key = this.calls.get(message.source.callId);
			this.calls.delete(message.source.callId);
			if (!key || message.isError || this.countedStep === step || this.work.has(key)) return;
			this.countedStep = step;
			this.work.add(key);
			if (this.work.size >= RECOVERY_STEPS) {
				this.consecutive = 0;
				this.resetWork();
			}
		}
	}
	prepare(turn, step, signal) {
		this.prepared = {
			turn,
			step,
			signal
		};
		this.discarded = void 0;
	}
	start(frame) {
		const pending = this.prepared;
		if (!pending || pending.turn !== frame.turn || pending.step !== frame.step || pending.attempt !== void 0) {
			this.prepared = void 0;
			return;
		}
		pending.attempt = frame.attemptId;
	}
	context() {
		return this.notice;
	}
	wrap(session, goal, request, source, canRedirect) {
		const pending = this.prepared;
		if (!pending || pending.attempt !== void 0 || pending.signal !== request.signal || pending.signal.aborted || !Object.isFrozen(request) || !Object.isFrozen(request.messages)) return source;
		if (!this.initialized) {
			this.initialized = true;
			this.todos = restore(session, goal);
		}
		if (!this.todos || this.redirects >= MAX_REDIRECTS_PER_TURN || this.consecutive >= MAX_CONSECUTIVE_REDIRECTS || this.consecutive > 0 && !this.work.size) return source;
		if (request.toolHistory !== session.toolHistory()) return source;
		const history = session.deriveMessages();
		if (history.length !== request.messages.length || !history.every((message, i) => message === request.messages[i])) return source;
		const stream = pending.stream = Symbol();
		return this.filter(pending, stream, source, this.todos, canRedirect);
	}
	async *filter(pending, stream, source, todos, canRedirect) {
		const id = pending.attempt;
		if (id === void 0 || pending !== this.prepared || pending.stream !== stream) {
			yield* source;
			return;
		}
		const held = [];
		let text = false;
		let passthrough = false;
		for await (const chunk of source) {
			if (passthrough) {
				yield chunk;
				continue;
			}
			if (chunk.type === "tool-call-delta" || chunk.type === "block-start" && chunk.blockType === "tool-call" || chunk.type === "block-end" && chunk.block.type === "tool-call") {
				passthrough = true;
				yield* held;
				held.length = 0;
				yield chunk;
				continue;
			}
			if (chunk.type === "text-delta" && chunk.text.trim() || chunk.type === "block-end" && chunk.block.type === "text" && chunk.block.text.trim()) text = true;
			held.push(chunk);
		}
		if (passthrough) return;
		const finish = held.at(-1);
		if (text && finish?.type === "finish" && finish.reason.kind === "stop" && await canRedirect() && pending === this.prepared && this.todos === todos) {
			this.discarded = {
				id,
				text: reminder(todos)
			};
			for (const chunk of held) if (chunk.type === "usage") yield chunk;
			const { replayState: _replay, ...receipt } = finish;
			yield receipt;
			return;
		}
		yield* held;
	}
	finish(payload) {
		const candidate = this.discarded;
		if (!candidate || candidate.id !== payload.attemptId || payload.reason.kind !== "stop") return;
		this.discarded = void 0;
		return {
			kind: "retry",
			beforeResend: async () => {
				this.redirects++;
				this.consecutive++;
				this.resetWork();
				this.notice = candidate.text;
			}
		};
	}
};
export { GOAL_TODO_CONTINUATION, GoalTodoGuard };

//# sourceMappingURL=goal-todo.js.map