import { z } from "zod";
// src/plan-contract.ts
const text = z.string().trim().min(1);
const id = text.regex(/^T[0-9]+(?:\.[0-9]+)*$/);
const fields = {
	id,
	status: z.enum([
		"pending",
		"in_progress",
		"completed",
		"blocked"
	]),
	evidence: text.optional(),
	reason: text.optional()
};
function justified(item) {
	return item.status === "completed" === !!item.evidence && item.status === "blocked" === !!item.reason;
}
const updateFields = z.strictObject(fields);
const item = updateFields.extend({ content: text }).refine(justified);
const checklist = z.array(item).refine((items) => {
	try {
		checkedPlan(items);
		return true;
	} catch {
		return false;
	}
});
const updates = z.strictObject({ updates: z.array(updateFields.refine(justified)).min(1).refine((list) => new Set(list.map((t) => t.id)).size === list.length) });
const reviewResult = z.strictObject({ reviews: z.array(z.strictObject({
	id,
	decision: z.enum([
		"confirmed",
		"actionable",
		"partial"
	]),
	reason: text,
	content: text.optional(),
	parts: z.array(z.strictObject({
		content: text,
		reason: text.optional()
	})).min(2).optional()
})).min(1) });
function applyReviews(todos, requested, raw) {
	const { reviews } = reviewResult.parse(raw);
	if (reviews.length !== requested.length || requested.some((key) => !reviews.some((r) => r.id === key))) throw new Error("Missing or unsolicited blocker verdict");
	const next = todos.flatMap((t) => {
		const r = reviews.find((entry) => entry.id === t.id);
		if (!r) return [t];
		if (t.status !== "blocked" || r.content && r.decision !== "actionable" || r.decision === "partial" !== !!r.parts) throw new Error("Invalid blocker revision");
		if (r.decision === "confirmed") return [t];
		if (r.parts) {
			if (!r.parts.some((p) => p.reason) || !r.parts.some((p) => !p.reason)) throw new Error("Incomplete split");
			return r.parts.map((part, i) => ({
				...part,
				id: t.id + "." + (i + 1),
				status: part.reason ? "blocked" : "pending"
			}));
		}
		return [{
			id: t.id,
			content: r.content ?? t.content,
			status: "pending"
		}];
	});
	return {
		todos: checklist.parse(next),
		reviews
	};
}
const proposal = z.object({
	todos: checklist,
	changeReason: text.optional()
});
/** An unchanged objective cannot lose obligations. Preserve the parent ID on
* rewrites; a split replaces it with multiple stable child IDs. */
function reconcile(raw, previous) {
	const plan = proposal.parse(raw);
	let changed = false;
	for (const old of previous) {
		const current = plan.todos.find((t) => t.id === old.id);
		if (!current && plan.todos.filter((t) => t.id.startsWith(old.id + ".")).length < 2) throw new Error("Unaccounted TODO");
		if (!current || current.content !== old.content || current.status !== old.status) changed = true;
	}
	if (changed && !plan.changeReason) throw new Error("Missing plan change reason");
	return plan;
}
/** Only allowlisted categories and syntactically valid IDs can cross the
* diagnostics boundary. Never copy model strings or Zod messages into logs. */
var PlanFault = class extends Error {
	category;
	todoId;
	constructor(category, todoId) {
		super(category);
		this.category = category;
		this.todoId = todoId;
	}
	diagnostic() {
		return {
			validation: this.category,
			todoId: this.todoId && this.todoId.length <= 48 && id.safeParse(this.todoId).success ? this.todoId : void 0
		};
	}
};
const change = z.strictObject({
	id,
	content: text
});
const patch = z.strictObject({
	add: z.array(change),
	update: z.array(change),
	remove: z.array(id),
	changeReason: text
});
function parsePlanData(schema, raw) {
	if (!raw) throw new PlanFault("invalid_json");
	const parsed = schema.safeParse(raw);
	if (parsed.success) return parsed.data;
	const [field, index] = parsed.error.issues[0]?.path ?? [];
	if (typeof field === "string" && typeof index === "number") {
		const list = raw[field];
		const entry = Array.isArray(list) ? list[index] : void 0;
		const key = typeof entry === "string" ? entry : entry?.id;
		throw new PlanFault("invalid_shape", typeof key === "string" ? key : void 0);
	}
	throw new PlanFault("invalid_shape");
}
function checkedPlan(todos, changeReason) {
	if (!todos.length) throw new PlanFault("empty_checklist");
	const ids = /* @__PURE__ */ new Set(), contents = /* @__PURE__ */ new Set();
	for (const t of todos) {
		if (ids.has(t.id)) throw new PlanFault("duplicate_id", t.id);
		if (contents.has(t.content)) throw new PlanFault("duplicate_content", t.id);
		ids.add(t.id);
		contents.add(t.content);
		if (todos.some((child) => child.id.startsWith(t.id + "."))) throw new PlanFault("overlapping_ids", t.id);
	}
	return {
		todos,
		changeReason
	};
}
function initialPlan(raw) {
	const plan = parsePlanData(z.strictObject({
		todos: z.array(item),
		changeReason: text.optional()
	}), raw);
	const invalid = plan.todos.find((t) => t.status !== "pending");
	if (invalid) throw new PlanFault("initial_status", invalid.id);
	return checkedPlan(plan.todos, plan.changeReason);
}
/** A patch has no authority to assign statuses. New or materially revised
* outcomes start pending. Only the host carries forward earlier evidence. */
function revisePlan(raw, prior, extendOnly = false) {
	const { add, update, remove, changeReason } = parsePlanData(patch, raw);
	if (extendOnly && (update.length || remove.length)) throw new PlanFault("addition_only");
	if (extendOnly && !add.length) throw new PlanFault("missing_addition");
	const seen = /* @__PURE__ */ new Set();
	for (const key of [
		...remove,
		...update.map((t) => t.id),
		...add.map((t) => t.id)
	]) {
		if (seen.has(key)) throw new PlanFault("duplicate_id", key);
		seen.add(key);
	}
	const old = new Set(prior.map((t) => t.id));
	for (const key of [...remove, ...update.map((t) => t.id)]) if (!old.has(key)) throw new PlanFault("unknown_id", key);
	for (const t of add) if (old.has(t.id)) throw new PlanFault("existing_id", t.id);
	const pending = (t) => ({
		...t,
		status: "pending"
	});
	return checkedPlan([...prior.filter((t) => !remove.includes(t.id)).map((t) => {
		const replacement = update.find((entry) => entry.id === t.id);
		return replacement && replacement.content !== t.content ? pending(replacement) : t;
	}), ...add.map(pending)], changeReason);
}
export { PlanFault, applyReviews, checklist, initialPlan, proposal, reconcile, reviewResult, revisePlan, updates };

//# sourceMappingURL=plan-contract.js.map