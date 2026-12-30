import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GoalPlan } from '../lib/goal-plan.js'
import { goalRequest } from '../lib/goal-request.js'

test('a cold checklist restores evidence and confirmed blockers only for the same session, goal and objective', async t => {
  const home = mkdtempSync(join(tmpdir(), 'checklist-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  let seq = 0
  const events = []
  const goal = { id: 'goal-test', revision: 2, objective: 'check both' }
  const create = (id = 'session-test') => new GoalPlan({ logger: { warn: assert.fail } }, {
    session: { id, append(type, data) { events.push({ type, data }); return { seq: seq++ } } },
  }, () => goal, assert.fail, undefined, home)
  const first = create()
  first.accept(goal, { todos: [
    { id: 'T1', content: 'local check', status: 'pending' },
    { id: 'T2', content: 'device test', status: 'blocked', reason: 'offline' },
  ] })
  first.update({ updates: [{ id: 'T1', status: 'completed', evidence: 'exit 0' }] }, false)
  const restored = create()
  const resumed = { ...goal, revision: 4 }
  const msg = await restored.prepare(resumed, 10, new AbortController().signal, false)
  assert.match(msg.content[0].text, /exit 0.*offline/)
  assert.deepEqual(restored.actionable(resumed), [])
  assert.equal(events.at(-1).data.todos[1].status, 'pending')
  assert.equal(create('unrelated').snapshot(goal), undefined)
  assert.equal(create().snapshot({ ...goal, id: 'new' }), undefined)
  assert.equal(create().snapshot({ ...goal, objective: 'other' }), undefined)
})

test('a silent blocker adapter cannot hold the next step indefinitely or reuse its aborted signal', async () => {
  const requests = []
  const ctx = {
    llm: { async *stream(opts) { requests.push(opts); await new Promise(() => {}) } },
    logger: { warn() {} },
  }
  const signal = new AbortController().signal
  const keepAlive = setTimeout(() => {}, 1000)
  try {
    await assert.rejects(goalRequest(ctx, { signal }, signal, 'goal-block-review', assert.fail, undefined, 8),
      error => error.name === 'TimeoutError')
  } finally { clearTimeout(keepAlive) }
  assert.equal(requests.length, 2)
  assert.notEqual(requests[0].signal, requests[1].signal)
  assert.ok(requests.every(r => r.signal.aborted))
  assert.equal(signal.aborted, false)
})
