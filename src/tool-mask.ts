/**
 * Per-agent tool mask & upstream prompt/description cleanup:
 * - Hides update_goal from every agent that inherits it (via scoped
 *   tools.restrict({ deny: ['update_goal'] }) + monotonic tools.guard).
 * - Limits create_goal guidance to explicit requests, without changing execution.
 * - Replaces get_goal's upstream description (which references update_goal)
 *   with a clean read-only description, only on scopes where get_goal is
 *   already visible through the agent's full mask chain.
 * - Suppresses upstream tool:goal system-prompt instructions (text: '')
 *   on every agent (including subagents) via per-agent scoped section shadow,
 *   matching ZCode's clean system prompt so no update_goal or goal-driver
 *   prose leaks into ordinary turns.
 * @module dsh-goal-verifier/tool-mask
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { bindScopeParent, createScope, scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tool-todo'
import { goalExecutionActive } from './host-contract.js'
import type { Agent, HostContext, UserMessage, SystemPromptServiceLike, ToolDefinition, ToolsService } from './host-contract.js'

const UPDATE_GOAL = 'update_goal'
const GET_GOAL = 'get_goal'
const CREATE_GOAL = 'create_goal'
export const CREATE_GOAL_DESCRIPTION = __PROMPT_CREATE_GOAL_DESCRIPTION__

const TOOL_GOAL_SECTION = 'tool:goal'

/**
 * Clean read-only description for get_goal, removing upstream tool-goal's
 * reference to update_goal while preserving exact tool behavior.
 */
export const GET_GOAL_DESCRIPTION = __PROMPT_GET_GOAL_DESCRIPTION__

export const GOAL_TODO_DESCRIPTION = __PROMPT_GOAL_TODO_DESCRIPTION__
export const GOAL_TODO_REMINDER = __PROMPT_GOAL_TODO_REMINDER__

type Update = (agent: Agent, raw: unknown, parallel: boolean) => string
const managed = new WeakSet<ToolDefinition>()

export function managesPlan(agent: Agent) {
  const tools = agent.ctx.get('tools')
  const tool = tools?.getRegistration('todo_write', agent)
  return !!tool && managed.has(tool)
}

function managedTool(agent: Agent, description: string, update: Update): ToolDefinition {
  const parallel = description.includes('several only when work runs in parallel')
  const definition = defineTool({
    name: 'todo_write', host: 'independent', description,
    parameters: {
      updates: { type: 'array', required: true, items: {
        type: 'object', additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          status: { type: 'string', required: true, enum: ['pending', 'in_progress', 'completed', 'blocked'] },
          evidence: { type: 'string', description: 'Required only for completed.' },
          reason: { type: 'string', description: 'Required only for blocked.' },
        },
      } },
    },
    output: { schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: String(value) }] },
    async execute(args, exec) {
      exec.signal?.throwIfAborted()
      if (exec.agent !== agent) throw new Error('Invalid checklist owner')
      return update(agent, args, parallel)
    },
  })
  managed.add(definition)
  return definition
}

// Only replace DSH's inherited native tool. Leave custom registrations alone.
const TODO_HEAD = 'Record and update a task list to plan multi-step work and show progress; skip it for trivial '
  + 'single-step tasks. Add one todo per concrete step before you start. '

export function goalTodoReminder(message: UserMessage): UserMessage {
  const { source, content } = message
  if (source.kind !== 'todo-reminder' || source.form !== 'snapshot' || source.sections.length !== 1
    || source.sections[0]?.name !== 'todo-reminder' || content.length !== 1 || content[0]?.type !== 'text') return message
  const original = content[0].text
  const boundary = original.indexOf('\nCurrent todo list:\n')
  if (boundary < 0 || !original.startsWith('<system-reminder>\n') || original !== source.sections[0].text) return message
  const body = original.slice(boundary).replace(
    '\n[todo items outside this excerpt omitted; rebuild or clear the list instead of guessing their contents]',
    '\n[Partial list. Refer to the current Goal checklist for omitted IDs.]')
  const text = '<system-reminder>\n' + GOAL_TODO_REMINDER + body
  return {
    ...message, content: [{ type: 'text', text }],
    source: { ...source, sections: [{ ...source.sections[0], text }] },
  }
}

interface ScopedAgentContext extends Context {
  get(name: 'tools'): ToolsService | undefined
  get(name: 'systemPrompt'): SystemPromptServiceLike | undefined
}

/**
 * Install per-agent update_goal masking, get_goal description cleanup, and
 * empty tool:goal section suppression across all current and future agents.
 * @param ctx - Host plugin context.
 * @returns disposer that lifts every mask, guard, tool shadow, and section shadow.
 */
export function installGoalToolMask(ctx: HostContext, update?: Update): () => void {
  const tracked = new Map<Agent, { refresh(): void; detach(): void }>()
  let syncing = false
  let dirty = false

  const sync = (): void => {
    dirty = true
    if (syncing) return
    syncing = true
    try {
      while (dirty) {
        dirty = false
        for (const entry of tracked.values()) entry.refresh()
      }
    } finally {
      syncing = false
    }
  }

  const attach = (agent: Agent): void => {
    if (tracked.has(agent)) return
    const agentCtx = agent.ctx as unknown as ScopedAgentContext
    const tools = agentCtx.get('tools')
    const scope = scopeOf(agentCtx)
    if (tools === undefined || scope !== agent) return

    const disposeEffect = agentCtx.effect(() => {
      const probe = {}
      // Own tool registrations bypass the agent's own masks; inspecting through
      // a child probe ensures an inherited tool is shadowed only when still admitted by
      // every restriction along the agent's full scope chain.
      bindScopeParent(probe, scope)
      // A native registry in a private scope sees the underlying registrations
      // even when the Agent's selected PTC root exposes only run_code.
      const view = createScope(agent.ctx as unknown as Context, {})
      const registrations = new NativeToolRegistry()
      view.ctx.tools.setRoot(registrations)

      // Presets mount their own prepended reminder after the host driver.
      // Register on the live agent so its decision already contains the
      // native snapshot, including the preset's interval and truncation.
      const offReminder = agentCtx.on('agent/pre-step', async ({ agent: owner, signal }, next) => {
        const decision = await next()
        if (owner !== agent || signal.aborted || decision.kind !== 'enter'
          || !decision.messages.some(m => m.source.kind === 'todo-reminder')
          || !goalExecutionActive(ctx, agent)) return decision
        return { ...decision, messages: decision.messages.map(goalTodoReminder) }
      }, { prepend: true })

      const liftMask = tools.restrict({ deny: [UPDATE_GOAL] })

      // Monotonic guard: even stale or raw calls to update_goal are denied
      // regardless of preset switches or tool registration order.
      const releaseGuard = tools.guard((exec) => {
        if (exec.name !== UPDATE_GOAL) return undefined
        return {
          reason: 'Goal status updates are managed automatically by the runtime.',
        }
      })

      // Suppress upstream tool:goal on every live agent (top-level and subagent)
      // with empty text: omitted on fresh sessions, withdrawn cleanly on
      // sessions that previously admitted upstream tool:goal.
      const prompt = agentCtx.get('systemPrompt')
      const releaseSection = prompt !== undefined
        ? prompt.section({
            name: TOOL_GOAL_SECTION,
            order: prompt.getSectionOrder('TOOL_GOAL'),
            text: '',
          })
        : undefined

      // A shadow must follow the inherited registration across reconfiguration.
      // Never replace an agent-local definition or bypass a preset restriction.
      const describe = (name: string, guidance: string | ((tool: ToolDefinition) => string | undefined)) => {
        let shadow: { source: ToolDefinition; tool: ToolDefinition; release(): void } | undefined
        const release = () => {
          const current = shadow
          shadow = undefined
          current?.release()
        }
        const refresh = () => {
          const source = registrations.get(name, scopeParentOf(scope))
          const visible = registrations.get(name, probe)
          const description = typeof guidance === 'string' ? guidance : source && guidance(source)
          if (shadow) {
            if (source === shadow.source && visible === shadow.tool && description === shadow.tool.description) return
            release()
            return // tools/change schedules another pass.
          }
          if (!description || !source || source.description === description || visible !== source
            || registrations.get(name, scope) !== source) return
          const tool = name === 'todo_write' && update
            ? managedTool(agent, description, update)
            : { ...source, description }
          try {
            shadow = { source, tool, release: tools.register(tool) }
          } catch (error) {
            ctx.logger.warn(`goal-verifier: cannot override ${name} for agent ${agent.id}: ${String(error)}`)
          }
        }
        return { release, refresh }
      }
      const descriptions = [
        describe(CREATE_GOAL, CREATE_GOAL_DESCRIPTION),
        describe(GET_GOAL, GET_GOAL_DESCRIPTION),
        describe('todo_write', source => source.description?.startsWith(TODO_HEAD) && goalExecutionActive(ctx, agent)
          ? GOAL_TODO_DESCRIPTION + ' ' + source.description.slice(TODO_HEAD.length) : undefined),
      ]
      const refresh = () => { for (const item of descriptions) item.refresh() }

      const detach = (): void => {
        tracked.delete(agent)
        offReminder()
        liftMask()
        for (const item of descriptions) item.release()
        releaseGuard()
        releaseSection?.()
        void view.dispose()
      }

      tracked.set(agent, {
        refresh,
        detach: () => {
          detach()
          void disposeEffect()
        },
      })
      sync()
      return detach
    }, 'goal-verifier: mask update_goal')
  }

  const offChange = ctx.on('tools/change', sync)
  const offGoal = ctx.on('goal/changed', sync)
  const offActivation = ctx.on('goal/activation-changed', sync)
  const offPlan = ctx.on('session/event', (_session, event) => { if (event.type === 'plan/mode') sync() })
  const offCreated = ctx.on('agent/created', ({ agent }: { agent: Agent }) => { attach(agent) })
  const offDisposed = ctx.on('agent/disposed', ({ agent }: { agent: Agent }) => {
    tracked.get(agent)?.detach()
  })

  for (const agent of ctx.agents.list()) attach(agent)

  return () => {
    offCreated()
    offDisposed()
    offChange()
    offGoal()
    offActivation()
    offPlan()
    for (const entry of [...tracked.values()]) entry.detach()
    tracked.clear()
  }
}
