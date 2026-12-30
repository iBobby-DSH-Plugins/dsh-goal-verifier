import { BlockAssembler, LLM_FAILURE_CODES } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, HostContext } from './host-contract.js'
import { PlanFault } from './plan-contract.js'
import type { RequestLog } from './adjustment-log.js'

/** A silent adapter must not hold the working agent indefinitely at pre-step.
 * Each timed attempt gets its own signal and assembler, including the retry. */
async function streamResponse(ctx: HostContext, options: GenerateOptions, owner: AbortSignal,
  response: BlockAssembler, timeoutMs?: number) {
  const signal = timeoutMs ? AbortSignal.any([owner, AbortSignal.timeout(timeoutMs)]) : owner
  const stream = async () => {
    for await (const chunk of ctx.llm.stream(timeoutMs ? { ...options, signal } : options)) {
      signal.throwIfAborted()
      response.push(chunk)
    }
    signal.throwIfAborted()
  }
  if (!timeoutMs) return stream()
  let abort!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try { await Promise.race([stream(), cancelled]) }
  finally { signal.removeEventListener('abort', abort) }
}

/** Retry with a fresh assembler. Only safe checklist validation hints may be appended. */
export async function goalRequest<T>(
  ctx: HostContext, options: GenerateOptions, signal: AbortSignal,
  phase: 'startup' | 'work-summary' | 'verification' | 'goal-planner' | 'goal-block-review',
  read: (response: BlockAssembler) => T, log?: RequestLog, timeoutMs?: number,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted()
    const response = new BlockAssembler()
    const startedAt = Date.now()
    let streamed = false
    try {
      await streamResponse(ctx, options, signal, response, timeoutMs)
      signal.throwIfAborted()
      streamed = true
      // An adapter can abort independently of the caller. Only the owner's
      // signal cancels the transaction without retrying or reporting failure.
      if (response.finish.kind === 'aborted') throw new Error('Upstream request aborted')
      return read(response)
    } catch (error) {
      if (signal.aborted) throw error
      const finish = streamed ? response.finish.kind : 'stream-error'
      const failure = response.finish.kind === 'error' ? response.finish.failure : undefined
      // Adapter-defined codes and exception names may contain arbitrary provider text.
      const code = failure?.code
      const status = failure?.status
      const retry = attempt === 1
      const usage = response.usage
      const hint = streamed && error instanceof PlanFault ? error.diagnostic() : undefined
      const record = {
        ...hint,
        sessionId: String(options.sessionId), startedAt, phase, attempt, retry, finish,
        provider: options.provider, model: options.model, reasoningEffort: options.reasoningEffort,
        code: typeof code === 'string' && (Object.hasOwn(LLM_FAILURE_CODES, code) || /^HTTP_[1-5][0-9]{2}$/.test(code))
          ? code : undefined,
        httpStatus: status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined,
        nonReasoningOutputTokens: usage?.reasoningTokens !== undefined && usage.outputTokens >= usage.reasoningTokens
          ? usage.outputTokens - usage.reasoningTokens : undefined,
      }
      log?.append(record, usage)
      ctx.logger.warn(`goal-verifier: ${phase} failed (${finish}), attempt ${attempt}, retry=${retry}`)
      if (!retry) throw error
      if (hint) {
        const message = options.messages[0]
        const block = message?.content[0]
        if (message?.role === 'user' && block?.type === 'text') {
          const text = JSON.stringify({ ...JSON.parse(block.text), retryCorrection: hint })
          options = { ...options, messages: [{ ...message, content: [{ type: 'text', text }] }] }
        }
      }
    }
  }
}
