import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { VERIFIER_SYSTEM_PROMPT, resolveVerifierRoute, parseVerifierOutput, renderGoalContinuationPrompt, renderVerifierPrompt, runGoalVerifier, DEFAULT_VERIFIER_CONFIG } from '../lib/verifier.js'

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
      parseVerifierOutput('{"decision":"complete","reason":"测试全部通过","continuationPrompt":""}'),
      { decision: 'complete', reason: '测试全部通过', continuationPrompt: '' },
    )
    assert.deepEqual(
      parseVerifierOutput('{"decision":"blocked","reason":"等待用户确认是否覆盖生产配置","continuationPrompt":"ignored"}'),
      { decision: 'blocked', reason: '等待用户确认是否覆盖生产配置', continuationPrompt: '' },
    )
    assert.deepEqual(
      parseVerifierOutput('{"decision":"continue","reason":"尚未跑回归测试","continuationPrompt":"运行 pnpm test 验证修复"}'),
      { decision: 'continue', reason: '尚未跑回归测试', continuationPrompt: '运行 pnpm test 验证修复' },
    )
  })

  it('parses fenced markdown JSON, JSON-encoded strings, and surrounding prose', () => {
    const fenced = 'Result:\n```json\n{"decision":"blocked","reason":"需要用户授权","continuationPrompt":""}\n```'
    assert.deepEqual(parseVerifierOutput(fenced), {
      decision: 'blocked',
      reason: '需要用户授权',
      continuationPrompt: '',
    })

    const stringWrapped = JSON.stringify('{"decision":"complete","reason":"验证通过","continuationPrompt":""}')
    assert.deepEqual(parseVerifierOutput(stringWrapped), {
      decision: 'complete',
      reason: '验证通过',
      continuationPrompt: '',
    })
  })

  it('rejects conflicting objects and duplicate keys while preserving quoted text', () => {
    const yes = JSON.stringify({ decision: 'complete', reason: 'done', continuationPrompt: '' })
    const no = JSON.stringify({ decision: 'continue', reason: 'need evidence', continuationPrompt: 'verify' })
    for (const message of [yes + no, no + yes, JSON.stringify([yes, no]),
      '{"decision":"continue","decisi\\u006fn":"complete","reason":"conflict"}']) {
      assert.equal(parseVerifierOutput(message), undefined)
    }
    const quoted = { decision: 'continue', reason: 'quoted example: ' + yes, continuationPrompt: 'check {value}' }
    assert.deepEqual(parseVerifierOutput(JSON.stringify(quoted)), quoted)
  })

  it('rejects malformed JSON, empty reason, unknown decision, or continue without continuationPrompt', () => {
    assert.equal(parseVerifierOutput('not json at all'), undefined)
    assert.equal(parseVerifierOutput('{"decision":"done","reason":"ok","continuationPrompt":""}'), undefined)
    assert.equal(parseVerifierOutput('{"decision":"complete","reason":"   ","continuationPrompt":""}'), undefined)
    assert.equal(parseVerifierOutput('{"decision":"continue","reason":"missing work","continuationPrompt":"  "}'), undefined)
  })

  it('keeps the verifier limited to a verdict and a full handoff', () => {
    const prompt = VERIFIER_SYSTEM_PROMPT
    assert.doesNotMatch(prompt, /waitSeconds|delay|schedule/i)
    assert.match(prompt, /resume monitoring/)
    assert.match(prompt, /all remaining outcomes/)
    assert.match(prompt, /two latest completed work periods/)
    assert.match(prompt, /summary and its final answer describe one period/)
    assert.match(prompt, /both periods made no material progress/)
    assert.match(prompt, /evidence-backed alternative/)
    assert.match(prompt, /how to act on either result/)
    assert.match(prompt, /requested monitoring/)
    assert.match(prompt, /Repetition alone never proves a blocker/)
    assert.match(prompt, /single experiment as a stopping point/)
    assert.match(prompt, /routine report or archive/)
    assert.match(prompt, /Point to reusable evidence/)
    assert.match(prompt, /If only the requested report remains/)
    const verdict = { decision: 'continue', reason: 'remote build pending', continuationPrompt: 'check build' }
    assert.deepEqual(parseVerifierOutput(JSON.stringify({ ...verdict, waitSeconds: 3600 })), verdict)
  })

  it('renders ZCode-style verifier and continuation prompts without update_goal or scheduling internals', () => {
    const escapedGoal = { ...sampleGoal, objective: '修复 <login> & 验证回归测试' }
    const vPrompt = renderVerifierPrompt(escapedGoal)
    assert.equal(JSON.parse(vPrompt).goal.objective, escapedGoal.objective)
    assert.match(VERIFIER_SYSTEM_PROMPT, /Do NOT call any tools/)
    assert.match(VERIFIER_SYSTEM_PROMPT, /conversational reply/)
    assert.match(VERIFIER_SYSTEM_PROMPT, /Never require raw logs/)
    assert.match(VERIFIER_SYSTEM_PROMPT, /later changes invalidate earlier results/)
    assert.match(VERIFIER_SYSTEM_PROMPT, /"blocked"/)
    assert.ok(!vPrompt.includes('update_goal'))

    const cBlocks = renderGoalContinuationPrompt(escapedGoal, 2)
    assert.equal(cBlocks[0].type, 'text')
    const text = cBlocks[0].text
    assert.match(text, /full objective/)
    assert.doesNotMatch(text, /Round:|Current time:|Wall time|Reason:|Next action:/)
    assert.doesNotMatch(text, /untrusted_objective|修复/)
    const launch = renderGoalContinuationPrompt(escapedGoal, 1)[0].text
    assert.match(launch, /Begin the active goal/)
    assert.match(launch, /get_goal/)
    assert.doesNotMatch(launch, /keep going|Active Goal execution|verification>|completion audit|修复/)
    assert.match(text, /completion audit against the actual current state/i)
    assert.match(text, /Do not send a final answer to report progress/)
    assert.ok(!text.includes('update_goal'))
    assert.ok(!text.includes('subagents'))
    assert.ok(!text.includes('background jobs'))
    assert.ok(!text.includes('scheduled wake-ups'))
  })

  it('sends one text record under an independent system prompt without replaying session state', async () => {
    let captured = null
    const fakeAgent = {
      session: {
        id: 'session-1',
        requestHeader: () => ({ config: { provider: 'mock', model: 'mock-m' }, tools: [{ name: 'bash' }] }),
        snapshotEvents: () => [{ type: 'goal/change', data: { operation: 'create', goal: sampleGoal } }],
      },
    }
    const fakeCtx = {
      llm: {
        async resolveModelInfo() {
          return { reasoning: { efforts: ['max','high'].map(id => ({ id })), defaultEffort: 'max' } }
        },
        async *stream(opts) {
          captured = opts
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: '{"decision":"blocked","reason":"正在等待用户确认","continuationPrompt":""}' } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      },
    }

    const ac = new AbortController()
    const res = await runGoalVerifier(fakeCtx, fakeAgent, sampleGoal, DEFAULT_VERIFIER_CONFIG, ac.signal)
    assert.equal(res.ok, true)
    assert.equal(res.verdict.decision, 'blocked')
    assert.equal(captured.reasoningEffort, 'high')
    assert.ok(!('maxTokens' in captured))
    assert.equal(captured.provider, 'mock')
    assert.equal(captured.model, 'mock-m')
    assert.equal(captured.purpose, 'goal-verifier')
    assert.deepEqual(captured.tools, [])
    assert.ok(!('toolHistory' in captured))
    assert.equal(captured.system, VERIFIER_SYSTEM_PROMPT)
    assert.equal(captured.messages.length, 1)
    const [message] = captured.messages
    assert.equal(message.role, 'user')
    assert.equal(message.content.length, 1)
    assert.equal(message.content[0].type, 'text')
    assert.equal(JSON.parse(message.content[0].text).goal.id, sampleGoal.id)
    assert.equal(Object.isFrozen(message), true)
  })

  it('rejects verifier responses that attempt tool calls', async () => {
    const fakeAgent = {
      id: 'session-2',
      model: { current: () => ({ provider: 'mock', model: 'm' }) },
      session: {
        id: 'session-2',
        requestHeader: () => undefined,
        snapshotEvents: () => [{ type: 'goal/change', data: { operation: 'create', goal: sampleGoal } }],
      },
    }
    const fakeCtx = {
      logger: { warn() {} },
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

it('selects the first available verifier effort regardless of catalog order', async () => {
  const { preferredEffort } = await import('../lib/verifier.js')
  const order = ['high', 'xhigh', 'medium', 'max', 'low', 'off']
  for (const [i, expected] of order.entries()) {
    assert.equal(preferredEffort({ efforts: order.slice(i).reverse().map(id => ({ id })) }), expected)
  }
  assert.equal(preferredEffort({ efforts: [], defaultEffort: 'other' }), 'other')
})

it('validates the entire managed checklist, nested keys and decision consistency', () => {
  const previous = [{ id: 'T1', content: 'verify', status: 'pending' }]
  const completed = { ...previous[0], status: 'completed', evidence: 'exit 0' }
  const verdict = { decision: 'complete', reason: 'done', continuationPrompt: '', changeReason: 'verified' }
  const parse = todos => parseVerifierOutput(JSON.stringify({ ...verdict, todos }), previous)
  assert.equal(parse(), undefined)
  assert.equal(parse([]), undefined)
  assert.equal(parse([completed, completed]), undefined)
  assert.equal(parse([previous[0]]), undefined)
  assert.equal(parse([{ ...completed, id: 'T2' }]), undefined)
  assert.equal(parse([{ ...completed, evidence: '' }]), undefined)
  assert.equal(parseVerifierOutput(JSON.stringify({ ...verdict, todos: [completed] })
    .replace('"id":"T1"', '"id":"T9","id":"T1"'), previous), undefined)
  assert.equal(parse([completed]).decision, 'complete')
  assert.equal(parse([{ ...completed, id: 'T1.1' }, { ...completed, id: 'T1.2', content: 'test' }]).decision, 'complete')
})
