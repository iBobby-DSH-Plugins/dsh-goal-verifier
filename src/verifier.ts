/** Read-only, three-state review of the current goal's text transcript. */
import { verifierEvidenceParts, VERIFIER_SYSTEM_PROMPT } from './verifier-context.js'
export { renderVerifierPrompt, VERIFIER_SYSTEM_PROMPT } from './verifier-context.js'
import { BlockAssembler, LlmError } from '@deepseek-ai/dsh-llm'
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
  /** Optional reasoning effort for the dedicated verifier model; empty uses model default. */
  readonly verifierReasoningEffort?: string
  /** Output token cap for the verification verdict JSON. */
  readonly maxTokens: number
}

export const DEFAULT_VERIFIER_CONFIG: VerifierConfig = {
  verifierProvider: '',
  verifierModel: '',
  verifierReasoningEffort: '',
  maxTokens: 4096,
}

/** Result of one verification call. */
export type VerificationOutcome =
  | { readonly ok: true; readonly verdict: VerifierVerdict; readonly provider: string; readonly model: string }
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

export const GOAL_CONTINUATION_RESUME = __PROMPT_GOAL_CONTINUATION_RESUME__

function goalTime(goal: GoalView): string {
  const now = Date.now()
  return `Current time: ${new Date(now).toISOString()}. Wall time since goal creation (including pauses): ${Math.max(0, Math.floor((now - goal.createdAt) / 1000))}s.`
}

/** Render the continuation prompt injected into the next admitted goal round. */
export function renderGoalContinuationPrompt(
  goal: GoalView,
  round: number,
  verdict?: Pick<VerifierVerdict, 'reason' | 'nextAction'>,
): ContentBlock[] {
  const nextAction = verdict?.nextAction?.trim() ?? ''
  const reason = verdict?.reason?.trim() ?? ''
  const launch = round === 1 && !verdict
  const lines = [
    '<goal_round>',
    goalTime(goal),
    `Round: ${round}/${goal.maxGoalRounds}`,
    launch ? 'Begin the active goal.' : 'Continue the full active goal.',
    'Use get_goal if the objective is missing or incomplete.',
  ]
  if (reason || nextAction) {
    lines.push('<verification>', 'Verifier feedback (check against current evidence and user requirements):')
    if (reason) lines.push(`Reason: ${escapeGoalPromptText(reason)}`)
    if (nextAction) lines.push(`Next action: ${escapeGoalPromptText(nextAction)}`)
    lines.push('</verification>')
  }
  if (!launch) {
    lines.push(GOAL_CONTINUATION_RESUME)
  }
  lines.push('</goal_round>')
  return [{ type: 'text', text: lines.join('\n') }]
}

const FENCED_JSON_RE = new RegExp("```(?:json)?\\s*\\n?([\\s\\S]*?)```", "gi")

function pushUnique(target: string[], value: string | undefined): void {
  const trimmed = value?.trim()
  if (trimmed && !target.includes(trimmed)) target.push(trimmed)
}

function unwrapJsonString(text: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'string' && parsed.trim().length > 0 ? parsed.trim() : undefined
  } catch {
    return undefined
  }
}

/** Extract candidate JSON object strings from raw text, JSON-encoded strings, or Markdown code fences. */
function extractJsonCandidates(raw: string): string[] {
  const trimmed = raw.trim()
  const candidates: string[] = []
  pushUnique(candidates, trimmed)

  const unwrapped = unwrapJsonString(trimmed)
  pushUnique(candidates, unwrapped)

  for (const source of unwrapped ? [trimmed, unwrapped] : [trimmed]) {
    const fenced = [...source.matchAll(FENCED_JSON_RE)]
    for (let i = fenced.length - 1; i >= 0; i -= 1) {
      pushUnique(candidates, fenced[i]?.[1])
    }
    const start = source.indexOf('{')
    const end = source.lastIndexOf('}')
    if (start >= 0 && end > start) {
      pushUnique(candidates, source.slice(start, end + 1))
    }
  }
  return candidates
}

const VALID_DECISIONS = new Set<VerifierDecision>(['complete', 'blocked', 'continue'])

/**
 * Parse and strictly validate one three-state verifier JSON response.
 * Returns undefined when the output is malformed or violates the contract
 * (for example continue with an empty nextAction).
 */
export function parseVerifierOutput(text: string): VerifierVerdict | undefined {
  for (const candidate of extractJsonCandidates(text)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(candidate)
    } catch {
      continue
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const record = parsed as Record<string, unknown>
    const decision = record.decision
    if (typeof decision !== 'string' || !VALID_DECISIONS.has(decision as VerifierDecision)) continue
    const reason = typeof record.reason === 'string' ? record.reason.trim() : ''
    if (reason.length === 0) continue
    const nextAction = typeof record.nextAction === 'string' ? record.nextAction.trim() : ''
    if (decision === 'continue' && nextAction.length === 0) continue
    return {
      decision: decision as VerifierDecision,
      reason,
      nextAction: decision === 'continue' ? nextAction : '',
    }
  }
  return undefined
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

function finishError(finish: FinishReason): { kind: 'aborted' | 'transport-error'; message: string } | undefined {
  switch (finish.kind) {
    case 'aborted':
      return { kind: 'aborted', message: 'verification aborted' }
    case 'error':
      return { kind: 'transport-error', message: LlmError.fromFailure(finish.failure).message }
    case 'max-tokens':
      return { kind: 'transport-error', message: 'verifier response truncated at maxTokens' }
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
): Promise<VerificationOutcome> {
  const target = resolveVerifierRoute(agent, config)
  if (target === undefined) {
    return {
      ok: false,
      kind: 'no-route',
      message: 'No provider/model route available for goal verification.',
    }
  }

  const parts = verifierEvidenceParts(goal, agent.session.snapshotEvents(), records)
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
    maxTokens: config.maxTokens,
    sessionId: agent.session.id,
    purpose: 'goal-verifier',
    signal,
  }

  const assembler = new BlockAssembler()
  try {
    for await (const chunk of ctx.llm.stream(options)) {
      if (signal.aborted) {
        return { ok: false, kind: 'aborted', message: 'verification aborted' }
      }
      assembler.push(chunk)
    }
  } catch (error: unknown) {
    if (signal.aborted) {
      return { ok: false, kind: 'aborted', message: 'verification aborted' }
    }
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, kind: 'transport-error', message }
  }

  if (signal.aborted) {
    return { ok: false, kind: 'aborted', message: 'verification aborted' }
  }

  const terminal = finishError(assembler.finish)
  if (terminal !== undefined) {
    return { ok: false, kind: terminal.kind, message: terminal.message }
  }

  const blocks = assembler.blocks()
  if (blocks.some((block: ContentBlock) => block.type === 'tool-call')) {
    return {
      ok: false,
      kind: 'invalid-output',
      message: 'Goal verifier attempted to call tools instead of returning a JSON verdict.',
    }
  }

  const text = blocks
    .filter((block: ContentBlock): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map(block => block.text)
    .join('\n')
    .trim()

  const verdict = parseVerifierOutput(text)
  if (verdict === undefined) {
    return {
      ok: false,
      kind: 'invalid-output',
      message: `Goal verifier returned invalid JSON verdict: ${text.slice(0, 180) || '(empty)'}`,
    }
  }

  return {
    ok: true,
    verdict,
    provider: target.provider,
    model: target.model,
  }
}
