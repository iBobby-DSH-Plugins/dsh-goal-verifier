import assert from 'node:assert/strict'
import test from 'node:test'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionData from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { Context } from '@deepseek-ai/cordis'
import { bindScopeParent, createScope } from '@deepseek-ai/dsh-scope'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as NativeRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { installGoalToolMask } from '../lib/tool-mask.js'

const name = 'create_goal'
const expected = 'Create a persistent goal only when the user explicitly asks you to keep working across turns or to enable a "goal" or "目标". Complexity or multiple steps alone do not qualify.'

async function setup(t) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionData)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(Tools)
  await ctx.plugin(NativeRegistry)
  const scope = async (key, parent) => {
    let agentScope
    await ctx.plugin(Object.assign(inner => { agentScope = createScope(inner, key) }, { inject: ['tools', 'systemPrompt'] }))
    key.ctx = agentScope.ctx
    return { key, scope: agentScope, binding: parent && bindScopeParent(key, parent) }
  }
  const standard = await scope({ id: 'standard' })
  const research = await scope({ id: 'web-research' })
  research.scope.ctx.tools.restrict({ deny: [name] })
  const live = []
  let created
  const install = () => installGoalToolMask({
    logger: { warn: assert.fail },
    on(event, fn) {
      if (event === 'tools/change') return ctx.on(event, fn)
      if (['agent/disposed', 'goal/changed', 'goal/activation-changed', 'session/event'].includes(event)) return () => {}
      assert.equal(event, 'agent/created')
      created = fn
      return () => { created = undefined }
    },
    agents: { list: () => live },
  })
  const agent = async (id, parent = standard.key) => {
    const result = await scope({ id }, parent)
    live.push(result.key)
    created?.({ agent: result.key })
    return result
  }
  const description = async key => {
    const assembly = await ctx.systemPrompt.assemble({ scope: key })
    assert.equal(assembly.sections.some(section => section.name === 'goal-verifier:goal-guidance'), false)
    return assembly.tools.find(tool => tool.name === name)?.description
  }
  return { ctx, agent, standard, research, description, install }
}

function definition(description = 'Native description') {
  return {
    name, description,
    parameters: { type: 'object', properties: { objective: { type: 'string' } }, required: ['objective'] },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async args => args.objective,
    presentCall: () => ({ card: 'generic', title: 'Create goal' }),
  }
}

test('only the model-facing description changes, including for existing Agents and late native registration', async t => {
  const h = await setup(t)
  const existing = await h.agent('existing')
  const unload = h.install()
  assert.equal(await h.description(existing.key), undefined)
  const original = definition()
  const remove = h.ctx.tools.register(original)
  const fresh = await h.agent('fresh')
  for (const { key } of [existing, fresh]) {
    assert.equal(await h.description(key), expected)
    const actual = h.ctx.tools.get(name, key)
    assert.notEqual(actual, original)
    assert.deepEqual(actual, { ...original, description: expected })
    const result = await h.ctx.tools.execute({ agent: key, signal: new AbortController().signal,
      calls: [{ type: 'tool-call', id: 'call', name, arguments: '{"objective":"check"}' }] })
    assert.equal(result.results[0].result.value, 'check')
  }
  assert.equal(h.ctx.tools.get(name), original)
  remove()
  assert.equal(await h.description(existing.key), undefined)
  h.ctx.tools.register(definition('Restored native description'))
  assert.equal(await h.description(existing.key), expected)
  await fresh.scope.dispose()
  assert.equal(h.ctx.tools.get(name, fresh.key).description, 'Restored native description')
  unload()
  assert.equal(await h.description(existing.key), 'Restored native description')
})

test('an inherited preset registration is replaced even without a global tool', async t => {
  const h = await setup(t)
  const native = definition('Preset-native description')
  const remove = h.standard.key.ctx.tools.register(native)
  const owned = await h.agent('preset-agent')
  const unload = h.install()
  t.after(unload)
  assert.equal(h.ctx.tools.get(name), undefined)
  assert.equal(await h.description(owned.key), expected)
  assert.deepEqual(h.ctx.tools.get(name, owned.key), { ...native, description: expected })

  const lift = owned.key.ctx.tools.restrict({ deny: [name] })
  assert.equal(h.ctx.tools.get(name, owned.key), undefined)
  lift()
  assert.equal(await h.description(owned.key), expected)

  remove()
  assert.equal(h.ctx.tools.get(name, owned.key), undefined)
})

test('recomposition and live tool masks never expose the description shadow as a capability', async t => {
  const h = await setup(t)
  h.ctx.tools.register(definition())
  const moving = await h.agent('moving')
  const initialResearch = await h.agent('research', h.research.key)
  const unload = h.install()
  t.after(unload)
  assert.equal(await h.description(moving.key), expected)
  assert.equal(h.ctx.tools.get(name, initialResearch.key), undefined)
  const lift = moving.key.ctx.tools.restrict({ deny: [name] })
  assert.equal(h.ctx.tools.get(name, moving.key), undefined)
  lift()
  assert.equal(await h.description(moving.key), expected)
  moving.binding.rebind(h.research.key)
  h.ctx.emit('tools/change') // The Host preset registry emits this after recompose.
  assert.equal(h.ctx.tools.get(name, moving.key), undefined)
  assert.equal(await h.description(moving.key), undefined)
  moving.binding.rebind(h.standard.key)
  h.ctx.emit('tools/change')
  assert.equal(await h.description(moving.key), expected)
  assert.equal(await h.description(initialResearch.key), undefined)
})

test('an existing scoped override survives global withdrawal', async t => {
  const h = await setup(t)
  const original = definition()
  const remove = h.ctx.tools.register(original)
  const scoped = await h.agent('scoped')
  const visible = await h.agent('visible')
  scoped.key.ctx.tools.register(definition('Scoped override'))
  const unload = h.install()
  t.after(unload)
  assert.equal(await h.description(scoped.key), 'Scoped override')
  assert.equal(await h.description(visible.key), expected)
  remove()
  assert.equal(h.ctx.tools.get(name, visible.key), undefined)
  assert.equal(h.ctx.tools.get(name, scoped.key).description, 'Scoped override')
})
