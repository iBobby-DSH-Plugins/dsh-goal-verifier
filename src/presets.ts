/**
 * The seven development-goal system-prompt texts (compiled from prompts/*.md).
 *
 * Goals are a dimension ORTHOGONAL to agent presets (modes): a mode picks the
 * toolset and persona through the preset registry, while a goal layers its
 * text onto any mode as one scoped prompt section the host half registers on
 * each top-level agent (src/index.ts). Goals therefore never appear as agent
 * presets, and no goal text is coupled to a particular preset tree — the
 * version-coupled PTC clone machinery this file used to carry is gone.
 *
 * Mid-session switches keep the SAME section and swap only its text: the
 * header below is prepended from the first assembly AFTER a switch so the
 * model knows the new preset supersedes the earlier one still visible in
 * history. It then stays (renderGoalSection) so an unchanged selection keeps
 * the rendered text byte-identical and the harness never re-commits the
 * system prompt for a switch that did not happen.
 * @module dsh-goal-verifier/presets
 */

/** The seven development-goal system-prompt presets, in picker order. */
export const GOALS = [
  { id: 'research', file: 'research.md', name: 'Research', description: 'Scientific research and algorithm experiments.' },
  { id: 'prototype', file: 'prototype.md', name: 'Prototype', description: 'Rapid prototyping and feasibility.' },
  { id: 'utility', file: 'utility.md', name: 'Utility', description: 'Small scripts and personal tools.' },
  { id: 'host-extension', file: 'host-extension.md', name: 'Host extension', description: 'Host plugins and application extensions.' },
  { id: 'library', file: 'library.md', name: 'Library', description: 'Reusable libraries, components, and SDKs.' },
  { id: 'software', file: 'software.md', name: 'Software', description: 'Long-lived applications and business software.' },
  { id: 'agent-runtime', file: 'agent-runtime.md', name: 'Agent runtime', description: 'Agent runtimes and protocol infrastructure.' },
]

/**
 * The short header prepended to a goal body from the first assembly after a
 * mid-session switch. It states the replacement relationship, keeps task
 * continuity, and bounds the change's effect — it grants nothing.
 */
export const ACTIVE_PRESET_HEADER = __PROMPT_ACTIVE_PRESET_HEADER__

const PRESET_TEXTS: Readonly<Record<string, string>> = {
  research: __PROMPT_RESEARCH__,
  prototype: __PROMPT_PROTOTYPE__,
  utility: __PROMPT_UTILITY__,
  'host-extension': __PROMPT_HOST_EXTENSION__,
  library: __PROMPT_LIBRARY__,
  software: __PROMPT_SOFTWARE__,
  'agent-runtime': __PROMPT_AGENT_RUNTIME__,
}

/**
 * Return every compiled goal prompt.
 * @returns goal id to trimmed text.
 */
export function loadGoalTexts() {
  const texts: Record<string, string> = {}
  for (const goal of GOALS) {
    texts[goal.id] = PRESET_TEXTS[goal.id]!.trim()
  }
  return texts
}

/**
 * Render the goal section text for one assembly of one agent.
 *
 * The header appears exactly on assemblies that follow a goal change (a
 * switch, or a return from an explicit none) and on every assembly after the
 * first such change: once shown it stays, so a goal that no longer changes
 * renders byte-identical text and the harness commits no new system-prompt
 * version. A first assembly in a process (fresh or resumed session) renders
 * the plain body — a resumed session that never switched in this process
 * matches the text it committed before, and one that did switch settles on
 * the next assembly.
 * @param {string|null} goal - the resolved goal id, or null for explicit none.
 * @param {string} body - the goal's prompt text; '' when the goal is none.
 * @param {{goal: string|null, header: boolean}|undefined} previous - the
 *   state left by the previous assembly of this agent in this process.
 * @returns {{text: string, state: {goal: string|null, header: boolean}}} the
 *   section text for this assembly and the state to carry to the next one.
 */
export function renderGoalSection(goal: string | null, body: string, previous: { goal: string | null; header: boolean } | undefined) {
  const header = previous !== undefined && (previous.goal !== goal || previous.header) && body !== ''
  return {
    text: header ? ACTIVE_PRESET_HEADER + '\n\n' + body : body,
    state: { goal, header },
  }
}
