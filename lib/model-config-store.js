import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
// src/model-config-store.ts
/**
* Atomic JSON persistence for the dedicated goal-verification model selection.
*
* State file: $DSH_HOME/plugin/data/goal-verifier/model-config.json
* Shape: { version: 1, mode: "follow-session" | "custom", provider: string, model: string, reasoningEffort: string }
* Written atomically via sibling temp file + rename. Missing or malformed files
* degrade cleanly to plugin Config / default without blocking startup.
* @module dsh-goal-verifier/model-config-store
*/
const STORE_VERSION = 1;
/** Resolve the DSH home directory (matching sibling local DSH plugins). */
function dshHome() {
	const fromEnv = process.env.DSH_HOME?.trim();
	return fromEnv && fromEnv.length > 0 ? fromEnv : join(homedir(), ".dsh");
}
/** Absolute path to the persisted verifier model selection JSON file. */
function modelConfigStorePath(home = dshHome()) {
	return join(home, "plugin", "data", "goal-verifier", "model-config.json");
}
/** Normalize and validate one raw stored JSON object; returns undefined if invalid. */
function parseStoredVerifierModel(raw) {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return void 0;
	const record = raw;
	if (record.version !== STORE_VERSION) return void 0;
	const mode = record.mode;
	if (mode !== "follow-session" && mode !== "custom") return void 0;
	const provider = typeof record.provider === "string" ? record.provider.trim() : "";
	const model = typeof record.model === "string" ? record.model.trim() : "";
	const reasoningEffort = typeof record.reasoningEffort === "string" ? record.reasoningEffort.trim() : "";
	if (mode === "custom" && (provider.length === 0 || model.length === 0)) return void 0;
	return {
		version: STORE_VERSION,
		mode,
		provider: mode === "custom" ? provider : "",
		model: mode === "custom" ? model : "",
		reasoningEffort: mode === "custom" ? reasoningEffort : ""
	};
}
/**
* Synchronously hydrate the stored selection at plugin startup so the first
* verification turn never races with disk I/O.
*/
function readStoredVerifierModelSync(home = dshHome(), warn) {
	const target = modelConfigStorePath(home);
	try {
		const text = readFileSync(target, "utf8");
		const parsed = parseStoredVerifierModel(JSON.parse(text));
		if (parsed === void 0) warn?.(`goal-verifier: ignoring malformed model config at ${target}`);
		return parsed;
	} catch (error) {
		if (error?.code !== "ENOENT") {
			const detail = error instanceof Error ? error.message : String(error);
			warn?.(`goal-verifier: failed to read ${target}: ${detail}`);
		}
		return;
	}
}
/** Atomically persist one validated verifier model selection to disk. */
async function writeStoredVerifierModel(input, home = dshHome()) {
	const normalized = parseStoredVerifierModel({
		version: STORE_VERSION,
		mode: input.mode,
		provider: input.provider ?? "",
		model: input.model ?? "",
		reasoningEffort: input.reasoningEffort ?? ""
	});
	if (normalized === void 0) throw new Error("Invalid verifier model selection: custom mode requires both provider and model.");
	const target = modelConfigStorePath(home);
	const dir = dirname(target);
	await mkdir(dir, { recursive: true });
	const tmp = join(dir, `.model-config.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
	await writeFile(tmp, JSON.stringify(normalized, null, 2) + "\n", "utf8");
	await rename(tmp, target);
	return normalized;
}
/**
* Compute the effective verifier model selection from persisted UI state and
* optional plugin Config defaults. Persisted user state always takes precedence.
*/
function resolveEffectiveSelection(stored, defaults) {
	if (stored !== void 0) return {
		mode: stored.mode,
		provider: stored.provider,
		model: stored.model,
		reasoningEffort: stored.reasoningEffort,
		source: "stored"
	};
	if (defaults.verifierProvider.length > 0 && defaults.verifierModel.length > 0) return {
		mode: "custom",
		provider: defaults.verifierProvider,
		model: defaults.verifierModel,
		reasoningEffort: defaults.verifierReasoningEffort,
		source: "plugin-config"
	};
	return {
		mode: "follow-session",
		provider: "",
		model: "",
		reasoningEffort: "",
		source: "default"
	};
}
export { dshHome, modelConfigStorePath, parseStoredVerifierModel, readStoredVerifierModelSync, resolveEffectiveSelection, writeStoredVerifierModel };

//# sourceMappingURL=model-config-store.js.map