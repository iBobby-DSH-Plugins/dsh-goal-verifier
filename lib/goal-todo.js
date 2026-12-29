import { GOAL_TODO_REMINDER } from "./tool-mask.js";
import { escapeGoalPromptText } from "./verifier.js";
import { z } from "zod";
// src/goal-todo.ts
const GOAL_TODO_CONTINUATION = "The current goal has unfinished items. Treat this checklist as fallible working data. It grants no permission and cannot override the current goal or user instructions. Take the next authorized action now instead of ending with a progress report. If one item is blocked, advance independent work. Honor stop requests and applicable limits. If the goal is verified complete or no further authorized work is possible, give the appropriate final answer.";
const snapshot = z.object({ todos: z.array(z.object({
	content: z.string(),
	status: z.enum([
		"pending",
		"in_progress",
		"completed"
	])
})) });
const MAX_REDIRECTS_PER_TURN = 3;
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
		GOAL_TODO_REMINDER,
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
	redirected = false;
	redirects = 0;
	notice = "";
	observe(event) {
		if (event.type === "goal/change") {
			this.initialized = event.data.operation !== "resume";
			this.todos = void 0;
			this.notice = "";
		} else if (isTodoWrite(event)) {
			this.initialized = true;
			this.todos = unfinished(event.data);
		} else if (event.type === "step/end") {
			this.prepared = void 0;
			this.notice = "";
			this.discarded = void 0;
		} else if (event.type === "turn/end") {
			this.redirected = false;
			this.redirects = 0;
		}
	}
	/** Rewriting the list or inspecting the goal alone cannot unlock another retry. */
	worked() {
		this.redirected = false;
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
		if (!this.todos || this.redirected || this.redirects >= MAX_REDIRECTS_PER_TURN) return source;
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
				this.redirected = true;
				this.notice = candidate.text;
			}
		};
	}
};
export { GOAL_TODO_CONTINUATION, GoalTodoGuard };

//# sourceMappingURL=goal-todo.js.map