import * as nativeTodo from '@deepseek-ai/dsh-tool-todo'
import { provideOwnerRoutes } from './web-fixture.mjs'
import assert from 'node:assert/strict'
import { after, afterEach, describe, it } from 'node:test'
import { cpSync, symlinkSync, readdirSync, existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Compaction from '@deepseek-ai/dsh-compaction-basic'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import GoalService from '@deepseek-ai/dsh-goal'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import LlmRuntime, { createUserMessage, isAgentLoopRequest, LlmAdapter } from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import * as nativeRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as toolGoal from '@deepseek-ai/dsh-tool-goal'
import * as toolJobs from '@deepseek-ai/dsh-tool-jobs'
import ToolsService from '@deepseek-ai/dsh-tools'
import { AdjustmentLog, adjustmentLogPath } from '../lib/adjustment-log.js'
import * as goalVerifier from '../lib/index.js'
import { summarizeGoalStartup, GOAL_STARTUP, GOAL_CHECKPOINT, GOAL_WORK_SUMMARY, useGoalCheckpoint } from '../lib/goal-compaction.js'

// Direct node --test runs must neither load nor write the Desktop profile.
const previousHome = process.env.DSH_HOME
const fixtureHome = mkdtempSync(join(tmpdir(), 'goal-driver-'))
process.env.DSH_HOME = fixtureHome
after(() => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  rmSync(fixtureHome, { recursive: true, force: true })
})

class ScriptedAdapter extends LlmAdapter {
  constructor(handler) {
    super()
    this.handler = handler
    this.requests = []
  }
  startups = []
  summaries = []
  adjustments = []
  all = []
  async *stream(options) {
    this.all.push(options)
    if (options.purpose === 'goal-adjustment') {
      this.adjustments.push(options)
      yield* await (this.adjust?.(options) ?? textChunks('{"decision":"unchanged","objective":""}'))
      return
    }
    if (options.purpose === 'compaction' && options.messages.at(-1).content[0].text.startsWith(GOAL_STARTUP)) {
      this.startups.push(options)
      const handoff = await (this.startup?.(options) ?? textChunks('relevant previous evidence'))
      if (handoff instanceof Error) throw handoff
      yield* handoff
      return
    }
    if (options.purpose === 'compaction' && options.messages.at(-1).content[0].text === GOAL_WORK_SUMMARY) {
      this.summaries.push(options)
      const summary = await (this.summarize?.(options) ?? textChunks('private work evidence'))
      if (summary instanceof Error) throw summary
      yield* summary
      return
    }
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

function toolCallChunks(id, name, input) {
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: JSON.stringify(input) } },
    { type: 'finish', reason: { kind: 'tool-use' } },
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

async function adjustmentRecord(agent) {
  const path = adjustmentLogPath(agent.session.id)
  const line = await waitFor(() => existsSync(path) && readFileSync(path, 'utf8').trim())
  const record = JSON.parse(line)
  assert.equal(record.sessionId, agent.session.id)
  const ids = agent.session.snapshotEvents()
    .filter(e => e.type === 'user/message' && e.data.source.kind === 'user').map(e => e.data.id)
  assert.deepEqual(record.messageIds, ids)
  assert.ok(record.durationMs >= 0 && record.startedAt > 0)
  return record
}

it('isolates adjustment log failures from the caller', async () => {
  const warnings = []
  const log = new AdjustmentLog(message => warnings.push(message), import.meta.filename)
  log.append({ sessionId: 'test' })
  await log.flush()
  assert.equal(warnings.length, 1)
})

const contexts = []
afterEach(async () => {
  await Promise.allSettled(contexts.splice(0).map(c => c.fiber.dispose()))
})

async function createRealHarness(adapterHandler, extra = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionData)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolsService)
  if (extra.ptc) {
    provideWorkingDirectoryFixture(ctx, fixtureHome)
    new PtcToolRegistry(ctx, { name: 'run_code', runtime: extra.ptc }).mountRoot()
  } else await ctx.plugin(nativeRegistry)
  await ctx.plugin(GoalService)
  await ctx.plugin(LocalJobRegistry)
  await ctx.plugin(toolJobs)
  await ctx.plugin(toolGoal)
  if (extra.todo) await ctx.plugin(nativeTodo, { allowParallelInProgress: false })
  await ctx.plugin(AgentLoop, {})
  if (extra.planMode) ctx.provide('planMode', extra.planMode)
  if (extra.schedule) ctx.provide('schedule', extra.schedule)
  if (extra.subagents) ctx.provide('subagents', extra.subagents)

  const adapter = new ScriptedAdapter(adapterHandler)
  adapter.startup = extra.startup
  adapter.adjust = extra.adjust
  adapter.summarize = extra.summarize
  const scope = extra.isolatedCompression ? ctx.isolate('compaction').isolate('toolResultPruner') : ctx
  if (extra.compression) {
    adapter.resolveModel = async (provider, id) => ({provider,id,name:id,context:{contextWindow: 18000}})
    await ctx.plugin(TokenMeter)
    await scope.plugin(Compaction, { thresholdRatio: 0.65, headroomTokens: 1000, retainTokens: 0, ...extra.compression })
  }
  ctx.llm.registerAdapter(['mock'], adapter)
  ctx.on('session/flush', () => {})

  let driverHandle
  const routes = provideOwnerRoutes(ctx)

  // Desktop's session-checkpoint-policy opens the downstream stream lazily.
  if (extra.checkpoint) ctx.on('llm/stream', (request, next) => (async function* () {
    const session = ctx.sessions.get(request.sessionId)
    if (session) await ctx.sessions.flush(session)
    yield* next()
  })())
  await ctx.plugin(extra.plugin ?? goalVerifier)
  const agent = (await ctx.agents.create({ sessionId: 'session-e2e-' + Math.random().toString(16).slice(2, 10), agentOptions: { provider: 'mock', model: 'mock-m' } })).agent
  // Desktop resolves the isolated group through the live agent's preset.
  if (extra.isolatedCompression) ctx.provide('agentPresets', {
    serviceFor: (owner, name) => owner === agent ? scope.get(name) : undefined,
  })
  return { ctx, adapter, agent, routes, driverHandle, scope }
}

async function fetchStatus(routes, sessionId) {
  const route = routes.get('/api/goal-verifier/status')
  let statusCode = 0
  let body = ''
  const req = {
    url: `/api/goal-verifier/status?session=${encodeURIComponent(sessionId)}`,
    socket: { remoteAddress: '127.0.0.1' },
    headers: { host: '127.0.0.1:61807' },
  }
  const res = {
    writeHead(code) { statusCode = code },
    end(chunk) { body += chunk ?? '' },
  }
  await route.handler(req, res)
  return { statusCode, body: JSON.parse(body) }
}

describe('real DSH AgentLoop + GoalService + tool-jobs + dsh-goal-verifier E2E', () => {
  it('separates only OpenCode Go verifier routing and preserves explicit overrides', async () => {
    const { ctx, agent } = await createRealHarness(() => textChunks('unused'))
    const request = { provider: 'opencode-go', purpose: 'goal-verifier', sessionId: agent.session.id }
    const header = (overrides = {}, headers = new Headers()) =>
      ctx.waterfall('llm-pi-ai/request-headers', { ...request, ...overrides }, headers, () => headers)
        .get('x-opencode-session')
    assert.equal(header(), agent.session.id + '-verification')
    assert.equal(header({ model: 'another' }), header())
    assert.notEqual(header({ sessionId: 'another' }), header())
    assert.equal(header({ purpose: undefined }), null)
    assert.equal(header({ purpose: 'compaction' }), null)
    assert.equal(header({ provider: 'zai' }), null)
    assert.equal(header({ sessionId: undefined }), null)
    assert.equal(header({}, new Headers({ 'X-OpenCode-Session': 'configured' })), 'configured')
  })

  it('completes a goal automatically via three-state verifier after model work finishes', async () => {
    let step = 0
    const { ctx, adapter, agent } = await createRealHarness((opts) => {
      if (opts.purpose === 'goal-verifier') {
        return textChunks('{"decision":"complete","reason":"所有任务和验证已完成","continuationPrompt":""}')
      }
      step += 1
      if (step === 1) {
        return toolCallChunks('c1', 'create_goal', { objective: '完成核心修复并验证' })
      }
      if (step === 2) {
        return toolCallChunks('c2', 'get_goal', {})
      }
      return textChunks('已完成核心修复并通过全部测试。')
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: '开启 goal 完成核心修复并验证' }], source: { kind: 'user' } }))
    const goal = await waitFor(() => ctx.goals.get(agent)?.phase === 'complete' ? ctx.goals.get(agent) : null)
    assert.equal(goal.phase, 'complete')
    assert.equal(goal.roundsStarted, 0)
    const verifierReq = adapter.requests.find(r => r.purpose === 'goal-verifier')
    assert.ok(verifierReq)
    assert.deepEqual(verifierReq.tools, [])
    assert.equal(verifierReq.toolHistory, undefined)
    assert.match(verifierReq.system, /independent, read-only completion verifier/)
    assert.doesNotMatch(verifierReq.system, /Active Goal execution|Rapid Prototyping/)
    assert.equal(verifierReq.messages.length, 1)
    assert.deepEqual(JSON.parse(verifierReq.messages[0].content[0].text).conversation, [
      { kind: 'user', text: '开启 goal 完成核心修复并验证' },
      { kind: 'create', revision: 1, objective: goal.objective, maxRounds: goal.maxGoalRounds },
      { kind: 'work_summary', text: 'private work evidence' },
      { kind: 'assistant_final', text: '已完成核心修复并通过全部测试。' },
    ])
    const systems = request => JSON.stringify(request.messages.filter(m => m.role === 'system'))
    assert.doesNotMatch(systems(adapter.requests[0]), /Active Goal execution/)
    assert.match(systems(adapter.requests[1]), /Active Goal execution/)
    assert.match(systems(adapter.requests[1]), /keep going/)
    assert.match(systems(adapter.requests[1]), /must use the TODO tool .*update only existing IDs/)
    assert.match(systems(adapter.requests[1]), /covering the entire current goal/)
    assert.match(systems(adapter.requests[1]), /Any final response ends execution/)
    assert.equal(adapter.startups.length, 1)
    const startup = adapter.startups[0]
    assert.deepEqual(startup.messages.slice(0, adapter.requests[0].messages.length), adapter.requests[0].messages)
    assert.equal(startup.messages.at(-2).role, 'tool')
    assert.match(requestText(adapter.requests[1]), /relevant previous evidence/)
    assert.doesNotMatch(requestText(verifierReq), /relevant previous evidence/)
    assert.match(systems(adapter.requests[1]), /take it in the same turn/)
    assert.doesNotMatch(systems(adapter.requests[1]), /round limit|round counts|automatic rounds/i)
    assert.match(systems(adapter.requests[1]), /Do not end the turn to recap a milestone/)
    assert.match(systems(adapter.requests[1]), /Active Goal execution.*Do not generate a final answer or end the turn to report progress.*For external work/)
    assert.match(systems(adapter.requests[1]), /Apply final reporting requirements at delivery/)
    assert.match(systems(adapter.requests[1]), /Respect requests for silence or a specific reporting cadence/)
    assert.equal(systems(adapter.requests[2]).match(/Active Goal execution/g).length, 1)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: '谢谢' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    const ordinary = adapter.requests.at(-1)
    assert.doesNotMatch(systems(ordinary), /Active Goal execution|keep going/)
    assert.equal(ordinary.messages.filter(m => m.role === 'system')[0].source.reset, true)
    assert.match(requestText(ordinary), /private work evidence.*已完成核心修复并通过全部测试。.*谢谢/s)
    assert.doesNotMatch(requestText(ordinary), /goal_objective|goal_execution|relevant previous evidence/)
    assert.equal(ordinary.messages.some(m => m.role === 'tool'), false)
    const first = adapter.requests[0]
    assert.equal(first.tools.find(t => t.name === 'create_goal')?.description, goalVerifier.CREATE_GOAL_DESCRIPTION)
    assert.doesNotMatch(JSON.stringify(first.messages.filter(m => m.role === 'system')), /# Rapid Prototyping and Feasibility/)
    assert.ok(!first.tools.some(t => t.name === 'update_goal'))
    assert.equal(first.tools.find(t => t.name === 'get_goal')?.description, 'Read the current session goal and status.')
  })

  it('immediately blocks on Round 0 when model asks user for decision (no 3-round spin)', async () => {
    let step = 0
    const { ctx, adapter, agent } = await createRealHarness((opts) => {
      if (opts.purpose === 'goal-verifier') {
        return textChunks('{"decision":"blocked","reason":"等待用户确认是否切换实现模型","continuationPrompt":""}')
      }
      step += 1
      if (step === 1) {
        return toolCallChunks('c1', 'create_goal', { objective: '实现功能并审查' })
      }
      return textChunks('默认模型不可用，你是否授权改用备用模型？')
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: '请开启 goal 实现功能' }], source: { kind: 'user' } }))
    const goal = await waitFor(() => ctx.goals.get(agent)?.phase === 'blocked' ? ctx.goals.get(agent) : null)
    assert.equal(goal.phase, 'blocked')
    assert.equal(goal.roundsStarted, 0)
    assert.equal(goal.blockedReason?.code, 'verifier-blocked')
    assert.equal(goal.blockedReason?.message, '等待用户确认是否切换实现模型')
    await agent.whenIdle()
    // Ensure no extra continuation round was fired.
    assert.equal(adapter.requests.filter(r => r.purpose !== 'goal-verifier').length, 2)
  })

  it('continues with verifier continuationPrompt then completes on Round 1', async () => {
    let verifyCalls = 0
    let turnCalls = 0
    const { ctx, adapter, agent } = await createRealHarness((opts) => {
      if (opts.purpose === 'goal-verifier') {
        verifyCalls += 1
        if (verifyCalls === 1) {
          return textChunks('{"decision":"continue","reason":"尚未运行测试","continuationPrompt":"执行回归测试并核对结果"}')
        }
        return textChunks('{"decision":"complete","reason":"测试已通过","continuationPrompt":""}')
      }
      turnCalls += 1
      if (turnCalls === 1) return toolCallChunks('c1', 'create_goal', { objective: '修改代码并跑测试' })
      if (turnCalls === 2) return textChunks('代码已修改，下一步跑测试')
      return textChunks('回归测试全部通过。')
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: '开启目标修改并测' }], source: { kind: 'user' } }))
    const goal = await waitFor(() => ctx.goals.get(agent)?.phase === 'complete' ? ctx.goals.get(agent) : null)
    assert.equal(goal.roundsStarted, 1)
    assert.equal(verifyCalls, 2)
    const round1Req = adapter.requests.filter(r => r.purpose !== 'goal-verifier')[2]
    const round1Text = round1Req.messages.flatMap(m => m.content).filter(b => b.type === 'text').map(b => b.text).join('\n')
    assert.match(round1Text, /执行回归测试并核对结果/)
    assert.match(round1Text, /Resume the full objective.*handoff as fallible context/)
    assert.doesNotMatch(round1Text, /Begin the active goal|Treat any working handoff/)
    const [firstReview, secondReview] = adapter.requests.filter(r => r.purpose === 'goal-verifier')
    assert.equal(secondReview.system, firstReview.system)
    const firstInput = firstReview.messages[0].content[0].text
    const nextInput = secondReview.messages[0].content[0].text
    const prefix = JSON.stringify({ conversation: JSON.parse(firstInput).conversation }).slice(0, -2)
    assert.ok(firstInput.startsWith(prefix + '],"goal":'))
    assert.ok(nextInput.startsWith(prefix + ','))
    const review = JSON.parse(nextInput)
    assert.deepEqual(review.conversation.map(item => item.kind), ['user', 'create', 'work_summary', 'assistant_final', 'verification', 'work_summary', 'assistant_final'])
    assert.deepEqual(review.conversation[4], {
      kind: 'verification', decision: 'continue', iteration: 1, revision: 1,
      reason: '尚未运行测试',
    })
    await agent.whenIdle()
    const metrics = ctx.sessionProjections.getProjections(agent.session).values.goalRoundRequests
    assert.equal(metrics.goalId, goal.id)
    assert.deepEqual(metrics.rounds.map(point => point.requests), [1, 1])
    assert.ok(metrics.rounds.every(point => point.endedAt >= point.startedAt))
  })

  it('defers verification while a real background job runs, exposes waiting status, then verifies after job wakes agent', async () => {
    let verifyCalls = 0
    let releaseJob
    const jobDone = new Promise(resolve => { releaseJob = resolve })
    let modelTurns = 0

    const { ctx, agent, routes, adapter } = await createRealHarness((opts) => {
      if (opts.purpose === 'goal-verifier') {
        verifyCalls += 1
        return textChunks('{"decision":"complete","reason":"后台构建完成并已汇总","continuationPrompt":""}')
      }
      modelTurns += 1
      if (modelTurns === 1) return toolCallChunks('c1', 'create_goal', { objective: '后台跑全量测试并汇总' })
      if (modelTurns === 2) {
        // A foreground shell becomes visible to Goal only on detach.
        const id = ctx.jobs.start({
          attached: true,
          kind: 'bash',
          label: 'python3 run_full_suite.py',
          owner: agent.session.id,
          run(job) {
            job.append('stdout', 'started\n')
            return {
              done: jobDone.then(() => ({ status: 'completed', exitCode: 0 })),
              cancel() { releaseJob() },
            }
          },
        })
        assert.equal(ctx.jobs.get(id, agent.session.id).attached, true)
        ctx.jobs.detach(id, agent.session.id)
        assert.ok(!ctx.jobs.get(id, agent.session.id).attached)
        return textChunks('全量测试已在后台启动，等待完成通知。')
      }
      return textChunks('已收到后台完成通知，全部测试通过。')
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: '开启目标跑后台测试' }], source: { kind: 'user' } }))

    // Wait until agent goes idle while the background job is still running.
    const waitingStatus = await waitFor(async () => {
      const s = await fetchStatus(routes, agent.session.id)
      return s.body.phase === 'waiting' && s.body.items.length === 1 ? s.body : null
    })
    assert.equal(waitingStatus.goalActive, true)
    assert.equal(waitingStatus.items[0].kind, 'job')
    assert.equal(waitingStatus.items[0].jobKind, 'bash')
    assert.equal(waitingStatus.items[0].title, 'python3 run_full_suite.py')
    // Verifier MUST NOT have run while the job was active.
    assert.equal(verifyCalls, 0)

    // Settle the background job: tool-jobs wakes the agent, agent summarizes, then verifier marks complete.
    releaseJob()
    const doneGoal = await waitFor(() => ctx.goals.get(agent)?.phase === 'complete' ? ctx.goals.get(agent) : null)
    assert.equal(doneGoal.phase, 'complete')
    assert.equal(verifyCalls, 1)
    assert.equal(modelTurns, 3)
    assert.equal(adapter.summaries.length, 2)
    const { conversation } = JSON.parse(requestText(adapter.requests.at(-1)))
    assert.deepEqual(conversation.slice(-4).map(e => e.kind),
      ['work_summary', 'assistant_final', 'work_summary', 'assistant_final'])
  })

  it('defers while subagent or active session schedule is present and resumes when cleared', async () => {
    let activeSchedules = [
      {
        id: 'sched-1',
        title: '检查构建结果',
        status: 'active',
        scheduledAt: '2026-12-11T18:00:00Z',
        scheduledAtLocal: '2026-12-11 12:00:00',
        target: null,
      },
      {
        id: 'sched-other',
        title: '无关新会话定时任务',
        status: 'active',
        scheduledAt: '2026-12-11T19:00:00Z',
        scheduledAtLocal: '2026-12-11 13:00:00',
        target: { kind: 'new' },
      },
    ]
    let verifyCalls = 0
    let turns = 0
    const { ctx, agent, routes } = await createRealHarness((opts) => {
      if (opts.purpose === 'goal-verifier') {
        verifyCalls += 1
        return textChunks('{"decision":"complete","reason":"全部完成","continuationPrompt":""}')
      }
      turns += 1
      if (turns === 1) return toolCallChunks('c1', 'create_goal', { objective: '等待子代理和定时任务' })
      return textChunks('已安排子代理和定时任务。')
    }, {
      schedule: {
        async list() { return { items: activeSchedules, total: activeSchedules.length } },
      },
      subagents: {
        rootOf: () => agent,
        waitForTreeWork: async () => false,
      },
    })
    activeSchedules[0].target = { kind: 'session', sessionId: agent.session.id }

    // Simulate an active subagent started on this session.
    ctx.emit('subagent/start', {
      runId: 'run-sub-1',
      provider: 'spawn',
      parentSessionId: agent.session.id,
      id: 'child-sub-1',
      local: true,
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: '开启目标' }], source: { kind: 'user' } }))

    const waiting = await waitFor(async () => {
      const s = await fetchStatus(routes, agent.session.id)
      return s.body.phase === 'waiting' && s.body.items.length === 2 ? s.body : null
    })
    assert.deepEqual(waiting.items.map(i => i.kind).sort(), ['schedule', 'subagent'])
    assert.equal(verifyCalls, 0)

    // End subagent -> still waiting on schedule.
    ctx.emit('subagent/end', {
      runId: 'run-sub-1',
      provider: 'spawn',
      parentSessionId: agent.session.id,
      id: 'child-sub-1',
      local: true,
      stopReason: 'completed',
    })
    const stillWaiting = await waitFor(async () => {
      const s = await fetchStatus(routes, agent.session.id)
      return s.body.phase === 'waiting' && s.body.items.length === 1 ? s.body : null
    })
    assert.equal(stillWaiting.items[0].kind, 'schedule')
    assert.equal(stillWaiting.items[0].title, '检查构建结果')
    assert.equal(verifyCalls, 0)

    // Clear schedule -> verifier runs and completes goal.
    activeSchedules = []
    ctx.emit('schedule/changed')
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(verifyCalls, 1)
  })

  it('skips verifier once when /goal creates a goal while idle, then verifies after Round 1', async () => {
    let verifyCalls = 0
    const { ctx, adapter, agent } = await createRealHarness((opts) => {
      if (opts.purpose === 'goal-verifier') {
        verifyCalls += 1
        return textChunks('{"decision":"complete","reason":"Round 1 已完成目标","continuationPrompt":""}')
      }
      return textChunks('已按目标完成任务。')
    })

    ctx.goals.create(agent, { objective: '空闲时由 /goal 创建的任务', maxGoalRounds: 5 })
    const goal = await waitFor(() => ctx.goals.get(agent)?.phase === 'complete' ? ctx.goals.get(agent) : null)
    assert.equal(goal.roundsStarted, 1)
    assert.equal(verifyCalls, 1)
    // First LLM call must be the agent round, second must be the verifier.
    assert.notEqual(adapter.requests[0].purpose, 'goal-verifier')
    assert.equal(adapter.requests[1].purpose, 'goal-verifier')
  })

  it('does not trigger verification while Plan Mode is active', async () => {
    let planActive = true
    let verifyCalls = 0
    let turns = 0
    const { ctx, agent } = await createRealHarness((opts) => {
      if (opts.purpose === 'goal-verifier') {
        verifyCalls += 1
        return textChunks('{"decision":"complete","reason":"ok","continuationPrompt":""}')
      }
      turns += 1
      if (turns === 1) return toolCallChunks('c1', 'create_goal', { objective: 'Plan mode test' })
      return textChunks('draft plan ready')
    }, {
      planMode: { get: () => ({ active: planActive }) },
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'start' }], source: { kind: 'user' } }))
    await waitFor(() => turns === 2 && agent.status === 'idle')
    await new Promise(r => setTimeout(r, 80))
    assert.equal(verifyCalls, 0)
    assert.equal(ctx.goals.get(agent)?.phase, 'active')
    assert.doesNotMatch(JSON.stringify(agent.session.deriveMessages()), /Active Goal execution/)
  })

  it('advises the main agent on repeated immediate observations without stopping or forwarding tools', async () => {
    let polls = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose === 'goal-verifier') {
        return textChunks('{"decision":"complete","reason":"finished","continuationPrompt":""}')
      }
      if (polls < 4) return toolCallChunks('inspect-' + polls, 'inspect_status', {})
      return textChunks('The operation has completed.')
    })
    ctx.tools.register({
      name: 'inspect_status', description: 'Read operation status.',
      parameters: { type: 'object', properties: {} }, host: 'independent',
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute() { return ++polls < 4 ? 'private-pending' : 'private-finished' },
    })
    ctx.goals.create(agent, { objective: 'Track operation completion' })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    const main = adapter.requests.filter(r => !r.purpose)
    const guidance = main.map(r => JSON.stringify(r.messages.filter(m => m.role === 'system')))
    assert.equal(main.length, 5)
    assert.doesNotMatch(guidance[2], /identical results/)
    assert.match(guidance[3], /identical results/)
    assert.doesNotMatch(guidance[3], /private-pending/)
    assert.match(guidance[4], /earlier instructions from goal-verifier:repeated-observation no longer apply/)
    assert.equal(adapter.requests.length, 6)
    assert.doesNotMatch(JSON.stringify(adapter.requests.at(-1).messages), /private-pending|private-finished|identical results/)
    const goal = ctx.goals.get(agent)
    assert.ok(goal)
    const metrics = ctx.sessionProjections.getProjections(agent.session).values.goalRoundRequests
    assert.equal(metrics.goalId, goal.id)
    assert.deepEqual(metrics.rounds.map(point => point.requests), [5])
    assert.ok(metrics.rounds.every(point => point.endedAt >= point.startedAt))
  })

  it('keeps external polling in the main turn and verifies only after the result', async () => {
    let polls = 0
    let release
    const result = new Promise(resolve => { release = resolve })
    const { ctx, agent, adapter, routes } = await createRealHarness(opts => {
      if (opts.purpose === 'goal-verifier') return textChunks('{"decision":"complete","reason":"build passed","continuationPrompt":""}')
      if (polls < 2 && adapter.requests.length <= 2) return toolCallChunks('status-' + polls, 'build_status', {})
      return textChunks('Build passed.')
    })
    ctx.tools.register({
      name: 'build_status', description: 'Read the remote build status.', parameters: { type: 'object', properties: {} },
      host: 'independent',
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute() { return ++polls === 1 ? 'pending' : result },
    })
    ctx.goals.create(agent, { objective: 'Monitor the external build until it finishes', maxGoalRounds: 1 })
    try {
      await waitFor(() => polls === 2)
      const guidance = JSON.stringify(adapter.requests[0].messages.filter(m => m.role === 'system'))
      assert.match(guidance, /keep the current turn open and actively poll/)
      assert.match(guidance, /foreground wait or bounded long poll/)
      assert.match(guidance, /For DSH jobs and existing schedules with automatic wake-up, rely on native notifications/)
      assert.doesNotMatch(guidance, /DSH jobs, subagents and existing schedules/)
      assert.equal(agent.status, 'running')
      assert.equal(adapter.requests.length, 2)
      assert.match(JSON.stringify(adapter.requests[1].messages), /pending/)
      const status = (await fetchStatus(routes, agent.id)).body
      assert.deepEqual(status.verifications, [])
      assert.deepEqual(status.items, [])
    } finally {
      release('build succeeded')
    }
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(ctx.goals.get(agent).roundsStarted, 1)
    assert.equal(adapter.requests.filter(r => r.purpose === 'goal-verifier').length, 1)
    const evidence = adapter.requests.at(-1).messages[0].content[0].text
    assert.doesNotMatch(evidence, /build succeeded|build_status|pending|goal_execution/)
    assert.deepEqual(JSON.parse(evidence).conversation, [
      { kind: 'create', revision: 1, objective: 'Monitor the external build until it finishes', maxRounds: 1 },
      { kind: 'work_summary', text: 'private work evidence' },
      { kind: 'assistant_final', text: 'Build passed.' },
    ])
  })

  it('does not flag a real foreground wait between identical observations', async () => {
    let calls = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose === 'goal-verifier') {
        return textChunks('{"decision":"complete","reason":"three readings collected","continuationPrompt":""}')
      }
      return calls < 3 ? toolCallChunks('sample-' + calls, 'sample_status', {}) : textChunks('Three samples collected.')
    })
    ctx.tools.register({
      name: 'sample_status', description: 'Read the current state.',
      parameters: { type: 'object', properties: {} }, host: 'independent',
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute() {
        if (++calls === 2) await new Promise(resolve => setTimeout(resolve, 1050))
        return 'unchanged'
      },
    })
    ctx.goals.create(agent, { objective: 'Collect three status readings' })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(calls, 3)
    assert.doesNotMatch(JSON.stringify(adapter.requests), /identical results/)
  })

  it('continues immediately even if an older verifier returns delay metadata', async () => {
    let checks = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose !== 'goal-verifier') return textChunks(checks ? 'Build passed.' : 'Build pending.')
      if (++checks === 1) return textChunks(JSON.stringify({
        decision: 'continue', reason: 'build pending', continuationPrompt: 'inspect build status', waitSeconds: 3600,
      }))
      return textChunks('{"decision":"complete","reason":"build passed","continuationPrompt":""}')
    })
    ctx.goals.create(agent, { objective: 'Monitor build', maxGoalRounds: 2 })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(ctx.goals.get(agent).roundsStarted, 2)
    assert.match(JSON.stringify(adapter.requests[2].messages), /inspect build status/)
    assert.doesNotMatch(JSON.stringify(adapter.requests[2].messages), /waitSeconds/)
  })

  it('stops identical immediate no-tool replies but allows an alternative approach', async () => {
    for (const alternate of [false, true]) {
      let checks = 0
      const { ctx, agent } = await createRealHarness(opts => {
        if (opts.purpose !== 'goal-verifier') return textChunks('still working')
        if (++checks === 3) return textChunks('{"decision":"complete","reason":"verified","continuationPrompt":""}')
        return textChunks(JSON.stringify({
          decision: 'continue', reason: 'no results', continuationPrompt: alternate && checks === 2 ? 'inspect logs' : 'run tests',
        }))
      })
      ctx.goals.create(agent, { objective: 'verify output' })
      await waitFor(() => ctx.goals.get(agent).phase !== 'active')
      const goal = ctx.goals.get(agent)
      if (alternate) assert.equal(goal.phase, 'complete')
      else assert.equal(goal.blockedReason.code, 'verifier-no-progress')
      assert.equal(checks, alternate ? 3 : 2)
    }
  })

  it('aborts in-flight verification when host pauses goal or user sends new message', async () => {
    let verifierStarted
    const startedPromise = new Promise(r => { verifierStarted = r })
    let verifierAborted = false
    let turns = 0
    const { ctx, agent } = await createRealHarness((opts) => {
      if (opts.purpose === 'goal-verifier') {
        verifierStarted()
        opts.signal?.addEventListener('abort', () => { verifierAborted = true })
        return 'hang'
      }
      turns += 1
      if (turns === 1) return toolCallChunks('c1', 'create_goal', { objective: 'abort test' })
      return textChunks('turn done')
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await startedPromise
    const g = ctx.goals.get(agent)
    ctx.goals.pause(agent, { id: g.id, revision: g.revision })
    await waitFor(() => verifierAborted)
    assert.equal(ctx.goals.get(agent)?.phase, 'paused')
  })

  it('respects maxGoalRounds: allows complete on final round, blocks with round-limit on continue', async () => {
    let verify1 = 0
    let turns1 = 0
    const h1 = await createRealHarness((opts) => {
      if (opts.purpose === 'goal-verifier') {
        verify1 += 1
        return verify1 === 1
          ? textChunks('{"decision":"continue","reason":"need round 1","continuationPrompt":"do final check"}')
          : textChunks('{"decision":"complete","reason":"verified on final round","continuationPrompt":""}')
      }
      turns1 += 1
      if (turns1 === 1) return toolCallChunks('c1', 'create_goal', { objective: 'one round cap complete', max_goal_rounds: 1 })
      return textChunks('work done')
    })
    h1.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    const g1 = await waitFor(() => h1.ctx.goals.get(h1.agent)?.phase === 'complete' ? h1.ctx.goals.get(h1.agent) : null)
    assert.equal(g1.roundsStarted, 1)

    let turns2 = 0
    const h2 = await createRealHarness((opts) => {
      if (opts.purpose === 'goal-verifier') {
        return textChunks('{"decision":"continue","reason":"still incomplete","continuationPrompt":"keep trying"}')
      }
      turns2 += 1
      if (turns2 === 1) return toolCallChunks('c1', 'create_goal', { objective: 'one round cap limit', max_goal_rounds: 1 })
      return textChunks('partial')
    })
    h2.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    const g2 = await waitFor(() => h2.ctx.goals.get(h2.agent)?.phase === 'blocked' ? h2.ctx.goals.get(h2.agent) : null)
    assert.equal(g2.roundsStarted, 1)
    assert.equal(g2.blockedReason?.code, 'round-limit')
  })

  it('blocks with verifier-invalid-output on bad JSON and disarms on transport error', async () => {
    let turns = 0
    const h1 = await createRealHarness((opts) => {
      if (opts.purpose === 'goal-verifier') return textChunks('I think it is done!')
      turns += 1
      if (turns === 1) return toolCallChunks('c1', 'create_goal', { objective: 'bad json test' })
      return textChunks('finished')
    })
    h1.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    const blocked = await waitFor(() => h1.ctx.goals.get(h1.agent)?.phase === 'blocked' ? h1.ctx.goals.get(h1.agent) : null)
    assert.equal(blocked.blockedReason?.code, 'verifier-invalid-output')

    let turns2 = 0
    const h2 = await createRealHarness((opts) => {
      if (opts.purpose === 'goal-verifier') return new Error('upstream 503')
      turns2 += 1
      if (turns2 === 1) return toolCallChunks('c1', 'create_goal', { objective: 'transport error test' })
      return textChunks('finished')
    })
    h2.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    const disarmed = await waitFor(() => h2.ctx.goals.get(h2.agent)?.activation === 'disarmed' ? h2.ctx.goals.get(h2.agent) : null)
    assert.equal(disarmed.phase, 'active')
    assert.equal(disarmed.activation, 'disarmed')
  })
})

const verified = () => textChunks('{"decision":"complete","reason":"verified","continuationPrompt":""}')
const resumeWork = () => textChunks('{"decision":"continue","reason":"a gap","continuationPrompt":"finish checks"}')
const objectives = req => req.messages.filter(m => m.source?.kind === 'goal-objective')
const requestText = req => req.messages.flatMap(m => m.content).map(b => b.text ?? '').join('\n')
function registerAction(ctx, name, execute) {
  ctx.tools.register({
    name, description: name, parameters: { type: 'object', properties: {} }, host: 'independent',
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute,
  })
}

describe('goal objective delivery', () => {
  it('keeps the objective once across eight rounds and ordinary system updates', async () => {
    let checks = 0
    let policy = 'original policy'
    const { ctx, adapter, agent } = await createRealHarness(opts => {
      if (opts.purpose === 'goal-verifier') return ++checks === 8 ? verified() : resumeWork()
      policy = 'changed policy'
      return textChunks('done ' + checks)
    })
    ctx.systemPrompt.section({ name: 'fixture-policy', order: 20, text: () => policy })
    ctx.goals.create(agent, { objective: 'inspect <sample> & validate' })
    await waitFor(() => ctx.goals.get(agent).phase === 'complete')
    const requests = adapter.requests.filter(r => !r.purpose)
    assert.equal(requests.length, 8)
    for (const r of requests) {
      assert.equal(objectives(r).length, 1)
      assert.match(requestText(r), /inspect &lt;sample&gt; &amp; validate/)
      assert.equal(requestText(r).match(/# Active Goal execution/g).length, 1)
      assert.match(requestText(r), /Do not send a final answer/)
      assert.match(requestText(r), /Their milestones do not end work/)
      assert.doesNotMatch(requestText(r), /goal_round|\brounds?\b/i)
    }
    const last = requestText(requests.at(-1))
    assert.match(last, /changed policy/)
    assert.equal(last.match(/finish checks/g).length, 1)
    assert.equal(last.match(/<goal_execution>/g).length, 1)
    assert.doesNotMatch(last, /Begin the active goal|done [0-9]|private work evidence|Round:|a gap/)
    const history = JSON.parse(adapter.requests.at(-1).messages[0].content[0].text).conversation
    assert.equal(history.filter(x => x.kind === 'verification').length, 7)
    assert.ok(!JSON.stringify(history).includes('goal_objective'))
  })

  it('delivers only the latest edit after all tool results, before the next request', async () => {
    let calls = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose === 'goal-verifier') return verified()
      if (++calls !== 1) return textChunks('verified new scope')
      const blocks = ['change_target', 'collect'].map((name, index) => ({
        type: 'block-end', index, block: { type: 'tool-call', id: 'call-' + index, name, arguments: '{}' },
      }))
      return [...blocks.flatMap(b => [{ type: 'block-start', index: b.index, blockType: 'tool-call' }, b]),
      { type: 'finish', reason: { kind: 'tool-use' } }]
    })
    registerAction(ctx, 'change_target', async () => {
      for (const objective of ['interim', 'revised']) ctx.goals.edit(agent, ctx.goals.get(agent), { objective })
      return 'changed'
    })
    registerAction(ctx, 'collect', async () => 'collected')
    ctx.goals.create(agent, { objective: 'original' })
    await waitFor(() => ctx.goals.get(agent).phase === 'complete')
    const second = adapter.requests[1]
    assert.equal(calls, 2)
    assert.equal(ctx.goals.get(agent).roundsStarted, 1)
    assert.equal(objectives(second).length, 2)
    assert.equal(second.messages.filter(m => m.role === 'tool').length, 2)
    assert.ok(second.messages.indexOf(objectives(second).at(-1)) > second.messages.findLastIndex(m => m.role === 'tool'))
    assert.match(requestText(second), /supersedes[\s\S]*revised/)
    assert.doesNotMatch(requestText(second), /interim/)
    const { conversation } = JSON.parse(adapter.requests.at(-1).messages[0].content[0].text)
    assert.deepEqual(conversation.map(x => x.kind), ['create', 'edit', 'edit', 'work_summary', 'assistant_final'])
  })

  it('coalesces reverted edits and updates a round cap without resending the objective', async () => {
    let calls = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose) return verified()
      if (++calls === 1) return toolCallChunks('change', 'change_cap', {})
      return textChunks('finished')
    })
    registerAction(ctx, 'change_cap', async () => {
      for (const objective of ['temporary target', 'unchanged target']) ctx.goals.edit(agent, ctx.goals.get(agent), { objective })
      ctx.goals.edit(agent, ctx.goals.get(agent), { maxGoalRounds: 15 })
      return 'ok'
    })
    ctx.goals.create(agent, { objective: 'unchanged target' })
    await waitFor(() => ctx.goals.get(agent).phase === 'complete')
    assert.equal(objectives(adapter.requests[1]).length, 1)
    assert.doesNotMatch(requestText(adapter.requests[1]), /temporary target/)
    assert.doesNotMatch(requestText(adapter.requests[1]), /Round:/)
  })

  it('handles an edit during the final answer in the same turn before verification', async () => {
    let calls = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose) return verified()
      if (++calls === 1) ctx.goals.edit(agent, ctx.goals.get(agent), { objective: 'new scope' })
      return textChunks('answer ' + calls)
    })
    ctx.goals.create(agent, { objective: 'first scope' })
    await waitFor(() => ctx.goals.get(agent).phase === 'complete')
    assert.equal(calls, 2)
    assert.equal(ctx.goals.get(agent).roundsStarted, 1)
    assert.match(requestText(adapter.requests[1]), /new scope/)
    assert.equal(adapter.requests.filter(r => r.purpose).length, 1)
  })
})

describe('clearing goals in a shared conversation', () => {
  it('rejects a cleared round still in pre-step and admits only the replacement', async () => {
    const claimed = Promise.withResolvers()
    const release = Promise.withResolvers()
    const { ctx, agent, adapter } = await createRealHarness(opts => opts.purpose ? verified() : textChunks('done'))
    ctx.on('agent/pre-step', async (_, next) => {
      claimed.resolve()
      await release.promise
      return next()
    })
    const old = ctx.goals.create(agent, { objective: 'discard before admission' })
    await claimed.promise
    ctx.goals.clear(agent, old)
    const fresh = ctx.goals.create(agent, { objective: 'current task' })
    release.resolve()
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(adapter.requests.length, 2)
    assert.equal(objectives(adapter.requests[0])[0].source.goalId, fresh.id)
    assert.doesNotMatch(requestText(adapter.requests[0]), /discard before admission/)
  })

  it('delivers a user follow-up immediately after clearing a streaming round', async () => {
    let signal
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (signal) return textChunks('ordinary response')
      signal = opts.signal
      return 'hang'
    })
    const old = ctx.goals.create(agent, { objective: 'old task' })
    await waitFor(() => signal)
    ctx.goals.clear(agent, old)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'chat instead' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    assert.ok(signal.aborted)
    assert.deepEqual(adapter.requests.map(r => r.purpose ?? 'work'), ['work', 'work'])
    assert.match(requestText(adapter.requests[1]), /verifier feedback as history/)
    assert.match(requestText(adapter.requests[1]), /chat instead/)
    assert.equal(ctx.goals.get(agent), undefined)
  })

  it('cancels active automatic work and starts a fresh first round immediately', async () => {
    let oldSignal
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose === 'goal-verifier') return verified()
      if (!oldSignal) {
        oldSignal = opts.signal
        return 'hang'
      }
      return textChunks('replacement done')
    })
    const old = ctx.goals.create(agent, { objective: 'old task' })
    await waitFor(() => oldSignal)
    ctx.goals.clear(agent, old)
    const fresh = ctx.goals.create(agent, { objective: 'replacement task', maxGoalRounds: 7 })
    assert.ok(oldSignal.aborted)
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(ctx.goals.get(agent).id, fresh.id)
    assert.equal(ctx.goals.get(agent).roundsStarted, 1)
    assert.deepEqual(adapter.requests.map(r => r.purpose ?? 'work'), ['work', 'work', 'goal-verifier'])
    const work = adapter.requests[1]
    assert.equal(objectives(work).at(-1).source.goalId, fresh.id)
    assert.doesNotMatch(requestText(work), /Round:/)
    assert.doesNotMatch(requestText(adapter.requests[2]), /old task/)
  })

  it('ignores a late verdict after clear and isolates the replacement even with identical text', async () => {
    const late = Promise.withResolvers()
    let signal, work = 0
    const { ctx, agent, adapter, routes } = await createRealHarness(opts => {
      if (!opts.purpose) return textChunks(++work === 1 ? 'old answer' : 'new answer')
      if (signal) return verified()
      signal = opts.signal
      return late.promise
    })
    const old = ctx.goals.create(agent, { objective: 'same task' })
    await waitFor(() => signal)
    ctx.goals.clear(agent, old)
    const fresh = ctx.goals.create(agent, { objective: 'same task' })
    assert.ok(signal.aborted)
    try {
      await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    } finally {
      late.resolve(resumeWork())
    }
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(work, 2)
    const review = JSON.parse(requestText(adapter.requests.at(-1)))
    assert.equal(review.goal.id, fresh.id)
    assert.equal(review.goal.round, 1)
    assert.deepEqual(review.conversation.map(e => e.kind), ['create', 'work_summary', 'assistant_final'])
    assert.equal(review.conversation[2].text, 'new answer')
    assert.deepEqual((await fetchStatus(routes, agent.id)).body.verifications.map(v => [v.goalId, v.iteration, v.outcome]),
      [[old.id, 1, 'cancelled'], [fresh.id, 1, 'complete']])
  })

  it('retires goal instructions and accepts ordinary chat after clear without further verification', async () => {
    let signal
    const { ctx, agent, adapter, routes } = await createRealHarness(opts => {
      if (!opts.purpose) return textChunks('reply')
      signal = opts.signal
      return 'hang'
    })
    const old = ctx.goals.create(agent, { objective: 'temporary task' })
    await waitFor(() => signal)
    ctx.goals.clear(agent, old)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'ordinary chat' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    assert.ok(signal.aborted)
    assert.equal(ctx.goals.get(agent), undefined)
    const status = (await fetchStatus(routes, agent.id)).body
    assert.equal(status.goalActive, false)
    assert.equal(status.phase, 'idle')
    assert.equal(status.verifications[0].outcome, 'cancelled')
    assert.deepEqual(adapter.requests.map(r => r.purpose ?? 'work'), ['work', 'goal-verifier', 'work'])
    const ordinary = requestText(adapter.requests.at(-1))
    assert.match(ordinary, /verifier feedback as history/)
    assert.match(ordinary, /ordinary chat/)
    assert.equal(ordinary.match(/<goal_execution>/g).length, 1)
  })
})

describe('new goal context handoff', () => {
  it('fits the startup summary to the route and rejects insufficient output room before streaming', async () => {
    const { ctx, agent, adapter } = await createRealHarness(() => textChunks('seed'), {
      compression: { auto: false, maxTokens: 17_000, minSummaryTokens: 512 },
    })
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'seed' }] }))
    await agent.whenIdle()
    const signal = new AbortController().signal
    await summarizeGoalStartup(ctx, agent, signal, 'small objective')
    assert.ok(adapter.startups[0].maxTokens >= 512 && adapter.startups[0].maxTokens < 17_000)
    await assert.rejects(summarizeGoalStartup(ctx, agent, signal, 'x'.repeat(100_000)), /Insufficient context/)
    assert.equal(adapter.startups.length, 1)
  })

  const seed = async agent => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'old request' }] }))
    await agent.whenIdle()
  }

  it('discards adapter diagnostics from startup and summary failures, including metadata lookup', async () => {
    const marker = 'SYNTHETIC_PROVIDER_DETAIL'
    const providerError = () => Object.assign(new Error(marker), { name: marker })
    const { ctx, agent, routes } = await createRealHarness(() => textChunks('work'), {
      startup: providerError,
      summarize: providerError,
    })
    await seed(agent)
    const warnings = []
    const logRows = []
    const fake = {
      ...ctx, get: ctx.get.bind(ctx), logger: { warn: message => warnings.push(message) },
      llm: { stream: async function* () { throw providerError() } },
    }
    const startup = () => summarizeGoalStartup(fake, agent, new AbortController().signal, 'task',
      { append: row => logRows.push(row) })
    await assert.rejects(startup(), { message: 'Goal startup compaction failed' })
    assert.equal(logRows.length, 2)
    fake.llm.resolveModelInfo = async () => { throw providerError() }
    await assert.rejects(startup(), { message: 'Goal startup compaction failed' })
    assert.ok(!JSON.stringify([warnings, logRows]).includes(marker))

    ctx.goals.create(agent, { objective: 'check startup' })
    await waitFor(() => ctx.goals.get(agent)?.activation === 'disarmed')
    assert.ok(!JSON.stringify(agent.session.snapshotEvents()).includes(marker))
    const fresh = (await ctx.agents.create({ sessionId: 'session-private-work-summary',
      agentOptions: { provider: 'mock', model: 'mock-m' } })).agent
    ctx.goals.create(fresh, { objective: 'check work summary' })
    await waitFor(() => ctx.goals.get(fresh)?.activation === 'disarmed')
    const { body } = await fetchStatus(routes, fresh.id)
    assert.equal(body.verifications.at(-1).reason, 'Goal work summary failed.')
    assert.ok(!JSON.stringify(body).includes(marker))
  })

  it('preserves the entire old prefix and replaces it once before work, without leaking the directive', async () => {
    let reviews = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => opts.purpose === 'goal-verifier'
      ? ++reviews === 1 ? resumeWork() : verified() : textChunks('old answer'), {
      compression: { maxTokens: 8096 }, isolatedCompression: true,
      startup: () => [
        { type: 'usage', usage: { inputTokens: 50, cacheReadTokens: 500, cacheWriteTokens: 100, outputTokens: 27 } },
        ...textChunks('relevant previous evidence'),
      ],
    })
    await seed(agent)
    const before = agent.session.deriveMessages()
    const history = agent.session.toolHistory()
    ctx.goals.create(agent, { objective: 'new <scope> & checks' })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(adapter.startups.length, 1)
    const [startup] = adapter.startups
    assert.deepEqual(startup.messages.slice(0, -1), before)
    assert.equal(startup.messages.at(-2).role, 'assistant')
    assert.deepEqual(startup.tools, adapter.requests[0].tools)
    assert.deepEqual(startup.toolHistory, history)
    assert.equal(startup.system, adapter.requests[0].system)
    assert.equal(startup.maxTokens, 8096)
    const tail = startup.messages.at(-1)
    assert.equal(tail.role, 'user')
    assert.equal(tail.source, undefined)
    assert.match(tail.content[0].text, /# Active Goal execution.*new &lt;scope&gt; &amp; checks/s)
    const work = adapter.requests.filter(r => !r.purpose)
    assert.match(requestText(work[1]), /relevant previous evidence/)
    assert.doesNotMatch(requestText(work[1]), /old request|old answer|Prepare a concise working handoff/)
    assert.equal(objectives(work[1]).length, 1)
    assert.match(requestText(work[2]), /finish checks/)
    assert.doesNotMatch(requestText(work[2]), /relevant previous evidence/)
    assert.equal(adapter.adjustments.length, 0)
    const summaries = agent.session.snapshotEvents().filter(e => e.type === 'compaction/summary')
    assert.equal(summaries.length, 3)
    assert.equal(summaries[2].data.summary[0].text, 'private work evidence')
    assert.deepEqual(summaries[0].data.usage, { inputTokens: 50, cacheReadTokens: 500, cacheWriteTokens: 100, outputTokens: 27 })
    assert.equal(summaries[0].data.maxTokens, 8096)
    assert.equal(summaries[1].data.usage, undefined)
  })

  it('rebuilds a pending startup with the edited goal and never admits the old handoff', async () => {
    const gate = Promise.withResolvers()
    const { ctx, agent, adapter } = await createRealHarness(opts => opts.purpose ? verified() : textChunks('answer'), {
      startup: opts => requestText(opts).includes('initial request') ? gate.promise : textChunks('revised handoff'),
    })
    await seed(agent)
    const goal = ctx.goals.create(agent, { objective: 'initial request' })
    await waitFor(() => adapter.startups.length)
    const pending = agent.session.snapshotEvents().filter(e => e.type.startsWith('compaction/'))
    assert.deepEqual(pending.map(e => e.type), ['compaction/start'])
    ctx.goals.edit(agent, goal, { objective: 'revised scope' })
    try {
      assert.ok(adapter.startups[0].signal.aborted)
      await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    } finally {
      gate.resolve(textChunks('stale startup'))
    }
    assert.equal(adapter.startups.length, 2)
    assert.equal(adapter.requests.length, 3)
    const lifecycle = agent.session.snapshotEvents().filter(e => e.type.startsWith('compaction/'))
    assert.deepEqual(lifecycle.map(e => e.type), [
      'compaction/start', 'compaction/summary', 'compaction/end',
      'compaction/start', 'compaction/summary', 'compaction/end',
    ])
    assert.ok(lifecycle.slice(0, 3).every(e => e.data.compactionId === pending[0].data.compactionId))
    assert.equal(lifecycle[3].data.turn, null)
    assert.notEqual(lifecycle[3].data.compactionId, pending[0].data.compactionId)
    const checkpoint = agent.session.eventAt(lifecycle[1].seq + 1)
    assert.deepEqual(checkpoint.sourceEventSeqs.slice(0, 2), [pending[0].seq, lifecycle[1].seq])
    assert.match(requestText(adapter.requests[1]), /revised handoff/)
    assert.match(requestText(adapter.requests[1]), /revised scope/)
    assert.doesNotMatch(requestText(adapter.requests[1]), /initial request|stale startup/)
    assert.equal(agent.session.snapshotEvents().filter(e => e.type === 'compaction/summary').length, 2)
  })

  it('keeps history and disarms on invalid startup output', async () => {
    const { ctx, agent, adapter } = await createRealHarness(opts => opts.purpose === 'goal-verifier' ? verified() : textChunks('old answer'), {
      startup: () => toolCallChunks('forbidden', 'get_goal', {}),
    })
    await seed(agent)
    const before = agent.session.deriveMessages()
    ctx.goals.create(agent, { objective: 'new work' })
    await waitFor(() => ctx.goals.get(agent)?.activation === 'disarmed')
    assert.deepEqual(agent.session.deriveMessages(), before)
    const lifecycle = agent.session.snapshotEvents().filter(e => e.type.startsWith('compaction/'))
    assert.deepEqual(lifecycle.map(e => e.type), ['compaction/start', 'compaction/end'])
    assert.equal(lifecycle[0].data.compactionId, lifecycle[1].data.compactionId)
    assert.ok(lifecycle[1].data.error)
    assert.equal(adapter.requests.length, 1)
    assert.equal(adapter.summaries.length, 0)
    assert.equal(adapter.startups.length, 2)
    adapter.startup = () => textChunks('restored prior work')
    await waitFor(() => agent.status === 'idle')
    ctx.goals.resume(agent, ctx.goals.get(agent))
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(adapter.startups.length, 3)
  })

  it('discards a delayed startup handoff on clear and starts the replacement without waiting', async () => {
    const gate = Promise.withResolvers()
    const { ctx, agent, adapter } = await createRealHarness(opts => opts.purpose ? verified() : textChunks('answer'), {
      startup: opts => requestText(opts).includes('withdrawn scope') ? gate.promise : textChunks('current evidence'),
    })
    await seed(agent)
    const previous = ctx.goals.create(agent, { objective: 'withdrawn scope' })
    await waitFor(() => adapter.startups.length)
    ctx.goals.clear(agent, previous)
    ctx.goals.create(agent, { objective: 'replacement scope' })
    try {
      assert.ok(adapter.startups[0].signal.aborted)
      await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    } finally {
      gate.resolve(textChunks('obsolete handoff'))
    }
    assert.equal(adapter.startups.length, 2)
    const lifecycle = agent.session.snapshotEvents().filter(e => e.type.startsWith('compaction/'))
    assert.deepEqual(lifecycle.map(e => e.type), [
      'compaction/start', 'compaction/end', 'compaction/start', 'compaction/summary', 'compaction/end',
      'compaction/start', 'compaction/summary', 'compaction/end',
    ])
    assert.ok(lifecycle[1].data.error)
    assert.equal(lifecycle[0].data.compactionId, lifecycle[1].data.compactionId)
    assert.notEqual(lifecycle[0].data.compactionId, lifecycle[2].data.compactionId)
    assert.match(requestText(adapter.requests[1]), /current evidence/)
    assert.doesNotMatch(requestText(adapter.requests[1]), /obsolete handoff|withdrawn scope/)
    assert.equal(agent.session.snapshotEvents().filter(e => e.type === 'compaction/summary').length, 2)
  })
})

describe('goal turn-end context pressure', () => {
  it('keeps custom summarizers and durable user messages intact', () => {
    for (const message of [
      { role: 'user', content: [{ type: 'text', text: 'My custom summary instructions' }] },
      createUserMessage({ source: { kind: 'user' }, content: [
        { type: 'text', text: 'You are performing a CONTEXT CHECKPOINT COMPACTION. Quoted text' },
      ] }),
    ]) {
      const messages = [message]
      const request = { messages }
      useGoalCheckpoint(request)
      assert.equal(request.messages, messages)
    }
  })

  it('applies the Goal checkpoint to native mid-turn pressure only while the goal is active', async () => {
    let step = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose === 'compaction') return textChunks('saved evidence')
      if (opts.purpose === 'goal-verifier') return verified()
      return ++step % 3 ? toolCallChunks('large-' + step, 'large_result', {}) : textChunks('checked')
    }, { compression: {} })
    // A pressure-triggering pair must leave a small enough protected tool tail.
    registerAction(ctx, 'large_result', async () =>
      'data'.repeat(7000 - (step % 3 === 1 ? ctx.tokenMeter.measure(agent.session).totalTokens : 0)))
    ctx.goals.create(agent, { objective: 'inspect the state' })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'ordinary chat' }] }))
    await agent.whenIdle()
    assert.deepEqual(adapter.requests.map(r => r.purpose ?? 'work'),
      ['work', 'work', 'compaction', 'work', 'goal-verifier', 'work', 'work', 'compaction', 'work'])
    const first = adapter.requests[2]
    assert.equal(first.messages.at(-1).content[0].text, GOAL_CHECKPOINT)
    assert.deepEqual(first.tools, adapter.requests[0].tools)
    assert.deepEqual(first.messages.slice(0, adapter.requests[0].messages.length), adapter.requests[0].messages)
    assert.match(adapter.requests[7].messages.at(-1).content[0].text, /CONTEXT CHECKPOINT COMPACTION/)
    assert.ok(!requestText({ messages: agent.session.deriveMessages() }).includes(GOAL_CHECKPOINT))
  })

  it('uses the same checkpoint instruction on provider overflow and retries the work', async () => {
    let step = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose === 'compaction') return textChunks('overflow checkpoint')
      if (opts.purpose === 'goal-verifier') return verified()
      if (++step === 1) return toolCallChunks('result', 'read_state', {})
      if (step === 2) return [{ type: 'finish', reason: { kind: 'error',
        failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'provider rejected context' } } }]
      return textChunks('verified after recovery')
    }, { compression: {} })
    registerAction(ctx, 'read_state', async () => 'state')
    ctx.goals.create(agent, { objective: 'recover and inspect ' + 'details '.repeat(500) })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.deepEqual(adapter.requests.map(r => r.purpose ?? 'work'),
      ['work', 'work', 'compaction', 'work', 'goal-verifier'])
    assert.equal(adapter.requests[2].messages.at(-1).content[0].text, GOAL_CHECKPOINT)
    assert.match(requestText(adapter.requests[3]), /overflow checkpoint/)
  })

  it('keeps manual compaction on the host prompt even during an armed goal', async () => {
    const items = []
    const { ctx, agent, adapter, routes } = await createRealHarness(opts =>
      textChunks(opts.purpose === 'compaction' ? 'manual checkpoint' : 'monitoring'),
    { compression: {}, schedule: { list: async () => ({ items, total: items.length }) } })
    items.push({ id: 'monitor', title: 'monitor', status: 'active', scheduledAt: '2026-12-11T19:00:00Z',
      scheduledAtLocal: '2026-12-11 13:00:00', target: { kind: 'session', sessionId: agent.session.id } })
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'history '.repeat(500) }] }))
    await agent.whenIdle()
    ctx.goals.create(agent, { objective: 'monitor the scheduled task' })
    await waitFor(async () => (await fetchStatus(routes, agent.session.id)).body.phase === 'waiting')
    assert.equal(ctx.goals.get(agent).activation, 'armed')
    await ctx.compaction.compactNow(agent, new AbortController().signal)
    const summary = adapter.requests.find(r => r.purpose === 'compaction')
    assert.match(summary.messages.at(-1).content[0].text, /CONTEXT CHECKPOINT COMPACTION/)
  })

  it('replays the actual final request prefix, then keeps only the verified handoff in the new surface', async () => {
    let step = 0, reviews = 0
    const { ctx, agent, adapter, routes } = await createRealHarness(opts => {
      if (opts.purpose === 'goal-verifier') return ++reviews === 1 ? resumeWork() : verified()
      if (++step === 1) return toolCallChunks('inspect', 'read_state', {})
      return textChunks(step === 2 ? 'old final answer' : 'new final answer')
    }, { compression: { auto: false, maxTokens: 8096 }, isolatedCompression: true })
    registerAction(ctx, 'read_state', async () => 'sensitive raw result')
    ctx.goals.create(agent, { objective: 'Fix the export. At delivery include a sample comparison table.' })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    const [first, last, summary, review, next, secondSummary, secondReview] = adapter.all
    assert.deepEqual(adapter.all.map(r => r.purpose ?? 'work'),
      ['work','work','compaction','goal-verifier','work','compaction','goal-verifier'])
    assert.equal(adapter.summaries.length, 2)
    assert.deepEqual(summary.messages.slice(0, -1), last.messages)
    assert.deepEqual(summary.tools, first.tools)
    assert.deepEqual(summary.toolHistory, last.toolHistory)
    assert.equal(summary.system, last.system)
    assert.equal(summary.maxTokens, 8096)
    assert.equal(summary.messages.at(-1).content[0].text, GOAL_WORK_SUMMARY)
    assert.deepEqual(secondSummary.messages.slice(0, -1), next.messages)
    assert.match(requestText(summary), /sensitive raw result/)
    assert.match(requestText(review), /private work evidence/)
    assert.match(requestText(review), /old final answer/)
    assert.doesNotMatch(requestText(review), /sensitive raw result/)
    assert.equal(requestText(next).match(/finish checks/g).length, 1)
    assert.match(requestText(next), /<goal_execution>\nResume the full objective.*Do not send a final answer to report progress while useful authorized work remains\.\n<\/goal_execution>/)
    assert.equal(requestText(next).match(/sample comparison table/g).length, 1)
    assert.match(review.system, /all remaining outcomes.*later priorities and requested deliverables/)
    assert.doesNotMatch(requestText(next), /Treat any working handoff|Begin the active goal/)
    assert.equal(objectives(next).length, 1)
    assert.doesNotMatch(requestText(next), /old final answer|sensitive raw result|private work evidence|Round:/)
    assert.equal(next.messages.some(m => m.role === 'tool' || m.role === 'assistant'), false)
    assert.doesNotMatch(requestText(secondReview), /finish checks/)
    assert.equal(requestText(secondReview).match(/private work evidence/g).length, 2)
    assert.ok(agent.session.snapshotEvents().some(e => e.type === 'tool/result'))
    assert.equal(agent.session.snapshotEvents().filter(e => e.type === 'compaction/summary').length, 2)
    assert.doesNotMatch(JSON.stringify((await fetchStatus(routes, agent.id)).body), /private work evidence/)
  })

  it('commits only the last reviewed prefix before ordinary chat, preserving the exact final message', async () => {
    let reviews = 0, steps = 0, summaries = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose === 'goal-verifier') return ++reviews === 1 ? resumeWork() : verified()
      if (++steps === 2) return toolCallChunks('check', 'read_state', {})
      return textChunks(steps === 1 ? 'previous reply' : 'delivered answer')
    }, { summarize: () => textChunks('work evidence ' + ++summaries) })
    registerAction(ctx, 'read_state', async () => 'raw observations')
    ctx.goals.create(agent, { objective: 'check and deliver' })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    const events = agent.session.snapshotEvents()
    const answer = events.findLast(e => e.type === 'assistant/message')
    const checkpoint = events.findLast(e => e.type === 'user/message' && e.data.source.kind === 'compact-checkpoint')
    const summary = events.findLast(e => e.type === 'compaction/summary')
    assert.equal(events.findLast(e => e.type === 'compaction/start').data.turn, null)
    assert.equal(summary.data.summary[0].text, 'work evidence 2')
    assert.equal(summary.data.model, adapter.summaries.at(-1).model)
    assert.equal(checkpoint.surfaceOp.op, 'replace')
    assert.ok(summary.data.shadowedSeqs.includes(events.findLast(e => e.type === 'tool/result').seq))
    assert.ok(!summary.data.shadowedSeqs.includes(answer.seq))
    assert.deepEqual(agent.session.surface.nodes.slice(-2), [checkpoint.seq, answer.seq])
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'explain the result' }] }))
    await agent.whenIdle()
    const next = adapter.all.at(-1)
    assert.equal(next.messages.find(m => m.role === 'assistant').id, answer.data.message.id)
    assert.match(requestText(next), /work evidence 2.*delivered answer.*explain the result/s)
    assert.doesNotMatch(requestText(next), /previous reply|raw observations|finish checks|work evidence 1|goal_objective|goal_execution/)
    assert.equal(summaries, 2)
    assert.equal(reviews, 2)
    ctx.goals.create(agent, { objective: 'another task' })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(adapter.startups.length, 1)
    assert.match(requestText(adapter.startups[0]), /work evidence 2.*delivered answer/s)
    assert.doesNotMatch(requestText(adapter.startups[0]), /raw observations|previous reply/)
  })

  it('preserves a newer manual checkpoint when retrying an earlier review', async () => {
    let retry = false
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose === 'goal-verifier') return retry ? verified() : textChunks('invalid')
      if (opts.purpose === 'compaction') return textChunks('newer manual checkpoint')
      return textChunks('final result '.repeat(80))
    }, { compression: { auto: false } })
    ctx.goals.create(agent, { objective: 'inspect and test' })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'blocked')
    await ctx.compaction.compactNow(agent, new AbortController().signal)
    const before = agent.session.deriveMessages()
    assert.match(requestText({ messages: before }), /newer manual checkpoint/)
    retry = true
    ctx.goals.resume(agent, ctx.goals.get(agent))
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(adapter.summaries.length, 1)
    assert.deepEqual(agent.session.deriveMessages(), before)
  })

  it('keeps work intact and disarms after summary failure', async () => {
    const { ctx, agent, adapter } = await createRealHarness(opts => opts.purpose === 'goal-verifier' ? verified() : textChunks('retain this final'),
      { summarize: () => new Error('summary service offline') })
    ctx.goals.create(agent, { objective: 'inspect work' })
    await waitFor(() => ctx.goals.get(agent)?.activation === 'disarmed')
    assert.equal(adapter.summaries.length, 2)
    assert.match(requestText({ messages: agent.session.deriveMessages() }), /retain this final/)
    assert.equal(adapter.requests.some(r => r.purpose === 'goal-verifier'), false)
    adapter.summarize = () => textChunks('recovered summary')
    ctx.goals.resume(agent, ctx.goals.get(agent))
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(adapter.summaries.length, 3)
    assert.equal(adapter.requests.length, 2)
    assert.match(requestText(adapter.requests.at(-1)), /recovered summary/)
  })

  it('continues with a fresh handoff after resuming a malformed verdict', async () => {
    let reviews = 0
    const { ctx, agent, adapter, routes } = await createRealHarness(opts => {
      if (opts.purpose !== 'goal-verifier') return textChunks('work')
      if (++reviews <= 2) return textChunks('invalid')
      return reviews === 3 ? resumeWork() : verified()
    })
    ctx.goals.create(agent, { objective: 'fix and verify' })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'blocked')
    ctx.goals.resume(agent, ctx.goals.get(agent))
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    const { body } = await fetchStatus(routes, agent.session.id)
    assert.deepEqual(body.verifications.map(v => [v.iteration, v.retryCount]), [[1, 0], [1, 1], [2, 0]])
    assert.equal(reviews, 4)
    assert.equal(adapter.summaries.length, 2)
    assert.equal(adapter.requests[3].purpose, 'goal-verifier')
    assert.match(requestText(adapter.requests[4]), /finish checks/)
  })

  it('retries truncation once then resumes verification from the saved summary', async () => {
    let calls = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose !== 'goal-verifier') return textChunks('work done')
      assert.equal(opts.maxTokens, undefined)
      if (++calls > 2) return verified()
      return [
        { type: 'usage', usage: { inputTokens: 11, cacheReadTokens: 73, outputTokens: 20, reasoningTokens: 15 } },
        { type: 'finish', reason: { kind: 'max-tokens' } },
      ]
    })
    ctx.goals.create(agent, { objective: 'inspect result' })
    await waitFor(() => ctx.goals.get(agent)?.activation === 'disarmed')
    assert.equal(calls, 2)
    const folder = join(fixtureHome, 'plugin', 'data', 'goal-verifier', 'errors')
    const logs = await waitFor(() => {
      if (!existsSync(folder)) return
      const file = readdirSync(folder).find(f => f.startsWith(agent.session.id))
      if (!file) return
      const rows = readFileSync(join(folder, file), 'utf8').trim().split('\n')
      if (rows.length === 2) return rows.map(row => JSON.parse(row))
    })
    assert.deepEqual(logs.map(r => [r.phase, r.finish, r.retry]), [
      ['verification', 'max-tokens', true], ['verification', 'max-tokens', false],
    ])
    assert.equal(logs[0].nonReasoningOutputTokens, 5)
    assert.equal(logs[1].usage.cacheReadTokens, 73)
    assert.doesNotMatch(JSON.stringify(logs), /inspect result|private work evidence|work done/)
    assert.deepEqual(adapter.requests[1].messages, adapter.requests[2].messages)
    ctx.goals.resume(agent, ctx.goals.get(agent))
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(calls, 3)
    assert.equal(adapter.summaries.length, 1)
    assert.equal(adapter.requests.length, 4)
    assert.match(requestText(adapter.requests.at(-1)), /private work evidence/)
    assert.match(requestText(adapter.requests.at(-1)), /work done/)
    const checkpoint = agent.session.deriveMessages().find(m => m.source.kind === 'compact-checkpoint')
    assert.equal(checkpoint.content[0].text, 'private work evidence')
    assert.equal(agent.session.snapshotEvents().filter(e => e.type === 'compaction/summary').length, 1)
  })
})

describe('goal changes at request boundaries', () => {
  it('aborts a stale review and starts the edited objective without old feedback', async () => {
    let signal
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (!opts.purpose) return textChunks('delivered')
      if (signal) return verified()
      signal = opts.signal
      return 'hang'
    })
    ctx.goals.create(agent, { objective: 'original task' })
    await waitFor(() => signal)
    ctx.goals.edit(agent, ctx.goals.get(agent), { objective: 'replacement task' })
    await waitFor(() => ctx.goals.get(agent).phase === 'complete')
    assert.ok(signal.aborted)
    const work = adapter.requests.filter(x => !x.purpose)
    assert.equal(work.length, 2)
    assert.match(requestText(work[1]), /replacement task/)
    assert.doesNotMatch(requestText(work[1]), /Next action:/)
    assert.deepEqual(JSON.parse(requestText(adapter.requests.at(-1))).conversation.map(e => e.kind),
      ['create', 'assistant_final', 'edit', 'work_summary', 'assistant_final'])
  })

  it('never sends a pending edit after pause and restores the latest objective only on resume', async () => {
    let release
    const pending = new Promise(resolve => { release = resolve })
    let started = false
    let turns = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose) return verified()
      return ++turns === 1 ? toolCallChunks('pause-call', 'pending_operation', {}) : textChunks('finished')
    })
    registerAction(ctx, 'pending_operation', async () => {
      started = true
      await pending
      return 'finished'
    })
    ctx.goals.create(agent, { objective: 'initial scope' })
    await waitFor(() => started)
    const edited = ctx.goals.edit(agent, ctx.goals.get(agent), { objective: 'revised scope' })
    ctx.goals.pause(agent, edited)
    release()
    await agent.whenIdle()
    assert.equal(adapter.requests.length, 1)
    assert.equal(ctx.goals.get(agent).phase, 'paused')
    ctx.goals.resume(agent, ctx.goals.get(agent))
    await waitFor(() => ctx.goals.get(agent).phase === 'complete')
    assert.equal(requestText(adapter.requests[1]).match(/revised scope/g).length, 1)
  })

  it('cancels a running summary on pause without rearming or verifying', async () => {
    let summary
    const { ctx, agent, adapter } = await createRealHarness(() => textChunks('last answer'), {
      summarize: opts => new Promise(resolve => {
        summary = opts.signal
        summary.addEventListener('abort', () => resolve(textChunks('late summary')))
      }),
    })
    ctx.goals.create(agent, { objective: 'summarize this work' })
    await waitFor(() => summary)
    ctx.goals.pause(agent, ctx.goals.get(agent))
    await agent.whenIdle()
    assert.ok(summary.aborted)
    assert.equal(ctx.goals.get(agent).phase, 'paused')
    assert.equal(adapter.all.length, 2)
    assert.equal(agent.session.snapshotEvents().filter(e => e.type === 'compaction/end').length, 0)
  })

  it('reuses retained goal context after restoring delivery state and ignores unrelated replacements', async () => {
    const { ObjectiveDelivery } = await import('../lib/objective.js')
    const { ctx, agent } = await createRealHarness(opts => opts.purpose
      ? textChunks('{"decision":"blocked","reason":"needs input","continuationPrompt":""}') : textChunks('answer'))
    const task = ctx.goals.create(agent, { objective: 'one copy' })
    await waitFor(() => ctx.goals.get(agent).phase === 'blocked')
    const restored = new ObjectiveDelivery()
    assert.equal(restored.propose(agent.session, task, false), undefined)
    const different = { ...task, id: 'different' }
    assert.match(restored.propose(agent.session, different, true).content[0].text, /one copy/)
    assert.equal(restored.propose(agent.session, task, false), undefined)
    assert.equal(restored.propose(agent.session, { ...task, revision: 2 }, false), undefined)
  })
})

it('delivers a goal edited during idle maintenance once the manual compaction lock closes', async () => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const { ctx, agent, adapter } = await createRealHarness(async opts => {
    if (opts.purpose === 'compaction') {
      started.resolve()
      await release.promise
      return textChunks('short checkpoint')
    }
    if (opts.purpose === 'goal-verifier') return verified()
    return textChunks('finished')
  }, { compression: {} })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'old context '.repeat(500) }], source: { kind: 'user' } }))
  await agent.whenIdle()
  const compacting = ctx.compaction.compactNow(agent, new AbortController().signal)
  await started.promise
  const goal = ctx.goals.create(agent, { objective: 'intermediate scope' })
  ctx.goals.edit(agent, goal, { objective: 'final scope' })
  release.resolve()
  await compacting
  await waitFor(() => ctx.goals.get(agent).phase === 'complete', 1500)
  assert.equal(ctx.goals.get(agent).roundsStarted, 1)
  const requests = adapter.requests.filter(x => !x.purpose)
  assert.equal(requests.length, 2)
  assert.equal(adapter.startups.length, 1)
  assert.match(requestText(adapter.startups[0]), /short checkpoint/)
  assert.match(adapter.startups[0].messages.at(-1).content[0].text, /final scope/)
  assert.match(requestText(requests[1]), /relevant previous evidence/)
  assert.doesNotMatch(requestText(requests[1]), /short checkpoint/)
  assert.match(requestText(requests[1]), /final scope/)
  assert.doesNotMatch(requestText(requests[1]), /intermediate scope/)
})

describe('isolated user steering', () => {
  const human = text => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })

  it('coalesces real messages, isolates the interpreter and applies the revision before verification', async () => {
    let step = 0
    const gate = Promise.withResolvers()
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose === 'goal-verifier') return verified()
      if (++step === 1) return toolCallChunks('record', 'inspect_inputs', {})
      return textChunks('visible result ' + step)
    }, { adjust: async () => {
      await gate.promise
      const chunks = textChunks(JSON.stringify({ decision: 'update', objective: 'Use simulator only' }))
      chunks.splice(-1, 0, { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 30, totalTokens: 45 } })
      return chunks
    } })
    registerAction(ctx, 'inspect_inputs', async () => {
      agent.inject(human('Move the files to simulator.'))
      agent.inject(human('Only work in that directory.'))
      return 'PRIVATE TOOL RESPONSE'
    })
    ctx.goals.create(agent, { objective: 'Repair existing model' })
    await waitFor(() => adapter.adjustments.length)
    const req = adapter.adjustments[0]
    assert.equal(req.messages.length, 1)
    assert.equal(req.messages[0].role, 'user')
    assert.deepEqual(JSON.parse(requestText(req)), {
      currentObjective: 'Repair existing model',
      newUserMessages: ['Move the files to simulator.', 'Only work in that directory.'],
    })
    assert.equal(req.sessionId, undefined)
    assert.equal(req.toolHistory, undefined)
    assert.deepEqual(req.tools, [])
    assert.doesNotMatch(req.system, /Active Goal execution|completion verifier|PRIVATE TOOL RESPONSE/)
    assert.equal(adapter.summaries.length, 0)
    assert.match(requestText(adapter.requests[1]), /Move the files/)
    gate.resolve()
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(adapter.adjustments.length, 1)
    assert.equal(ctx.goals.get(agent).objective, 'Use simulator only')
    const record = await adjustmentRecord(agent)
    assert.equal(record.messageIds.length, 2)
    assert.equal(record.goalId, ctx.goals.get(agent).id)
    assert.equal(record.revision, 1)
    assert.equal(record.appliedRevision, 2)
    assert.equal(record.provider, 'mock')
    assert.equal(record.model, req.model)
    assert.equal(record.decision, 'update')
    assert.equal(record.outcome, 'updated')
    assert.deepEqual(record.usage, { inputTokens: 10, outputTokens: 5, cacheReadTokens: 30, totalTokens: 45 })
    assert.doesNotMatch(JSON.stringify(record), /simulator|directory|Repair existing|PRIVATE TOOL/)
    assert.match(requestText(adapter.requests[2]), /Use simulator only/)
    const review = adapter.requests.at(-1)
    assert.equal(review.purpose, 'goal-verifier')
    assert.equal(review.model, req.model)
    const evidence = JSON.parse(requestText(review))
    assert.equal(evidence.goal.objective, 'Use simulator only')
    assert.deepEqual(evidence.conversation.map(x => x.kind), ['create', 'user', 'user', 'edit', 'work_summary', 'assistant_final'])
    assert.doesNotMatch(requestText(review), /visible result 2|PRIVATE TOOL RESPONSE/)
    assert.equal(adapter.summaries.length, 1)
    assert.ok(!agent.session.snapshotEvents().some(e => JSON.stringify(e).includes(req.system)))
  })

  for (const [firstResult, separateCorrections] of [
    ['{"decision":"update","objective":"intermediate objective"}', false],
    ['{"decision":"unchanged","objective":""}', false],
    ['bad result', true],
  ]) {
    it('finishes the merged adjustment before a cancelled adapter returns ' + firstResult, async () => {
      const gate = Promise.withResolvers()
      const messages = ['Use Python.', 'Correction, use Rust.', 'Only for the CLI.']
      let step = 0
      const { ctx, agent, adapter } = await createRealHarness(async opts => {
        if (opts.purpose === 'goal-verifier') return verified()
        if (++step === 1) return toolCallChunks('initial', 'initial_input', {})
        if (step === 2) {
          await waitFor(() => adapter.adjustments.length === 1)
          return toolCallChunks('correction', 'correct_input', {})
        }
        if (step === 3 && separateCorrections) {
          await waitFor(() => adapter.adjustments.length === 2)
          return toolCallChunks('clarification', 'clarify_input', {})
        }
        return textChunks('done')
      }, { adjust: async () => {
        if (adapter.adjustments.length <= (separateCorrections ? 2 : 1)) {
          await gate.promise
          return textChunks(firstResult)
        }
        return textChunks('{"decision":"update","objective":"Rust CLI"}')
      } })
      registerAction(ctx, 'initial_input', async () => {
        agent.inject(human(messages[0]))
        return 'ok'
      })
      registerAction(ctx, 'correct_input', async () => {
        agent.inject(human(messages[1]))
        if (!separateCorrections) agent.inject(human(messages[2]))
        return 'ok'
      })
      registerAction(ctx, 'clarify_input', async () => {
        agent.inject(human(messages[2]))
        return 'ok'
      })
      ctx.goals.create(agent, { objective: 'Build CLI' })
      const cancelled = separateCorrections ? 2 : 1
      await waitFor(() => step >= cancelled + 2)
      assert.match(requestText(adapter.requests[cancelled + 1]), /Only for the CLI/)
      for (const req of adapter.adjustments.slice(0, cancelled)) assert.equal(req.signal.aborted, true)
      try {
        await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
      } finally {
        gate.resolve()
      }
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(adapter.adjustments.map(req => JSON.parse(requestText(req))), [
        { currentObjective: 'Build CLI', newUserMessages: messages.slice(0, 1) },
        ...(separateCorrections ? [{ currentObjective: 'Build CLI', newUserMessages: messages.slice(0, 2) }] : []),
        { currentObjective: 'Build CLI', newUserMessages: messages },
      ])
      assert.equal(ctx.goals.get(agent).objective, 'Rust CLI')
      const events = agent.session.snapshotEvents()
      assert.doesNotMatch(JSON.stringify(events), /intermediate objective/)
      const ids = events.filter(e => e.type === 'user/message' && e.data.source.kind === 'user').map(e => e.data.id)
      assert.equal(ids.length, 3)
      const path = adjustmentLogPath(agent.session.id)
      const records = await waitFor(() => {
        if (!existsSync(path)) return
        const lines = readFileSync(path, 'utf8').trim().split('\n')
        if (lines.length === cancelled + 1) return lines.map(line => JSON.parse(line))
      })
      assert.deepEqual(records.map(r => [r.messageIds, r.revision, r.appliedRevision, r.outcome]), [
        [ids.slice(0, 1), 1, undefined, 'superseded'],
        ...(separateCorrections ? [[ids.slice(0, 2), 1, undefined, 'superseded']] : []),
        [ids, 1, 2, 'updated'],
      ])
    })
  }

  it('does not apply a stale adjustment after a manual edit or clear followed by a new goal', async () => {
    for (const replace of [false, true]) {
      const gate = Promise.withResolvers()
      let step = 0
      const { ctx, agent, adapter } = await createRealHarness(opts => {
        if (opts.purpose) return verified()
        return ++step === 1 ? toolCallChunks('input', 'steer', {}) : textChunks('done')
      }, { adjust: () => gate.promise })
      registerAction(ctx, 'steer', async () => {
        agent.inject(human('Change the scope.'))
        return 'ok'
      })
      const original = ctx.goals.create(agent, { objective: 'first scope' })
      await waitFor(() => adapter.adjustments.length)
      if (replace) {
        ctx.goals.clear(agent, original)
        ctx.goals.create(agent, { objective: 'new scope' })
      } else {
        ctx.goals.edit(agent, original, { objective: 'new scope' })
      }
      assert.ok(adapter.adjustments[0].signal.aborted)
      gate.resolve(textChunks('{"decision":"update","objective":"stale"}'))
      await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
      assert.equal(ctx.goals.get(agent).objective, 'new scope')
      const record = await adjustmentRecord(agent)
      assert.equal(record.goalId, original.id)
      assert.equal(record.outcome, 'cancelled')
      assert.equal(record.appliedRevision, undefined)
      assert.doesNotMatch(requestText(adapter.requests.at(-1)), /stale/)
    }
  })

  it('keeps original input and objective after an invalid or unchanged adjustment', async () => {
    for (const output of ['bad result', '{"decision":"unchanged","objective":""}']) {
      let step = 0
      const { ctx, agent, adapter } = await createRealHarness(opts => {
        if (opts.purpose) return verified()
        return ++step === 1 ? toolCallChunks('input', 'question', {}) : textChunks('details')
      }, { adjust: () => textChunks(output) })
      registerAction(ctx, 'question', async () => {
        agent.inject(human('What is the status?'))
        return 'ok'
      })
      ctx.goals.create(agent, { objective: 'unchanged' })
      await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
      assert.equal(ctx.goals.get(agent).objective, 'unchanged')
      assert.equal(adapter.adjustments.length, 1)
      assert.match(requestText(adapter.requests.at(-1)), /What is the status/)
      const record = await adjustmentRecord(agent)
      assert.equal(record.outcome, output === 'bad result' ? 'invalid_output' : 'unchanged')
      assert.equal(record.decision, output === 'bad result' ? undefined : 'unchanged')
      assert.equal(record.usage, null)
      assert.doesNotMatch(JSON.stringify(record), /What is the status|bad result/)
    }
  })
})

describe('handoff safety', () => {
  it('never replaces history for an empty continuation or a legacy next action', async () => {
    for (const payload of [{ continuationPrompt: '  ' }, { nextAction: 'run tests' }]) {
      const { ctx, agent } = await createRealHarness(opts => opts.purpose
        ? textChunks(JSON.stringify({ decision: 'continue', reason: 'open', ...payload })) : textChunks('preserved final'))
      ctx.goals.create(agent, { objective: 'review' })
      await waitFor(() => ctx.goals.get(agent)?.phase === 'blocked')
      assert.equal(ctx.goals.get(agent).blockedReason.code, 'verifier-invalid-output')
      assert.match(requestText({ messages: agent.session.deriveMessages() }), /preserved final/)
      assert.equal(agent.session.snapshotEvents().some(e => e.type === 'compaction/start'), false)
    }
  })

  it('cancels a stale summary before reviewing an edited goal', async () => {
    const gate = Promise.withResolvers()
    const { ctx, agent, adapter } = await createRealHarness(opts => opts.purpose ? verified() : textChunks('result'), {
      summarize: opts => requestText(opts).includes('updated requirements') ? textChunks('current evidence') : gate.promise,
    })
    const original = ctx.goals.create(agent, { objective: 'previous requirements' })
    await waitFor(() => adapter.summaries.length)
    ctx.goals.edit(agent, original, { objective: 'updated requirements' })
    assert.ok(adapter.summaries[0].signal.aborted)
    gate.resolve(textChunks('stale evidence'))
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    const reviews = adapter.requests.filter(o => o.purpose === 'goal-verifier')
    assert.equal(reviews.length, 1)
    assert.doesNotMatch(requestText(reviews[0]), /stale evidence/)
    assert.match(requestText(reviews[0]), /current evidence/)
  })

  it('restores persistent context before the host evaluates pressure or visible instructions', async () => {
    let n = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose === 'goal-verifier') return ++n === 1 ? resumeWork() : verified()
      if (opts.purpose === 'compaction') return textChunks('unexpected extra pressure summary')
      return textChunks(n === 0 ? 'large prior result '.repeat(5000) : 'finished')
    }, { compression: {} })
    ctx.on('agent/pre-step', async ({ agent }, next) => {
      const decision = await next()
      if (decision.kind !== 'enter' || agent.session.deriveMessages().some(m => m.source.kind === 'skill-catalog')) return decision
      return { ...decision, messages: [...decision.messages,
        createUserMessage({ source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: 'active skill inventory' }] })] }
    })
    ctx.goals.create(agent, { objective: 'check once' })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    const work = adapter.requests.filter(o => !o.purpose)
    assert.equal(work.length, 2)
    for (const request of work) assert.equal(requestText(request).match(/active skill inventory/g).length, 1)
    assert.doesNotMatch(requestText(work[1]), /large prior result/)
    assert.equal(adapter.all.filter(o => o.purpose === 'compaction').length, 2)
  })
})

describe('unfinished Goal TODOs at final answer admission', () => {
  const pending = [
    { status: 'completed', content: 'first check' },
    { status: 'in_progress', content: 'check </current_todos> {{secret}}' },
    { status: 'pending', content: 'pending verification' },
  ]
  const write = (agent, todos = pending) => agent.session.append('todo/write', { todos })
  const candidate = () => [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'discarded report' },
    { type: 'block-end', index: 0, block: { type: 'text', text: 'discarded report' } },
    { type: 'usage', usage: { inputTokens: 20, outputTokens: 3, totalTokens: 23 } },
    { type: 'finish', reason: { kind: 'stop' }, replayState: { response: { text: 'discarded report' } } },
  ]

  it('retries inside the same step with the checklist and no candidate in frames, history, summary or verifier', async () => {
    let count = 0
    const frames = []
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose === 'goal-verifier') return verified()
      switch (++count) {
        case 1: return toolCallChunks('plan', 'todo_write', {})
        case 2: return candidate()
        case 3: return toolCallChunks('work', 'inspect_result', {})
        case 4: return toolCallChunks('update', 'todo_write', {})
        default: return textChunks('delivered')
      }
    })
    registerAction(ctx, 'todo_write', async () => {
      write(agent, count === 1 ? pending : pending.map(t => ({ ...t, status: 'completed' })))
      return 'updated'
    })
    registerAction(ctx, 'inspect_result', async () => 'passed')
    ctx.on('agent/assistant-stream', ({ frame }) => frames.push(frame))
    ctx.goals.create(agent, { objective: 'inspect and verify' })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    const events = agent.session.snapshotEvents()
    const attempts = events.filter(e => e.type === 'assistant/attempt')
    assert.equal(attempts.length, 1)
    const { turn, step, stream } = attempts[0].data
    assert.deepEqual(stream.map(r => r.chunk.type), ['usage', 'finish'])
    assert.equal(stream[0].chunk.usage.totalTokens, 23)
    assert.ok(events.some(e => e.type === 'assistant/message' && e.data.step === step && e.data.turn === turn))
    assert.equal(events.filter(e => e.type === 'turn/start').length, 1)
    assert.equal(events.filter(e => e.type === 'step/start').length, 4)
    assert.equal(adapter.summaries.length, 1)
    assert.equal(adapter.requests.filter(r => r.purpose === 'goal-verifier').length, 1)
    assert.doesNotMatch(JSON.stringify([events, frames, adapter.all.map(r => r.messages)]), /discarded report/)
    const retry = adapter.requests[2]
    assert.deepEqual(retry.messages.slice(0, -1), adapter.requests[1].messages)
    assert.deepEqual(retry.tools, adapter.requests[1].tools)
    const notice = retry.messages.at(-1).content[0].text
    assert.match(notice, /first check.*&lt;\/current_todos&gt; {{secret}}.*in_progress.*pending verification/)
    assert.match(notice, /Take the next authorized action/)
    assert.match(notice, /Call todo_write.*existing IDs only.*in_progress.*Take the next authorized action/s)
    assert.equal(notice.match(/<current_todos>/g).length, 1)
    assert.equal(adapter.adjustments.length, 0)
    assert.doesNotMatch(requestText(adapter.requests.at(-1)), /pending verification/)
    assert.match(requestText(adapter.requests.at(-1)), /delivered/)
  })

  it('intercepts the real host request when Desktop has its own copy of dsh-llm', async () => {
    // Mirror a profile-local dependency alongside the host installation. All
    // other packages (including the actual AgentLoop) stay shared.
    const profile = mkdtempSync(join(fixtureHome, 'profile-'))
    const root = join(import.meta.dirname, '..')
    const plugin = join(profile, 'plugin')
    const llmRoot = dirname(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-llm/package.json')))
    const copy = join(plugin, 'node_modules', '@deepseek-ai', 'dsh-llm')
    cpSync(join(root, 'lib'), join(plugin, 'lib'), { recursive: true })
    cpSync(join(root, 'package.json'), join(plugin, 'package.json'))
    cpSync(join(llmRoot, 'lib'), join(copy, 'lib'), { recursive: true })
    cpSync(join(llmRoot, 'package.json'), join(copy, 'package.json'))
    symlinkSync(join(root, 'node_modules'), join(profile, 'node_modules'), 'junction')
    symlinkSync(dirname(dirname(llmRoot)), join(copy, 'node_modules'), 'junction')
    const local = await import(pathToFileURL(join(copy, 'lib/index.js')).href)
    const isolated = await import(pathToFileURL(join(plugin, 'lib/index.js')).href)
    let calls = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose === 'goal-verifier') return verified()
      if (++calls === 1) return candidate()
      if (calls === 2) return toolCallChunks('finish', 'finish_check', {})
      return textChunks('verified delivery')
    }, { plugin: isolated, checkpoint: true })
    registerAction(ctx, 'finish_check', async () => {
      write(agent, pending.map(t => ({ ...t, status: 'completed' })))
      return 'verified'
    })
    const identities = []
    ctx.on('llm/stream', (options, next) => {
      if (!options.purpose) identities.push([isAgentLoopRequest(options), local.isAgentLoopRequest(options)])
      return next()
    }, { prepend: true })
    ctx.goals.create(agent, { objective: 'check the profile' })
    write(agent)
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.deepEqual(identities, [[true, false], [true, false], [true, false]])
    const events = agent.session.snapshotEvents()
    const attempts = events.filter(e => e.type === 'assistant/attempt')
    assert.equal(attempts.length, 1)
    assert.equal(attempts[0].data.step, 1)
    assert.equal(events.filter(e => e.type === 'step/start').length, 2)
    assert.equal(events.filter(e => e.type === 'turn/start').length, 1)
    assert.match(requestText(adapter.requests[1]), /<current_todos>.*pending verification/s)
    assert.doesNotMatch(JSON.stringify([events, adapter.all.map(o => o.messages)]), /discarded report/)
    assert.equal(adapter.summaries.length, 1)
  })

  it('leaves same-session auxiliary streams alone even when they share a turn signal', async () => {
    let helper, duplicate, work = 0
    const { ctx, agent } = await createRealHarness(async options => {
      if (options.purpose === 'goal-verifier') return verified()
      if (options.temperature === 0.125 || requestText(options).includes('auxiliary request')) return textChunks('auxiliary response')
      if (++work === 1) {
        for (const stream of [helper, duplicate]) {
          const chunks = []
          for await (const chunk of stream) chunks.push(chunk)
          assert.equal(chunks.find(c => c.type === 'block-end')?.block.text, 'auxiliary response')
        }
        return candidate()
      }
      return textChunks('final result')
    })
    ctx.on('llm/stream', (request, next) => {
      if (!helper && isAgentLoopRequest(request)) {
        const messages = Object.freeze([createUserMessage({
          source: { kind: 'user' }, content: [{ type: 'text', text: 'auxiliary request' }],
        })])
        helper = ctx.llm.stream(Object.freeze({ ...request, messages }))
        duplicate = ctx.llm.stream(Object.freeze({ ...request, temperature: 0.125 }))
      }
      return next()
    }, { prepend: true })
    ctx.goals.create(agent, { objective: 'review' })
    write(agent)
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(work, 2)
    assert.equal(agent.session.snapshotEvents().filter(e => e.type === 'assistant/attempt').length, 1)
  })

  it('preserves text followed by tool calls and hands a repeated stop to the verifier', async () => {
    let n = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose) return verified()
      if (++n === 1) return [
        ...textChunks('normal progress').slice(0, 2),
        ...toolCallChunks('read', 'inspect_state', {}).slice(0, 2).map(c => ({ ...c, index: 1 })),
        { type: 'finish', reason: { kind: 'stop' } },
      ]
      return n === 2 ? candidate() : textChunks('requires user decision')
    })
    registerAction(ctx, 'inspect_state', async () => 'inspection result')
    ctx.goals.create(agent, { objective: 'inspect state' })
    write(agent)
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(n, 3)
    assert.match(requestText(adapter.requests[1]), /normal progress[\s\S]*inspection result/)
    assert.match(requestText(adapter.requests.at(-1)), /requires user decision/)
    assert.equal(agent.session.snapshotEvents().filter(e => e.type === 'assistant/attempt').length, 1)
  })

  it('leaves checklists from earlier goals and ordinary conversations alone', async () => {
    const { ctx, agent, adapter } = await createRealHarness(opts => opts.purpose ? verified() : textChunks('accepted'))
    write(agent)
    const original = ctx.goals.create(agent, { objective: 'old' })
    write(agent)
    ctx.goals.clear(agent, original)
    ctx.goals.create(agent, { objective: 'new' })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    write(agent)
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'ordinary' }] }))
    await agent.whenIdle()
    assert.equal(agent.session.snapshotEvents().filter(e => e.type === 'assistant/attempt').length, 0)
    assert.doesNotMatch(JSON.stringify(adapter.all.map(r => r.messages)), /pending verification/)
  })

  it('does not suppress a normal yield to a pending scheduled wakeup', async () => {
    const items = []
    const { ctx, agent, adapter, routes } = await createRealHarness(() => {
      items.push({ id: 'monitor', title: 'monitor', status: 'active', scheduledAt: '2026-12-11T19:00:00Z',
        scheduledAtLocal: '2026-12-11 13:00:00', target: { kind: 'session', sessionId: agent.session.id } })
      return textChunks('waiting for notification')
    }, { schedule: { list: async () => ({ items, total: items.length }) } })
    ctx.goals.create(agent, { objective: 'monitor the scheduled task' })
    write(agent)
    await waitFor(async () => (await fetchStatus(routes, agent.id)).body.phase === 'waiting')
    assert.equal(adapter.requests.length, 1)
    assert.match(requestText({ messages: agent.session.deriveMessages() }), /waiting for notification/)
  })
})

describe('Goal TODO retry boundaries', () => {
  const open = agent => agent.session.append('todo/write', {
    todos: [{ status: 'pending', content: 'unresolved checklist item' }],
  })
  const attempts = agent => agent.session.snapshotEvents().filter(e => e.type === 'assistant/attempt')

  it('lets a queued user steer run before considering another stop', async () => {
    let calls = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose) return verified()
      if (++calls === 1) {
        agent.inject(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'change direction' }] }))
        return textChunks('before steering')
      }
      agent.session.append('todo/write', { todos: [] })
      return textChunks('steering applied')
    })
    ctx.goals.create(agent, { objective: 'initial request' })
    open(agent)
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(calls, 2)
    assert.match(requestText(adapter.requests[1]), /change direction/)
    assert.doesNotMatch(requestText(adapter.requests[1]), /unresolved checklist item/)
    assert.equal(attempts(agent).length, 0)
  })

  it('does not retry against a checklist invalidated during generation', async () => {
    let calls = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose) return verified()
      if (++calls === 1) ctx.agents.withoutInitiator(() => ctx.goals.edit(agent, ctx.goals.get(agent), { objective: 'edited scope' }))
      return textChunks('result ' + calls)
    })
    ctx.goals.create(agent, { objective: 'old scope' })
    open(agent)
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(attempts(agent).length, 0)
    assert.match(requestText(adapter.requests[1]), /edited scope/)
    assert.doesNotMatch(requestText(adapter.requests[1]), /unresolved checklist item/)
  })

  it('recovers the same active checklist on resume and limits repeated tool and stop cycles', async () => {
    let calls = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose) return verified()
      calls++
      return calls % 2 === 0 && calls < 10
        ? toolCallChunks('check-' + calls, 'inspect_state', {})
        : textChunks('status ' + calls)
    })
    registerAction(ctx, 'inspect_state', async () => 'observed')
    const ref = ctx.goals.create(agent, { objective: 'check state' })
    open(agent)
    const paused = ctx.goals.pause(agent, ref)
    ctx.goals.resume(agent, paused)
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(attempts(agent).length, 3)
    assert.equal(calls, 7)
    assert.match(requestText(adapter.requests[1]), /unresolved checklist item/)
    assert.match(requestText(adapter.requests.at(-1)), /status 7/)
    assert.equal(adapter.summaries.length, 1)
  })

  it('restores retries after three distinct work steps even at the short limit, with an absolute turn limit', async () => {
    const actions = ['inspect_input', 'apply_change', 'verify_result']
    const script = [null, actions[0], null, actions[0], null]
    for (let i = 0; i < 7; i++) script.push(...actions, null)
    let calls = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose) return verified()
      const name = script[calls++]
      return name ? toolCallChunks('call-' + calls, name, {}) : textChunks('status ' + calls)
    })
    for (const name of actions) registerAction(ctx, name, async () => 'ok')
    ctx.goals.create(agent, { objective: 'verify each sample' })
    open(agent)
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(attempts(agent).length, 9)
    assert.equal(calls, script.length)
    assert.equal(adapter.summaries.length, 1)
    assert.ok(requestText(adapter.requests.at(-1)).includes('status ' + calls))
    assert.equal(agent.session.snapshotEvents().filter(e => e.type === 'turn/start').length, 1)
  })

  it('does not replenish the short limit by polling identical inputs in multiple steps', async () => {
    let calls = 0
    const { ctx, agent } = await createRealHarness(opts => {
      if (opts.purpose) return verified()
      return ++calls % 4 === 1 ? textChunks('status') : toolCallChunks('poll-' + calls, 'inspect_state', {})
    })
    registerAction(ctx, 'inspect_state', async () => 'unchanged')
    ctx.goals.create(agent, { objective: 'check state' })
    open(agent)
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(attempts(agent).length, 3)
    assert.equal(calls, 13)
  })

  it('checks actual PTC work and uses the revised checklist without crediting presentation or failed calls', async () => {
    let calls = 0
    const ptc = {
      language: 'typescript',
      resolve: request => ({ ...request, timeoutMs: 60_000 }),
      release: async () => {},
      async run({ bindings }) {
        const tools = bindings[0].functions
        if (calls === 2 || calls === 6) await tools.todo_write({})
        if (calls <= 4) await tools.inspect_result({ sample: calls })
        if (calls === 6) await tools.failed_check({}).catch(() => {})
        await tools.present({})
        return { output: [] }
      },
    }
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose) return verified()
      calls++
      if ([1, 5].includes(calls) || calls >= 7) return textChunks('report ' + calls)
      return toolCallChunks('call-' + calls, 'run_code', { code: 'inspect(' + calls + ')', description: 'check' })
    }, { ptc })
    registerAction(ctx, 'present', async () => 'shown')
    registerAction(ctx, 'failed_check', async () => { throw new Error('failed check') })
    registerAction(ctx, 'inspect_result', async () => 'ok')
    registerAction(ctx, 'todo_write', async () => {
      agent.session.append('todo/write', { todos: [
        { status: 'in_progress', content: 'verify input' }, { status: 'pending', content: 'verify output' },
      ] })
      return 'updated'
    })
    ctx.goals.create(agent, { objective: 'verify samples' })
    open(agent)
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    const dispatches = agent.session.snapshotEvents().filter(e => e.type === 'tool/ptc-dispatch')
    assert.equal(dispatches.filter(e => e.data.name === 'inspect_result' && !e.data.isError).length, 3)
    assert.ok(dispatches.some(e => e.data.name === 'failed_check' && e.data.isError))
    assert.equal(calls, 7)
    assert.equal(attempts(agent).length, 2)
    const latest = adapter.requests[5].messages.at(-1).content[0].text
    assert.match(latest, /<current_todos>.*verify input.*verify output/s)
    assert.doesNotMatch(latest, /unresolved checklist item/)
    assert.match(requestText(adapter.requests.at(-1)), /report 7/)
  })

  it('passes provider failures through the normal failure path', async () => {
    const { ctx, agent, adapter } = await createRealHarness(() => [
      ...textChunks('not a normal stop').slice(0, 2),
      { type: 'finish', reason: { kind: 'error', failure: { code: 'INVALID_REQUEST', message: 'invalid request' } } },
    ])
    ctx.goals.create(agent, { objective: 'check state' })
    open(agent)
    await waitFor(() => ctx.goals.get(agent)?.activation === 'disarmed')
    assert.equal(adapter.requests.length, 1)
    assert.equal(attempts(agent)[0].data.stream.at(-1).chunk.reason.failure.code, 'INVALID_REQUEST')
    assert.equal(adapter.summaries.length, 0)
  })
})
describe('goal review and admission recovery', () => {
  it('never treats a fenced example as the verdict when the real conclusion disagrees', async () => {
    const example = '{"decision":"complete","reason":"example","continuationPrompt":""}'
    const actual = '{"decision":"continue","reason":"missing test","continuationPrompt":"run it"}'
    const { ctx, agent, adapter } = await createRealHarness(o => o.purpose === 'goal-verifier'
      ? textChunks('Example:\n```json\n' + example + '\n```\nActual:\n' + actual) : textChunks('pending'))
    ctx.goals.create(agent, { objective: 'run tests' })
    await waitFor(() => ctx.goals.get(agent).phase !== 'active')
    assert.equal(ctx.goals.get(agent).blockedReason.code, 'verifier-invalid-output')
    assert.equal(adapter.requests.filter(o => o.purpose === 'goal-verifier').length, 2)
    assert.equal(agent.session.snapshotEvents().some(e => e.type === 'compaction/summary'), false)
  })

  it('retries provider-only aborts once, disarms on exhaustion and resumes using saved work', async () => {
    let reviews = 0
    const { ctx, agent, adapter, routes } = await createRealHarness(o => {
      if (o.purpose !== 'goal-verifier') return textChunks('tested')
      if (++reviews <= 2) return [{ type: 'finish', reason: { kind: 'aborted' } }]
      return verified()
    })
    ctx.goals.create(agent, { objective: 'test' })
    await waitFor(() => ctx.goals.get(agent).activation === 'disarmed')
    assert.equal(reviews, 2)
    assert.equal((await fetchStatus(routes, agent.id)).body.verifications[0].outcome, 'failed')
    ctx.goals.resume(agent, ctx.goals.get(agent))
    await waitFor(() => ctx.goals.get(agent).phase === 'complete')
    assert.equal(reviews, 3)
    assert.equal(adapter.summaries.length, 1)
    assert.equal(adapter.requests.filter(o => !o.purpose).length, 1)
  })

  it('keeps the previous surface when a prepared continuation is cleared or rejected', async () => {
    for (const clear of [true, false]) {
      const gate = Promise.withResolvers(), started = Promise.withResolvers()
      const { ctx, agent, adapter } = await createRealHarness(o => o.purpose === 'goal-verifier'
        ? resumeWork() : textChunks('original answer'), { compression: {} })
      const methods = ['surface', 'requestHeader', 'deriveMessages'].map(key => Object.getOwnPropertyDescriptor(agent.session, key))
      ctx.on('agent/pre-step', async ({ messages }, next) => {
        if (!messages.some(m => m.source.kind === 'goal' && m.source.round === 2)) return next()
        started.resolve()
        await gate.promise
        return clear ? next() : { kind: 'reject' }
      })
      ctx.goals.create(agent, { objective: 'start here' })
      await started.promise
      try {
        assert.match(requestText({ messages: agent.session.deriveMessages() }), /original answer/)
        if (clear) ctx.goals.clear(agent, ctx.goals.get(agent))
      } finally { gate.resolve() }
      await agent.whenIdle()
      if (!clear) assert.equal(ctx.goals.get(agent).blockedReason.code, 'prompt-rejected')
      assert.deepEqual(['surface', 'requestHeader', 'deriveMessages'].map(key => Object.getOwnPropertyDescriptor(agent.session, key)), methods)
      assert.ok(!agent.session.snapshotEvents().some(e => e.type === 'compaction/start'))
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'ordinary chat' }] }))
      await agent.whenIdle()
      const text = requestText(adapter.requests.at(-1))
      assert.match(text, /original answer.*verifier feedback as history.*ordinary chat/s)
      assert.doesNotMatch(text, /finish checks/)
    }
  })

  for (const withdraw of [false, true]) {
    it('cancels adjustment on steer insertion and resumes after ' + (withdraw ? 'withdrawal' : 'admission'), async () => {
      const human = text => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
      const work = Promise.withResolvers(), old = Promise.withResolvers()
      let steps = 0
      const { ctx, agent, adapter } = await createRealHarness(async o => {
        if (o.purpose === 'goal-verifier') return verified()
        if (++steps === 1) return toolCallChunks('initial', 'read_inputs', {})
        if (steps === 2) { await work.promise; return toolCallChunks('after', 'read_inputs', {}) }
        return textChunks('done')
      }, { adjust: async () => {
        if (adapter.adjustments.length === 1) await old.promise
        return textChunks(JSON.stringify({ decision: 'update', objective: adapter.adjustments.length === 1 ? 'stale' : 'correct' }))
      } })
      registerAction(ctx, 'read_inputs', async () => { if (steps === 1) agent.inject(human('initial')); return 'ok' })
      ctx.goals.create(agent, { objective: 'original' })
      await waitFor(() => adapter.adjustments.length === 1)
      const correction = human('correction')
      agent.steer(correction)
      try {
        assert.equal(adapter.adjustments[0].signal.aborted, true)
        old.resolve()
        await new Promise(resolve => setTimeout(resolve, 110))
        assert.equal(adapter.adjustments.length, 1)
        assert.equal(ctx.goals.get(agent).objective, 'original')
        if (withdraw) agent.inbox.remove(correction.id)
      } finally { old.resolve(); work.resolve() }
      await waitFor(() => ctx.goals.get(agent).phase === 'complete')
      assert.equal(adapter.adjustments.length, 2)
      assert.deepEqual(JSON.parse(requestText(adapter.adjustments[1])), {
        currentObjective: 'original', newUserMessages: withdraw ? ['initial'] : ['initial', 'correction'],
      })
      assert.equal(ctx.goals.get(agent).objective, 'correct')
    })
  }

  it('replays only the failed turn at its original boundary and reuses a successful later summary', async () => {
    let work = 0, retry = false
    const { ctx, agent, adapter } = await createRealHarness(o => {
      if (o.purpose === 'goal-verifier') return verified()
      if (++work === 1) agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'later work' }] }))
      return textChunks('answer ' + work)
    }, { compression: {}, summarize: o => {
      if (requestText(o).includes('later work')) return textChunks('second summary')
      return retry ? textChunks('first summary') : new Error('temporarily unavailable')
    } })
    ctx.goals.create(agent, { objective: 'inspect' })
    await waitFor(() => ctx.goals.get(agent).activation === 'disarmed')
    assert.equal(work, 2)
    assert.equal(adapter.summaries.length, 3)
    retry = true
    ctx.goals.resume(agent, ctx.goals.get(agent))
    await waitFor(() => ctx.goals.get(agent).phase === 'complete')
    assert.equal(adapter.summaries.length, 4)
    for (const prop of ['messages', 'tools', 'toolHistory', 'provider', 'model']) {
      assert.deepEqual(adapter.summaries.at(-1)[prop], adapter.summaries[0][prop])
    }
    const evidence = JSON.parse(requestText(adapter.requests.at(-1))).conversation
    assert.deepEqual(evidence.filter(e => e.kind === 'work_summary').map(e => e.text), ['first summary', 'second summary'])
    assert.equal(agent.session.deriveMessages().find(m => m.source.kind === 'compact-checkpoint').content[0].text, 'second summary')
  })

  it('checks the complete schedule list even after a transient failure on the second page', async () => {
    let tasks = [], pages = 0
    const { ctx, agent, adapter } = await createRealHarness(o => {
      if (o.purpose === 'goal-verifier') return verified()
      tasks = Array.from({ length: 501 }, (_, n) => ({ id: 'task-' + n, status: 'active', title: 'waiting',
        target: n === 500 ? { kind: 'session', sessionId: agent.id } : { kind: 'new' } }))
      return textChunks('waiting')
    }, { schedule: { async list({ offset, limit }) {
      if (offset === 500 && ++pages === 1) throw new Error('temporarily unavailable')
      return { items: tasks.slice(offset, offset + limit), total: tasks.length }
    } } })
    ctx.goals.create(agent, { objective: 'wait for notification' })
    await waitFor(() => pages === 2)
    assert.equal(adapter.requests.length, 1)
    tasks = []
    ctx.emit('schedule/changed')
    await waitFor(() => ctx.goals.get(agent).phase === 'complete')
    assert.equal(adapter.requests.length, 2)
  })
})

it('stops when the schedule host repeatedly returns an incomplete page instead of certifying the goal', async () => {
  let incomplete = false, reads = 0
  const { ctx, agent, adapter } = await createRealHarness(o => {
    if (o.purpose === 'goal-verifier') return verified()
    incomplete = true
    return textChunks('a scheduled task may remain')
  }, { schedule: { async list() {
    if (incomplete) reads++
    return { items: [], total: incomplete ? 1 : 0 }
  } } })
  ctx.goals.create(agent, { objective: 'check pending tasks' })
  await waitFor(() => ctx.goals.get(agent)?.activation === 'disarmed')
  assert.equal(reads, 2)
  assert.equal(ctx.goals.get(agent).phase, 'active')
  assert.equal(adapter.requests.some(o => o.purpose === 'goal-verifier'), false)
})

it('does not commit a withdrawn handoff while downstream request preparation is pending', async () => {
  const gate = Promise.withResolvers(), entered = Promise.withResolvers()
  const { ctx, agent, adapter } = await createRealHarness(o => o.purpose ? resumeWork() : textChunks('original answer'))
  ctx.on('agent/request', async ({ turn }, next) => {
    if (turn === 2) {
      entered.resolve()
      await gate.promise
    }
    return next()
  })
  ctx.goals.create(agent, { objective: 'review' })
  await entered.promise
  ctx.goals.clear(agent, ctx.goals.get(agent))
  gate.resolve()
  await agent.whenIdle()
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'chat now' }] }))
  await agent.whenIdle()
  const ordinary = requestText(adapter.requests.at(-1))
  assert.match(ordinary, /original answer.*chat now/s)
  assert.doesNotMatch(ordinary, /finish checks/)
  assert.equal(agent.session.snapshotEvents().some(e => e.type === 'compaction/summary'), false)
})

it('does not wake the agent when the host starts closing during schedule lookup', { timeout: 4000 }, async () => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const { ctx, agent, adapter } = await createRealHarness(() => textChunks('unexpected'), {
    schedule: { async list() {
      entered.resolve()
      await release.promise
      return { items: [], total: 0 }
    } },
  })
  const queued = []
  ctx.on('agent/inbox/inserted', ({ message }) => queued.push(message.source.kind))
  ctx.goals.create(agent, { objective: 'stop on shutdown' })
  await entered.promise
  const closing = ctx.fiber.dispose()
  contexts.pop()
  release.resolve()
  await closing
  assert.deepEqual(queued, [])
  assert.deepEqual(adapter.all, [])
})

describe('verifier-owned Goal plan', () => {
  const item = (id, content, status = 'pending', extra = {}) => ({ id, content, status, ...extra })
  const initial = [item('T1', 'test export'), item('T2', 'inspect hardware')]
  const json = response => textChunks(JSON.stringify(response))
  const write = (id, ...updates) => toolCallChunks(id, 'todo_write', { updates })
  const completed = id => ({ id, status: 'completed', evidence: 'checked ' + id })
  const blocked = id => ({ id, status: 'blocked', reason: 'hardware disconnected' })
  const terminal = (decision, todos) => json({ decision, todos, reason: 'checked evidence', continuationPrompt: '' })
  const payload = req => JSON.parse(req.messages[0].content[0].text)
  const snapshots = agent => agent.session.snapshotEvents().filter(e => e.type === 'todo/write').map(e => e.data.todos)
  it('shows only actual checklist planning between startup compaction and work, including retries', async () => {
    const compact = Promise.withResolvers(), plan = Promise.withResolvers()
    let attempts = 0
    const { ctx, agent, adapter, routes } = await createRealHarness(req => {
      if (req.purpose === 'goal-planner') return ++attempts === 1 ? json({ todos: [] }) : plan.promise
      return attempts === 0 ? textChunks('prior answer') : 'hang'
    }, { todo: true, startup: () => compact.promise })
    const status = async () => (await fetchStatus(routes, agent.id)).body
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'earlier' }] }))
    await agent.whenIdle()
    const goal = ctx.goals.create(agent, { objective: 'test planning' })
    await waitFor(() => adapter.startups.length)
    assert.equal((await status()).planning, undefined)
    compact.resolve(textChunks('prior evidence'))
    await waitFor(() => attempts === 2)
    const live = await status()
    assert.equal(live.phase, 'planning')
    assert.equal(live.planning.goalId, goal.id)
    assert.equal(live.planning.updating, false)
    assert.ok(live.planning.startedAt > 0)
    assert.deepEqual((await status()).planning, live.planning)
    assert.deepEqual(live.verifications, [])
    assert.doesNotMatch(JSON.stringify(live), /prior evidence|test planning/)
    plan.resolve(json({ todos: initial }))
    await waitFor(() => adapter.requests.filter(req => !req.purpose).length === 2)
    assert.equal((await status()).planning, undefined)
    assert.equal((await status()).phase, 'idle')
    ctx.goals.clear(agent, goal)
  })

  it('removes the live planning state when the goal is cleared during a pending request', async () => {
    const { ctx, agent, adapter, routes } = await createRealHarness(() => 'hang', { todo: true })
    const goal = ctx.goals.create(agent, { objective: 'cancel before work' })
    await waitFor(() => adapter.requests.length === 1)
    assert.equal((await fetchStatus(routes, agent.id)).body.phase, 'planning')
    ctx.goals.clear(agent, goal)
    const { body } = await fetchStatus(routes, agent.id)
    assert.ok(adapter.requests[0].signal.aborted)
    assert.equal(body.phase, 'idle')
    assert.equal(body.planning, undefined)
    assert.deepEqual(body.verifications, [])
  })

  it('clears planning progress on pause and distinguishes an edited checklist from a fresh goal', async () => {
    const { ctx, agent, adapter, routes } = await createRealHarness(req =>
      req.purpose === 'goal-planner' && !payload(req).previousTodos ? json({ todos: initial }) : 'hang',
    { todo: true })
    const status = async () => (await fetchStatus(routes, agent.id)).body
    ctx.goals.create(agent, { objective: 'initial objective' })
    await waitFor(() => adapter.requests.some(req => !req.purpose))
    ctx.goals.pause(agent, ctx.goals.get(agent))
    await agent.whenIdle()
    ctx.goals.edit(agent, ctx.goals.get(agent), { objective: 'changed objective' })
    if (ctx.goals.get(agent).phase === 'paused') ctx.goals.resume(agent, ctx.goals.get(agent))
    await waitFor(() => adapter.requests.filter(req => req.purpose === 'goal-planner').length === 2)
    assert.equal((await status()).planning.updating, true)
    ctx.goals.pause(agent, ctx.goals.get(agent))
    assert.equal((await status()).planning, undefined)
    await agent.whenIdle()
    ctx.goals.clear(agent, ctx.goals.get(agent))
    assert.equal((await status()).phase, 'idle')
  })

  it('reviews a batch before the next step, preserves confirmed blockers and exposes edits exactly once', async () => {
    let n = 0
    const { ctx, agent, adapter } = await createRealHarness(req => {
      if (req.purpose === 'goal-planner') return json({ todos: initial })
      if (req.purpose === 'goal-block-review') return json({ reviews: [
        { id: 'T1', decision: 'actionable', reason: 'use offline fixture', content: 'test export offline' },
        { id: 'T2', decision: 'confirmed', reason: 'physical device required' },
      ] })
      if (req.purpose === 'goal-verifier') return terminal('blocked', payload(req).goal.todos)
      if (++n === 1) return write('batch', blocked('T1'), blocked('T2'))
      if (n === 2) return write('pass', completed('T1'))
      return textChunks('offline passed, hardware unavailable')
    }, { todo: true })
    ctx.goals.create(agent, { objective: 'test export and inspect hardware' })
    await waitFor(() => ctx.goals.get(agent).phase === 'blocked')
    assert.deepEqual(adapter.requests.map(r => r.purpose), ['goal-planner', undefined, 'goal-block-review', undefined, undefined, 'goal-verifier'])
    const [planner, start, review, next, last, verifier] = adapter.requests
    assert.equal(n, 3)
    assert.deepEqual(payload(planner), { objective: 'test export and inspect hardware' })
    assert.deepEqual(payload(review).requestedIds, ['T1', 'T2'])
    assert.deepEqual(review.tools, [])
    assert.equal(review.toolHistory, undefined)
    assert.doesNotMatch(requestText(review), /Active Goal execution|<goal_execution>/)
    assert.match(requestText(start), /goal_checklist.*test export/s)
    assert.match(requestText(next), /goal_block_review.*use offline fixture.*previous.*test export.*revised.*test export offline/s)
    assert.equal(last.messages.filter(m => m.source?.kind === 'goal-plan').length, 2)
    assert.equal(payload(verifier).goal.todos[0].evidence, 'checked T1')
    assert.equal(payload(verifier).goal.todos[1].status, 'blocked')
    assert.equal(snapshots(agent).at(-1)[1].status, 'pending')
    assert.match(snapshots(agent).at(-1)[1].content, /⛔.*hardware disconnected/)
    assert.ok(ctx.tools.get('todo_write', agent).parameters.properties.todos)
    assert.deepEqual(Object.keys(start.tools.find(t => t.name === 'todo_write').parameters.properties), ['updates'])
  })

  it('rejects content changes, unknown IDs, missing evidence and empty blockers atomically, then splits partial work', async () => {
    let n = 0
    const { ctx, agent, adapter } = await createRealHarness(req => {
      if (req.purpose === 'goal-planner') return json({ todos: initial.slice(0, 1) })
      if (req.purpose === 'goal-block-review') return json({ reviews: [
        { id: 'T1', decision: 'partial', reason: 'only live check needs device', parts: [
          { content: 'export fixture' }, { content: 'verify device', reason: 'missing device' },
        ] },
      ] })
      if (req.purpose === 'goal-verifier') return terminal('blocked', payload(req).goal.todos)
      switch (++n) {
        case 1: return write('rewrite', { ...completed('T1'), content: 'just read' })
        case 2: return write('invent', completed('T1'), completed('T3'))
        case 3: return write('no-proof', { id: 'T1', status: 'completed' })
        case 4: return write('empty', { ...blocked('T1'), reason: ' ' })
        case 5: return write('split', blocked('T1'))
        case 6: return textChunks('premature')
        case 7: return write('finish', completed('T1.1'))
        default: return textChunks('only live work remains')
      }
    }, { todo: true })
    ctx.goals.create(agent, { objective: 'verify export' })
    await waitFor(() => ctx.goals.get(agent).phase === 'blocked')
    assert.equal(agent.session.snapshotEvents().filter(e => e.type === 'tool/result' && e.data.message.isError).length, 4)
    assert.equal(agent.session.snapshotEvents().filter(e => e.type === 'assistant/attempt').length, 1)
    const retry = adapter.requests.find(r => r.messages.some(m => m.content?.[0]?.text?.includes('<current_todos>')))
    assert.match(requestText(retry), /<current_todos>.*T1.1/s)
    assert.doesNotMatch(requestText(retry).split('<current_todos>').at(-1), /T1.2/)
    assert.deepEqual(payload(adapter.requests.at(-1)).goal.todos.map(t => t.id), ['T1.1', 'T1.2'])
  })

  it('reopens unsupported work through the same verifier call and republishes after turn/start', async () => {
    let work = 0, reviews = 0
    const { ctx, agent, adapter } = await createRealHarness(req => {
      if (req.purpose === 'goal-planner') return json({ todos: initial })
      if (req.purpose === 'goal-verifier') return ++reviews === 1
        ? json({ decision: 'continue', reason: 'missing case', continuationPrompt: 'verify negative example',
          todos: initial, changeReason: 'missing evidence for both' }) : terminal('complete', payload(req).goal.todos)
      if (++work % 2 === 1) return write('proof' + work, completed('T1'), completed('T2'))
      return textChunks('passed ' + work)
    }, { todo: true })
    ctx.goals.create(agent, { objective: 'verify cases' })
    await waitFor(() => ctx.goals.get(agent).phase === 'complete')
    assert.equal(adapter.requests.filter(r => r.purpose === 'goal-planner').length, 1)
    const second = adapter.requests.filter(r => !r.purpose)[2]
    assert.match(requestText(second), /verify negative example/)
    assert.match(requestText(second), /goal_checklist.*missing evidence for both/s)
    assert.equal(second.messages.filter(m => m.source?.kind === 'goal-plan').length, 1)
    assert.equal(snapshots(agent).at(-1).every(t => t.status === 'completed'), true)
  })

  it('keeps managed IDs through PTC and suppresses duplicate blocker requests', async () => {
    let calls = 0
    const results = []
    const ptc = {
      language: 'typescript',
      resolve: request => ({ ...request, timeoutMs: 60_000 }),
      release: async () => {},
      async run({ bindings }) {
        const updates = [calls < 3 ? blocked('T1') : completed('T1')]
        results.push(await bindings[0].functions.todo_write({ updates }))
        return { output: [] }
      },
    }
    const { ctx, agent, adapter } = await createRealHarness(req => {
      if (req.purpose === 'goal-planner') return json({ todos: initial.slice(0, 1) })
      if (req.purpose === 'goal-block-review') return json({ reviews: [
        { id: 'T1', decision: 'actionable', reason: 'use the offline sample' },
      ] })
      if (req.purpose === 'goal-verifier') return terminal('complete', payload(req).goal.todos)
      if (++calls > 3) return textChunks('done')
      return toolCallChunks('dispatch-' + calls, 'run_code', { code: 'update()', description: 'update' })
    }, { todo: true, ptc })
    ctx.goals.create(agent, { objective: 'inspect sample' })
    await waitFor(() => ctx.goals.get(agent).phase === 'complete')
    assert.equal(results.length, 3)
    assert.equal(adapter.requests.filter(o => o.purpose === 'goal-block-review').length, 1)
    const work = adapter.requests.filter(o => !o.purpose)
    assert.match(requestText(work[0]), /tools.todo_write.*updates.*blocked/s)
    assert.match(requestText(work[1]), /goal_block_review.*use the offline sample/s)
    assert.equal(payload(adapter.requests.at(-1)).goal.todos[0].evidence, 'checked T1')
  })

  it('cancels an in-flight blocker review on edit and replans before the next model request', async () => {
    let n = 0
    const { ctx, agent, adapter } = await createRealHarness(req => {
      if (req.purpose === 'goal-planner') return json(payload(req).objective === 'new scope'
        ? { add: [{ id: 'T3', content: 'replacement' }], update: [], remove: ['T1', 'T2'], changeReason: 'user replaced target' } : { todos: initial })
      if (req.purpose === 'goal-block-review') return 'hang'
      if (req.purpose === 'goal-verifier') return terminal('complete', payload(req).goal.todos)
      if (++n === 1) return write('wait', blocked('T1'))
      if (n === 2) return write('new', completed('T3'))
      return textChunks('finished replacement')
    }, { todo: true })
    ctx.goals.create(agent, { objective: 'old scope' })
    const review = await waitFor(() => adapter.requests.find(r => r.purpose === 'goal-block-review'))
    ctx.goals.edit(agent, ctx.goals.get(agent), { objective: 'new scope' })
    await waitFor(() => ctx.goals.get(agent).phase === 'complete')
    assert.equal(review.signal.aborted, true)
    const next = adapter.requests.filter(o => !o.purpose)[1]
    assert.match(requestText(next), /new scope.*goal_checklist.*replacement/s)
    assert.doesNotMatch(requestText(next), /goal_block_review/)
    assert.deepEqual(snapshots(agent).at(-1), [{ content: 'T3 replacement', status: 'completed' }])
  })

  it('allows the current PTC batch to finish but blocks all new model steps on outstanding reviews', async () => {
    let steps = 0, laterCall = false
    const review = Promise.withResolvers()
    const ptc = {
      language: 'typescript',
      resolve: request => ({ ...request, timeoutMs: 60_000 }),
      release: async () => {},
      async run({ bindings }) {
        await bindings[0].functions.todo_write({ updates: [blocked('T2')] })
        await bindings[0].functions.todo_write({ updates: [completed('T1')] })
        laterCall = true
        return { output: [] }
      },
    }
    const { ctx, agent, adapter } = await createRealHarness(req => {
      if (req.purpose === 'goal-planner') return json({ todos: initial })
      if (req.purpose === 'goal-block-review') return review.promise
      if (req.purpose === 'goal-verifier') return terminal('blocked', payload(req).goal.todos)
      return ++steps === 1 ? toolCallChunks('dispatch', 'run_code', { code: 'update()', description: 'update' })
        : textChunks('finished remaining work')
    }, { todo: true, ptc })
    ctx.goals.create(agent, { objective: 'verify export and hardware' })
    try {
      await waitFor(() => laterCall && agent.session.snapshotEvents().some(e => e.type === 'step/end'))
      assert.equal(steps, 1)
      assert.equal(snapshots(agent).at(-1)[0].status, 'completed')
      assert.match(snapshots(agent).at(-1)[1].content, /⏳/)
      assert.deepEqual(adapter.requests.map(r => r.purpose), ['goal-planner', undefined, 'goal-block-review'])
    } finally {
      review.resolve(json({ reviews: [{ id: 'T2', decision: 'confirmed', reason: 'device absent' }] }))
    }
    await waitFor(() => ctx.goals.get(agent).phase === 'blocked')
    assert.match(requestText(adapter.requests[3]), /goal_block_review.*device absent/s)
    assert.equal(payload(adapter.requests.at(-1)).goal.todos[0].evidence, 'checked T1')
  })

  it('pauses after exhausted review retries and resumes review before any more generation', async () => {
    let n = 0, reviews = 0
    const { ctx, agent, adapter } = await createRealHarness(req => {
      if (req.purpose === 'goal-planner') return json({ todos: initial })
      if (req.purpose === 'goal-block-review') return ++reviews <= 2 ? json({ reviews: [] })
        : json({ reviews: [{ id: 'T2', decision: 'confirmed', reason: 'missing device' }] })
      if (req.purpose === 'goal-verifier') return terminal('blocked', payload(req).goal.todos)
      if (++n === 1) return write('cannot', blocked('T2'))
      if (n === 2) return write('other', completed('T1'))
      return textChunks('only hardware remains')
    }, { todo: true })
    ctx.goals.create(agent, { objective: 'verify export and hardware' })
    await waitFor(() => ctx.goals.get(agent).activation === 'disarmed' && agent.status === 'idle')
    assert.equal(n, 1)
    assert.equal(reviews, 2)
    assert.match(snapshots(agent).at(-1)[1].content, /⏳/)
    assert.equal(adapter.requests.filter(o => o.purpose === 'goal-verifier').length, 0)
    ctx.goals.resume(agent, ctx.goals.get(agent))
    await waitFor(() => ctx.goals.get(agent).phase === 'blocked')
    assert.equal(reviews, 3)
    assert.deepEqual(payload(adapter.requests.at(-1)).goal.pendingReview, [])
    assert.match(requestText(adapter.requests.filter(o => !o.purpose)[1]), /missing device/)
  })

  it('cancels review on clear, restores the native schema and leaves a new Goal independent', async () => {
    let first = true
    const { ctx, agent, adapter } = await createRealHarness(req => {
      if (req.purpose === 'goal-planner') return json({ todos: [item('T1', payload(req).objective)] })
      if (req.purpose === 'goal-block-review') return 'hang'
      if (req.purpose === 'goal-verifier') return terminal('complete', payload(req).goal.todos)
      if (first) return write('blocked', blocked('T1'))
      return payloadForWork(req) ? write('replace', completed('T1')) : textChunks('new goal done')
    }, { todo: true })
    const payloadForWork = req => !req.messages.some(m => m.role === 'tool')
    const old = ctx.goals.create(agent, { objective: 'old sample' })
    const review = await waitFor(() => adapter.requests.find(o => o.purpose === 'goal-block-review'))
    ctx.goals.clear(agent, old)
    await agent.whenIdle()
    assert.ok(review.signal.aborted)
    assert.ok(ctx.tools.get('todo_write', agent).parameters.properties.todos)
    assert.deepEqual(snapshots(agent).at(-1), [])
    first = false
    ctx.goals.create(agent, { objective: 'new sample' })
    await waitFor(() => ctx.goals.get(agent).phase === 'complete')
    const newPlan = payload(adapter.requests.filter(r => r.purpose === 'goal-planner').at(-1))
    assert.equal(newPlan.previousTodos, undefined)
    assert.equal(newPlan.checkpoint, 'relevant previous evidence')
    assert.deepEqual(snapshots(agent).at(-1), [{ content: 'T1 new sample', status: 'completed' }])
  })

  it('keeps completed evidence and retries interrupted reviews on a minimal edit, with safe correction hints', async () => {
    let steps = 0, edits = 0, reviews = 0
    const { ctx, agent, adapter } = await createRealHarness(req => {
      if (req.purpose === 'goal-planner') {
        if (!payload(req).previousTodos) return json({ todos: initial })
        if (++edits === 1) return json({ add: [], remove: ['T77'], update: [], changeReason: 'private invalid output' })
        return json({ add: [], remove: [], update: [], changeReason: 'ordering only' })
      }
      if (req.purpose === 'goal-block-review') return ++reviews === 1 ? 'hang'
        : json({ reviews: [{ id: 'T2', decision: 'confirmed', reason: 'no device' }] })
      if (req.purpose === 'goal-verifier') return terminal('blocked', payload(req).goal.todos)
      return ++steps === 1 ? write('check', completed('T1'), blocked('T2')) : textChunks('device required')
    }, { todo: true })
    ctx.goals.create(agent, { objective: 'original scope' })
    await waitFor(() => reviews === 1)
    ctx.goals.edit(agent, ctx.goals.get(agent), { objective: 'original scope in reverse order' })
    await waitFor(() => ctx.goals.get(agent).phase === 'blocked')
    const retry = payload(adapter.requests.filter(r => r.purpose === 'goal-planner').at(-1))
    assert.equal(retry.previousObjective, 'original scope')
    assert.deepEqual(retry.retryCorrection, { validation: 'unknown_id', todoId: 'T77' })
    assert.doesNotMatch(JSON.stringify(retry), /private invalid output/)
    assert.equal(reviews, 2)
    const latest = payload(adapter.requests.at(-1)).goal
    assert.equal(latest.todos[0].evidence, 'checked T1')
    assert.equal(latest.todos[1].status, 'blocked')
    assert.deepEqual(latest.pendingReview, [])
  })

  for (const checklist of ['keep', 'extend', 'revise']) {
    it('applies adjustment impact ' + checklist + ' without running obsolete work after failed edits', async () => {
      const revised = 'updated objective ' + checklist
      let calls = 0, steps = 0
      const { ctx, agent, adapter } = await createRealHarness(async req => {
        if (req.purpose === 'goal-planner') return ++calls === 1 ? json({ todos: initial }) : json({ invalid: true })
        if (++steps === 1) return toolCallChunks('send', 'send_input', {})
        if (steps === 2) {
          await waitFor(() => ctx.goals.get(agent).objective === revised)
          return toolCallChunks('read', 'read_input', {})
        }
        return 'hang'
      }, { todo: true, adjust: () => json({ decision: 'update', objective: revised, checklist }) })
      registerAction(ctx, 'send_input', async () => {
        agent.inject(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'change' }] }))
        return 'ok'
      })
      registerAction(ctx, 'read_input', async () => 'ok')
      ctx.goals.create(agent, { objective: 'original' })
      await waitFor(() => steps === 3 || ctx.goals.get(agent).activation === 'disarmed')
      assert.equal(calls, checklist === 'keep' ? 1 : 3)
      assert.equal(steps, checklist === 'revise' ? 2 : 3)
      if (steps === 3) {
        const input = requestText(adapter.requests.at(-1))
        assert.ok(input.includes(revised))
        assert.equal(input.includes('Checklist extension unavailable'), checklist === 'extend')
      }
      ctx.goals.clear(agent, ctx.goals.get(agent))
    })
  }

  it('disarms on planner failure and retries safely on resume before letting the main agent work', async () => {
    let calls = 0, work = 0
    const { ctx, agent, adapter, routes } = await createRealHarness(req => {
      if (req.purpose === 'goal-planner') return ++calls <= 2 ? json({ todos: [] }) : json({ todos: initial })
      if (req.purpose === 'goal-verifier') return terminal('complete', payload(req).goal.todos)
      return ++work === 1 ? write('pass', completed('T1'), completed('T2')) : textChunks('ready')
    }, { todo: true })
    ctx.goals.create(agent, { objective: 'test recovery' })
    await waitFor(() => ctx.goals.get(agent).activation === 'disarmed' && agent.status === 'idle')
    assert.equal((await fetchStatus(routes, agent.id)).body.planning, undefined)
    assert.equal(calls, 2)
    assert.equal(work, 0)
    assert.equal(agent.inbox.nextTurn.length, 0)
    ctx.goals.resume(agent, ctx.goals.get(agent))
    await waitFor(() => ctx.goals.get(agent).phase === 'complete')
    assert.equal(calls, 3)
    assert.equal(adapter.requests.filter(o => !o.purpose).length, 2)
  })
})
