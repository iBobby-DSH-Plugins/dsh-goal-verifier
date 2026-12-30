import { managesPlan } from "./tool-mask.js";
import { GOAL_EXECUTION, renderGoalContinuationPrompt, resolveVerifierRoute, runGoalVerifier } from "./verifier.js";
import { createWaitSourcesTracker } from "./wait-sources.js";
import { createVerificationStore } from "./verification-store.js";
import { isDeepStrictEqual } from "node:util";
import { Context } from "@deepseek-ai/cordis";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { drivable, goalExecutionActive, isPlanModeActive } from "./host-contract.js";
import { PendingSummaries, beginStartup, commitCompletedWork, commitHandoff, previewGoalHandoff, recoverHandoffs, summarizeGoalStartup, useGoalCheckpoint } from "./goal-compaction.js";
import { AdjustmentLog, RequestLog } from "./adjustment-log.js";
import { BlockReviewFailed, GoalPlan } from "./goal-plan.js";
import { GoalTodoGuard } from "./goal-todo.js";
import { GoalAdjustments } from "./goal-adjustment.js";
import { ObjectiveDelivery, isObjectiveContext } from "./objective.js";
import { GOAL_FAILURE, safeFailureReason } from "./errors.js";
// src/driver.ts
/**
* Verifier-backed same-session goal round driver.
*
* Replaces @deepseek-ai/dsh-goal-round-driver with:
* 1. Automatic deferral while subagents, background jobs, or active session
*    schedules can wake the agent, plus live status reporting for the Goal bar.
* 2. Plan-mode isolation (never verifies or continues while plan mode is active).
* 3. Text-only three-state post-turn verifier (complete / blocked / continue).
* 4. Preserved CAS, checkpoint, pre-step, cancellation, and teardown race fences.
* @module dsh-goal-verifier/driver
*/
/** Cordis FiberState.ACTIVE numeric value (PENDING=0, LOADING=1, ACTIVE=2). */
const FIBER_STATE_ACTIVE = 2;
const GOAL_EXECUTION_REPLACEMENT = "The earlier instructions from goal-verifier:execution no longer apply. If new execution rules follow, use them for the current goal. Otherwise treat previous objectives, TODOs, handoffs and verifier feedback as history. Follow the user's current request.";
const GOAL_REPEATED_OBSERVATION = "The same tool request returned identical results three or more times in under one second each. Reassess the stopping condition and what can still change. If monitoring is needed, advance the cursor or use a genuine foreground wait. Repetition alone proves neither completion nor a blocker.";
function isGoalRoundSource(source) {
	return source.kind === "goal" && source.round > 0;
}
function sameRound(source, round) {
	return source.goalId === round.goalId && source.revision === round.revision && source.round === round.round;
}
function sameQueued(content, source, attempt) {
	return isGoalRoundSource(source) && sameRound(source, attempt) && isDeepStrictEqual(content, attempt.content);
}
function goalRef(goal) {
	return {
		id: goal.id,
		revision: goal.revision
	};
}
function renderThrown(value) {
	return value instanceof Error ? value.message : String(value);
}
function observeToolResult(state, result) {
	const call = state.pendingTool;
	const previous = state.quickRepeat;
	state.pendingTool = void 0;
	state.quickRepeat = void 0;
	if (!call || call.data.callId !== result.data.message.source.callId || result.time - call.time >= 1e3 || result.time < call.time) return;
	state.quickRepeat = {
		call,
		result,
		count: previous && previous.call.data.turn === call.data.turn && previous.call.data.step + 1 === call.data.step && previous.call.data.name === call.data.name && previous.call.data.arguments === call.data.arguments && previous.result.data.message.isError === result.data.message.isError && isDeepStrictEqual(previous.result.data.message.content, result.data.message.content) ? previous.count + 1 : 1
	};
}
/** Latest completed 1-based Turn number recorded in this session, or 0 if none yet. */
function latestCompletedTurn(session) {
	const events = session.snapshotEvents();
	for (let i = events.length - 1; i >= 0; i -= 1) {
		const event = events[i];
		if (event?.type === "turn/end") {
			const turn = event.data?.turn;
			if (typeof turn === "number" && Number.isSafeInteger(turn) && turn > 0) return turn;
		}
	}
	return 0;
}
/** Conservative loop detection. Repeated observations of a live process are valid progress. */
function repeatedIdleReply(state, turn, verdict) {
	const previous = state.lastIdleReply;
	state.lastIdleReply = void 0;
	const events = state.agent.session.snapshotEvents();
	let automatic = false;
	let text = "";
	for (let i = events.length - 1; i >= 0; i--) {
		const event = events[i];
		if (!event || event.type === "turn/start") break;
		if (event.type === "tool/call" || event.type === "tool/result") return false;
		if (event.type === "user/message") {
			if (isGoalRoundSource(event.data.source)) automatic = true;
			else if (event.data.source.kind === "user") return false;
		}
		if (event.type === "assistant/message") {
			for (const block of event.data.message.content) if (block.type === "text") text += block.text.trim();
		}
	}
	if (!automatic || !text) return false;
	state.lastIdleReply = {
		turn,
		text,
		reason: verdict.reason,
		continuationPrompt: verdict.continuationPrompt
	};
	return previous?.turn === turn - 1 && previous.text === text && previous.reason === verdict.reason && previous.continuationPrompt === verdict.continuationPrompt;
}
/** Snapshot equality ignoring updatedAt timestamp so SSE avoids redundant pushes. */
function sameSnapshot(a, b) {
	if (a === void 0) return false;
	return a.sessionId === b.sessionId && a.goalActive === b.goalActive && a.phase === b.phase && isDeepStrictEqual(a.planning, b.planning) && isDeepStrictEqual(a.items, b.items) && isDeepStrictEqual(a.verifications, b.verifications);
}
function installGoalVerifierDriver(ctx, config, options) {
	const resolveVerifierConfig = typeof config === "function" ? config : () => config;
	const hostSignal = ctx[Context.root].fiber.signal;
	const states = /* @__PURE__ */ new Map();
	const waitSources = createWaitSourcesTracker(ctx);
	const errorLog = new RequestLog((message) => ctx.logger.warn(message), options?.dshHome);
	const adjustmentLog = new AdjustmentLog((message) => ctx.logger.warn(message), options?.dshHome);
	const verificationStore = createVerificationStore({
		...options?.dshHome !== void 0 ? { home: options.dshHome } : {},
		warn: (message) => ctx.logger.warn(message)
	});
	const statusSubscribers = /* @__PURE__ */ new Map();
	let verificationSeq = 0;
	function stateFor(agent) {
		const existing = states.get(agent);
		if (existing !== void 0) return existing;
		const state = {
			agent,
			todo: new GoalTodoGuard(),
			plan: new GoalPlan(ctx, agent, () => activeObjective(state), resolveVerifierConfig, errorLog, options?.dshHome, () => publishStatus(agent.session.id)),
			objective: new ObjectiveDelivery(),
			summaries: new PendingSummaries(errorLog),
			adjustments: new GoalAdjustments(ctx, agent, () => activeObjective(state), resolveVerifierConfig, adjustmentLog, (before, after, impact) => state.plan.adjusted(before, after, impact)),
			attempt: void 0,
			competingQueued: false,
			needsCheckpoint: false,
			requested: false,
			run: void 0,
			stopping: false,
			skipVerifyOnce: false,
			verifyAbort: void 0,
			activeVerification: void 0,
			statusPhase: "idle"
		};
		states.set(agent, state);
		return state;
	}
	function currentGoal(state) {
		if (ctx.agents.get(state.agent.id) !== state.agent) return void 0;
		return ctx.goals.get(state.agent);
	}
	function activeObjective(state) {
		const agent = state.agent;
		if (hostSignal.aborted || state.stopping || agent.session.header.origin === "subagent" || (agent.session.header.delegationDepth ?? 0) > 0) return;
		const goal = currentGoal(state);
		return drivable(goal) && !isPlanModeActive(ctx, agent) ? goal : void 0;
	}
	function readyToDrive(state) {
		return !hostSignal.aborted && ctx.fiber.state === FIBER_STATE_ACTIVE && !state.stopping && ctx.agents.get(state.agent.id) === state.agent && !state.compactionOpen && state.agent.status === "idle" && !state.competingQueued && state.agent.inbox.nextTurn.length === 0;
	}
	function readyAfterCheckpoint(state) {
		return readyToDrive(state) && !state.needsCheckpoint;
	}
	function readTimeline(sessionId) {
		const records = verificationStore.list(sessionId);
		if (!ctx.agents.get(sessionId)) verificationStore.release(sessionId);
		return records;
	}
	function buildSnapshot(sessionId, itemsOverride) {
		const agent = ctx.agents.get(sessionId);
		const records = readTimeline(sessionId);
		const counters = /* @__PURE__ */ new Map();
		const verifications = records.map(({ workSummaries, missingSummaryTurns, ...record }) => {
			const prior = counters.get(record.goalId);
			const sameTurn = prior && prior.turn === record.turn;
			const iteration = sameTurn ? prior.iteration : (prior?.iteration ?? 0) + 1;
			const retryCount = sameTurn ? prior.retryCount + 1 : 0;
			counters.set(record.goalId, {
				turn: record.turn,
				iteration,
				retryCount
			});
			const recovered = agent && record.outcome === "incomplete" && !record.handoffRows && !record.nextAction ? (stateFor(agent).recoveredHandoffs ??= recoverHandoffs(agent.session.snapshotEvents(), records)).get(record.id) : void 0;
			return {
				...record,
				...recovered,
				iteration,
				retryCount,
				...workSummaries?.length ? { compactions: workSummaries.map(({ text, checkpoint, ...metadata }) => metadata) } : record.outcome === "running" ? { compacting: true } : {}
			};
		});
		if (agent === void 0) return {
			sessionId,
			goalActive: false,
			phase: "idle",
			items: [],
			verifications,
			updatedAt: Date.now()
		};
		const state = stateFor(agent);
		let goal;
		try {
			goal = ctx.goals.get(agent);
		} catch {
			goal = void 0;
		}
		if (!drivable(goal)) return {
			sessionId,
			goalActive: false,
			phase: "idle",
			items: [],
			verifications,
			updatedAt: Date.now()
		};
		const planning = state.plan.progress;
		if (planning && planning.goalId === goal.id) return {
			sessionId,
			goalActive: true,
			phase: "planning",
			planning,
			items: [],
			verifications,
			updatedAt: Date.now()
		};
		const liveItems = itemsOverride ?? waitSources.snapshotSync(agent);
		let phase = state.statusPhase;
		let items = [];
		if (state.verifyAbort !== void 0 && phase === "verifying") {
			phase = "verifying";
			items = [];
		} else if (liveItems.length > 0 && (agent.status === "idle" || phase === "waiting")) {
			phase = "waiting";
			items = liveItems;
		} else {
			phase = "idle";
			items = [];
		}
		return {
			sessionId,
			goalActive: true,
			phase,
			items,
			verifications,
			updatedAt: Date.now()
		};
	}
	function publishStatus(sessionId, itemsOverride) {
		const subscribers = statusSubscribers.get(sessionId);
		if (!subscribers) return;
		const snapshot = buildSnapshot(sessionId, itemsOverride);
		const previous = subscribers.last;
		subscribers.last = ctx.agents.get(sessionId) ? snapshot : void 0;
		if (sameSnapshot(previous, snapshot)) return;
		for (const listener of [...subscribers.listeners]) try {
			listener(snapshot);
		} catch (error) {
			ctx.logger.warn(`goal-verifier: status subscriber error: ${renderThrown(error)}`);
		}
	}
	function setDriverStatus(state, phase, items = []) {
		state.statusPhase = phase;
		publishStatus(state.agent.session.id, items);
	}
	function beginVerificationRecord(state, goal, route) {
		const sessionId = state.agent.session.id;
		const iteration = verificationStore.nextIteration(sessionId, goal.id);
		const turn = latestCompletedTurn(state.agent.session);
		const startedAt = Date.now();
		verificationSeq += 1;
		const record = {
			id: `${goal.id}:iter:${iteration}:${startedAt}:${verificationSeq}`,
			goalId: goal.id,
			revision: goal.revision,
			iteration,
			turn,
			outcome: "running",
			...route?.provider ? { provider: route.provider } : {},
			...route?.model ? { model: route.model } : {},
			...route?.reasoningEffort ? { reasoningEffort: String(route.reasoningEffort) } : {},
			startedAt
		};
		state.activeVerification = record;
		verificationStore.upsert(sessionId, record, false);
		return record;
	}
	function settleVerificationRecord(state, recordId, patch) {
		const active = state.activeVerification;
		if (active === void 0 || active.id !== recordId) return;
		state.activeVerification = void 0;
		const finishedAt = Math.max(active.startedAt, Date.now());
		const settled = {
			...active,
			outcome: patch.outcome,
			...patch.provider ? { provider: patch.provider } : {},
			...patch.model ? { model: patch.model } : {},
			...patch.continuationPrompt ? { continuationPrompt: patch.continuationPrompt } : {},
			...patch.reason ? { reason: patch.reason } : {},
			finishedAt
		};
		verificationStore.upsert(state.agent.session.id, settled, true);
		publishStatus(state.agent.session.id);
		return settled;
	}
	function abortVerification(state) {
		const active = state.activeVerification;
		const controller = state.verifyAbort;
		if (controller === void 0 && active === void 0) return;
		state.verifyAbort = void 0;
		if (active !== void 0) settleVerificationRecord(state, active.id, { outcome: "cancelled" });
		controller?.abort();
		if (state.statusPhase === "verifying") setDriverStatus(state, "idle", []);
	}
	function disarm(state) {
		state.plan.cancel();
		state.startupAbort?.abort();
		state.adjustments.invalidate();
		state.summaries.clear();
		abortVerification(state);
		try {
			if (currentGoal(state)?.activation === "armed") ctx.goals.disarm(state.agent);
		} catch (error) {
			ctx.logger.warn(`goal-verifier: could not disarm agent "${state.agent.id}": ${renderThrown(error)}`);
		}
		setDriverStatus(state, "idle", []);
	}
	function restoreOtherClaimed(agent, messages, messageId) {
		const retained = messages.filter((message) => message.id !== messageId && !(message.source.kind === "goal" && message.source.round === 0));
		for (const message of retained.toReversed()) {
			if (agent.inbox.nextStep.some((candidate) => candidate.id === message.id) || agent.inbox.nextTurn.some((candidate) => candidate.id === message.id)) continue;
			agent.inbox.prepend("next-step", message);
		}
	}
	function queueContinuationRound(state, goal, handoff) {
		const { agent } = state;
		if (goal.roundsStarted >= goal.maxGoalRounds) {
			ctx.goals.block(agent, goalRef(goal), {
				code: "round-limit",
				message: `Goal reached its configured limit of ${goal.maxGoalRounds} rounds.`
			});
			setDriverStatus(state, "idle", []);
			return;
		}
		const round = goal.roundsStarted + 1;
		const content = renderGoalContinuationPrompt(goal, round, handoff !== void 0);
		const message = createUserMessage({
			content,
			source: {
				kind: "goal",
				goalId: goal.id,
				revision: goal.revision,
				round
			}
		});
		state.attempt = {
			goalId: goal.id,
			revision: goal.revision,
			round,
			messageId: message.id,
			content,
			handoff,
			phase: "queued",
			cancelled: false,
			stale: false
		};
		setDriverStatus(state, "idle", []);
		try {
			if (!hostSignal.aborted) agent.followup(message);
		} catch (error) {
			state.attempt = void 0;
			ctx.logger.warn(`goal-verifier: could not queue round ${round} for agent "${agent.id}": ${renderThrown(error)}`);
			const latest = currentGoal(state);
			if (latest !== void 0 && latest.id === goal.id && latest.revision === goal.revision && drivable(latest)) ctx.goals.block(agent, goalRef(latest), {
				code: "queue-failed",
				message: `Could not queue goal round ${round}: ${renderThrown(error)}`
			});
		}
	}
	async function drive(state) {
		const { agent } = state;
		if (!readyToDrive(state)) {
			if (agent.status !== "idle") setDriverStatus(state, "idle", []);
			return;
		}
		if (state.needsCheckpoint) {
			state.needsCheckpoint = false;
			try {
				await ctx.sessions.flush(agent.session);
			} catch (error) {
				ctx.logger.warn(`goal-verifier: durability checkpoint failed for agent "${agent.id}": ${renderThrown(error)}`);
				disarm(state);
				return;
			}
			if (!readyAfterCheckpoint(state)) return;
		}
		if (state.attempt !== void 0) {
			state.attempt = void 0;
			state.needsCheckpoint = true;
			state.requested = true;
			return;
		}
		await state.adjustments.settle();
		if (!readyAfterCheckpoint(state)) return;
		const goal = currentGoal(state);
		if (!drivable(goal)) {
			setDriverStatus(state, "idle", []);
			return;
		}
		if (isPlanModeActive(ctx, agent)) {
			setDriverStatus(state, "idle", []);
			return;
		}
		const waiting = await waitSources.collect(agent).catch(() => void 0);
		if (!readyAfterCheckpoint(state)) return;
		const goalAfterWaitCheck = currentGoal(state);
		if (!drivable(goalAfterWaitCheck) || goalAfterWaitCheck.id !== goal.id || goalAfterWaitCheck.revision !== goal.revision) {
			state.requested = true;
			return;
		}
		if (!activeObjective(state)) return;
		if (!waiting) {
			ctx.logger.warn(GOAL_FAILURE.schedules);
			disarm(state);
			return;
		}
		if (waiting.length > 0) {
			setDriverStatus(state, "waiting", waiting);
			return;
		}
		let retry;
		if (state.skipVerifyOnce) {
			const events = agent.session.snapshotEvents();
			const last = events.findLastIndex((e) => e.type === "goal/change");
			const change = events[last];
			if (change?.type === "goal/change" && change.data.operation === "resume") {
				const failed = verificationStore.list(agent.session.id).at(-1);
				const previous = events.slice(0, last).findLast((e) => e.type === "goal/change");
				const blocked = previous?.type === "goal/change" && previous.data.operation === "block" && previous.data.goal.blockedReason?.code === "verifier-invalid-output";
				if (failed?.outcome === "failed" && failed.goalId === goal.id && failed.revision + (blocked ? 2 : 1) === goal.revision && failed.turn === latestCompletedTurn(agent.session)) retry = failed;
				const startup = events.findLastIndex((e) => e.type === "compaction/end" && e.data.error === GOAL_FAILURE.startup);
				if (startup >= 0 && !events.slice(startup + 1).some((e) => e.type === "compaction/start" || e.type === "assistant/message" || e.type === "goal/change" && e.data.operation === "create")) state.startupGoal = goal.id;
			}
		}
		if (!retry && (state.skipVerifyOnce || state.objective.changed(agent.session, goalAfterWaitCheck))) {
			state.skipVerifyOnce = false;
			queueContinuationRound(state, goalAfterWaitCheck);
			return;
		}
		state.skipVerifyOnce = false;
		if (retry) state.summaries.restore(ctx, agent, retry);
		const resolvedConfig = resolveVerifierConfig();
		const activeRecord = beginVerificationRecord(state, goalAfterWaitCheck, resolveVerifierRoute(agent, resolvedConfig));
		const abortController = new AbortController();
		state.verifyAbort = abortController;
		setDriverStatus(state, "verifying", []);
		let outcome;
		try {
			const { signal } = abortController;
			const cancelled = new Promise((resolve) => {
				if (signal.aborted) resolve(void 0);
				else signal.addEventListener("abort", () => resolve(void 0), { once: true });
			});
			outcome = await Promise.race([cancelled, (async () => {
				const { workSummaries, missingSummaryTurns, failure } = await state.summaries.collect();
				if (signal.aborted || state.activeVerification?.id !== activeRecord.id) return;
				const record = {
					...activeRecord,
					startedAt: Date.now(),
					workSummaries,
					missingSummaryTurns
				};
				state.activeVerification = record;
				if (failure) throw failure.error;
				if (!workSummaries.length) throw new Error("No completed Goal work to verify");
				verificationStore.upsert(agent.session.id, record, false);
				publishStatus(agent.session.id);
				return runGoalVerifier(ctx, agent, goalAfterWaitCheck, resolvedConfig, signal, verificationStore.list(agent.session.id), errorLog, managesPlan(agent) ? state.plan.snapshot(goalAfterWaitCheck) : void 0);
			})()]);
		} catch (error) {
			const reason = safeFailureReason(error instanceof Error ? error.message : void 0, GOAL_FAILURE.summary);
			settleVerificationRecord(state, activeRecord.id, {
				outcome: abortController.signal.aborted ? "cancelled" : "failed",
				...abortController.signal.aborted ? {} : { reason }
			});
			throw new Error(reason);
		} finally {
			if (state.verifyAbort === abortController) state.verifyAbort = void 0;
		}
		if (!outcome || abortController.signal.aborted || !readyAfterCheckpoint(state)) {
			settleVerificationRecord(state, activeRecord.id, { outcome: "cancelled" });
			setDriverStatus(state, "idle", []);
			return;
		}
		const latest = currentGoal(state);
		if (!drivable(latest) || latest.id !== goalAfterWaitCheck.id || latest.revision !== goalAfterWaitCheck.revision) {
			settleVerificationRecord(state, activeRecord.id, { outcome: "cancelled" });
			setDriverStatus(state, "idle", []);
			return;
		}
		const postVerifyWaiting = await waitSources.collect(agent).catch(() => void 0);
		if (!readyAfterCheckpoint(state) || state.activeVerification?.id !== activeRecord.id || !drivable(currentGoal(state)) || isPlanModeActive(ctx, agent)) {
			settleVerificationRecord(state, activeRecord.id, { outcome: "cancelled" });
			return;
		}
		if (!postVerifyWaiting) {
			settleVerificationRecord(state, activeRecord.id, {
				outcome: "failed",
				reason: GOAL_FAILURE.schedules
			});
			disarm(state);
			return;
		}
		if (postVerifyWaiting.length > 0) {
			settleVerificationRecord(state, activeRecord.id, { outcome: "cancelled" });
			setDriverStatus(state, "waiting", postVerifyWaiting);
			return;
		}
		if (!outcome.ok) {
			if (outcome.kind === "aborted") {
				settleVerificationRecord(state, activeRecord.id, { outcome: "cancelled" });
				setDriverStatus(state, "idle", []);
				return;
			}
			settleVerificationRecord(state, activeRecord.id, {
				outcome: "failed",
				reason: outcome.message
			});
			if (outcome.kind === "transport-error" || outcome.kind === "no-route") {
				ctx.logger.warn(`goal-verifier: verification failed (${outcome.kind}) for "${agent.id}": ${outcome.message}`);
				disarm(state);
				return;
			}
			ctx.logger.warn(`goal-verifier: invalid verifier output for "${agent.id}": ${outcome.message}`);
			ctx.goals.block(agent, goalRef(latest), {
				code: "verifier-invalid-output",
				message: outcome.message
			});
			setDriverStatus(state, "idle", []);
			return;
		}
		const { verdict } = outcome;
		if (verdict.plan) try {
			state.plan.accept(latest, verdict.plan);
		} catch {
			settleVerificationRecord(state, activeRecord.id, {
				outcome: "failed",
				reason: GOAL_FAILURE.verification
			});
			disarm(state);
			return;
		}
		state.summaries.clear();
		if (verdict.decision === "complete") {
			ctx.logger.info(`goal-verifier: marking goal "${latest.id}" complete`);
			const completed = settleVerificationRecord(state, activeRecord.id, {
				outcome: "complete",
				provider: outcome.provider,
				model: outcome.model,
				reason: verdict.reason
			});
			ctx.goals.complete(agent, goalRef(latest));
			if (completed && readyToDrive(state) && currentGoal(state)?.id === latest.id) try {
				const checkpoint = commitCompletedWork(ctx, agent.session, completed);
				if (checkpoint !== void 0) verificationStore.upsert(agent.session.id, {
					...completed,
					completionCheckpoint: checkpoint
				});
				else ctx.logger.warn("goal-verifier: no matching completion summary for " + agent.id + ", keeping current history");
			} catch (error) {
				ctx.logger.warn("goal-verifier: completion checkpoint failed for " + agent.id + ": " + renderThrown(error));
			}
			setDriverStatus(state, "idle", []);
			return;
		}
		if (verdict.decision === "blocked") {
			ctx.logger.info(`goal-verifier: marking goal "${latest.id}" blocked`);
			settleVerificationRecord(state, activeRecord.id, {
				outcome: "blocked",
				provider: outcome.provider,
				model: outcome.model,
				reason: verdict.reason
			});
			ctx.goals.block(agent, goalRef(latest), {
				code: "verifier-blocked",
				message: verdict.reason
			});
			setDriverStatus(state, "idle", []);
			return;
		}
		if (latest.roundsStarted >= latest.maxGoalRounds) {
			settleVerificationRecord(state, activeRecord.id, {
				outcome: "blocked",
				provider: outcome.provider,
				model: outcome.model,
				reason: `Goal reached its configured limit of ${latest.maxGoalRounds} rounds. ${verdict.reason}`
			});
			queueContinuationRound(state, latest);
			return;
		}
		if (repeatedIdleReply(state, activeRecord.turn, verdict)) {
			const message = `Two automatic rounds repeated the same reply and handoff without using tools. ${verdict.reason}`;
			settleVerificationRecord(state, activeRecord.id, {
				outcome: "blocked",
				reason: message
			});
			ctx.goals.block(agent, goalRef(latest), {
				code: "verifier-no-progress",
				message
			});
			setDriverStatus(state, "idle");
			return;
		}
		settleVerificationRecord(state, activeRecord.id, {
			outcome: "incomplete",
			continuationPrompt: verdict.continuationPrompt,
			provider: outcome.provider,
			model: outcome.model,
			reason: verdict.reason
		});
		queueContinuationRound(state, latest, {
			recordId: activeRecord.id,
			provider: outcome.provider,
			model: outcome.model,
			continuationPrompt: verdict.continuationPrompt
		});
	}
	function requestDrive(state) {
		if (hostSignal.aborted || state.stopping) return;
		state.requested = true;
		if (state.run !== void 0) return;
		let run;
		try {
			run = ctx.agents.withoutInitiator(async () => {
				while (state.requested && !state.stopping) {
					state.requested = false;
					try {
						await drive(state);
					} catch (error) {
						ctx.logger.warn(`goal-verifier: driver failed for agent "${state.agent.id}": ${renderThrown(error)}`);
						disarm(state);
					}
				}
			});
		} catch (error) {
			ctx.logger.warn(`goal-verifier: could not start driver for agent "${state.agent.id}": ${renderThrown(error)}`);
			disarm(state);
			return;
		}
		state.run = run;
		const retire = () => {
			state.run = void 0;
			if (state.requested && !state.stopping) requestDrive(state);
		};
		run.then(retire, (error) => {
			ctx.logger.warn(`goal-verifier: driver task rejected for agent "${state.agent.id}": ${renderThrown(error)}`);
			disarm(state);
			retire();
		});
	}
	const prompt = ctx.get("systemPrompt");
	prompt?.section({
		name: "goal-verifier:execution",
		replacement: GOAL_EXECUTION_REPLACEMENT,
		retirement: GOAL_EXECUTION_REPLACEMENT,
		order: prompt.getSectionOrder("TOOL_GOAL") + 1,
		text: ({ agent } = {}) => {
			return agent && goalExecutionActive(ctx, agent) ? GOAL_EXECUTION : "";
		}
	});
	prompt?.context({
		name: "goal-todo-continuation",
		order: 1e3,
		required: true,
		interpolate: false,
		text: ({ agent } = {}) => {
			const state = agent && states.get(agent);
			return state && activeObjective(state) ? state.todo.context() : "";
		}
	});
	prompt?.section({
		name: "goal-verifier:repeated-observation",
		order: prompt.getSectionOrder("TOOL_GOAL") + 2,
		text: ({ agent } = {}) => {
			if (!agent || (states.get(agent)?.quickRepeat?.count ?? 0) < 3 || !drivable(ctx.goals.get(agent)) || isPlanModeActive(ctx, agent)) return "";
			return GOAL_REPEATED_OBSERVATION;
		}
	});
	ctx.effect(function* () {
		const offWaitChange = waitSources.onChange((sessionId) => {
			if (sessionId !== void 0) {
				const agent = ctx.agents.get(sessionId);
				if (agent === void 0) {
					publishStatus(sessionId);
					return;
				}
				const state = stateFor(agent);
				publishStatus(sessionId);
				if (agent.status === "idle") requestDrive(state);
				return;
			}
			for (const agent of ctx.agents.list()) {
				const state = stateFor(agent);
				publishStatus(agent.session.id);
				if (agent.status === "idle") requestDrive(state);
			}
		});
		ctx.on("agent/error", ({ agent }) => {
			disarm(stateFor(agent));
		});
		ctx.on("agent/disposed", ({ agent }) => {
			const state = states.get(agent);
			state?.plan.cancel();
			state?.startupAbort?.abort();
			state?.adjustments.invalidate();
			state?.summaries.clear();
			if (state !== void 0) abortVerification(state);
			states.delete(agent);
			verificationStore.release(agent.session.id);
			publishStatus(agent.session.id);
		});
		ctx.on("agent/created", ({ agent }) => {
			const state = stateFor(agent);
			state.attempt = void 0;
			state.competingQueued = false;
			state.needsCheckpoint = false;
			state.skipVerifyOnce = false;
		});
		ctx.on("agent/status", ({ agent, status }) => {
			const state = stateFor(agent);
			if (status !== "idle") {
				state.skipVerifyOnce = false;
				abortVerification(state);
				setDriverStatus(state, "idle", []);
				return;
			}
			state.competingQueued = false;
			const attempt = state.attempt;
			const goal = currentGoal(state);
			const pause = attempt !== void 0 && (attempt.phase === "queued" || attempt.phase === "claimed" || attempt.cancelled) && drivable(goal) && attempt.goalId === goal.id && attempt.revision === goal.revision;
			if (pause || attempt?.phase === "queued") {
				state.attempt = void 0;
				try {
					if (attempt.phase === "queued") agent.inbox.remove(attempt.messageId);
					if (pause && goal !== void 0) ctx.goals.pause(agent, goalRef(goal));
				} catch (error) {
					ctx.logger.warn(`goal-verifier: could not settle cancelled goal round for agent "${agent.id}": ${renderThrown(error)}`);
					disarm(state);
				}
			}
			requestDrive(state);
		});
		ctx.on("goal/changed", ({ agent, change }) => {
			const state = stateFor(agent);
			state.needsCheckpoint = true;
			state.lastIdleReply = void 0;
			state.plan.cancel();
			state.startupAbort?.abort();
			if (change.operation === "create") state.startupGoal = change.ref.id;
			if (change.operation === "clear") {
				state.startupGoal = void 0;
				state.plan.clearView(change.ref.id);
			}
			state.adjustments.invalidate(change.operation === "edit");
			if (change.operation !== "edit" || agent.status === "idle") state.summaries.clear();
			abortVerification(state);
			const clear = change.operation === "clear";
			if (clear) state.skipVerifyOnce = false;
			if ((change.operation === "pause" || clear && state.automaticTurnGoal === change.ref.id) && agent.status === "running" && ctx.agents.currentInitiator() !== agent) agent.cancel({ kind: "user" }, { keepInbox: true });
			if ((change.operation === "create" || change.operation === "resume" || change.operation === "edit") && agent.status === "idle") state.skipVerifyOnce = true;
			publishStatus(agent.session.id);
			requestDrive(state);
		});
		ctx.on("goal/activation-changed", ({ sessionId, goal }) => {
			const agent = ctx.agents.get(sessionId);
			const state = agent && states.get(agent);
			if (state && goal?.activation !== "armed") {
				state.plan.cancel();
				state.startupAbort?.abort();
				state.adjustments.invalidate();
				state.summaries.clear();
				abortVerification(state);
			}
			publishStatus(sessionId);
		});
		ctx.on("agent/inbox/inserted", ({ agent, message }) => {
			const state = stateFor(agent);
			if (message.source.kind === "user") state.adjustments.queuedInput(message.id);
			if (!agent.inbox.nextTurn.some((candidate) => candidate.id === message.id)) return;
			const attempt = state.attempt;
			if (attempt !== void 0 && sameQueued(message.content, message.source, attempt)) return;
			state.competingQueued = true;
			state.skipVerifyOnce = false;
			abortVerification(state);
			if (attempt?.phase === "queued") attempt.stale = true;
		});
		ctx.on("agent/inbox/claimed", ({ agent, message }) => {
			const attempt = stateFor(agent).attempt;
			if (attempt !== void 0 && sameQueued(message.content, message.source, attempt)) attempt.phase = "claimed";
		});
		ctx.on("agent/inbox/discarded", ({ agent, message }) => {
			const state = stateFor(agent);
			if (message.source.kind === "user") state.adjustments.discardedInput(message.id);
			const attempt = state.attempt;
			if (attempt !== void 0 && sameQueued(message.content, message.source, attempt)) attempt.cancelled = true;
		});
		ctx.on("session/event", (session, event) => {
			const agent = ctx.agents.get(session.id);
			if (agent === void 0 || agent.session !== session) return;
			const state = stateFor(agent);
			if (event.type !== "plan/mode") {
				if (event.type === "turn/start" || event.type === "todo/write") state.plan.replacedView();
				state.todo.observe(event);
				state.objective.observe(event, session);
				if (event.type === "compaction/start") state.compactionOpen = event.data.turn === null ? "manual" : "automatic";
				if (event.type === "compaction/end") {
					state.compactionOpen = void 0;
					if (event.data.turn === null && state.needsCheckpoint) agent.whenIdle().then(() => {
						if (states.get(agent) === state && state.needsCheckpoint && !state.stopping) requestDrive(state);
					});
				}
			}
			if (event.type === "turn/end" || event.type === "user/message" || event.type === "goal/change" || event.type === "plan/mode") {
				state.pendingTool = void 0;
				state.quickRepeat = void 0;
			}
			switch (event.type) {
				case "tool/call":
					if (agent.session.header.origin !== "subagent" && !agent.session.header.delegationDepth && drivable(currentGoal(state)) && !isPlanModeActive(ctx, agent)) state.pendingTool = event;
					return;
				case "tool/result":
					observeToolResult(state, event);
					return;
				case "plan/mode":
					state.plan.cancel();
					state.adjustments.invalidate();
					abortVerification(state);
					queueMicrotask(() => {
						if (states.get(agent) === state && agent.status === "idle") requestDrive(state);
					});
					return;
				case "user/message": {
					if (event.data.source.kind === "goal-plan") state.plan.delivered(event.data.source.receipt);
					if (event.surfaceOp === "append" && event.data.source.kind === "user") state.adjustments.enqueue(event.data.id, event.data.content.flatMap((b) => b.type === "text" ? [b.text] : []).join("\n"));
					const data = event.data;
					if (state.attempt !== void 0 && data.id === state.attempt.messageId) {
						state.attempt.phase = "admitted";
						state.automaticTurnGoal = state.attempt.goalId;
						const { handoff, checkpoint } = state.attempt;
						if (handoff && checkpoint !== void 0) {
							const record = verificationStore.list(session.id).find((item) => item.id === handoff.recordId);
							if (record) {
								verificationStore.upsert(session.id, {
									...record,
									handoffRows: {
										checkpoint,
										trigger: event.seq
									}
								});
								publishStatus(session.id);
							}
						}
					}
					return;
				}
				case "turn/end": {
					state.automaticTurnGoal = void 0;
					if (event.data.reason.kind === "completed" && activeObjective(state)) state.summaries.capture(ctx, agent, event.data.turn);
					const data = event.data;
					if (data.reason?.kind === "max-tokens") {
						disarm(state);
						return;
					}
					if (data.reason?.kind !== "aborted") return;
					if (data.reason.reason?.kind === "disposed") {
						disarm(state);
						return;
					}
					if (state.attempt?.phase === "claimed" || state.attempt?.phase === "admitted") state.attempt.cancelled = true;
					else disarm(state);
					return;
				}
				default: return;
			}
		});
		function validReservation(state, content, source) {
			const attempt = state.attempt;
			const goal = currentGoal(state);
			return !hostSignal.aborted && ctx.fiber.state === FIBER_STATE_ACTIVE && !state.stopping && attempt !== void 0 && attempt.phase === "claimed" && !attempt.stale && sameQueued(content, source, attempt) && goal !== void 0 && goal.id === source.goalId && goal.revision === source.revision && drivable(goal) && !isPlanModeActive(ctx, state.agent) && source.round === goal.roundsStarted + 1;
		}
		ctx.on("agent/assistant-stream", ({ agent, frame }) => {
			if (frame.type === "start") states.get(agent)?.todo.start(frame);
		});
		ctx.on("agent/request-finish", async (payload, next) => states.get(payload.agent)?.todo.finish(payload) ?? next(), { prepend: true });
		ctx.on("llm/stream", (request, next) => {
			if (request.purpose === "compaction" && request.sessionId) {
				const agent = ctx.agents.get(request.sessionId);
				const state = agent && states.get(agent);
				if (state?.compactionOpen === "automatic" && activeObjective(state)) useGoalCheckpoint(request);
			}
			if (!prompt || !request.sessionId || request.purpose !== void 0) return next();
			const agent = ctx.agents.get(request.sessionId);
			const state = agent && states.get(agent);
			const goal = state && activeObjective(state);
			if (!agent || !state || !goal) return next();
			return state.todo.wrap(agent.session, goal, request, next(), async () => {
				if (request.signal?.aborted || agent.inbox.nextStep.length || agent.inbox.nextTurn.length) return false;
				await state.adjustments.settle(request.signal);
				try {
					if ((await waitSources.collect(agent)).length) return false;
				} catch {
					return false;
				}
				const current = activeObjective(state);
				return !request.signal?.aborted && states.get(agent) === state && !state.compactionOpen && !agent.inbox.nextStep.length && !agent.inbox.nextTurn.length && current?.id === goal.id && current.revision === goal.revision;
			}, managesPlan(agent) ? state.plan.actionable(goal) : void 0);
		}, { prepend: true });
		ctx.on("agent/turn-stopping", async ({ agent, signal }) => {
			const state = stateFor(agent);
			await state.adjustments.settle(signal);
			if (signal.aborted || state.compactionOpen || agent.inbox.nextStep.length || agent.inbox.nextTurn.length) return;
			const goal = activeObjective(state);
			if (goal && state.objective.changed(agent.session, goal)) {
				const message = state.objective.propose(agent.session, goal);
				if (message) agent.inject(message);
			}
		});
		async function withObjective(agent, decision, turn, signal, replacingHistory = false) {
			if (decision.kind !== "enter") return decision;
			const state = stateFor(agent);
			const messages = decision.messages.filter((message) => !isObjectiveContext(message) && message.source.kind !== "goal-plan");
			let goal = activeObjective(state);
			let notice = goal && state.objective.propose(agent.session, goal, replacingHistory);
			let plan;
			while (goal && managesPlan(agent) && !signal.aborted) {
				try {
					plan = await state.plan.prepare(goal, turn, signal, replacingHistory || !!notice);
				} catch (error) {
					if (signal.aborted) return decision;
					const current = activeObjective(state);
					if (current?.id === goal.id && current.revision === goal.revision) {
						disarm(state);
						if (messages.some((m) => isGoalRoundSource(m.source))) return { kind: "reject" };
						if (error instanceof BlockReviewFailed) throw new Error("Goal blocker review failed. Resume the goal to retry.");
						throw new Error("Goal checklist planning failed. Resume the goal to retry.");
					}
				}
				const current = activeObjective(state);
				if (current?.id === goal.id && current.revision === goal.revision) break;
				if (current?.id !== goal.id && replacingHistory) return decision;
				goal = current;
				notice = goal && state.objective.propose(agent.session, goal, replacingHistory);
				plan = void 0;
			}
			if (notice) {
				const index = messages.findIndex((message) => isGoalRoundSource(message.source));
				messages.splice(index < 0 ? messages.length : index, 0, notice);
			}
			if (plan) messages.push(plan);
			return {
				...decision,
				messages
			};
		}
		async function prepareStartup(state, turn, signal) {
			const { agent } = state;
			const session = agent.session;
			const initial = activeObjective(state);
			if (!initial || state.startupGoal !== initial.id || signal.aborted) return;
			const nodes = [...session.surface.nodes];
			if (!nodes.length || nodes.length === 1 && session.eventAt(nodes[0])?.type === "system/message") {
				state.startupGoal = void 0;
				return;
			}
			const opening = beginStartup(session, turn);
			let committed = false;
			let failure = "Goal startup cancelled";
			try {
				while (!signal.aborted) {
					const goal = activeObjective(state);
					if (!goal || goal.id !== initial.id || state.startupGoal !== goal.id) return;
					const controller = state.startupAbort = new AbortController();
					const combined = AbortSignal.any([signal, controller.signal]);
					const cancelled = new Promise((resolve) => combined.addEventListener("abort", () => resolve(void 0), { once: true }));
					const request = ctx.agents.withoutInitiator(() => summarizeGoalStartup(ctx, agent, combined, goal.objective, errorLog));
					const handoff = await Promise.race([cancelled, request]).catch((error) => {
						if (!combined.aborted) throw error;
					});
					const current = activeObjective(state);
					if (!current || current.id !== goal.id || signal.aborted) return;
					if (current.revision !== goal.revision) continue;
					if (!handoff || combined.aborted) return;
					if (!isDeepStrictEqual(nodes, session.surface.nodes)) throw new Error("History changed during Goal startup");
					commitHandoff(ctx, session, turn, handoff, opening);
					committed = true;
					state.startupGoal = void 0;
					return;
				}
			} catch (error) {
				failure = GOAL_FAILURE.startup;
				disarm(state);
				throw error;
			} finally {
				state.startupAbort = void 0;
				if (!committed) session.append("compaction/end", {
					...opening.data,
					error: failure
				});
			}
		}
		ctx.on("agent/pre-step", async ({ agent, messages, signal, turn }, next) => {
			const submitted = messages.find((message) => isGoalRoundSource(message.source));
			if (submitted === void 0) {
				const state = stateFor(agent);
				if (state.startupGoal) await prepareStartup(state, turn, signal);
				const decision = await next();
				return signal.aborted ? decision : withObjective(agent, decision, turn, signal);
			}
			const { content, source } = submitted;
			const state = stateFor(agent);
			let valid = false;
			try {
				valid = validReservation(state, content, source);
				if (valid && state.startupGoal && !state.attempt?.handoff) {
					await prepareStartup(state, turn, signal);
					valid = !signal.aborted && validReservation(state, content, source);
				}
			} catch (error) {
				valid = false;
				ctx.logger.warn(`goal-verifier: pre-step check failed for agent "${agent.id}": ${renderThrown(error)}`);
				disarm(state);
			}
			if (!valid) {
				const attempt = state.attempt;
				if (attempt !== void 0 && sameRound(source, attempt)) {
					attempt.stale = true;
					state.attempt = void 0;
				}
				restoreOtherClaimed(agent, messages, submitted.id);
				requestDrive(state);
				return { kind: "reject" };
			}
			const admitted = state.attempt;
			const prepared = admitted?.handoff ? {
				turn,
				nodes: [...agent.session.surface.nodes]
			} : void 0;
			let decision;
			try {
				decision = admitted?.handoff ? await previewGoalHandoff(agent.session, next) : await next();
			} catch (error) {
				if (signal.aborted) throw error;
				state.attempt = void 0;
				requestDrive(state);
				throw error;
			}
			if (signal.aborted) {
				if (decision.kind === "enter") restoreOtherClaimed(agent, decision.messages, submitted.id);
				return decision;
			}
			if (decision.kind === "reject") {
				state.attempt = void 0;
				const goal = currentGoal(state);
				if (goal !== void 0 && goal.id === source.goalId && goal.revision === source.revision && drivable(goal)) ctx.goals.block(agent, goalRef(goal), {
					code: "prompt-rejected",
					message: "Goal round was rejected before entering its step."
				});
				return decision;
			}
			try {
				valid = admitted !== void 0 && state.attempt === admitted && validReservation(state, content, source) && decision.messages.some((message) => message.id === submitted.id && sameQueued(message.content, message.source, admitted));
			} catch (error) {
				ctx.logger.warn(`goal-verifier: post-decision check failed for agent "${agent.id}": ${renderThrown(error)}`);
				disarm(state);
				valid = false;
			}
			if (!valid) {
				state.attempt = void 0;
				restoreOtherClaimed(agent, decision.messages, submitted.id);
				requestDrive(state);
				return { kind: "reject" };
			}
			const ready = await withObjective(agent, {
				...decision,
				startsRequestSeries: true
			}, turn, signal, !!admitted?.handoff);
			if (signal.aborted || !validReservation(state, content, source)) {
				if (state.attempt === admitted) state.attempt = void 0;
				restoreOtherClaimed(agent, decision.messages, submitted.id);
				requestDrive(state);
				return { kind: "reject" };
			}
			if (admitted) admitted.prepared = prepared;
			return ready;
		}, { prepend: true });
		ctx.on("agent/request", async ({ agent, turn, step, signal }, next) => {
			const state = states.get(agent);
			const attempt = state?.attempt;
			const config = await next();
			if (state && !signal.aborted) state.todo.prepare(turn, step, signal);
			if (!state || !attempt?.handoff || attempt.prepared?.turn !== turn || attempt.checkpoint !== void 0) return config;
			signal.throwIfAborted();
			const goal = activeObjective(state);
			if (state.attempt !== attempt || attempt.stale || attempt.cancelled || goal?.id !== attempt.goalId || goal.revision !== attempt.revision || attempt.phase !== "claimed" || !isDeepStrictEqual(attempt.prepared.nodes, agent.session.surface.nodes)) {
				agent.cancel({ kind: "user" }, { keepInbox: true });
				return config;
			}
			state.automaticTurnGoal = goal.id;
			attempt.checkpoint = commitHandoff(ctx, agent.session, turn, attempt.handoff);
			return config;
		}, { prepend: true });
		for (const agent of ctx.agents.list()) disarm(stateFor(agent));
		yield async () => {
			offWaitChange();
			waitSources.dispose();
			const waits = [];
			for (const state of states.values()) {
				state.stopping = true;
				disarm(state);
				const attempt = state.attempt;
				if (attempt !== void 0) {
					attempt.stale = true;
					if (state.agent.status === "running") {
						state.agent.cancel({ kind: "parent" });
						waits.push(state.agent.whenIdle());
					}
				}
				if (state.run !== void 0) waits.push(state.run);
			}
			await Promise.allSettled(waits);
			await Promise.all([
				verificationStore.flush(),
				adjustmentLog.flush(),
				errorLog.flush()
			]);
			states.clear();
			statusSubscribers.clear();
		};
	}, "goal-verifier lifecycle");
	return {
		updateTodos(agent, args, parallel) {
			const state = states.get(agent);
			if (!state || !activeObjective(state) || !managesPlan(agent)) throw new Error("No active Goal checklist");
			return state.plan.update(args, parallel);
		},
		getWorkSummary(sessionId, recordId, turn) {
			return readTimeline(sessionId).find((record) => record.id === recordId)?.workSummaries?.find((summary) => summary.turn === turn)?.text;
		},
		async getStatus(sessionId) {
			const agent = ctx.agents.get(sessionId);
			if (agent === void 0) return buildSnapshot(sessionId);
			return buildSnapshot(sessionId, await waitSources.collect(agent).catch(() => waitSources.snapshotSync(agent)));
		},
		subscribeStatus(sessionId, listener) {
			let group = statusSubscribers.get(sessionId);
			if (!group) {
				group = { listeners: /* @__PURE__ */ new Set() };
				statusSubscribers.set(sessionId, group);
			}
			group.listeners.add(listener);
			return () => {
				if (!group.listeners.delete(listener) || group.listeners.size) return;
				group.last = void 0;
				if (statusSubscribers.get(sessionId) === group) statusSubscribers.delete(sessionId);
			};
		},
		async flushStore(sessionId) {
			await Promise.all([
				verificationStore.flush(sessionId),
				adjustmentLog.flush(sessionId),
				errorLog.flush(sessionId)
			]);
		}
	};
}
export { GOAL_EXECUTION_REPLACEMENT, GOAL_REPEATED_OBSERVATION, installGoalVerifierDriver };

//# sourceMappingURL=driver.js.map