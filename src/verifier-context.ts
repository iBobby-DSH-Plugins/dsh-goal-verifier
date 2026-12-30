/** Build the verifier's isolated, text-only view of a single goal. */
import type { ContentBlock, GoalView, SessionEvent } from './host-contract.js'
import type { GoalVerificationRecord } from './protocol.js'

export const VERIFIER_SYSTEM_PROMPT = __PROMPT_VERIFIER_SYSTEM__

type Reply = { kind: 'assistant_final' | 'work_summary'; text: string }
type Entry =
  | Reply
  | { kind: 'user'; text: string }
  | { kind: 'create' | 'edit'; revision: number; objective: string; maxRounds: number }
  | { kind: 'pause' | 'resume' | 'block'; revision: number }
  | { kind: 'verification'; iteration: number; revision: number; decision: 'complete' | 'continue' | 'blocked'; reason?: string }

function visibleText(content: readonly ContentBlock[]): string {
  return content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

function reviewsByTurn(goal: GoalView, records: readonly GoalVerificationRecord[]): Map<number, Entry[]> {
  const reviews = new Map<number, Entry[]>()
  const seen = new Set<string>()
  for (const record of records) {
    if (record.goalId !== goal.id || record.revision > goal.revision) continue
    const { outcome, iteration, revision, reason, turn } = record
    if (outcome !== 'complete' && outcome !== 'incomplete' && outcome !== 'blocked') continue
    if (record.id && seen.has(record.id)) continue
    if (record.id) seen.add(record.id)
    const entries = reviews.get(turn) ?? []
    entries.push({ kind: 'verification', iteration, revision,
      decision: outcome === 'incomplete' ? 'continue' : outcome, reason })
    reviews.set(turn, entries)
  }
  return reviews
}

/**
 * Read original events, not the compacted model surface. A tool-created goal
 * may follow the human request inside the same turn. Never cross a completed
 * turn to infer a request for an idle /goal command.
 */
function conversationFor(
  goal: GoalView,
  events: readonly SessionEvent[],
  records: readonly GoalVerificationRecord[],
): Entry[] {
  const start = events.findLastIndex(event => event.type === 'goal/change'
    && event.data.operation === 'create' && event.data.goal.id === goal.id)
  if (start < 0) throw new Error('Cannot verify a goal without its creation event.')
  // A cancelled request can finish streaming after clear + create. Its
  // assistant text belongs to the step that started before this objective.
  let previousStepOpen = false
  for (let i = start - 1; i >= 0; i--) {
    const type = events[i]?.type
    if (type === 'step/end' || type === 'turn/end' || type === 'turn/start') break
    if (type === 'step/start') {
      previousStepOpen = true
      break
    }
  }
  let first = start
  for (let i = start - 1; i >= 0; i--) {
    const previous = events[i]
    if (previous?.type === 'turn/end' || previous?.type === 'goal/change') break
    if (previous?.type === 'turn/start') {
      first = i + 1
      break
    }
  }
  const reviews = reviewsByTurn(goal, records)
  const summaries = new Map<number, string>()
  for (const record of records) {
    if (record.goalId !== goal.id || record.revision > goal.revision
      || record.outcome === 'cancelled' || record.outcome === 'failed') continue
    for (const { turn, text } of record.workSummaries ?? []) summaries.set(turn, text)
  }
  const entries: Entry[] = []
  // Equal text can be an intentional repeat. Only source identity denotes a duplicate.
  const seenMessages = new Set<string>()
  function duplicate(id: string | undefined): boolean {
    if (!id) return false
    if (seenMessages.has(id)) return true
    seenMessages.add(id)
    return false
  }
  let finalCandidate: Reply | undefined
  for (let i = first; i < events.length; i++) {
    const event = events[i]
    if (!event) continue
    switch (event.type) {
      case 'goal/change': {
        const change = event.data
        if (change.operation === 'clear' || change.goal.id !== goal.id) break
        const { revision, objective, maxGoalRounds } = change.goal
        if (change.operation === 'create' || change.operation === 'edit') {
          entries.push({ kind: change.operation, revision, objective, maxRounds: maxGoalRounds })
        } else if (change.operation === 'pause' || change.operation === 'resume' || change.operation === 'block') {
          entries.push({ kind: change.operation, revision })
        }
        break
      }
      case 'user/message': {
        if (event.data.source.kind !== 'user' || event.surfaceOp !== 'append') break
        if (duplicate(event.data.id)) break
        const text = visibleText(event.data.content)
        if (text.trim()) entries.push({ kind: 'user', text })
        break
      }
      case 'step/end':
      case 'turn/start':
        if (i > start) previousStepOpen = false
        break
      case 'assistant/message': {
        if (previousStepOpen || i < start || event.surfaceOp !== 'append') break
        if (duplicate(event.data.message.id)) break
        finalCandidate = undefined
        const { message, interrupted } = event.data
        const text = visibleText(message.content)
        if (!text.trim()) break
        if (!interrupted && !message.content.some(block => block.type === 'tool-call')) {
          finalCandidate = { kind: 'assistant_final', text }
        }
        break
      }
      case 'turn/end': {
        if (event.data.reason.kind === 'completed') {
          const text = summaries.get(event.data.turn)
          if (text) entries.push({ kind: 'work_summary', text })
          if (finalCandidate) entries.push(finalCandidate)
        }
        finalCandidate = undefined
        const prior = reviews.get(event.data.turn)
        if (prior) entries.push(...prior)
        break
      }
    }
  }
  return entries
}

/** End each immutable turn on a message boundary for Codex Responses.
 * Joining the parts always produces the same single JSON evidence record.
 */
export function verifierEvidenceParts(
  goal: GoalView,
  events?: readonly SessionEvent[],
  records: readonly GoalVerificationRecord[] = [],
  managed?: { todos: import('./plan-contract.js').PlanItem[]; pendingReview: string[] },
): string[] {
  const { id, revision, objective, phase, roundsStarted, maxGoalRounds, createdAt } = goal
  const now = Date.now()
  // Property order is part of the prompt cache key. Only append immutable
  // events to the prefix. Keep the entire live snapshot after that prefix.
  const snapshot = JSON.stringify({
    id, revision, objective, phase, round: roundsStarted, maxRounds: maxGoalRounds,
    todos: managed?.todos, pendingReview: managed?.pendingReview,
    currentTime: new Date(now).toISOString(),
    elapsedSeconds: Math.max(0, Math.floor((now - createdAt) / 1000)),
  })
  const parts: string[] = []
  let pending = '{"conversation":['
  const entries = events ? conversationFor(goal, events, records) : []
  for (const [index, entry] of entries.entries()) {
    pending += (index ? ',' : '') + JSON.stringify(entry)
    if (entry.kind === 'assistant_final') {
      parts.push(pending)
      pending = ''
    }
  }
  parts.push(pending + '],"goal":' + snapshot + '}')
  return parts
}

export function renderVerifierPrompt(
  goal: GoalView,
  events?: readonly SessionEvent[],
  records: readonly GoalVerificationRecord[] = [],
): string {
  return verifierEvidenceParts(goal, events, records).join('')
}
