import { setTimeout as delay } from 'node:timers/promises'
import type { AdjustmentLog, AdjustmentRecord } from './adjustment-log.js'
import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import type { Agent, GoalView, HostContext } from './host-contract.js'
import { resolveVerifierRoute, withDefaultEffort } from './verifier.js'
import type { VerifierConfig } from './verifier.js'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap { 'goal-adjustment': true }
}

export const GOAL_ADJUSTMENT = __PROMPT_GOAL_ADJUSTMENT__

/** Deliberately accept no transcript, event, tools, session prompt or verifier evidence. */
async function requestAdjustment(
  llm: HostContext['llm'], route: NonNullable<ReturnType<typeof resolveVerifierRoute>>,
  currentObjective: string, newUserMessages: readonly string[], signal: AbortSignal,
  assembler: BlockAssembler,
): Promise<void> {
  const text = JSON.stringify({ currentObjective, newUserMessages })
  const target = await withDefaultEffort(llm, route, signal)
  signal.throwIfAborted()
  for await (const chunk of llm.stream({
    ...target, purpose: 'goal-adjustment', system: GOAL_ADJUSTMENT,
    messages: [{ role: 'user', content: [{ type: 'text', text }] }],
    tools: [], signal,
  })) {
    signal.throwIfAborted()
    assembler.push(chunk)
  }
  signal.throwIfAborted()
}

type ChecklistImpact = 'keep' | 'extend' | 'revise'
function parseAdjustment(assembler: BlockAssembler): { objective: string; checklist: ChecklistImpact } | undefined {
  if (assembler.finish.kind !== 'stop' || assembler.blocks().some(b => b.type !== 'text' && b.type !== 'reasoning')) {
    throw new Error('Incomplete Goal adjustment')
  }
  const raw = assembler.blocks().flatMap(block => block.type === 'text' ? [block.text] : []).join('')
  const result = JSON.parse(raw) as { decision?: unknown; objective?: unknown; checklist?: unknown }
  if (result?.decision === 'unchanged') return
  if (result?.decision !== 'update' || typeof result.objective !== 'string' || !result.objective.trim()) {
    throw new Error('Invalid Goal adjustment')
  }
  return { objective: result.objective.trim(),
    checklist: result.checklist === 'keep' || result.checklist === 'extend' ? result.checklist : 'revise' }
}

/** Reconsider all uncommitted messages together when input arrives in flight.
 * Manual mutations invalidate the entire queue.
 */
export class GoalAdjustments {
  private readonly queued = new Set<string>()
  private pending: { id: string; text: string }[] = []
  private controller?: AbortController
  private attempt?: AbortController
  private task?: Promise<void>
  private committing = false

  constructor(
    private readonly ctx: HostContext, private readonly agent: Agent,
    private readonly current: () => GoalView | undefined, private readonly config: () => VerifierConfig,
    private readonly log: AdjustmentLog,
    private readonly adjusted?: (before: GoalView, after: GoalView, impact: ChecklistImpact) => void,
  ) {}

  invalidate(manualEdit = false): void {
    if (manualEdit && this.committing) return
    this.queued.clear()
    this.pending = []
    this.controller?.abort()
    this.controller = undefined
    this.attempt = undefined
    this.task = undefined
  }

  // Inbox text is still editable or removable. Fence the old request now,
  // but consume only the committed user/message in enqueue().
  queuedInput(id: string): void {
    if (!this.current()) return
    this.queued.add(id)
    this.attempt?.abort()
  }

  discardedInput(id: string): void {
    if (this.queued.delete(id)) this.schedule()
  }

  enqueue(id: string, text: string): void {
    this.queued.delete(id)
    if (text.trim() && this.current() && !this.pending.some(message => message.id === id)) {
      this.pending.push({ id, text })
    }
    this.schedule()
  }

  private schedule(): void {
    if (this.task) {
      this.attempt?.abort()
      return
    }
    if (this.queued.size || !this.pending.length) return
    const controller = this.controller = new AbortController()
    this.task = this.ctx.agents.withoutInitiator(async () => {
      try {
        while (!controller.signal.aborted && !this.queued.size && this.pending.length) {
          // Keep settle() attached to the queue across debounce resets and replacement requests.
          const attempt = this.attempt = new AbortController()
          const signal = AbortSignal.any([controller.signal, attempt.signal])
          try {
            await delay(75, undefined, { signal })
          } catch (error) {
            if (!signal.aborted) throw error
          }
          if (signal.aborted) continue
          const goal = this.current()
          if (!goal) {
            this.pending = []
            return
          }
          await this.runBatch(goal, this.pending.splice(0), controller.signal, signal)
        }
      } finally {
        if (this.controller === controller) {
          this.attempt = undefined
          this.task = undefined
          this.controller = undefined
        }
      }
    })
  }

  private async runBatch(goal: GoalView, batch: { id: string; text: string }[], owner: AbortSignal, attempt: AbortSignal): Promise<void> {
    const record: AdjustmentRecord = {
      sessionId: this.agent.session.id, messageIds: batch.map(item => item.id),
      goalId: goal.id, revision: goal.revision, startedAt: Date.now(), outcome: 'no_model',
    }
    const assembler = new BlockAssembler()
    const signal = AbortSignal.any([attempt, AbortSignal.timeout(90_000)])
    // Some adapters ignore cancellation until their next chunk. Never wait for that chunk.
    let release!: () => void
    const cancelled = new Promise<void>(resolve => { release = resolve })
    signal.addEventListener('abort', release, { once: true })
    try {
      const config = this.config()
      const route = resolveVerifierRoute(this.agent, config)
      if (!route) throw new Error('No adjustment model configured')
      record.provider = route.provider
      record.model = route.model
      record.outcome = 'request_failed'
      await Promise.race([
        requestAdjustment(this.ctx.llm, route, goal.objective, batch.map(item => item.text), signal, assembler),
        cancelled,
      ])
      signal.throwIfAborted()
      if (assembler.finish.kind === 'error' || assembler.finish.kind === 'aborted') throw new Error('Request failed')
      record.outcome = 'invalid_output'
      const adjustment = parseAdjustment(assembler)
      const objective = adjustment?.objective
      if (adjustment) record.checklist = adjustment.checklist
      record.decision = objective === undefined ? 'unchanged' : 'update'
      const latest = this.current()
      if (latest?.id !== goal.id || latest.revision !== goal.revision) {
        record.outcome = 'stale'
      } else if (objective === undefined) {
        record.outcome = 'unchanged'
      } else if (objective === goal.objective.trim()) {
        record.outcome = 'identical'
      } else {
        record.outcome = 'edit_failed'
        this.committing = true
        try {
          const updated = this.ctx.goals.edit(this.agent, { id: goal.id, revision: goal.revision }, { objective })
          record.appliedRevision = updated.revision
          record.outcome = 'updated'
          this.adjusted?.(goal, updated, adjustment!.checklist)
        } finally {
          this.committing = false
        }
      }
    } catch {
      if (owner.aborted) record.outcome = 'cancelled'
      else if (attempt.aborted) {
        this.pending = batch.concat(this.pending)
        record.outcome = 'superseded'
      } else {
        if (signal.aborted) record.outcome = 'timeout'
        this.ctx.logger.warn('goal-verifier: adjustment failed, retaining the current objective')
      }
    } finally {
      signal.removeEventListener('abort', release)
      this.log.append(record, assembler.usage)
    }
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
