import z from "@deepseek-ai/schemastery";
import { GET_GOAL_DESCRIPTION, installGoalToolMask, installGoalToolMask as installGoalToolMask$1 } from "./tool-mask.js";
import { installGoalVerifierDriver, installGoalVerifierDriver as installGoalVerifierDriver$1 } from "./driver.js";
import { dshHome, modelConfigStorePath, modelConfigStorePath as modelConfigStorePath$1, parseStoredVerifierModel, parseStoredVerifierModel as parseStoredVerifierModel$1, readStoredVerifierModelSync, readStoredVerifierModelSync as readStoredVerifierModelSync$1, resolveEffectiveSelection, resolveEffectiveSelection as resolveEffectiveSelection$1, writeStoredVerifierModel, writeStoredVerifierModel as writeStoredVerifierModel$1 } from "./model-config-store.js";
import { DEFAULT_VERIFIER_CONFIG, DEFAULT_VERIFIER_CONFIG as DEFAULT_VERIFIER_CONFIG$1, escapeGoalPromptText, parseVerifierOutput, renderGoalContinuationPrompt, renderVerifierPrompt, resolveVerifierRoute, runGoalVerifier } from "./verifier.js";
import { compactLabel, createWaitSourcesTracker } from "./wait-sources.js";
import { createVerificationStore, parseStoredVerifications, readSessionVerificationsSync, verificationStoreDir, verificationStoreFilePath, writeSessionVerifications } from "./verification-store.js";
// src/index.ts
const name = "goal-verifier";
const inject = [
	"agents",
	"goals",
	"sessions",
	"llm"
];
const Config = z.object({
	verifierProvider: z.string().default(""),
	verifierModel: z.string().default(""),
	verifierReasoningEffort: z.string().default(""),
	maxTokens: z.number().step(1).min(64).default(4096)
});
const MAX_JSON_BODY_BYTES = 65536;
function resolvePluginDefaults(config) {
	return {
		verifierProvider: typeof config?.verifierProvider === "string" ? config.verifierProvider.trim() : "",
		verifierModel: typeof config?.verifierModel === "string" ? config.verifierModel.trim() : "",
		verifierReasoningEffort: typeof config?.verifierReasoningEffort === "string" ? config.verifierReasoningEffort.trim() : "",
		maxTokens: typeof config?.maxTokens === "number" && Number.isSafeInteger(config.maxTokens) && config.maxTokens >= 64 ? config.maxTokens : DEFAULT_VERIFIER_CONFIG$1.maxTokens
	};
}
function selectionToVerifierConfig(selection, maxTokens) {
	if (selection.mode === "custom" && selection.provider.length > 0 && selection.model.length > 0) return {
		verifierProvider: selection.provider,
		verifierModel: selection.model,
		verifierReasoningEffort: selection.reasoningEffort,
		maxTokens
	};
	return {
		verifierProvider: "",
		verifierModel: "",
		verifierReasoningEffort: "",
		maxTokens
	};
}
function isLocalBrowserRequest(req) {
	const address = req.socket?.remoteAddress;
	if (address !== "127.0.0.1" && address !== "::1" && address !== "::ffff:127.0.0.1") return false;
	const host = req.headers?.host;
	if (typeof host !== "string") return false;
	let hostname;
	try {
		hostname = new URL("http://" + host).hostname;
	} catch {
		return false;
	}
	if (hostname !== "127.0.0.1" && hostname !== "localhost" && hostname !== "[::1]") return false;
	if (req.headers["sec-fetch-site"] === "cross-site") return false;
	const origin = req.headers.origin;
	if (origin === void 0) return true;
	try {
		return new URL(origin).hostname === hostname;
	} catch {
		return false;
	}
}
function jsonResponse(res, status, body) {
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store"
	});
	res.end(JSON.stringify(body));
}
function queryParam(req, key) {
	try {
		return new URL(req.url ?? "/", "http://goal-verifier.local").searchParams.get(key)?.trim() ?? "";
	} catch {
		return "";
	}
}
async function readJsonBody(req) {
	return await new Promise((resolve) => {
		const chunks = [];
		let total = 0;
		let settled = false;
		const finish = (result) => {
			if (settled) return;
			settled = true;
			resolve(result);
		};
		req.on("data", (chunk) => {
			if (settled) return;
			const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
			total += buf.length;
			if (total > MAX_JSON_BODY_BYTES) {
				finish({
					ok: false,
					status: 413,
					error: "request body too large"
				});
				return;
			}
			chunks.push(buf);
		});
		req.on("end", () => {
			if (settled) return;
			const text = Buffer.concat(chunks).toString("utf8").trim();
			if (text.length === 0) {
				finish({
					ok: false,
					status: 400,
					error: "empty request body"
				});
				return;
			}
			try {
				finish({
					ok: true,
					value: JSON.parse(text)
				});
			} catch {
				finish({
					ok: false,
					status: 400,
					error: "invalid json body"
				});
			}
		});
		req.on("error", () => {
			finish({
				ok: false,
				status: 400,
				error: "failed to read request body"
			});
		});
	});
}
async function listCatalogProviders(ctx) {
	if (typeof ctx.llm.listProviders !== "function") return [];
	let registered = [];
	try {
		registered = ctx.llm.listProviders() ?? [];
	} catch (error) {
		ctx.logger.warn(`goal-verifier: listProviders failed: ${error instanceof Error ? error.message : String(error)}`);
		return [];
	}
	return await Promise.all(registered.map(async (provider) => {
		if (typeof ctx.llm.listModels !== "function") return {
			id: provider.id,
			name: provider.name || provider.id,
			models: []
		};
		try {
			const models = await ctx.llm.listModels(provider.id);
			return {
				id: provider.id,
				name: provider.name || provider.id,
				models: models.map((m) => ({
					id: m.id,
					name: m.name || m.id,
					...m.description ? { description: m.description } : {}
				}))
			};
		} catch (error) {
			return {
				id: provider.id,
				name: provider.name || provider.id,
				models: [],
				error: error instanceof Error ? error.message : String(error)
			};
		}
	}));
}
async function resolveRouteEfforts(ctx, provider, model) {
	if (provider.length === 0 || model.length === 0 || typeof ctx.llm.resolveModelInfo !== "function") return null;
	try {
		const reasoning = (await ctx.llm.resolveModelInfo(provider, model)).reasoning;
		if (reasoning === void 0 || reasoning.efforts.length === 0) return { efforts: [] };
		return {
			efforts: reasoning.efforts.map((e) => ({
				id: String(e.id),
				name: e.name || String(e.id),
				...e.description ? { description: e.description } : {}
			})),
			...reasoning.defaultEffort ? { defaultEffort: String(reasoning.defaultEffort) } : {}
		};
	} catch {
		return null;
	}
}
function apply(ctx, config) {
	const pluginDefaults = resolvePluginDefaults(config);
	let storedSelection = readStoredVerifierModelSync$1(void 0, (message) => ctx.logger.warn(message));
	let writeChain = Promise.resolve();
	const currentSelection = () => resolveEffectiveSelection$1(storedSelection, pluginDefaults);
	const currentVerifierConfig = () => selectionToVerifierConfig(currentSelection(), pluginDefaults.maxTokens);
	ctx.effect(() => installGoalToolMask$1(ctx), "goal-verifier: tool mask");
	const driver = installGoalVerifierDriver$1(ctx, currentVerifierConfig);
	ctx.effect(() => {
		const webServer = ctx.get("webServer");
		if (webServer === void 0) return () => {};
		const openStreams = /* @__PURE__ */ new Set();
		const offStatus = webServer.register({
			method: "GET",
			path: "/api/goal-verifier/status",
			handler: async (req, res) => {
				if (!isLocalBrowserRequest(req)) {
					jsonResponse(res, 403, { error: "forbidden" });
					return;
				}
				const sessionId = queryParam(req, "session");
				if (sessionId.length === 0) {
					jsonResponse(res, 400, { error: "missing session" });
					return;
				}
				jsonResponse(res, 200, await driver.getStatus(sessionId));
			}
		});
		const offEvents = webServer.register({
			method: "GET",
			path: "/api/goal-verifier/events",
			handler: async (req, res) => {
				if (!isLocalBrowserRequest(req)) {
					jsonResponse(res, 403, { error: "forbidden" });
					return;
				}
				const sessionId = queryParam(req, "session");
				if (sessionId.length === 0) {
					jsonResponse(res, 400, { error: "missing session" });
					return;
				}
				res.writeHead(200, {
					"content-type": "text/event-stream; charset=utf-8",
					"cache-control": "no-cache, no-transform",
					connection: "keep-alive"
				});
				res.flushHeaders?.();
				let closed = false;
				const writeSnapshot = (snapshot) => {
					if (closed || res.writableEnded) return;
					try {
						res.write(`data: ${JSON.stringify(snapshot)}\n\n`);
					} catch {
						cleanup();
					}
				};
				const unsubscribe = driver.subscribeStatus(sessionId, writeSnapshot);
				const heartbeat = setInterval(() => {
					if (closed || res.writableEnded) {
						cleanup();
						return;
					}
					try {
						res.write(": keepalive\n\n");
					} catch {
						cleanup();
					}
				}, 25e3);
				heartbeat.unref?.();
				const cleanup = () => {
					if (closed) return;
					closed = true;
					clearInterval(heartbeat);
					unsubscribe();
					openStreams.delete(cleanup);
					if (!res.writableEnded) try {
						res.end();
					} catch {}
				};
				openStreams.add(cleanup);
				req.on("close", cleanup);
				req.on("aborted", cleanup);
				writeSnapshot(await driver.getStatus(sessionId));
			}
		});
		const offModelConfigGet = webServer.register({
			method: "GET",
			path: "/api/goal-verifier/model-config",
			handler: async (req, res) => {
				if (!isLocalBrowserRequest(req)) {
					jsonResponse(res, 403, { error: "forbidden" });
					return;
				}
				const selection = currentSelection();
				const [providers, selectedEfforts] = await Promise.all([listCatalogProviders(ctx), selection.mode === "custom" ? resolveRouteEfforts(ctx, selection.provider, selection.model) : Promise.resolve(null)]);
				jsonResponse(res, 200, {
					config: selection,
					providers,
					selectedEfforts
				});
			}
		});
		const offModelEffortsGet = webServer.register({
			method: "GET",
			path: "/api/goal-verifier/model-efforts",
			handler: async (req, res) => {
				if (!isLocalBrowserRequest(req)) {
					jsonResponse(res, 403, { error: "forbidden" });
					return;
				}
				const provider = queryParam(req, "provider");
				const model = queryParam(req, "model");
				if (provider.length === 0 || model.length === 0) {
					jsonResponse(res, 400, { error: "missing provider or model" });
					return;
				}
				jsonResponse(res, 200, await resolveRouteEfforts(ctx, provider, model) ?? { efforts: [] });
			}
		});
		const offModelConfigPost = webServer.register({
			method: "POST",
			path: "/api/goal-verifier/model-config",
			handler: async (req, res) => {
				if (!isLocalBrowserRequest(req)) {
					jsonResponse(res, 403, { error: "forbidden" });
					return;
				}
				const body = await readJsonBody(req);
				if (!body.ok) {
					jsonResponse(res, body.status, { error: body.error });
					return;
				}
				const candidate = body.value !== null && typeof body.value === "object" && !Array.isArray(body.value) ? body.value : null;
				const mode = candidate?.mode;
				if (mode !== "follow-session" && mode !== "custom") {
					jsonResponse(res, 400, { error: "mode must be \"follow-session\" or \"custom\"" });
					return;
				}
				const provider = typeof candidate?.provider === "string" ? candidate.provider.trim() : "";
				const model = typeof candidate?.model === "string" ? candidate.model.trim() : "";
				const reasoningEffort = typeof candidate?.reasoningEffort === "string" ? candidate.reasoningEffort.trim() : "";
				if (mode === "custom" && (provider.length === 0 || model.length === 0)) {
					jsonResponse(res, 400, { error: "custom mode requires both provider and model" });
					return;
				}
				const validated = parseStoredVerifierModel$1({
					version: 1,
					mode,
					provider,
					model,
					reasoningEffort
				});
				if (validated === void 0) {
					jsonResponse(res, 400, { error: "invalid verifier model configuration" });
					return;
				}
				try {
					const persist = writeChain.then(async () => {
						const saved = await writeStoredVerifierModel$1(validated);
						storedSelection = saved;
						return saved;
					});
					writeChain = persist.catch(() => {});
					await persist;
				} catch (error) {
					const detail = error instanceof Error ? error.message : String(error);
					ctx.logger.warn(`goal-verifier: failed to persist model config to ${modelConfigStorePath$1()}: ${detail}`);
					jsonResponse(res, 500, { error: "failed to save verifier model configuration" });
					return;
				}
				const selection = currentSelection();
				jsonResponse(res, 200, {
					config: selection,
					selectedEfforts: selection.mode === "custom" ? await resolveRouteEfforts(ctx, selection.provider, selection.model) : null
				});
			}
		});
		return () => {
			offStatus();
			offEvents();
			offModelConfigGet();
			offModelEffortsGet();
			offModelConfigPost();
			for (const close of [...openStreams]) close();
			openStreams.clear();
		};
	}, "goal-verifier: web routes");
}
export { Config, DEFAULT_VERIFIER_CONFIG, GET_GOAL_DESCRIPTION, apply, compactLabel, createVerificationStore, createWaitSourcesTracker, dshHome, escapeGoalPromptText, inject, installGoalToolMask, installGoalVerifierDriver, modelConfigStorePath, name, parseStoredVerifications, parseStoredVerifierModel, parseVerifierOutput, readSessionVerificationsSync, readStoredVerifierModelSync, renderGoalContinuationPrompt, renderVerifierPrompt, resolveEffectiveSelection, resolveVerifierRoute, runGoalVerifier, verificationStoreDir, verificationStoreFilePath, writeSessionVerifications, writeStoredVerifierModel };

//# sourceMappingURL=index.js.map