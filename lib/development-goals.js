import { jsonResponse, queryParam, readJsonBody } from "./http.js";
import { errorDetails } from "./errors.js";
import { GOALS, loadGoalTexts, renderGoalSection } from "./presets.js";
import { clearProjectValues, createCustomPrompt, deleteCustomPrompt, lookupProjectValue, readCustomPrompts, readSessionOverrides, readStore, resolveProjectRoot, retireSessionValues, setProjectValue, setSessionOverride, updateCustomPrompt } from "./preset-store.js";
// src/development-goals.ts
/** A session id the goal API accepts even when no live agent owns it (a closed session's stored value). */
const SESSION_ID_PATTERN = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
async function requestObject(req, res, limit = 16384) {
	const body = await readJsonBody(req, limit);
	if (!body.ok) {
		jsonResponse(res, body.status, { error: body.error });
		return;
	}
	if (!body.value || typeof body.value !== "object" || Array.isArray(body.value)) {
		jsonResponse(res, 400, { error: "invalid body" });
		return;
	}
	return body.value;
}
function installDevelopmentGoals(ctx, config = {}) {
	const texts = loadGoalTexts();
	const builtinById = new Map(GOALS.map((goal) => [goal.id, goal]));
	const rawDefault = config?.defaultGoal;
	const defaultGoal = typeof rawDefault === "string" && builtinById.has(rawDefault) ? rawDefault : void 0;
	if (rawDefault !== void 0 && rawDefault !== "none" && defaultGoal === void 0) ctx.logger.warn("goal-verifier: unknown defaultGoal " + JSON.stringify(rawDefault) + "; global tier stays unset");
	/** Live top-level sessions by session id: { agent, cwd } — the API's handle for goal writes and project stars. */
	const sessions = /* @__PURE__ */ new Map();
	/** Session values (the frozen goal plus every later picker switch); hydrated at boot. */
	let overridesSnapshot = {
		version: 1,
		sessions: {},
		retired: {}
	};
	/** Project defaults; re-read on every API call so a store edit is never stale. */
	let storeSnapshot = {
		version: 1,
		projects: {}
	};
	const refreshStore = async () => {
		storeSnapshot = await readStore();
	};
	/** User-authored presets; hydrated at boot and replaced by every mutation. */
	let customSnapshot = {
		version: 1,
		prompts: []
	};
	const customById = (id) => customSnapshot.prompts.find((preset) => preset.id === id);
	/** Only complete presets are offered in the picker; an empty draft stays in the manager. */
	const selectableCustom = () => customSnapshot.prompts.filter((preset) => preset.title.trim() !== "" && preset.prompt.trim() !== "");
	/**
	* Live sessions whose selected preset was deleted: their committed system
	* prompt keeps rendering the deleted text until the user selects a new
	* preset for that session. The stored session value is already null.
	*/
	const retiredPrompts = /* @__PURE__ */ new Map();
	/**
	* The exact section text each live session assembled last, so deletion can
	* freeze the bytes the harness already committed (including the sticky
	* supersedes header) instead of re-rendering them from scratch.
	*/
	const lastRendered = /* @__PURE__ */ new Map();
	/** Read the display name of one goal id, falling back to the raw id. */
	const goalName = (id) => {
		if (id === null || id === void 0) return null;
		const builtin = builtinById.get(id);
		if (builtin !== void 0) return builtin.name;
		const custom = customById(id);
		if (custom !== void 0) return custom.title || id;
		return id;
	};
	/** Read the system-prompt body of one goal id; '' for none/unknown. */
	const goalText = (id) => {
		if (id === null || id === void 0) return "";
		return texts[id] ?? customById(id)?.prompt ?? "";
	};
	/** Whether a value names a goal the picker/API may write. */
	const knownGoal = (id) => typeof id === "string" && (builtinById.has(id) || customById(id) !== void 0);
	/**
	* Boot hydration. A session may start before these reads settle; until they
	* do, the goal is reported but not pinned, so the freeze can never persist a
	* value derived from an empty store.
	*/
	let hydrated = false;
	const hydration = Promise.all([
		readSessionOverrides(),
		readStore(),
		readCustomPrompts()
	]).then(([overrides, store, prompts]) => {
		overridesSnapshot = overrides;
		storeSnapshot = store;
		customSnapshot = prompts;
		for (const [sessionId, retired] of Object.entries(overrides.retired)) retiredPrompts.set(sessionId, retired);
	}).catch((error) => {
		ctx.logger.warn("goal-verifier: reading plugin data failed: " + (errorDetails(error).message ?? error));
	}).finally(() => {
		hydrated = true;
	});
	const makeWriteChain = () => {
		let tail = Promise.resolve();
		return (fn) => {
			const run = tail.then(fn);
			tail = run.catch(() => {});
			return run;
		};
	};
	/** In-flight freeze writes by session id, so a state read answers with the value it just pinned. */
	const pendingFreezes = /* @__PURE__ */ new Map();
	/** Latest override write, retained as the custom-preset deletion barrier. */
	let writeChain = Promise.resolve();
	/** Override writes are read-modify-write of one document: run them one at a time. */
	const writeOverrides = makeWriteChain();
	/** Custom-preset writes are read-modify-write of one document: run them one at a time. */
	const writePrompts = makeWriteChain();
	const writeOverride = (sessionId, value) => {
		const write = writeOverrides(async () => {
			try {
				overridesSnapshot = value === void 0 ? await readSessionOverrides() : await setSessionOverride(sessionId, value);
			} catch (error) {
				ctx.logger.warn("goal-verifier: writing the session value for " + sessionId + " failed: " + (errorDetails(error).message ?? error));
			}
		});
		writeChain = write;
		return write;
	};
	/**
	* Map one tier's stored value to its goal choice: "none" pins no goal, a
	* known id selects it, anything else (or absent) made no choice.
	* @param value - a stored session value or project default.
	* @returns the goal id, null for none, or undefined when the tier did not choose.
	*/
	const tierGoal = (value) => {
		if (value === "none") return null;
		if (typeof value !== "string") return void 0;
		if (knownGoal(value)) return value;
		if (value.startsWith("custom-")) return null;
	};
	/**
	* Resolve the tiers beneath the session: project default, then the global default.
	* @param cwd - the session working directory, when it has one.
	* @returns the goal id, or null for no goal.
	*/
	const inheritedGoal = (cwd) => {
		if (cwd !== void 0) {
			const projectTier = tierGoal(lookupProjectValue(storeSnapshot, resolveProjectRoot(cwd)));
			if (projectTier !== void 0) return projectTier;
		}
		return defaultGoal ?? null;
	};
	/**
	* Pin the inherited goal as this session's own value, once — the first
	* assembly of a session that has no stored value. Later project-default
	* changes therefore never move a session that has already started. The
	* in-memory snapshot is updated before returning, so the section text and
	* the API agree immediately; the document write follows on the write chain.
	* @param agent - the top-level agent whose session starts.
	* @returns the resolved goal id, or null.
	*/
	const freezeSessionGoal = (agent) => {
		const id = agent.session.id;
		const resolved = inheritedGoal(agent.session.header.cwd);
		const value = resolved ?? "none";
		overridesSnapshot = {
			...overridesSnapshot,
			sessions: {
				...overridesSnapshot.sessions,
				[id]: value
			}
		};
		const pending = writeOverride(id, value);
		pendingFreezes.set(id, pending);
		pending.finally(() => {
			if (pendingFreezes.get(id) === pending) pendingFreezes.delete(id);
		});
		return resolved;
	};
	/**
	* Resolve the goal a session currently runs: its own stored value, else the
	* inherited one, which is pinned as its own value from then on.
	* @param agent - the top-level agent.
	* @returns the goal id, or null for none.
	*/
	const goalFor = (agent) => {
		const sessionTier = tierGoal(overridesSnapshot.sessions[agent.session.id]);
		if (sessionTier !== void 0) return sessionTier;
		if (!hydrated) return inheritedGoal(agent.session.header.cwd);
		return freezeSessionGoal(agent);
	};
	/**
	* Whether a session owns a goal of its own: a root session or a seeded fork.
	* Subagent child sessions (origin "subagent", delegationDepth > 0) do not.
	* @param header - the session header.
	* @returns true for a top-level session.
	*/
	const isTopLevel = (header) => header.origin !== "subagent" && (header.parentSession === void 0 || header.isSeeded === true && (header.delegationDepth ?? 0) === 0);
	/** Goal-section assembly state per top-level agent (renderGoalSection's `previous`). */
	const goalSectionState = /* @__PURE__ */ new WeakMap();
	ctx.effect(() => {
		const sectionDisposers = /* @__PURE__ */ new Set();
		const sectionFor = (agent, prompt, section, label) => agent.ctx.effect(() => {
			const unregister = prompt.section(section);
			const dispose = () => {
				if (!sectionDisposers.delete(dispose)) return;
				unregister();
			};
			sectionDisposers.add(dispose);
			return dispose;
		}, label);
		const register = (agent) => {
			const prompt = agent.ctx.get("systemPrompt");
			if (prompt === void 0) {
				ctx.logger.warn("goal-verifier: systemPrompt service unavailable; sections skipped for " + agent.id);
				return;
			}
			if (isTopLevel(agent.session.header)) {
				sessions.set(agent.session.id, {
					agent,
					cwd: agent.session.header.cwd
				});
				sectionFor(agent, prompt, {
					name: "goal-verifier:goal",
					order: prompt.getSectionOrder("DEPLOYMENT_PERSONA_SUFFIX") + 1,
					text: () => {
						const retired = retiredPrompts.get(agent.session.id);
						if (retired !== void 0) return retired.text;
						const goal = goalFor(agent);
						const rendered = renderGoalSection(goal, goalText(goal), goalSectionState.get(agent));
						goalSectionState.set(agent, rendered.state);
						lastRendered.set(agent.session.id, rendered.text);
						return rendered.text;
					}
				}, "goal-verifier: goal section");
			}
		};
		const attempt = (agent) => {
			try {
				register(agent);
			} catch (error) {
				ctx.logger.warn("goal-verifier: per-agent sections failed for " + agent.id + ": " + (errorDetails(error).message ?? error));
			}
		};
		const offCreated = ctx.on("agent/created", ({ agent }) => {
			attempt(agent);
			return hydration;
		});
		const offDisposed = ctx.on("agent/disposed", ({ agent }) => {
			sessions.delete(agent.session.id);
		});
		for (const agent of ctx.agents.list()) attempt(agent);
		return () => {
			offCreated?.();
			offDisposed?.();
			for (const dispose of sectionDisposers) dispose();
			sessions.clear();
		};
	}, "goal-verifier: agent sections");
	const display = (id) => id === null || id === void 0 || id === "none" ? null : goalName(id);
	/**
	* Describe one session's tiers.
	* @param record - its live record, or undefined for a session with no agent.
	* @param sessionId - the session to describe.
	* @returns the JSON body fields shared by the state routes.
	*/
	const stateOf = async (record, sessionId) => {
		await hydration;
		await refreshStore();
		const pending = pendingFreezes.get(sessionId);
		if (pending !== void 0) await pending;
		const sessionValue = overridesSnapshot.sessions[sessionId] ?? null;
		const root = record?.cwd === void 0 ? void 0 : resolveProjectRoot(record.cwd);
		const projectValue = root === void 0 ? void 0 : lookupProjectValue(storeSnapshot, root);
		const sessionTier = tierGoal(sessionValue);
		const effective = sessionTier !== void 0 ? sessionTier : record === void 0 ? null : inheritedGoal(record.cwd);
		const retired = retiredPrompts.get(sessionId);
		return {
			known: record !== void 0,
			projectRoot: root,
			projectValue: projectValue ?? null,
			projectValueName: display(projectValue ?? null),
			sessionValue,
			sessionValueName: display(sessionValue),
			effectiveGoal: retired === void 0 ? effective : null,
			effectiveGoalName: retired === void 0 ? display(effective) : null,
			retiredGoal: retired === void 0 ? null : {
				id: retired.id,
				name: retired.title || retired.id
			},
			retiredGoalName: retired === void 0 ? null : retired.title || retired.id,
			globalValue: defaultGoal ?? null,
			globalValueName: display(defaultGoal ?? null)
		};
	};
	const goalsPayload = () => GOALS.map((goal) => ({
		id: goal.id,
		name: goal.name,
		description: goal.description
	})).concat(selectableCustom().map((preset) => ({
		id: preset.id,
		name: preset.title,
		description: preset.description
	})));
	const promptsPayload = () => ({
		builtins: GOALS.map((goal) => ({
			id: goal.id,
			title: goal.name,
			description: goal.description,
			prompt: texts[goal.id]
		})),
		custom: customSnapshot.prompts.map((preset) => ({ ...preset }))
	});
	return [
		{
			method: "GET",
			path: "/api/goal-verifier/state",
			handler: async (req, res) => {
				const sessionId = queryParam(req, "session");
				await hydration;
				const goals = goalsPayload();
				jsonResponse(res, 200, {
					sessionId,
					...await stateOf(sessions.get(sessionId), sessionId),
					goals
				});
			}
		},
		{
			method: "POST",
			path: "/api/goal-verifier/goal",
			handler: async (req, res) => {
				const body = await requestObject(req, res);
				if (!body) return;
				await hydration;
				const sessionId = typeof body.session === "string" ? body.session : "";
				const record = sessions.get(sessionId);
				if (record === void 0 && !SESSION_ID_PATTERN.test(sessionId)) {
					jsonResponse(res, 404, { error: "unknown session" });
					return;
				}
				if (body.value !== null && body.value !== "none" && !knownGoal(body.value)) {
					jsonResponse(res, 400, {
						error: "unknown goal",
						value: body.value ?? null
					});
					return;
				}
				try {
					await writeOverride(sessionId, body.value);
					retiredPrompts.delete(sessionId);
					ctx.logger.info("goal-verifier: session " + sessionId + " goal -> " + (body.value ?? "unselected"));
					jsonResponse(res, 200, {
						sessionId,
						...await stateOf(record, sessionId),
						goals: goalsPayload()
					});
				} catch (error) {
					jsonResponse(res, 500, {
						error: "write failed",
						detail: errorDetails(error).message ?? String(error)
					});
				}
			}
		},
		{
			method: "POST",
			path: "/api/goal-verifier/project",
			handler: async (req, res) => {
				const body = await requestObject(req, res);
				if (!body) return;
				await hydration;
				const sessionId = typeof body.session === "string" ? body.session : "";
				const record = sessions.get(sessionId);
				if (record === void 0 || record.cwd === void 0) {
					jsonResponse(res, 404, { error: "unknown session" });
					return;
				}
				if (body.value !== null && body.value !== "none" && !knownGoal(body.value)) {
					jsonResponse(res, 400, {
						error: "unknown goal",
						value: body.value ?? null
					});
					return;
				}
				const root = resolveProjectRoot(record.cwd);
				try {
					await setProjectValue(root, body.value);
					await refreshStore();
					ctx.logger.info("goal-verifier: project " + root + " default goal -> " + (body.value ?? "cleared"));
					jsonResponse(res, 200, {
						sessionId,
						...await stateOf(record, sessionId),
						goals: goalsPayload()
					});
				} catch (error) {
					jsonResponse(res, 500, {
						error: "write failed",
						detail: errorDetails(error).message ?? String(error)
					});
				}
			}
		},
		{
			method: "GET",
			path: "/api/goal-verifier/prompts",
			handler: async (req, res) => {
				await hydration;
				jsonResponse(res, 200, promptsPayload());
			}
		},
		{
			method: "POST",
			path: "/api/goal-verifier/prompt",
			handler: async (req, res) => {
				const body = await requestObject(req, res, 262144);
				if (!body) return;
				await hydration;
				const action = body?.action;
				const id = typeof body?.id === "string" ? body.id : "";
				if (builtinById.has(id)) {
					jsonResponse(res, 400, { error: "built-in presets are read-only" });
					return;
				}
				try {
					if (action === "create") {
						const { doc, entry } = await writePrompts(() => createCustomPrompt(body.preset ?? {}));
						customSnapshot = doc;
						ctx.logger.info("goal-verifier: created custom preset " + entry.id);
						jsonResponse(res, 200, {
							...promptsPayload(),
							createdId: entry.id
						});
						return;
					}
					if (action === "update") {
						if (id === "") {
							jsonResponse(res, 400, { error: "missing preset id" });
							return;
						}
						const { doc, entry } = await writePrompts(() => updateCustomPrompt(id, body.preset ?? {}));
						customSnapshot = doc;
						ctx.logger.info("goal-verifier: updated custom preset " + entry.id);
						jsonResponse(res, 200, {
							...promptsPayload(),
							updatedId: entry.id
						});
						return;
					}
					if (action === "delete") {
						if (id === "") {
							jsonResponse(res, 400, { error: "missing preset id" });
							return;
						}
						const outcome = await writePrompts(async () => {
							await writeChain;
							await refreshStore();
							const target = customById(id);
							if (target === void 0) return { missing: true };
							const retireIds = /* @__PURE__ */ new Set();
							for (const [sessionId, value] of Object.entries(overridesSnapshot.sessions)) if (value === id) retireIds.add(sessionId);
							for (const [sessionId, record] of sessions) {
								const own = tierGoal(overridesSnapshot.sessions[sessionId]);
								if ((own !== void 0 ? own : inheritedGoal(record.cwd)) === id) retireIds.add(sessionId);
							}
							for (const sessionId of retireIds) retiredPrompts.set(sessionId, {
								id,
								title: target.title,
								text: lastRendered.get(sessionId) ?? target.prompt
							});
							const { doc } = await deleteCustomPrompt(id);
							const records = new Map([...retireIds].map((sessionId) => [sessionId, retiredPrompts.get(sessionId)]));
							const retireWrite = writeOverrides(() => retireSessionValues(records));
							writeChain = retireWrite.catch(() => {});
							return {
								doc,
								overrides: await retireWrite
							};
						});
						if (outcome.missing === true) {
							jsonResponse(res, 404, { error: "unknown custom preset" });
							return;
						}
						customSnapshot = outcome.doc;
						overridesSnapshot = outcome.overrides;
						storeSnapshot = await clearProjectValues(id);
						ctx.logger.info("goal-verifier: deleted custom preset " + id);
						jsonResponse(res, 200, {
							...promptsPayload(),
							deletedId: id
						});
						return;
					}
					jsonResponse(res, 400, { error: "unknown action" });
				} catch (error) {
					const status = errorDetails(error).code === "validation" ? 400 : errorDetails(error).code === "not-found" ? 404 : 500;
					jsonResponse(res, status, { error: errorDetails(error).message ?? String(error) });
				}
			}
		}
	];
}
export { installDevelopmentGoals };

//# sourceMappingURL=development-goals.js.map