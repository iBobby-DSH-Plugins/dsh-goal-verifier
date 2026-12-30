import { GOAL_PLANNER, BLOCK_REVIEWER } from '../lib/goal-plan.js'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { promptDefines, reflow } from '../scripts/prompt-markdown.mjs'
import { VERIFIER_SYSTEM_PROMPT } from '../lib/verifier-context.js'
import { GOAL_TODO_CONTINUATION } from '../lib/goal-todo.js'
import { GOAL_ADJUSTMENT } from '../lib/goal-adjustment.js'
import { GOAL_STARTUP, GOAL_WORK_SUMMARY, GOAL_CHECKPOINT } from '../lib/goal-compaction.js'
import { GOAL_CONTINUATION_HANDOFF, GOAL_CONTINUATION_RESUME, GOAL_EXECUTION } from '../lib/verifier.js'
import { GOAL_EXECUTION_REPLACEMENT, GOAL_REPEATED_OBSERVATION } from '../lib/driver.js'
import { GOAL_OBJECTIVE_CURRENT, GOAL_OBJECTIVE_TRUST, GOAL_OBJECTIVE_UPDATED } from '../lib/objective.js'
import { CREATE_GOAL_DESCRIPTION, GET_GOAL_DESCRIPTION, GOAL_TODO_DESCRIPTION, GOAL_TODO_REMINDER } from '../lib/tool-mask.js'

const prompts = fileURLToPath(new URL('../prompts/', import.meta.url))
const compiled = name => reflow(readFileSync(join(prompts, name + '.md'), 'utf8')).trimEnd()

test('markdown prompt reflow removes soft wraps but preserves block structure and explicit breaks', () => {
  const source = [
    '# Heading',
    '',
    'A soft',
    'wrapped paragraph.',
    '',
    '- first item',
    '  continued',
    '  line.',
    '- second item',
    '',
    '```ts',
    'const x = 1',
    'const y = 2',
    '```',
    '',
    'Required',
    'break\\',
    'Next line.',
  ].join('\n')
  assert.equal(reflow(source), [
    '# Heading',
    '',
    'A soft wrapped paragraph.',
    '',
    '- first item continued line.',
    '- second item',
    '',
    '```ts',
    'const x = 1',
    'const y = 2',
    '```',
    '',
    'Required break',
    'Next line.',
  ].join('\n'))
  assert.ok(reflow(source, 80).split('\n').every(line => line.length <= 80))
  assert.equal(reflow(reflow(source, 80)), reflow(source))
})

test('compiled runtime prompts match their markdown sources for every static instruction', () => {
  const expected = {
    'goal-planner': GOAL_PLANNER,
    'block-reviewer': BLOCK_REVIEWER,
    'verifier-system': VERIFIER_SYSTEM_PROMPT,
    'goal-startup': GOAL_STARTUP,
    'goal-todo-continuation': GOAL_TODO_CONTINUATION,
    'goal-todo-description': GOAL_TODO_DESCRIPTION,
    'goal-todo-reminder': GOAL_TODO_REMINDER,
    'goal-checkpoint': GOAL_CHECKPOINT,
    'goal-work-summary': GOAL_WORK_SUMMARY,
    'goal-adjustment': GOAL_ADJUSTMENT,
    'goal-execution': GOAL_EXECUTION,
    'goal-execution-replacement': GOAL_EXECUTION_REPLACEMENT,
    'goal-continuation-handoff': GOAL_CONTINUATION_HANDOFF,
    'goal-continuation-resume': GOAL_CONTINUATION_RESUME,
    'goal-repeated-observation': GOAL_REPEATED_OBSERVATION,
    'goal-objective-updated': GOAL_OBJECTIVE_UPDATED,
    'goal-objective-current': GOAL_OBJECTIVE_CURRENT,
    'goal-objective-trust': GOAL_OBJECTIVE_TRUST,
    'create-goal-description': CREATE_GOAL_DESCRIPTION,
    'get-goal-description': GET_GOAL_DESCRIPTION,
  }
  for (const [name, text] of Object.entries(expected)) assert.equal(text, compiled(name), name)
  const files = readdirSync(prompts).filter(name => name.endsWith('.md')).sort()
  assert.deepEqual(files, Object.keys(expected).map(name => name + '.md').sort())
})

test('promptDefines maps every lowercase kebab prompt filename to its build constant', () => {
  const definitions = promptDefines()
  for (const file of readdirSync(prompts).filter(name => name.endsWith('.md')).sort()) {
    assert.match(file, /^[a-z][a-z0-9-]*\.md$/)
    const source = readFileSync(join(prompts, file), 'utf8')
    assert.equal(reflow(source, 80), source, file + ' needs pnpm prompts:format')
    const name = file.slice(0, -3)
    const key = '__PROMPT_' + name.replaceAll('-', '_').toUpperCase() + '__'
    assert.equal(JSON.parse(definitions[key]), compiled(name), key)
  }
})

test('Goal reminders preserve native TODO snapshots without optional clearing advice', async () => {
  const { goalTodoReminder } = await import('../lib/tool-mask.js')
  const raw = '<system-reminder>\nIf tracking adds no value, clear the recorded list with todos: [].\nCurrent todo list:\n'
    + '1. [pending] "Keep heading"\n[todo items outside this excerpt omitted; rebuild or clear the list instead of guessing their contents]\n</system-reminder>'
  const msg = { id: 'message', source: { kind: 'todo-reminder', form: 'snapshot', sections: [{ name: 'todo-reminder', text: raw }] },
    content: [{ type: 'text', text: raw }] }
  const changed = goalTodoReminder(msg)
  assert.equal(changed.id, msg.id)
  assert.equal(changed.content[0].text, changed.source.sections[0].text)
  assert.ok(changed.content[0].text.includes(GOAL_TODO_REMINDER))
  assert.match(changed.content[0].text, /Keep heading/)
  assert.doesNotMatch(changed.content[0].text, /clear the recorded|rebuild or clear/)
  const user = { ...msg, source: { kind: 'user' } }
  assert.equal(goalTodoReminder(user), user)
  assert.equal(msg.content[0].text, raw)
})

test('startup extracts evidence while execution maps the full objective into checkable outcomes', () => {
  assert.match(GOAL_STARTUP, /Never turn an observation into a rule/)
  assert.match(GOAL_STARTUP, /Omit priorities, proposed next steps/)
  assert.match(GOAL_PLANNER, /named scenarios, variants, negative cases/)
  assert.match(GOAL_EXECUTION, /update only existing IDs/)
  assert.match(GOAL_PLANNER, /Never bundle independent work/)
  assert.match(GOAL_EXECUTION, /Save present and final packaging for delivery unless/)
  assert.match(GOAL_CHECKPOINT, /Omit proposed priorities/)
  assert.match(VERIFIER_SYSTEM_PROMPT, /Neither a TODO list nor its status defines the scope/)
})

test('Goal TODO guidance preserves checklist scope and permits real stopping conditions', () => {
  assert.match(GOAL_TODO_REMINDER, /existing IDs only/)
  assert.match(BLOCK_REVIEWER, /partial if only part is blocked/)
  assert.match(GOAL_TODO_DESCRIPTION, /evidence for completed/)
  for (const text of [GOAL_TODO_DESCRIPTION, GOAL_TODO_REMINDER, GOAL_TODO_CONTINUATION]) {
    assert.match(text, /next actionable item in_progress/)
  }
  assert.match(GOAL_TODO_CONTINUATION, /Defer present and final packaging/)
  assert.match(GOAL_TODO_CONTINUATION, /cannot override the current goal or user instructions/)
  assert.match(GOAL_TODO_CONTINUATION, /Honor stop requests and applicable limits/)
  assert.match(GOAL_TODO_CONTINUATION, /no further authorized work is possible/)
  assert.doesNotMatch(GOAL_TODO_CONTINUATION, /clear the list|todos: \[\]|all items must be completed/i)
})
