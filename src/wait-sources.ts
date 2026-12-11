/**
 * Live tracker for asynchronous sources that can automatically wake a session:
 * 1. Running subagents in the agent's subagent tree (subagent/start / subagent/end + live reconciliation)
 * 2. Running or stopping background jobs owned by the session (ctx.jobs)
 * 3. Active scheduled tasks targeting this session (ctx.schedule)
 *
 * Supplies both the driver's deferral gate and the structured hover details
 * rendered on the Goal bar.
 * @module dsh-goal-verifier/wait-sources
 */

import type {
  Agent,
  HostContext,
  JobEventLike,
  ScheduleCatalogEntryLike,
  SessionId,
  SubagentRunEndInfoLike,
  SubagentRunInfoLike,
} from './host-contract.js'
import type { WakeupItem } from './protocol.js'

interface TrackedSubagent {
  readonly runId: string
  readonly childId: SessionId
  readonly rootId: SessionId
  readonly parentSessionId: SessionId
  readonly provider: string
  readonly local: boolean
  readonly startedAt: number
  title: string
}

/** First non-empty line, clipped cleanly for compact UI hover rows. */
export function compactLabel(raw: string | undefined, maxChars = 96): string {
  if (typeof raw !== 'string') return ''
  const firstLine = raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(line => line.length > 0) ?? ''
  if (firstLine.length <= maxChars) return firstLine
  return `${firstLine.slice(0, maxChars - 1)}…`
}

/** Extract a human-readable descriptor label from a child session's events when present. */
function descriptorLabelOf(agent: Agent | undefined): string | undefined {
  if (agent === undefined) return undefined
  try {
    const events = agent.session.snapshotEvents()
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i] as { type?: string; data?: unknown } | undefined
      if (event === undefined) continue
      if (event.type === 'subagent/descriptor') {
        const data = event.data as { label?: unknown; name?: unknown } | undefined
        if (typeof data?.label === 'string' && data.label.trim().length > 0) {
          return compactLabel(data.label)
        }
      }
      if (event.type === 'session/title') {
        const data = event.data as { title?: unknown } | undefined
        if (typeof data?.title === 'string' && data.title.trim().length > 0) {
          return compactLabel(data.title)
        }
      }
    }
  } catch {
    // Best-effort label lookup; never fail deferral checks on metadata read.
  }
  return undefined
}

function resolveRootSessionId(
  ctx: HostContext,
  parentSessionId: SessionId,
  trackedByChild: ReadonlyMap<string, TrackedSubagent>,
): SessionId {
  const subagents = ctx.get('subagents')
  const parentAgent = ctx.agents.get(parentSessionId)
  if (parentAgent !== undefined && subagents !== undefined) {
    try {
      return subagents.rootOf(parentAgent).id
    } catch {
      // Fall through to header/map traversal.
    }
  }
  let cursor: SessionId = parentSessionId
  const visited = new Set<string>()
  while (!visited.has(cursor)) {
    visited.add(cursor)
    const tracked = trackedByChild.get(cursor)
    if (tracked !== undefined) return tracked.rootId
    const live = ctx.agents.get(cursor)
    const header = live?.session.header as { origin?: string; parentSession?: SessionId } | undefined
    if (header?.origin === 'subagent' && header.parentSession !== undefined) {
      cursor = header.parentSession
      continue
    }
    break
  }
  return cursor
}

function resolveSubagentTitle(ctx: HostContext, info: SubagentRunInfoLike): string {
  const child = ctx.agents.get(info.id)
  const subagents = ctx.get('subagents')
  let memberName: string | undefined
  if (child !== undefined && subagents?.namesOf !== undefined) {
    try {
      const names = subagents.namesOf(child)
      if (names.name && names.name !== info.id) memberName = names.name
    } catch {
      // Ignore if child is already detaching.
    }
  }
  const desc = descriptorLabelOf(child)
  if (memberName !== undefined && desc !== undefined && desc !== memberName) {
    return compactLabel(`${memberName} — ${desc}`)
  }
  if (desc !== undefined) return desc
  if (memberName !== undefined) return memberName
  const shortId = String(info.id).slice(0, 8)
  return info.provider ? `${info.provider} (${shortId})` : shortId
}

export interface WaitSourcesTracker {
  /** Collect all currently active auto-wakeup items for a root session (refreshes schedules). */
  collect(agent: Agent): Promise<WakeupItem[]>
  /** Fast synchronous snapshot using cached schedules. */
  snapshotSync(agent: Agent): WakeupItem[]
  /** Subscribe to change notifications for affected session ids (undefined = any session). */
  onChange(listener: (sessionId?: SessionId) => void): () => void
  /** Clean up all underlying host subscriptions. */
  dispose(): void
}

export function createWaitSourcesTracker(ctx: HostContext): WaitSourcesTracker {
  const runsByRunId = new Map<string, TrackedSubagent>()
  const runsByChildId = new Map<string, TrackedSubagent>()
  const listeners = new Set<(sessionId?: SessionId) => void>()

  let activeSchedulesBySession = new Map<string, ScheduleCatalogEntryLike[]>()
  let scheduleRefresh: Promise<void> | undefined
  let disposed = false

  const emitChange = (sessionId?: SessionId): void => {
    if (disposed) return
    for (const listener of listeners) {
      try {
        listener(sessionId)
      } catch (error: unknown) {
        ctx.logger.warn(`goal-verifier: wait-source listener failed: ${String(error)}`)
      }
    }
  }

  const refreshSchedules = async (): Promise<void> => {
    const schedule = ctx.get('schedule')
    if (schedule === undefined) {
      activeSchedulesBySession = new Map()
      return
    }
    try {
      const result = await schedule.list({ active: true, limit: 500 })
      const next = new Map<string, ScheduleCatalogEntryLike[]>()
      for (const task of result.items) {
        if (task.status !== 'active') continue
        if (task.target.kind === 'new') continue
        const targetId = task.target.sessionId
        const list = next.get(targetId) ?? []
        list.push(task)
        next.set(targetId, list)
      }
      activeSchedulesBySession = next
    } catch (error: unknown) {
      ctx.logger.warn(`goal-verifier: failed to list active schedules: ${String(error)}`)
    }
  }

  const ensureSchedulesLoaded = (): Promise<void> => {
    if (scheduleRefresh === undefined) {
      scheduleRefresh = refreshSchedules().finally(() => { scheduleRefresh = undefined })
    }
    return scheduleRefresh
  }

  const reconcileExistingSubagents = (): void => {
    for (const live of ctx.agents.list()) {
      const header = live.session.header as { origin?: string; parentSession?: SessionId }
      if (header.origin !== 'subagent' || header.parentSession === undefined) continue
      if (live.status === 'idle') continue
      const rootId = resolveRootSessionId(ctx, header.parentSession, runsByChildId)
      const syntheticRunId = `reconciled:${live.id}`
      const entry: TrackedSubagent = {
        runId: syntheticRunId,
        childId: live.id,
        rootId,
        parentSessionId: header.parentSession,
        provider: 'subagent',
        local: true,
        startedAt: Date.now(),
        title: descriptorLabelOf(live) ?? String(live.id).slice(0, 8),
      }
      runsByRunId.set(syntheticRunId, entry)
      runsByChildId.set(live.id, entry)
    }
  }
  reconcileExistingSubagents()
  void ensureSchedulesLoaded()

  const offSubStart = ctx.on('subagent/start', (info: SubagentRunInfoLike) => {
    if (info === undefined || typeof info.runId !== 'string') return
    const rootId = resolveRootSessionId(ctx, info.parentSessionId, runsByChildId)
    const entry: TrackedSubagent = {
      runId: info.runId,
      childId: info.id,
      rootId,
      parentSessionId: info.parentSessionId,
      provider: info.provider,
      local: info.local,
      startedAt: Date.now(),
      title: resolveSubagentTitle(ctx, info),
    }
    runsByRunId.set(info.runId, entry)
    runsByChildId.set(info.id, entry)
    emitChange(rootId)
  })

  const offSubEnd = ctx.on('subagent/end', (info: SubagentRunEndInfoLike) => {
    if (info === undefined || typeof info.runId !== 'string') return
    const existing = runsByRunId.get(info.runId)
    runsByRunId.delete(info.runId)
    if (existing !== undefined && runsByChildId.get(existing.childId)?.runId === info.runId) {
      runsByChildId.delete(existing.childId)
    }
    const rootId = existing?.rootId ?? resolveRootSessionId(ctx, info.parentSessionId, runsByChildId)
    emitChange(rootId)
  })

  const offAgentStatus = ctx.on('agent/status', ({ agent, status }: { agent: Agent; status: string }) => {
    const tracked = runsByChildId.get(agent.id)
    if (tracked === undefined) return
    if (tracked.runId.startsWith('reconciled:') && status === 'idle') {
      runsByRunId.delete(tracked.runId)
      runsByChildId.delete(agent.id)
      emitChange(tracked.rootId)
      return
    }
    const updated = resolveSubagentTitle(ctx, {
      runId: tracked.runId,
      id: tracked.childId,
      parentSessionId: tracked.parentSessionId,
      provider: tracked.provider,
      local: tracked.local,
    })
    if (updated !== tracked.title) {
      tracked.title = updated
      emitChange(tracked.rootId)
    }
  })

  const offAgentDisposed = ctx.on('agent/disposed', ({ agent }: { agent: Agent }) => {
    const tracked = runsByChildId.get(agent.id)
    if (tracked !== undefined && tracked.runId.startsWith('reconciled:')) {
      runsByRunId.delete(tracked.runId)
      runsByChildId.delete(agent.id)
      emitChange(tracked.rootId)
    }
  })

  const onJobEvent = (event: JobEventLike): void => {
    if (event.type !== 'registered' && event.type !== 'settled' && event.type !== 'removed') return
    if (event.job.owner === undefined) return
    // Defer one microtask on settlement so tool-jobs' synchronous settled
    // listener delivers owner.followup(message) before our driver reacts.
    if (event.type === 'settled') {
      queueMicrotask(() => { emitChange(event.job.owner) })
    } else {
      emitChange(event.job.owner)
    }
  }
  let offJobs: (() => void) | undefined
  const maybeInject = (ctx as unknown as { inject?: (deps: string[], cb: (inner: HostContext) => void) => { dispose(): void } }).inject
  if (typeof maybeInject === 'function') {
    const fork = maybeInject.call(ctx, ['jobs'], (inner) => {
      const reg = inner.get('jobs')
      if (reg === undefined) return
      inner.effect(() => reg.events.subscribe({}, onJobEvent), 'goal-verifier: jobs events')
    })
    offJobs = () => { fork.dispose() }
  } else {
    const jobs = ctx.get('jobs')
    offJobs = jobs?.events.subscribe({}, onJobEvent)
  }

  const offSchedule = ctx.on('schedule/changed', () => {
    const previousSessions = new Set(activeSchedulesBySession.keys())
    void refreshSchedules().then(() => {
      const affected = new Set([...previousSessions, ...activeSchedulesBySession.keys()])
      if (affected.size === 0) {
        emitChange(undefined)
        return
      }
      for (const sessionId of affected) emitChange(sessionId as SessionId)
    })
  })

  const collectFromState = (agent: Agent): WakeupItem[] => {
    const sessionId = agent.session.id
    const items: WakeupItem[] = []

    for (const run of runsByRunId.values()) {
      if (run.rootId !== sessionId) continue
      const liveChild = ctx.agents.get(run.childId)
      if (liveChild !== undefined) {
        run.title = resolveSubagentTitle(ctx, {
          runId: run.runId,
          id: run.childId,
          parentSessionId: run.parentSessionId,
          provider: run.provider,
          local: run.local,
        })
      }
      items.push({
        kind: 'subagent',
        id: run.runId,
        title: run.title,
        detail: run.provider,
        status: 'running',
        startedAt: run.startedAt,
      })
    }

    const jobRegistry = ctx.get('jobs')
    if (jobRegistry !== undefined) {
      try {
        for (const job of jobRegistry.list(sessionId)) {
          if (job.owner !== sessionId) continue
          if (job.status !== 'running' && job.status !== 'stopping') continue
          items.push({
            kind: 'job',
            id: job.id,
            jobKind: job.kind,
            title: compactLabel(job.label) || job.id,
            detail: job.kind,
            status: job.status,
            startedAt: job.startedAt,
          })
        }
      } catch (error: unknown) {
        ctx.logger.warn(`goal-verifier: failed to inspect jobs for "${sessionId}": ${String(error)}`)
      }
    }

    const schedules = activeSchedulesBySession.get(sessionId) ?? []
    for (const task of schedules) {
      if (task.status !== 'active') continue
      items.push({
        kind: 'schedule',
        id: task.id,
        title: compactLabel(task.title) || task.id,
        detail: task.scheduledAtLocal || task.scheduledAt,
        status: 'active',
        scheduledAt: task.scheduledAt,
        scheduledAtLocal: task.scheduledAtLocal,
      })
    }

    return items
  }

  return {
    async collect(agent: Agent): Promise<WakeupItem[]> {
      await refreshSchedules()
      return collectFromState(agent)
    },
    snapshotSync(agent: Agent): WakeupItem[] {
      return collectFromState(agent)
    },
    onChange(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    dispose() {
      disposed = true
      offSubStart()
      offSubEnd()
      offAgentStatus()
      offAgentDisposed()
      offJobs?.()
      offSchedule()
      listeners.clear()
      runsByRunId.clear()
      runsByChildId.clear()
      activeSchedulesBySession.clear()
    },
  }
}
