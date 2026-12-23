import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { describe, it } from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as goalVerifier from '../lib/index.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function loadClientBundle() {
  let registration = null
  runInNewContext(readFileSync(join(root, 'lib/client.js'), 'utf8'), {
    window: { __ModuleLoader__: { load(value) { registration = value } } },
  })
  const req = createRequire(import.meta.url)
  return registration.factory(specifier => req(specifier))
}

function event(seq, type, data) {
  return { seq, time: 1000 + seq, type, data }
}

function goalChange(id, operation, revision, phase, roundsStarted, updatedAt) {
  if (operation === 'clear') {
    return {
      kind: 'goal/change',
      version: 1,
      operation: 'clear',
      cleared: { id, revision },
      clearedAt: updatedAt,
    }
  }
  return {
    kind: 'goal/change',
    version: 1,
    operation,
    goal: { id, revision, objective: 'Ship the goal panel', phase, maxGoalRounds: 6 },
    roundsStarted,
    createdAt: 1000,
    updatedAt,
  }
}

function goalMessage(goalId, round, revision = 1) {
  return { source: { kind: 'goal', goalId, revision, round } }
}

describe('Goal Session Panel projection and view', () => {
  it('attributes step requests to goal rounds across turns and resets for a new goal', () => {
    const definition = goalVerifier.goalRoundRequestsProjectionDefinition
    assert.equal(definition.key, 'goalRoundRequests')
    assert.equal(definition.stateVersion, 1)
    assert.equal(definition.wire.summary, false)

    let seq = 0
    let state = definition.init({}, 0)
    const apply = (type, data) => {
      state = definition.apply(state, event(seq++, type, data))
      return state
    }

    apply('goal/change', goalChange('g1', 'create', 1, 'active', 0, 1000))
    assert.deepEqual(state.view, { goalId: 'g1', rounds: [] })
    const emptyView = state.view

    // The goal round message is admitted after its first step/start; that request belongs to the new round.
    apply('step/start', { turn: 1, step: 1 })
    assert.equal(state.view, emptyView, 'a step before any goal round must not change the client view')
    apply('user/message', goalMessage('g1', 1))
    assert.deepEqual(state.view.rounds, [{ round: 1, requests: 1 }])

    const beforeUnrelated = state
    assert.equal(apply('assistant/message', { turn: 1, step: 1 }), beforeUnrelated)
    apply('step/end', { turn: 1, step: 1 })
    apply('step/start', { turn: 1, step: 2 })
    apply('step/end', { turn: 1, step: 2 })
    assert.deepEqual(state.view.rounds, [{ round: 1, requests: 2 }])

    // Human work in a later turn must not be charged to the previous goal round.
    apply('turn/end', { turn: 1, reason: { kind: 'completed' } })
    apply('turn/start', { turn: 2 })
    apply('step/start', { turn: 2, step: 1 })
    apply('step/end', { turn: 2, step: 1 })
    apply('turn/end', { turn: 2, reason: { kind: 'completed' } })
    assert.deepEqual(state.view.rounds, [{ round: 1, requests: 2 }])

    apply('turn/start', { turn: 3 })
    apply('step/start', { turn: 3, step: 1 })
    apply('user/message', goalMessage('g1', 2))
    assert.deepEqual(state.view.rounds, [{ round: 1, requests: 2 }, { round: 2, requests: 1 }])
    apply('step/end', { turn: 3, step: 1 })
    apply('step/start', { turn: 3, step: 2 })
    apply('step/end', { turn: 3, step: 2 })
    assert.deepEqual(state.view.rounds, [{ round: 1, requests: 2 }, { round: 2, requests: 2 }])

    // Editing/completing the same goal keeps the accumulated rounds and reuses the same view reference.
    const beforeEdit = state.view
    apply('goal/change', goalChange('g1', 'edit', 2, 'active', 2, 5000))
    assert.equal(state.view, beforeEdit)
    apply('goal/change', goalChange('g1', 'complete', 3, 'complete', 2, 9000))
    assert.equal(state.view, beforeEdit)

    // A fresh goal resets the chart; a clear removes the goal payload entirely.
    apply('goal/change', goalChange('g2', 'create', 1, 'active', 0, 10000))
    assert.deepEqual(state.view, { goalId: 'g2', rounds: [] })
    apply('goal/change', goalChange('g2', 'clear', 2, 'active', 0, 11000))
    assert.deepEqual(state.view, { goalId: null, rounds: [] })

    // Persisted checkpoint state and wire output both satisfy their schemas.
    assert.equal(definition.stateSchema.safeParse(state).success, true)
    assert.equal(definition.wire.viewSchema.safeParse(state.view).success, true)
  })

  it('moves an in-flight step to a newly admitted goal round instead of double counting it', () => {
    const definition = goalVerifier.goalRoundRequestsProjectionDefinition
    let seq = 0
    let state = definition.init({}, 0)
    const apply = (type, data) => {
      state = definition.apply(state, event(seq++, type, data))
    }

    apply('goal/change', goalChange('g1', 'create', 1, 'active', 0, 1000))
    apply('turn/start', { turn: 1 })
    apply('step/start', { turn: 1, step: 1 })
    apply('user/message', goalMessage('g1', 1))
    apply('step/end', { turn: 1, step: 1 })
    apply('step/start', { turn: 1, step: 2 })
    assert.deepEqual(state.view.rounds, [{ round: 1, requests: 2 }])
    apply('user/message', goalMessage('g1', 2))
    assert.deepEqual(state.view.rounds, [{ round: 1, requests: 1 }, { round: 2, requests: 1 }])
  })

  it('formats goal duration, renders the metrics and chart, and freezes completed goals at completion', () => {
    const client = loadClientBundle()
    assert.equal(client.formatGoalDuration(0), '<1s')
    assert.equal(client.formatGoalDuration(999), '<1s')
    assert.equal(client.formatGoalDuration(42_000), '42s')
    assert.equal(client.formatGoalDuration(125_000), '2m 5s')
    assert.equal(client.formatGoalDuration(3_725_000), '1h 2m')

    const goal = {
      id: 'g1',
      phase: 'active',
      createdAt: 1_000,
      updatedAt: 1_000,
      roundsStarted: 3,
      maxGoalRounds: 8,
    }
    const rounds = [
      { round: 1, requests: 3 },
      { round: 2, requests: 5 },
      { round: 3, requests: 2 },
    ]
    const html = renderToStaticMarkup(React.createElement(client.GoalStatusPanelView, {
      labels: client.LABELS_ZH,
      goal,
      rounds,
      now: 66_000,
    }))
    assert.match(html, /data-goal-verifier-panel/)
    assert.match(html, />持续时间</)
    assert.match(html, />1m 5s</)
    assert.match(html, />轮数</)
    assert.match(html, />3<span[^>]*> \/ 8<\/span>/)
    assert.match(html, />每轮请求数</)
    assert.match(html, />最高 5 次</)
    assert.match(html, /dgv-goal-chart-line/)
    assert.match(html, /每轮请求数折线图：共 3 轮，单轮最多 5 次请求/)
    assert.match(html, /第 3 轮：2 次请求/)

    const geometry = client.buildGoalRequestsChart(rounds)
    assert.equal(geometry.maxRequests, 5)
    assert.equal(geometry.points.length, 3)
    assert.ok(geometry.linePath.startsWith('M'))
    assert.ok(geometry.areaPath.endsWith('Z'))
    assert.deepEqual(Array.from(geometry.xTicks, tick => tick.round), [1, 2, 3])
    assert.ok(geometry.points.every(point => point.y >= 10 && point.y <= geometry.baseline))

    const emptyHtml = renderToStaticMarkup(React.createElement(client.GoalStatusPanelView, {
      labels: client.LABELS_ZH,
      goal: { ...goal, roundsStarted: 0 },
      rounds: [],
      now: 66_000,
    }))
    assert.match(emptyHtml, />暂无轮次数据</)
    assert.doesNotMatch(emptyHtml, /dgv-goal-chart-line/)

    const completedHtml = renderToStaticMarkup(React.createElement(client.GoalStatusPanelView, {
      labels: client.LABELS_EN,
      goal: { ...goal, phase: 'complete', updatedAt: 43_000 },
      rounds,
      now: 999_000,
    }))
    assert.match(completedHtml, />Duration</)
    assert.match(completedHtml, />42s</)
    assert.match(completedHtml, />Requests per round</)
    assert.match(completedHtml, />Max 5</)
  })

  it('normalizes the goal projection and rejects incomplete projection payloads', () => {
    const client = loadClientBundle()
    assert.equal(client.normalizeGoalProjection(undefined), null)
    assert.equal(client.normalizeGoalProjection({ goal: null }), null)
    const normalized = client.normalizeGoalProjection({
      goal: { id: 'g1', phase: 'active', createdAt: 10, updatedAt: 20, roundsStarted: 2, maxGoalRounds: 5 },
    })
    assert.deepEqual({ ...normalized }, {
      id: 'g1',
      phase: 'active',
      createdAt: 10,
      updatedAt: 20,
      roundsStarted: 2,
      maxGoalRounds: 5,
    })
    assert.equal(client.normalizeGoalProjection({ goal: { id: 'g1', phase: 'active' } }), null)
  })
})
