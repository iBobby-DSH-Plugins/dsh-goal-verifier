import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import GoalService from '@deepseek-ai/dsh-goal'
import SessionStore, { Session } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as nativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import ToolsService from '@deepseek-ai/dsh-tools'
import * as toolGoal from '@deepseek-ai/dsh-tool-goal'
import { bindScopeParent, createScope, scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import { installGoalToolMask, VERIFIER_GOAL_GUIDANCE } from '../lib/tool-mask.js'

const contexts = []
afterEach(async () => {
  await Promise.allSettled(contexts.splice(0).map(c => c.fiber.dispose()))
})

async function setupToolsEnv() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(GoalService)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolsService)
  await ctx.plugin(nativeExecutor)

  const mintScope = async (key, parent) => {
    let scoped
    await ctx.plugin(Object.assign(inner => { scoped = createScope(inner, key) }, { inject: ['tools', 'systemPrompt', 'agents', 'goals'] }))
    if (parent !== undefined) bindScopeParent(key, parent)
    return scoped
  }

  const presetKey = { preset: 'standard' }
  const presetScope = await mintScope(presetKey)
  await presetScope.ctx.plugin(toolGoal)

  async function makeAgent(id, header = {}, parentScope = presetKey) {
    const session = Session.create(id, [], { type: 'session', version: 4, id, createdAt: Date.now(), isSeeded: false, ...header })
    const agent = {
      id,
      options: {},
      session,
      status: 'idle',
      inbox: { nextTurn: [], nextStep: [], append() {}, prepend() {}, remove() {} },
      ctx: null,
    }
    const agentScope = await mintScope(agent, parentScope)
    agent.ctx = agentScope.ctx
    ctx.agents.register(agent)
    return agent
  }

  async function assembledText(agent) {
    const assembly = await ctx.systemPrompt.assemble({ scope: agent })
    return renderPrompt(assembly)
  }

  return { ctx, presetKey, mintScope, makeAgent, assembledText }
}

describe('tool-mask against real DSH ToolsService, SystemPrompt, and tool-goal', () => {
  it('hides update_goal while keeping create_goal and get_goal, and shadows tool:goal prompt', async () => {
    const { ctx, makeAgent, assembledText } = await setupToolsEnv()
    const agent = await makeAgent('session-mask-1')

    assert.ok(ctx.tools.get('create_goal', agent))
    assert.ok(ctx.tools.get('get_goal', agent))
    assert.ok(ctx.tools.get('update_goal', agent))

    const disposeMask = installGoalToolMask(ctx)

    assert.equal(ctx.tools.get('update_goal', agent), undefined)
    assert.ok(ctx.tools.get('create_goal', agent))
    assert.ok(ctx.tools.get('get_goal', agent))
    const schemaNames = ctx.tools.schemas(agent).map(s => s.name)
    assert.ok(!schemaNames.includes('update_goal'))
    assert.ok(schemaNames.includes('create_goal'))
    assert.ok(schemaNames.includes('get_goal'))

    const denial = ctx.tools.checkGuards({ name: 'update_goal', agent, args: {} })
    assert.ok(denial !== undefined)
    assert.match(denial.reason, /update_goal is disabled/)

    const rendered = await assembledText(agent)
    assert.ok(rendered.includes(VERIFIER_GOAL_GUIDANCE))
    assert.ok(!rendered.includes('use update_goal action resume'))

    disposeMask()
    assert.ok(ctx.tools.get('update_goal', agent))
    const restored = await assembledText(agent)
    assert.ok(!restored.includes(VERIFIER_GOAL_GUIDANCE))
  })

  it('preserves a custom create_goal description shadow (dsh-mode-mod compatibility)', async () => {
    const { ctx, makeAgent } = await setupToolsEnv()
    const agent = await makeAgent('session-mask-compat')
    const customDesc = 'Create a persistent goal only when explicitly asked.'
    const source = ctx.tools.executable('create_goal', scopeParentOf(scopeOf(agent.ctx)))
    assert.ok(source)
    agent.ctx.tools.register({ ...source, description: customDesc })

    const disposeMask = installGoalToolMask(ctx)
    assert.equal(ctx.tools.get('update_goal', agent), undefined)
    assert.equal(ctx.tools.get('create_goal', agent)?.description, customDesc)
    disposeMask()
  })

  it('does not leak tool:goal guidance onto presets without goal tools or subagents', async () => {
    const { ctx, mintScope, makeAgent, assembledText } = await setupToolsEnv()
    const emptyPreset = { preset: 'web-research' }
    await mintScope(emptyPreset)
    const researchAgent = await makeAgent('session-research', {}, emptyPreset)
    const subAgent = await makeAgent('child-1', { origin: 'subagent', parentSession: 'session-mask-1', delegationDepth: 1 })

    const disposeMask = installGoalToolMask(ctx)
    const researchPrompt = await assembledText(researchAgent)
    assert.ok(!researchPrompt.includes(VERIFIER_GOAL_GUIDANCE))
    const subPrompt = await assembledText(subAgent)
    assert.ok(!subPrompt.includes(VERIFIER_GOAL_GUIDANCE))
    assert.equal(ctx.tools.get('update_goal', subAgent), undefined)
    disposeMask()
  })
})
