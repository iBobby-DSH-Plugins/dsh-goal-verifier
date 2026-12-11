/**
 * Verifier-backed same-session goal round driver.
 *
 * Replaces @deepseek-ai/dsh-goal-round-driver with:
 * 1. Automatic deferral while subagents, background jobs, or active session
 *    schedules can wake the agent, plus live status reporting for the Goal bar.
 * 2. Plan-mode isolation (never verifies or continues while plan mode is active).
 * 3. Cache-reusing three-state post-turn verifier (complete / blocked / continue).
 * 4. Preserved CAS, checkpoint, pre-step, cancellation, and teardown race fences.
 * @module dsh-goal-verifier/driver
 */

import { isDeepStrictEqual } from 'node:util'
/** Cordis FiberState.ACTIVE numeric value (PENDING=0, LOADING=1, ACTIVE=2). */
const FIBER_STATE_ACTIVE = 2
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, MessageId, MessageSource } from '@deepseek-ai/dsh-llm'
import type { GoalMessageSource } from '@deepseek-ai/dsh-goal'
import type {
  Agent,
  GoalRef,
  GoalView,
  HostContext,
  PlanModeServiceLike,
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
} from './protocol.js'
import { createWaitSourcesTracker } from './wait-sources.js'
import { createVerificationStore } from './verification-store.js'
import { renderGoalContinuationPrompt, resolveVerifierRoute, runGoalVerifier } from './verifier.js'
import type { VerifierConfig } from './verifier.js'

interface RoundIdentity {
  readonly goalId: GoalRef['id']
  readonly revision: number
  readonly round: number
}

interface RoundAttempt extends RoundIdentity {
  readonly messageId: MessageId
  readonly content: ContentBlock[]
  phase: 'queued' | 'claimed' | 'admitted'
  cancelled: boolean
  stale: boolean
}

interface DriverState {
  readonly agent: Agent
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
  /** Last observed auto-wakeup items deferring this session. */
  waitingItems: WakeupItem[]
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

/** Read Plan Mode state across preset-isolated or root planMode services. */
function isPlanModeActive(ctx: HostContext, agent: Agent): boolean {
  try {
    const presets = ctx.get('agentPresets')
    const scoped = presets?.serviceFor?.<PlanModeServiceLike>(agent, 'planMode')
    const agentDirect = (agent.ctx as unknown as { get?: (name: string) => unknown }).get?.('planMode') as PlanModeServiceLike | undefined
    const root = ctx.get('planMode')
    const service = scoped ?? agentDirect ?? root
    return service?.get(agent)?.active === true
  } catch {
    return false
  }
}

/** Check whether a goal may receive automatic verification / continuation. */
function drivable(goal: GoalView | undefined): goal is GoalView {
  return goal !== undefined && goal.phase === 'active' && goal.activation === 'armed'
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

/** Snapshot equality ignoring updatedAt timestamp so SSE avoids redundant pushes. */
function sameSnapshot(a: GoalVerifierStatusSnapshot | undefined, b: GoalVerifierStatusSnapshot): boolean {
  if (a === undefined) return false
  return a.sessionId === b.sessionId
    && a.goalActive === b.goalActive
    && a.phase === b.phase
    && isDeepStrictEqual(a.items, b.items)
    && isDeepStrictEqual(a.verifications, b.verifications)
}

export interface GoalVerifierDriverOptions {
  /** Optional override for $DSH_HOME used by the verification timeline store. */
  readonly dshHome?: string
}

export interface GoalVerifierDriverHandle {
  /** Read the authoritative current wait/verifier status snapshot for a session. */
  getStatus(sessionId: string): Promise<GoalVerifierStatusSnapshot>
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
  const states = new Map<Agent, DriverState>()
  const waitSources = createWaitSourcesTracker(ctx)
  const verificationStore = createVerificationStore({
    ...options?.dshHome !== undefined ? { home: options.dshHome } : {},
    warn: message => ctx.logger.warn(message),
  })
  const statusSubscribers = new Map<string, Set<(snapshot: GoalVerifierStatusSnapshot) => void>>()
  const lastPublished = new Map<string, GoalVerifierStatusSnapshot>()
  let verificationSeq = 0

  function stateFor(agent: Agent): DriverState {
    const existing = states.get(agent)
    if (existing !== undefined) return existing
    const state: DriverState = {
      agent,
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
      waitingItems: [],
    }
    states.set(agent, state)
    return state
  }

  function currentGoal(state: DriverState): GoalView | undefined {
    if (ctx.agents.get(state.agent.id) !== state.agent) return undefined
    return ctx.goals.get(state.agent)
  }

  function readyToDrive(state: DriverState): boolean {
    return ctx.fiber.state === FIBER_STATE_ACTIVE
      && !state.stopping
      && ctx.agents.get(state.agent.id) === state.agent
      && state.agent.status === 'idle'
      && !state.competingQueued
      && state.agent.inbox.nextTurn.length === 0
  }

  function readyAfterCheckpoint(state: DriverState): boolean {
    return readyToDrive(state) && !state.needsCheckpoint
  }

  function buildSnapshot(sessionId: string, itemsOverride?: WakeupItem[]): GoalVerifierStatusSnapshot {
    const verifications = verificationStore.list(sessionId)
    const agent = ctx.agents.get(sessionId as SessionId)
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
    const goalActive = drivable(goal)
    if (!goalActive) {
      return {
        sessionId,
        goalActive: false,
        phase: 'idle',
        items: [],
        verifications,
        updatedAt: Date.now(),
      }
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
    const snapshot = buildSnapshot(sessionId, itemsOverride)
    const prev = lastPublished.get(sessionId)
    if (sameSnapshot(prev, snapshot)) return
    lastPublished.set(sessionId, snapshot)
    const subs = statusSubscribers.get(sessionId)
    if (subs === undefined || subs.size === 0) return
    for (const listener of [...subs]) {
      try {
        listener(snapshot)
      } catch (error: unknown) {
        ctx.logger.warn(`goal-verifier: status subscriber error: ${renderThrown(error)}`)
      }
    }
  }

  function setDriverStatus(state: DriverState, phase: GoalVerifierPhase, items: WakeupItem[] = []): void {
    state.statusPhase = phase
    state.waitingItems = items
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
      readonly nextAction?: string
    },
  ): void {
    const active = state.activeVerification
    if (active === undefined || active.id !== recordId) return
    state.activeVerification = undefined
    const finishedAt = Math.max(active.startedAt, Date.now())
    const settled: GoalVerificationRecord = {
      ...active,
      outcome: patch.outcome,
      ...patch.provider ? { provider: patch.provider } : {},
      ...patch.model ? { model: patch.model } : {},
      ...patch.reason ? { reason: patch.reason } : {},
      ...patch.outcome === 'incomplete' && patch.nextAction ? { nextAction: patch.nextAction } : {},
      finishedAt,
    }
    verificationStore.upsert(state.agent.session.id, settled, true)
    publishStatus(state.agent.session.id)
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
    verdict?: { readonly reason: string; readonly nextAction: string },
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
    const content = renderGoalContinuationPrompt(goal, round, verdict)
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
      phase: 'queued',
      cancelled: false,
      stale: false,
    }
    state.attempt = reservation
    setDriverStatus(state, 'idle', [])
    try {
      agent.followup(message)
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
    const waiting = await waitSources.collect(agent)
    if (!readyAfterCheckpoint(state)) return
    const goalAfterWaitCheck = currentGoal(state)
    if (!drivable(goalAfterWaitCheck) || goalAfterWaitCheck.id !== goal.id || goalAfterWaitCheck.revision !== goal.revision) {
      state.requested = true
      return
    }
    if (waiting.length > 0) {
      setDriverStatus(state, 'waiting', waiting)
      return
    }

    // Skip verifier once immediately after idle /goal create, edit, or resume
    // so the agent actually starts working before verification evaluates it.
    if (state.skipVerifyOnce) {
      state.skipVerifyOnce = false
      queueContinuationRound(state, goalAfterWaitCheck)
      return
    }

    // Run three-state post-turn verifier (complete / blocked / continue).
    const resolvedConfig = resolveVerifierConfig()
    const routePreview = resolveVerifierRoute(agent, resolvedConfig)
    const activeRecord = beginVerificationRecord(state, goalAfterWaitCheck, routePreview)
    const abortController = new AbortController()
    state.verifyAbort = abortController
    setDriverStatus(state, 'verifying', [])
    let outcome
    try {
      outcome = await runGoalVerifier(ctx, agent, goalAfterWaitCheck, resolvedConfig, abortController.signal)
    } catch (error: unknown) {
      settleVerificationRecord(state, activeRecord.id, {
        outcome: abortController.signal.aborted ? 'cancelled' : 'failed',
        ...abortController.signal.aborted ? {} : { reason: renderThrown(error) },
      })
      throw error
    } finally {
      if (state.verifyAbort === abortController) state.verifyAbort = undefined
    }

    if (abortController.signal.aborted || !readyAfterCheckpoint(state)) {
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
    const postVerifyWaiting = await waitSources.collect(agent)
    if (!readyAfterCheckpoint(state)) {
      settleVerificationRecord(state, activeRecord.id, { outcome: 'cancelled' })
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
    if (verdict.decision === 'complete') {
      ctx.logger.info(`goal-verifier: marking goal "${latest.id}" complete (${verdict.reason})`)
      settleVerificationRecord(state, activeRecord.id, {
        outcome: 'complete',
        provider: outcome.provider,
        model: outcome.model,
        reason: verdict.reason,
      })
      ctx.goals.complete(agent, goalRef(latest))
      setDriverStatus(state, 'idle', [])
      return
    }

    if (verdict.decision === 'blocked') {
      ctx.logger.info(`goal-verifier: marking goal "${latest.id}" blocked (${verdict.reason})`)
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
      queueContinuationRound(state, latest, verdict)
      return
    }

    settleVerificationRecord(state, activeRecord.id, {
      outcome: 'incomplete',
      provider: outcome.provider,
      model: outcome.model,
      reason: verdict.reason,
      nextAction: verdict.nextAction,
    })
    queueContinuationRound(state, latest, verdict)
  }

  function requestDrive(state: DriverState): void {
    if (state.stopping) return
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
      if (state !== undefined) abortVerification(state)
      states.delete(agent)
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

    ctx.on('goal/changed', ({ agent, change }: { agent: Agent; change: { operation: string } }) => {
      const state = stateFor(agent)
      state.needsCheckpoint = true
      abortVerification(state)
      if (change.operation === 'pause' && agent.status === 'running'
        && ctx.agents.currentInitiator() !== agent) {
        agent.cancel({ kind: 'user' }, { keepInbox: true })
      }
      if ((change.operation === 'create' || change.operation === 'resume' || change.operation === 'edit')
        && agent.status === 'idle') {
        state.skipVerifyOnce = true
      }
      publishStatus(agent.session.id)
      requestDrive(state)
    })

    ctx.on('goal/activation-changed', ({ sessionId }: { sessionId: SessionId }) => {
      publishStatus(sessionId)
    })

    ctx.on('agent/inbox/inserted', ({ agent, message }: { agent: Agent; message: UserMessage }) => {
      if (!agent.inbox.nextTurn.some(candidate => candidate.id === message.id)) return
      const state = stateFor(agent)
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
      const attempt = state.attempt
      if (attempt !== undefined && sameQueued(message.content, message.source, attempt)) {
        attempt.cancelled = true
      }
    })

    ctx.on('session/event', (session: Session, event: SessionEvent) => {
      const agent = ctx.agents.get(session.id)
      if (agent === undefined || agent.session !== session) return
      const state = stateFor(agent)
      switch (event.type) {
        case 'user/message': {
          const data = event.data as { id?: MessageId }
          if (state.attempt !== undefined && data.id === state.attempt.messageId) {
            state.attempt.phase = 'admitted'
          }
          return
        }
        case 'turn/end': {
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
      return ctx.fiber.state === FIBER_STATE_ACTIVE
        && !state.stopping && attempt !== undefined && attempt.phase === 'claimed'
        && !attempt.stale && sameQueued(content, source, attempt)
        && goal !== undefined && goal.id === source.goalId && goal.revision === source.revision
        && drivable(goal)
        && source.round === goal.roundsStarted + 1
    }

    ctx.on('agent/pre-step', async ({ agent, messages, signal }: { agent: Agent; messages: UserMessage[]; signal: AbortSignal }, next: () => Promise<PreStepDecision>): Promise<PreStepDecision> => {
      const submitted = messages.find((message): message is UserMessage & { source: GoalMessageSource } =>
        isGoalRoundSource(message.source))
      if (submitted === undefined) return next()
      const { content, source } = submitted
      const state = stateFor(agent)
      let valid = false
      try {
        valid = validReservation(state, content, source)
      } catch (error: unknown) {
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
      let decision: PreStepDecision
      try {
        decision = await next()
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
        valid = validReservation(state, content, source)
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
      return { ...decision, startsRequestSeries: true }
    })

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
      await verificationStore.flush()
      states.clear()
      statusSubscribers.clear()
      lastPublished.clear()
    }
  }, 'goal-verifier lifecycle')

  return {
    async getStatus(sessionId: string): Promise<GoalVerifierStatusSnapshot> {
      const agent = ctx.agents.get(sessionId as SessionId)
      if (agent === undefined) return buildSnapshot(sessionId)
      const items = await waitSources.collect(agent)
      return buildSnapshot(sessionId, items)
    },
    subscribeStatus(sessionId: string, listener: (snapshot: GoalVerifierStatusSnapshot) => void): () => void {
      let set = statusSubscribers.get(sessionId)
      if (set === undefined) {
        set = new Set()
        statusSubscribers.set(sessionId, set)
      }
      set.add(listener)
      return () => {
        set?.delete(listener)
        if (set !== undefined && set.size === 0) statusSubscribers.delete(sessionId)
      }
    },
    async flushStore(sessionId?: string): Promise<void> {
      await verificationStore.flush(sessionId)
    },
  }
}
