import { provideOwnerRoutes } from './web-fixture.mjs'
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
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
  ctx.llm.registerAdapter(['mock'], adapter)
  ctx.on('session/flush', () => {})

  let driverHandle
  const routes = provideOwnerRoutes(ctx)

  await ctx.plugin(goalVerifier)
  const agent = await ctx.agentLoop.create('session-e2e-' + Math.random().toString(16).slice(2, 10), { provider: 'mock', model: 'mock-m' })
  return { ctx, adapter, agent, routes, driverHandle }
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
    assert.equal(verifierReq.tools.find(t => t.name === 'create_goal')?.description, goalVerifier.CREATE_GOAL_DESCRIPTION)
    const first = adapter.requests[0]
    assert.equal(first.tools.find(t => t.name === 'create_goal')?.description, goalVerifier.CREATE_GOAL_DESCRIPTION)
    assert.match(JSON.stringify(first.messages.filter(m => m.role === 'system')), /# Rapid Prototyping and Feasibility/)
    assert.ok(!verifierReq.tools.some(t => t.name === 'update_goal'))
    const getGoalSchema = verifierReq.tools.find(t => t.name === 'get_goal')
    assert.equal(getGoalSchema?.description, 'Read the current session goal and status.')
    assert.ok(!JSON.stringify(verifierReq.tools).includes('update_goal'))
    const sysMessages = verifierReq.messages.filter(m => m.role === 'system')
    assert.ok(!JSON.stringify(sysMessages).includes('update_goal'))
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
