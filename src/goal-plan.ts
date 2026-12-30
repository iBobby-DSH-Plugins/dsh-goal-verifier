import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-tool-todo'
import type { Agent, GoalView, HostContext, UserMessage } from './host-contract.js'
import { applyReviews, proposal, reconcile, updates } from './plan-contract.js'
import type { PlanItem, Proposal } from './plan-contract.js'
import { escapeGoalPromptText, resolveVerifierRoute, singleVerdict, withDefaultEffort } from './verifier.js'
import type { VerifierConfig } from './verifier.js'
import { goalRequest } from './goal-request.js'
import type { RequestLog } from './adjustment-log.js'
import { sessionFileStem } from './verification-store.js'
import { dshHome } from './model-config-store.js'

export const GOAL_PLANNER = __PROMPT_GOAL_PLANNER__
export const BLOCK_REVIEWER = __PROMPT_BLOCK_REVIEWER__

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'goal-planner': true
    'goal-block-review': true
  }
  interface MessageSourceMap {
    'goal-plan': { kind: 'goal-plan'; form: 'instructions'; goalId: string; revision: number; receipt: string }
  }
}

const history = z.object({
  id: z.string(), content: z.string(), blocker: z.string(), decision: z.enum(['confirmed', 'partial', 'actionable']),
  evidenceKey: z.string(), reason: z.string(), replacements: z.array(z.string()),
})
const stored = proposal.extend({
  version: z.literal(1), goalId: z.string(), sessionId: z.string(), digest: z.string(),
  pendingReview: z.array(z.string()), history: z.array(history),
})
type Stored = z.infer<typeof stored>
const digest = (goal: GoalView) => createHash('sha256').update(goal.objective).digest('hex')
const evidenceKey = (todos: PlanItem[], except: string) => createHash('sha256').update(JSON.stringify(
  todos.filter(t => t.id !== except && t.status === 'completed').map(t => [t.id, t.evidence]))).digest('hex')
const xml = (tag: string, data: unknown) =>
  '<' + tag + '>\n' + escapeGoalPromptText(JSON.stringify(data)) + '\n</' + tag + '>'

/** One live agent owns the checklist. Only the three-state view enters todo/write.
 * Synchronous atomic replacement keeps cancellation and publication in one tick. */
export class GoalPlan {
  private plan?: Stored
  private readonly path: string
  private controller = new AbortController()
  private reviewing?: Promise<void>
  private notices: string[] = []
  private receipt?: string
  private sentTurn?: number
  private lastWrite?: number
  private readonly failed = new Set<string>()
  private retryAfterResume = true

  constructor(private ctx: HostContext, private agent: Agent, private current: () => GoalView | undefined,
    private config: () => VerifierConfig, private log: RequestLog, home = dshHome()) {
    this.path = join(home, 'plugin', 'data', 'goal-verifier', 'plans', sessionFileStem(agent.session.id) + '.json')
  }

  cancel() {
    this.controller.abort()
    this.controller = new AbortController()
    this.reviewing = undefined
    this.failed.clear()
    this.notices = []
    this.receipt = undefined
    this.sentTurn = undefined
    this.retryAfterResume = true
  }

  delivered(receipt: string) {
    if (receipt !== this.receipt) return
    this.notices = []
    this.receipt = undefined
  }

  replacedView() { this.lastWrite = undefined }

  /** Defer beyond event publication and preserve any intervening ordinary write. */
  clearView(goalId: string) {
    const last = this.lastWrite
    if (this.plan?.goalId !== goalId || last === undefined) return
    queueMicrotask(() => {
      if (this.current() || this.lastWrite !== last) return
      try { this.agent.session.append('todo/write', { todos: [] }) } catch { /* already disposed */ }
    })
  }

  private restore(goal: GoalView) {
    if (this.plan?.goalId === goal.id) return this.plan
    this.plan = undefined
    try {
      const state = stored.parse(JSON.parse(readFileSync(this.path, 'utf8')))
      if (state.sessionId === this.agent.session.id && state.goalId === goal.id) this.plan = state
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.ctx.logger.warn('goal-verifier: cannot restore checklist, replanning')
    }
    return this.plan
  }

  private save(state: Stored) {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
    const tmp = this.path + '.' + randomUUID()
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600, flag: 'wx' })
    renameSync(tmp, this.path)
    this.plan = state
  }

  private publish() {
    if (!this.plan) return
    const { todos, pendingReview } = this.plan
    this.lastWrite = this.agent.session.append('todo/write', { todos: todos.map(t => ({
      content: t.id + ' ' + (t.status === 'blocked'
        ? (pendingReview.includes(t.id) ? '⏳ ' : '⛔ ') + t.content + ' (' + t.reason + ')' : t.content),
      status: t.status === 'blocked' ? 'pending' : t.status,
    })) }).seq
  }

  snapshot(goal: GoalView) {
    const prior = this.restore(goal)
    return prior?.digest === digest(goal) ? prior : undefined
  }

  actionable(goal: GoalView) {
    const plan = this.snapshot(goal)
    return plan?.todos.filter(t => t.status === 'pending' || t.status === 'in_progress' || plan.pendingReview.includes(t.id))
  }

  accept(goal: GoalView, next: Proposal) {
    this.failed.clear()
    this.save({ ...next, version: 1, goalId: goal.id, digest: digest(goal), sessionId: this.agent.session.id,
      pendingReview: [], history: this.snapshot(goal)?.history ?? [] })
    this.sentTurn = undefined
    this.publish()
  }

  private async request<T>(purpose: 'goal-planner' | 'goal-block-review', payload: object,
    signal: AbortSignal, parse: (raw: unknown) => T) {
    const route = resolveVerifierRoute(this.agent, this.config())
    if (!route) throw new Error('No verifier route')
    const target = await withDefaultEffort(this.ctx.llm, route, signal)
    signal.throwIfAborted()
    return goalRequest(this.ctx, {
      ...target, purpose, signal, sessionId: this.agent.session.id, tools: [],
      system: purpose === 'goal-planner' ? GOAL_PLANNER : BLOCK_REVIEWER,
      messages: [{ role: 'user', content: [{ type: 'text', text: JSON.stringify(payload) }] }],
    }, signal, purpose, response => {
      const blocks = response.blocks()
      if (response.finish.kind !== 'stop' || blocks.some(b => b.type !== 'text' && b.type !== 'reasoning')) {
        throw new Error('Invalid plan response')
      }
      return parse(singleVerdict(blocks.flatMap(b => b.type === 'text' ? [b.text] : []).join('')))
    }, this.log, purpose === 'goal-block-review' ? 90_000 : 180_000)
  }

  /** Start on the status write, not on turn/end. A PTC program need not hold
   * the tool dispatch open. The next pre-step joins the pending review. */
  private review() {
    if (this.reviewing || !this.plan?.pendingReview.length) return
    const owner = this.controller.signal
    this.reviewing = this.ctx.agents.withoutInitiator(async () => {
      while (!owner.aborted) {
        const goal = this.current()
        const before = goal && this.snapshot(goal)
        if (!goal || !before?.pendingReview.length) break
        const ids = before.pendingReview.filter(id => !this.failed.has(id))
        if (!ids.length) break
        try {
          const { reviews } = await this.request('goal-block-review', {
            objective: goal.objective, todos: before.todos, requestedIds: ids,
            priorReviews: before.history.filter(h => ids.includes(h.id) || h.replacements.some(id => ids.includes(id))),
          }, owner, raw => applyReviews(before.todos, ids, raw))
          const latest = this.current()
          const plan = latest && this.snapshot(latest)
          if (owner.aborted || !plan || latest?.revision !== goal.revision || latest.id !== goal.id) return
          // Other items can change during a PTC batch. Apply only requested decisions.
          const { todos } = applyReviews(plan.todos, ids, { reviews })
          const notices: string[] = []
          const additions = reviews.map(r => {
            const previous = plan.todos.find(t => t.id === r.id)!
            const revised = todos.filter(t => t.id === r.id || t.id.startsWith(r.id + '.'))
            const changed = r.content !== undefined || r.decision === 'partial'
            notices.push(xml('goal_block_review', {
              id: r.id, decision: r.decision, reason: r.reason,
              ...(changed ? { previous, revised } : { status: revised[0]!.status }),
            }))
            return { id: r.id, content: previous.content, blocker: previous.reason!, decision: r.decision,
              evidenceKey: evidenceKey(before.todos, r.id), reason: r.reason, replacements: revised.map(t => t.id) }
          })
          this.save({ ...plan, todos, pendingReview: plan.pendingReview.filter(id => !ids.includes(id)),
            history: [...plan.history, ...additions] })
          this.notices.push(...notices)
          this.publish()
        } catch {
          if (!owner.aborted) {
            for (const id of ids) this.failed.add(id)
            this.notices.push(xml('goal_block_review', { pendingReview: ids, error: 'Review unavailable. Continue independent work.' }))
            this.ctx.logger.warn('goal-verifier: blocker review unavailable, retaining unconfirmed items')
          }
        }
      }
    }).finally(() => { if (!owner.aborted) this.reviewing = undefined })
  }

  update(raw: unknown, parallel: boolean) {
    const goal = this.current()
    const plan = goal && this.snapshot(goal)
    if (!plan) throw new Error('No current Goal plan. Wait for the updated objective.')
    const parsed = updates.safeParse(raw)
    if (!parsed.success) throw new Error('Use unique existing IDs and status only, with evidence for completed or reason for blocked.')
    const changes = parsed.data.updates
    if (changes.some(u => !plan.todos.some(t => t.id === u.id) || (plan.pendingReview.includes(u.id) && !this.failed.has(u.id)))) {
      throw new Error('Unknown TODO ID or blocker review pending.')
    }
    const pendingReview = plan.pendingReview.filter(id => !changes.some(u => u.id === id))
    const notices: string[] = []
    const todos = plan.todos.map(t => {
      const u = changes.find(entry => entry.id === t.id)
      if (!u) return t
      if (u.status === 'blocked') {
        if (t.status === 'blocked' && t.reason === u.reason) {
          if (this.failed.has(t.id)) pendingReview.push(t.id)
          return t
        }
        const key = evidenceKey(plan.todos, t.id)
        const prior = plan.history.findLast(h => h.id === t.id && h.content === t.content
          && h.blocker === u.reason && h.evidenceKey === key)
        if (prior?.decision === 'actionable') {
          notices.push(xml('goal_block_review', { id: t.id, decision: prior.decision, reason: prior.reason }))
          return { id: t.id, content: t.content, status: 'pending' as const }
        }
        if (!prior || prior.decision !== 'confirmed') pendingReview.push(t.id)
      }
      return { ...u, content: t.content }
    })
    if (!parallel && todos.filter(t => t.status === 'in_progress').length > 1) throw new Error('Only one active TODO allowed')
    this.save({ ...plan, todos, pendingReview })
    for (const u of changes) if (u.reason !== plan.todos.find(t => t.id === u.id)?.reason) this.failed.delete(u.id)
    this.notices.push(...notices)
    this.publish()
    this.review()
    return JSON.stringify({ updated: todos.filter(t => changes.some(u => u.id === t.id)), pendingReview })
  }

  async prepare(goal: GoalView, turn: number, signal: AbortSignal, refresh: boolean): Promise<UserMessage | undefined> {
    if (this.sentTurn === turn && !refresh && !this.reviewing && !this.notices.length && this.snapshot(goal)) return
    const owner = AbortSignal.any([signal, this.controller.signal])
    const cancelled = new Promise<undefined>(resolve => {
      if (owner.aborted) resolve(undefined)
      else owner.addEventListener('abort', () => resolve(undefined), { once: true })
    })
    const prior = this.restore(goal)
    if (!prior || prior.digest !== digest(goal)) {
      const last = this.agent.session.deriveMessages().findLast(m => m.source.kind === 'compact-checkpoint')
      const checkpoint = last?.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n')
      const job = this.ctx.agents.withoutInitiator(() => this.request('goal-planner', {
        objective: goal.objective, checkpoint, previousTodos: prior?.todos,
      }, owner, raw => {
        const result = reconcile(raw, prior?.todos ?? [], !!prior)
        if (result.todos.some(t => t.status !== 'pending' && !prior?.todos.some(old =>
          old.id === t.id && old.content === t.content && old.status === t.status
          && old.evidence === t.evidence && old.reason === t.reason))) throw new Error('Unsupported initial status')
        return result
      }))
      const next = await Promise.race([job, cancelled])
      if (!next || owner.aborted || this.current()?.revision !== goal.revision || this.current()?.id !== goal.id) return
      this.accept(goal, next)
      this.sentTurn = turn
      refresh = true
    }
    if (this.retryAfterResume) {
      this.retryAfterResume = false
      this.review()
    }
    if (this.reviewing) await Promise.race([this.reviewing, cancelled])
    if (owner.aborted || !this.plan) return
    if (this.sentTurn !== turn) {
      this.publish()
      refresh = true
      this.sentTurn = turn
    }
    if (!refresh && !this.notices.length) return
    const sections = [...this.notices]
    if (refresh) {
      const { todos, changeReason, pendingReview } = this.plan
      sections.push(xml('goal_checklist', { todos, changeReason, pendingReview }))
    }
    this.receipt = randomUUID()
    return createUserMessage({ content: [{ type: 'text', text: sections.join('\n') }],
      source: { kind: 'goal-plan', form: 'instructions', goalId: goal.id, revision: goal.revision, receipt: this.receipt } })
  }
}
