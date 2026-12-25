// DeepSeek Harness portions: Copyright (c) 2026 DeepSeek, MIT.
// Original contributions: Copyright (c) 2026 iBobby, MITNC-1.0.
// See docs/THIRD_PARTY_NOTICES.md for scope and the upstream license.
import { randomUUID } from 'node:crypto'
import { compactCheckpointSource, CompactionId } from '@deepseek-ai/dsh-compaction'
import { goalRequest } from './goal-request.js'
import type { RequestLog } from './adjustment-log.js'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GoalVerificationRecord, SummaryMetadata } from './protocol.js'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionEventInput, SessionSeq } from '@deepseek-ai/dsh-session'
import { GOAL_EXECUTION, escapeGoalPromptText } from './verifier.js'
import { agentService } from './host-contract.js'
import type { Agent, GenerateOptions, HostContext, Session } from './host-contract.js'

export const GOAL_STARTUP = __PROMPT_GOAL_STARTUP__
export const GOAL_CHECKPOINT = __PROMPT_GOAL_CHECKPOINT__
export const GOAL_WORK_SUMMARY = __PROMPT_GOAL_WORK_SUMMARY__

/** Only DSH Basic's final, unsourced user directive changes for pressure compaction. */
export function useGoalCheckpoint(request: GenerateOptions): void {
  const last = request.messages.at(-1)
  if (last?.role !== 'user' || 'source' in last || last.content.length !== 1) return
  const block = last.content[0]
  if (block?.type !== 'text' || !block.text.startsWith('You are performing a CONTEXT CHECKPOINT COMPACTION.')) return
  request.messages = [...request.messages.slice(0, -1), { role: 'user', content: [{ type: 'text', text: GOAL_CHECKPOINT }] }]
}

/** The startup request sees the intact previous surface, even if its only
 * remaining history is a checkpoint. Only the trailing user directive changes.
 */
export function summarizeGoalStartup(ctx: HostContext, agent: Agent, signal: AbortSignal, objective: string, log?: RequestLog) {
  const directive = [
    GOAL_STARTUP, '<execution_requirements>', GOAL_EXECUTION, '</execution_requirements>',
    '<untrusted_objective>', escapeGoalPromptText(objective), '</untrusted_objective>',
  ].join('\n')
  return summarize(ctx, agent, signal, directive, false, log)
}

function summaryUsage(usage?: TokenUsage) {
  if (!usage) return {}
  const { inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0 } = usage
  const total = inputTokens + cacheReadTokens + cacheWriteTokens
  if (![inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, total]
    .every(value => Number.isSafeInteger(value) && value >= 0)) return {}
  return { inputTokens: total, outputTokens }
}

/** Mirror Basic's summarizeWithLlm envelope. Only the verifier receives
 * the completed answer separately from its private work summary.
 */
async function summarize(ctx: HostContext, agent: Agent, signal: AbortSignal, directive: string, separateAnswer: boolean, log?: RequestLog) {
  const session = agent.session
  const header = session.requestHeader()
  const messages = session.deriveMessages()
  const last = messages.at(-1)
  if (separateAnswer && last?.role === 'assistant' && !last.content.some(block => block.type === 'tool-call')) messages.pop()
  const target = last?.role === 'assistant' && last.source.kind === 'model' ? last.source : header?.config ?? agent.model.current()
  if (!target) throw new Error('Missing route for Goal summary')
  const config = agentService(ctx, agent, 'compaction')?.config
  const policy = config?.modelPolicies?.find(p => p.provider === target.provider && p.model === target.model)
  const provider = policy?.summarizationProvider ?? config?.summarizationProvider
  const model = policy?.summarizationModel ?? config?.summarizationModel
  const route = { provider: provider || target.provider, model: provider && model ? model : target.model }
  const maxTokens = policy?.maxTokens ?? config?.maxTokens ?? 65_536
  return goalRequest(ctx, {
    ...route,
    messages: [...messages, { role: 'user', content: [{ type: 'text', text: directive }] }],
    toolHistory: session.toolHistory(),
    ...header?.tools === undefined ? {} : { tools: [...header.tools] },
    maxTokens,
    purpose: 'compaction', sessionId: session.id, signal,
  }, signal, separateAnswer ? 'work-summary' : 'startup', assembler => {
    const blocks = assembler.blocks()
    const text = blocks.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n').trim()
    // A provider-native opaque checkpoint cannot act as text evidence.
    if (text.startsWith('<dsh-openai-codex-compaction-')) {
      throw new Error('Goal requires a text summary. Disable native Codex compaction or configure a text summarizer.')
    }
    if (assembler.finish.kind !== 'stop' || !text || blocks.some(b => b.type !== 'text' && b.type !== 'reasoning')) {
      throw new Error('Invalid or incomplete Goal work summary (' + assembler.finish.kind + ')')
    }
    return { ...route, continuationPrompt: text, maxTokens, usage: assembler.usage }
  }, log)
}

/** Older reviews stored only the reason. Match the atomic pre-step replacement
 * to the next turn's Goal notification, never a mid-turn or manual summary. */
export function recoverHandoffs(
  events: ReturnType<Session['snapshotEvents']>, records: readonly GoalVerificationRecord[],
) {
  const found = new Map<string, { continuationPrompt: string; handoffRows: { checkpoint: number; trigger: number } }>()
  const byTurn = new Map(records.filter(r => r.outcome === 'incomplete').map(r => [r.turn, r]))
  for (const [i, event] of events.entries()) {
    if (event.type !== 'turn/start') continue
    const turn = event.data.turn
    const record = byTurn.get(turn - 1)
    if (!record || record.handoffRows || record.nextAction) continue
    for (let j = i + 1; j < events.length; j++) {
      const start = events[j]
      if (start?.type === 'step/start' || start?.type === 'turn/end') break
      if (start?.type !== 'compaction/start' || start.data.turn !== turn) continue
      const summary = events[j + 1], checkpoint = events[j + 2], end = events[j + 3]
      const id = start.data.compactionId
      if (summary?.type !== 'compaction/summary' || summary.data.compactionId !== id
        || summary.data.provider !== record.provider || summary.data.model !== record.model
        || checkpoint?.type !== 'user/message' || checkpoint.data.source.kind !== 'compact-checkpoint'
        || checkpoint.data.source.compactionId !== id || end?.type !== 'compaction/end'
        || end.data.compactionId !== id || end.data.turn !== turn) break
      const block = checkpoint.data.content[0]
      if (block?.type !== 'text' || !block.text.trim() || summary.data.summary[0]?.type !== 'text'
        || summary.data.summary[0].text !== block.text) break
      for (let k = j + 4; k < events.length; k++) {
        const next = events[k]
        if (next?.type === 'assistant/message' || next?.type === 'turn/end' || next?.type === 'compaction/start') break
        if (next?.type !== 'user/message' || next.data.source.kind !== 'goal') continue
        const source = next.data.source
        if (source.goalId === record.goalId && source.revision === record.revision && source.round > 0
          && (!record.continuationPrompt || record.continuationPrompt === block.text)) {
          found.set(record.id, { continuationPrompt: block.text, handoffRows: { checkpoint: checkpoint.seq, trigger: next.seq } })
        }
        break
      }
      break
    }
  }
  return found
}

export interface Handoff { recordId: string; provider: string; model: string; continuationPrompt: string }

/** Open only inside the active turn. The caller must close unsuccessful attempts. */
export function beginStartup(session: Session, turn: number) {
  return session.append('compaction/start', { compactionId: CompactionId(randomUUID()), turn })
}

/** Startup already owns a visible DSH transaction. A verifier handoff has no
 * summarizer call here and continues to land in a single atomic batch. */
export function commitHandoff(
  ctx: HostContext, session: Session, turn: number,
  handoff: Omit<Handoff, 'recordId'> & { usage?: TokenUsage; maxTokens?: number },
  opening?: SessionEvent<'compaction/start'>,
): number | undefined {
  const nodes = session.surface.nodes
  const first = nodes[0] !== undefined && session.eventAt(nodes[0])?.type === 'system/message' ? 1 : 0
  const shadowedSeqs = nodes.slice(first)
  const start = shadowedSeqs[0]
  const end = shadowedSeqs.at(-1)
  if (start === undefined || end === undefined) throw new Error('No completed work to replace')
  const compactionId = opening?.data.compactionId ?? CompactionId(randomUUID())
  const lifecycle = { compactionId, turn }
  const checkpoint = createUserMessage({
    source: compactCheckpointSource(compactionId),
    content: [{ type: 'text', text: handoff.continuationPrompt }],
  })
  const shadowedTokenCount = ctx.get('tokenMeter')?.measure(session).nodes.slice(first)
    .reduce((sum, node) => sum + node.tokens, 0) ?? 0
  const offset = Number(session.seq)
  const begin: SessionEventInput[] = opening ? [] : [['compaction/start', lifecycle]]
  const startSeq = opening?.seq ?? (offset as SessionSeq)
  const summarySeq = (offset + begin.length) as SessionSeq
  const committed = session.append([
    ...begin,
    ['compaction/summary', {
      compactionId, provider: handoff.provider, model: handoff.model,
      ...handoff.usage === undefined ? {} : { usage: handoff.usage },
      ...handoff.maxTokens === undefined ? {} : { maxTokens: handoff.maxTokens },
      summary: checkpoint.content, shadowedSeqs, shadowedRange: { start, end }, shadowedTokenCount,
    }],
    ['user/message', checkpoint, {
      surfaceOp: { op: 'replace', startSeq: start, endSeq: end },
      sourceEventSeqs: [startSeq, summarySeq, ...shadowedSeqs],
    }],
    ['compaction/end', lifecycle],
  ])
  return committed[begin.length + 1]?.seq
}

/** A user follow-up or native wake-up can start another turn before the
 * verifier runs. Capture each completed prefix while it is still current.
 * Failures are observed even if the owner is cancelled before review.
 */
export class PendingSummaries {
  constructor(private readonly log?: RequestLog) {}
  private abort = new AbortController()
  private readonly work = new Map<number, Promise<(SummaryMetadata & { text: string }) | { error: unknown }>>()

  capture(ctx: HostContext, agent: Agent, turn: number): void {
    if (this.work.has(turn)) return
    const signal = this.abort.signal
    const session = agent.session
    const nodes = session.surface.nodes
    const first = nodes[0] !== undefined && session.eventAt(nodes[0])?.type === 'system/message' ? 1 : 0
    const last = nodes.at(-1)
    const end = last !== undefined && session.eventAt(last)?.type === 'assistant/message' ? nodes.length - 1 : nodes.length
    const items = Math.max(0, end - first)
    const tokens = ctx.get('tokenMeter')?.measure(session).nodes.slice(first, end).reduce((sum, node) => sum + node.tokens, 0)
    const result = ctx.agents.withoutInitiator(() => summarize(ctx, agent, signal, GOAL_WORK_SUMMARY, true, this.log))
    this.work.set(turn, result.then(
      ({ continuationPrompt: text, usage }) => ({ turn, text, items, tokens, ...summaryUsage(usage) }),
      (error: unknown) => ({ error }),
    ))
  }

  async collect() {
    const results = await Promise.all(this.work.values())
    return results.map(result => {
      if ('error' in result) throw result.error
      return result
    })
  }

  clear(): void {
    this.abort.abort()
    this.abort = new AbortController()
    this.work.clear()
  }
}
