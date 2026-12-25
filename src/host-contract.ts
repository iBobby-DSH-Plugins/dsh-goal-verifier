/**
 * Minimal typed boundary over DSH Host services consumed by dsh-goal-verifier.
 * Keeps third-party Host code insulated from internal DSH implementation details
 * while preserving strict type checks.
 * @module dsh-goal-verifier/host-contract
 */

import type {} from '@deepseek-ai/dsh-host-webserver'
import type { TokenMeter } from '@deepseek-ai/dsh-token-meter'
import type { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { GoalRef, GoalView } from '@deepseek-ai/dsh-goal'
import type { ContentBlock, GenerateOptions, Message, StreamChunk, ToolSchema } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import type SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { ToolDefinition, ToolGuard, ToolsService } from '@deepseek-ai/dsh-tools'

export type { Agent, ContentBlock, GenerateOptions, GoalRef, GoalView, Message, PreStepDecision, Session, SessionEvent, SessionId, StreamChunk, ToolDefinition, ToolGuard, ToolSchema, ToolsService, UserMessage }

export interface LoggerLike {
  info(message: string): void
  warn(message: string): void
  debug?(message: string): void
}

export interface AgentPresetServiceLike {
  composedPreset?(ctx: Context): string | undefined
  serviceFor?<T = unknown>(agent: { ctx: Context }, name: string): T | undefined
}

export interface PlanModeServiceLike {
  get(agent: Agent): { readonly active: boolean; readonly pending?: boolean }
}

export interface JobViewLike {
  readonly id: string
  readonly kind: string
  readonly label: string
  readonly owner?: SessionId
  readonly status: 'running' | 'stopping' | 'completed' | 'killed' | 'failed'
  readonly startedAt: number
  readonly finishedAt?: number
}

export interface JobEventLike {
  readonly type: 'registered' | 'output' | 'settled' | 'removed' | string
  readonly job: JobViewLike
}

export interface JobRegistryLike {
  list(caller?: SessionId): JobViewLike[]
  readonly events: {
    subscribe(filter: Record<string, unknown>, listener: (event: JobEventLike) => void): () => void
  }
}

export interface SubagentRunInfoLike {
  readonly runId: string
  readonly provider: string
  readonly parentSessionId: SessionId
  readonly id: SessionId
  readonly local: boolean
}

export interface SubagentRunEndInfoLike extends SubagentRunInfoLike {
  readonly stopReason?: string
}

export interface SubagentRuntimeLike {
  rootOf(caller: Agent): Agent
  waitForTreeWork(root: Agent): Promise<boolean>
  namesOf?(agent: Agent): { readonly name: string; readonly parentName?: string }
  listDescendants?(rootSessionId: SessionId, signal?: AbortSignal): Promise<readonly {
    readonly id: SessionId
    readonly name?: string
    readonly label?: string
    readonly status?: string
  }[]>
}

export interface ScheduleCatalogEntryLike {
  readonly id: string
  readonly title: string
  readonly status: 'active' | 'paused' | 'ended'
  readonly scheduledAt: string
  readonly scheduledAtLocal: string
  readonly target:
    | { readonly kind: 'session'; readonly sessionId: SessionId }
    | { readonly kind: 'new_once'; readonly sessionId: SessionId }
    | { readonly kind: 'new' }
}

export interface ScheduleServiceLike {
  list(request?: { readonly active?: boolean; readonly limit?: number; readonly offset?: number }): Promise<{
    readonly items: readonly ScheduleCatalogEntryLike[]
    readonly total: number
  }>
}

export interface PromptSectionLike {
  readonly name: string
  readonly order: number
  readonly text: string | ((context?: { agent?: Agent }) => string)
  readonly replacement?: string
  readonly retirement?: string
}

export interface SystemPromptServiceLike {
  section(section: PromptSectionLike): () => void
  getSectionOrder(name: string): number
}

export interface GoalServiceLike {
  get(agent: Agent): GoalView | undefined
  disarm(agent: Agent): GoalView | undefined
  edit(agent: Agent, ref: GoalRef, request: { objective: string }): GoalView
  pause(agent: Agent, ref: GoalRef): GoalView
  complete(agent: Agent, ref: GoalRef): GoalView
  block(agent: Agent, ref: GoalRef, reason: { readonly code: string; readonly message: string }): GoalView
}

export interface AgentsServiceLike {
  get(id: SessionId): Agent | undefined
  list(): Agent[]
  currentInitiator(): Agent | undefined
  withoutInitiator<T>(operation: () => T): T
}

export interface SessionsServiceLike {
  flush(session: Session): Promise<void>
}

export interface LlmProviderInfoLike {
  readonly id: string
  readonly name: string
}

export interface LlmModelInfoLike {
  readonly provider: string
  readonly id: string
  readonly name: string
  readonly description?: string
}

export interface LlmResolvedModelInfoLike {
  readonly provider: string
  readonly id: string
  readonly context?: { readonly contextWindow: number }
  readonly defaultMaxTokens?: number
  readonly reasoning?: {
    readonly efforts: readonly {
      readonly id: string
      readonly name: string
      readonly description?: string
    }[]
    readonly defaultEffort?: string
  }
}

export interface LlmServiceLike {
  stream(options: GenerateOptions): AsyncIterable<StreamChunk>
  listProviders?(): readonly LlmProviderInfoLike[]
  listModels?(provider: string): Promise<readonly LlmModelInfoLike[]>
  resolveModelInfo?(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfoLike>
}

/** Optional Host services looked up dynamically via ctx.get(). */
export interface OptionalHostServices {
  compaction: Pick<BasicCompactionEngine, 'compactIfNeeded' | 'config' | 'compactRegion'>
  tokenMeter: Pick<TokenMeter, 'measure'>
  toolResultPruner: { pruneSession(session: Session): void }
  subagents: SubagentRuntimeLike
  jobs: JobRegistryLike
  schedule: ScheduleServiceLike
  planMode: PlanModeServiceLike
  agentPresets: AgentPresetServiceLike
  tools: ToolsService
  systemPrompt: SystemPromptServiceLike
}

/** Narrowed Host context interface consumed by plugin modules. */
export interface HostContext {
  inject: Context['inject']
  readonly fiber: { readonly state: number }
  readonly logger: LoggerLike
  readonly agents: AgentsServiceLike
  readonly goals: GoalServiceLike
  readonly sessions: SessionsServiceLike
  readonly llm: LlmServiceLike
  readonly sessionProjections: SessionProjectionRegistry
  get<K extends keyof OptionalHostServices>(name: K): OptionalHostServices[K] | undefined
  get(name: string): unknown
  on(name: string, listener: (...args: any[]) => any, options?: { prepend?: boolean }): () => void
  effect(callback: () => (() => void) | Generator<() => Promise<void> | void, void, unknown>, label?: string): () => void
}

/** Desktop mounts these services inside the agent's retained preset.
 * Other compositions may provide them directly or on the host. */
export function agentService<K extends 'planMode' | 'compaction' | 'toolResultPruner'>(
  ctx: HostContext, agent: Agent, name: K,
): OptionalHostServices[K] | undefined {
  return ctx.get('agentPresets')?.serviceFor?.<OptionalHostServices[K]>(agent, name)
    ?? (agent.ctx.get?.(name) as OptionalHostServices[K] | undefined)
    ?? ctx.get(name)
}

/** Read Plan Mode state across preset-isolated or root planMode services. */
export function isPlanModeActive(ctx: HostContext, agent: Agent): boolean {
  try {
    const service = agentService(ctx, agent, 'planMode')
    const plan = service?.get(agent)
    return (plan?.pending ?? plan?.active) === true
  } catch {
    return true
  }
}

/** Check whether a goal may receive automatic verification / continuation. */
export function drivable(goal: GoalView | undefined): goal is GoalView {
  return goal !== undefined && goal.phase === 'active' && goal.activation === 'armed'
}

/** One scope for model-visible execution rules and the TODO description. */
export function goalExecutionActive(ctx: HostContext, agent: Agent): boolean {
  return agent.session.header.origin !== 'subagent' && !agent.session.header.delegationDepth
    && ctx.agents.get(agent.id) === agent && drivable(ctx.goals.get(agent)) && !isPlanModeActive(ctx, agent)
}
