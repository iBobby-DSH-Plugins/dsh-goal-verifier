import { recoverHandoffs } from '../lib/goal-compaction.js'
import { provideOwnerRoutes } from './web-fixture.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import GoalService from '@deepseek-ai/dsh-goal'
import LlmRuntime, { createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as nativeRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolsService from '@deepseek-ai/dsh-tools'
import * as goalVerifier from '../lib/index.js'

class ScriptedAdapter extends LlmAdapter {
  constructor(handler) {
    super()
    this.handler = handler
    this.requests = []
  }
  async *stream(options) {
    if (options.purpose === 'compaction') {
      yield { type: 'usage', usage: { inputTokens: 70, cacheReadTokens: 200, cacheWriteTokens: 30, outputTokens: 11 } }
      yield* textChunks('summary')
      return
    }
    if (options.purpose === 'goal-adjustment') { yield* textChunks('{"decision":"unchanged","objective":""}'); return }
    this.requests.push(options)
    const result = await this.handler(options, this.requests.length)
    if (result === 'hang') {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      await new Promise((_resolve, reject) => {
        if (options.signal?.aborted) { reject(new Error('aborted')); return }
        options.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
      return
    }
    if (result instanceof Error) throw result
    for (const chunk of result) yield chunk
  }
}

function textChunks(text) {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

async function waitFor(predicate, timeoutMs = 4000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const value = await predicate()
    if (value) return value
    await new Promise(r => setTimeout(r, 15))
  }
  throw new Error('waitFor timed out')
}

const tempDirs = []
const contexts = []
const originalDshHome = process.env.DSH_HOME

function createTempHome() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-gv-timeline-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.allSettled(contexts.splice(0).map(c => c.fiber.dispose()))
  if (originalDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalDshHome
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function createTimelineHarness(adapterHandler, home) {
  process.env.DSH_HOME = home
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionData)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolsService)
  await ctx.plugin(nativeRegistry)
  await ctx.plugin(GoalService)
  await ctx.plugin(AgentLoop, {})
  ctx.on('session/flush', () => {})

  const adapter = new ScriptedAdapter(adapterHandler)
  ctx.llm.registerAdapter(['mock'], adapter)

  const routes = provideOwnerRoutes(ctx)

  await ctx.plugin(goalVerifier)
  return { ctx, adapter, routes }
}

async function callStatus(routes, sessionId, path = 'status', query = '', expected = 200) {
  const route = routes.get('/api/goal-verifier/' + path)
  let code = 0
  let body = ''
  await route.handler(
    {
      url: `/api/goal-verifier/${path}?session=${encodeURIComponent(sessionId)}${query}`,
      socket: { remoteAddress: '127.0.0.1' },
      headers: { host: '127.0.0.1:61807' },
    },
    {
      writeHead(c) { code = c },
      end(chunk) { body = String(chunk ?? '') },
    },
  )
  assert.equal(code, expected)
  return JSON.parse(body)
}

describe('verification-store persistence', () => {
  it('persists settled records atomically, prevents path traversal, and normalizes crash-interrupted running rows', async () => {
    const home = createTempHome()
    const pathA = goalVerifier.verificationStoreFilePath('../escape/sessionA', home)
    const pathB = goalVerifier.verificationStoreFilePath('../escape/sessiona', home)
    assert.ok(pathA.startsWith(goalVerifier.verificationStoreDir(home)))
    assert.notEqual(pathA, pathB, 'case-differing session ids must not collide')

    const store = goalVerifier.createVerificationStore({ home })
    assert.deepEqual(store.list('sess-store-1'), [])
    assert.equal(store.nextIteration('sess-store-1', 'goal-1'), 1)

    // Running record is held in memory but not persisted as running.
    store.upsert('sess-store-1', {
      id: 'goal-1:iter:1',
      goalId: 'goal-1',
      revision: 1,
      iteration: 1,
      turn: 1,
      outcome: 'running',
      provider: 'mock',
      model: 'mock-m',
      startedAt: 1000,
    }, false)
    assert.equal(store.list('sess-store-1').length, 1)
    assert.equal(store.list('sess-store-1')[0].outcome, 'running')
    assert.equal(store.nextIteration('sess-store-1', 'goal-1'), 2)
    assert.equal(store.nextIteration('sess-store-1', 'goal-2'), 1)

    // Settling updates in-place and persists.
    store.upsert('sess-store-1', {
      id: 'goal-1:iter:1',
      goalId: 'goal-1',
      revision: 1,
      iteration: 1,
      turn: 1,
      outcome: 'complete',
      provider: 'mock',
      model: 'mock-m',
      reason: 'All tests passed.',
      startedAt: 1000,
      finishedAt: 3500,
    }, true)
    await store.flush('sess-store-1')

    // Cold reload in a fresh store instance reads the settled record back.
    const reloaded = goalVerifier.createVerificationStore({ home })
    const records = reloaded.list('sess-store-1')
    assert.equal(records.length, 1)
    assert.equal(records[0].outcome, 'complete')
    assert.equal(records[0].reason, 'All tests passed.')
    assert.equal(records[0].finishedAt, 3500)

    // Simulate a legacy/crash-interrupted 'running' row on disk -> normalized to 'cancelled'.
    const crashPath = goalVerifier.verificationStoreFilePath('sess-crash', home)
    mkdirSync(dirname(crashPath), { recursive: true })
    writeFileSync(crashPath, JSON.stringify({
      version: 1,
      sessionId: 'sess-crash',
      records: [{
        id: 'g-crash:iter:1',
        goalId: 'g-crash',
        revision: 1,
        iteration: 1,
        turn: 2,
        outcome: 'running',
        startedAt: 5000,
      }],
    }), 'utf8')
    const crashLoaded = reloaded.list('sess-crash')
    assert.equal(crashLoaded.length, 1)
    assert.equal(crashLoaded[0].outcome, 'cancelled')
  })
})

it('retains every review of a long current goal across a cold reload', async () => {
  const home = createTempHome()
  const store = goalVerifier.createVerificationStore({ home })
  const reason = '检查'.repeat(2100)
  for (let iteration = 1; iteration <= 210; iteration++) {
    store.upsert('long-session', {
      id: 'check-' + iteration, goalId: 'long-task', revision: 1, iteration, turn: iteration,
      outcome: 'incomplete', reason: iteration === 1 ? reason : 'pending', nextAction: 'verify',
      startedAt: iteration, finishedAt: iteration,
    }, iteration === 210)
  }
  await store.flush()
  const records = goalVerifier.createVerificationStore({ home }).list('long-session')
  assert.equal(records.length, 210)
  assert.equal(records[0].reason, reason)
})

describe('in-conversation verification timeline lifecycle', () => {
  it('streams live running -> incomplete -> complete anchored by turn and restores on cold session reopen', async () => {
    const home = createTempHome()
    let releaseFirstVerify
    const firstVerifyGate = new Promise(resolve => { releaseFirstVerify = resolve })

    const { ctx, routes } = await createTimelineHarness(async (options) => {
      if (options.purpose === 'goal-verifier') {
        const roundText = options.messages.at(-1)?.content?.[0]?.text ?? ''
        if (JSON.parse(roundText).goal.round === 1) {
          await firstVerifyGate
          return textChunks(JSON.stringify({
            decision: 'continue',
            reason: 'Only step 1 finished.',
            continuationPrompt: 'Finish step 2 and verify.',
          }))
        }
        return textChunks(JSON.stringify({
          decision: 'complete',
          reason: 'Step 1 and step 2 verified.',
          continuationPrompt: '',
        }))
      }
      return textChunks('Done with current turn.')
    }, home)

    const sessionId = 'session-timeline-e2e'
    const agent = await ctx.agentLoop.create(sessionId, { provider: 'mock', model: 'mock-m' })

    // Subscribe to SSE stream BEFORE goal starts so we observe every live transition.
    const eventsRoute = routes.get('/api/goal-verifier/events')
    const req = Object.assign(new EventEmitter(), {
      url: `/api/goal-verifier/events?session=${sessionId}`,
      socket: { remoteAddress: '127.0.0.1' },
      headers: { host: '127.0.0.1:61807' },
    })
    const sseSnapshots = []
    const res = {
      writableEnded: false,
      writeHead() {},
      flushHeaders() {},
      write(chunk) {
        if (typeof chunk === 'string' && chunk.startsWith('data: ')) {
          sseSnapshots.push(JSON.parse(chunk.slice(6).trim()))
        }
      },
      end() { this.writableEnded = true },
    }
    await eventsRoute.handler(req, res)

    ctx.goals.create(agent, { objective: 'Complete step 1 and step 2' })

    // Wait until iteration 1 enters live 'running' state anchored to Turn 1.
    await waitFor(() =>
      sseSnapshots.some(s =>
        s.phase === 'verifying'
        && s.verifications.some(v => v.iteration === 1 && v.turn === 1 && v.outcome === 'running'),
      ),
    )

    const midStatus = await callStatus(routes, sessionId)
    assert.equal(midStatus.phase, 'verifying')
    assert.equal(midStatus.verifications.length, 1)
    assert.equal(midStatus.verifications[0].outcome, 'running')
    assert.equal(midStatus.verifications[0].turn, 1)
    assert.equal(midStatus.verifications[0].provider, 'mock')
    assert.equal(midStatus.verifications[0].model, 'mock-m')

    // Let iteration 1 settle as incomplete -> Turn 2 runs -> iteration 2 completes.
    releaseFirstVerify()
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    await waitFor(async () => {
      const s = await callStatus(routes, sessionId)
      return s.verifications.length === 2 && s.verifications[1].outcome === 'complete'
    })
    req.emit('close')

    const finalStatus = await callStatus(routes, sessionId)
    assert.equal(finalStatus.goalActive, false)
    assert.equal(finalStatus.phase, 'idle')
    assert.equal(finalStatus.verifications.length, 2)
    assert.equal(finalStatus.verifications[0].turn, 1)
    assert.equal(finalStatus.verifications[0].iteration, 1)
    assert.equal(finalStatus.verifications[0].outcome, 'incomplete')
    assert.equal(finalStatus.verifications[0].reason, 'Only step 1 finished.')
    assert.equal(finalStatus.verifications[0].workSummaries, undefined)
    assert.equal(finalStatus.verifications[0].continuationPrompt, 'Finish step 2 and verify.')
    assert.ok(sseSnapshots.some(s => s.verifications[0]?.continuationPrompt === 'Finish step 2 and verify.'))
    const { continuationPrompt, handoffRows, ...legacy } = finalStatus.verifications[0]
    const events = agent.session.snapshotEvents()
    const [meta] = finalStatus.verifications[0].compactions
    assert.equal(meta.turn, 1)
    assert.ok(meta.items > 0)
    assert.equal(meta.text, undefined)
    assert.equal(meta.inputTokens, 300)
    assert.equal(meta.outputTokens, 11)
    const summaryQuery = '&record=' + encodeURIComponent(legacy.id) + '&turn=1'
    assert.deepEqual(await callStatus(routes, sessionId, 'summary', summaryQuery), { text: 'summary' })
    await callStatus(routes, 'different-session', 'summary', summaryQuery, 404)
    await callStatus(routes, sessionId, 'summary', '&turn=1', 400)
    assert.equal(events.find(e => e.seq === handoffRows.trigger).data.source.kind, 'goal')
    assert.equal(events.find(e => e.seq === handoffRows.checkpoint).data.source.kind, 'compact-checkpoint')
    assert.deepEqual(recoverHandoffs(events, [legacy]).get(legacy.id), { continuationPrompt, handoffRows })
    assert.ok(sseSnapshots.some(s => s.verifications[0]?.compacting))
    assert.equal(recoverHandoffs(events, [{ ...legacy, goalId: 'other' }]).size, 0)
    assert.equal(recoverHandoffs(events, [{ ...legacy, revision: legacy.revision + 1 }]).size, 0)
    assert.equal(recoverHandoffs(events.filter(e => e.type !== 'compaction/end'), [legacy]).size, 0)
    assert.equal(finalStatus.verifications[1].continuationPrompt, undefined)
    assert.equal(finalStatus.verifications[1].turn, 2)
    assert.equal(finalStatus.verifications[1].iteration, 2)
    assert.equal(finalStatus.verifications[1].outcome, 'complete')
    assert.equal(finalStatus.verifications[1].reason, 'Step 1 and step 2 verified.')

    // Confirm SSE observed the live 'running' -> 'incomplete' -> 'running' -> 'complete' progression.
    assert.ok(sseSnapshots.some(s => s.verifications.some(v => v.iteration === 1 && v.outcome === 'running')))
    assert.ok(sseSnapshots.some(s => s.verifications.some(v => v.iteration === 1 && v.outcome === 'incomplete')))
    assert.ok(sseSnapshots.some(s => s.verifications.some(v => v.iteration === 2 && v.outcome === 'complete')))

    // Dispose Host completely (flushing store) and boot a brand-new Host WITHOUT opening the agent.
    await ctx.fiber.dispose()
    contexts.pop()

    const persisted = goalVerifier.readSessionVerificationsSync(sessionId, home)
    assert.deepEqual(persisted.map(r => r.workSummaries.map(({ turn, text }) => ({ turn, text }))), [[{ turn: 1, text: 'summary' }], [{ turn: 2, text: 'summary' }]])
    const { routes: coldRoutes } = await createTimelineHarness(() => textChunks('unused'), home)
    const coldStatus = await callStatus(coldRoutes, sessionId)
    assert.equal(coldStatus.goalActive, false)
    assert.equal(coldStatus.verifications.length, 2)
    assert.equal(coldStatus.verifications[0].outcome, 'incomplete')
    assert.equal(coldStatus.verifications[0].continuationPrompt, 'Finish step 2 and verify.')
    assert.equal(coldStatus.verifications[0].workSummaries, undefined)
    assert.deepEqual(coldStatus.verifications[0].handoffRows, handoffRows)
    assert.deepEqual(coldStatus.verifications[0].compactions[0], meta)
    assert.equal(coldStatus.verifications[1].outcome, 'complete')
  })

  it('immediately settles running verification as cancelled when user interrupts mid-verification', async () => {
    const home = createTempHome()
    let verifyStarted
    const verifyStartedPromise = new Promise(resolve => { verifyStarted = resolve })
    let verifyCalls = 0

    const { ctx, routes } = await createTimelineHarness(async (options) => {
      if (options.purpose === 'goal-verifier') {
        verifyCalls += 1
        if (verifyCalls === 1) {
          verifyStarted()
          return 'hang'
        }
        return textChunks(JSON.stringify({
          decision: 'complete',
          reason: 'Completed after user followup.',
          continuationPrompt: '',
        }))
      }
      return textChunks('Turn output.')
    }, home)

    const sessionId = 'session-timeline-cancel'
    const agent = await ctx.agentLoop.create(sessionId, { provider: 'mock', model: 'mock-m' })
    ctx.goals.create(agent, { objective: 'Interrupt test' })

    await verifyStartedPromise
    await waitFor(async () => {
      const s = await callStatus(routes, sessionId)
      return s.verifications.length === 1 && s.verifications[0].outcome === 'running'
    })

    // User sends a new message while verifier is running -> aborts iteration 1 and starts Turn 2.
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Wait, also handle edge case X' }],
      source: { kind: 'user' },
    }))

    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    const status = await callStatus(routes, sessionId)
    assert.equal(status.verifications.length, 2)
    assert.equal(status.verifications[0].iteration, 1)
    assert.equal(status.verifications[0].turn, 1)
    assert.equal(status.verifications[0].outcome, 'cancelled')
    assert.equal(status.verifications[1].iteration, 2)
    assert.equal(status.verifications[1].turn, 2)
    assert.equal(status.verifications[1].outcome, 'complete')
  })

  it('records blocked, failed, round-limit blocked, and resets iteration for a new goal', async () => {
    const home = createTempHome()
    let verifyIndex = 0

    const { ctx, routes } = await createTimelineHarness(async (options) => {
      if (options.purpose === 'goal-verifier') {
        verifyIndex += 1
        if (verifyIndex === 1) {
          return textChunks(JSON.stringify({
            decision: 'blocked',
            reason: 'Need user confirmation for production deploy.',
            continuationPrompt: '',
          }))
        }
        if (verifyIndex === 2 || verifyIndex === 3) {
          return textChunks('not-valid-json')
        }
        return textChunks(JSON.stringify({
          decision: 'continue',
          reason: 'Still missing final check.',
          continuationPrompt: 'Run final check',
        }))
      }
      return textChunks('Working...')
    }, home)

    const sessionId = 'session-timeline-outcomes'
    const agent = await ctx.agentLoop.create(sessionId, { provider: 'mock', model: 'mock-m' })

    // Goal 1 -> verifier returns 'blocked'.
    const g1 = ctx.goals.create(agent, { objective: 'Deploy service', maxGoalRounds: 5 })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'blocked')
    let status = await callStatus(routes, sessionId)
    assert.equal(status.verifications.length, 1)
    assert.equal(status.verifications[0].goalId, g1.id)
    assert.equal(status.verifications[0].iteration, 1)
    assert.equal(status.verifications[0].outcome, 'blocked')
    assert.match(status.verifications[0].reason, /production deploy/)

    // Clear blocked Goal 1 before creating Goal 2 (new goalId) -> iteration resets to 1, invalid output -> 'failed'.
    const blocked1 = ctx.goals.get(agent)
    ctx.goals.clear(agent, { id: blocked1.id, revision: blocked1.revision })
    const g2 = ctx.goals.create(agent, { objective: 'Parse test', maxGoalRounds: 5 })
    await waitFor(() => ctx.goals.get(agent)?.id === g2.id && ctx.goals.get(agent)?.phase === 'blocked')
    status = await callStatus(routes, sessionId)
    assert.equal(status.verifications.length, 2)
    assert.equal(status.verifications[1].goalId, g2.id)
    assert.equal(status.verifications[1].iteration, 1)
    assert.equal(status.verifications[1].outcome, 'failed')
    assert.match(status.verifications[1].reason, /invalid JSON/i)

    // Clear blocked Goal 2 -> Goal 3 with maxGoalRounds: 1 -> verifier returns 'continue' -> hits round limit -> divider settles as 'blocked'.
    const blocked2 = ctx.goals.get(agent)
    ctx.goals.clear(agent, { id: blocked2.id, revision: blocked2.revision })
    const g3 = ctx.goals.create(agent, { objective: 'One round max', maxGoalRounds: 1 })
    await waitFor(() => ctx.goals.get(agent)?.id === g3.id && ctx.goals.get(agent)?.phase === 'blocked')
    status = await callStatus(routes, sessionId)
    assert.equal(status.verifications.length, 3)
    assert.equal(status.verifications[2].goalId, g3.id)
    assert.equal(status.verifications[2].iteration, 1)
    assert.equal(status.verifications[2].outcome, 'blocked')
    assert.match(status.verifications[2].reason, /limit of 1 rounds/)
  })
})
