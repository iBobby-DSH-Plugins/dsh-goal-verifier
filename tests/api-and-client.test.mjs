import { provideOwnerRoutes } from './web-fixture.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, it } from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import GoalService from '@deepseek-ai/dsh-goal'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as nativeRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolsService from '@deepseek-ai/dsh-tools'
import * as goalVerifier from '../lib/index.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const contexts = []
afterEach(async () => {
  await Promise.allSettled(contexts.splice(0).map(c => c.fiber.dispose()))
})

function loadClientBundle(menus = []) {
  let registration = null
  runInNewContext(readFileSync(join(root, 'lib/client.js'), 'utf8'), {
    window: { __ModuleLoader__: { load(value) { registration = value } } },
  })
  assert.equal(registration?.id, 'dsh-goal-verifier')
  const req = createRequire(import.meta.url)
  return registration.factory(specifier => specifier === '@deepseek-ai/dsh-client-ui-primitives' ? {
    Button: ({ children }) => React.createElement('button', null, children),
    IconChevronDownOutlineRegular: () => null,
    Menu: ({ anchor, items, selectedId, onSelect }) => {
      menus.push({ items, selectedId, onSelect })
      assert.ok(items.some(item => item.id === selectedId))
      return React.createElement('div', null, anchor, items.map(item => item.label))
    },
  } : req(specifier))
}

describe('HTTP / SSE wait-status API and Client UI bundle', () => {
  it('enforces loopback security and streams live SSE waiting updates', async () => {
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

    const routes = provideOwnerRoutes(ctx)

    await ctx.plugin(goalVerifier)

    const agent = (await ctx.agents.create({ sessionId: 'session-sse-1', agentOptions: { provider: 'mock', model: 'mock-m' } })).agent
    // Pre-register a subagent so creating the goal enters waiting cleanly without firing an LLM call.
    ctx.emit('subagent/start', {
      runId: 'run-live-1',
      provider: 'spawn',
      parentSessionId: 'session-sse-1',
      id: 'child-live-1',
      local: true,
    })
    const goal = ctx.goals.create(agent, { objective: 'SSE test' })
    assert.deepEqual(ctx.sessionProjections.getProjections(agent.session).values.goalRoundRequests, {
      goalId: goal.id,
      rounds: [],
    })

    // Reject non-loopback request.
    const statusRoute = routes.get('/api/goal-verifier/status')
    let forbiddenCode = 0
    await statusRoute.handler(
      { url: '/api/goal-verifier/status?session=session-sse-1', socket: { remoteAddress: '10.0.0.5' }, headers: { host: '127.0.0.1:61807' } },
      { writeHead(c) { forbiddenCode = c }, end() {} },
    )
    assert.equal(forbiddenCode, 403)

    // Connect SSE stream and push subagent/start + subagent/end.
    const eventsRoute = routes.get('/api/goal-verifier/events')
    const req = Object.assign(new EventEmitter(), {
      url: '/api/goal-verifier/events?session=session-sse-1',
      socket: { remoteAddress: '127.0.0.1' },
      headers: { host: '127.0.0.1:61807' },
    })
    const chunks = []
    const res = {
      writableEnded: false,
      writeHead() {},
      flushHeaders() {},
      write(chunk) { chunks.push(chunk) },
      end() { this.writableEnded = true },
    }
    await eventsRoute.handler(req, res)

    ctx.emit('subagent/start', {
      runId: 'run-live-1',
      provider: 'spawn',
      parentSessionId: 'session-sse-1',
      id: 'child-live-1',
      local: true,
    })
    ctx.emit('subagent/end', {
      runId: 'run-live-1',
      provider: 'spawn',
      parentSessionId: 'session-sse-1',
      id: 'child-live-1',
      local: true,
      stopReason: 'completed',
    })
    req.emit('close')

    const payloads = chunks
      .filter(c => c.startsWith('data: '))
      .map(c => JSON.parse(c.slice(6).trim()))
    assert.ok(payloads.some(p => p.phase === 'waiting' && p.items.length === 1 && p.items[0].kind === 'subagent'))
    assert.equal(payloads.at(-1).phase, 'idle')
  })

  it('places native /goal input outside analysis and removes only the creation receipt before grouping', () => {
    const client = loadClientBundle()
    const project = node => node
    const command = { kind: 'command', target: 'chat', buildViewNode: project }
    const compact = { kind: 'compaction', target: 'chat', buildViewNode: project }
    const entries = [command, compact]
    let sync, dispose
    client.apply({
      slots: { inject() {} },
      uiConversation: { events: {
        entries: () => entries,
        subscribe(fn) { sync = fn; return () => { sync = undefined } },
      } },
      effect(install) { dispose = install() },
    })
    const input = { kind: 'goal-command-input', target: 'chat', buildViewNode: project }
    entries.push(input)
    sync()
    const bubble = Object.freeze({ key: 'input', kind: 'command-input', visibility: 'visible', data: { text: '/goal verify' } })
    const row = input.buildViewNode(bubble)
    assert.equal(row.groupTree, 'input')
    assert.equal(row.key, bubble.key)
    assert.equal(row.data, bubble.data)
    assert.equal(row.visibility, 'visible')
    assert.equal(input.buildViewNode(null), null)
    const exchange = { ...bubble, groupTree: 'exchange' }
    assert.equal(input.buildViewNode(exchange), exchange)
    const receipt = outcome => ({ kind: 'command', visibility: 'visible', data: { name: 'goal', outcome } })
    const created = receipt({ kind: 'success', text: 'Goal created\nStatus: active' })
    assert.equal(command.buildViewNode(created).visibility, 'hidden')
    for (const outcome of [null, { kind: 'error' }, { kind: 'success', text: 'Goal status' }]) {
      const result = command.buildViewNode(receipt(outcome))
      assert.equal(result.visibility, 'visible')
      assert.equal(result.groupTree, 'turn')
    }
    const other = { ...created, data: { ...created.data, name: 'other' } }
    assert.equal(command.buildViewNode(other), other)
    assert.equal(compact.buildViewNode, project)
    entries.pop()
    sync()
    assert.equal(input.buildViewNode, project)
    entries.push(input)
    sync()
    assert.equal(input.buildViewNode(bubble).groupTree, 'input')
    dispose()
    assert.equal(sync, undefined)
    assert.equal(input.buildViewNode, project)
    assert.equal(command.buildViewNode, project)
  })

  it('renders a localized live planning divider without claiming a verification iteration', () => {
    const client = loadClientBundle()
    for (const labels of [client.LABELS_ZH, client.LABELS_EN]) {
      for (const updating of [false, true]) {
        const html = renderToStaticMarkup(React.createElement(client.GoalPlanningDivider, {
          labels, progress: { goalId: 'goal', startedAt: Date.now() - 65000, updating },
        }))
        assert.ok(html.includes(updating ? labels.updatingTodos : labels.creatingTodos))
        assert.match(html, /role="status"/)
        assert.match(html, /dgv-divider-label-running/)
        assert.match(html, /1m [56]s/)
        assert.doesNotMatch(html, /Iteration|迭代|data-goal-verifier-iteration/)
      }
    }
  })

  it('loads client bundle, formats ZH/EN waiting badge, and locates GoalBar action insertion point', () => {
    const menus = []
    const client = loadClientBundle(menus)
    assert.equal(typeof client.apply, 'function')
    assert.deepEqual([...client.inject], ['slots', 'uiConversation'])

    // Registers into conversation.input.dock, conversation.chat.turnTail, plugins.bundle.config,
    // and the official Session Panel custom section slot.
    const registered = []
    client.apply({
      slots: {
        inject(key, cb) { registered.push({ key, reg: cb() }); return () => {} },
        register(spec, comp) { return { spec, comp } },
      },
    })
    assert.equal(registered.length, 4)
    assert.equal(registered[0].key, 'conversation.input.dock')
    assert.equal(registered[0].reg.spec.id, 'goal-verifier-status')
    assert.equal(registered[1].key, 'conversation.chat.turnTail')
    assert.equal(registered[1].reg.spec.id, 'goal-verifier-turn-divider')
    assert.equal(registered[2].key, 'plugins.bundle.config')
    assert.equal(registered[2].reg.spec.key, 'dsh-goal-verifier')
    for (const labels of [client.LABELS_ZH, client.LABELS_EN]) {
      assert.doesNotMatch(labels.modelEmpty, /上方|above/i)
      assert.doesNotMatch(labels.modelUnavailableWarn('provider', 'model'), /上方|above/i)
    }
    assert.equal(registered[3].key, 'conversation.session.panel.section')
    assert.equal(registered[3].reg.spec.id, 'goal-verifier-goal-status')
    assert.equal(registered[3].reg.spec.order, 20)
    assert.equal(typeof registered[3].reg.spec.label, 'function')
    assert.match(registered[3].reg.spec.label(), /目标状态|Goal status/)

    // Goal verification divider formatting & SSR rendering across all lifecycle states.
    assert.equal(client.formatVerificationRoute({ provider: 'zai', model: 'glm-5', reasoningEffort: 'low' }), 'zai / glm-5 (low)')
    assert.equal(client.formatVerificationDuration(1000, 4400), '3.4s')
    assert.equal(client.formatVerificationDuration(1000, 1020), '<0.1s')
    assert.equal(client.formatVerificationDuration(1000, 73000), '1m 12s')
    assert.equal(client.formatVerificationDuration(1000, undefined), '')

    const emptyTurnHtml = renderToStaticMarkup(React.createElement(client.GoalVerificationTurnList, {
      turn: 1,
      records: [],
      labels: client.LABELS_ZH,
    }))
    assert.equal(emptyTurnHtml, '')

    const runningHtml = renderToStaticMarkup(React.createElement(client.GoalVerificationDividerItem, {
      record: {
        id: 'g1:iter:1',
        goalId: 'g1',
        revision: 1,
        iteration: 1, retryCount: 1,
        turn: 1,
        outcome: 'running',
        provider: 'zai',
        model: 'glm-5',
        startedAt: 1000,
      },
      labels: client.LABELS_ZH,
    }))
    assert.match(runningHtml, /第 1 次迭代/)
    assert.match(runningHtml, /目标校验中（第 1 次重试）/)
    assert.match(runningHtml, /dgv-divider-label-running/)
    assert.doesNotMatch(runningHtml, /dgv-divider-icon/)

    const incompleteExpandedHtml = renderToStaticMarkup(React.createElement(client.GoalVerificationTurnList, {
      turn: 1,
      records: [{
        id: 'g1:iter:1',
        goalId: 'g1',
        revision: 1,
        iteration: 1,
        turn: 1,
        outcome: 'incomplete',
        provider: 'zai',
        model: 'glm-5',
        reasoningEffort: 'low',
        reason: 'Tests were not run yet.',
        nextAction: 'Run pnpm test',
        startedAt: 1000,
        finishedAt: 4200,
      }],
      labels: client.LABELS_ZH,
      defaultExpanded: true,
    }))
    assert.match(incompleteExpandedHtml, /目标未完成，任务继续/)
    assert.match(incompleteExpandedHtml, /dgv-divider-icon/)
    assert.ok(incompleteExpandedHtml.includes('zai / glm-5 (low)'))
    assert.match(incompleteExpandedHtml, /3.2s/)
    assert.match(incompleteExpandedHtml, /Tests were not run yet./)
    assert.match(incompleteExpandedHtml, /Run pnpm test/)
    for (const [labels, heading] of [[client.LABELS_ZH, '续轮提示词'], [client.LABELS_EN, 'Continuation prompt']]) {
      const html = renderToStaticMarkup(React.createElement(client.GoalVerificationDividerItem, {
        record: { id: 'continue', iteration: 1, outcome: 'incomplete', startedAt: 1000, finishedAt: 2000,
          reason: 'Missing checks', continuationPrompt: '<script>\n' + '检查'.repeat(2500) + 'end',
          nextAction: 'legacy hint' },
        labels, defaultExpanded: true,
      }))
      assert.ok(html.includes(heading))
      assert.ok(html.includes('&lt;script&gt;\n' + '检查'.repeat(2500) + 'end'))
      assert.doesNotMatch(html, /legacy hint/)
    }

    const setup = client.isGoalSetupRow
    const receipt = { kind: 'success', text: 'Goal created\nStatus: active' }
    assert.ok(setup('command', { name: 'goal', outcome: receipt }))
    assert.ok(!setup('command', { name: 'goal', outcome: { ...receipt, kind: 'error' } }))
    assert.ok(!setup('command', { name: 'goal', outcome: { ...receipt, text: 'Goal\nStatus: active' } }))
    assert.ok(!setup('command', { name: 'other', outcome: receipt }))
    assert.ok(setup('context', { source: { kind: 'goal-objective', revision: 1 } }))
    assert.ok(!setup('context', { source: { kind: 'goal-objective', revision: 2 } }))
    const start = { source: { kind: 'goal', round: 1 }, content: [{ type: 'text',
      text: '<goal_execution>\nBegin the active goal. Use get_goal if the objective is missing or incomplete.\n</goal_execution>' }] }
    assert.ok(setup('turn-trigger', start))
    assert.ok(!setup('turn-trigger', { ...start, content: [{ type: 'text', text: 'resume' }] }))
    const linked = { outcome: 'incomplete', goalId: 'goal', revision: 2, handoffRows: { checkpoint: 45, trigger: 50 }, continuationPrompt: 'resume' }
    const source = { kind: 'goal', goalId: 'goal', revision: 2 }
    const completed = { outcome: 'complete', completionCheckpoint: 78 }
    assert.equal(client.handoffForRow([completed], 'compaction', { seq: 78 }), completed)
    assert.equal(client.handoffForRow([completed], 'compaction', { seq: 79 }), undefined)
    assert.equal(client.handoffForRow([completed], 'turn-trigger', { seq: 78 }), undefined)
    assert.equal(client.handoffForRow([linked], 'compaction', { seq: 45 }), linked)
    assert.equal(client.handoffForRow([linked], 'compaction', { seq: 46 }), undefined)
    assert.equal(client.handoffForRow([linked], 'compaction', {}), undefined)
    assert.equal(client.handoffForRow([linked], 'turn-trigger', { seq: 50, source }), linked)
    assert.equal(client.handoffForRow([linked], 'turn-trigger', { seq: 50, source: { ...source, revision: 1 } }), undefined)
    assert.equal(client.handoffForRow([linked], 'turn-trigger', { seq: 50, source: { ...source, kind: 'schedule' } }), undefined)
    const timeline = fields => renderToStaticMarkup(React.createElement(client.GoalVerificationTurnList, {
      turn: 1, labels: client.LABELS_EN, defaultExpanded: true,
      records: [{ id: 'verify', iteration: 1, turn: 1, startedAt: 1000, outcome: 'running', ...fields }],
      compaction: fields.compactions ? React.createElement('div', { 'data-native-row': true }) : null,
    }))
    assert.doesNotMatch(timeline({ compacting: true }), /Verifying goal/)
    const applied = timeline({ compactions: [{ turn: 1 }], outcome: 'incomplete', continuationPrompt: 'handoff text',
      handoffRows: { checkpoint: 45, trigger: 50 }, reason: 'pending' })
    assert.match(applied, /data-native-row.*data-goal-fork-target="45".*Goal incomplete, continuing.*pending/)
    assert.doesNotMatch(applied, /handoff text/)
    assert.match(timeline({ ...completed, compactions: [{ turn: 1 }] }),
      /data-native-row.*data-goal-fork-target="78".*Goal complete/)
    assert.doesNotMatch(timeline({ ...completed, compactions: [{ turn: 2 }] }), /data-goal-fork-target/)
    assert.doesNotMatch(timeline({ outcome: 'incomplete', compactions: [{ turn: 1 }] }), /data-goal-fork-target/)
    assert.doesNotMatch(timeline({}), /Context compacted/)
    for (const [outcome, zhPattern, enPattern] of [
      ['complete', /目标已完成，任务结束/, /Goal complete, ending task/],
      ['blocked', /目标已阻塞/, /Goal blocked/],
      ['cancelled', /目标校验已中断/, /Goal verification interrupted/],
      ['failed', /目标校验失败/, /Goal verification failed/],
    ]) {
      const rec = {
        id: `g1:${outcome}`,
        goalId: 'g1',
        revision: 1,
        iteration: 2,
        turn: 2,
        outcome,
        reason: `detail-${outcome}`,
        startedAt: 1000,
        finishedAt: 2500,
      }
      const zhHtml = renderToStaticMarkup(React.createElement(client.GoalVerificationDividerItem, {
        record: rec,
        labels: client.LABELS_ZH,
      }))
      const enHtml = renderToStaticMarkup(React.createElement(client.GoalVerificationDividerItem, {
        record: rec,
        labels: client.LABELS_EN,
      }))
      assert.match(zhHtml, zhPattern)
      assert.match(enHtml, enPattern)
    }

    // Model key encoding & GoalVerifierModelCardView SSR rendering (follow, custom + efforts, unavailable)
    const encoded = client.encodeModelKey('zai', 'glm-5')
    assert.deepEqual({ ...client.decodeModelKey(encoded) }, { provider: 'zai', model: 'glm-5' })
    assert.equal(client.decodeModelKey(''), null)

    const sampleProviders = [
      { id: 'deepseek', name: 'DeepSeek', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] },
      { id: 'zai', name: 'zai', models: [{ id: 'glm-5', name: 'GLM-5' }] },
      { id: 'lmstudio', name: 'LM Studio', models: [], error: 'connection refused' },
    ]
    assert.equal(client.isModelInCatalog(sampleProviders, 'zai', 'glm-5'), true)
    assert.equal(client.isModelInCatalog(sampleProviders, 'missing', 'x'), false)

    const followHtml = renderToStaticMarkup(React.createElement(client.GoalVerifierModelCardView, {
      labels: client.LABELS_ZH,
      loading: false,
      saving: false,
      error: '',
      selection: { mode: 'follow-session', provider: '', model: '', reasoningEffort: '', source: 'default' },
      providers: sampleProviders,
      efforts: null,
      loadingEfforts: false,
      onSelectModelKey: () => {},
      onSelectEffort: () => {},
      onResetFollow: () => {},
      onRefresh: () => {},
    }))
    assert.match(followHtml, /目标检验模型/)
    assert.match(followHtml, /跟随当前会话模型（默认）/)
    assert.match(followHtml, /DeepSeek Chat/)
    assert.match(followHtml, /LM Studio/)

    const changes = []
    menus.length = 0
    const customHtml = renderToStaticMarkup(React.createElement(client.GoalVerifierModelCardView, {
      labels: client.LABELS_ZH,
      loading: false,
      saving: false,
      error: '',
      selection: { mode: 'custom', provider: 'zai', model: 'glm-5', reasoningEffort: 'low', source: 'stored' },
      providers: sampleProviders,
      efforts: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'high' },
      loadingEfforts: false,
      onSelectModelKey: key => changes.push(['model', key]),
      onSelectEffort: effort => changes.push(['effort', effort]),
      onResetFollow: () => {},
      onRefresh: () => {},
    }))
    assert.match(customHtml, /专用模型/)
    assert.match(customHtml, /推理强度/)
    assert.match(customHtml, /自动选择（High）/)
    assert.doesNotMatch(customHtml, /已保存|role="status"/)

    const [model, effort] = menus
    assert.equal(model.selectedId, encoded)
    assert.equal(effort.selectedId, 'low')
    model.onSelect(encoded)
    effort.onSelect('low')
    assert.deepEqual(changes, [])
    model.onSelect('')
    effort.onSelect('high')
    assert.deepEqual(changes, [['model', ''], ['effort', 'high']])

    const unavailableHtml = renderToStaticMarkup(React.createElement(client.GoalVerifierModelCardView, {
      labels: client.LABELS_ZH,
      loading: false,
      saving: false,
      error: '',
      selection: { mode: 'custom', provider: 'removed-provider', model: 'old-m', reasoningEffort: '', source: 'stored' },
      providers: sampleProviders,
      efforts: null,
      loadingEfforts: false,
      onSelectModelKey: () => {},
      onSelectEffort: () => {},
      onResetFollow: () => {},
      onRefresh: () => {},
    }))
    assert.match(unavailableHtml, /模型不可用/)
    assert.ok(unavailableHtml.includes('removed-provider / old-m'))

    // Render WaitStatusBadge in Chinese waiting state
    const zhLabels = {
      waitingBadge: '正在等待自动唤醒',
      verifyingBadge: '正在核验目标',
      popoverTitle: n => `正在等待以下任务完成后自动唤醒（${n}）`,
      verifyingTitle: '正在核验当前目标状态',
      verifyingBody: '核验中',
      kindSubagent: '子代理',
      kindJobBash: '后台命令',
      kindJobWorkflow: '后台工作流',
      kindJobTerminal: '后台终端',
      kindJobOther: '后台任务',
      kindSchedule: '定时唤醒',
      statusRunning: '运行中',
      statusStopping: '停止中',
      statusActive: '等待触发',
      nextTrigger: '下次唤醒：',
    }
    const snapshot = {
      sessionId: 's1',
      goalActive: true,
      phase: 'waiting',
      items: [
        { kind: 'subagent', id: 'r1', title: 'code_explorer', detail: 'spawn', status: 'running' },
        { kind: 'job', id: 'bash-1', jobKind: 'bash', title: 'pnpm test', status: 'running' },
        { kind: 'schedule', id: 'sc-1', title: '巡检', status: 'active', scheduledAtLocal: '2026-12-11 13:00' },
      ],
      updatedAt: 1,
    }
    const html = renderToStaticMarkup(React.createElement(client.WaitStatusBadge, { snapshot, labels: zhLabels }))
    assert.match(html, /正在等待自动唤醒/)
    assert.match(html, /data-goal-verifier-badge="waiting"/)
    assert.equal(client.kindLabelFor(snapshot.items[0], zhLabels), '子代理')
    assert.equal(client.kindLabelFor(snapshot.items[1], zhLabels), '后台命令')
    assert.equal(client.kindLabelFor(snapshot.items[2], zhLabels), '定时唤醒')
    assert.equal(client.metaLineFor(snapshot.items[2], zhLabels), '下次唤醒：2026-12-11 13:00')

    // Fake minimal DOM to test findGoalBarActionInsertionPoint in view vs edit mode.
    const actionsDiv = { tagName: 'DIV', querySelectorAll: sel => sel === 'button' ? [{}, {}, {}] : [] }
    const barDiv = { lastElementChild: actionsDiv }
    let hasEditor = false
    const goalBar = {
      firstElementChild: barDiv,
      querySelector: () => (hasEditor ? {} : null),
    }
    const dockParent = {
      parentElement: null,
      querySelector: sel => (sel === '[data-goal-bar]' ? goalBar : null),
    }
    const anchor = { parentElement: dockParent }

    const found = client.findGoalBarActionInsertionPoint(anchor)
    assert.equal(found?.bar, barDiv)
    assert.equal(found?.actions, actionsDiv)

    // Inline edit mode suppresses badge insertion.
    hasEditor = true
    assert.equal(client.findGoalBarActionInsertionPoint(anchor), null)
  })
})

it('serves authenticated HTTP and SSE when WebServer loads after the verifier, then releases routes', async () => {
  const { default: WebServer } = await import('@deepseek-ai/dsh-host-webserver')
  const ctx = new Context()
  contexts.push(ctx)
  for (const service of [SessionStore, PersistedSessionData, SessionProjectionRegistry, AgentRegistry, LlmRuntime, SystemPrompt, ToolsService, nativeRegistry, GoalService, AgentLoop]) {
    await ctx.plugin(service, {})
  }
  const verifier = await ctx.plugin(goalVerifier)
  const peer = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  ctx.on('webserver/authorize', () => ({ kind: 'allow', peer }))
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  ctx.webServer.register({ kind: 'prefix', path: '/api', handler: (_req, res) => { res.writeHead(404); res.end() } })
  const call = (path, init) => fetch(ctx.webServer.getOrigin() + '/api/goal-verifier/' + path, {
    signal: AbortSignal.timeout(4000), ...init,
  })
  assert.equal((await call('status?session=integration')).status, 200)
  assert.equal((await call('status')).status, 400)
  assert.equal((await call('status?session=integration', { method: 'POST' })).status, 405)
  assert.equal((await call('model-config')).status, 200)
  assert.equal((await call('model-config', { method: 'POST', body: '{}' })).status, 400)
  assert.equal((await call('model-efforts')).status, 400)
  for (const path of ['state', 'prompts', 'goal', 'project', 'prompt']) {
    assert.equal((await call(path)).status, 404, 'preset routes belong to Mode Mod')
  }
  peer.principal.kind = 'guest'
  assert.equal((await call('status?session=integration')).status, 403)
  peer.principal.kind = 'owner'
  const response = await call('events?session=integration')
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /text\/event-stream/)
  const reader = response.body.getReader()
  const initial = await reader.read()
  assert.match(new TextDecoder().decode(initial.value), /^data: /)
  await verifier.dispose()
  assert.equal((await call('prompts')).status, 404)
  assert.equal((await reader.read()).done, true)
  assert.equal((await call('status?session=integration')).status, 404)
})
