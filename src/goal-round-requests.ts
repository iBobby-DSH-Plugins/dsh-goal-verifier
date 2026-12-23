/**
 * Per-goal-round model request counts folded from committed Session events.
 * One `step/start` is one model request (one step of a turn, including any
 * tool loops it drives). Goal rounds begin when the goal-sourced user message
 * is admitted inside that step, so the request that admitted it is assigned
 * to the new round rather than to the previous one.
 * @module dsh-goal-verifier/goal-round-requests
 */

import { z } from 'zod'
import type { GoalChangeMeta, GoalMessageSource } from '@deepseek-ai/dsh-goal'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { GoalRoundRequestPoint, GoalRoundRequestsProjection } from './protocol.js'

/** One open step; `countedRound` is set once this request has been counted. */
interface OpenGoalRequestStep {
  readonly turn: number
  readonly step: number
  readonly countedRound: number | null
}

/** Persisted fold state, including its reference-stable client view. */
export interface GoalRoundRequestsState {
  readonly view: GoalRoundRequestsProjection
  readonly activeRound: number
  readonly openStep: OpenGoalRequestStep | null
}

const requestPointSchema = z.object({
  round: z.number().int().positive(),
  requests: z.number().int().nonnegative(),
}).strict()

/** Client-visible per-round request counts. */
export const goalRoundRequestsViewSchema = z.object({
  goalId: z.string().min(1).nullable(),
  rounds: z.array(requestPointSchema).readonly(),
}).strict()

/** Persisted state schema; bump `stateVersion` when this or fold semantics change. */
export const goalRoundRequestsStateSchema = z.object({
  view: goalRoundRequestsViewSchema,
  activeRound: z.number().int().nonnegative(),
  openStep: z.object({
    turn: z.number().int().positive(),
    step: z.number().int().positive(),
    countedRound: z.number().int().nonnegative().nullable(),
  }).strict().nullable(),
}).strict()

const NO_ROUNDS: readonly GoalRoundRequestPoint[] = []
const INITIAL_VIEW: GoalRoundRequestsProjection = { goalId: null, rounds: NO_ROUNDS }

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function sameRounds(left: readonly GoalRoundRequestPoint[], right: readonly GoalRoundRequestPoint[]): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]
    const b = right[index]
    if (a === undefined || b === undefined || a.round !== b.round || a.requests !== b.requests) return false
  }
  return true
}

/** Reuse the previous view reference whenever visible content is unchanged. */
function viewFor(
  previous: GoalRoundRequestsProjection,
  goalId: string | null,
  rounds: readonly GoalRoundRequestPoint[],
): GoalRoundRequestsProjection {
  if (previous.goalId === goalId && sameRounds(previous.rounds, rounds)) return previous
  return { goalId, rounds: rounds.map(point => ({ round: point.round, requests: point.requests })) }
}

function withVisible(
  state: GoalRoundRequestsState,
  goalId: string | null,
  rounds: readonly GoalRoundRequestPoint[],
  activeRound = state.activeRound,
  openStep = state.openStep,
): GoalRoundRequestsState {
  const view = viewFor(state.view, goalId, rounds)
  if (view === state.view && activeRound === state.activeRound && openStep === state.openStep) return state
  return { view, activeRound, openStep }
}

function ensureRounds(rounds: readonly GoalRoundRequestPoint[], count: number): readonly GoalRoundRequestPoint[] {
  if (count <= rounds.length) return rounds
  const next = rounds.slice()
  for (let round = rounds.length + 1; round <= count; round += 1) {
    next.push({ round, requests: 0 })
  }
  return next
}

function changeRoundRequests(
  rounds: readonly GoalRoundRequestPoint[],
  round: number,
  delta: 1 | -1,
): readonly GoalRoundRequestPoint[] {
  if (!isPositiveInteger(round)) return rounds
  const base = delta > 0 ? ensureRounds(rounds, round) : rounds
  const current = base[round - 1]
  if (current === undefined) return rounds
  const requests = current.requests + delta
  if (requests < 0) return base
  const next = base.slice()
  next[round - 1] = { round: current.round, requests }
  return next
}

function resetRound(state: GoalRoundRequestsState): GoalRoundRequestsState {
  if (state.activeRound === 0 && state.openStep === null) return state
  return { ...state, activeRound: 0, openStep: null }
}

function applyStepStart(state: GoalRoundRequestsState, turn: number, step: number): GoalRoundRequestsState {
  if (!isPositiveInteger(turn) || !isPositiveInteger(step) || state.view.goalId === null) return state
  if (state.activeRound > 0) {
    const rounds = changeRoundRequests(state.view.rounds, state.activeRound, 1)
    return withVisible(state, state.view.goalId, rounds, state.activeRound, {
      turn,
      step,
      countedRound: state.activeRound,
    })
  }
  return withVisible(state, state.view.goalId, state.view.rounds, 0, {
    turn,
    step,
    countedRound: null,
  })
}

function applyStepEnd(state: GoalRoundRequestsState, turn: number, step: number): GoalRoundRequestsState {
  const open = state.openStep
  if (open === null || open.turn !== turn || open.step !== step) return state
  return { ...state, openStep: null }
}

function applyGoalRound(state: GoalRoundRequestsState, source: GoalMessageSource): GoalRoundRequestsState {
  if (state.view.goalId === null || source.goalId !== state.view.goalId) return state
  const round = source.round
  if (!isPositiveInteger(round)) return state
  let rounds = ensureRounds(state.view.rounds, round)
  let openStep = state.openStep
  if (openStep !== null) {
    if (openStep.countedRound === null) {
      rounds = changeRoundRequests(rounds, round, 1)
    } else if (openStep.countedRound !== round) {
      rounds = changeRoundRequests(rounds, openStep.countedRound, -1)
      rounds = changeRoundRequests(rounds, round, 1)
    }
    openStep = { ...openStep, countedRound: round }
  }
  return withVisible(state, state.view.goalId, rounds, round, openStep)
}

function applyGoalChange(state: GoalRoundRequestsState, change: GoalChangeMeta | undefined): GoalRoundRequestsState {
  if (change === undefined) return state
  if (change.operation === 'clear') {
    if (state.view.goalId === null && state.activeRound === 0 && state.openStep === null && state.view.rounds.length === 0) {
      return state
    }
    return { view: INITIAL_VIEW, activeRound: 0, openStep: null }
  }
  const goalId = typeof change.goal?.id === 'string' && change.goal.id.length > 0 ? change.goal.id : null
  if (goalId === null) return state
  const roundsStarted = isNonNegativeInteger(change.roundsStarted) ? change.roundsStarted : 0
  if (goalId !== state.view.goalId) {
    return withVisible(state, goalId, ensureRounds(NO_ROUNDS, roundsStarted), 0, null)
  }
  return withVisible(state, goalId, ensureRounds(state.view.rounds, roundsStarted))
}

/** Pure fold over committed Session events. Unrelated events keep the same state reference. */
export function applyGoalRoundRequests(state: GoalRoundRequestsState, event: SessionEvent): GoalRoundRequestsState {
  switch (event.type) {
    case 'goal/change':
      return applyGoalChange(state, event.data as GoalChangeMeta)
    case 'turn/start':
    case 'turn/end':
      return resetRound(state)
    case 'step/start':
      return applyStepStart(state, event.data.turn, event.data.step)
    case 'step/end':
      return applyStepEnd(state, event.data.turn, event.data.step)
    case 'user/message': {
      const source = event.data.source
      return source.kind === 'goal' ? applyGoalRound(state, source) : state
    }
    default:
      return state
  }
}

/** Session projection unit serving per-goal-round model request counts to the Web client. */
export const goalRoundRequestsProjectionDefinition = {
  key: 'goalRoundRequests',
  stateVersion: 1,
  stateSchema: goalRoundRequestsStateSchema,
  init: (): GoalRoundRequestsState => ({ view: INITIAL_VIEW, activeRound: 0, openStep: null }),
  apply: applyGoalRoundRequests,
  wire: {
    viewSchema: goalRoundRequestsViewSchema,
    view: (state: GoalRoundRequestsState) => state.view,
    summary: false,
  },
} satisfies ProjectionDefinition<'goalRoundRequests', GoalRoundRequestsState>
