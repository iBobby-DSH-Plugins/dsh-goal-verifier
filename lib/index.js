import z from "@deepseek-ai/schemastery";
import { GET_GOAL_DESCRIPTION, installGoalToolMask, installGoalToolMask as installGoalToolMask$1 } from "./tool-mask.js";
import { installGoalVerifierDriver, installGoalVerifierDriver as installGoalVerifierDriver$1 } from "./driver.js";
import { DEFAULT_VERIFIER_CONFIG, DEFAULT_VERIFIER_CONFIG as DEFAULT_VERIFIER_CONFIG$1, escapeGoalPromptText, parseVerifierOutput, renderGoalContinuationPrompt, renderVerifierPrompt, runGoalVerifier } from "./verifier.js";
import { compactLabel, createWaitSourcesTracker } from "./wait-sources.js";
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
	maxTokens: z.number().step(1).min(64).default(1024)
});
function resolveConfig(config) {
	return {
		verifierProvider: typeof config?.verifierProvider === "string" ? config.verifierProvider.trim() : "",
		verifierModel: typeof config?.verifierModel === "string" ? config.verifierModel.trim() : "",
		maxTokens: typeof config?.maxTokens === "number" && Number.isSafeInteger(config.maxTokens) && config.maxTokens >= 64 ? config.maxTokens : DEFAULT_VERIFIER_CONFIG$1.maxTokens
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
function sessionFromUrl(req) {
	try {
		return new URL(req.url ?? "/", "http://goal-verifier.local").searchParams.get("session") ?? "";
	} catch {
		return "";
	}
}
function apply(ctx, config) {
	const resolved = resolveConfig(config);
	ctx.effect(() => installGoalToolMask$1(ctx), "goal-verifier: tool mask");
	const driver = installGoalVerifierDriver$1(ctx, resolved);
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
				const sessionId = sessionFromUrl(req);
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
				const sessionId = sessionFromUrl(req);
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
		return () => {
			offStatus();
			offEvents();
			for (const close of [...openStreams]) close();
			openStreams.clear();
		};
	}, "goal-verifier: web routes");
}
export { Config, DEFAULT_VERIFIER_CONFIG, GET_GOAL_DESCRIPTION, apply, compactLabel, createWaitSourcesTracker, escapeGoalPromptText, inject, installGoalToolMask, installGoalVerifierDriver, name, parseVerifierOutput, renderGoalContinuationPrompt, renderVerifierPrompt, runGoalVerifier };

//# sourceMappingURL=index.js.map