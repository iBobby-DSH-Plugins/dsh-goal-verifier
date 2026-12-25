import { dshHome } from "./model-config-store.js";
import { sessionFileStem } from "./verification-store.js";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
// src/adjustment-log.ts
function adjustmentLogPath(sessionId, home = dshHome()) {
	return join(home, "plugin", "data", "goal-verifier", "adjustments", sessionFileStem(sessionId) + ".jsonl");
}
var RequestLog = class {
	warn;
	home;
	pathFor;
	writes = /* @__PURE__ */ new Map();
	constructor(warn, home = dshHome(), pathFor = errorLogPath) {
		this.warn = warn;
		this.home = home;
		this.pathFor = pathFor;
	}
	append(record, usage) {
		const { sessionId } = record;
		const durationMs = Math.max(0, Date.now() - record.startedAt);
		const write = (this.writes.get(sessionId) ?? Promise.resolve()).then(async () => {
			const path = this.pathFor(sessionId, this.home);
			const row = {
				...record,
				durationMs,
				usage: usage ? {
					inputTokens: usage.inputTokens,
					outputTokens: usage.outputTokens,
					totalTokens: usage.totalTokens,
					cacheReadTokens: usage.cacheReadTokens,
					cacheWriteTokens: usage.cacheWriteTokens,
					reasoningTokens: usage.reasoningTokens
				} : null
			};
			await mkdir(dirname(path), { recursive: true });
			await appendFile(path, JSON.stringify(row) + "\n", { mode: 384 });
		}).catch(() => this.warn("goal-verifier: failed to append request log")).finally(() => {
			if (this.writes.get(sessionId) === write) this.writes.delete(sessionId);
		});
		this.writes.set(sessionId, write);
	}
	async flush(sessionId) {
		if (sessionId !== void 0) await this.writes.get(sessionId);
		else await Promise.all(this.writes.values());
	}
};
function errorLogPath(sessionId, home) {
	return join(home, "plugin", "data", "goal-verifier", "errors", sessionFileStem(sessionId) + ".jsonl");
}
var AdjustmentLog = class extends RequestLog {
	constructor(warn, home = dshHome()) {
		super(warn, home, adjustmentLogPath);
	}
};
export { AdjustmentLog, RequestLog, adjustmentLogPath };

//# sourceMappingURL=adjustment-log.js.map