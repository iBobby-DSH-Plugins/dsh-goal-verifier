// Standalone build helper. Keep in sync with dsh-plugin/scripts/prompt-markdown.mjs.
import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const list = /^( {0,3}(?:[-+*]|[0-9]+[.)]) +)(.+)$/
const block = /^(?:\s*$| {4}|\t| {0,3}(?:[#>|<]|[-=_*]{3,}\s*$|\[[^\]]+\]:))/

// Only reflow plain paragraphs and list continuations. Leave literal blocks intact.
export function reflow(source, width = Infinity) {
  const output = []
  let line = '', indent = '', fence
  function flush() {
    if (line) output.push(line)
    line = indent = ''
  }
  const lines = source.replaceAll('\r\n', '\n').split('\n')
  let table = false
  for (const [index, raw] of lines.entries()) {
    const marker = raw.match(/^ *(`{3,}|~{3,})/)
    if (fence || marker) {
      flush()
      output.push(raw)
      if (!fence) fence = marker[1]
      else if (raw.trim().startsWith(fence) && [...raw.trim()].every(c => c === fence[0])) fence = undefined
      continue
    }
    const item = raw.match(list)
    table = raw.includes('|') && (table || /^ *\|? *:?-+:? *\|/.test(lines[index + 1] ?? ''))
    if (!item && (block.test(raw) || table)) {
      flush()
      output.push(raw)
      continue
    }
    // A trailing backslash is an explicit Markdown break, not model text.
    const hard = /(?: {2,}|\\)$/.test(raw)
    const body = (item?.[2] ?? raw).trim()
    if (item) {
      flush()
      indent = ' '.repeat(item[1].length)
    }
    const words = width === Infinity ? [body] : body.match(/(?:`[^`]+`|[^ `]|`)+/g) ?? []
    for (const word of words) {
      if (!line) line = (item?.[1] ?? '') + word
      else if (line.length + 1 + word.length > width) {
        output.push(line)
        line = indent + word
      } else line += ' ' + word
    }
    if (hard) {
      if (raw.endsWith('  ')) line += '  '
      if (width === Infinity && raw.endsWith('\\')) line = line.slice(0, -1)
      flush()
    }
  }
  flush()
  return output.join('\n')
}

function* inputs() {
  for (const file of globSync(['prompts/*.md', 'skills/*/SKILL.md'], { cwd: root })) {
    const name = file.replaceAll('\\', '/').replace(/^prompts\/(.+)\.md$/, '$1')
      .replace(/^skills\/(.+)\/SKILL\.md$/, 'skill-$1')
    if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`Invalid prompt name: ${file}`)
    const path = resolve(root, file)
    yield { path, key: '__PROMPT_' + name.replaceAll('-', '_').toUpperCase() + '__', text: readFileSync(path, 'utf8') }
  }
}

export function promptDefines() {
  const definitions = {}
  for (const { key, text, path } of inputs()) {
    if (key in definitions || !text.trim()) throw new Error(`Duplicate or empty prompt: ${path}`)
    definitions[key] = JSON.stringify(reflow(text).trimEnd())
  }
  return definitions
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const { path, text } of inputs()) {
    const wrapped = reflow(text, 80)
    if (reflow(wrapped) !== reflow(text)) throw new Error(`Unsafe wrap in ${path}`)
    if (wrapped !== text) writeFileSync(path, wrapped)
  }
}
