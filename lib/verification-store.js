import { dshHome } from "./model-config-store.js";
import { safeFailureReason } from "./errors.js";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mkdir, rename, writeFile } from "node:fs/promises";
// src/verification-store.ts
/**
* Atomic per-session JSON persistence for post-turn goal verification records.
*
* State directory: $DSH_HOME/plugin/data/goal-verifier/verifications/
* File shape: { version: 1, sessionId: string, records: GoalVerificationRecord[] }
*
* Keeps in-memory timeline state synchronized with disk so both live sessions
* and reopened historical sessions display ZCode-style post-turn verification
* dividers without mutating DSH's session log format.
* @module dsh-goal-verifier/verification-store
*/
const STORE_VERSION = 1;
const RECENT_RECORDS = 200;
const MAX_TEXT_CHARS = 4e3;
const MAX_CACHED_SESSIONS = 128;
const VALID_OUTCOMES = /* @__PURE__ */ new Set([
	"running",
	"complete",
	"incomplete",
	"blocked",
	"cancelled",
	"failed"
]);
/** Absolute directory storing per-session goal verification timelines. */
function verificationStoreDir(home = dshHome()) {
	return join(home, "plugin", "data", "goal-verifier", "verifications");
}
/**
* Deterministic, path-traversal-proof filename for one session id.
* Includes a short SHA-256 suffix so case-insensitive filesystems never collide
* distinct session ids.
*/
function verificationStoreFilePath(sessionId, home = dshHome()) {
	return join(verificationStoreDir(home), sessionFileStem(sessionId) + ".json");
}
function sessionFileStem(sessionId) {
	return `${sessionId.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._-]+/, "").slice(0, 64) || "session"}-${createHash("sha256").update(sessionId).digest("hex").slice(0, 12)}`;
}
/** The current goal may span more turns than the UI history window. */
function retainTimeline(records) {
	if (records.length <= RECENT_RECORDS) return records;
	const latest = records.at(-1)?.goalId;
	return records.filter((record, index) => record.goalId === latest || index >= records.length - RECENT_RECORDS);
}
function clampText(value) {
	if (typeof value !== "string") return void 0;
	const trimmed = value.trim();
	if (trimmed.length === 0) return void 0;
	return trimmed.length > MAX_TEXT_CHARS ? trimmed.slice(0, 3999) + "…" : trimmed;
}
function sanitizeRecord(raw, normalizeRunning) {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return void 0;
	const r = raw;
	const id = typeof r.id === "string" ? r.id.trim() : "";
	const goalId = typeof r.goalId === "string" ? r.goalId.trim() : "";
	const revision = typeof r.revision === "number" && Number.isSafeInteger(r.revision) && r.revision >= 0 ? r.revision : -1;
	const iteration = typeof r.iteration === "number" && Number.isSafeInteger(r.iteration) && r.iteration >= 1 ? r.iteration : -1;
	const turn = typeof r.turn === "number" && Number.isSafeInteger(r.turn) && r.turn >= 0 ? r.turn : -1;
	const startedAt = typeof r.startedAt === "number" && Number.isSafeInteger(r.startedAt) && r.startedAt >= 0 ? r.startedAt : -1;
	const rawOutcome = r.outcome;
	if (!id || !goalId || revision < 0 || iteration < 1 || turn < 0 || startedAt < 0) return void 0;
	if (typeof rawOutcome !== "string" || !VALID_OUTCOMES.has(rawOutcome)) return void 0;
	const outcome = normalizeRunning && rawOutcome === "running" ? "cancelled" : rawOutcome;
	const provider = clampText(r.provider);
	const model = clampText(r.model);
	const reasoningEffort = clampText(r.reasoningEffort);
	const reason = outcome === "failed" ? safeFailureReason(r.reason) : outcome === "cancelled" || outcome === "running" ? void 0 : typeof r.reason === "string" ? r.reason.trim() : void 0;
	const continuationPrompt = outcome === "incomplete" && typeof r.continuationPrompt === "string" ? r.continuationPrompt.trim() : void 0;
	const nextAction = outcome === "incomplete" && typeof r.nextAction === "string" ? r.nextAction.trim() : void 0;
	const rows = r.handoffRows;
	const handoffRows = continuationPrompt && rows && Number.isSafeInteger(rows.checkpoint) && Number.isSafeInteger(rows.trigger) && rows.checkpoint >= 0 && rows.trigger > rows.checkpoint ? {
		checkpoint: rows.checkpoint,
		trigger: rows.trigger
	} : void 0;
	const workSummaries = Array.isArray(r.workSummaries) ? r.workSummaries.flatMap((item) => item && Number.isSafeInteger(item.turn) && item.turn > 0 && item.turn <= turn && typeof item.text === "string" && item.text.trim() ? [{
		turn: Number(item.turn),
		text: String(item.text).trim(),
		...clampText(item.checkpoint?.provider) && clampText(item.checkpoint?.model) && typeof item.checkpoint.surface === "string" && /^[a-f0-9]{64}$/.test(item.checkpoint.surface) ? { checkpoint: {
			provider: item.checkpoint.provider,
			model: item.checkpoint.model,
			surface: item.checkpoint.surface
		} } : {},
		...Number.isSafeInteger(item.inputTokens) && item.inputTokens >= 0 && Number.isSafeInteger(item.outputTokens) && item.outputTokens >= 0 ? {
			inputTokens: item.inputTokens,
			outputTokens: item.outputTokens
		} : {},
		...Number.isSafeInteger(item.items) && item.items >= 0 ? { items: item.items } : {},
		...Number.isSafeInteger(item.tokens) && item.tokens >= 0 ? { tokens: item.tokens } : {}
	}] : []) : [];
	const missingSummaryTurns = outcome === "failed" && Array.isArray(r.missingSummaryTurns) ? [...new Set(r.missingSummaryTurns.filter((n) => Number.isSafeInteger(n) && n > 0 && n <= turn))] : [];
	const rawFinished = r.finishedAt;
	const finishedAt = outcome === "running" ? void 0 : typeof rawFinished === "number" && Number.isSafeInteger(rawFinished) && rawFinished >= startedAt ? rawFinished : startedAt;
	return {
		id,
		goalId,
		revision,
		iteration,
		turn,
		outcome,
		...provider ? { provider } : {},
		...model ? { model } : {},
		...reasoningEffort ? { reasoningEffort } : {},
		...reason ? { reason } : {},
		...handoffRows ? { handoffRows } : {},
		...outcome === "complete" && typeof r.completionCheckpoint === "number" && Number.isSafeInteger(r.completionCheckpoint) && r.completionCheckpoint >= 0 ? { completionCheckpoint: r.completionCheckpoint } : {},
		...workSummaries.length ? { workSummaries } : {},
		...missingSummaryTurns.length ? { missingSummaryTurns } : {},
		...continuationPrompt ? { continuationPrompt } : {},
		...nextAction ? { nextAction } : {},
		startedAt,
		...finishedAt !== void 0 ? { finishedAt } : {}
	};
}
/** Parse and validate one stored verification file payload, normalizing crash-interrupted 'running' rows to 'cancelled'. */
function parseStoredVerifications(raw) {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return void 0;
	const obj = raw;
	if (obj.version !== STORE_VERSION) return void 0;
	const sessionId = typeof obj.sessionId === "string" ? obj.sessionId.trim() : "";
	if (sessionId.length === 0 || !Array.isArray(obj.records)) return void 0;
	const seen = /* @__PURE__ */ new Set();
	const records = [];
	for (const item of obj.records) {
		const parsed = sanitizeRecord(item, true);
		if (parsed === void 0 || seen.has(parsed.id)) continue;
		seen.add(parsed.id);
		records.push(parsed);
	}
	return {
		version: STORE_VERSION,
		sessionId,
		records: retainTimeline(records)
	};
}
/** Synchronously load persisted verification records for one session (empty list when missing/malformed). */
function readSessionVerificationsSync(sessionId, home = dshHome(), warn) {
	const target = verificationStoreFilePath(sessionId, home);
	try {
		const text = readFileSync(target, "utf8");
		const parsed = parseStoredVerifications(JSON.parse(text));
		if (parsed === void 0) {
			warn?.(`goal-verifier: ignoring malformed verification timeline at ${target}`);
			return [];
		}
		return [...parsed.records];
	} catch (error) {
		if (error?.code !== "ENOENT") {
			const detail = error instanceof Error ? error.message : String(error);
			warn?.(`goal-verifier: failed to read ${target}: ${detail}`);
		}
		return [];
	}
}
/** Atomically write one session's verification timeline to disk. */
async function writeSessionVerifications(sessionId, records, home = dshHome()) {
	const sanitized = [];
	for (const item of records) {
		const parsed = sanitizeRecord(item, false);
		if (parsed !== void 0) sanitized.push(parsed);
	}
	const payload = {
		version: STORE_VERSION,
		sessionId,
		records: retainTimeline(sanitized)
	};
	const target = verificationStoreFilePath(sessionId, home);
	const dir = dirname(target);
	await mkdir(dir, {
		recursive: true,
		mode: 448
	});
	const tmp = join(dir, `.verifications.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
	await writeFile(tmp, JSON.stringify(payload, null, 2) + "\n", {
		encoding: "utf8",
		mode: 384,
		flag: "wx"
	});
	await rename(tmp, target);
}
function createVerificationStore(options) {
	const cache = /* @__PURE__ */ new Map();
	const writeChains = /* @__PURE__ */ new Map();
	const releasing = /* @__PURE__ */ new Set();
	const resolveHome = () => options?.home ?? dshHome();
	function ensureLoaded(sessionId) {
		releasing.delete(sessionId);
		const existing = cache.get(sessionId);
		if (existing !== void 0) {
			cache.delete(sessionId);
			cache.set(sessionId, existing);
			return existing;
		}
		const loaded = readSessionVerificationsSync(sessionId, resolveHome(), options?.warn);
		trimCache(127);
		cache.set(sessionId, loaded);
		return loaded;
	}
	function trimCache(limit) {
		if (cache.size <= limit) return;
		for (const [id, records] of cache) {
			if (writeChains.has(id) || records.some((record) => record.outcome === "running")) continue;
			cache.delete(id);
			if (cache.size <= limit) break;
		}
	}
	function schedulePersist(sessionId, snapshot) {
		const settledOnly = snapshot.filter((r) => r.outcome !== "running");
		const home = resolveHome();
		const tracked = (writeChains.get(sessionId) ?? Promise.resolve()).then(async () => {
			try {
				await writeSessionVerifications(sessionId, settledOnly, home);
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error);
				options?.warn?.(`goal-verifier: failed to persist verification timeline for "${sessionId}": ${detail}`);
			}
		}).finally(() => {
			if (writeChains.get(sessionId) !== tracked) return;
			writeChains.delete(sessionId);
			if (releasing.delete(sessionId)) cache.delete(sessionId);
			trimCache(MAX_CACHED_SESSIONS);
		});
		writeChains.set(sessionId, tracked);
	}
	return {
		list(sessionId) {
			if (!sessionId) return [];
			return [...ensureLoaded(sessionId)];
		},
		nextIteration(sessionId, goalId) {
			const records = ensureLoaded(sessionId);
			let max = 0;
			for (const record of records) if (record.goalId === goalId && record.iteration > max) max = record.iteration;
			return max + 1;
		},
		upsert(sessionId, record, persist = true) {
			const cleaned = sanitizeRecord(record, false) ?? record;
			const current = ensureLoaded(sessionId);
			const idx = current.findIndex((item) => item.id === cleaned.id);
			let nextList;
			if (idx >= 0) nextList = [
				...current.slice(0, idx),
				cleaned,
				...current.slice(idx + 1)
			];
			else nextList = retainTimeline([...current, cleaned]);
			cache.set(sessionId, nextList);
			if (persist && cleaned.outcome !== "running") schedulePersist(sessionId, nextList);
			return [...nextList];
		},
		release(sessionId) {
			if (writeChains.has(sessionId)) releasing.add(sessionId);
			else cache.delete(sessionId);
		},
		async flush(sessionId) {
			if (sessionId !== void 0) {
				await (writeChains.get(sessionId) ?? Promise.resolve());
				return;
			}
			await Promise.all([...writeChains.values()]);
		}
	};
}
export { createVerificationStore, parseStoredVerifications, readSessionVerificationsSync, sessionFileStem, verificationStoreDir, verificationStoreFilePath, writeSessionVerifications };

//# sourceMappingURL=verification-store.js.map