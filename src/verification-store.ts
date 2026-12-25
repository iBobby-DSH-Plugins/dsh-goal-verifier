/**
 * Atomic per-session JSON persistence for post-turn goal verification records.
 *
 * State directory: $DSH_HOME/plugin/data/goal-verifier/verifications/
 * File shape: { version: 1, sessionId: string, records: GoalVerificationRecord[] }
 *
 * Keeps in-memory timeline state synchronized with disk so both live sessions
 * and reopened historical sessions display ZCode-style post-turn verification
 * dividers without mutating DSH's session log format.
 * @module dsh-goal-verifier/verification-store
 */

import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dshHome } from './model-config-store.js'
import type { GoalVerificationOutcome, GoalVerificationRecord } from './protocol.js'

const STORE_VERSION = 1
const RECENT_RECORDS = 200
const MAX_TEXT_CHARS = 4000
const MAX_CACHED_SESSIONS = 128

const VALID_OUTCOMES = new Set<GoalVerificationOutcome>([
  'running',
  'complete',
  'incomplete',
  'blocked',
  'cancelled',
  'failed',
])

export interface StoredSessionVerifications {
  readonly version: typeof STORE_VERSION
  readonly sessionId: string
  readonly records: readonly GoalVerificationRecord[]
}

/** Absolute directory storing per-session goal verification timelines. */
export function verificationStoreDir(home = dshHome()): string {
  return join(home, 'plugin', 'data', 'goal-verifier', 'verifications')
}

/**
 * Deterministic, path-traversal-proof filename for one session id.
 * Includes a short SHA-256 suffix so case-insensitive filesystems never collide
 * distinct session ids.
 */
export function verificationStoreFilePath(sessionId: string, home = dshHome()): string {
  return join(verificationStoreDir(home), sessionFileStem(sessionId) + '.json')
}

export function sessionFileStem(sessionId: string): string {
  const safePrefix = sessionId
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[._-]+/, '')
    .slice(0, 64) || 'session'
  const hash = createHash('sha256').update(sessionId).digest('hex').slice(0, 12)
  return `${safePrefix}-${hash}`
}

/** The current goal may span more turns than the UI history window. */
function retainTimeline(records: GoalVerificationRecord[]): GoalVerificationRecord[] {
  if (records.length <= RECENT_RECORDS) return records
  const latest = records.at(-1)?.goalId
  return records.filter((record, index) => record.goalId === latest || index >= records.length - RECENT_RECORDS)
}

function clampText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  return trimmed.length > MAX_TEXT_CHARS ? trimmed.slice(0, MAX_TEXT_CHARS - 1) + '…' : trimmed
}

function sanitizeRecord(raw: unknown, normalizeRunning: boolean): GoalVerificationRecord | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' ? r.id.trim() : ''
  const goalId = typeof r.goalId === 'string' ? r.goalId.trim() : ''
  const revision = typeof r.revision === 'number' && Number.isSafeInteger(r.revision) && r.revision >= 0 ? r.revision : -1
  const iteration = typeof r.iteration === 'number' && Number.isSafeInteger(r.iteration) && r.iteration >= 1 ? r.iteration : -1
  const turn = typeof r.turn === 'number' && Number.isSafeInteger(r.turn) && r.turn >= 0 ? r.turn : -1
  const startedAt = typeof r.startedAt === 'number' && Number.isSafeInteger(r.startedAt) && r.startedAt >= 0 ? r.startedAt : -1
  const rawOutcome = r.outcome
  if (!id || !goalId || revision < 0 || iteration < 1 || turn < 0 || startedAt < 0) return undefined
  if (typeof rawOutcome !== 'string' || !VALID_OUTCOMES.has(rawOutcome as GoalVerificationOutcome)) return undefined

  const outcome: GoalVerificationOutcome = normalizeRunning && rawOutcome === 'running'
    ? 'cancelled'
    : (rawOutcome as GoalVerificationOutcome)

  const provider = clampText(r.provider)
  const model = clampText(r.model)
  const reasoningEffort = clampText(r.reasoningEffort)
  const reason = typeof r.reason === 'string' ? r.reason.trim() : undefined
  const continuationPrompt = outcome === 'incomplete' && typeof r.continuationPrompt === 'string'
    ? r.continuationPrompt.trim() : undefined
  const nextAction = outcome === 'incomplete' && typeof r.nextAction === 'string' ? r.nextAction.trim() : undefined
  const rows = r.handoffRows as GoalVerificationRecord['handoffRows']
  const handoffRows = continuationPrompt && rows && Number.isSafeInteger(rows.checkpoint)
    && Number.isSafeInteger(rows.trigger) && rows.checkpoint >= 0 && rows.trigger > rows.checkpoint
    ? { checkpoint: rows.checkpoint, trigger: rows.trigger } : undefined
  const workSummaries = Array.isArray(r.workSummaries) ? r.workSummaries.flatMap(item =>
    item && Number.isSafeInteger(item.turn) && item.turn > 0 && item.turn <= turn
      && typeof item.text === 'string' && item.text.trim()
      ? [{
          turn: Number(item.turn), text: String(item.text).trim(),
          ...Number.isSafeInteger(item.inputTokens) && item.inputTokens >= 0
            && Number.isSafeInteger(item.outputTokens) && item.outputTokens >= 0
            ? { inputTokens: item.inputTokens, outputTokens: item.outputTokens } : {},
          ...Number.isSafeInteger(item.items) && item.items >= 0 ? { items: item.items } : {},
          ...Number.isSafeInteger(item.tokens) && item.tokens >= 0 ? { tokens: item.tokens } : {},
        }] : []) : []
  const rawFinished = r.finishedAt
  const finishedAt = outcome === 'running'
    ? undefined
    : typeof rawFinished === 'number' && Number.isSafeInteger(rawFinished) && rawFinished >= startedAt
      ? rawFinished
      : startedAt

  return {
    id,
    goalId,
    revision,
    iteration,
    turn,
    outcome,
    ...provider ? { provider } : {},
    ...model ? { model } : {},
    ...reasoningEffort ? { reasoningEffort } : {},
    ...reason ? { reason } : {},
    ...handoffRows ? { handoffRows } : {},
    ...workSummaries.length ? { workSummaries } : {},
    ...continuationPrompt ? { continuationPrompt } : {},
    ...nextAction ? { nextAction } : {},
    startedAt,
    ...finishedAt !== undefined ? { finishedAt } : {},
  }
}

/** Parse and validate one stored verification file payload, normalizing crash-interrupted 'running' rows to 'cancelled'. */
export function parseStoredVerifications(raw: unknown): StoredSessionVerifications | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  if (obj.version !== STORE_VERSION) return undefined
  const sessionId = typeof obj.sessionId === 'string' ? obj.sessionId.trim() : ''
  if (sessionId.length === 0 || !Array.isArray(obj.records)) return undefined
  const seen = new Set<string>()
  const records: GoalVerificationRecord[] = []
  for (const item of obj.records) {
    const parsed = sanitizeRecord(item, true)
    if (parsed === undefined || seen.has(parsed.id)) continue
    seen.add(parsed.id)
    records.push(parsed)
  }
  return { version: STORE_VERSION, sessionId, records: retainTimeline(records) }
}

/** Synchronously load persisted verification records for one session (empty list when missing/malformed). */
export function readSessionVerificationsSync(
  sessionId: string,
  home = dshHome(),
  warn?: (message: string) => void,
): GoalVerificationRecord[] {
  const target = verificationStoreFilePath(sessionId, home)
  try {
    const text = readFileSync(target, 'utf8')
    const parsed = parseStoredVerifications(JSON.parse(text))
    if (parsed === undefined) {
      warn?.(`goal-verifier: ignoring malformed verification timeline at ${target}`)
      return []
    }
    return [...parsed.records]
  } catch (error: unknown) {
    const code = (error as { code?: unknown } | null)?.code
    if (code !== 'ENOENT') {
      const detail = error instanceof Error ? error.message : String(error)
      warn?.(`goal-verifier: failed to read ${target}: ${detail}`)
    }
    return []
  }
}

/** Atomically write one session's verification timeline to disk. */
export async function writeSessionVerifications(
  sessionId: string,
  records: readonly GoalVerificationRecord[],
  home = dshHome(),
): Promise<void> {
  const sanitized: GoalVerificationRecord[] = []
  for (const item of records) {
    const parsed = sanitizeRecord(item, false)
    if (parsed !== undefined) sanitized.push(parsed)
  }
  const payload: StoredSessionVerifications = {
    version: STORE_VERSION,
    sessionId,
    records: retainTimeline(sanitized),
  }
  const target = verificationStoreFilePath(sessionId, home)
  const dir = dirname(target)
  await mkdir(dir, { recursive: true })
  const tmp = join(dir, `.verifications.${process.pid}.${randomBytes(6).toString('hex')}.tmp`)
  await writeFile(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8')
  await rename(tmp, target)
}

export interface VerificationTimelineStore {
  /** Read ordered verification records for one session (hydrating lazily from disk). */
  list(sessionId: string): readonly GoalVerificationRecord[]
  /** Next 1-based verification iteration number for (sessionId, goalId). */
  nextIteration(sessionId: string, goalId: string): number
  /** Insert or update one record in place by id; persists settled states asynchronously. */
  upsert(sessionId: string, record: GoalVerificationRecord, persist?: boolean): readonly GoalVerificationRecord[]
  /** Wait for pending disk writes to settle (useful for graceful teardown & tests). */
  flush(sessionId?: string): Promise<void>
}

export function createVerificationStore(options?: {
  readonly home?: string
  readonly warn?: (message: string) => void
}): VerificationTimelineStore {
  const cache = new Map<string, GoalVerificationRecord[]>()
  const writeChains = new Map<string, Promise<void>>()
  const resolveHome = (): string => options?.home ?? dshHome()

  function ensureLoaded(sessionId: string): GoalVerificationRecord[] {
    const existing = cache.get(sessionId)
    if (existing !== undefined) {
      // Touch for simple LRU ordering.
      cache.delete(sessionId)
      cache.set(sessionId, existing)
      return existing
    }
    const loaded = readSessionVerificationsSync(sessionId, resolveHome(), options?.warn)
    if (cache.size >= MAX_CACHED_SESSIONS) {
      const oldestKey = cache.keys().next().value
      if (oldestKey !== undefined && !writeChains.has(oldestKey)) {
        cache.delete(oldestKey)
      }
    }
    cache.set(sessionId, loaded)
    return loaded
  }

  function schedulePersist(sessionId: string, snapshot: readonly GoalVerificationRecord[]): void {
    const settledOnly = snapshot.filter(r => r.outcome !== 'running')
    const home = resolveHome()
    const prev = writeChains.get(sessionId) ?? Promise.resolve()
    const next = prev.then(async () => {
      try {
        await writeSessionVerifications(sessionId, settledOnly, home)
      } catch (error: unknown) {
        const detail = error instanceof Error ? error.message : String(error)
        options?.warn?.(`goal-verifier: failed to persist verification timeline for "${sessionId}": ${detail}`)
      }
    })
    const tracked = next.finally(() => {
      if (writeChains.get(sessionId) === tracked) writeChains.delete(sessionId)
    })
    writeChains.set(sessionId, tracked)
  }

  return {
    list(sessionId: string): readonly GoalVerificationRecord[] {
      if (!sessionId) return []
      return [...ensureLoaded(sessionId)]
    },

    nextIteration(sessionId: string, goalId: string): number {
      const records = ensureLoaded(sessionId)
      let max = 0
      for (const record of records) {
        if (record.goalId === goalId && record.iteration > max) max = record.iteration
      }
      return max + 1
    },

    upsert(sessionId: string, record: GoalVerificationRecord, persist = true): readonly GoalVerificationRecord[] {
      const cleaned = sanitizeRecord(record, false) ?? record
      const current = ensureLoaded(sessionId)
      const idx = current.findIndex(item => item.id === cleaned.id)
      let nextList: GoalVerificationRecord[]
      if (idx >= 0) {
        nextList = [...current.slice(0, idx), cleaned, ...current.slice(idx + 1)]
      } else {
        nextList = retainTimeline([...current, cleaned])
      }
      cache.set(sessionId, nextList)
      if (persist && cleaned.outcome !== 'running') {
        schedulePersist(sessionId, nextList)
      }
      return [...nextList]
    },

    async flush(sessionId?: string): Promise<void> {
      if (sessionId !== undefined) {
        await (writeChains.get(sessionId) ?? Promise.resolve())
        return
      }
      await Promise.all([...writeChains.values()])
    },
  }
}
