import { z } from "zod";
// src/goal-round-requests.ts
/**
* Per-goal-round model request counts and elapsed time folded from committed Session events.
* One `step/start` is one model request (one step of a turn, including any
* tool loops it drives). Goal rounds begin when the goal-sourced user message
* is admitted inside that step, so the request that admitted it is assigned
* to the new round rather than to the previous one.
* @module dsh-goal-verifier/goal-round-requests
*/
const requestPointSchema = z.object({
	round: z.number().int().positive(),
	startedAt: z.number().optional(),
	endedAt: z.number().optional(),
	requests: z.number().int().nonnegative()
}).strict();
/** Client-visible per-round request counts. */
const goalRoundRequestsViewSchema = z.object({
	initialWork: z.boolean().optional(),
	goalId: z.string().min(1).nullable(),
	rounds: z.array(requestPointSchema).readonly()
}).strict();
/** Persisted state schema; bump `stateVersion` when this or fold semantics change. */
const goalRoundRequestsStateSchema = z.object({
	view: goalRoundRequestsViewSchema,
	activeRound: z.number().int().nonnegative(),
	openStep: z.object({
		turn: z.number().int().positive(),
		step: z.number().int().positive(),
		startedAt: z.number(),
		countedRound: z.number().int().nonnegative().nullable()
	}).strict().nullable()
}).strict();
const NO_ROUNDS = [];
const INITIAL_VIEW = {
	goalId: null,
	rounds: NO_ROUNDS
};
function isPositiveInteger(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function isNonNegativeInteger(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function withRounds(state, rounds) {
	return rounds === state.view.rounds ? state : {
		...state,
		view: {
			...state.view,
			rounds
		}
	};
}
function ensureRounds(rounds, count) {
	if (count <= rounds.length) return rounds;
	const next = rounds.slice();
	for (let round = rounds.length + 1; round <= count; round += 1) next.push({
		round,
		requests: 0
	});
	return next;
}
function changeRoundRequests(rounds, round, delta) {
	if (!isPositiveInteger(round)) return rounds;
	const base = delta > 0 ? ensureRounds(rounds, round) : rounds;
	const current = base[round - 1];
	if (current === void 0) return rounds;
	const requests = current.requests + delta;
	if (requests < 0) return base;
	const next = base.slice();
	next[round - 1] = {
		...current,
		requests
	};
	return next;
}
function finishRound(state, time) {
	const index = state.activeRound - 1;
	const current = state.view.rounds[index];
	if (!current || current.startedAt === void 0 || current.endedAt !== void 0) return state;
	const rounds = state.view.rounds.slice();
	rounds[index] = {
		...current,
		endedAt: Math.max(current.startedAt, time)
	};
	return withRounds(state, rounds);
}
function applyStepStart(state, turn, step, time) {
	if (!isPositiveInteger(turn) || !isPositiveInteger(step)) return state;
	const round = state.activeRound;
	return {
		...round ? withRounds(state, changeRoundRequests(state.view.rounds, round, 1)) : state,
		openStep: {
			turn,
			step,
			startedAt: time,
			countedRound: round || null
		}
	};
}
function applyGoalRound(state, source, time) {
	if (state.view.goalId === null || source.goalId !== state.view.goalId || !isPositiveInteger(source.round)) return state;
	const round = source.round + (state.view.initialWork ? 1 : 0);
	const open = state.openStep;
	const startedAt = open?.startedAt ?? time;
	const next = state.activeRound === round ? state : finishRound(state, startedAt);
	let rounds = ensureRounds(next.view.rounds, round);
	if (open && open.countedRound !== round) {
		if (open.countedRound !== null) rounds = changeRoundRequests(rounds, open.countedRound, -1);
		rounds = changeRoundRequests(rounds, round, 1);
	}
	const point = rounds[round - 1];
	if (point && point.startedAt === void 0) {
		const updated = rounds.slice();
		updated[round - 1] = {
			...point,
			startedAt
		};
		rounds = updated;
	}
	return {
		...withRounds(next, rounds),
		activeRound: round,
		openStep: open && {
			...open,
			countedRound: round
		}
	};
}
function applyGoalChange(state, change, time) {
	if (change.operation === "clear") return {
		...state,
		view: INITIAL_VIEW,
		activeRound: 0,
		openStep: null
	};
	const goalId = change.goal.id;
	const count = isNonNegativeInteger(change.roundsStarted) ? change.roundsStarted : 0;
	if (goalId !== state.view.goalId) {
		const initial = change.operation === "create" && state.openStep !== null && count === 0;
		const view = initial ? {
			goalId,
			initialWork: true,
			rounds: [{
				round: 1,
				requests: 0,
				startedAt: time
			}]
		} : {
			goalId,
			rounds: ensureRounds(NO_ROUNDS, count)
		};
		return {
			...state,
			view,
			activeRound: initial ? 1 : 0,
			openStep: null
		};
	}
	return withRounds(state, ensureRounds(state.view.rounds, count + (state.view.initialWork ? 1 : 0)));
}
/** Pure fold over committed Session events. Unrelated events keep the same state reference. */
function applyGoalRoundRequests(state, event) {
	switch (event.type) {
		case "goal/change": return applyGoalChange(state, event.data, event.time);
		case "turn/start":
		case "turn/end":
			if (!state.openStep && !state.activeRound) return state;
			return {
				...finishRound(state, event.time),
				activeRound: 0,
				openStep: null
			};
		case "step/start": return applyStepStart(state, event.data.turn, event.data.step, event.time);
		case "step/end": return state.openStep?.turn === event.data.turn && state.openStep.step === event.data.step ? {
			...state,
			openStep: null
		} : state;
		case "user/message": {
			const source = event.data.source;
			return source.kind === "goal" ? applyGoalRound(state, source, event.time) : state;
		}
		default: return state;
	}
}
/** Session projection unit serving per-goal-round model request counts to the Web client. */
const goalRoundRequestsProjectionDefinition = {
	key: "goalRoundRequests",
	stateVersion: 2,
	stateSchema: goalRoundRequestsStateSchema,
	init: () => ({
		view: INITIAL_VIEW,
		activeRound: 0,
		openStep: null
	}),
	apply: applyGoalRoundRequests,
	wire: {
		viewSchema: goalRoundRequestsViewSchema,
		view: (state) => state.view,
		summary: false
	}
};
export { applyGoalRoundRequests, goalRoundRequestsProjectionDefinition, goalRoundRequestsStateSchema, goalRoundRequestsViewSchema };

//# sourceMappingURL=goal-round-requests.js.map