// DeepSeek Harness portions: Copyright (c) 2026 DeepSeek, MIT.
// Original contributions: Copyright (c) 2026 iBobby, MITNC-1.0.
// See docs/THIRD_PARTY_NOTICES.md for scope and the upstream license.
/**
 * Verifier-backed same-session goal round driver.
 *
 * Replaces @deepseek-ai/dsh-goal-round-driver with:
 * 1. Automatic deferral while subagents, background jobs, or active session
 *    schedules can wake the agent, plus live status reporting for the Goal bar.
 * 2. Plan-mode isolation (never verifies or continues while plan mode is active).
 * 3. Text-only three-state post-turn verifier (complete / blocked / continue).
 * 4. Preserved CAS, checkpoint, pre-step, cancellation, and teardown race fences.
 * @module dsh-goal-verifier/driver
 */

import { isDeepStrictEqual } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
/** Cordis FiberState.ACTIVE numeric value (PENDING=0, LOADING=1, ACTIVE=2). */
const FIBER_STATE_ACTIVE = 2
import type { AssistantStreamFrame, RequestFinishAction, RequestFinishPayload } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, LlmCallConfig, MessageId, MessageSource } from '@deepseek-ai/dsh-llm'
import type { GoalMessageSource } from '@deepseek-ai/dsh-goal'
import type {
  Agent,
  GoalRef,
  GoalView,
  HostContext,
  GenerateOptions,
  StreamChunk,
  PreStepDecision,
  Session,
  SessionEvent,
  SessionId,
  UserMessage,
} from './host-contract.js'
import type {
  GoalVerificationOutcome,
  GoalVerificationRecord,
  GoalVerifierPhase,
  GoalVerifierStatusSnapshot,
  WakeupItem,
  VerifierVerdict,
} from './protocol.js'
import { createWaitSourcesTracker } from './wait-sources.js'
import { drivable, goalExecutionActive, isPlanModeActive } from './host-contract.js'
import { beginStartup, recoverHandoffs, previewGoalHandoff, commitCompletedWork, commitHandoff, summarizeGoalStartup, PendingSummaries, useGoalCheckpoint } from './goal-compaction.js'
import type { Handoff } from './goal-compaction.js'
import { AdjustmentLog, RequestLog } from './adjustment-log.js'
import { BlockReviewFailed, GoalPlan } from './goal-plan.js'
import { managesPlan } from './tool-mask.js'
import { GoalTodoGuard } from './goal-todo.js'
import { GoalAdjustments } from './goal-adjustment.js'
import { ObjectiveDelivery, isObjectiveContext } from './objective.js'
import { GOAL_FAILURE, safeFailureReason } from './errors.js'
import { createVerificationStore } from './verification-store.js'
import { GOAL_EXECUTION, renderGoalContinuationPrompt, resolveVerifierRoute, runGoalVerifier } from './verifier.js'
import type { VerifierConfig } from './verifier.js'

export const GOAL_EXECUTION_REPLACEMENT = __PROMPT_GOAL_EXECUTION_REPLACEMENT__
export const GOAL_REPEATED_OBSERVATION = __PROMPT_GOAL_REPEATED_OBSERVATION__

interface RoundIdentity {
  readonly goalId: GoalRef['id']
  readonly revision: number
  readonly round: number
}

interface RoundAttempt extends RoundIdentity {
  checkpoint?: number
  prepared?: { turn: number; nodes: readonly number[] }
  readonly handoff?: Handoff
  readonly messageId: MessageId
  readonly content: ContentBlock[]
  phase: 'queued' | 'claimed' | 'admitted'
  cancelled: boolean
  stale: boolean
}

interface DriverState {
  readonly agent: Agent
  readonly plan: GoalPlan
  readonly todo: GoalTodoGuard
  readonly objective: ObjectiveDelivery
  startupGoal?: GoalRef['id']
  startupAbort?: AbortController
  automaticTurnGoal?: GoalRef['id']
  compactionOpen?: 'manual' | 'automatic'
  recoveredHandoffs?: ReturnType<typeof recoverHandoffs>
  readonly summaries: PendingSummaries
  readonly adjustments: GoalAdjustments
  pendingTool?: SessionEvent<'tool/call'>
  quickRepeat?: {
    call: SessionEvent<'tool/call'>
    result: SessionEvent<'tool/result'>
    count: number
  }
  attempt: RoundAttempt | undefined
  competingQueued: boolean
  needsCheckpoint: boolean
  requested: boolean
  run: Promise<void> | undefined
  stopping: boolean
  /** Skip verifier once right after idle /goal create, edit, or resume so initial work runs first. */
  skipVerifyOnce: boolean
  /** Active verification abort controller while calling the LLM verifier. */
  verifyAbort: AbortController | undefined
  /** In-flight verification timeline record currently rendered as 'running'. */
  activeVerification: GoalVerificationRecord | undefined
  /** Published live status phase for the Goal bar UI. */
  statusPhase: GoalVerifierPhase
  /** Only compare adjacent automatic turns without tools or intervening user input. */
  lastIdleReply?: { turn: number; text: string; reason: string; continuationPrompt: string }
}

function isGoalRoundSource(source: MessageSource): source is GoalMessageSource {
  return source.kind === 'goal' && source.round > 0
}

function sameRound(source: GoalMessageSource, round: RoundIdentity): boolean {
  return source.goalId === round.goalId
    && source.revision === round.revision
    && source.round === round.round
}

function sameQueued(content: readonly ContentBlock[], source: MessageSource, attempt: RoundAttempt): boolean {
  return isGoalRoundSource(source) && sameRound(source, attempt) && isDeepStrictEqual(content, attempt.content)
}

function goalRef(goal: GoalView): GoalRef {
  return { id: goal.id, revision: goal.revision }
}

function renderThrown(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

// Advisory only. Repeated status is expected during a real foreground wait.
// Track one adjacent pair by reference, never copy tool data into a prompt.
function observeToolResult(state: DriverState, result: SessionEvent<'tool/result'>): void {
  const call = state.pendingTool
  const previous = state.quickRepeat
  state.pendingTool = undefined
  state.quickRepeat = undefined
  if (!call || call.data.callId !== result.data.message.source.callId
    || result.time - call.time >= 1000 || result.time < call.time) return
  const repeated = previous && previous.call.data.turn === call.data.turn
    && previous.call.data.step + 1 === call.data.step
    && previous.call.data.name === call.data.name
    && previous.call.data.arguments === call.data.arguments
    && previous.result.data.message.isError === result.data.message.isError
    && isDeepStrictEqual(previous.result.data.message.content, result.data.message.content)
  state.quickRepeat = { call, result, count: repeated ? previous.count + 1 : 1 }
}

/** Latest completed 1-based Turn number recorded in this session, or 0 if none yet. */
function latestCompletedTurn(session: Session): number {
  const events = session.snapshotEvents()
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event?.type === 'turn/end') {
      const turn = (event.data as { turn?: unknown } | undefined)?.turn
      if (typeof turn === 'number' && Number.isSafeInteger(turn) && turn > 0) return turn
    }
  }
  return 0
}

/** Conservative loop detection. Repeated observations of a live process are valid progress. */
function repeatedIdleReply(state: DriverState, turn: number, verdict: VerifierVerdict): boolean {
  const previous = state.lastIdleReply
  state.lastIdleReply = undefined
  const events = state.agent.session.snapshotEvents()
  let automatic = false
  let text = ''
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    if (!event || event.type === 'turn/start') break
    if (event.type === 'tool/call' || event.type === 'tool/result') return false
    if (event.type === 'user/message') {
      if (isGoalRoundSource(event.data.source)) automatic = true
      else if (event.data.source.kind === 'user') return false
    }
    if (event.type === 'assistant/message') {
      for (const block of event.data.message.content) {
        if (block.type === 'text') text += block.text.trim()
      }
    }
  }
  if (!automatic || !text) return false
  state.lastIdleReply = { turn, text, reason: verdict.reason, continuationPrompt: verdict.continuationPrompt }
  return previous?.turn === turn - 1 && previous.text === text
    && previous.reason === verdict.reason && previous.continuationPrompt === verdict.continuationPrompt
}

/** Snapshot equality ignoring updatedAt timestamp so SSE avoids redundant pushes. */
function sameSnapshot(a: GoalVerifierStatusSnapshot | undefined, b: GoalVerifierStatusSnapshot): boolean {
  if (a === undefined) return false
  return a.sessionId === b.sessionId
    && a.goalActive === b.goalActive
    && a.phase === b.phase
    && isDeepStrictEqual(a.planning, b.planning)
    && isDeepStrictEqual(a.items, b.items)
    && isDeepStrictEqual(a.verifications, b.verifications)
}

export interface GoalVerifierDriverOptions {
  /** Optional override for $DSH_HOME used by the verification timeline store. */
  readonly dshHome?: string
}

export interface GoalVerifierDriverHandle {
  updateTodos(agent: Agent, args: unknown, parallel: boolean): string
  /** Read the authoritative current wait/verifier status snapshot for a session. */
  getStatus(sessionId: string): Promise<GoalVerifierStatusSnapshot>
  getWorkSummary(sessionId: string, recordId: string, turn: number): string | undefined
  /** Subscribe to live status updates for one session id. */
  subscribeStatus(sessionId: string, listener: (snapshot: GoalVerifierStatusSnapshot) => void): () => void
  /** Flush pending verification timeline persistence writes (for graceful shutdown & tests). */
  flushStore(sessionId?: string): Promise<void>
}

export function installGoalVerifierDriver(
  ctx: HostContext,
  config: VerifierConfig | (() => VerifierConfig),
  options?: GoalVerifierDriverOptions,
): GoalVerifierDriverHandle {
  const resolveVerifierConfig = typeof config === 'function' ? config : () => config
  // Root teardown can precede this plugin's disposer. A new wakeup in that
  // gap would wait for a loop whose initiator service is already closing.
  const hostSignal = ctx[Context.root].fiber.signal
  const states = new Map<Agent, DriverState>()
  const waitSources = createWaitSourcesTracker(ctx)
  const errorLog = new RequestLog(message => ctx.logger.warn(message), options?.dshHome)
  const adjustmentLog = new AdjustmentLog(message => ctx.logger.warn(message), options?.dshHome)
  const verificationStore = createVerificationStore({
    ...options?.dshHome !== undefined ? { home: options.dshHome } : {},
    warn: message => ctx.logger.warn(message),
  })
  const statusSubscribers = new Map<string, {
    listeners: Set<(snapshot: GoalVerifierStatusSnapshot) => void>
    last?: GoalVerifierStatusSnapshot
  }>()
  let verificationSeq = 0

  function stateFor(agent: Agent): DriverState {
    const existing = states.get(agent)
    if (existing !== undefined) return existing
    const state: DriverState = {
      agent,
      todo: new GoalTodoGuard(),
      plan: new GoalPlan(ctx, agent, () => activeObjective(state), resolveVerifierConfig, errorLog, options?.dshHome,
        () => publishStatus(agent.session.id)),
      objective: new ObjectiveDelivery(),
      summaries: new PendingSummaries(errorLog),
      adjustments: new GoalAdjustments(ctx, agent, () => activeObjective(state), resolveVerifierConfig, adjustmentLog,
        (before, after, impact) => state.plan.adjusted(before, after, impact)),
      attempt: undefined,
      competingQueued: false,
      needsCheckpoint: false,
      requested: false,
      run: undefined,
      stopping: false,
      skipVerifyOnce: false,
      verifyAbort: undefined,
      activeVerification: undefined,
      statusPhase: 'idle',
    }
    states.set(agent, state)
    return state
  }

  function currentGoal(state: DriverState): GoalView | undefined {
    if (ctx.agents.get(state.agent.id) !== state.agent) return undefined
    return ctx.goals.get(state.agent)
  }

  function activeObjective(state: DriverState): GoalView | undefined {
    const agent = state.agent
    if (hostSignal.aborted || state.stopping || agent.session.header.origin === 'subagent'
      || (agent.session.header.delegationDepth ?? 0) > 0) return
    const goal = currentGoal(state)
    return drivable(goal) && !isPlanModeActive(ctx, agent) ? goal : undefined
  }

  function readyToDrive(state: DriverState): boolean {
    return !hostSignal.aborted && ctx.fiber.state === FIBER_STATE_ACTIVE
      && !state.stopping
      && ctx.agents.get(state.agent.id) === state.agent
      && !state.compactionOpen
      && state.agent.status === 'idle'
      && !state.competingQueued
      && state.agent.inbox.nextTurn.length === 0
  }

  function readyAfterCheckpoint(state: DriverState): boolean {
    return readyToDrive(state) && !state.needsCheckpoint
  }

  function readTimeline(sessionId: string) {
    const records = verificationStore.list(sessionId)
    // A one-off status or sidebar read must not keep a closed session alive.
    if (!ctx.agents.get(sessionId as SessionId)) verificationStore.release(sessionId)
    return records
  }

  function buildSnapshot(sessionId: string, itemsOverride?: WakeupItem[]): GoalVerifierStatusSnapshot {
    const agent = ctx.agents.get(sessionId as SessionId)
    const records = readTimeline(sessionId)
    // Older stores incremented iteration for every manual retry. Project the
    // timeline by work turn without rewriting persisted IDs or review evidence.
    const counters = new Map<string, { turn: number; iteration: number; retryCount: number }>()
    const verifications = records.map(({ workSummaries, missingSummaryTurns, ...record }) => {
      const prior = counters.get(record.goalId)
      const sameTurn = prior && prior.turn === record.turn
      const iteration = sameTurn ? prior.iteration : (prior?.iteration ?? 0) + 1
      const retryCount = sameTurn ? prior.retryCount + 1 : 0
      counters.set(record.goalId, { turn: record.turn, iteration, retryCount })
      const recovered = agent && record.outcome === 'incomplete' && !record.handoffRows && !record.nextAction
        ? (stateFor(agent).recoveredHandoffs ??= recoverHandoffs(agent.session.snapshotEvents(), records)).get(record.id)
        : undefined
      return {
        ...record, ...recovered, iteration, retryCount,
        ...workSummaries?.length ? { compactions: workSummaries.map(({ text, checkpoint, ...metadata }) => metadata) }
          : record.outcome === 'running' ? { compacting: true } : {},
      }
    })
    if (agent === undefined) {
      return {
        sessionId,
        goalActive: false,
        phase: 'idle',
        items: [],
        verifications,
        updatedAt: Date.now(),
      }
    }
    const state = stateFor(agent)
    let goal: GoalView | undefined
    try {
      goal = ctx.goals.get(agent)
    } catch {
      goal = undefined
    }
    if (!drivable(goal)) {
      return {
        sessionId,
        goalActive: false,
        phase: 'idle',
        items: [],
        verifications,
        updatedAt: Date.now(),
      }
    }
    const planning = state.plan.progress
    if (planning && planning.goalId === goal.id) {
      return { sessionId, goalActive: true, phase: 'planning', planning, items: [], verifications, updatedAt: Date.now() }
    }
    const liveItems = itemsOverride ?? waitSources.snapshotSync(agent)
    // When the agent is idle (or driver explicitly entered waiting) and wakeup
    // sources exist, report waiting with the live item list.
    let phase: GoalVerifierPhase = state.statusPhase
    let items: WakeupItem[] = []
    if (state.verifyAbort !== undefined && phase === 'verifying') {
      phase = 'verifying'
      items = []
    } else if (liveItems.length > 0 && (agent.status === 'idle' || phase === 'waiting')) {
      phase = 'waiting'
      items = liveItems
    } else {
      phase = 'idle'
      items = []
    }
    return {
      sessionId,
      goalActive: true,
      phase,
      items,
      verifications,
      updatedAt: Date.now(),
    }
  }

  function publishStatus(sessionId: string, itemsOverride?: WakeupItem[]): void {
    const subscribers = statusSubscribers.get(sessionId)
    if (!subscribers) return
    const snapshot = buildSnapshot(sessionId, itemsOverride)
    const previous = subscribers.last
    subscribers.last = ctx.agents.get(sessionId as SessionId) ? snapshot : undefined
    if (sameSnapshot(previous, snapshot)) return
    for (const listener of [...subscribers.listeners]) {
      try {
        listener(snapshot)
      } catch (error: unknown) {
        ctx.logger.warn(`goal-verifier: status subscriber error: ${renderThrown(error)}`)
      }
    }
  }

  function setDriverStatus(state: DriverState, phase: GoalVerifierPhase, items: WakeupItem[] = []): void {
    state.statusPhase = phase
    publishStatus(state.agent.session.id, items)
  }

  function beginVerificationRecord(
    state: DriverState,
    goal: GoalView,
    route?: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string },
  ): GoalVerificationRecord {
    const sessionId = state.agent.session.id
    const iteration = verificationStore.nextIteration(sessionId, goal.id)
    const turn = latestCompletedTurn(state.agent.session)
    const startedAt = Date.now()
    verificationSeq += 1
    const record: GoalVerificationRecord = {
      id: `${goal.id}:iter:${iteration}:${startedAt}:${verificationSeq}`,
      goalId: goal.id,
      revision: goal.revision,
      iteration,
      turn,
      outcome: 'running',
      ...route?.provider ? { provider: route.provider } : {},
      ...route?.model ? { model: route.model } : {},
      ...route?.reasoningEffort ? { reasoningEffort: String(route.reasoningEffort) } : {},
      startedAt,
    }
    state.activeVerification = record
    verificationStore.upsert(sessionId, record, false)
    return record
  }

  function settleVerificationRecord(
    state: DriverState,
    recordId: string,
    patch: {
      readonly outcome: Exclude<GoalVerificationOutcome, 'running'>
      readonly provider?: string
      readonly model?: string
      readonly reason?: string
      readonly continuationPrompt?: string
    },
  ): GoalVerificationRecord | undefined {
    const active = state.activeVerification
    if (active === undefined || active.id !== recordId) return
    state.activeVerification = undefined
    const finishedAt = Math.max(active.startedAt, Date.now())
    const settled: GoalVerificationRecord = {
      ...active,
      outcome: patch.outcome,
      ...patch.provider ? { provider: patch.provider } : {},
      ...patch.model ? { model: patch.model } : {},
      ...patch.continuationPrompt ? { continuationPrompt: patch.continuationPrompt } : {},
      ...patch.reason ? { reason: patch.reason } : {},
      finishedAt,
    }
    verificationStore.upsert(state.agent.session.id, settled, true)
    publishStatus(state.agent.session.id)
    return settled
  }

  function abortVerification(state: DriverState): void {
    const active = state.activeVerification
    const controller = state.verifyAbort
    if (controller === undefined && active === undefined) return
    state.verifyAbort = undefined
    if (active !== undefined) {
      settleVerificationRecord(state, active.id, { outcome: 'cancelled' })
    }
    controller?.abort()
    if (state.statusPhase === 'verifying') {
      setDriverStatus(state, 'idle', [])
    }
  }

  function disarm(state: DriverState): void {
    state.plan.cancel()
    state.startupAbort?.abort()
    state.adjustments.invalidate()
    state.summaries.clear()
    abortVerification(state)
    try {
      const goal = currentGoal(state)
      if (goal?.activation === 'armed') ctx.goals.disarm(state.agent)
    } catch (error: unknown) {
      ctx.logger.warn(`goal-verifier: could not disarm agent "${state.agent.id}": ${renderThrown(error)}`)
    }
    setDriverStatus(state, 'idle', [])
  }

  function restoreOtherClaimed(agent: Agent, messages: UserMessage[], messageId: MessageId): void {
    const retained = messages.filter(message => message.id !== messageId
      && !(message.source.kind === 'goal' && message.source.round === 0))
    for (const message of retained.toReversed()) {
      if (agent.inbox.nextStep.some(candidate => candidate.id === message.id)
        || agent.inbox.nextTurn.some(candidate => candidate.id === message.id)) continue
      agent.inbox.prepend('next-step', message)
    }
  }

  function queueContinuationRound(
    state: DriverState,
    goal: GoalView,
    handoff?: Handoff,
  ): void {
    const { agent } = state
    if (goal.roundsStarted >= goal.maxGoalRounds) {
      ctx.goals.block(agent, goalRef(goal), {
        code: 'round-limit',
        message: `Goal reached its configured limit of ${goal.maxGoalRounds} rounds.`,
      })
      setDriverStatus(state, 'idle', [])
      return
    }
    const round = goal.roundsStarted + 1
    const content = renderGoalContinuationPrompt(goal, round, handoff !== undefined)
    const message = createUserMessage({
      content,
      source: { kind: 'goal', goalId: goal.id, revision: goal.revision, round },
    })
    const reservation: RoundAttempt = {
      goalId: goal.id,
      revision: goal.revision,
      round,
      messageId: message.id,
      content,
      handoff,
      phase: 'queued',
      cancelled: false,
      stale: false,
    }
    state.attempt = reservation
    setDriverStatus(state, 'idle', [])
    try {
      if (!hostSignal.aborted) agent.followup(message)
    } catch (error: unknown) {
      state.attempt = undefined
      ctx.logger.warn(`goal-verifier: could not queue round ${round} for agent "${agent.id}": ${renderThrown(error)}`)
      const latest = currentGoal(state)
      if (latest !== undefined && latest.id === goal.id && latest.revision === goal.revision
        && drivable(latest)) {
        ctx.goals.block(agent, goalRef(latest), {
          code: 'queue-failed',
          message: `Could not queue goal round ${round}: ${renderThrown(error)}`,
        })
      }
    }
  }

  async function drive(state: DriverState): Promise<void> {
    const { agent } = state
    if (!readyToDrive(state)) {
      if (agent.status !== 'idle') setDriverStatus(state, 'idle', [])
      return
    }

    if (state.needsCheckpoint) {
      state.needsCheckpoint = false
      try {
        await ctx.sessions.flush(agent.session)
      } catch (error: unknown) {
        ctx.logger.warn(`goal-verifier: durability checkpoint failed for agent "${agent.id}": ${renderThrown(error)}`)
        disarm(state)
        return
      }
      if (!readyAfterCheckpoint(state)) return
    }

    const attempt = state.attempt
    if (attempt !== undefined) {
      state.attempt = undefined
      state.needsCheckpoint = true
      state.requested = true
      return
    }

    await state.adjustments.settle()
    if (!readyAfterCheckpoint(state)) return
    const goal = currentGoal(state)
    if (!drivable(goal)) {
      setDriverStatus(state, 'idle', [])
      return
    }

    // Do not run verifier or continue while Plan Mode is active.
    if (isPlanModeActive(ctx, agent)) {
      setDriverStatus(state, 'idle', [])
      return
    }

    // Defer while any auto-wakeup source (subagent, background job, or active
    // session schedule) is running/scheduled, and surface those items to the UI.
    const waiting = await waitSources.collect(agent).catch(() => undefined)
    if (!readyAfterCheckpoint(state)) return
    const goalAfterWaitCheck = currentGoal(state)
    if (!drivable(goalAfterWaitCheck) || goalAfterWaitCheck.id !== goal.id || goalAfterWaitCheck.revision !== goal.revision) {
      state.requested = true
      return
    }
    if (!activeObjective(state)) return
    if (!waiting) {
      ctx.logger.warn(GOAL_FAILURE.schedules)
      disarm(state)
      return
    }
    if (waiting.length > 0) {
      setDriverStatus(state, 'waiting', waiting)
      return
    }

    // Resume may follow a restart. Trust only the last failed review for this
    // exact turn and an uninterrupted failure -> [invalid-output block] -> resume.
    let retry: GoalVerificationRecord | undefined
    if (state.skipVerifyOnce) {
      const events = agent.session.snapshotEvents()
      const last = events.findLastIndex(e => e.type === 'goal/change')
      const change = events[last]
      if (change?.type === 'goal/change' && change.data.operation === 'resume') {
        const failed = verificationStore.list(agent.session.id).at(-1)
        const previous = events.slice(0, last).findLast(e => e.type === 'goal/change')
        const blocked = previous?.type === 'goal/change' && previous.data.operation === 'block'
          && previous.data.goal.blockedReason?.code === 'verifier-invalid-output'
        if (failed?.outcome === 'failed' && failed.goalId === goal.id
          && failed.revision + (blocked ? 2 : 1) === goal.revision
          && failed.turn === latestCompletedTurn(agent.session)) retry = failed
        // Restore an interrupted startup even when the in-memory flag was lost.
        const startup = events.findLastIndex(e => e.type === 'compaction/end'
          && e.data.error === GOAL_FAILURE.startup)
        if (startup >= 0 && !events.slice(startup + 1).some(e => e.type === 'compaction/start'
          || e.type === 'assistant/message' || (e.type === 'goal/change' && e.data.operation === 'create'))) {
          state.startupGoal = goal.id
        }
      }
    }
    if (!retry && (state.skipVerifyOnce || state.objective.changed(agent.session, goalAfterWaitCheck))) {
      state.skipVerifyOnce = false
      queueContinuationRound(state, goalAfterWaitCheck)
      return
    }
    state.skipVerifyOnce = false
    if (retry) state.summaries.restore(ctx, agent, retry)

    // Run three-state post-turn verifier (complete / blocked / continue).
    const resolvedConfig = resolveVerifierConfig()
    const routePreview = resolveVerifierRoute(agent, resolvedConfig)
    const activeRecord = beginVerificationRecord(state, goalAfterWaitCheck, routePreview)
    const abortController = new AbortController()
    state.verifyAbort = abortController
    setDriverStatus(state, 'verifying', [])
    let outcome
    try {
      // A provider may take time to unwind its stream. Release this session's
      // driver on cancellation so a replacement goal can start immediately.
      const { signal } = abortController
      const cancelled = new Promise<undefined>(resolve => {
        if (signal.aborted) resolve(undefined)
        else signal.addEventListener('abort', () => resolve(undefined), { once: true })
      })
      outcome = await Promise.race([
        cancelled,
        (async () => {
          const { workSummaries, missingSummaryTurns, failure } = await state.summaries.collect()
          if (signal.aborted || state.activeVerification?.id !== activeRecord.id) return
          const record = { ...activeRecord, startedAt: Date.now(), workSummaries, missingSummaryTurns }
          state.activeVerification = record
          if (failure) throw failure.error
          if (!workSummaries.length) throw new Error('No completed Goal work to verify')
          verificationStore.upsert(agent.session.id, record, false)
          publishStatus(agent.session.id)
          return runGoalVerifier(ctx, agent, goalAfterWaitCheck, resolvedConfig, signal, verificationStore.list(agent.session.id), errorLog,
            managesPlan(agent) ? state.plan.snapshot(goalAfterWaitCheck) : undefined)
        })(),
      ])
    } catch (error: unknown) {
      const reason = safeFailureReason(error instanceof Error ? error.message : undefined, GOAL_FAILURE.summary)
      settleVerificationRecord(state, activeRecord.id, {
        outcome: abortController.signal.aborted ? 'cancelled' : 'failed',
        ...abortController.signal.aborted ? {} : { reason },
      })
      throw new Error(reason)
    } finally {
      if (state.verifyAbort === abortController) state.verifyAbort = undefined
    }

    if (!outcome || abortController.signal.aborted || !readyAfterCheckpoint(state)) {
      settleVerificationRecord(state, activeRecord.id, { outcome: 'cancelled' })
      setDriverStatus(state, 'idle', [])
      return
    }

    const latest = currentGoal(state)
    if (!drivable(latest) || latest.id !== goalAfterWaitCheck.id || latest.revision !== goalAfterWaitCheck.revision) {
      settleVerificationRecord(state, activeRecord.id, { outcome: 'cancelled' })
      setDriverStatus(state, 'idle', [])
      return
    }

    // Recheck wait sources right before committing the verdict.
    const postVerifyWaiting = await waitSources.collect(agent).catch(() => undefined)
    if (!readyAfterCheckpoint(state) || state.activeVerification?.id !== activeRecord.id
      || !drivable(currentGoal(state)) || isPlanModeActive(ctx, agent)) {
      settleVerificationRecord(state, activeRecord.id, { outcome: 'cancelled' })
      return
    }
    if (!postVerifyWaiting) {
      settleVerificationRecord(state, activeRecord.id, { outcome: 'failed', reason: GOAL_FAILURE.schedules })
      disarm(state)
      return
    }
    if (postVerifyWaiting.length > 0) {
      settleVerificationRecord(state, activeRecord.id, { outcome: 'cancelled' })
      setDriverStatus(state, 'waiting', postVerifyWaiting)
      return
    }

    if (!outcome.ok) {
      if (outcome.kind === 'aborted') {
        settleVerificationRecord(state, activeRecord.id, { outcome: 'cancelled' })
        setDriverStatus(state, 'idle', [])
        return
      }
      settleVerificationRecord(state, activeRecord.id, {
        outcome: 'failed',
        reason: outcome.message,
      })
      if (outcome.kind === 'transport-error' || outcome.kind === 'no-route') {
        ctx.logger.warn(`goal-verifier: verification failed (${outcome.kind}) for "${agent.id}": ${outcome.message}`)
        disarm(state)
        return
      }
      ctx.logger.warn(`goal-verifier: invalid verifier output for "${agent.id}": ${outcome.message}`)
      ctx.goals.block(agent, goalRef(latest), {
        code: 'verifier-invalid-output',
        message: outcome.message,
      })
      setDriverStatus(state, 'idle', [])
      return
    }

    const { verdict } = outcome
    if (verdict.plan) {
      try { state.plan.accept(latest, verdict.plan) } catch {
        settleVerificationRecord(state, activeRecord.id, { outcome: 'failed', reason: GOAL_FAILURE.verification })
        disarm(state)
        return
      }
    }
    state.summaries.clear()
    if (verdict.decision === 'complete') {
      ctx.logger.info(`goal-verifier: marking goal "${latest.id}" complete`)
      const completed = settleVerificationRecord(state, activeRecord.id, {
        outcome: 'complete',
        provider: outcome.provider,
        model: outcome.model,
        reason: verdict.reason,
      })
      ctx.goals.complete(agent, goalRef(latest))
      // No await between completion and the atomic idle replacement. Never
      // overwrite a newer surface or undo a successful verdict on failure.
      if (completed && readyToDrive(state) && currentGoal(state)?.id === latest.id) {
        try {
          const checkpoint = commitCompletedWork(ctx, agent.session, completed)
          if (checkpoint !== undefined) {
            verificationStore.upsert(agent.session.id, { ...completed, completionCheckpoint: checkpoint })
          } else {
            ctx.logger.warn('goal-verifier: no matching completion summary for ' + agent.id + ', keeping current history')
          }
        } catch (error: unknown) {
          ctx.logger.warn('goal-verifier: completion checkpoint failed for ' + agent.id + ': ' + renderThrown(error))
        }
      }
      setDriverStatus(state, 'idle', [])
      return
    }

    if (verdict.decision === 'blocked') {
      ctx.logger.info(`goal-verifier: marking goal "${latest.id}" blocked`)
      settleVerificationRecord(state, activeRecord.id, {
        outcome: 'blocked',
        provider: outcome.provider,
        model: outcome.model,
        reason: verdict.reason,
      })
      ctx.goals.block(agent, goalRef(latest), {
        code: 'verifier-blocked',
        message: verdict.reason,
      })
      setDriverStatus(state, 'idle', [])
      return
    }

    if (latest.roundsStarted >= latest.maxGoalRounds) {
      settleVerificationRecord(state, activeRecord.id, {
        outcome: 'blocked',
        provider: outcome.provider,
        model: outcome.model,
        reason: `Goal reached its configured limit of ${latest.maxGoalRounds} rounds. ${verdict.reason}`,
      })
      queueContinuationRound(state, latest)
      return
    }

    if (repeatedIdleReply(state, activeRecord.turn, verdict)) {
      const message = `Two automatic rounds repeated the same reply and handoff without using tools. ${verdict.reason}`
      settleVerificationRecord(state, activeRecord.id, { outcome: 'blocked', reason: message })
      ctx.goals.block(agent, goalRef(latest), { code: 'verifier-no-progress', message })
      setDriverStatus(state, 'idle')
      return
    }

    settleVerificationRecord(state, activeRecord.id, {
      outcome: 'incomplete',
      continuationPrompt: verdict.continuationPrompt,
      provider: outcome.provider,
      model: outcome.model,
      reason: verdict.reason,
    })
    queueContinuationRound(state, latest, {
      recordId: activeRecord.id,
      provider: outcome.provider, model: outcome.model, continuationPrompt: verdict.continuationPrompt,
    })
  }

  function requestDrive(state: DriverState): void {
    if (hostSignal.aborted || state.stopping) return
    state.requested = true
    if (state.run !== undefined) return
    let run: Promise<void>
    try {
      run = ctx.agents.withoutInitiator(async () => {
        while (state.requested && !state.stopping) {
          state.requested = false
          try {
            await drive(state)
          } catch (error: unknown) {
            ctx.logger.warn(`goal-verifier: driver failed for agent "${state.agent.id}": ${renderThrown(error)}`)
            disarm(state)
          }
        }
      })
    } catch (error: unknown) {
      ctx.logger.warn(`goal-verifier: could not start driver for agent "${state.agent.id}": ${renderThrown(error)}`)
      disarm(state)
      return
    }
    state.run = run
    const retire = (): void => {
      state.run = undefined
      if (state.requested && !state.stopping) requestDrive(state)
    }
    void run.then(retire, (error: unknown) => {
      ctx.logger.warn(`goal-verifier: driver task rejected for agent "${state.agent.id}": ${renderThrown(error)}`)
      disarm(state)
      retire()
    })
  }

  // The host diffs this section on every assembly, including the step after
  // create_goal and the first ordinary request after pause or completion.
  const prompt = ctx.get('systemPrompt')
  prompt?.section({
    name: 'goal-verifier:execution',
    replacement: GOAL_EXECUTION_REPLACEMENT,
    retirement: GOAL_EXECUTION_REPLACEMENT,
    order: prompt.getSectionOrder('TOOL_GOAL') + 1,
    text: ({ agent } = {}) => {
      return agent && goalExecutionActive(ctx, agent) ? GOAL_EXECUTION : ''
    },
  })

  prompt?.context({
    name: 'goal-todo-continuation', order: 1000, required: true, interpolate: false,
    text: ({ agent } = {}) => {
      const state = agent && states.get(agent)
      return state && activeObjective(state) ? state.todo.context() : ''
    },
  })

  prompt?.section({
    name: 'goal-verifier:repeated-observation',
    order: prompt.getSectionOrder('TOOL_GOAL') + 2,
    text: ({ agent } = {}) => {
      if (!agent || (states.get(agent)?.quickRepeat?.count ?? 0) < 3
        || !drivable(ctx.goals.get(agent)) || isPlanModeActive(ctx, agent)) return ''
      return GOAL_REPEATED_OBSERVATION
    },
  })

  ctx.effect(function* () {
    const offWaitChange = waitSources.onChange((sessionId) => {
      if (sessionId !== undefined) {
        const agent = ctx.agents.get(sessionId)
        if (agent === undefined) {
          publishStatus(sessionId)
          return
        }
        const state = stateFor(agent)
        publishStatus(sessionId)
        if (agent.status === 'idle') requestDrive(state)
        return
      }
      for (const agent of ctx.agents.list()) {
        const state = stateFor(agent)
        publishStatus(agent.session.id)
        if (agent.status === 'idle') requestDrive(state)
      }
    })

    ctx.on('agent/error', ({ agent }: { agent: Agent }) => {
      const state = stateFor(agent)
      disarm(state)
    })

    ctx.on('agent/disposed', ({ agent }: { agent: Agent }) => {
      const state = states.get(agent)
      state?.plan.cancel()
      state?.startupAbort?.abort()
      state?.adjustments.invalidate()
      state?.summaries.clear()
      if (state !== undefined) abortVerification(state)
      states.delete(agent)
      verificationStore.release(agent.session.id)
      publishStatus(agent.session.id)
    })

    ctx.on('agent/created', ({ agent }: { agent: Agent }) => {
      const state = stateFor(agent)
      state.attempt = undefined
      state.competingQueued = false
      state.needsCheckpoint = false
      state.skipVerifyOnce = false
    })

    ctx.on('agent/status', ({ agent, status }: { agent: Agent; status: string }) => {
      const state = stateFor(agent)
      if (status !== 'idle') {
        state.skipVerifyOnce = false
        abortVerification(state)
        setDriverStatus(state, 'idle', [])
        return
      }
      state.competingQueued = false
      const attempt = state.attempt
      const goal = currentGoal(state)
      const pause = attempt !== undefined
        && (attempt.phase === 'queued' || attempt.phase === 'claimed' || attempt.cancelled)
        && drivable(goal)
        && attempt.goalId === goal.id && attempt.revision === goal.revision
      if (pause || attempt?.phase === 'queued') {
        state.attempt = undefined
        try {
          if (attempt.phase === 'queued') agent.inbox.remove(attempt.messageId)
          if (pause && goal !== undefined) ctx.goals.pause(agent, goalRef(goal))
        } catch (error: unknown) {
          ctx.logger.warn(`goal-verifier: could not settle cancelled goal round for agent "${agent.id}": ${renderThrown(error)}`)
          disarm(state)
        }
      }
      requestDrive(state)
    })

    ctx.on('goal/changed', ({ agent, change }: { agent: Agent; change: { operation: string; ref: GoalRef } }) => {
      const state = stateFor(agent)
      state.needsCheckpoint = true
      state.lastIdleReply = undefined
      state.plan.cancel()
      state.startupAbort?.abort()
      if (change.operation === 'create') state.startupGoal = change.ref.id
      if (change.operation === 'clear') {
        state.startupGoal = undefined
        state.plan.clearView(change.ref.id)
      }
      state.adjustments.invalidate(change.operation === 'edit')
      if (change.operation !== 'edit' || agent.status === 'idle') state.summaries.clear()
      abortVerification(state)
      // An admitted attempt may outlive its turn while user follow-ups drain.
      // Cancel only the automatic turn still owned by this cleared goal.
      const clear = change.operation === 'clear'
      if (clear) state.skipVerifyOnce = false
      if ((change.operation === 'pause' || (clear && state.automaticTurnGoal === change.ref.id))
        && agent.status === 'running' && ctx.agents.currentInitiator() !== agent) {
        agent.cancel({ kind: 'user' }, { keepInbox: true })
      }
      if ((change.operation === 'create' || change.operation === 'resume' || change.operation === 'edit')
        && agent.status === 'idle') {
        state.skipVerifyOnce = true
      }
      publishStatus(agent.session.id)
      requestDrive(state)
    })

    ctx.on('goal/activation-changed', ({ sessionId, goal }: { sessionId: SessionId; goal?: { activation: string } }) => {
      const agent = ctx.agents.get(sessionId)
      const state = agent && states.get(agent)
      if (state && goal?.activation !== 'armed') {
        state.plan.cancel()
        state.startupAbort?.abort()
        state.adjustments.invalidate()
        state.summaries.clear()
        abortVerification(state)
      }
      publishStatus(sessionId)
    })

    ctx.on('agent/inbox/inserted', ({ agent, message }: { agent: Agent; message: UserMessage }) => {
      const state = stateFor(agent)
      if (message.source.kind === 'user') state.adjustments.queuedInput(message.id)
      if (!agent.inbox.nextTurn.some(candidate => candidate.id === message.id)) return
      const attempt = state.attempt
      if (attempt !== undefined && sameQueued(message.content, message.source, attempt)) return
      state.competingQueued = true
      state.skipVerifyOnce = false
      abortVerification(state)
      if (attempt?.phase === 'queued') attempt.stale = true
    })

    ctx.on('agent/inbox/claimed', ({ agent, message }: { agent: Agent; message: UserMessage }) => {
      const state = stateFor(agent)
      const attempt = state.attempt
      if (attempt !== undefined && sameQueued(message.content, message.source, attempt)) {
        attempt.phase = 'claimed'
      }
    })

    ctx.on('agent/inbox/discarded', ({ agent, message }: { agent: Agent; message: UserMessage }) => {
      const state = stateFor(agent)
      if (message.source.kind === 'user') state.adjustments.discardedInput(message.id)
      const attempt = state.attempt
      if (attempt !== undefined && sameQueued(message.content, message.source, attempt)) {
        attempt.cancelled = true
      }
    })

    ctx.on('session/event', (session: Session, event: SessionEvent | { type: 'plan/mode' }) => {
      const agent = ctx.agents.get(session.id)
      if (agent === undefined || agent.session !== session) return
      const state = stateFor(agent)
      if (event.type !== 'plan/mode') {
        if (event.type === 'turn/start' || event.type === 'todo/write') state.plan.replacedView()
        state.todo.observe(event)
        state.objective.observe(event, session)
        if (event.type === 'compaction/start') state.compactionOpen = event.data.turn === null ? 'manual' : 'automatic'
        if (event.type === 'compaction/end') {
          state.compactionOpen = undefined
          // Idle maintenance never emits a running → idle edge. Resume only
          // a pending goal mutation after its checkpoint has finished.
          if (event.data.turn === null && state.needsCheckpoint) {
            void agent.whenIdle().then(() => {
              if (states.get(agent) === state && state.needsCheckpoint && !state.stopping) requestDrive(state)
            })
          }
        }
      }
      if (event.type === 'turn/end' || event.type === 'user/message'
        || event.type === 'goal/change' || event.type === 'plan/mode') {
        state.pendingTool = undefined
        state.quickRepeat = undefined
      }
      switch (event.type) {
        case 'tool/call': {
          if (agent.session.header.origin !== 'subagent' && !agent.session.header.delegationDepth
            && drivable(currentGoal(state)) && !isPlanModeActive(ctx, agent)) {
            state.pendingTool = event
          }
          return
        }
        case 'tool/result':
          observeToolResult(state, event)
          return
        case 'plan/mode': {
          state.plan.cancel()
          state.adjustments.invalidate()
          abortVerification(state)
          queueMicrotask(() => {
            if (states.get(agent) === state && agent.status === 'idle') requestDrive(state)
          })
          return
        }
        case 'user/message': {
          if (event.data.source.kind === 'goal-plan') state.plan.delivered(event.data.source.receipt)
          if (event.surfaceOp === 'append' && event.data.source.kind === 'user') {
            state.adjustments.enqueue(event.data.id, event.data.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n'))
          }
          const data = event.data as { id?: MessageId }
          if (state.attempt !== undefined && data.id === state.attempt.messageId) {
            state.attempt.phase = 'admitted'
            state.automaticTurnGoal = state.attempt.goalId
            const { handoff, checkpoint } = state.attempt
            if (handoff && checkpoint !== undefined) {
              const record = verificationStore.list(session.id).find(item => item.id === handoff.recordId)
              if (record) {
                verificationStore.upsert(session.id, { ...record, handoffRows: { checkpoint, trigger: event.seq } })
                publishStatus(session.id)
              }
            }
          }
          return
        }
        case 'turn/end': {
          state.automaticTurnGoal = undefined
          if (event.data.reason.kind === 'completed' && activeObjective(state)) {
            state.summaries.capture(ctx, agent, event.data.turn)
          }
          const data = event.data as { reason?: { kind?: string; reason?: { kind?: string } } }
          if (data.reason?.kind === 'max-tokens') {
            disarm(state)
            return
          }
          if (data.reason?.kind !== 'aborted') return
          const abortReason = data.reason.reason
          if (abortReason?.kind === 'disposed') {
            disarm(state)
            return
          }
          if (state.attempt?.phase === 'claimed' || state.attempt?.phase === 'admitted') {
            state.attempt.cancelled = true
          } else {
            disarm(state)
          }
          return
        }
        default:
          return
      }
    })

    function validReservation(
      state: DriverState,
      content: readonly ContentBlock[],
      source: GoalMessageSource,
    ): boolean {
      const attempt = state.attempt
      const goal = currentGoal(state)
      return !hostSignal.aborted && ctx.fiber.state === FIBER_STATE_ACTIVE
        && !state.stopping && attempt !== undefined && attempt.phase === 'claimed'
        && !attempt.stale && sameQueued(content, source, attempt)
        && goal !== undefined && goal.id === source.goalId && goal.revision === source.revision
        && drivable(goal) && !isPlanModeActive(ctx, state.agent)
        && source.round === goal.roundsStarted + 1
    }

    ctx.on('agent/assistant-stream', ({ agent, frame }: { agent: Agent; frame: AssistantStreamFrame }) => {
      if (frame.type === 'start') states.get(agent)?.todo.start(frame)
    })

    ctx.on('agent/request-finish', async (payload: RequestFinishPayload, next: () => Promise<RequestFinishAction>) =>
      states.get(payload.agent)?.todo.finish(payload) ?? next(), { prepend: true })

    // Wrap outside session-checkpoint-policy. Its lazy iterator calls next()
    // after assistant-stream start. The guard must bind the main stream first.
    // The host still flushes the session before the first adapter chunk.
    ctx.on('llm/stream', (request: GenerateOptions, next: () => AsyncIterable<StreamChunk>) => {
      if (request.purpose === 'compaction' && request.sessionId) {
        const agent = ctx.agents.get(request.sessionId)
        const state = agent && states.get(agent)
        if (state?.compactionOpen === 'automatic' && activeObjective(state)) useGoalCheckpoint(request)
      }
      if (!prompt || !request.sessionId || request.purpose !== undefined) return next()
      const agent = ctx.agents.get(request.sessionId)
      const state = agent && states.get(agent)
      const goal = state && activeObjective(state)
      if (!agent || !state || !goal) return next()
      return state.todo.wrap(agent.session, goal, request, next(), async () => {
        if (request.signal?.aborted || agent.inbox.nextStep.length || agent.inbox.nextTurn.length) return false
        await state.adjustments.settle(request.signal)
        // If wake-up state is unknown, keep the answer and let the idle driver
        // retry the check. Never throw away an answer on a catalog failure.
        try {
          if ((await waitSources.collect(agent)).length) return false
        } catch { return false }
        const current = activeObjective(state)
        return !request.signal?.aborted && states.get(agent) === state && !state.compactionOpen
          && !agent.inbox.nextStep.length && !agent.inbox.nextTurn.length
          && current?.id === goal.id && current.revision === goal.revision
      }, managesPlan(agent) ? state.plan.actionable(goal) : undefined)
    }, { prepend: true })

    // User input is delivered normally. Only the stopping boundary waits for
    // pending interpretation, so an accepted correction can enter this turn.
    ctx.on('agent/turn-stopping', async ({ agent, signal }: { agent: Agent; signal: AbortSignal }) => {
      const state = stateFor(agent)
      await state.adjustments.settle(signal)
      if (signal.aborted || state.compactionOpen || agent.inbox.nextStep.length || agent.inbox.nextTurn.length) return
      const goal = activeObjective(state)
      if (goal && state.objective.changed(agent.session, goal)) {
        const message = state.objective.propose(agent.session, goal)
        if (message) agent.inject(message)
      }
    })

    // Re-read after downstream admission and pre-step compaction. A queued
    // stopping-boundary notice may have become stale before it was claimed.
    async function withObjective(agent: Agent, decision: PreStepDecision, turn: number, signal: AbortSignal,
      replacingHistory = false): Promise<PreStepDecision> {
      if (decision.kind !== 'enter') return decision
      const state = stateFor(agent)
      const messages = decision.messages.filter(message => !isObjectiveContext(message) && message.source.kind !== 'goal-plan')
      let goal = activeObjective(state)
      let notice = goal && state.objective.propose(agent.session, goal, replacingHistory)
      let plan: UserMessage | undefined
      while (goal && managesPlan(agent) && !signal.aborted) {
        try {
          plan = await state.plan.prepare(goal, turn, signal, replacingHistory || !!notice)
        } catch (error) {
          if (signal.aborted) return decision
          const current = activeObjective(state)
          if (current?.id === goal.id && current.revision === goal.revision) {
            disarm(state)
            // Throwing for an automatic claim puts its stale Goal message
            // back in nextTurn, preventing resume from ever being admitted.
            if (messages.some(m => isGoalRoundSource(m.source))) return { kind: 'reject' }
            if (error instanceof BlockReviewFailed) throw new Error('Goal blocker review failed. Resume the goal to retry.')
            throw new Error('Goal checklist planning failed. Resume the goal to retry.')
          }
        }
        const current = activeObjective(state)
        if (current?.id === goal.id && current.revision === goal.revision) break
        if (current?.id !== goal.id && replacingHistory) return decision
        goal = current
        notice = goal && state.objective.propose(agent.session, goal, replacingHistory)
        plan = undefined
      }
      if (notice) {
        const index = messages.findIndex(message => isGoalRoundSource(message.source))
        messages.splice(index < 0 ? messages.length : index, 0, notice)
      }
      if (plan) messages.push(plan)
      return { ...decision, messages }
    }

    // Run once per creation, including create_goal inside a tool step. Never
    // fold claimed messages into the old history or apply a stale replacement.
    async function prepareStartup(state: DriverState, turn: number, signal: AbortSignal): Promise<void> {
      const { agent } = state
      const session = agent.session
      const initial = activeObjective(state)
      if (!initial || state.startupGoal !== initial.id || signal.aborted) return
      const nodes = [...session.surface.nodes]
      if (!nodes.length || (nodes.length === 1 && session.eventAt(nodes[0]!)?.type === 'system/message')) {
        state.startupGoal = undefined
        return
      }
      const opening = beginStartup(session, turn)
      let committed = false
      let failure = 'Goal startup cancelled'
      try {
        // An edit restarts the model request inside the same visible transaction.
        while (!signal.aborted) {
          const goal = activeObjective(state)
          if (!goal || goal.id !== initial.id || state.startupGoal !== goal.id) return
          const controller = state.startupAbort = new AbortController()
          const combined = AbortSignal.any([signal, controller.signal])
          const cancelled = new Promise<undefined>(resolve =>
            combined.addEventListener('abort', () => resolve(undefined), { once: true }))
          const request = ctx.agents.withoutInitiator(() =>
            summarizeGoalStartup(ctx, agent, combined, goal.objective, errorLog))
          const handoff = await Promise.race([cancelled, request]).catch(error => {
            if (!combined.aborted) throw error
            return undefined
          })
          const current = activeObjective(state)
          if (!current || current.id !== goal.id || signal.aborted) return
          if (current.revision !== goal.revision) continue
          if (!handoff || combined.aborted) return
          if (!isDeepStrictEqual(nodes, session.surface.nodes)) throw new Error('History changed during Goal startup')
          commitHandoff(ctx, session, turn, handoff, opening)
          committed = true
          state.startupGoal = undefined
          return
        }
      } catch (error) {
        failure = GOAL_FAILURE.startup
        disarm(state)
        throw error
      } finally {
        state.startupAbort = undefined
        if (!committed) session.append('compaction/end', { ...opening.data, error: failure })
      }
    }

    ctx.on('agent/pre-step', async ({ agent, messages, signal, turn }: { agent: Agent; messages: UserMessage[]; signal: AbortSignal; turn: number }, next: () => Promise<PreStepDecision>): Promise<PreStepDecision> => {
      const submitted = messages.find((message): message is UserMessage & { source: GoalMessageSource } =>
        isGoalRoundSource(message.source))
      if (submitted === undefined) {
        const state = stateFor(agent)
        if (state.startupGoal) await prepareStartup(state, turn, signal)
        const decision = await next()
        return signal.aborted ? decision : withObjective(agent, decision, turn, signal)
      }
      const { content, source } = submitted
      const state = stateFor(agent)
      let valid = false
      try {
        valid = validReservation(state, content, source)
        if (valid && state.startupGoal && !state.attempt?.handoff) {
          await prepareStartup(state, turn, signal)
          valid = !signal.aborted && validReservation(state, content, source)
        }
      } catch (error: unknown) {
        valid = false
        ctx.logger.warn(`goal-verifier: pre-step check failed for agent "${agent.id}": ${renderThrown(error)}`)
        disarm(state)
      }
      if (!valid) {
        const attempt = state.attempt
        if (attempt !== undefined && sameRound(source, attempt)) {
          attempt.stale = true
          state.attempt = undefined
        }
        restoreOtherClaimed(agent, messages, submitted.id)
        requestDrive(state)
        return { kind: 'reject' }
      }
      const admitted = state.attempt
      const prepared = admitted?.handoff ? { turn, nodes: [...agent.session.surface.nodes] } : undefined
      let decision: PreStepDecision
      try {
        decision = admitted?.handoff ? await previewGoalHandoff(agent.session, next) : await next()
      } catch (error: unknown) {
        if (signal.aborted) throw error
        state.attempt = undefined
        requestDrive(state)
        throw error
      }
      if (signal.aborted) {
        if (decision.kind === 'enter') restoreOtherClaimed(agent, decision.messages, submitted.id)
        return decision
      }
      if (decision.kind === 'reject') {
        state.attempt = undefined
        const goal = currentGoal(state)
        if (goal !== undefined && goal.id === source.goalId && goal.revision === source.revision && drivable(goal)) {
          ctx.goals.block(agent, goalRef(goal), {
            code: 'prompt-rejected',
            message: 'Goal round was rejected before entering its step.',
          })
        }
        return decision
      }
      try {
        valid = admitted !== undefined && state.attempt === admitted && validReservation(state, content, source)
          && decision.messages.some(message => message.id === submitted.id && sameQueued(message.content, message.source, admitted))
      } catch (error: unknown) {
        ctx.logger.warn(`goal-verifier: post-decision check failed for agent "${agent.id}": ${renderThrown(error)}`)
        disarm(state)
        valid = false
      }
      if (!valid) {
        state.attempt = undefined
        restoreOtherClaimed(agent, decision.messages, submitted.id)
        requestDrive(state)
        return { kind: 'reject' }
      }
      const ready = await withObjective(agent, { ...decision, startsRequestSeries: true }, turn, signal, !!admitted?.handoff)
      if (signal.aborted || !validReservation(state, content, source)) {
        if (state.attempt === admitted) state.attempt = undefined
        restoreOtherClaimed(agent, decision.messages, submitted.id)
        requestDrive(state)
        return { kind: 'reject' }
      }
      if (admitted) admitted.prepared = prepared
      return ready
    }, { prepend: true })

    // The loop has now accepted pre-step and published step/start. No
    // replacement can escape a rejected, interrupted or withdrawn pre-step.
    ctx.on('agent/request', async ({ agent, turn, step, signal }: { agent: Agent; turn: number; step: number; signal: AbortSignal },
      next: () => Promise<LlmCallConfig>) => {
      const state = states.get(agent)
      const attempt = state?.attempt
      const config = await next()
      if (state && !signal.aborted) state.todo.prepare(turn, step, signal)
      if (!state || !attempt?.handoff || attempt.prepared?.turn !== turn || attempt.checkpoint !== undefined) return config
      signal.throwIfAborted()
      const goal = activeObjective(state)
      if (state.attempt !== attempt || attempt.stale || attempt.cancelled || goal?.id !== attempt.goalId
        || goal.revision !== attempt.revision || attempt.phase !== 'claimed'
        || !isDeepStrictEqual(attempt.prepared.nodes, agent.session.surface.nodes)) {
        agent.cancel({ kind: 'user' }, { keepInbox: true })
        return config
      }
      state.automaticTurnGoal = goal.id
      attempt.checkpoint = commitHandoff(ctx, agent.session, turn, attempt.handoff)
      return config
    }, { prepend: true })

    // Loading a lifecycle driver over existing agents never inherits hidden
    // automatic authority from an earlier producer instance.
    for (const agent of ctx.agents.list()) {
      const state = stateFor(agent)
      disarm(state)
    }

    yield async () => {
      offWaitChange()
      waitSources.dispose()
      const waits: Promise<void>[] = []
      for (const state of states.values()) {
        state.stopping = true
        disarm(state)
        const attempt = state.attempt
        if (attempt !== undefined) {
          attempt.stale = true
          if (state.agent.status === 'running') {
            state.agent.cancel({ kind: 'parent' })
            waits.push(state.agent.whenIdle())
          }
        }
        if (state.run !== undefined) waits.push(state.run)
      }
      await Promise.allSettled(waits)
      await Promise.all([verificationStore.flush(), adjustmentLog.flush(), errorLog.flush()])
      states.clear()
      statusSubscribers.clear()
    }
  }, 'goal-verifier lifecycle')

  return {
    updateTodos(agent, args, parallel) {
      const state = states.get(agent)
      if (!state || !activeObjective(state) || !managesPlan(agent)) throw new Error('No active Goal checklist')
      return state.plan.update(args, parallel)
    },
    getWorkSummary(sessionId, recordId, turn) {
      return readTimeline(sessionId).find(record => record.id === recordId)
        ?.workSummaries?.find(summary => summary.turn === turn)?.text
    },
    async getStatus(sessionId: string): Promise<GoalVerifierStatusSnapshot> {
      const agent = ctx.agents.get(sessionId as SessionId)
      if (agent === undefined) return buildSnapshot(sessionId)
      const items = await waitSources.collect(agent).catch(() => waitSources.snapshotSync(agent))
      return buildSnapshot(sessionId, items)
    },
    subscribeStatus(sessionId: string, listener: (snapshot: GoalVerifierStatusSnapshot) => void): () => void {
      let group = statusSubscribers.get(sessionId)
      if (!group) {
        group = { listeners: new Set() }
        statusSubscribers.set(sessionId, group)
      }
      group.listeners.add(listener)
      return () => {
        if (!group.listeners.delete(listener) || group.listeners.size) return
        group.last = undefined
        if (statusSubscribers.get(sessionId) === group) statusSubscribers.delete(sessionId)
      }
    },
    async flushStore(sessionId?: string): Promise<void> {
      await Promise.all([verificationStore.flush(sessionId), adjustmentLog.flush(sessionId), errorLog.flush(sessionId)])
    },
  }
}
