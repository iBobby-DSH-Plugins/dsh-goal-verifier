import { BlockAssembler } from "@deepseek-ai/dsh-llm";
// src/goal-request.ts
/** Reuse the exact request, with a fresh assembler per attempt. Never log content. */
async function goalRequest(ctx, options, signal, phase, read, log) {
	for (let attempt = 1;; attempt++) {
		signal.throwIfAborted();
		const response = new BlockAssembler();
		const startedAt = Date.now();
		let streamed = false;
		try {
			for await (const chunk of ctx.llm.stream(options)) {
				signal.throwIfAborted();
				response.push(chunk);
			}
			signal.throwIfAborted();
			streamed = true;
			return read(response);
		} catch (error) {
			if (signal.aborted || response.finish.kind === "aborted") throw error;
			const finish = streamed ? response.finish.kind : "stream-error";
			const failure = response.finish.kind === "error" ? response.finish.failure : void 0;
			const retry = attempt === 1;
			const usage = response.usage;
			const record = {
				sessionId: String(options.sessionId),
				startedAt,
				phase,
				attempt,
				retry,
				finish,
				provider: options.provider,
				model: options.model,
				reasoningEffort: options.reasoningEffort,
				error: error instanceof Error ? error.name : "Error",
				code: failure?.code,
				httpStatus: failure?.status,
				nonReasoningOutputTokens: usage?.reasoningTokens !== void 0 && usage.outputTokens >= usage.reasoningTokens ? usage.outputTokens - usage.reasoningTokens : void 0
			};
			log?.append(record, usage);
			ctx.logger.warn(`goal-verifier: ${phase} failed (${finish}), attempt ${attempt}, retry=${retry}`);
			if (!retry) throw error;
		}
	}
}
export { goalRequest };

//# sourceMappingURL=goal-request.js.map