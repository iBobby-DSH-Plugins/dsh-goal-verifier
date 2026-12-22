import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { promptDefines, reflow } from '../scripts/prompt-markdown.mjs'
import { ACTIVE_PRESET_HEADER, GOALS, loadGoalTexts } from '../lib/presets.js'
import { VERIFIER_SYSTEM_PROMPT } from '../lib/verifier-context.js'
import { GOAL_CHECKPOINT } from '../lib/goal-compaction.js'
import { GOAL_CONTINUATION_RESUME, GOAL_EXECUTION } from '../lib/verifier.js'
import { GOAL_EXECUTION_REPLACEMENT, GOAL_REPEATED_OBSERVATION } from '../lib/driver.js'
import { GOAL_OBJECTIVE_CURRENT, GOAL_OBJECTIVE_TRUST, GOAL_OBJECTIVE_UPDATED } from '../lib/objective.js'
import { CREATE_GOAL_DESCRIPTION, GET_GOAL_DESCRIPTION } from '../lib/tool-mask.js'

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
  const texts = loadGoalTexts()
  assert.deepEqual(Object.keys(texts).sort(), GOALS.map(goal => goal.id).sort())
  for (const goal of GOALS) {
    assert.equal(goal.file, goal.id + '.md')
    assert.equal(texts[goal.id], compiled(goal.id))
  }
  const expected = {
    'active-preset-header': ACTIVE_PRESET_HEADER,
    'verifier-system': VERIFIER_SYSTEM_PROMPT,
    'goal-checkpoint': GOAL_CHECKPOINT,
    'goal-execution': GOAL_EXECUTION,
    'goal-execution-replacement': GOAL_EXECUTION_REPLACEMENT,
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
  assert.deepEqual(files, [...Object.keys(expected), ...GOALS.map(goal => goal.id)].map(name => name + '.md').sort())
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
