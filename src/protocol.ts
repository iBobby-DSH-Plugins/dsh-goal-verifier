/**
 * Shared Host/Client protocol types for dsh-goal-verifier.
 * Browser-safe pure data types — no Node.js, DOM, or Cordis dependencies.
 * @module dsh-goal-verifier/protocol
 */

/** Category of an asynchronous source that can automatically wake the session. */
export type WakeupSourceKind = 'subagent' | 'job' | 'schedule'

/** One active auto-wakeup source delaying goal verification for a session. */
export interface WakeupItem {
  /** Source family. */
  readonly kind: WakeupSourceKind
  /** Stable identifier (subagent runId/sessionId, jobId, or schedule id). */
  readonly id: string
  /** Primary display title (subagent name/label, command/job label, or schedule title). */
  readonly title: string
  /** Optional secondary detail (e.g. job kind, provider, or next scheduled local time). */
  readonly detail?: string
  /** Optional sub-kind for jobs (e.g. 'bash', 'workflow', 'terminal', 'pwsh'). */
  readonly jobKind?: string
  /** Optional status label ('running', 'stopping', 'active'). */
  readonly status: string
  /** Optional epoch ms when the task started (for jobs/subagents). */
  readonly startedAt?: number
  /** Optional ISO UTC instant for the next schedule occurrence. */
  readonly scheduledAt?: string
  /** Optional localized next schedule occurrence string. */
  readonly scheduledAtLocal?: string
}

/** High-level live driver state for the current session's goal. */
export type GoalVerifierPhase = 'idle' | 'waiting' | 'verifying'

/** Snapshot returned by GET /api/goal-verifier/status and pushed via SSE. */
export interface GoalVerifierStatusSnapshot {
  /** Session id queried. */
  readonly sessionId: string
  /** Whether this session currently has an active, armed goal tracked by the driver. */
  readonly goalActive: boolean
  /** Current driver phase for the session. */
  readonly phase: GoalVerifierPhase
  /** Active auto-wakeup items currently deferring verification (empty unless waiting). */
  readonly items: readonly WakeupItem[]
  /** Epoch milliseconds when this snapshot was produced. */
  readonly updatedAt: number
}

/** Closed 3-state verdict emitted by the post-turn goal verifier. */
export type VerifierDecision = 'complete' | 'blocked' | 'continue'

/** Parsed structured output of one post-turn goal verification call. */
export interface VerifierVerdict {
  readonly decision: VerifierDecision
  readonly reason: string
  readonly nextAction: string
}

/** Whether goal verification follows the session model or uses a dedicated model. */
export type VerifierModelMode = 'follow-session' | 'custom'

/** Effective verifier model configuration shared between Host and Settings UI. */
export interface VerifierModelSelection {
  readonly mode: VerifierModelMode
  readonly provider: string
  readonly model: string
  readonly reasoningEffort: string
  readonly source: 'stored' | 'plugin-config' | 'default'
}

/** One advertised model option for the verifier model selector. */
export interface VerifierCatalogModel {
  readonly id: string
  readonly name: string
  readonly description?: string
}

/** One configured provider and its advertised models for the verifier model selector. */
export interface VerifierCatalogProvider {
  readonly id: string
  readonly name: string
  readonly models: readonly VerifierCatalogModel[]
  readonly error?: string
}

/** One selectable reasoning effort level for a dedicated verifier model. */
export interface VerifierReasoningEffortOption {
  readonly id: string
  readonly name: string
  readonly description?: string
}

/** Reasoning effort capabilities reported for one exact provider/model route. */
export interface VerifierModelEfforts {
  readonly efforts: readonly VerifierReasoningEffortOption[]
  readonly defaultEffort?: string
}

/** Payload returned by GET /api/goal-verifier/model-config. */
export interface VerifierModelConfigResponse {
  readonly config: VerifierModelSelection
  readonly providers: readonly VerifierCatalogProvider[]
  readonly selectedEfforts: VerifierModelEfforts | null
}
