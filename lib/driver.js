import { renderGoalContinuationPrompt, resolveVerifierRoute, runGoalVerifier } from "./verifier.js";
import { createWaitSourcesTracker } from "./wait-sources.js";
import { createVerificationStore } from "./verification-store.js";
import { isDeepStrictEqual } from "node:util";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
// src/driver.ts
/**
* Verifier-backed same-session goal round driver.
*
* Replaces @deepseek-ai/dsh-goal-round-driver with:
* 1. Automatic deferral while subagents, background jobs, or active session
*    schedules can wake the agent, plus live status reporting for the Goal bar.
* 2. Plan-mode isolation (never verifies or continues while plan mode is active).
* 3. Cache-reusing three-state post-turn verifier (complete / blocked / continue).
* 4. Preserved CAS, checkpoint, pre-step, cancellation, and teardown race fences.
* @module dsh-goal-verifier/driver
*/
/** Cordis FiberState.ACTIVE numeric value (PENDING=0, LOADING=1, ACTIVE=2). */
const FIBER_STATE_ACTIVE = 2;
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
/** Read Plan Mode state across preset-isolated or root planMode services. */
function isPlanModeActive(ctx, agent) {
	try {
		const scoped = ctx.get("agentPresets")?.serviceFor?.(agent, "planMode");
		const agentDirect = agent.ctx.get?.("planMode");
		const root = ctx.get("planMode");
		return (scoped ?? agentDirect ?? root)?.get(agent)?.active === true;
	} catch {
		return false;
	}
}
/** Check whether a goal may receive automatic verification / continuation. */
function drivable(goal) {
	return goal !== void 0 && goal.phase === "active" && goal.activation === "armed";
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
/** Snapshot equality ignoring updatedAt timestamp so SSE avoids redundant pushes. */
function sameSnapshot(a, b) {
	if (a === void 0) return false;
	return a.sessionId === b.sessionId && a.goalActive === b.goalActive && a.phase === b.phase && isDeepStrictEqual(a.items, b.items) && isDeepStrictEqual(a.verifications, b.verifications);
}
function installGoalVerifierDriver(ctx, config, options) {
	const resolveVerifierConfig = typeof config === "function" ? config : () => config;
	const states = /* @__PURE__ */ new Map();
	const waitSources = createWaitSourcesTracker(ctx);
	const verificationStore = createVerificationStore({
		...options?.dshHome !== void 0 ? { home: options.dshHome } : {},
		warn: (message) => ctx.logger.warn(message)
	});
	const statusSubscribers = /* @__PURE__ */ new Map();
	const lastPublished = /* @__PURE__ */ new Map();
	let verificationSeq = 0;
	function stateFor(agent) {
		const existing = states.get(agent);
		if (existing !== void 0) return existing;
		const state = {
			agent,
			attempt: void 0,
			competingQueued: false,
			needsCheckpoint: false,
			requested: false,
			run: void 0,
			stopping: false,
			skipVerifyOnce: false,
			verifyAbort: void 0,
			activeVerification: void 0,
			statusPhase: "idle",
			waitingItems: []
		};
		states.set(agent, state);
		return state;
	}
	function currentGoal(state) {
		if (ctx.agents.get(state.agent.id) !== state.agent) return void 0;
		return ctx.goals.get(state.agent);
	}
	function readyToDrive(state) {
		return ctx.fiber.state === FIBER_STATE_ACTIVE && !state.stopping && ctx.agents.get(state.agent.id) === state.agent && state.agent.status === "idle" && !state.competingQueued && state.agent.inbox.nextTurn.length === 0;
	}
	function readyAfterCheckpoint(state) {
		return readyToDrive(state) && !state.needsCheckpoint;
	}
	function buildSnapshot(sessionId, itemsOverride) {
		const verifications = verificationStore.list(sessionId);
		const agent = ctx.agents.get(sessionId);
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
		const snapshot = buildSnapshot(sessionId, itemsOverride);
		if (sameSnapshot(lastPublished.get(sessionId), snapshot)) return;
		lastPublished.set(sessionId, snapshot);
		const subs = statusSubscribers.get(sessionId);
		if (subs === void 0 || subs.size === 0) return;
		for (const listener of [...subs]) try {
			listener(snapshot);
		} catch (error) {
			ctx.logger.warn(`goal-verifier: status subscriber error: ${renderThrown(error)}`);
		}
	}
	function setDriverStatus(state, phase, items = []) {
		state.statusPhase = phase;
		state.waitingItems = items;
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
			...patch.reason ? { reason: patch.reason } : {},
			...patch.outcome === "incomplete" && patch.nextAction ? { nextAction: patch.nextAction } : {},
			finishedAt
		};
		verificationStore.upsert(state.agent.session.id, settled, true);
		publishStatus(state.agent.session.id);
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
	function queueContinuationRound(state, goal, verdict) {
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
		const content = renderGoalContinuationPrompt(goal, round, verdict);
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
			phase: "queued",
			cancelled: false,
			stale: false
		};
		setDriverStatus(state, "idle", []);
		try {
			agent.followup(message);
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
		const goal = currentGoal(state);
		if (!drivable(goal)) {
			setDriverStatus(state, "idle", []);
			return;
		}
		if (isPlanModeActive(ctx, agent)) {
			setDriverStatus(state, "idle", []);
			return;
		}
		const waiting = await waitSources.collect(agent);
		if (!readyAfterCheckpoint(state)) return;
		const goalAfterWaitCheck = currentGoal(state);
		if (!drivable(goalAfterWaitCheck) || goalAfterWaitCheck.id !== goal.id || goalAfterWaitCheck.revision !== goal.revision) {
			state.requested = true;
			return;
		}
		if (waiting.length > 0) {
			setDriverStatus(state, "waiting", waiting);
			return;
		}
		if (state.skipVerifyOnce) {
			state.skipVerifyOnce = false;
			queueContinuationRound(state, goalAfterWaitCheck);
			return;
		}
		const resolvedConfig = resolveVerifierConfig();
		const activeRecord = beginVerificationRecord(state, goalAfterWaitCheck, resolveVerifierRoute(agent, resolvedConfig));
		const abortController = new AbortController();
		state.verifyAbort = abortController;
		setDriverStatus(state, "verifying", []);
		let outcome;
		try {
			outcome = await runGoalVerifier(ctx, agent, goalAfterWaitCheck, resolvedConfig, abortController.signal);
		} catch (error) {
			settleVerificationRecord(state, activeRecord.id, {
				outcome: abortController.signal.aborted ? "cancelled" : "failed",
				...abortController.signal.aborted ? {} : { reason: renderThrown(error) }
			});
			throw error;
		} finally {
			if (state.verifyAbort === abortController) state.verifyAbort = void 0;
		}
		if (abortController.signal.aborted || !readyAfterCheckpoint(state)) {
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
		const postVerifyWaiting = await waitSources.collect(agent);
		if (!readyAfterCheckpoint(state)) {
			settleVerificationRecord(state, activeRecord.id, { outcome: "cancelled" });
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
		if (verdict.decision === "complete") {
			ctx.logger.info(`goal-verifier: marking goal "${latest.id}" complete (${verdict.reason})`);
			settleVerificationRecord(state, activeRecord.id, {
				outcome: "complete",
				provider: outcome.provider,
				model: outcome.model,
				reason: verdict.reason
			});
			ctx.goals.complete(agent, goalRef(latest));
			setDriverStatus(state, "idle", []);
			return;
		}
		if (verdict.decision === "blocked") {
			ctx.logger.info(`goal-verifier: marking goal "${latest.id}" blocked (${verdict.reason})`);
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
			queueContinuationRound(state, latest, verdict);
			return;
		}
		settleVerificationRecord(state, activeRecord.id, {
			outcome: "incomplete",
			provider: outcome.provider,
			model: outcome.model,
			reason: verdict.reason,
			nextAction: verdict.nextAction
		});
		queueContinuationRound(state, latest, verdict);
	}
	function requestDrive(state) {
		if (state.stopping) return;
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
			if (state !== void 0) abortVerification(state);
			states.delete(agent);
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
			abortVerification(state);
			if (change.operation === "pause" && agent.status === "running" && ctx.agents.currentInitiator() !== agent) agent.cancel({ kind: "user" }, { keepInbox: true });
			if ((change.operation === "create" || change.operation === "resume" || change.operation === "edit") && agent.status === "idle") state.skipVerifyOnce = true;
			publishStatus(agent.session.id);
			requestDrive(state);
		});
		ctx.on("goal/activation-changed", ({ sessionId }) => {
			publishStatus(sessionId);
		});
		ctx.on("agent/inbox/inserted", ({ agent, message }) => {
			if (!agent.inbox.nextTurn.some((candidate) => candidate.id === message.id)) return;
			const state = stateFor(agent);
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
			const attempt = stateFor(agent).attempt;
			if (attempt !== void 0 && sameQueued(message.content, message.source, attempt)) attempt.cancelled = true;
		});
		ctx.on("session/event", (session, event) => {
			const agent = ctx.agents.get(session.id);
			if (agent === void 0 || agent.session !== session) return;
			const state = stateFor(agent);
			switch (event.type) {
				case "user/message": {
					const data = event.data;
					if (state.attempt !== void 0 && data.id === state.attempt.messageId) state.attempt.phase = "admitted";
					return;
				}
				case "turn/end": {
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
			return ctx.fiber.state === FIBER_STATE_ACTIVE && !state.stopping && attempt !== void 0 && attempt.phase === "claimed" && !attempt.stale && sameQueued(content, source, attempt) && goal !== void 0 && goal.id === source.goalId && goal.revision === source.revision && drivable(goal) && source.round === goal.roundsStarted + 1;
		}
		ctx.on("agent/pre-step", async ({ agent, messages, signal }, next) => {
			const submitted = messages.find((message) => isGoalRoundSource(message.source));
			if (submitted === void 0) return next();
			const { content, source } = submitted;
			const state = stateFor(agent);
			let valid = false;
			try {
				valid = validReservation(state, content, source);
			} catch (error) {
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
			let decision;
			try {
				decision = await next();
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
				valid = validReservation(state, content, source);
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
			return {
				...decision,
				startsRequestSeries: true
			};
		});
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
			await verificationStore.flush();
			states.clear();
			statusSubscribers.clear();
			lastPublished.clear();
		};
	}, "goal-verifier lifecycle");
	return {
		async getStatus(sessionId) {
			const agent = ctx.agents.get(sessionId);
			if (agent === void 0) return buildSnapshot(sessionId);
			return buildSnapshot(sessionId, await waitSources.collect(agent));
		},
		subscribeStatus(sessionId, listener) {
			let set = statusSubscribers.get(sessionId);
			if (set === void 0) {
				set = /* @__PURE__ */ new Set();
				statusSubscribers.set(sessionId, set);
			}
			set.add(listener);
			return () => {
				set?.delete(listener);
				if (set !== void 0 && set.size === 0) statusSubscribers.delete(sessionId);
			};
		},
		async flushStore(sessionId) {
			await verificationStore.flush(sessionId);
		}
	};
}
export { installGoalVerifierDriver };

//# sourceMappingURL=driver.js.map