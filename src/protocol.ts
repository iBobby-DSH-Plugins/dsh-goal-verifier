/**
 * Shared Host/Client protocol types for dsh-goal-verifier.
 * Browser-safe pure data types — no Node.js, DOM, or Cordis dependencies.
 * @module dsh-goal-verifier/protocol
 */

import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'

export const GOAL_START = 'Begin the active goal. Use get_goal if the objective is missing or incomplete.'

export interface SummaryMetadata {
  readonly turn: number
  readonly items?: number
  readonly tokens?: number
  /** Actual private summarizer usage. Input includes cache reads and writes. */
  readonly inputTokens?: number
  readonly outputTokens?: number
}

export interface WorkSummary extends SummaryMetadata {
  readonly text: string
  /** Private provenance for reusing the exact summarized surface after a review or retry. */
  readonly checkpoint?: { readonly provider: string; readonly model: string; readonly surface: string }
}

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
export type GoalVerifierPhase = 'idle' | 'waiting' | 'planning' | 'verifying'

/** Transient pre-step work, never an iteration or a persisted verification. */
export interface GoalPlanningProgress {
  readonly goalId: string
  readonly startedAt: number
  readonly updating: boolean
}

/** Visible lifecycle state for one post-turn goal verification divider row. */
export type GoalVerificationOutcome =
  | 'running'
  | 'complete'
  | 'incomplete'
  | 'blocked'
  | 'cancelled'
  | 'failed'

/** One post-turn goal verification timeline entry anchored to a completed Turn. */
export interface GoalVerificationRecord {
  /** Stable unique identifier for this verification run. */
  readonly id: string
  /** Goal identifier evaluated by this check. */
  readonly goalId: string
  /** Goal revision when this check started. */
  readonly revision: number
  /** 1-based verification iteration counter owned by the verifier lifecycle per goalId. */
  readonly iteration: number
  /** Manual verification retries within this work turn, derived for display. */
  readonly retryCount?: number
  /** 1-based DSH Turn number that just completed and anchors this divider. */
  readonly turn: number
  /** Current verification state or terminal outcome. */
  readonly outcome: GoalVerificationOutcome
  /** Resolved provider id used for this verification call. */
  readonly provider?: string
  /** Resolved model id used for this verification call. */
  readonly model?: string
  /** Resolved reasoning effort used for this verification call, when explicitly set. */
  readonly reasoningEffort?: string
  /** Evidence-based reason, blocker explanation, or failure message once settled. */
  readonly reason?: string
  /** Verifier-generated handoff for display only, never replayed as review evidence. */
  readonly continuationPrompt?: string
  /** Exact Session rows for the applied handoff. */
  readonly handoffRows?: { readonly checkpoint: number; readonly trigger: number }
  /** Applied after completion, already displayed by the pre-review summary row. */
  readonly completionCheckpoint?: number
  /** Public summary metadata only. */
  readonly compactions?: readonly SummaryMetadata[]
  readonly compacting?: boolean
  /** Private work evidence. Removed from public status snapshots. */
  readonly workSummaries?: readonly WorkSummary[]
  /** Missing evidence to rebuild from the original turn ends on manual retry. */
  readonly missingSummaryTurns?: readonly number[]
  /** Legacy display field for stored reviews from previous releases. */
  readonly nextAction?: string
  /** Epoch milliseconds when verification started. */
  readonly startedAt: number
  /** Epoch milliseconds when verification settled (omitted while running). */
  readonly finishedAt?: number
}

/** Snapshot returned by GET /api/goal-verifier/status and pushed via SSE. */
export interface GoalVerifierStatusSnapshot {
  /** Session id queried. */
  readonly sessionId: string
  /** Whether this session currently has an active, armed goal tracked by the driver. */
  readonly goalActive: boolean
  /** Current driver phase for the session. */
  readonly phase: GoalVerifierPhase
  readonly planning?: GoalPlanningProgress
  /** Active auto-wakeup items currently deferring verification (empty unless waiting). */
  readonly items: readonly WakeupItem[]
  /** Ordered post-turn verification timeline records for this session (live + persisted). */
  readonly verifications: readonly GoalVerificationRecord[]
  /** Epoch milliseconds when this snapshot was produced. */
  readonly updatedAt: number
}

/** Closed 3-state verdict emitted by the post-turn goal verifier. */
export type VerifierDecision = 'complete' | 'blocked' | 'continue'

/** Parsed structured output of one post-turn goal verification call. */
export interface VerifierVerdict {
  readonly decision: VerifierDecision
  readonly reason: string
  readonly continuationPrompt: string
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

/** Request count for one admitted goal round. */
export interface GoalRoundRequestPoint {
  /** Positive admitted goal-round number. */
  readonly round: number
  /** Wall clock boundaries of the work, excluding the subsequent verifier. */
  readonly startedAt?: number
  readonly endedAt?: number
  /** Model requests (steps) started during this round. */
  readonly requests: number
}

/** Client view of per-goal-round request counts. */
export interface GoalRoundRequestsProjection {
  /** Current goal identity, or null when the Session has no current goal. */
  readonly goalId: string | null
  /** Work in the creating turn precedes the host's numbered automatic rounds. */
  readonly initialWork?: boolean
  /** Ascending execution rounds of the current goal. */
  readonly rounds: readonly GoalRoundRequestPoint[]
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Per-goal-round request counts; excluded from Session list summaries. */
    goalRoundRequests: SessionProjectionSummaryExcluded<GoalRoundRequestsProjection>
  }
}
