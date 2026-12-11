// src/wait-sources.ts
/** First non-empty line, clipped cleanly for compact UI hover rows. */
function compactLabel(raw, maxChars = 96) {
	if (typeof raw !== "string") return "";
	const firstLine = raw.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0) ?? "";
	if (firstLine.length <= maxChars) return firstLine;
	return `${firstLine.slice(0, maxChars - 1)}…`;
}
/** Extract a human-readable descriptor label from a child session's events when present. */
function descriptorLabelOf(agent) {
	if (agent === void 0) return void 0;
	try {
		const events = agent.session.snapshotEvents();
		for (let i = events.length - 1; i >= 0; i -= 1) {
			const event = events[i];
			if (event === void 0) continue;
			if (event.type === "subagent/descriptor") {
				const data = event.data;
				if (typeof data?.label === "string" && data.label.trim().length > 0) return compactLabel(data.label);
			}
			if (event.type === "session/title") {
				const data = event.data;
				if (typeof data?.title === "string" && data.title.trim().length > 0) return compactLabel(data.title);
			}
		}
	} catch {}
}
function resolveRootSessionId(ctx, parentSessionId, trackedByChild) {
	const subagents = ctx.get("subagents");
	const parentAgent = ctx.agents.get(parentSessionId);
	if (parentAgent !== void 0 && subagents !== void 0) try {
		return subagents.rootOf(parentAgent).id;
	} catch {}
	let cursor = parentSessionId;
	const visited = /* @__PURE__ */ new Set();
	while (!visited.has(cursor)) {
		visited.add(cursor);
		const tracked = trackedByChild.get(cursor);
		if (tracked !== void 0) return tracked.rootId;
		const header = ctx.agents.get(cursor)?.session.header;
		if (header?.origin === "subagent" && header.parentSession !== void 0) {
			cursor = header.parentSession;
			continue;
		}
		break;
	}
	return cursor;
}
function resolveSubagentTitle(ctx, info) {
	const child = ctx.agents.get(info.id);
	const subagents = ctx.get("subagents");
	let memberName;
	if (child !== void 0 && subagents?.namesOf !== void 0) try {
		const names = subagents.namesOf(child);
		if (names.name && names.name !== info.id) memberName = names.name;
	} catch {}
	const desc = descriptorLabelOf(child);
	if (memberName !== void 0 && desc !== void 0 && desc !== memberName) return compactLabel(`${memberName} — ${desc}`);
	if (desc !== void 0) return desc;
	if (memberName !== void 0) return memberName;
	const shortId = String(info.id).slice(0, 8);
	return info.provider ? `${info.provider} (${shortId})` : shortId;
}
function createWaitSourcesTracker(ctx) {
	const runsByRunId = /* @__PURE__ */ new Map();
	const runsByChildId = /* @__PURE__ */ new Map();
	const listeners = /* @__PURE__ */ new Set();
	let activeSchedulesBySession = /* @__PURE__ */ new Map();
	let scheduleRefresh;
	let disposed = false;
	const emitChange = (sessionId) => {
		if (disposed) return;
		for (const listener of listeners) try {
			listener(sessionId);
		} catch (error) {
			ctx.logger.warn(`goal-verifier: wait-source listener failed: ${String(error)}`);
		}
	};
	const refreshSchedules = async () => {
		const schedule = ctx.get("schedule");
		if (schedule === void 0) {
			activeSchedulesBySession = /* @__PURE__ */ new Map();
			return;
		}
		try {
			const result = await schedule.list({
				active: true,
				limit: 500
			});
			const next = /* @__PURE__ */ new Map();
			for (const task of result.items) {
				if (task.status !== "active") continue;
				if (task.target.kind === "new") continue;
				const targetId = task.target.sessionId;
				const list = next.get(targetId) ?? [];
				list.push(task);
				next.set(targetId, list);
			}
			activeSchedulesBySession = next;
		} catch (error) {
			ctx.logger.warn(`goal-verifier: failed to list active schedules: ${String(error)}`);
		}
	};
	const ensureSchedulesLoaded = () => {
		if (scheduleRefresh === void 0) scheduleRefresh = refreshSchedules().finally(() => {
			scheduleRefresh = void 0;
		});
		return scheduleRefresh;
	};
	const reconcileExistingSubagents = () => {
		for (const live of ctx.agents.list()) {
			const header = live.session.header;
			if (header.origin !== "subagent" || header.parentSession === void 0) continue;
			if (live.status === "idle") continue;
			const rootId = resolveRootSessionId(ctx, header.parentSession, runsByChildId);
			const syntheticRunId = `reconciled:${live.id}`;
			const entry = {
				runId: syntheticRunId,
				childId: live.id,
				rootId,
				parentSessionId: header.parentSession,
				provider: "subagent",
				local: true,
				startedAt: Date.now(),
				title: descriptorLabelOf(live) ?? String(live.id).slice(0, 8)
			};
			runsByRunId.set(syntheticRunId, entry);
			runsByChildId.set(live.id, entry);
		}
	};
	reconcileExistingSubagents();
	ensureSchedulesLoaded();
	const offSubStart = ctx.on("subagent/start", (info) => {
		if (info === void 0 || typeof info.runId !== "string") return;
		const rootId = resolveRootSessionId(ctx, info.parentSessionId, runsByChildId);
		const entry = {
			runId: info.runId,
			childId: info.id,
			rootId,
			parentSessionId: info.parentSessionId,
			provider: info.provider,
			local: info.local,
			startedAt: Date.now(),
			title: resolveSubagentTitle(ctx, info)
		};
		runsByRunId.set(info.runId, entry);
		runsByChildId.set(info.id, entry);
		emitChange(rootId);
	});
	const offSubEnd = ctx.on("subagent/end", (info) => {
		if (info === void 0 || typeof info.runId !== "string") return;
		const existing = runsByRunId.get(info.runId);
		runsByRunId.delete(info.runId);
		if (existing !== void 0 && runsByChildId.get(existing.childId)?.runId === info.runId) runsByChildId.delete(existing.childId);
		const rootId = existing?.rootId ?? resolveRootSessionId(ctx, info.parentSessionId, runsByChildId);
		emitChange(rootId);
	});
	const offAgentStatus = ctx.on("agent/status", ({ agent, status }) => {
		const tracked = runsByChildId.get(agent.id);
		if (tracked === void 0) return;
		if (tracked.runId.startsWith("reconciled:") && status === "idle") {
			runsByRunId.delete(tracked.runId);
			runsByChildId.delete(agent.id);
			emitChange(tracked.rootId);
			return;
		}
		const updated = resolveSubagentTitle(ctx, {
			runId: tracked.runId,
			id: tracked.childId,
			parentSessionId: tracked.parentSessionId,
			provider: tracked.provider,
			local: tracked.local
		});
		if (updated !== tracked.title) {
			tracked.title = updated;
			emitChange(tracked.rootId);
		}
	});
	const offAgentDisposed = ctx.on("agent/disposed", ({ agent }) => {
		const tracked = runsByChildId.get(agent.id);
		if (tracked !== void 0 && tracked.runId.startsWith("reconciled:")) {
			runsByRunId.delete(tracked.runId);
			runsByChildId.delete(agent.id);
			emitChange(tracked.rootId);
		}
	});
	const onJobEvent = (event) => {
		if (event.type !== "registered" && event.type !== "settled" && event.type !== "removed") return;
		if (event.job.owner === void 0) return;
		if (event.type === "settled") queueMicrotask(() => {
			emitChange(event.job.owner);
		});
		else emitChange(event.job.owner);
	};
	let offJobs;
	const maybeInject = ctx.inject;
	if (typeof maybeInject === "function") {
		const fork = maybeInject.call(ctx, ["jobs"], (inner) => {
			const reg = inner.get("jobs");
			if (reg === void 0) return;
			inner.effect(() => reg.events.subscribe({}, onJobEvent), "goal-verifier: jobs events");
		});
		offJobs = () => {
			fork.dispose();
		};
	} else offJobs = ctx.get("jobs")?.events.subscribe({}, onJobEvent);
	const offSchedule = ctx.on("schedule/changed", () => {
		const previousSessions = new Set(activeSchedulesBySession.keys());
		refreshSchedules().then(() => {
			const affected = /* @__PURE__ */ new Set([...previousSessions, ...activeSchedulesBySession.keys()]);
			if (affected.size === 0) {
				emitChange(void 0);
				return;
			}
			for (const sessionId of affected) emitChange(sessionId);
		});
	});
	const collectFromState = (agent) => {
		const sessionId = agent.session.id;
		const items = [];
		for (const run of runsByRunId.values()) {
			if (run.rootId !== sessionId) continue;
			if (ctx.agents.get(run.childId) !== void 0) run.title = resolveSubagentTitle(ctx, {
				runId: run.runId,
				id: run.childId,
				parentSessionId: run.parentSessionId,
				provider: run.provider,
				local: run.local
			});
			items.push({
				kind: "subagent",
				id: run.runId,
				title: run.title,
				detail: run.provider,
				status: "running",
				startedAt: run.startedAt
			});
		}
		const jobRegistry = ctx.get("jobs");
		if (jobRegistry !== void 0) try {
			for (const job of jobRegistry.list(sessionId)) {
				if (job.owner !== sessionId) continue;
				if (job.status !== "running" && job.status !== "stopping") continue;
				items.push({
					kind: "job",
					id: job.id,
					jobKind: job.kind,
					title: compactLabel(job.label) || job.id,
					detail: job.kind,
					status: job.status,
					startedAt: job.startedAt
				});
			}
		} catch (error) {
			ctx.logger.warn(`goal-verifier: failed to inspect jobs for "${sessionId}": ${String(error)}`);
		}
		const schedules = activeSchedulesBySession.get(sessionId) ?? [];
		for (const task of schedules) {
			if (task.status !== "active") continue;
			items.push({
				kind: "schedule",
				id: task.id,
				title: compactLabel(task.title) || task.id,
				detail: task.scheduledAtLocal || task.scheduledAt,
				status: "active",
				scheduledAt: task.scheduledAt,
				scheduledAtLocal: task.scheduledAtLocal
			});
		}
		return items;
	};
	return {
		async collect(agent) {
			await refreshSchedules();
			return collectFromState(agent);
		},
		snapshotSync(agent) {
			return collectFromState(agent);
		},
		onChange(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		dispose() {
			disposed = true;
			offSubStart();
			offSubEnd();
			offAgentStatus();
			offAgentDisposed();
			offJobs?.();
			offSchedule();
			listeners.clear();
			runsByRunId.clear();
			runsByChildId.clear();
			activeSchedulesBySession.clear();
		}
	};
}
export { compactLabel, createWaitSourcesTracker };

//# sourceMappingURL=wait-sources.js.map