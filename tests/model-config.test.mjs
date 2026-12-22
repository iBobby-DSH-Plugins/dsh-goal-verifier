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
import * as toolGoal from '@deepseek-ai/dsh-tool-goal'
import ToolsService from '@deepseek-ai/dsh-tools'
import * as goalVerifier from '../lib/index.js'

const contexts = []
const tempDirs = []
const originalDshHome = process.env.DSH_HOME

afterEach(async () => {
  await Promise.allSettled(contexts.splice(0).map(c => c.fiber.dispose()))
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  if (originalDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalDshHome
})

function makeTempHome() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-gv-home-'))
  tempDirs.push(dir)
  process.env.DSH_HOME = dir
  return dir
}

class CatalogAdapter extends LlmAdapter {
  constructor(spec, onStream) {
    super()
    this.spec = spec
    this.onStream = onStream
    this.requests = []
  }
  providerInfo(provider) {
    return { id: provider, name: this.spec[provider]?.name ?? provider }
  }
  async listModels(provider) {
    const entry = this.spec[provider]
    if (entry?.failList) throw new Error(entry.failList)
    return (entry?.models ?? []).map(m => ({ provider, id: m.id, name: m.name ?? m.id }))
  }
  async resolveModel(provider, model) {
    const entry = this.spec[provider]?.models?.find(m => m.id === model)
    return {
      provider,
      id: model,
      name: entry?.name ?? model,
      ...(entry?.reasoning ? { reasoning: entry.reasoning } : {}),
    }
  }
  async *stream(options) {
    if (options.purpose === 'compaction') { yield* textChunks('summary'); return }
    if (options.purpose === 'goal-adjustment') { yield* textChunks('{"decision":"unchanged","objective":""}'); return }
    this.requests.push(options)
    const chunks = await this.onStream(options, this.requests.length)
    for (const chunk of chunks) yield chunk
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

async function invokeJsonRoute(route, { url, method = 'GET', body, remoteAddress = '127.0.0.1', host = '127.0.0.1:61807' }) {
  const req = Object.assign(new EventEmitter(), {
    url,
    method,
    socket: { remoteAddress },
    headers: { host },
  })
  let statusCode = 0
  let raw = ''
  const res = {
    writeHead(code) { statusCode = code },
    end(chunk) { raw += chunk ?? '' },
  }
  const done = Promise.resolve(route.handler(req, res))
  if (body !== undefined) {
    queueMicrotask(() => {
      req.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8'))
      req.emit('end')
    })
  }
  await done
  return { statusCode, body: raw ? JSON.parse(raw) : null }
}

describe('dedicated goal verification model store, HTTP API, and live hot switching', () => {
  it('persists model selection atomically and resolves precedence over plugin config', async () => {
    const home = makeTempHome()
    assert.equal(goalVerifier.readStoredVerifierModelSync(home), undefined)

    const defaults = {
      verifierProvider: 'deepseek',
      verifierModel: 'deepseek-chat',
      verifierReasoningEffort: '',
      maxTokens: 4096,
    }
    assert.deepEqual(goalVerifier.resolveEffectiveSelection(undefined, defaults), {
      mode: 'custom',
      provider: 'deepseek',
      model: 'deepseek-chat',
      reasoningEffort: '',
      source: 'plugin-config',
    })

    const savedCustom = await goalVerifier.writeStoredVerifierModel({
      mode: 'custom',
      provider: 'zai',
      model: 'glm-5',
      reasoningEffort: 'low',
    }, home)
    assert.deepEqual(goalVerifier.readStoredVerifierModelSync(home), savedCustom)
    assert.deepEqual(goalVerifier.resolveEffectiveSelection(savedCustom, defaults), {
      mode: 'custom',
      provider: 'zai',
      model: 'glm-5',
      reasoningEffort: 'low',
      source: 'stored',
    })

    // Explicit follow-session stored by UI overrides static plugin config.
    const savedFollow = await goalVerifier.writeStoredVerifierModel({ mode: 'follow-session' }, home)
    assert.deepEqual(goalVerifier.resolveEffectiveSelection(savedFollow, defaults), {
      mode: 'follow-session',
      provider: '',
      model: '',
      reasoningEffort: '',
      source: 'stored',
    })

    // Malformed file degrades cleanly to undefined with warning.
    const storeFile = goalVerifier.modelConfigStorePath(home)
    mkdirSync(dirname(storeFile), { recursive: true })
    writeFileSync(storeFile, '{"version":1,"mode":"custom","provider":"","model":""}', 'utf8')
    const warnings = []
    assert.equal(goalVerifier.readStoredVerifierModelSync(home, m => warnings.push(m)), undefined)
    assert.equal(warnings.length, 1)
  })

  it('serves provider catalog with partial-failure tolerance and switches live verifier model immediately', async () => {
    makeTempHome()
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
    await ctx.plugin(toolGoal)
    await ctx.plugin(AgentLoop, {})
    ctx.on('session/flush', () => {})

    let step = 0
    const adapter = new CatalogAdapter({
      primary: {
        name: 'Primary Provider',
        models: [{ id: 'primary-big', name: 'Primary Big' }],
      },
      verifierFast: {
        name: 'Fast Verifier',
        models: [{
          id: 'fast-judge',
          name: 'Fast Judge',
          reasoning: {
            efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
            defaultEffort: 'high',
          },
        }],
      },
      brokenLocal: {
        name: 'Broken Local',
        failList: 'ECONNREFUSED 127.0.0.1:1234',
      },
    }, (opts) => {
      if (opts.purpose === 'goal-verifier') {
        return textChunks('{"decision":"complete","reason":"核验通过","continuationPrompt":""}')
      }
      step += 1
      if (step === 1 || step === 3) {
        return toolCallChunks('c-' + step, 'create_goal', { objective: '完成任务 ' + step })
      }
      return textChunks('已完成并核验。')
    })

    ctx.llm.registerAdapter(['primary', 'verifierFast', 'brokenLocal'], adapter)

    const routes = provideOwnerRoutes(ctx)

    await ctx.plugin(goalVerifier)

    const getRoute = routes.get('/api/goal-verifier/model-config')
    const postRoute = routes.get('/api/goal-verifier/model-config')
    const effortsRoute = routes.get('/api/goal-verifier/model-efforts')
    assert.ok(getRoute && postRoute && effortsRoute)

    // 1. Loopback enforcement & validation.
    const forbidden = await invokeJsonRoute(getRoute, { url: '/api/goal-verifier/model-config', remoteAddress: '192.168.1.9' })
    assert.equal(forbidden.statusCode, 403)
    const badCustom = await invokeJsonRoute(postRoute, {
      url: '/api/goal-verifier/model-config',
      method: 'POST',
      body: { mode: 'custom', provider: 'verifierFast', model: '' },
    })
    assert.equal(badCustom.statusCode, 400)

    // 2. Initial GET returns follow-session + healthy providers + per-provider error isolation.
    const initial = await invokeJsonRoute(getRoute, { url: '/api/goal-verifier/model-config' })
    assert.equal(initial.statusCode, 200)
    assert.equal(initial.body.config.mode, 'follow-session')
    assert.equal(initial.body.providers.length, 3)
    assert.equal(initial.body.providers[0].models[0].id, 'primary-big')
    assert.equal(initial.body.providers[1].models[0].id, 'fast-judge')
    assert.match(initial.body.providers[2].error, /ECONNREFUSED/)

    // 3. Efforts lookup returns advertised efforts and defaultEffort.
    const effortsRes = await invokeJsonRoute(effortsRoute, {
      url: '/api/goal-verifier/model-efforts?provider=verifierFast&model=fast-judge',
    })
    assert.equal(effortsRes.statusCode, 200)
    assert.equal(effortsRes.body.defaultEffort, 'high')
    assert.deepEqual(effortsRes.body.efforts.map(e => e.id), ['off', 'low', 'high'])

    // 4. POST dedicated model + low reasoning effort.
    const saved = await invokeJsonRoute(postRoute, {
      url: '/api/goal-verifier/model-config',
      method: 'POST',
      body: { mode: 'custom', provider: 'verifierFast', model: 'fast-judge', reasoningEffort: 'low' },
    })
    assert.equal(saved.statusCode, 200)
    assert.equal(saved.body.config.mode, 'custom')
    assert.equal(saved.body.config.provider, 'verifierFast')
    assert.equal(saved.body.config.model, 'fast-judge')
    assert.equal(saved.body.config.reasoningEffort, 'low')
    assert.equal(saved.body.selectedEfforts.defaultEffort, 'high')

    // 5. Run a goal turn on primary/primary-big -> verifier MUST route to verifierFast/fast-judge with effort=low!
    const agent = await ctx.agentLoop.create('session-dedicated-1', { provider: 'primary', model: 'primary-big' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: '开启 goal 任务 1' }], source: { kind: 'user' } }))
    const goal1 = await waitFor(() => ctx.goals.get(agent)?.phase === 'complete' ? ctx.goals.get(agent) : null)
    assert.equal(goal1.phase, 'complete')

    const verifierReqs1 = adapter.requests.filter(r => r.purpose === 'goal-verifier')
    assert.equal(verifierReqs1.length, 1)
    assert.equal(verifierReqs1[0].provider, 'verifierFast')
    assert.equal(verifierReqs1[0].model, 'fast-judge')
    assert.equal(verifierReqs1[0].reasoningEffort, 'low')
    assert.equal(verifierReqs1[0].messages.length, 1)
    assert.deepEqual(verifierReqs1[0].tools, [])
    assert.match(verifierReqs1[0].messages[0].content[0].text, /开启 goal 任务 1/)

    // 6. Hot-switch back to follow-session -> next goal turn routes verifier back to primary/primary-big without restart!
    const reset = await invokeJsonRoute(postRoute, {
      url: '/api/goal-verifier/model-config',
      method: 'POST',
      body: { mode: 'follow-session' },
    })
    assert.equal(reset.statusCode, 200)
    assert.equal(reset.body.config.mode, 'follow-session')
    assert.equal(reset.body.selectedEfforts, null)

    agent.followup(createUserMessage({ content: [{ type: 'text', text: '开启 goal 任务 2' }], source: { kind: 'user' } }))
    await waitFor(() => adapter.requests.filter(r => r.purpose === 'goal-verifier').length === 2)
    const verifierReqs2 = adapter.requests.filter(r => r.purpose === 'goal-verifier')
    assert.equal(verifierReqs2[1].provider, 'primary')
    assert.equal(verifierReqs2[1].model, 'primary-big')
    assert.equal(verifierReqs2[1].reasoningEffort, undefined)
    assert.equal(verifierReqs2[1].system, verifierReqs1[0].system)
    assert.doesNotMatch(verifierReqs2[1].messages[0].content[0].text, /任务 1|goal_execution/)
  })
})
