import { toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import type { ResolvedConfig } from '@deepseek-ai/dsh-compaction-basic'
import type { EpochHeader } from '@deepseek-ai/dsh-session'
import { agentService } from './host-contract.js'
import type { Agent, GenerateOptions, HostContext, OptionalHostServices } from './host-contract.js'

export const GOAL_CHECKPOINT = __PROMPT_GOAL_CHECKPOINT__

/** DSH Basic appends its one-shot instruction after the cacheable prefix.
 * Never replace historical user content or another summarizer's directive. */
export function useGoalCheckpoint(request: GenerateOptions): void {
  const last = request.messages.at(-1)
  if (last?.role !== 'user' || 'source' in last || last.content.length !== 1) return
  const block = last.content[0]
  if (block?.type !== 'text' || !block.text.startsWith('You are performing a CONTEXT CHECKPOINT COMPACTION.')) return
  request.messages = [...request.messages.slice(0, -1), { role: 'user', content: [{ type: 'text', text: GOAL_CHECKPOINT }] }]
}

// Leave room for the next round without changing the shared engine's settings.
const TURN_END_RATIO = 0.85

/** Mirror DSH Basic's routed pressure and retention budgets for early checks. */
export function goalBudgets(config: ResolvedConfig, { config: route }: EpochHeader,
  window: number, defaultMaxTokens = 0) {
  const policy = config.modelPolicies.find(p => p.provider === route.provider && p.model === route.model)
  const available = window - (route.maxTokens ?? defaultMaxTokens)
  const threshold = Math.floor(Math.min(window * (policy?.thresholdRatio ?? config.thresholdRatio),
    available - (policy?.headroomTokens ?? config.headroomTokens)))
  const retain = policy?.retainTokens ?? (policy?.retainRatio !== undefined
    ? Math.floor(available * policy.retainRatio)
    : config.retainTokens ?? Math.floor(available * config.retainRatio))
  return { threshold, early: Math.ceil(threshold * TURN_END_RATIO), retain }
}

export async function compactGoalTurn(ctx: HostContext, engine: OptionalHostServices['compaction'],
  agent: Agent, signal: AbortSignal, stillStopping: () => boolean): Promise<void> {
  const session = agent.session
  const header = session.requestHeader()
  const meter = ctx.get('tokenMeter')
  const normal = () => engine.compactIfNeeded(agent, 'pressure', signal)
  if (!header || !meter || !engine.compactRegion || !engine.config.modelPolicies || !ctx.llm.resolveModelInfo) {
    await normal()
    return
  }
  const { provider, model } = header.config
  const info = await ctx.llm.resolveModelInfo(provider, model, signal)
  if (!stillStopping()) return
  if (!info.context) {
    await normal()
    return
  }
  const { threshold, early, retain } = goalBudgets(engine.config, header, info.context.contextWindow, info.defaultMaxTokens)
  let measurement = meter.measure(session, header)
  if (retain >= early || measurement.totalTokens >= threshold) {
    // Preserve native retries. Pruning alone may have lowered pressure into the early band.
    if (await normal() || retain >= early || !stillStopping()) return
    measurement = meter.measure(session, header)
  } else if (measurement.totalTokens >= early) {
    const pruner = agentService(ctx, agent, 'toolResultPruner')
    if (pruner) {
      pruner.pruneSession(session)
      measurement = meter.measure(session, header)
    }
  }
  if (measurement.totalTokens < early || measurement.totalTokens >= threshold) return

  // Surface order survives replacements, numeric sequence order does not.
  // Keep the final answer even with zero retention and never split a tool batch.
  const { nodes } = measurement
  if (!nodes.length) return
  const first = session.eventAt(nodes[0]!.seq)?.type === 'system/message' ? 1 : 0
  let prefix = measurement.surfaceTokens - (first ? nodes[0]!.tokens : 0)
  const head = nodes[first] && session.eventAt(nodes[first]!.seq)
  if (head?.type === 'user/message' && head.data.source.kind === 'compact-checkpoint') {
    prefix -= nodes[first]!.tokens
  }
  let tail = 0
  for (let i = nodes.length - 1; i > first; --i) {
    tail += nodes[i]!.tokens
    if (tail < retain || !toolPairingBalancedBefore(session, nodes[i]!.seq)) continue
    // Avoid repeatedly summarizing a checkpoint or a tiny prefix when the
    // latest answer or the fixed request envelope accounts for the pressure.
    if (prefix - tail < threshold - early) return
    await engine.compactRegion(nodes[first]!.seq, nodes[i - 1]!.seq, agent, signal)
    return
  }
}
