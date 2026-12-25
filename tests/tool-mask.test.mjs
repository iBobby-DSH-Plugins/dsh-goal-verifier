import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import GoalService from '@deepseek-ai/dsh-goal'
import SessionStore, { Session } from '@deepseek-ai/dsh-session-store'
import PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import * as nativeRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolsService from '@deepseek-ai/dsh-tools'
import * as toolGoal from '@deepseek-ai/dsh-tool-goal'
import { bindScopeParent, createScope, scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import { GET_GOAL_DESCRIPTION, installGoalToolMask } from '../lib/tool-mask.js'

const contexts = []
afterEach(async () => {
  await Promise.allSettled(contexts.splice(0).map(c => c.fiber.dispose()))
})

async function setupToolsEnv() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionData)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(GoalService)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolsService)
  await ctx.plugin(nativeRegistry)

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
    const session = Session.fromData(await ctx.sessionData.create({ type: 'session', version: 4, id, createdAt: Date.now(), isSeeded: false, ...header }), { mode: 'create' })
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
  it('eliminates update_goal from tools, get_goal description, and system prompt, and restores cleanly on dispose', async () => {
    const { ctx, makeAgent, assembledText } = await setupToolsEnv()
    const agent = await makeAgent('session-mask-1')

    assert.ok(ctx.tools.get('create_goal', agent))
    assert.ok(ctx.tools.get('get_goal', agent))
    assert.ok(ctx.tools.get('update_goal', agent))
    assert.match(ctx.tools.get('get_goal', agent)?.description ?? '', /update_goal/)
    assert.match(await assembledText(agent), /update_goal/)

    const disposeMask = installGoalToolMask(ctx)

    assert.equal(ctx.tools.get('update_goal', agent), undefined)
    assert.ok(ctx.tools.get('create_goal', agent))
    assert.equal(ctx.tools.get('get_goal', agent)?.description, GET_GOAL_DESCRIPTION)

    const schemas = ctx.tools.getAll(agent)
    const schemaNames = schemas.map(s => s.name)
    assert.ok(!schemaNames.includes('update_goal'))
    assert.ok(schemaNames.includes('create_goal'))
    assert.ok(schemaNames.includes('get_goal'))
    assert.ok(!JSON.stringify(schemas).includes('update_goal'))

    // Shadowed get_goal keeps the exact underlying executable handler.
    const getGoalDef = ctx.tools.get('get_goal', agent)
    assert.ok(getGoalDef)
    assert.equal(typeof getGoalDef.execute, 'function')

    const denial = ctx.tools.checkGuards({ name: 'update_goal', agent, args: {} })
    assert.ok(denial !== undefined)
    assert.ok(!denial.reason.includes('update_goal'))

    // Assembled system prompt has empty tool:goal section and zero update_goal anywhere.
    const assembly = await ctx.systemPrompt.assemble({ scope: agent })
    const goalSection = assembly.sections.find(s => s.name === 'tool:goal')
    assert.equal(goalSection?.text, '')
    const rendered = renderPrompt(assembly)
    assert.ok(!rendered.includes('update_goal'))

    disposeMask()
    assert.ok(ctx.tools.get('update_goal', agent))
    assert.match(ctx.tools.get('get_goal', agent)?.description ?? '', /update_goal/)
    assert.match(await assembledText(agent), /update_goal/)
  })

  it('replaces upstream tool:goal with empty text when attached to an already-live agent mid-session', async () => {
    const { ctx, makeAgent, assembledText } = await setupToolsEnv()
    const agent = await makeAgent('session-mid-upgrade')

    assert.match(await assembledText(agent), /update_goal/)
    const disposeMask = installGoalToolMask(ctx)
    assert.ok(!(await assembledText(agent)).includes('update_goal'))
    const assembly = await ctx.systemPrompt.assemble({ scope: agent })
    assert.equal(assembly.sections.find(s => s.name === 'tool:goal')?.text, '')
    disposeMask()
    assert.match(await assembledText(agent), /update_goal/)
  })

  it('preserves a custom create_goal description shadow', async () => {
    const { ctx, makeAgent } = await setupToolsEnv()
    const agent = await makeAgent('session-mask-compat')
    const customDesc = 'Create a persistent goal only when explicitly asked.'
    const source = ctx.tools.get('create_goal', scopeParentOf(scopeOf(agent.ctx)))
    assert.ok(source)
    agent.ctx.tools.register({ ...source, description: customDesc })

    const disposeMask = installGoalToolMask(ctx)
    assert.equal(ctx.tools.get('update_goal', agent), undefined)
    assert.equal(ctx.tools.get('create_goal', agent)?.description, customDesc)
    assert.equal(ctx.tools.get('get_goal', agent)?.description, GET_GOAL_DESCRIPTION)
    disposeMask()
  })

  it('suppresses upstream tool:goal on subagents and never leaks get_goal onto restricted presets', async () => {
    const { ctx, presetKey, mintScope, makeAgent, assembledText } = await setupToolsEnv()
    const restrictedPreset = { preset: 'restricted-no-goal' }
    const restrictedScope = await mintScope(restrictedPreset, presetKey)
    restrictedScope.ctx.tools.restrict({ deny: ['create_goal', 'get_goal', 'update_goal'] })

    const researchAgent = await makeAgent('session-research', {}, restrictedPreset)
    const subAgent = await makeAgent('child-1', { origin: 'subagent', parentSession: 'session-mask-1', delegationDepth: 1 })

    const disposeMask = installGoalToolMask(ctx)

    // Restricted preset: get_goal stays hidden (shadow must not bypass parent restriction).
    assert.equal(ctx.tools.get('get_goal', researchAgent), undefined)
    assert.equal(ctx.tools.get('update_goal', researchAgent), undefined)
    assert.ok(!(await assembledText(researchAgent)).includes('update_goal'))

    // Subagent inheriting preset with tool-goal: update_goal hidden, tool:goal suppressed, get_goal cleaned.
    assert.equal(ctx.tools.get('update_goal', subAgent), undefined)
    assert.equal(ctx.tools.get('get_goal', subAgent)?.description, GET_GOAL_DESCRIPTION)
    assert.ok(!(await assembledText(subAgent)).includes('update_goal'))
    assert.ok(!JSON.stringify(ctx.tools.getAll(subAgent)).includes('update_goal'))

    // Late restriction on agent itself immediately withdraws get_goal shadow too.
    const liftLateDeny = subAgent.ctx.tools.restrict({ deny: ['get_goal'] })
    assert.equal(ctx.tools.get('get_goal', subAgent), undefined)
    liftLateDeny()
    assert.equal(ctx.tools.get('get_goal', subAgent)?.description, GET_GOAL_DESCRIPTION)

    disposeMask()
  })
})


it('suppresses update_goal in PTC bindings, generated SDK and prompt without changing the selected root', async () => {
  const { ctx, makeAgent } = await setupToolsEnv()
  ctx.provide('ptcRuntime', { language: 'typescript', programFormat: 'function-body' })
  const agent = await makeAgent('ptc-goal')
  const registry = new PtcToolRegistry(agent.ctx, { name: 'run_code' })
  registry.mountRoot()
  const assemble = () => ctx.systemPrompt.assemble({ scope: agent, toolStep: ToolStep.capture(ctx.tools, agent) })
  assert.match(renderPrompt(await assemble()), /update_goal/)
  const dispose = installGoalToolMask(ctx)
  const assembly = await assemble()
  assert.deepEqual(assembly.tools.map(tool => tool.name), ['run_code'])
  assert.doesNotMatch(renderPrompt(assembly), /update_goal/)
  assert.match(renderPrompt(assembly), /Read the current session goal and status/)
  assert.match(registry.bindings(agent).find(tool => tool.name === 'create_goal').description, /only when the user explicitly asks/)
  assert.deepEqual(registry.bindings(agent).map(tool => tool.name).sort(), ['create_goal', 'get_goal'])
  dispose()
  assert.match(renderPrompt(await assemble()), /update_goal/)
})

const nativeTodoHead = 'Record and update a task list to plan multi-step work and show progress; skip it for trivial '
  + 'single-step tasks. Add one todo per concrete step before you start. '

it('switches only inherited main-agent TODO guidance with Goal activation and keeps PTC policy and execution', async () => {
  const { ctx, makeAgent } = await setupToolsEnv()
  ctx.provide('ptcRuntime', { language: 'typescript', programFormat: 'function-body' })
  const original = { name: 'todo_write',
    description: nativeTodoHead + 'While work remains, keep exactly one todo in_progress.',
    parameters: {}, host: 'independent', execute: async () => 'unchanged',
    output: { schema: { type: 'string' }, render: () => [] } }
  ctx.tools.register(original)
  const agent = await makeAgent('main')
  const other = await makeAgent('other')
  const child = await makeAgent('child', { origin: 'subagent', delegationDepth: 1 })
  const dispose = installGoalToolMask(ctx)
  const read = a => ctx.tools.get('todo_write', a)
  assert.equal(read(agent), original)
  const goal = ctx.goals.create(agent, { objective: 'check everything' })
  assert.match(read(agent).description, /Required during an active goal/)
  assert.match(read(agent).description, /exactly one/)
  assert.equal(read(agent).execute, original.execute)
  assert.equal(read(other), original)
  assert.equal(read(child), original)
  const lift = agent.ctx.tools.restrict({ deny: ['todo_write'] })
  assert.equal(read(agent), undefined)
  lift()
  assert.match(read(agent).description, /Required during an active goal/)
  const paused = ctx.goals.pause(agent, goal)
  assert.equal(read(agent), original)
  const registry = new PtcToolRegistry(agent.ctx, { name: 'run_code' })
  registry.mountRoot()
  const todo = () => registry.bindings(agent).find(tool => tool.name === 'todo_write')
  const resumed = ctx.goals.resume(agent, paused)
  assert.match(todo().description, /Required during an active goal/)
  ctx.goals.clear(agent, resumed)
  assert.equal(todo().description, original.description)
  ctx.goals.create(agent, { objective: 'new goal' })
  assert.match(todo().description, /Required during an active goal/)
  ctx.goals.disarm(agent)
  assert.equal(todo().description, original.description)
  dispose()
})
