/**
 * Per-agent tool mask & upstream prompt/description cleanup:
 * - Hides update_goal from every agent that inherits it (via scoped
 *   tools.restrict({ deny: ['update_goal'] }) + monotonic tools.guard).
 * - Leaves create_goal untouched so user-requested goal creation and
 *   third-party create_goal description overrides (e.g. dsh-mode-mod) keep
 *   working cleanly.
 * - Replaces get_goal's upstream description (which references update_goal)
 *   with a clean read-only description, only on scopes where get_goal is
 *   already visible through the agent's full mask chain.
 * - Suppresses upstream tool:goal system-prompt instructions (text: '')
 *   on every agent (including subagents) via per-agent scoped section shadow,
 *   matching ZCode's clean system prompt so no update_goal or goal-driver
 *   prose leaks into ordinary turns.
 * @module dsh-goal-verifier/tool-mask
 */

import { bindScopeParent, scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, HostContext, SystemPromptServiceLike, ToolDefinition, ToolsService } from './host-contract.js'

const UPDATE_GOAL = 'update_goal'
const GET_GOAL = 'get_goal'
const TOOL_GOAL_SECTION = 'tool:goal'

/**
 * Clean read-only description for get_goal, removing upstream tool-goal's
 * reference to update_goal while preserving exact tool behavior.
 */
export const GET_GOAL_DESCRIPTION = 'Read the current session goal and status.'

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
export function installGoalToolMask(ctx: HostContext): () => void {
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
      // a child probe ensures get_goal is shadowed only when still admitted by
      // every restriction along the agent's full scope chain.
      bindScopeParent(probe, scope)

      let releaseMask: (() => void) | undefined
      const liftMask = (): void => {
        const current = releaseMask
        releaseMask = undefined
        current?.()
      }

      let getGoalShadow: { source: ToolDefinition; tool: ToolDefinition; release: () => void } | undefined
      const releaseGetGoalShadow = (): void => {
        const current = getGoalShadow
        getGoalShadow = undefined
        current?.release()
      }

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

      const refreshUpdateMask = (): void => {
        const parentScope = scopeParentOf(scope)
        const inherited = tools.get(UPDATE_GOAL, parentScope)
        if (inherited === undefined) {
          liftMask()
          return
        }
        if (releaseMask !== undefined) return
        try {
          releaseMask = tools.restrict({ deny: [UPDATE_GOAL] })
        } catch (error: unknown) {
          ctx.logger.warn(`goal-verifier: could not restrict update_goal for agent "${agent.id}": ${String(error)}`)
        }
      }

      const refreshGetGoalShadow = (): void => {
        const source = tools.executable(GET_GOAL, scopeParentOf(scope))
        const visible = tools.get(GET_GOAL, probe)
        if (getGoalShadow !== undefined) {
          if (source === getGoalShadow.source && visible === getGoalShadow.tool) return
          releaseGetGoalShadow()
          return // tools/change schedules another sync pass with the shadow removed.
        }
        if (source === undefined || source.description === GET_GOAL_DESCRIPTION
          || visible !== source || tools.get(GET_GOAL, scope) !== source) return
        const tool: ToolDefinition = { ...source, description: GET_GOAL_DESCRIPTION }
        try {
          getGoalShadow = { source, tool, release: tools.register(tool) }
        } catch (error: unknown) {
          ctx.logger.warn(`goal-verifier: could not override get_goal description for agent "${agent.id}": ${String(error)}`)
        }
      }

      const refresh = (): void => {
        refreshUpdateMask()
        refreshGetGoalShadow()
      }

      const detach = (): void => {
        tracked.delete(agent)
        liftMask()
        releaseGetGoalShadow()
        releaseGuard()
        releaseSection?.()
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
  const offCreated = ctx.on('agent/created', ({ agent }: { agent: Agent }) => { attach(agent) })
  const offDisposed = ctx.on('agent/disposed', ({ agent }: { agent: Agent }) => {
    tracked.get(agent)?.detach()
  })

  for (const agent of ctx.agents.list()) attach(agent)

  return () => {
    offCreated()
    offDisposed()
    offChange()
    for (const entry of [...tracked.values()]) entry.detach()
    tracked.clear()
  }
}
