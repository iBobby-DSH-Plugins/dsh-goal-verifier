import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { resolveVerifierRoute, parseVerifierOutput, renderGoalContinuationPrompt, renderVerifierPrompt, runGoalVerifier, DEFAULT_VERIFIER_CONFIG } from '../lib/verifier.js'

const sampleGoal = {
  id: 'goal-1',
  revision: 1,
  objective: '修复登录重试并补充回归测试',
  phase: 'active',
  roundsStarted: 1,
  maxGoalRounds: 10,
  createdAt: 1000,
  updatedAt: 1000,
  activation: 'armed',
}

describe('verifier parsing and prompt rendering', () => {
  it('parses raw complete, blocked, and continue JSON verdicts', () => {
    assert.deepEqual(
      parseVerifierOutput('{"decision":"complete","reason":"测试全部通过","nextAction":""}'),
      { decision: 'complete', reason: '测试全部通过', nextAction: '' },
    )
    assert.deepEqual(
      parseVerifierOutput('{"decision":"blocked","reason":"等待用户确认是否覆盖生产配置","nextAction":"ignored"}'),
      { decision: 'blocked', reason: '等待用户确认是否覆盖生产配置', nextAction: '' },
    )
    assert.deepEqual(
      parseVerifierOutput('{"decision":"continue","reason":"尚未跑回归测试","nextAction":"运行 pnpm test 验证修复"}'),
      { decision: 'continue', reason: '尚未跑回归测试', nextAction: '运行 pnpm test 验证修复' },
    )
  })

  it('parses fenced markdown JSON, JSON-encoded strings, and surrounding prose', () => {
    const fenced = 'Result:\n```json\n{"decision":"blocked","reason":"需要用户授权","nextAction":""}\n```'
    assert.deepEqual(parseVerifierOutput(fenced), {
      decision: 'blocked',
      reason: '需要用户授权',
      nextAction: '',
    })

    const stringWrapped = JSON.stringify('{"decision":"complete","reason":"验证通过","nextAction":""}')
    assert.deepEqual(parseVerifierOutput(stringWrapped), {
      decision: 'complete',
      reason: '验证通过',
      nextAction: '',
    })
  })

  it('rejects malformed JSON, empty reason, unknown decision, or continue without nextAction', () => {
    assert.equal(parseVerifierOutput('not json at all'), undefined)
    assert.equal(parseVerifierOutput('{"decision":"done","reason":"ok","nextAction":""}'), undefined)
    assert.equal(parseVerifierOutput('{"decision":"complete","reason":"   ","nextAction":""}'), undefined)
    assert.equal(parseVerifierOutput('{"decision":"continue","reason":"missing work","nextAction":"  "}'), undefined)
  })

  it('renders ZCode-style verifier and continuation prompts without update_goal or scheduling internals', () => {
    const escapedGoal = { ...sampleGoal, objective: '修复 <login> & 验证回归测试' }
    const vPrompt = renderVerifierPrompt(escapedGoal)
    assert.match(vPrompt, /Do NOT call any tools/)
    assert.match(vPrompt, /<untrusted_objective>\n修复 &lt;login&gt; &amp; 验证回归测试\n<\/untrusted_objective>/)
    assert.match(vPrompt, /conversational non-task/i)
    assert.match(vPrompt, /"blocked"/)
    assert.ok(!vPrompt.includes('update_goal'))

    const cBlocks = renderGoalContinuationPrompt(escapedGoal, 2, {
      reason: '只改了实现，尚未验证',
      nextAction: '运行回归测试并检查退出码',
    })
    assert.equal(cBlocks[0].type, 'text')
    const text = cBlocks[0].text
    assert.match(text, /Continue working toward the active session goal\. 运行回归测试并检查退出码/)
    assert.match(text, /Round: 2\/10/)
    assert.match(text, /Reason: 只改了实现，尚未验证/)
    assert.match(text, /Next action: 运行回归测试并检查退出码/)
    assert.match(text, /<untrusted_objective>\n修复 &lt;login&gt; &amp; 验证回归测试\n<\/untrusted_objective>/)
    assert.match(text, /completion audit against the actual current state/i)
    assert.ok(!text.includes('update_goal'))
    assert.ok(!text.includes('subagents'))
    assert.ok(!text.includes('background jobs'))
    assert.ok(!text.includes('scheduled wake-ups'))
  })

  it('reuses warm conversation prefix, header tools, and toolHistory without mutating session', async () => {
    let captured = null
    let appended = 0
    const history = [
      { role: 'system', content: [{ type: 'text', text: 'sys' }] },
      { role: 'user', content: [{ type: 'text', text: 'do task' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'waiting for user approval?' }] },
    ]
    const headerTools = [{ name: 'bash', description: 'run', parameters: { type: 'object', properties: {} } }]
    const fakeAgent = {
      id: 'session-1',
      options: {},
      session: {
        id: 'session-1',
        requestHeader: () => ({ config: { provider: 'mock', model: 'mock-m' }, tools: headerTools }),
        deriveMessages: () => history,
        toolHistory: () => ({ definitions: [], updates: [] }),
        append: () => { appended += 1 },
      },
    }
    const fakeCtx = {
      llm: {
        async *stream(opts) {
          captured = opts
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: '{"decision":"blocked","reason":"正在等待用户确认","nextAction":""}' } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      },
    }

    const ac = new AbortController()
    const res = await runGoalVerifier(fakeCtx, fakeAgent, sampleGoal, DEFAULT_VERIFIER_CONFIG, ac.signal)
    assert.equal(res.ok, true)
    assert.equal(res.verdict.decision, 'blocked')
    assert.equal(appended, 0)
    assert.equal(captured.provider, 'mock')
    assert.equal(captured.model, 'mock-m')
    assert.equal(captured.purpose, 'goal-verifier')
    assert.deepEqual(captured.tools, headerTools)
    assert.equal(captured.messages.length, history.length + 1)
    assert.equal(captured.messages[0].role, 'system')
    assert.equal(captured.messages[3].role, 'user')
    assert.equal(Object.isFrozen(captured.messages[3]), true)
  })

  it('rejects verifier responses that attempt tool calls', async () => {
    const fakeAgent = {
      id: 'session-2',
      model: { current: () => ({ provider: 'mock', model: 'm' }) },
      session: {
        id: 'session-2',
        requestHeader: () => undefined,
        deriveMessages: () => [],
        toolHistory: () => ({ definitions: [], updates: [] }),
      },
    }
    const fakeCtx = {
      llm: {
        async *stream() {
          yield { type: 'block-start', index: 0, blockType: 'tool-call' }
          yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'c1', name: 'bash', input: {} } }
          yield { type: 'finish', reason: { kind: 'tool-use' } }
        },
      },
    }
    const res = await runGoalVerifier(fakeCtx, fakeAgent, sampleGoal, DEFAULT_VERIFIER_CONFIG, new AbortController().signal)
    assert.equal(res.ok, false)
    assert.equal(res.kind, 'invalid-output')
    assert.match(res.message, /attempted to call tools/)
  })
})

it('uses restored live routing when the Session has no request header', () => {
  const current = { provider: 'live', model: 'restored', reasoningEffort: 'high' }
  const agent = {
    model: { current: () => current },
    options: { provider: 'stale', model: 'initial' },
    session: { requestHeader: () => undefined },
  }
  assert.deepEqual(resolveVerifierRoute(agent, DEFAULT_VERIFIER_CONFIG), current)
})
