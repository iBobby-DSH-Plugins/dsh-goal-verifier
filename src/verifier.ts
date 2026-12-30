/** Read-only, three-state review of the current goal's text transcript. */
import { verifierEvidenceParts, VERIFIER_SYSTEM_PROMPT } from './verifier-context.js'
export { renderVerifierPrompt, VERIFIER_SYSTEM_PROMPT } from './verifier-context.js'
import { reconcile, type PlanItem, type Proposal } from './plan-contract.js'
import { goalRequest } from './goal-request.js'
import type { RequestLog } from './adjustment-log.js'
import type { LlmResolvedModelInfoLike } from './host-contract.js'
import { GOAL_FAILURE, safeFailureReason } from './errors.js'
import { GOAL_START } from './protocol.js'
import type { ContentBlock, FinishReason, GenerateOptions, ReasoningEffortId, RequestMessage } from '@deepseek-ai/dsh-llm'
import type { Agent, GoalView, HostContext } from './host-contract.js'
import type { GoalVerificationRecord, VerifierDecision, VerifierVerdict } from './protocol.js'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'goal-verifier': true
  }
}

export interface VerifierConfig {
  /** Optional provider override; empty string reuses the session's active provider. */
  readonly verifierProvider: string
  /** Optional model override; empty string reuses the session's active model. */
  readonly verifierModel: string
  /** Optional reasoning effort for the dedicated verifier model; empty uses automatic preference. */
  readonly verifierReasoningEffort?: string
}

export const DEFAULT_VERIFIER_CONFIG: VerifierConfig = {
  verifierProvider: '',
  verifierModel: '',
  verifierReasoningEffort: '',
}

/** Result of one verification call. */
export type VerificationOutcome =
  | { readonly ok: true; readonly verdict: VerifierVerdict & { plan?: Proposal }; readonly provider: string; readonly model: string }
  | {
    readonly ok: false
    readonly kind: 'aborted' | 'transport-error' | 'invalid-output' | 'no-route'
    readonly message: string
  }

/** Escape XML-special characters so user-provided text cannot break delimiter tags. */
export function escapeGoalPromptText(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

/** Stable across steps, for the main agent only. */
export const GOAL_EXECUTION = __PROMPT_GOAL_EXECUTION__

export const GOAL_CONTINUATION_HANDOFF = __PROMPT_GOAL_CONTINUATION_HANDOFF__
export const GOAL_CONTINUATION_RESUME = __PROMPT_GOAL_CONTINUATION_RESUME__

/** The durable round identity lives in the message source only. */
export function renderGoalContinuationPrompt(_goal: GoalView, round: number, hasHandoff = false): ContentBlock[] {
  // A tool-created Goal can receive its first automatic turn after a review.
  const text = hasHandoff ? GOAL_CONTINUATION_HANDOFF
    : round === 1 ? GOAL_START
    : GOAL_CONTINUATION_RESUME
  return [{ type: 'text', text: '<goal_execution>\n' + text + '\n</goal_execution>' }]
}

// Accept a single object with an optional prose/fence wrapper or one JSON
// string encoding. Never choose a winner between an example and a verdict.
export function singleVerdict(raw: string): Record<string, unknown> | undefined {
  let text = raw.trim()
  try {
    const decoded: unknown = JSON.parse(text)
    if (typeof decoded === 'string') text = decoded.trim()
    else if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return
  } catch { /* A prose wrapper is allowed. Parse its single object below. */ }
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < start) return
  const json = text.slice(start, end + 1)
  try {
    const value = JSON.parse(json) as Record<string, unknown>
    // JSON.parse silently keeps the last duplicate key. Track each nested
    // object independently so different TODOs can share field names.
    const stack: Set<string>[] = []
    for (const token of json.matchAll(/("(?:\\.|[^"\\])*")(\s*:)?|[{}]/g)) {
      if (token[0] === '{') stack.push(new Set())
      if (token[0] === '}') stack.pop()
      if (!token[2]) continue
      const keys = stack.at(-1)!
      const key = JSON.parse(token[1]!) as string
      if (keys.has(key)) return
      keys.add(key)
    }
    return value
  } catch { return }
}

const VALID_DECISIONS = new Set<VerifierDecision>(['complete', 'blocked', 'continue'])

/**
 * Parse and strictly validate one three-state verifier JSON response.
 * Returns undefined when the output is malformed or violates the contract
 * (for example continue with an empty continuationPrompt).
 */
export function parseVerifierOutput(text: string, todos?: PlanItem[]): (VerifierVerdict & { plan?: Proposal }) | undefined {
  const record = singleVerdict(text)
  if (!record) return
  const decision = record.decision
  if (typeof decision !== 'string' || !VALID_DECISIONS.has(decision as VerifierDecision)) return
  const reason = typeof record.reason === 'string' ? record.reason.trim() : ''
  if (!reason) return
  const continuationPrompt = typeof record.continuationPrompt === 'string' ? record.continuationPrompt.trim() : ''
  if (decision === 'continue' && !continuationPrompt) return
  let plan: Proposal | undefined
  if (todos) {
    try { plan = reconcile(record, todos) } catch { return }
    const active = plan.todos.some(t => t.status === 'pending' || t.status === 'in_progress')
    const blocked = plan.todos.some(t => t.status === 'blocked')
    if (decision !== (active ? 'continue' : blocked ? 'blocked' : 'complete')) return
  }
  return { ...(plan ? { plan } : {}), decision: decision as VerifierDecision, reason, continuationPrompt: decision === 'continue' ? continuationPrompt : '' }
}

/** Deep-freeze a plain JSON-like value so LLM request snapshots stay immutable. */
function freezeDeep<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const prop of Object.values(value as Record<string, unknown>)) {
    freezeDeep(prop)
  }
  return value
}

/** Resolve provider/model/effort using dedicated verifier config, else latest routed header, else the live Agent selection. */
export function resolveVerifierRoute(
  agent: Agent,
  config: VerifierConfig,
): { readonly provider: string; readonly model: string; readonly reasoningEffort?: ReasoningEffortId } | undefined {
  const providerOverride = config.verifierProvider.trim()
  const modelOverride = config.verifierModel.trim()
  if (providerOverride.length > 0 && modelOverride.length > 0) {
    const effort = config.verifierReasoningEffort?.trim() ?? ''
    return {
      provider: providerOverride,
      model: modelOverride,
      ...effort.length > 0 ? { reasoningEffort: effort as ReasoningEffortId } : {},
    }
  }
  const latest = agent.session.requestHeader()?.config
  if (latest !== undefined && latest.provider.length > 0 && latest.model.length > 0) {
    return {
      provider: latest.provider,
      model: latest.model,
      ...latest.reasoningEffort === undefined ? {} : { reasoningEffort: latest.reasoningEffort },
    }
  }
  const current = agent.model.current()
  if (current !== undefined && current.provider.length > 0 && current.model.length > 0) {
    return {
      provider: current.provider,
      model: current.model,
      ...current.reasoningEffort === undefined ? {} : { reasoningEffort: current.reasoningEffort },
    }
  }
  return undefined
}

export function preferredEffort(reasoning: NonNullable<LlmResolvedModelInfoLike['reasoning']>) {
  return ['high', 'xhigh', 'medium', 'max', 'low', 'off'].find(id =>
    reasoning.efforts.some(e => e.id === id)) ?? reasoning.defaultEffort
}

export async function withDefaultEffort(llm: HostContext['llm'], route: NonNullable<ReturnType<typeof resolveVerifierRoute>>, signal: AbortSignal) {
  if (route.reasoningEffort || !llm.resolveModelInfo) return route
  try {
    const info = await llm.resolveModelInfo(route.provider, route.model, signal)
    const effort = info.reasoning && preferredEffort(info.reasoning)
    if (effort) return { ...route, reasoningEffort: effort as ReasoningEffortId }
  } catch { /* Providers without metadata use their own default. */ }
  return route
}

class InvalidVerdict extends Error {
  override name = 'InvalidVerdict'
}

function finishError(finish: FinishReason): string | undefined {
  switch (finish.kind) {
    case 'error':
      return GOAL_FAILURE.verification
    case 'max-tokens':
      return GOAL_FAILURE.truncated
    default:
      return undefined
  }
}

/**
 * Execute one post-turn verification call against ctx.llm.stream().
 * Never mutates session history or executes tools.
 */
export async function runGoalVerifier(
  ctx: HostContext,
  agent: Agent,
  goal: GoalView,
  config: VerifierConfig,
  signal: AbortSignal,
  records: readonly GoalVerificationRecord[] = [],
  log?: RequestLog,
  managed?: { todos: PlanItem[]; pendingReview: string[] },
): Promise<VerificationOutcome> {
  const route = resolveVerifierRoute(agent, config)
  if (route === undefined) {
    return {
      ok: false,
      kind: 'no-route',
      message: GOAL_FAILURE.noRoute,
    }
  }

  const target = await withDefaultEffort(ctx.llm, route, signal)
  const parts = verifierEvidenceParts(goal, agent.session.snapshotEvents(), records, managed)
  const evidence = target.provider === 'openai-codex' ? parts : [parts.join('')]
  const messages: RequestMessage[] = evidence.map(text => freezeDeep({
    role: 'user' as const,
    content: [{ type: 'text' as const, text }],
  }))

  const options: GenerateOptions = {
    provider: target.provider,
    model: target.model,
    ...target.reasoningEffort === undefined ? {} : { reasoningEffort: target.reasoningEffort },
    system: VERIFIER_SYSTEM_PROMPT,
    messages,
    tools: [],
    sessionId: agent.session.id,
    purpose: 'goal-verifier',
    signal,
  }

  try {
    const verdict = await goalRequest(ctx, options, signal, 'verification', assembler => {
      const terminal = finishError(assembler.finish)
      if (terminal) throw new Error(terminal)
      const blocks = assembler.blocks()
      if (blocks.some(block => block.type === 'tool-call')) {
        throw new InvalidVerdict(GOAL_FAILURE.toolCall)
      }
      const text = blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim()
      const parsed = parseVerifierOutput(text, managed?.todos)
      if (!parsed) throw new InvalidVerdict(GOAL_FAILURE.invalid)
      return parsed
    }, log)
    if (verdict) return { ok: true, verdict, provider: target.provider, model: target.model }
  } catch (error) {
    if (!signal.aborted) return {
      ok: false, kind: error instanceof InvalidVerdict ? 'invalid-output' : 'transport-error',
      message: safeFailureReason(error instanceof Error ? error.message : undefined),
    }
  }
  return { ok: false, kind: 'aborted', message: 'verification aborted' }
}
