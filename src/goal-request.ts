import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, HostContext } from './host-contract.js'
import type { RequestLog } from './adjustment-log.js'

/** Reuse the exact request, with a fresh assembler per attempt. Never log content. */
export async function goalRequest<T>(
  ctx: HostContext, options: GenerateOptions, signal: AbortSignal,
  phase: 'startup' | 'work-summary' | 'verification',
  read: (response: BlockAssembler) => T, log?: RequestLog,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted()
    const response = new BlockAssembler()
    const startedAt = Date.now()
    let streamed = false
    try {
      for await (const chunk of ctx.llm.stream(options)) {
        signal.throwIfAborted()
        response.push(chunk)
      }
      signal.throwIfAborted()
      streamed = true
      return read(response)
    } catch (error) {
      if (signal.aborted || response.finish.kind === 'aborted') throw error
      const finish = streamed ? response.finish.kind : 'stream-error'
      const failure = response.finish.kind === 'error' ? response.finish.failure : undefined
      const retry = attempt === 1
      const usage = response.usage
      const record = {
        sessionId: String(options.sessionId), startedAt, phase, attempt, retry, finish,
        provider: options.provider, model: options.model, reasoningEffort: options.reasoningEffort,
        error: error instanceof Error ? error.name : 'Error',
        code: failure?.code, httpStatus: failure?.status,
        nonReasoningOutputTokens: usage?.reasoningTokens !== undefined && usage.outputTokens >= usage.reasoningTokens
          ? usage.outputTokens - usage.reasoningTokens : undefined,
      }
      log?.append(record, usage)
      ctx.logger.warn(`goal-verifier: ${phase} failed (${finish}), attempt ${attempt}, retry=${retry}`)
      if (!retry) throw error
    }
  }
}
