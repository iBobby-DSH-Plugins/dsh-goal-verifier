/** Keep premature stop responses out of both the live stream and the next request. */
import { createHash } from 'node:crypto'
import type { AssistantStreamFrame, RequestFinishAction, RequestFinishPayload } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-tool-registry-ptc/types'
import type { PlanItem } from './plan-contract.js'
import { z } from 'zod'
import type { GenerateOptions, GoalRef, Session, SessionEvent, StreamChunk } from './host-contract.js'
import { escapeGoalPromptText } from './verifier.js'

export const GOAL_TODO_CONTINUATION = __PROMPT_GOAL_TODO_CONTINUATION__

// tool-todo is optional. Read its whole-list events rather than the session-wide
// projection, which can still contain a previous goal's last checklist.
const snapshot = z.object({
  todos: z.array(z.object({
    content: z.string(),
    status: z.enum(['pending', 'in_progress', 'completed']),
  })),
})
type Checklist = z.infer<typeof snapshot>['todos']
type Start = Extract<AssistantStreamFrame, { type: 'start' }>
type Attempt = Start['attemptId']
interface PreparedRequest {
  readonly turn: number
  readonly step: number
  readonly signal: AbortSignal
  stream?: symbol
  attempt?: Attempt
}
const MAX_CONSECUTIVE_REDIRECTS = 3
const RECOVERY_STEPS = 3
const MAX_REDIRECTS_PER_TURN = 9

// Count activity, never infer that a requirement passed. Keep only fingerprints
// between steps so a repeated poll cannot replenish the retry budget.
function workKey(name: string, args: string): string | undefined {
  if (['todo_write', 'get_goal', 'present', 'run_code'].includes(name)) return
  return createHash('sha256').update(name).update('\0').update(args).digest('hex')
}

function isTodoWrite(event: { type: string }): boolean {
  return event.type === 'todo/write'
}

function unfinished(data: unknown): Checklist | undefined {
  const todos = snapshot.safeParse(data).data?.todos
  return todos?.some(item => item.status !== 'completed') ? todos : undefined
}

// Resume re-arms the same objective. Only reuse a list written while that
// objective was active. Never reach across a replacement, edit or clear.
function restore(session: Session, goal: GoalRef): Checklist | undefined {
  const events = session.snapshotEvents()
  let latest: SessionEvent | undefined
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!
    if (!latest && isTodoWrite(event)) latest = event
    if (event.type !== 'goal/change') continue
    const change = event.data
    if (change.operation === 'clear' || change.goal.id !== goal.id) return
    if (latest) return change.goal.phase === 'active' ? unfinished(latest.data) : undefined
    if (change.operation === 'create' || change.operation === 'edit') return
  }
}

function reminder(todos: Checklist | PlanItem[]): string {
  return [
    GOAL_TODO_CONTINUATION,
    '<current_todos>', escapeGoalPromptText(JSON.stringify(todos)), '</current_todos>',
  ].join('\n')
}

/** One guard per main agent. A retry stays inside the current step, bypassing pre-step. */
export class GoalTodoGuard {
  private initialized = false
  private todos?: Checklist | PlanItem[]
  private prepared?: PreparedRequest
  private discarded?: { id: Attempt; text: string }
  private consecutive = 0
  private redirects = 0
  private readonly work = new Set<string>()
  private readonly calls = new Map<string, string | undefined>()
  private countedStep?: number
  private notice = ''

  observe(event: SessionEvent): void {
    if (this.consecutive && this.redirects < MAX_REDIRECTS_PER_TURN) this.observeWork(event)
    if (event.type === 'goal/change') {
      this.resetWork()
      this.consecutive = 0
      this.initialized = event.data.operation !== 'resume'
      this.todos = undefined
      this.notice = ''
    } else if (isTodoWrite(event)) {
      this.initialized = true
      this.todos = unfinished(event.data)
    } else if (event.type === 'step/end') {
      this.calls.clear()
      this.prepared = undefined
      this.notice = ''
      this.discarded = undefined
    } else if (event.type === 'turn/end') {
      this.resetWork()
      this.consecutive = 0
      this.redirects = 0
    }
  }

  private resetWork(): void {
    this.calls.clear()
    this.work.clear()
    this.countedStep = undefined
  }

  // Require a successful outer result. For PTC, look through run_code at
  // settled subcalls, including mixed batches, without parsing program text.
  private observeWork(event: SessionEvent): void {
    if (event.type === 'tool/call') {
      const { callId, name, arguments: args } = event.data
      this.calls.set(callId, workKey(name, args))
    } else if (event.type === 'tool/ptc-dispatch') {
      const { rootCallId, isError, name, arguments: args } = event.data
      if (isError || !this.calls.has(rootCallId)) return
      const key = workKey(name, JSON.stringify(args))
      if (key && !this.work.has(key)) this.calls.set(rootCallId, key)
    } else if (event.type === 'tool/result') {
      const { message, step } = event.data
      const key = this.calls.get(message.source.callId)
      this.calls.delete(message.source.callId)
      if (!key || message.isError || this.countedStep === step || this.work.has(key)) return
      this.countedStep = step
      this.work.add(key)
      if (this.work.size >= RECOVERY_STEPS) {
        this.consecutive = 0
        this.resetWork()
      }
    }
  }

  // Desktop can resolve the plugin's dsh-llm separately from AgentLoop's.
  // Its module-local request WeakSet cannot identify the host's requests.
  prepare(turn: number, step: number, signal: AbortSignal): void {
    this.prepared = { turn, step, signal }
    this.discarded = undefined
  }

  start(frame: Start): void {
    const pending = this.prepared
    if (!pending || pending.turn !== frame.turn || pending.step !== frame.step || pending.attempt !== undefined) {
      this.prepared = undefined
      return
    }
    pending.attempt = frame.attemptId
  }

  context(): string {
    return this.notice
  }

  wrap(session: Session, goal: GoalRef, request: GenerateOptions, source: AsyncIterable<StreamChunk>,
    canRedirect: () => Promise<boolean>, managed?: PlanItem[]): AsyncIterable<StreamChunk> {
    const pending = this.prepared
    if (!pending || pending.attempt !== undefined || pending.signal !== request.signal || pending.signal.aborted
      || !Object.isFrozen(request) || !Object.isFrozen(request.messages)) return source
    if (managed) {
      this.initialized = true
      this.todos = managed.length ? managed : undefined
    } else if (!this.initialized) {
      this.initialized = true
      this.todos = restore(session, goal)
    }
    // A repeated stop without work goes to the verifier. Sustained activity
    // restores the short budget but never removes the per-turn backstop.
    if (!this.todos || this.redirects >= MAX_REDIRECTS_PER_TURN
      || this.consecutive >= MAX_CONSECUTIVE_REDIRECTS
      || (this.consecutive > 0 && !this.work.size)) return source
    // Match the immutable message objects from this exact Session surface.
    // A parallel helper can share the session id and turn signal.
    if (request.toolHistory !== session.toolHistory()) return source
    const history = session.deriveMessages()
    if (history.length !== request.messages.length || !history.every((message, i) => message === request.messages[i])) return source

    // Nested middleware may open another iterable for the same input. Only
    // the outer stream returned to AgentLoop immediately before start owns it.
    const stream = pending.stream = Symbol()
    return this.filter(pending, stream, source, this.todos, canRedirect)
  }

  private async *filter(pending: PreparedRequest, stream: symbol, source: AsyncIterable<StreamChunk>, todos: Checklist | PlanItem[],
    canRedirect: () => Promise<boolean>): AsyncIterable<StreamChunk> {
    // AgentLoop publishes start after opening the iterable, before pulling it.
    const id = pending.attempt
    if (id === undefined || pending !== this.prepared || pending.stream !== stream) { yield* source; return }
    const held: StreamChunk[] = []
    let text = false
    let passthrough = false
    for await (const chunk of source) {
      if (passthrough) { yield chunk; continue }
      if (chunk.type === 'tool-call-delta'
        || (chunk.type === 'block-start' && chunk.blockType === 'tool-call')
        || (chunk.type === 'block-end' && chunk.block.type === 'tool-call')) {
        passthrough = true
        yield* held
        held.length = 0
        yield chunk
        continue
      }
      if (chunk.type === 'text-delta' && chunk.text.trim()
        || chunk.type === 'block-end' && chunk.block.type === 'text' && chunk.block.text.trim()) text = true
      held.push(chunk)
    }
    if (passthrough) return
    const finish = held.at(-1)
    if (text && finish?.type === 'finish' && finish.reason.kind === 'stop'
      && await canRedirect() && pending === this.prepared && this.todos === todos) {
      // DSH persists even discarded streams as assistant/attempt. Keep the billable
      // usage, never the candidate's body, reasoning, or adapter replay payload.
      this.discarded = { id, text: reminder(todos) }
      for (const chunk of held) if (chunk.type === 'usage') yield chunk
      const { replayState: _replay, ...receipt } = finish
      yield receipt
      return
    }
    yield* held
  }

  finish(payload: RequestFinishPayload): RequestFinishAction {
    const candidate = this.discarded
    if (!candidate || candidate.id !== payload.attemptId || payload.reason.kind !== 'stop') return
    this.discarded = undefined
    return { kind: 'retry', beforeResend: async () => {
      this.redirects++
      this.consecutive++
      this.resetWork()
      this.notice = candidate.text
    } }
  }
}
