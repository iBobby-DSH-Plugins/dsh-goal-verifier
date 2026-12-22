import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import type { Agent, GoalView, HostContext } from './host-contract.js'
import { resolveVerifierRoute } from './verifier.js'
import type { VerifierConfig } from './verifier.js'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap { 'goal-adjustment': true }
}

export const GOAL_ADJUSTMENT = __PROMPT_GOAL_ADJUSTMENT__

/** Deliberately accept no transcript, event, tools, session prompt or verifier evidence. */
export async function adjustedObjective(
  llm: HostContext['llm'], route: NonNullable<ReturnType<typeof resolveVerifierRoute>>,
  currentObjective: string, newUserMessages: readonly string[], maxTokens: number, signal: AbortSignal,
): Promise<string | undefined> {
  const text = JSON.stringify({ currentObjective, newUserMessages })
  const assembler = new BlockAssembler()
  for await (const chunk of llm.stream({
    ...route, purpose: 'goal-adjustment', system: GOAL_ADJUSTMENT,
    messages: [{ role: 'user', content: [{ type: 'text', text }] }],
    tools: [], maxTokens, signal,
  })) {
    signal.throwIfAborted()
    assembler.push(chunk)
  }
  signal.throwIfAborted()
  if (assembler.finish.kind !== 'stop' || assembler.blocks().some(b => b.type !== 'text' && b.type !== 'reasoning')) {
    throw new Error('Incomplete Goal adjustment')
  }
  const raw = assembler.blocks().flatMap(block => block.type === 'text' ? [block.text] : []).join('')
  const result = JSON.parse(raw) as { decision?: unknown; objective?: unknown }
  if (result?.decision === 'unchanged') return
  if (result?.decision !== 'update' || typeof result.objective !== 'string' || !result.objective.trim()) {
    throw new Error('Invalid Goal adjustment')
  }
  const revised = result.objective.trim()
  return revised === currentObjective.trim() ? undefined : revised
}

/** Coalesce adjacent human input. A second batch waits for the first edit,
 * then resolves a fresh objective. Manual mutations invalidate the entire queue.
 */
export class GoalAdjustments {
  private pending: string[] = []
  private controller?: AbortController
  private task?: Promise<void>
  private committing = false

  constructor(
    private readonly ctx: HostContext, private readonly agent: Agent,
    private readonly current: () => GoalView | undefined, private readonly config: () => VerifierConfig,
  ) {}

  invalidate(manualEdit = false): void {
    if (manualEdit && this.committing) return
    this.pending = []
    this.controller?.abort()
    this.controller = undefined
    this.task = undefined
  }

  enqueue(text: string): void {
    if (!text.trim() || !this.current()) return
    this.pending.push(text)
    if (this.task) return
    const controller = this.controller = new AbortController()
    this.task = this.ctx.agents.withoutInitiator(async () => {
      try {
        await new Promise<void>(resolve => setTimeout(resolve, 75))
        while (!controller.signal.aborted && this.pending.length) {
          const batch = this.pending.splice(0)
          const goal = this.current()
          if (!goal) return
          try {
            const config = this.config()
            const route = resolveVerifierRoute(this.agent, config)
            if (!route) throw new Error('No adjustment model configured')
            const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)])
            const objective = await adjustedObjective(this.ctx.llm, route, goal.objective, batch, config.maxTokens, signal)
            const latest = this.current()
            if (!objective || signal.aborted || latest?.id !== goal.id || latest.revision !== goal.revision) continue
            this.committing = true
            try {
              this.ctx.goals.edit(this.agent, { id: goal.id, revision: goal.revision }, { objective })
            } finally {
              this.committing = false
            }
          } catch {
            if (!controller.signal.aborted) this.ctx.logger.warn('goal-verifier: adjustment failed, retaining the current objective')
          }
        }
      } finally {
        if (this.controller === controller) {
          this.task = undefined
          this.controller = undefined
        }
      }
    })
  }

  async settle(signal?: AbortSignal): Promise<void> {
    const task = this.task
    const owner = this.controller
    if (!task || !owner || signal?.aborted) return
    const stop = signal ? AbortSignal.any([signal, owner.signal]) : owner.signal
    let release!: () => void
    const cancelled = new Promise<void>(resolve => { release = resolve })
    stop.addEventListener('abort', release, { once: true })
    try { await Promise.race([task, cancelled]) }
    finally { stop.removeEventListener('abort', release) }
  }
}
