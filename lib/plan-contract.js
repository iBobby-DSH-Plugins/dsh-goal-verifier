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
const checklist = z.array(item).min(1).refine((items) => new Set(items.map((t) => t.id)).size === items.length && new Set(items.map((t) => t.content)).size === items.length && !items.some((parent) => items.some((t) => t.id.startsWith(parent.id + "."))));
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
function reconcile(raw, previous, scopeChanged = false) {
	const plan = proposal.parse(raw);
	let changed = false;
	for (const old of previous) {
		const current = plan.todos.find((t) => t.id === old.id);
		if (!current && !scopeChanged && plan.todos.filter((t) => t.id.startsWith(old.id + ".")).length < 2) throw new Error("Unaccounted TODO");
		if (!current || current.content !== old.content || current.status !== old.status) changed = true;
	}
	if (changed && !plan.changeReason) throw new Error("Missing plan change reason");
	return plan;
}
export { applyReviews, checklist, proposal, reconcile, reviewResult, updates };

//# sourceMappingURL=plan-contract.js.map