import { provideOwnerRoutes } from './web-fixture.mjs'
import assert from 'node:assert/strict'
import { after, afterEach, describe, it } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Compaction from '@deepseek-ai/dsh-compaction-basic'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import GoalService from '@deepseek-ai/dsh-goal'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import LlmRuntime, { createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as nativeRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as toolGoal from '@deepseek-ai/dsh-tool-goal'
import * as toolJobs from '@deepseek-ai/dsh-tool-jobs'
import ToolsService from '@deepseek-ai/dsh-tools'
import * as goalVerifier from '../lib/index.js'
import { GOAL_CHECKPOINT, useGoalCheckpoint } from '../lib/goal-compaction.js'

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
  async *stream(options) {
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
  await ctx.plugin(nativeRegistry)
  await ctx.plugin(GoalService)
  await ctx.plugin(LocalJobRegistry)
  await ctx.plugin(toolJobs)
  await ctx.plugin(toolGoal)
  await ctx.plugin(AgentLoop, {})
  if (extra.planMode) ctx.provide('planMode', extra.planMode)
  if (extra.schedule) ctx.provide('schedule', extra.schedule)
  if (extra.subagents) ctx.provide('subagents', extra.subagents)

  const adapter = new ScriptedAdapter(adapterHandler)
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

  await ctx.plugin(goalVerifier)
  const agent = await ctx.agentLoop.create('session-e2e-' + Math.random().toString(16).slice(2, 10), { provider: 'mock', model: 'mock-m' })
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
        return textChunks('{"decision":"complete","reason":"所有任务和验证已完成","nextAction":""}')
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
      { kind: 'assistant_final', text: '已完成核心修复并通过全部测试。' },
    ])
    const systems = request => JSON.stringify(request.messages.filter(m => m.role === 'system'))
    assert.doesNotMatch(systems(adapter.requests[0]), /Active Goal execution/)
    assert.match(systems(adapter.requests[1]), /Active Goal execution/)
    assert.match(systems(adapter.requests[1]), /keep going/)
    assert.match(systems(adapter.requests[1]), /take it in the same turn/)
    assert.match(systems(adapter.requests[1]), /no time or work quota/)
    assert.match(systems(adapter.requests[1]), /Do not end the turn to recap a milestone/)
    assert.equal(systems(adapter.requests[2]).match(/Active Goal execution/g).length, 1)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: '谢谢' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    assert.match(systems(adapter.requests.at(-1)), /earlier instructions from goal-verifier:execution no longer apply/)
    const first = adapter.requests[0]
    assert.equal(first.tools.find(t => t.name === 'create_goal')?.description, goalVerifier.CREATE_GOAL_DESCRIPTION)
    assert.match(JSON.stringify(first.messages.filter(m => m.role === 'system')), /# Rapid Prototyping and Feasibility/)
    assert.ok(!first.tools.some(t => t.name === 'update_goal'))
    assert.equal(first.tools.find(t => t.name === 'get_goal')?.description, 'Read the current session goal and status.')
  })

  it('immediately blocks on Round 0 when model asks user for decision (no 3-round spin)', async () => {
    let step = 0
    const { ctx, adapter, agent } = await createRealHarness((opts) => {
      if (opts.purpose === 'goal-verifier') {
        return textChunks('{"decision":"blocked","reason":"等待用户确认是否切换实现模型","nextAction":""}')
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

  it('continues with verifier nextAction then completes on Round 1', async () => {
    let verifyCalls = 0
    let turnCalls = 0
    const { ctx, adapter, agent } = await createRealHarness((opts) => {
      if (opts.purpose === 'goal-verifier') {
        verifyCalls += 1
        if (verifyCalls === 1) {
          return textChunks('{"decision":"continue","reason":"尚未运行测试","nextAction":"执行回归测试并核对结果"}')
        }
        return textChunks('{"decision":"complete","reason":"测试已通过","nextAction":""}')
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
    const [firstReview, secondReview] = adapter.requests.filter(r => r.purpose === 'goal-verifier')
    assert.equal(secondReview.system, firstReview.system)
    const firstInput = firstReview.messages[0].content[0].text
    const nextInput = secondReview.messages[0].content[0].text
    const prefix = JSON.stringify({ conversation: JSON.parse(firstInput).conversation }).slice(0, -2)
    assert.ok(firstInput.startsWith(prefix + '],"goal":'))
    assert.ok(nextInput.startsWith(prefix + ','))
    const review = JSON.parse(nextInput)
    assert.deepEqual(review.conversation.map(item => item.kind), ['user', 'create', 'assistant_final', 'verification', 'assistant_final'])
    assert.deepEqual(review.conversation[3], {
      kind: 'verification', decision: 'continue', iteration: 1, revision: 1,
      reason: '尚未运行测试', nextAction: '执行回归测试并核对结果',
    })
  })

  it('defers verification while a real background job runs, exposes waiting status, then verifies after job wakes agent', async () => {
    let verifyCalls = 0
    let releaseJob
    const jobDone = new Promise(resolve => { releaseJob = resolve })
    let modelTurns = 0

    const { ctx, agent, routes } = await createRealHarness((opts) => {
      if (opts.purpose === 'goal-verifier') {
        verifyCalls += 1
        return textChunks('{"decision":"complete","reason":"后台构建完成并已汇总","nextAction":""}')
      }
      modelTurns += 1
      if (modelTurns === 1) return toolCallChunks('c1', 'create_goal', { objective: '后台跑全量测试并汇总' })
      if (modelTurns === 2) {
        // Start a real running background job owned by this agent.
        ctx.jobs.start({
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
        return textChunks('{"decision":"complete","reason":"全部完成","nextAction":""}')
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
        return textChunks('{"decision":"complete","reason":"Round 1 已完成目标","nextAction":""}')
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
        return textChunks('{"decision":"complete","reason":"ok","nextAction":""}')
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
        return textChunks('{"decision":"complete","reason":"finished","nextAction":""}')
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
  })

  it('keeps external polling in the main turn and verifies only after the result', async () => {
    let polls = 0
    let release
    const result = new Promise(resolve => { release = resolve })
    const { ctx, agent, adapter, routes } = await createRealHarness(opts => {
      if (opts.purpose === 'goal-verifier') return textChunks('{"decision":"complete","reason":"build passed","nextAction":""}')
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
    assert.doesNotMatch(evidence, /build succeeded|build_status|pending|goal_round/)
    assert.deepEqual(JSON.parse(evidence).conversation, [
      { kind: 'create', revision: 1, objective: 'Monitor the external build until it finishes', maxRounds: 1 },
      { kind: 'assistant_final', text: 'Build passed.' },
    ])
  })

  it('does not flag a real foreground wait between identical observations', async () => {
    let calls = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose === 'goal-verifier') {
        return textChunks('{"decision":"complete","reason":"three readings collected","nextAction":""}')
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
        decision: 'continue', reason: 'build pending', nextAction: 'inspect build status', waitSeconds: 3600,
      }))
      return textChunks('{"decision":"complete","reason":"build passed","nextAction":""}')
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
        if (++checks === 3) return textChunks('{"decision":"complete","reason":"verified","nextAction":""}')
        return textChunks(JSON.stringify({
          decision: 'continue', reason: 'no results', nextAction: alternate && checks === 2 ? 'inspect logs' : 'run tests',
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
          ? textChunks('{"decision":"continue","reason":"need round 1","nextAction":"do final check"}')
          : textChunks('{"decision":"complete","reason":"verified on final round","nextAction":""}')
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
        return textChunks('{"decision":"continue","reason":"still incomplete","nextAction":"keep trying"}')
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

const verified = () => textChunks('{"decision":"complete","reason":"verified","nextAction":""}')
const resumeWork = () => textChunks('{"decision":"continue","reason":"a gap","nextAction":"finish checks"}')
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
    }
    const last = requestText(requests.at(-1))
    assert.equal(last.match(/The following replaces the earlier instructions from fixture-policy/g).length, 1)
    assert.equal(last.match(/Next action: finish checks/g).length, 7)
    assert.equal(last.match(/<goal_round>/g).length, 8)
    assert.equal(last.match(/Begin the active goal/g).length, 1)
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
    assert.deepEqual(conversation.map(x => x.kind), ['create', 'edit', 'edit', 'assistant_final'])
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
    assert.match(requestText(adapter.requests[1]), /Round: 1\/15/)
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
    assert.match(requestText(work), /Round: 1\/7/)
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
    assert.deepEqual(review.conversation.map(e => e.kind), ['create', 'assistant_final'])
    assert.equal(review.conversation[1].text, 'new answer')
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
    assert.equal(ordinary.match(/<goal_round>/g).length, 1)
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

  it('scales the effective routed threshold after output and headroom reservations', async () => {
    const { goalBudgets } = await import('../lib/goal-compaction.js')
    const config = { thresholdRatio: 0.8, headroomTokens: 1000, retainTokens: 10,
      modelPolicies: [{ provider: 'mock', model: 'large', thresholdRatio: 0.9, headroomTokens: 2000, retainRatio: 0.2 }] }
    const route = { provider: 'mock', model: 'large', maxTokens: 3000 }
    assert.deepEqual(goalBudgets(config, { config: route }, 20000, 1000),
      { threshold: 15000, early: 12750, retain: 3400 })
    assert.deepEqual(goalBudgets(config, { config: { ...route, provider: 'other', maxTokens: undefined } }, 20000, 1000),
      { threshold: 16000, early: 13600, retain: 10 })
  })

  it('uses isolated preset compaction and pruning before continuation and preserves a recent tool pair', async () => {
    let step = 0, reviews = 0, pressure, prunes = 0
    const { ctx, agent, adapter, scope } = await createRealHarness(opts => {
      if (opts.purpose === 'compaction') return textChunks('Historical Round: 4/256')
      if (opts.purpose === 'goal-verifier') return ++reviews === 1 ? resumeWork() : verified()
      if (++step === 1) return toolCallChunks('old', 'read_history', {})
      if (step === 2) return toolCallChunks('recent', 'read_recent', {})
      if (step === 3) {
        // 10.6k is between the early threshold (9945) and normal threshold (11700).
        const padding = 10600 - ctx.tokenMeter.measure(agent.session).totalTokens
        assert.ok(padding > 0, String(padding))
        return textChunks('diagnosed ' + 'data'.repeat(padding))
      }
      return textChunks('verified')
    }, { compression: { retainTokens: 4000 }, isolatedCompression: true })
    assert.equal(ctx.get('compaction'), undefined)
    scope.provide('toolResultPruner', { pruneSession(session) {
      prunes++
      pressure = ctx.tokenMeter.measure(session).totalTokens
    } })
    assert.equal(ctx.get('toolResultPruner'), undefined)
    registerAction(ctx, 'read_history', async () => 'old-result '.repeat(1100))
    registerAction(ctx, 'read_recent', async () => 'new-result '.repeat(1400))
    ctx.goals.create(agent, { objective: 'repair the active issue', maxGoalRounds: 8 })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.equal(prunes, 1)
    assert.ok(pressure >= 9945 && pressure < 11700, String(pressure))
    assert.deepEqual(adapter.requests.map(r => r.purpose ?? 'work'),
      ['work', 'work', 'work', 'compaction', 'goal-verifier', 'work', 'goal-verifier'])
    const next = requestText(adapter.requests[5])
    assert.match(next, /Historical Round: 4\/256/)
    assert.match(next, /Round: 2\/8/)
    assert.match(next, /task status in summaries as historical/)
    assert.match(next, /repair the active issue/)
    assert.match(next, /new-result/)
    assert.doesNotMatch(next, /old-result/)
    assert.match(next, /diagnosed/)
    assert.equal(scope.compaction.config.thresholdRatio, 0.65)
    assert.equal(adapter.requests[3].messages.at(-1).content[0].text, GOAL_CHECKPOINT)
    assert.doesNotMatch(requestText(adapter.requests[3]), /CONTEXT CHECKPOINT COMPACTION/)
    const events = agent.session.snapshotEvents()
    assert.ok(events.findIndex(e => e.type === 'compaction/end') < events.findIndex(e => e.type === 'turn/end'))
    assert.doesNotMatch(requestText(adapter.requests.at(-1)), /Historical Round/)
  })


  it('uses the host pressure policy, restores a shadowed objective and verifies original events', async () => {
    const sequence = []
    let reviews = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      sequence.push(opts.purpose ?? 'work')
      if (opts.purpose === 'compaction') return textChunks('A compact checkpoint.')
      if (opts.purpose === 'goal-verifier') return ++reviews === 1 ? resumeWork() : verified()
      if (sequence.length === 1) return toolCallChunks('large', 'large_result', {})
      return textChunks(reviews ? 'now verified' : 'visible evidence ' + 'current state '.repeat(1400))
    }, { compression: {} })
    registerAction(ctx, 'large_result', async () => 'large response '.repeat(1750))
    ctx.goals.create(agent, { objective: 'retain exact objective' })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.deepEqual(sequence, ['work', 'work', 'compaction', 'goal-verifier', 'work', 'goal-verifier'])
    assert.equal(adapter.requests[2].messages.at(-1).content[0].text, GOAL_CHECKPOINT)
    const events = agent.session.snapshotEvents()
    assert.ok(events.findIndex(e => e.type === 'compaction/end') < events.findIndex(e => e.type === 'turn/end'))
    assert.equal(events.filter(e => e.type === 'user/message' && e.data.source.kind === 'goal-objective').length, 2)
    const second = adapter.requests[4]
    assert.equal(objectives(second).length, 1)
    assert.match(requestText(second), /retain exact objective/)
    assert.match(requestText(second), /compact checkpoint/)
    assert.doesNotMatch(requestText(second), /large response/)
    const evidence = requestText(adapter.requests.at(-1))
    assert.doesNotMatch(evidence, /compact checkpoint|goal_objective/)
    assert.equal(evidence.match(/visible evidence/g).length, 1)
    assert.equal(ctx.goals.get(agent).roundsStarted, 2)
  })

  it('leaves short goals alone and honors disabled automatic compaction', async () => {
    for (const auto of [true, false]) {
      const { ctx, agent, adapter } = await createRealHarness(opts => {
        if (opts.purpose === 'goal-verifier') return verified()
        return textChunks(auto ? 'short response' : 'long response '.repeat(7000))
      }, { compression: { auto } })
      ctx.goals.create(agent, { objective: 'check pressure' })
      await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
      assert.equal(adapter.requests.length, 2)
    }
  })

  it('keeps a failed summary out of the verdict and closes the transaction', async () => {
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose === 'compaction') return new Error('summary unavailable')
      if (opts.purpose === 'goal-verifier') return verified()
      return textChunks('original evidence '.repeat(7000))
    }, { compression: {} })
    ctx.goals.create(agent, { objective: 'retain evidence' })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    const events = agent.session.snapshotEvents()
    assert.equal(events.filter(e => e.type === 'compaction/start').length, 1)
    assert.equal(events.filter(e => e.type === 'compaction/end' && e.data.error).length, 1)
    assert.match(requestText(adapter.requests.at(-1)), /original evidence/)
    assert.doesNotMatch(requestText(adapter.requests.at(-1)), /summary unavailable/)
  })

  it('delivers an edit received during compaction before the next review', async () => {
    let calls = 0
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose === 'compaction') {
        ctx.goals.edit(agent, ctx.goals.get(agent), { objective: 'new constraint' })
        return textChunks('summary with old task')
      }
      if (opts.purpose === 'goal-verifier') return verified()
      if (++calls === 1) return toolCallChunks('large', 'prior_result', {})
      return textChunks(calls === 2 ? 'work '.repeat(4000) : 'applied correction')
    }, { compression: {} })
    registerAction(ctx, 'prior_result', async () => 'large response '.repeat(1750))
    ctx.goals.create(agent, { objective: 'prior scope' })
    await waitFor(() => ctx.goals.get(agent)?.phase === 'complete')
    assert.deepEqual(adapter.requests.map(r => r.purpose ?? 'work'), ['work', 'work', 'compaction', 'work', 'goal-verifier'])
    assert.match(requestText(adapter.requests[3]), /new constraint/)
    assert.equal(ctx.goals.get(agent).roundsStarted, 1)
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
      ['create', 'assistant_final', 'edit', 'assistant_final'])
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

  it('cancels a running host summary on pause without rearming or verifying', async () => {
    let summary
    const { ctx, agent, adapter } = await createRealHarness(opts => {
      if (opts.purpose === 'compaction') {
        summary = opts.signal
        return 'hang'
      }
      return textChunks('large output '.repeat(6500))
    }, { compression: {} })
    ctx.goals.create(agent, { objective: 'summarize this work' })
    await waitFor(() => summary)
    ctx.goals.pause(agent, ctx.goals.get(agent))
    await agent.whenIdle()
    assert.ok(summary.aborted)
    assert.equal(ctx.goals.get(agent).phase, 'paused')
    assert.equal(adapter.requests.length, 2)
    assert.equal(agent.session.snapshotEvents().filter(e => e.type === 'compaction/end').length, 1)
  })

  it('reuses retained goal context after restoring delivery state and ignores unrelated replacements', async () => {
    const { ObjectiveDelivery } = await import('../lib/objective.js')
    const { ctx, agent } = await createRealHarness(opts => opts.purpose ? verified() : textChunks('answer'))
    const task = ctx.goals.create(agent, { objective: 'one copy' })
    await waitFor(() => ctx.goals.get(agent).phase === 'complete')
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
  assert.match(requestText(requests[1]), /final scope/)
  assert.doesNotMatch(requestText(requests[1]), /intermediate scope/)
})
