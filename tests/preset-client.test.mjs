import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as React from 'react'
import * as ReactDOM from 'react-dom'
import * as Runtime from 'react/jsx-runtime'

function client(react = React) {
  let registration
  const calls = []
  const entries = []
  const table = { react, 'react/jsx-runtime': Runtime, 'react-dom': ReactDOM, '@deepseek-ai/dsh-client-ui-primitives': {
    Menu() {}, IconChevronDownOutlineRegular() {}, IconGoalOutlineRegular() {},
  } }
  runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load(value) { registration = value } } },
    document: { baseURI: 'http://localhost:9900/ui/', documentElement: { lang: 'en' } },
    URL, TextEncoder,
    fetch: async (url, init) => {
      calls.push({ url, init })
      return { ok: true, json: async () => ({ known: true, goals: [] }) }
    },
  })
  assert.equal(registration.id, 'dsh-goal-verifier')
  const plugin = registration.factory(id => { assert.ok(id in table, `unexpected module: ${id}`); return table[id] })
  assert.deepEqual(Array.from(plugin.inject), ['slots'])
  plugin.apply({ slots: {
    inject(name, register) { register() },
    register(options, component) { entries.push({ options, component }); return () => {} },
  } })
  return { calls, entries: entries.slice(3), plugin }
}

test('built Client keeps the native hero, header and settings registrations', () => {
  const { entries } = client()
  assert.deepEqual(entries.map(({ options }) => [options.name, options.id, options.order]), [
    ['conversation.hero.options', 'goal-verifier-goal-picker', 0],
    ['conversation.session.header.actions', 'goal-verifier-goal-switch', 0],
    ['settings.section', 'goal-verifier-prompts', 1020],
  ])
  assert.equal(entries[0].component, entries[1].component)
  assert.equal(entries[0].options.inject('session-a').seat, 'hero')
  assert.equal(entries[1].options.inject('session-a').seat, 'header')
  assert.equal(entries[2].options.label(), 'System prompt management')
})

test('built Client preserves API URL, session identity, null and explicit none', async () => {
  const { entries, calls } = client()
  const { developmentGoals } = entries[0].options.inject('session-a')
  await developmentGoals.load('session/a')
  await developmentGoals.goal('session-a', 'none')
  await developmentGoals.project('session-b', null)
  assert.equal(calls[0].url, 'http://localhost:9900/ui/api/goal-verifier/state?session=session%2Fa')
  assert.equal(calls[1].url, 'http://localhost:9900/ui/api/goal-verifier/goal')
  assert.equal(calls[1].init.method, 'POST')
  assert.deepEqual(JSON.parse(calls[1].init.body), { session: 'session-a', value: 'none' })
  assert.deepEqual(JSON.parse(calls[2].init.body), { session: 'session-b', value: null })
})

test('the session picker matches the mode button without adding a hero margin', () => {
  const { entries } = client({
    ...React,
    useState: value => [value === null ? { known: true, goals: [], entries: [], selected: [] } : value, () => {}],
    useEffect() {}, useSyncExternalStore() {}, useRef: current => ({ current }),
  })
  for (const entry of entries.slice(0, 2)) {
    const props = entry.options.inject('session-a')
    const { style, children } = entry.component({ ...props, sessionId: 'session-a' }).props.anchor.props
    assert.equal(style.padding, '0 8px')
    assert.equal(style.minHeight, '28px')
    assert.equal(style.borderRadius, 'var(--dsw-radius-sm)')
    assert.equal(style.marginLeft, props.seat === 'header' ? undefined : '6px')
    assert.equal(children[0].props.size, 16)
    assert.equal(children[1].props.style.textOverflow, 'ellipsis')
  }
})
