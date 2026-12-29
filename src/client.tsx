/**
 * dsh-goal-verifier Client entry.
 *
 * 1. Mounts a session-scoped observer in conversation.input.dock that locates
 *    the sibling GoalBar ([data-goal-bar]) and portals a "正在等待自动唤醒" badge
 *    immediately to the left of the three right-aligned GoalBar action buttons
 *    whenever the goal is waiting on subagents, background jobs, or session
 *    schedules. Hovering the badge opens a body-portaled popover detailing each
 *    active auto-wakeup source.
 * 2. Mounts a ZCode-style post-turn goal verification divider in
 *    conversation.chat.turnTail (ordered below MessageIconActions) showing live
 *    shimmering verification progress ("第 N 次迭代 · 目标校验中") and settled
 *    outcomes with click-to-expand summary details, backed by a shared
 *    reference-counted per-session SSE/status store.
 * 3. Mounts a "目标检验模型" (Goal verification model) card in
 *    settings.models.footer (bottom of Settings -> Models) so users can pick a
 *    dedicated model and optional reasoning effort for post-turn goal
 *    verification instead of always following the current session model.
 * 4. Adds a "目标状态" section to the official Session Panel showing live goal
 *    duration, rounds used/limit, and an SVG chart of requests or elapsed time per
 *    admitted goal round.
 * @module dsh-goal-verifier/client
 */

import * as React from 'react'
import { createPortal } from 'react-dom'
import { GOAL_START } from './protocol.js'
import type {
  GoalVerificationOutcome,
  GoalVerificationRecord,
  GoalVerifierStatusSnapshot,
  GoalRoundRequestPoint,
  GoalRoundRequestsProjection,
  VerifierCatalogProvider,
  VerifierModelConfigResponse,
  VerifierModelEfforts,
  VerifierModelMode,
  VerifierModelSelection,
  WakeupItem,
} from './protocol.js'

const { useCallback, useEffect, useRef, useState } = React

interface GoalProjectionValue {
  readonly roundsStarted?: number
  readonly updatedAt?: number
  readonly createdAt?: number
  readonly goal?: {
    readonly id?: string
    readonly phase?: string
    readonly maxGoalRounds?: number
  } | null
}

interface DockSlotProps {
  readonly sessionId?: string
  readonly useProjection?: <T = unknown>(key: string) => T | null | undefined
}

interface TurnTailSlotProps {
  readonly t: ChatNodeProps['t']
  readonly ctx: ClientContext
  readonly sessionId?: string
  readonly turn?: {
    readonly turn?: number
  }
}

interface RemoteBusLike {
  $on?(event: string, listener: () => void): () => void
}

interface ChatNodeProps {
  sessionId: string
  node: { data: {
    seq: number
    summarySeq?: number | null
    name?: string
    outcome?: { kind: string; text?: string } | null
    content?: readonly { type: string; text?: string }[]
    source?: { kind?: string; goalId?: string; revision?: number; round?: number }
  } }
  t: (key: string, ...args: unknown[]) => string
}

interface ChatEntry {
  component: React.ComponentType<ChatNodeProps>
  options: { key?: string; priority?: number }
  locale?: string
  inject?: (sessionId: string) => unknown
}

interface ClientContext {
  readonly uiConversation: { events: ChatEvents }
  readonly slots: {
    inject(key: string, callback: () => () => void): () => void
    entries?(name: string): readonly ChatEntry[]
    subscribe?(name: string, update: () => void): () => void
    register(spec: {
      name: string
      id?: string
      key?: string
      priority?: number
      locale?: string
      inject?: ChatEntry['inject']
      order?: number
      label?: string | (() => string)
    }, component: React.ComponentType<any>): () => void
  }
  get?(name: string): unknown
  effect?(callback: () => () => void, label?: string): () => void
}

export const LABELS_ZH = {
  waitingBadge: '正在等待自动唤醒',
  verifyingBadge: '正在核验目标',
  popoverTitle: (count: number) => `正在等待以下任务完成后自动唤醒（${count}）`,
  verifyingTitle: '正在核验当前目标状态',
  verifyingBody: '本轮已结束且无待唤醒任务，核验器正在判断目标是否已完成、被阻塞或需要继续下一轮。',
  kindSubagent: '子代理',
  kindJobBash: '后台命令',
  kindJobWorkflow: '后台工作流',
  kindJobTerminal: '后台终端',
  kindJobOther: '后台任务',
  kindSchedule: '定时唤醒',
  statusRunning: '运行中',
  statusStopping: '停止中',
  statusActive: '等待触发',
  nextTrigger: '下次唤醒：',
  modelCardTitle: '目标检验模型',
  modelCardTagFollow: '跟随当前模型',
  modelCardTagCustom: '专用模型',
  modelCardTagUnavailable: '模型不可用',
  modelCardDescFollow: '默认使用当前会话模型，也可指定专用模型。校验模型只会收到当前目标的文字记录。',
  modelCardDescCustom: '下方所选模型将收到当前目标的用户消息、助手文字回复和历史校验结果。',
  modelSelectLabel: '检验模型',
  modelFollowOption: '跟随当前会话模型（默认）',
  modelEffortLabel: '推理强度',
  modelEffortDefault: '自动选择',
  modelEffortDefaultWith: (name: string) => `自动选择（${name}）`,
  modelEffortLoading: '正在读取该模型支持的推理强度…',
  modelUnavailableOption: (provider: string, model: string) => `${provider} / ${model}（当前不可用）`,
  modelUnavailableWarn: (provider: string, model: string) =>
    `当前所选模型 ${provider} / ${model} 未在已启用供应商列表中，检验时可能失败。请切换模型或先启用对应供应商。`,
  modelEffortUnsupportedOption: (effort: string) => `${effort}（当前模型未声明）`,
  modelResetButton: '跟随当前模型',
  modelRefreshButton: '刷新',
  modelRetryButton: '重试',
  modelLoading: '正在加载可用模型列表…',
  modelEmpty: '暂无可用模型，请先在上方配置至少一个模型提供商。',
  modelPartialProviders: (names: string) => `部分供应商模型列表暂不可用：${names}`,
  modelSaving: '正在保存…',
  modelSaved: '已保存',
  modelLoadError: '无法读取目标检验模型配置',
  modelSaveError: '保存目标检验模型配置失败',
  verifyIteration: (count: number) => `第 ${count} 次迭代`,
  verifyRetry: (n: number) => `（第 ${n} 次重试）`,
  verifyChecking: '目标校验中',
  verifyComplete: '目标已完成，任务结束',
  verifyIncomplete: '目标未完成，任务继续',
  verifyBlocked: '目标已阻塞',
  verifyCancelled: '目标校验已中断',
  verifyFailed: '目标校验失败',
  verifyRunningDetail: '正在根据当前对话与工具证据校验目标完成情况…',
  verifyReasonLabel: '校验说明',
  verifyHandoffLabel: '续轮提示词',
  verifyNextActionLabel: '下一步行动',
  verifyModelLabel: '检验模型',
  verifyDurationLabel: '耗时',
  panelTitle: '目标状态',
  panelDurationLabel: '持续时间',
  panelRoundsLabel: '轮数',
  panelDurationHint: '自目标创建以来的时间（含暂停时间）',
  panelChartTitle: '每轮请求数',
  panelTimeTitle: '每轮耗时',
  panelAutoRounds: '自动轮数',
  panelTimeMax: (value: string) => `最长 ${value}`,
  panelTimePoint: (round: number, value: string) => `第 ${round} 轮耗时 ${value}`,
  panelChartEmpty: '暂无轮次数据',
  panelChartMax: (count: number) => `最高 ${count} 次`,
  panelChartAria: (rounds: number, maxRequests: number) =>
    `每轮请求数折线图：共 ${rounds} 轮，单轮最多 ${maxRequests} 次请求`,
  panelChartPoint: (round: number, requests: number) => `第 ${round} 轮：${requests} 次请求`,
}

export const LABELS_EN = {
  waitingBadge: 'Waiting for auto-wakeup',
  verifyingBadge: 'Verifying goal',
  popoverTitle: (count: number) => `Waiting for automatic wake-up (${count})`,
  verifyingTitle: 'Verifying goal state',
  verifyingBody: 'No wake-up tasks remain; the post-turn verifier is checking whether the goal is complete, blocked, or needs another round.',
  kindSubagent: 'Subagent',
  kindJobBash: 'Command',
  kindJobWorkflow: 'Workflow',
  kindJobTerminal: 'Terminal',
  kindJobOther: 'Job',
  kindSchedule: 'Schedule',
  statusRunning: 'Running',
  statusStopping: 'Stopping',
  statusActive: 'Scheduled',
  nextTrigger: 'Next run: ',
  modelCardTitle: 'Goal verification model',
  modelCardTagFollow: 'Follow session',
  modelCardTagCustom: 'Dedicated',
  modelCardTagUnavailable: 'Unavailable',
  modelCardDescFollow: 'Use the session model or choose a dedicated model. Verification uses a text-only record of the current goal.',
  modelCardDescCustom: 'The selected model receives user messages, assistant text and prior reviews for the current goal.',
  modelSelectLabel: 'Verification model',
  modelFollowOption: 'Follow current session model (default)',
  modelEffortLabel: 'Reasoning effort',
  modelEffortDefault: 'Automatic',
  modelEffortDefaultWith: (name: string) => `Automatic (${name})`,
  modelEffortLoading: 'Loading supported reasoning efforts…',
  modelUnavailableOption: (provider: string, model: string) => `${provider} / ${model} (unavailable)`,
  modelUnavailableWarn: (provider: string, model: string) =>
    `The selected model ${provider} / ${model} is not in the currently enabled providers. Switch models or enable its provider above.`,
  modelEffortUnsupportedOption: (effort: string) => `${effort} (not advertised)`,
  modelResetButton: 'Use session model',
  modelRefreshButton: 'Refresh',
  modelRetryButton: 'Retry',
  modelLoading: 'Loading available models…',
  modelEmpty: 'No configured models are available yet. Add a provider above first.',
  modelPartialProviders: (names: string) => `Model lists unavailable for: ${names}`,
  modelSaving: 'Saving…',
  modelSaved: 'Saved',
  modelLoadError: 'Failed to load goal verification model settings',
  modelSaveError: 'Failed to save goal verification model settings',
  verifyIteration: (count: number) => `Iteration ${count}`,
  verifyRetry: (n: number) => ` (retry ${n})`,
  verifyChecking: 'Verifying goal',
  verifyComplete: 'Goal complete, ending task',
  verifyIncomplete: 'Goal incomplete, continuing',
  verifyBlocked: 'Goal blocked',
  verifyCancelled: 'Goal verification interrupted',
  verifyFailed: 'Goal verification failed',
  verifyRunningDetail: 'Evaluating goal completion against the conversation and tool evidence…',
  verifyReasonLabel: 'Reason',
  verifyHandoffLabel: 'Continuation prompt',
  verifyNextActionLabel: 'Next action',
  verifyModelLabel: 'Model',
  verifyDurationLabel: 'Duration',
  panelTitle: 'Goal status',
  panelDurationLabel: 'Duration',
  panelRoundsLabel: 'Rounds',
  panelDurationHint: 'Time since goal creation, including pauses',
  panelChartTitle: 'Requests per round',
  panelTimeTitle: 'Time per round',
  panelAutoRounds: 'Automatic rounds',
  panelTimeMax: (value: string) => `Longest ${value}`,
  panelTimePoint: (round: number, value: string) => `Round ${round} took ${value}`,
  panelChartEmpty: 'No rounds yet',
  panelChartMax: (count: number) => `Max ${count}`,
  panelChartAria: (rounds: number, maxRequests: number) =>
    `Line chart of requests per round: ${rounds} rounds, at most ${maxRequests} requests in one round`,
  panelChartPoint: (round: number, requests: number) => `Round ${round}: ${requests} ${requests === 1 ? 'request' : 'requests'}`,
}

export type Labels = typeof LABELS_ZH

function readActiveLabels(): Labels {
  const lang = (typeof document !== 'undefined' && document.documentElement?.lang)
    || (typeof navigator !== 'undefined' && navigator.language)
    || ''
  return String(lang).toLowerCase().startsWith('zh') ? LABELS_ZH : LABELS_EN
}

function useActiveLabels(): Labels {
  const [labels, setLabels] = useState<Labels>(() => readActiveLabels())
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const update = () => setLabels(readActiveLabels())
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    return () => observer.disconnect()
  }, [])
  return labels
}

function resolveApiUrl(path: string): string {
  if (typeof document === 'undefined') return path
  try {
    return new URL(path.replace(/^\//, ''), document.baseURI).href
  } catch {
    return path
  }
}

const STYLE_TAG_ID = 'dsh-goal-verifier-styles'

const STYLE_CSS = [
  '[data-goal-verifier-slot] { display: inline-flex; align-items: center; flex: none; margin-right: 2px; }',
  '.dgv-badge { display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 9px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.12)); background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.06)); color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.78)); font-size: 12px; line-height: 18px; font-weight: 500; white-space: nowrap; cursor: default; user-select: none; transition: background 120ms ease, color 120ms ease, border-color 120ms ease; }',
  '.dgv-badge:hover, .dgv-badge:focus-visible { background: var(--dsw-alias-interactive-bg-active, rgba(255,255,255,0.11)); color: var(--dsw-alias-label-primary, #fff); border-color: var(--dsw-alias-border-l2, rgba(255,255,255,0.22)); outline: none; }',
  '.dgv-dot { width: 6px; height: 6px; border-radius: 999px; flex: none; background: var(--dsw-alias-state-warning-primary, #f59e0b); animation: dgv-pulse 1.8s ease-in-out infinite; }',
  '.dgv-dot-verifying { background: var(--dsw-alias-brand-primary, #4d6bfe); }',
  '@keyframes dgv-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.42; transform: scale(0.82); } }',
  '.dgv-popover { position: fixed; z-index: 9999; width: min(380px, calc(100vw - 24px)); max-height: min(320px, calc(100vh - 32px)); overflow-y: auto; box-sizing: border-box; padding: 10px 12px; border-radius: var(--dsw-radius-md, 12px); border: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.12)); background: var(--dsw-specific-menu, rgba(28, 30, 38, 0.96)); backdrop-filter: var(--dsw-menu-backdrop-filter, blur(18px)); -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter, blur(18px)); box-shadow: var(--dsw-elevation-panel, 0 8px 28px rgba(0,0,0,0.32)); color: var(--dsw-alias-label-primary, #f3f4f6); font-size: 12px; line-height: 18px; }',
  '.dgv-popover-title { font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-primary, #f3f4f6); margin-bottom: 8px; }',
  '.dgv-popover-body { font-size: 12px; color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.75)); }',
  '.dgv-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }',
  '.dgv-item { display: flex; flex-direction: column; gap: 2px; padding: 6px 8px; border-radius: 8px; background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.05)); }',
  '.dgv-item-head { display: flex; align-items: center; gap: 6px; min-width: 0; }',
  '.dgv-tag { flex: none; padding: 0 6px; height: 18px; line-height: 18px; border-radius: 999px; font-size: 11px; font-weight: 500; background: var(--dsw-alias-interactive-bg-active, rgba(255,255,255,0.1)); color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.82)); }',
  '.dgv-item-title { flex: 1; min-width: 0; font-weight: 500; color: var(--dsw-alias-label-primary, #f3f4f6); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
  '.dgv-item-meta { font-size: 11px; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
  /* Settings -> Models footer card: mirrors native ModelsSection rowCard tokens */
  '.dgv-settings-card { box-sizing: border-box; width: 100%; border: 0.5px solid var(--dsw-alias-settings-card-stroke, rgba(255,255,255,0.12)); background: var(--dsw-alias-settings-card-fill, rgba(255,255,255,0.03)); border-radius: var(--dsw-radius-xl, 12px); padding: 14px 16px; display: flex; flex-direction: column; gap: 14px; color: var(--dsw-alias-label-primary, #f3f4f6); }',
  '.dgv-settings-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }',
  '.dgv-settings-identity { display: inline-flex; align-items: center; gap: 8px; min-width: 0; }',
  '.dgv-settings-title { margin: 0; font-size: 14px; line-height: 22px; font-weight: 500; color: var(--dsw-alias-label-primary, #f3f4f6); }',
  '.dgv-settings-tag { display: inline-flex; align-items: center; gap: 5px; flex: none; padding: 1px 7px; border: 0.5px solid var(--dsw-alias-border-l3, rgba(255,255,255,0.16)); border-radius: var(--dsw-radius-xs, 6px); font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72)); }',
  '.dgv-settings-status-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }',
  '.dgv-settings-status-dot-ok { background: var(--dsw-alias-state-success-primary, #22c55e); }',
  '.dgv-settings-status-dot-warn { background: var(--dsw-alias-state-warn-label, #f59e0b); }',
  '.dgv-settings-actions { display: inline-flex; align-items: center; gap: 6px; margin-left: auto; }',
  '.dgv-settings-btn { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; height: 28px; padding: 0 10px; border-radius: var(--dsw-radius-md, 8px); border: 0.5px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.16)); background: transparent; color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.82)); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; transition: background 120ms ease, color 120ms ease, border-color 120ms ease; }',
  '.dgv-settings-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08)); color: var(--dsw-alias-label-primary, #fff); border-color: var(--dsw-alias-border-l3, rgba(255,255,255,0.24)); }',
  '.dgv-settings-btn:disabled { opacity: 0.45; cursor: not-allowed; }',
  '.dgv-settings-desc { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); }',
  '.dgv-settings-fields { display: flex; flex-direction: column; gap: 12px; }',
  '.dgv-settings-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }',
  '.dgv-settings-label { font-size: 12px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.78)); }',
  '.dgv-settings-select { box-sizing: border-box; width: 100%; min-height: 36px; padding: 7px 10px; border-radius: var(--dsw-radius-md, 8px); border: 0.5px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.14)); background: var(--dsw-alias-bg-module-platform, rgba(255,255,255,0.05)); color: var(--dsw-alias-label-primary, #f3f4f6); font: inherit; font-size: 13px; line-height: 20px; cursor: pointer; outline: none; transition: border-color 120ms ease, background 120ms ease; }',
  '.dgv-settings-select:hover:not(:disabled) { border-color: var(--dsw-alias-border-l3, rgba(255,255,255,0.24)); }',
  '.dgv-settings-select:focus-visible { border-color: var(--dsw-alias-brand-primary, #4d6bfe); }',
  '.dgv-settings-select:disabled { opacity: 0.55; cursor: not-allowed; }',
  '.dgv-settings-meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; min-height: 18px; }',
  '.dgv-settings-note { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); }',
  '.dgv-settings-warn { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-warn-label, #f59e0b); }',
  '.dgv-settings-saved { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-success-primary, #22c55e); }',
  '.dgv-settings-error { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-error-primary, #ef4444); display: flex; align-items: center; gap: 8px; }',
  /* In-conversation ZCode-style goal verification divider (order: 99 places it below MessageIconActions in TurnTailNodeView) */
  '.dgv-turn-dividers { order: 99; display: flex; flex-direction: column; gap: 8px; width: 100%; min-width: 0; margin-top: -2px; }',
  '.dgv-divider-item { display: flex; flex-direction: column; width: 100%; min-width: 0; }',
  '.dgv-divider-row { display: flex; align-items: center; gap: 12px; width: 100%; min-width: 0; padding: 4px 0; border: none; background: transparent; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.55)); font: inherit; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta, 0px)); text-align: center; }',
  '.dgv-divider-btn { cursor: pointer; border-radius: var(--dsw-radius-sm, 6px); transition: color 120ms ease; }',
  '.dgv-divider-btn:hover, .dgv-divider-btn:focus-visible { color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.82)); outline: none; }',
  '.dgv-divider-btn:hover .dgv-divider-label-static, .dgv-divider-btn:focus-visible .dgv-divider-label-static { text-decoration: underline; text-underline-offset: 4px; }',
  '.dgv-divider-line { flex: 1 1 0; min-width: 24px; border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.14)); }',
  '.dgv-divider-caption { flex: 0 1 auto; display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-width: 0; max-width: 85%; }',
  '.dgv-divider-icon { flex: none; width: calc(14px + var(--dsh-content-font-delta, 0px)); height: calc(14px + var(--dsh-content-font-delta, 0px)); color: currentColor; }',
  '.dgv-divider-chevron { flex: none; width: 12px; height: 12px; opacity: 0.55; transition: transform 140ms ease, opacity 120ms ease; }',
  '.dgv-divider-btn:hover .dgv-divider-chevron, .dgv-divider-btn:focus-visible .dgv-divider-chevron, .dgv-divider-chevron-open { opacity: 0.9; }',
  '.dgv-divider-chevron-open { transform: rotate(90deg); }',
  '.dgv-divider-label-static { min-width: 0; overflow-wrap: anywhere; }',
  '.dgv-divider-label-running { display: inline-block; min-width: 0; overflow-wrap: anywhere; font-weight: 500; color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.78)); background: linear-gradient(90deg, var(--dsw-alias-label-primary, #f3f4f6) 0%, var(--dsw-alias-label-primary, #f3f4f6) 34%, color-mix(in srgb, var(--dsw-alias-label-primary, #f3f4f6) 24%, transparent) 50%, var(--dsw-alias-label-primary, #f3f4f6) 66%, var(--dsw-alias-label-primary, #f3f4f6) 100%); background-size: 300% 100%; background-clip: text; -webkit-background-clip: text; -webkit-text-fill-color: transparent; animation: dgv-gradient-flow 3.2s linear infinite; will-change: background-position; }',
  '@keyframes dgv-gradient-flow { 0% { background-position: 100% 0; } 55% { background-position: 0% 0; } 100% { background-position: 0% 0; } }',
  '@media (prefers-reduced-motion: reduce) { .dgv-divider-label-running { animation: none; background: none; -webkit-text-fill-color: currentColor; } }',
  '.dgv-divider-panel { margin: 4px auto 2px; width: 100%; max-width: 600px; box-sizing: border-box; padding: 10px 12px; border-radius: var(--dsw-radius-md, 10px); border: 0.5px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.1)); background: var(--dsw-alias-settings-card-fill, rgba(255,255,255,0.03)); color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.78)); font-size: 12px; line-height: 18px; display: flex; flex-direction: column; gap: 6px; text-align: left; }',
  '.dgv-divider-panel-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.56)); }',
  '.dgv-divider-panel-kv { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }',
  '.dgv-divider-panel-section { display: flex; flex-direction: column; gap: 2px; }',
  '.dgv-divider-panel-heading { font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); }',
  '.dgv-divider-panel-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--dsw-alias-label-primary, #f3f4f6); }',
  '[data-goal-verifier-handoff] .dgv-divider-panel-text { max-height: min(40vh, 360px); overflow-y: auto; user-select: text; }',
  '.dgv-divider-panel-note { margin: 0; color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.72)); }',
  /* Official Session Panel section: goal duration, rounds and per-round metrics. */
  '.dgv-goal-panel { display: flex; flex-direction: column; gap: 8px; min-width: 0; padding: 0 6px 2px; color: var(--dsw-alias-label-primary, #f3f4f6); }',
  '.dgv-goal-panel-summary { display: flex; flex-direction: column; min-width: 0; }',
  '.dgv-goal-panel-row { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; min-width: 0; min-height: 28px; padding: 4px 0; box-sizing: border-box; }',
  '.dgv-goal-panel-row + .dgv-goal-panel-row { border-top: 0.5px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.1)); }',
  '.dgv-goal-panel-label { flex: none; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); }',
  '.dgv-goal-panel-value { min-width: 0; font-size: 13px; line-height: 20px; font-weight: 500; color: var(--dsw-alias-label-primary, #f3f4f6); font-variant-numeric: tabular-nums; text-align: right; overflow-wrap: anywhere; }',
  '.dgv-goal-panel-limit { font-weight: 400; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); }',
  '.dgv-goal-panel-chart { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding-top: 8px; border-top: 0.5px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.1)); }',
  '.dgv-goal-panel-chart-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; }',
  '.dgv-goal-metrics { display: flex; padding: 2px; gap: 2px; background: var(--dsw-alias-settings-card-fill, rgba(128,128,128,0.1)); border-radius: 8px; }',
  '.dgv-goal-metrics button { font: inherit; font-size: 12px; line-height: 18px; padding: 4px 7px; cursor: pointer; border: 0; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); }',
  '.dgv-goal-metrics button[aria-pressed=true] { background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.15)); box-shadow: 0 1px 3px rgba(0,0,0,0.12); color: var(--dsw-alias-label-primary); font-weight: 600; }',
  '.dgv-goal-metrics button:focus-visible { outline: 2px solid currentColor; }',
  '.dgv-goal-panel-chart-max { flex: none; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); font-variant-numeric: tabular-nums; }',
  '.dgv-goal-chart-svg { display: block; width: 100%; height: auto; overflow: visible; color: var(--dsw-alias-brand-primary, #4d6bfe); }',
  '.dgv-goal-chart-grid { stroke: var(--dsw-alias-border-l1, rgba(255,255,255,0.1)); stroke-width: 0.75; }',
  '.dgv-goal-chart-grid-mid { stroke-dasharray: 2 3; }',
  '.dgv-goal-chart-axis-label { fill: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); font-size: 10px; font-variant-numeric: tabular-nums; user-select: none; }',
  '.dgv-goal-chart-area { fill: currentColor; opacity: 0.08; }',
  '.dgv-goal-chart-line { fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }',
  '.dgv-goal-chart-dot { fill: var(--dsw-alias-bg-layer-1, #ffffff); stroke: currentColor; stroke-width: 1.5; }',
  '.dgv-goal-chart-dot-latest { fill: currentColor; stroke: none; }',
  '.dgv-goal-chart-empty { display: flex; align-items: center; justify-content: center; min-height: 72px; margin: 0; box-sizing: border-box; padding: 8px; border: 0.5px dashed var(--dsw-alias-border-l1, rgba(255,255,255,0.12)); border-radius: var(--dsw-radius-sm, 6px); font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary, rgba(255,255,255,0.58)); }',
].join('\n')

let styleRefCount = 0
function acquireStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  styleRefCount += 1
  if (document.getElementById(STYLE_TAG_ID) === null) {
    const el = document.createElement('style')
    el.id = STYLE_TAG_ID
    el.textContent = STYLE_CSS
    document.head.appendChild(el)
  }
  return () => {
    styleRefCount = Math.max(0, styleRefCount - 1)
    if (styleRefCount === 0) {
      document.getElementById(STYLE_TAG_ID)?.remove()
    }
  }
}

/** Encode one provider/model pair into a stable select option value. */
export function encodeModelKey(provider: string, model: string): string {
  return JSON.stringify([provider, model])
}

/** Decode an option value back into provider/model, or null for follow-session. */
export function decodeModelKey(key: string): { readonly provider: string; readonly model: string } | null {
  if (!key) return null
  try {
    const parsed: unknown = JSON.parse(key)
    if (Array.isArray(parsed) && parsed.length === 2
      && typeof parsed[0] === 'string' && typeof parsed[1] === 'string'
      && parsed[0].length > 0 && parsed[1].length > 0) {
      return { provider: parsed[0], model: parsed[1] }
    }
  } catch {
    // Ignore malformed key.
  }
  return null
}

/** Whether a custom provider/model route exists in the currently advertised catalog. */
export function isModelInCatalog(
  providers: readonly VerifierCatalogProvider[],
  provider: string,
  model: string,
): boolean {
  if (!provider || !model) return false
  const found = providers.find(p => p.id === provider)
  if (found === undefined) return false
  return found.models.some(m => m.id === model)
}

/** Kind badge text for one waiting wakeup source. */
export function kindLabelFor(item: WakeupItem, labels: Labels): string {
  if (item.kind === 'subagent') return labels.kindSubagent
  if (item.kind === 'schedule') return labels.kindSchedule
  if (item.jobKind === 'workflow') return labels.kindJobWorkflow
  if (item.jobKind === 'terminal') return labels.kindJobTerminal
  if (item.jobKind === 'bash' || item.jobKind === 'pwsh') return labels.kindJobBash
  return labels.kindJobOther
}

/** Secondary metadata text for one waiting wakeup source. */
export function metaLineFor(item: WakeupItem, labels: Labels): string {
  if (item.kind === 'schedule') {
    const when = item.scheduledAtLocal || item.scheduledAt || item.detail || ''
    return when ? `${labels.nextTrigger}${when}` : labels.statusActive
  }
  const statusText = item.status === 'stopping' ? labels.statusStopping : labels.statusRunning
  if (item.kind === 'subagent') {
    return item.detail ? `${item.detail} · ${statusText}` : statusText
  }
  return item.id ? `${item.id} · ${statusText}` : statusText
}

/**
 * Locate the GoalBar view-mode row and its right-aligned action container within
 * the same dock stack as our anchor element. Returns null while hidden or editing.
 */
export function findGoalBarActionInsertionPoint(anchor: HTMLElement | null): { bar: HTMLElement; actions: HTMLElement } | null {
  if (anchor === null) return null
  let container: HTMLElement | null = anchor.parentElement
  let goalBarRoot: HTMLElement | null = null
  for (let depth = 0; depth < 4 && container !== null; depth += 1) {
    goalBarRoot = container.querySelector<HTMLElement>('[data-goal-bar]')
    if (goalBarRoot !== null) break
    container = container.parentElement
  }
  if (goalBarRoot === null) return null
  // Never inject while inline edit mode is active.
  if (goalBarRoot.querySelector('textarea, input, [contenteditable="true"]') !== null) return null
  const bar = goalBarRoot.firstElementChild as HTMLElement | null
  if (bar === null) return null
  const actions = bar.lastElementChild as HTMLElement | null
  if (actions === null || actions.tagName !== 'DIV') return null
  // GoalBar view mode has the right-aligned actions div containing icon buttons.
  if (actions.querySelectorAll('button').length < 2) return null
  return { bar, actions }
}

/** Compute viewport-clamped fixed coordinates and max-height for the hover popover. */
function computePopoverPosition(rect: DOMRect): React.CSSProperties {
  const width = Math.min(380, window.innerWidth - 24)
  const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12))
  const spaceAbove = Math.max(0, rect.top - 16)
  const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - 16)
  const openAbove = spaceAbove >= 160 || spaceAbove >= spaceBelow
  if (openAbove) {
    return {
      left: `${Math.round(left)}px`,
      bottom: `${Math.round(window.innerHeight - rect.top + 8)}px`,
      maxHeight: `${Math.round(Math.min(320, Math.max(96, spaceAbove)))}px`,
    }
  }
  return {
    left: `${Math.round(left)}px`,
    top: `${Math.round(rect.bottom + 8)}px`,
    maxHeight: `${Math.round(Math.min(320, Math.max(96, spaceBelow)))}px`,
  }
}

export function WaitStatusBadge({
  snapshot,
  labels,
}: {
  readonly snapshot: GoalVerifierStatusSnapshot
  readonly labels: Labels
}) {
  const badgeRef = useRef<HTMLSpanElement | null>(null)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [open, setOpen] = useState(false)
  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties>({})

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const openPopover = useCallback(() => {
    clearCloseTimer()
    const el = badgeRef.current
    if (el !== null) {
      setPopoverStyle(computePopoverPosition(el.getBoundingClientRect()))
    }
    setOpen(true)
  }, [clearCloseTimer])

  const scheduleClose = useCallback(() => {
    clearCloseTimer()
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null
      setOpen(false)
    }, 120)
  }, [clearCloseTimer])

  useEffect(() => () => clearCloseTimer(), [clearCloseTimer])

  const isWaiting = snapshot.phase === 'waiting' && snapshot.items.length > 0
  const isVerifying = snapshot.phase === 'verifying'
  if (!snapshot.goalActive || (!isWaiting && !isVerifying)) return null

  const badgeLabel = isWaiting ? labels.waitingBadge : labels.verifyingBadge

  const popover = open && typeof document !== 'undefined'
    ? createPortal(
        <div
          className="dgv-popover"
          role="tooltip"
          data-goal-verifier-popover
          style={popoverStyle}
          onMouseEnter={openPopover}
          onMouseLeave={scheduleClose}
        >
          {isWaiting ? (
            <>
              <div className="dgv-popover-title">{labels.popoverTitle(snapshot.items.length)}</div>
              <ul className="dgv-list">
                {snapshot.items.map((item) => (
                  <li key={`${item.kind}:${item.id}`} className="dgv-item">
                    <div className="dgv-item-head">
                      <span className="dgv-tag">{kindLabelFor(item, labels)}</span>
                      <span className="dgv-item-title" title={item.title}>{item.title}</span>
                    </div>
                    <div className="dgv-item-meta">{metaLineFor(item, labels)}</div>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <div className="dgv-popover-title">{labels.verifyingTitle}</div>
              <div className="dgv-popover-body">{labels.verifyingBody}</div>
            </>
          )}
        </div>,
        document.body,
      )
    : null

  return (
    <>
      <span
        ref={badgeRef}
        className="dgv-badge"
        tabIndex={0}
        data-goal-verifier-badge={snapshot.phase}
        aria-label={badgeLabel}
        onMouseEnter={openPopover}
        onMouseLeave={scheduleClose}
        onFocus={openPopover}
        onBlur={scheduleClose}
      >
        <span className={isVerifying ? 'dgv-dot dgv-dot-verifying' : 'dgv-dot'} aria-hidden="true" />
        <span>{badgeLabel}</span>
      </span>
      {popover}
    </>
  )
}

interface SessionStatusEntry {
  snapshot: GoalVerifierStatusSnapshot | null
  receivedSse: boolean
  listeners: Set<() => void>
  source: EventSource | null
  abort: AbortController | null
  refCount: number
}

const sessionStatusRegistry = new Map<string, SessionStatusEntry>()
const EMPTY_VERIFICATIONS: readonly GoalVerificationRecord[] = []

function notifySessionEntry(entry: SessionStatusEntry): void {
  for (const listener of [...entry.listeners]) {
    try { listener() } catch { /* ignore subscriber error */ }
  }
}

function getSessionStatusSnapshot(sessionId: string | undefined): GoalVerifierStatusSnapshot | null {
  if (!sessionId) return null
  return sessionStatusRegistry.get(sessionId)?.snapshot ?? null
}

/**
 * Reference-counted per-session SSE/status subscription shared by GoalBar and
 * every TurnTailNodeView divider in the same session (one EventSource per session).
 */
function subscribeSessionStatus(sessionId: string, listener: () => void): () => void {
  let entry = sessionStatusRegistry.get(sessionId)
  if (entry === undefined) {
    const abort = typeof AbortController !== 'undefined' ? new AbortController() : null
    entry = {
      snapshot: null,
      receivedSse: false,
      listeners: new Set(),
      source: null,
      abort,
      refCount: 0,
    }
    sessionStatusRegistry.set(sessionId, entry)

    const statusUrl = resolveApiUrl(`/api/goal-verifier/status?session=${encodeURIComponent(sessionId)}`)
    const eventsUrl = resolveApiUrl(`/api/goal-verifier/events?session=${encodeURIComponent(sessionId)}`)

    if (typeof fetch === 'function') {
      fetch(statusUrl, abort ? { signal: abort.signal } : undefined)
        .then(res => (res.ok ? res.json() : null))
        .then((data: GoalVerifierStatusSnapshot | null) => {
          if (data === null || entry === undefined || entry.refCount === 0 || entry.receivedSse) return
          entry.snapshot = data
          notifySessionEntry(entry)
        })
        .catch(() => {})
    }

    if (typeof EventSource !== 'undefined') {
      const source = new EventSource(eventsUrl)
      entry.source = source
      source.onmessage = (event) => {
        if (entry === undefined || entry.refCount === 0) return
        try {
          const parsed = JSON.parse(event.data) as GoalVerifierStatusSnapshot
          entry.receivedSse = true
          entry.snapshot = parsed
          notifySessionEntry(entry)
        } catch {
          // Ignore malformed keepalive frames.
        }
      }
    }
  }

  entry.refCount += 1
  entry.listeners.add(listener)

  let released = false
  return () => {
    if (released) return
    released = true
    const current = sessionStatusRegistry.get(sessionId)
    if (current === undefined) return
    current.listeners.delete(listener)
    current.refCount = Math.max(0, current.refCount - 1)
    if (current.refCount === 0) {
      current.abort?.abort()
      current.source?.close()
      sessionStatusRegistry.delete(sessionId)
    }
  }
}

function useSessionStatus(sessionId: string | undefined): GoalVerifierStatusSnapshot | null {
  const [snapshot, setSnapshot] = useState<GoalVerifierStatusSnapshot | null>(() => getSessionStatusSnapshot(sessionId))
  useEffect(() => {
    if (!sessionId) {
      setSnapshot(null)
      return
    }
    setSnapshot(getSessionStatusSnapshot(sessionId))
    return subscribeSessionStatus(sessionId, () => {
      setSnapshot(getSessionStatusSnapshot(sessionId))
    })
  }, [sessionId])
  return snapshot
}

function sameTurnVerifications(
  left: readonly GoalVerificationRecord[],
  right: readonly GoalVerificationRecord[],
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]
    const b = right[i]
    if (a === undefined || b === undefined) return false
    if (a.id !== b.id
      || a.outcome !== b.outcome
      || a.iteration !== b.iteration
      || a.retryCount !== b.retryCount
      || a.turn !== b.turn
      || a.provider !== b.provider
      || a.model !== b.model
      || a.reasoningEffort !== b.reasoningEffort
      || a.reason !== b.reason
      || a.compacting !== b.compacting
      || JSON.stringify(a.compactions) !== JSON.stringify(b.compactions)
      || a.handoffRows?.trigger !== b.handoffRows?.trigger
      || a.handoffRows?.checkpoint !== b.handoffRows?.checkpoint
      || a.completionCheckpoint !== b.completionCheckpoint
      || a.continuationPrompt !== b.continuationPrompt
      || a.nextAction !== b.nextAction
      || a.startedAt !== b.startedAt
      || a.finishedAt !== b.finishedAt) {
      return false
    }
  }
  return true
}

function selectTurnVerifications(
  snapshot: GoalVerifierStatusSnapshot | null,
  turnNumber: number | undefined,
): readonly GoalVerificationRecord[] {
  if (snapshot === null || turnNumber === undefined || turnNumber <= 0) return EMPTY_VERIFICATIONS
  const list: readonly GoalVerificationRecord[] = snapshot.verifications
  if (!Array.isArray(list) || list.length === 0) return EMPTY_VERIFICATIONS
  const matched = list.filter((record: GoalVerificationRecord) => record.turn === turnNumber || record.compactions?.some(item => item.turn === turnNumber))
  return matched.length === 0 ? EMPTY_VERIFICATIONS : matched
}

function useTurnVerifications(
  sessionId: string | undefined,
  turnNumber: number | undefined,
): readonly GoalVerificationRecord[] {
  const [records, setRecords] = useState<readonly GoalVerificationRecord[]>(() =>
    selectTurnVerifications(getSessionStatusSnapshot(sessionId), turnNumber),
  )
  const latestRef = useRef(records)
  latestRef.current = records

  useEffect(() => {
    if (!sessionId || turnNumber === undefined || turnNumber <= 0) {
      if (latestRef.current.length > 0) setRecords(EMPTY_VERIFICATIONS)
      return
    }
    const sync = () => {
      const next = selectTurnVerifications(getSessionStatusSnapshot(sessionId), turnNumber)
      if (!sameTurnVerifications(latestRef.current, next)) {
        setRecords(next)
      }
    }
    sync()
    return subscribeSessionStatus(sessionId, sync)
  }, [sessionId, turnNumber])

  return records
}

/** Localized status caption for one verification divider outcome. */
export function outcomeLabelFor(outcome: GoalVerificationOutcome, labels: Labels): string {
  switch (outcome) {
    case 'running': return labels.verifyChecking
    case 'complete': return labels.verifyComplete
    case 'incomplete': return labels.verifyIncomplete
    case 'blocked': return labels.verifyBlocked
    case 'cancelled': return labels.verifyCancelled
    case 'failed': return labels.verifyFailed
  }
}

/** Format resolved verifier route as "provider / model" (with optional effort suffix). */
export function formatVerificationRoute(record: Pick<GoalVerificationRecord, 'provider' | 'model' | 'reasoningEffort'>): string {
  const base = record.provider && record.model
    ? `${record.provider} / ${record.model}`
    : record.model || record.provider || ''
  if (!base) return ''
  return record.reasoningEffort ? `${base} (${record.reasoningEffort})` : base
}

/** Format settled verification elapsed duration cleanly (e.g. "3.4s", "1m 12s"). */
export function formatVerificationDuration(startedAt: number, finishedAt: number | undefined): string {
  if (finishedAt === undefined || finishedAt < startedAt) return ''
  const ms = finishedAt - startedAt
  if (ms < 100) return '<0.1s'
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const totalSeconds = Math.round(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
}

/** Normalized goal facts consumed by the Session Panel section. */
export interface GoalPanelGoal {
  readonly id: string
  readonly phase: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly roundsStarted: number
  readonly maxGoalRounds: number
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/** Validate the goal projection before showing durable counts in the panel. */
export function normalizeGoalProjection(projection: GoalProjectionValue | null | undefined): GoalPanelGoal | null {
  const raw = projection?.goal
  if (raw === undefined || raw === null) return null
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null
  const createdAt = finiteNumber(projection?.createdAt)
  const roundsStarted = nonNegativeInteger(projection?.roundsStarted)
  const maxGoalRounds = positiveInteger(raw.maxGoalRounds)
  if (createdAt === undefined || roundsStarted === undefined || maxGoalRounds === undefined) return null
  const rawUpdatedAt = finiteNumber(projection?.updatedAt)
  const updatedAt = rawUpdatedAt !== undefined && rawUpdatedAt >= createdAt ? rawUpdatedAt : createdAt
  return {
    id: raw.id,
    phase: typeof raw.phase === 'string' ? raw.phase : 'active',
    createdAt,
    updatedAt,
    roundsStarted,
    maxGoalRounds,
  }
}

/** Human-readable elapsed time for the goal card (e.g. "<1s", "42s", "2m 7s", "1h 3m"). */
export function formatGoalDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0s'
  const totalSeconds = Math.floor(ms / 1000)
  if (totalSeconds < 1) return '<1s'
  if (totalSeconds < 60) return `${totalSeconds}s`
  const totalMinutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (totalMinutes < 60) return seconds === 0 ? `${totalMinutes}m` : `${totalMinutes}m ${seconds}s`
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`
}

/** Completed goals stop at their completion timestamp; every other phase follows the live clock. */
export function goalDurationMs(goal: GoalPanelGoal, now: number): number {
  const end = goal.phase === 'complete' ? goal.updatedAt : Math.max(goal.createdAt, Number.isFinite(now) ? now : goal.createdAt)
  return Math.max(0, end - goal.createdAt)
}

const EMPTY_GOAL_ROUNDS: readonly GoalRoundRequestPoint[] = []

function normalizeGoalRounds(rounds: readonly GoalRoundRequestPoint[] | undefined): readonly GoalRoundRequestPoint[] {
  if (!Array.isArray(rounds) || rounds.length === 0) return EMPTY_GOAL_ROUNDS
  let changed = false
  const valid: GoalRoundRequestPoint[] = []
  for (const point of rounds) {
    const round = positiveInteger(point?.round)
    const requests = nonNegativeInteger(point?.requests)
    if (round === undefined || requests === undefined) { changed = true; continue }
    if (round !== point.round || requests !== point.requests) changed = true
    valid.push({ ...point, round, requests })
  }
  if (!changed) return rounds
  return valid.sort((a, b) => a.round - b.round)
}

/** One plotted metric in the chart viewBox. */
export interface GoalChartPoint {
  readonly round: number
  readonly value: number
  readonly x: number
  readonly y: number
}

/** Precomputed SVG geometry for the per-round chart. */
export interface GoalChartGeometry {
  readonly width: number
  readonly height: number
  readonly left: number
  readonly right: number
  readonly baseline: number
  readonly points: readonly GoalChartPoint[]
  readonly linePath: string
  readonly areaPath: string
  readonly yTicks: readonly { readonly value: number; readonly y: number; readonly mid: boolean }[]
  readonly xTicks: readonly { readonly round: number; readonly x: number }[]
  readonly maxValue: number
}

/** Build the chart path, points, ticks and baseline for the current round counts. */
export function buildGoalChart(
  rounds: readonly GoalRoundRequestPoint[],
  metric: 'requests' | 'time',
  now: number,
  width = 280,
  height = 116,
): GoalChartGeometry {
  const points = normalizeGoalRounds(rounds).flatMap(point => {
    if (metric === 'requests') return [{ round: point.round, value: point.requests }]
    if (point.startedAt === undefined) return []
    return [{ round: point.round, value: Math.max(0, (point.endedAt ?? now) - point.startedAt) }]
  })
  const left = metric === 'time' ? 58 : 30
  const right = 10
  const top = 10
  const bottom = 22
  const plotWidth = Math.max(1, width - left - right)
  const plotHeight = Math.max(1, height - top - bottom)
  const baseline = top + plotHeight
  const maxValue = points.length === 0 ? 0 : Math.max(...points.map(point => point.value))
  const scaleMax = Math.max(1, maxValue)
  const plotted: GoalChartPoint[] = points.map((point, index) => ({
    round: point.round,
    value: point.value,
    x: points.length === 1 ? left + plotWidth / 2 : left + (plotWidth * index) / (points.length - 1),
    y: baseline - (point.value / scaleMax) * plotHeight,
  }))
  const linePath = plotted.map((point, index) =>
    `${index === 0 ? 'M' : 'L'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`,
  ).join(' ')
  const first = plotted[0]
  const last = plotted[plotted.length - 1]
  const areaPath = plotted.length > 1 && first !== undefined && last !== undefined
    ? `${linePath} L${last.x.toFixed(1)} ${baseline.toFixed(1)} L${first.x.toFixed(1)} ${baseline.toFixed(1)} Z`
    : ''
  const yTicks: { readonly value: number; readonly y: number; readonly mid: boolean }[] = []
  if (maxValue === 0) {
    yTicks.push({ value: 0, y: baseline, mid: false })
  } else {
    yTicks.push({ value: maxValue, y: top, mid: false })
    const mid = Math.ceil(maxValue / 2)
    if (mid > 0 && mid < maxValue && (metric === 'requests' || mid >= 1000)) {
      yTicks.push({ value: mid, y: baseline - (mid / scaleMax) * plotHeight, mid: true })
    }
    yTicks.push({ value: 0, y: baseline, mid: false })
  }
  const tickIndexes = new Set<number>()
  if (plotted.length <= 6) {
    for (let index = 0; index < plotted.length; index += 1) tickIndexes.add(index)
  } else {
    for (let step = 0; step < 5; step += 1) {
      tickIndexes.add(Math.round((step * (plotted.length - 1)) / 4))
    }
    tickIndexes.add(0)
    tickIndexes.add(plotted.length - 1)
  }
  const xTicks = [...tickIndexes].sort((a, b) => a - b).flatMap((index) => {
    const point = plotted[index]
    return point === undefined ? [] : [{ round: point.round, x: point.x }]
  })
  return { width, height, left, right, baseline, points: plotted, linePath, areaPath, yTicks, xTicks, maxValue }
}

function GoalRoundChart({ geometry, labels, time }: {
  readonly geometry: GoalChartGeometry
  readonly labels: Labels
  readonly time: boolean
}) {
  const describe = (point: GoalChartPoint) => time
    ? labels.panelTimePoint(point.round, formatGoalDuration(point.value))
    : labels.panelChartPoint(point.round, point.value)
  const pointCount = geometry.points.length
  if (pointCount === 0) return <p className="dgv-goal-chart-empty">{labels.panelChartEmpty}</p>
  const lastIndex = pointCount - 1
  return (
    <svg
      className="dgv-goal-chart-svg"
      viewBox={`0 0 ${geometry.width} ${geometry.height}`}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={time ? geometry.points.map(describe).join(', ') : labels.panelChartAria(pointCount, geometry.maxValue)}
      data-goal-verifier-chart
    >
      {geometry.yTicks.map((tick) => (
        <g key={`y:${tick.value}:${tick.mid ? 'm' : 'e'}`}>
          <line
            className={tick.mid ? 'dgv-goal-chart-grid dgv-goal-chart-grid-mid' : 'dgv-goal-chart-grid'}
            x1={geometry.left}
            x2={geometry.width - geometry.right}
            y1={tick.y}
            y2={tick.y}
          />
          <text className="dgv-goal-chart-axis-label" x={geometry.left - 5} y={tick.y} textAnchor="end" dominantBaseline="middle">
            {time ? tick.value === 0 ? '0s' : formatGoalDuration(tick.value) : tick.value}
          </text>
        </g>
      ))}
      {geometry.areaPath !== '' ? <path className="dgv-goal-chart-area" d={geometry.areaPath} /> : null}
      {pointCount === 1 && geometry.points[0] ? (
        <rect x={geometry.points[0].x - 12} y={geometry.points[0].y} width={24}
          height={geometry.baseline - geometry.points[0].y} rx={4} fill="currentColor" opacity={0.3}>
          <title>{describe(geometry.points[0])}</title>
        </rect>
      ) : <path className="dgv-goal-chart-line" d={geometry.linePath} />}
      {geometry.points.map((point, index) => (
        <circle
          key={`${point.round}:${index}`}
          className={index === lastIndex ? 'dgv-goal-chart-dot dgv-goal-chart-dot-latest' : 'dgv-goal-chart-dot'}
          cx={point.x}
          cy={point.y}
          r={index === lastIndex ? 2.8 : 2}
        >
          <title>{describe(point)}</title>
        </circle>
      ))}
      {geometry.xTicks.map((tick, index) => (
        <text
          key={`x:${tick.round}:${index}`}
          className="dgv-goal-chart-axis-label"
          x={tick.x}
          y={geometry.height - 4}
          textAnchor="middle"
        >
          {tick.round}
        </text>
      ))}
    </svg>
  )
}

/** Pure presentational goal-status section body for the official Session Panel. */
export function GoalStatusPanelView({
  labels,
  goal,
  rounds,
  initialWork,
  now,
}: {
  readonly labels: Labels
  readonly goal: GoalPanelGoal
  readonly initialWork?: boolean
  readonly rounds: readonly GoalRoundRequestPoint[]
  readonly now: number
}) {
  // The panel can outlive every divider and dock badge, or mount without either.
  React.useLayoutEffect(acquireStyles, [])
  const [metric, setMetric] = useState<'requests' | 'time'>('requests')
  const time = metric === 'time'
  const geometry = buildGoalChart(rounds, metric, now)
  const duration = formatGoalDuration(goalDurationMs(goal, now))
  return (
    <div className="dgv-goal-panel" data-goal-verifier-panel data-goal-phase={goal.phase}>
      <div className="dgv-goal-panel-summary">
        <div className="dgv-goal-panel-row" data-goal-verifier-metric="duration">
          <span className="dgv-goal-panel-label">{labels.panelDurationLabel}</span>
          <span className="dgv-goal-panel-value" title={labels.panelDurationHint}>{duration}</span>
        </div>
        <div className="dgv-goal-panel-row" data-goal-verifier-metric="rounds">
          <span className="dgv-goal-panel-label">{initialWork ? labels.panelAutoRounds : labels.panelRoundsLabel}</span>
          <span className="dgv-goal-panel-value">
            {goal.roundsStarted}
            <span className="dgv-goal-panel-limit">{` / ${goal.maxGoalRounds}`}</span>
          </span>
        </div>
      </div>
      <div className="dgv-goal-panel-chart">
        <div className="dgv-goal-panel-chart-head">
          <div className="dgv-goal-metrics" role="group" aria-label={labels.panelTitle}>
            <button type="button" aria-pressed={!time} onClick={() => setMetric('requests')}>{labels.panelChartTitle}</button>
            <button type="button" aria-pressed={time} onClick={() => setMetric('time')}>{labels.panelTimeTitle}</button>
          </div>
          {geometry.points.length > 0 && (
            <span className="dgv-goal-panel-chart-max">
              {time ? labels.panelTimeMax(formatGoalDuration(geometry.maxValue)) : labels.panelChartMax(geometry.maxValue)}
            </span>
          )}
        </div>
        <GoalRoundChart geometry={geometry} labels={labels} time={time} />
      </div>
    </div>
  )
}

interface SessionPanelSectionSlotProps extends DockSlotProps {
  readonly presentation?: 'docked' | 'overlay'
  readonly dismissOverlay?: () => void
}

/** Session Panel section: live goal duration, round count, and per-round metrics. */
export function GoalStatusPanelSection({ useProjection }: SessionPanelSectionSlotProps) {
  const labels = useActiveLabels()
  const goalProjection = useProjection ? useProjection<GoalProjectionValue>('goal') : undefined
  const requestsProjection = useProjection ? useProjection<GoalRoundRequestsProjection>('goalRoundRequests') : undefined
  // Match the native GoalBar. Completion leaves the goal in the session
  // projection, while a clear may reach the two projections separately.
  const goal = goalProjection?.goal?.phase === 'complete' || requestsProjection?.goalId === null
    ? null
    : normalizeGoalProjection(goalProjection)
  const [now, setNow] = useState(() => Date.now())
  const goalId = goal?.id
  useEffect(() => {
    if (goalId === undefined) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [goalId])
  if (goal === null) return null
  const rounds = requestsProjection?.goalId === goal.id ? requestsProjection.rounds : EMPTY_GOAL_ROUNDS
  return <GoalStatusPanelView labels={labels} goal={goal} rounds={rounds} now={now}
    initialWork={requestsProjection?.goalId === goal.id && requestsProjection.initialWork} />
}

function GoalMarkerIcon() {
  return (
    <svg
      className="dgv-divider-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 13V2l8 4-8 4" />
      <path d="M20.561 10.222a9 9 0 1 1-12.55-5.29" />
      <path d="M8.002 9.997a5 5 0 1 0 8.9 2.02" />
    </svg>
  )
}

function ChevronIcon({ open }: { readonly open: boolean }) {
  return (
    <svg
      className={open ? 'dgv-divider-chevron dgv-divider-chevron-open' : 'dgv-divider-chevron'}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m9 18 6-6-6-6" />
    </svg>
  )
}

/**
 * Pure ZCode-style centered hairline divider for one post-turn goal verification
 * record, with shimmer text while running and click-to-expand details.
 */
export function GoalVerificationDividerItem({
  record,
  labels,
  defaultExpanded = false,
}: {
  readonly record: GoalVerificationRecord
  readonly labels: Labels
  readonly defaultExpanded?: boolean
}) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const running = record.outcome === 'running'
  const iterationText = labels.verifyIteration(record.iteration)
  const statusText = outcomeLabelFor(record.outcome, labels) + (record.retryCount ? labels.verifyRetry(record.retryCount) : '')
  const routeText = formatVerificationRoute(record)
  const durationText = formatVerificationDuration(record.startedAt, record.finishedAt)
  const hasDetails = running || Boolean(record.reason || record.continuationPrompt || record.nextAction || routeText || durationText)

  const inner = (
    <>
      <span className="dgv-divider-line" aria-hidden="true" />
      <span className="dgv-divider-caption">
        {running ? null : <GoalMarkerIcon />}
        <span className={running ? 'dgv-divider-label-running' : 'dgv-divider-label-static'}>
          <span>{iterationText}</span>
          <span aria-hidden="true"> · </span>
          <span>{statusText}</span>
        </span>
        {hasDetails ? <ChevronIcon open={expanded} /> : null}
      </span>
      <span className="dgv-divider-line" aria-hidden="true" />
    </>
  )

  return (
    <div
      className="dgv-divider-item"
      data-goal-verifier-divider={record.id}
      data-goal-verifier-outcome={record.outcome}
      data-goal-verifier-iteration={record.iteration}
    >
      {hasDetails ? (
        <button
          type="button"
          className="dgv-divider-row dgv-divider-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded(prev => !prev)}
        >
          {inner}
        </button>
      ) : (
        <div
          className="dgv-divider-row"
          role="separator"
          aria-label={`${iterationText} · ${statusText}`}
        >
          {inner}
        </div>
      )}

      {expanded && hasDetails ? (
        <div className="dgv-divider-panel" data-goal-verifier-divider-panel>
          {routeText || durationText ? (
            <div className="dgv-divider-panel-meta">
              {routeText ? (
                <span className="dgv-divider-panel-kv">
                  <span>{labels.verifyModelLabel}:</span>
                  <span>{routeText}</span>
                </span>
              ) : null}
              {durationText ? (
                <span className="dgv-divider-panel-kv">
                  <span>{labels.verifyDurationLabel}:</span>
                  <span>{durationText}</span>
                </span>
              ) : null}
            </div>
          ) : null}

          {running ? (
            <p className="dgv-divider-panel-note">{labels.verifyRunningDetail}</p>
          ) : null}

          {record.reason ? (
            <div className="dgv-divider-panel-section">
              <span className="dgv-divider-panel-heading">{labels.verifyReasonLabel}</span>
              <p className="dgv-divider-panel-text">{record.reason}</p>
            </div>
          ) : null}

          {record.outcome === 'incomplete' && record.continuationPrompt && !record.handoffRows ? (
            <div className="dgv-divider-panel-section" data-goal-verifier-handoff>
              <span className="dgv-divider-panel-heading">{labels.verifyHandoffLabel}</span>
              <p className="dgv-divider-panel-text">{record.continuationPrompt}</p>
            </div>
          ) : record.outcome === 'incomplete' && record.nextAction ? (
            <div className="dgv-divider-panel-section">
              <span className="dgv-divider-panel-heading">{labels.verifyNextActionLabel}</span>
              <p className="dgv-divider-panel-text">{record.nextAction}</p>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

interface SummarySidebar {
  openContent(kind: string, props: { summaryMarkdown: string }, options: { key: string }): void
}

/** Use DSH's own progress and completed rows. The private summary has no
 * session event, so load it on click using its actual review and turn. */
function NativeSummary({ ctx, sessionId, t, turn, record }: {
  ctx: ClientContext; sessionId: string; t: ChatNodeProps['t']; turn: number; record: GoalVerificationRecord
}) {
  const Native = ctx.slots.entries?.('conversation.chat.node')
    .find(entry => entry.options.key === 'compaction' && !entry.options.priority)?.component
  const sidebar = ctx.get?.('sidebarRight') as SummarySidebar | undefined
  const openCompaction = useCallback(async (_seq: number, signal: AbortSignal) => {
    if (!sidebar) return null
    const query = new URLSearchParams({ session: sessionId, record: record.id, turn: String(turn) })
    const response = await fetch(resolveApiUrl('/api/goal-verifier/summary?' + query), { signal })
    if (!response.ok) return t('message.compaction.readFailed')
    const { text } = await response.json()
    if (typeof text !== 'string' || !text) return t('message.compaction.notFound')
    if (!signal.aborted) sidebar.openContent('compaction-summary', { summaryMarkdown: text }, {
      key: JSON.stringify(['goal-summary', sessionId, record.id, turn]),
    })
    return null
  }, [sidebar, sessionId, record.id, turn, t])
  if (!Native) return null
  const summary = record.compactions?.find(item => item.turn === turn)
  // Negative local keys cannot collide with real event sequences.
  const data = summary ? {
    kind: 'compaction', seq: -turn, summaryEventSeq: -turn,
    shadowedItemCount: summary.items ?? null, shadowedTokenCount: summary.tokens ?? null,
  } : { kind: 'compaction-progress', seq: -turn, status: 'running' }
  return <div data-goal-compaction data-goal-input-tokens={summary?.inputTokens}
    data-goal-output-tokens={summary?.outputTokens}>
    <Native {...{ sessionId, node: { data }, t, openCompaction, useCompactionPreview: () => Boolean(sidebar) }} />
  </div>
}

// commitHandoff appends summary, checkpoint message and end atomically.
// Only relocate an existing action. The original renderer still owns forkAt.
const forkTargetChanged = 'goal-fork-target-changed'

function ForkTarget({ checkpoint }: { checkpoint: number }) {
  const ref = useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    const flow = ref.current?.closest('[data-chat-flow]')
    const notify = () => { flow?.dispatchEvent(new Event(forkTargetChanged)) }
    notify()
    return () => { queueMicrotask(notify) }
  }, [checkpoint])
  return <div ref={ref} style={{ display: 'contents' }} data-goal-fork-target={checkpoint} />
}

function PositionedFork({ node, children }: React.PropsWithChildren<Pick<ChatNodeProps, 'node'>>) {
  const marker = useRef<HTMLSpanElement>(null)
  const [target, setTarget] = useState<Element | null>(null)
  const { seq, summarySeq } = node.data
  React.useLayoutEffect(() => {
    const flow = marker.current?.closest('[data-chat-flow]')
    if (!flow || !Number.isSafeInteger(seq) || summarySeq !== seq - 2) {
      setTarget(null)
      return
    }
    const sync = () => setTarget(flow.querySelector(`[data-goal-fork-target="${seq - 1}"]`))
    sync()
    flow.addEventListener(forkTargetChanged, sync)
    return () => flow.removeEventListener(forkTargetChanged, sync)
  }, [seq, summarySeq])
  return <><span hidden ref={marker} />{target ? createPortal(children, target) : children}</>
}

/** Pure presentational wrapper rendering all verification dividers anchored to one Turn. */
export function GoalVerificationTurnList({
  turn,
  records,
  labels,
  defaultExpanded = false,
  compaction,
}: {
  readonly compaction?: React.ReactNode
  readonly turn: number
  readonly records: readonly GoalVerificationRecord[]
  readonly labels: Labels
  readonly defaultExpanded?: boolean
}) {
  if (records.length === 0) return null
  return (
    <div className="dgv-turn-dividers" data-goal-verifier-turn={turn}>
      {compaction}
      {compaction && records.map(record => {
        if (record.turn !== turn || !record.compactions?.some(item => item.turn === turn)) return null
        const checkpoint = record.outcome === 'complete' ? record.completionCheckpoint
          : record.outcome === 'incomplete' && record.continuationPrompt ? record.handoffRows?.checkpoint : undefined
        return checkpoint === undefined ? null : <ForkTarget key={record.id} checkpoint={checkpoint} />
      })}
      {records.filter(record => record.turn === turn && !record.compacting).map(record => (
        <GoalVerificationDividerItem
          key={record.id}
          record={record}
          labels={labels}
          defaultExpanded={defaultExpanded}
        />
      ))}
    </div>
  )
}

/** Session-scoped conversation.chat.turnTail entry rendering post-turn verification dividers. */
export function GoalVerifierTurnDivider({ sessionId, turn, ctx, t }: TurnTailSlotProps) {
  const turnNumber = typeof turn?.turn === 'number' && Number.isSafeInteger(turn.turn) && turn.turn > 0
    ? turn.turn
    : undefined
  const records = useTurnVerifications(sessionId, turnNumber)
  const labels = useActiveLabels()
  const hasRecords = records.length > 0

  useEffect(() => {
    if (!hasRecords) return
    return acquireStyles()
  }, [hasRecords])

  if (!hasRecords || turnNumber === undefined) return null
  const record = records.find(item => item.compactions?.some(summary => summary.turn === turnNumber))
    ?? records.find(item => item.compacting)
  return <GoalVerificationTurnList turn={turnNumber} records={records} labels={labels}
    compaction={record && sessionId && <NativeSummary ctx={ctx} sessionId={sessionId} t={t} turn={turnNumber} record={record} />} />
}

/** Session-scoped dock controller: subscribes to Host SSE and portals badge into GoalBar. */
export function GoalVerifierDockObserver({ sessionId, useProjection }: DockSlotProps) {
  const anchorRef = useRef<HTMLSpanElement | null>(null)
  const labels = useActiveLabels()
  const snapshot = useSessionStatus(sessionId)
  const [portalTarget, setPortalTarget] = useState<HTMLSpanElement | null>(null)

  const projection = useProjection ? useProjection<GoalProjectionValue>('goal') : undefined
  const projectedActive = projection?.goal?.phase === 'active'

  const shouldShow = snapshot !== null
    && snapshot.goalActive
    && (projectedActive || projection === undefined)
    && ((snapshot.phase === 'waiting' && snapshot.items.length > 0) || snapshot.phase === 'verifying')

  // Attach or detach the portal container right before GoalBar's right-aligned actions.
  useEffect(() => {
    if (!shouldShow || typeof document === 'undefined') {
      setPortalTarget(null)
      return
    }
    const releaseStyles = acquireStyles()
    const hostEl = document.createElement('span')
    hostEl.setAttribute('data-goal-verifier-slot', 'true')

    const syncPlacement = () => {
      const target = findGoalBarActionInsertionPoint(anchorRef.current)
      if (target === null) {
        if (hostEl.parentElement !== null) hostEl.remove()
        setPortalTarget(null)
        return
      }
      if (hostEl.parentElement !== target.bar || hostEl.nextSibling !== target.actions) {
        target.bar.insertBefore(hostEl, target.actions)
      }
      setPortalTarget(hostEl)
    }

    syncPlacement()
    const observeRoot = anchorRef.current?.parentElement?.parentElement ?? anchorRef.current?.parentElement ?? document.body
    const observer = typeof MutationObserver !== 'undefined'
      ? new MutationObserver(syncPlacement)
      : null
    observer?.observe(observeRoot, { childList: true, subtree: true })

    return () => {
      observer?.disconnect()
      hostEl.remove()
      setPortalTarget(null)
      releaseStyles()
    }
  }, [shouldShow])

  return (
    <>
      <span ref={anchorRef} data-goal-verifier-anchor style={{ display: 'none' }} />
      {shouldShow && portalTarget !== null && snapshot !== null
        ? createPortal(<WaitStatusBadge snapshot={snapshot} labels={labels} />, portalTarget)
        : null}
    </>
  )
}

/** Pure presentational card for Settings -> Models footer (also unit-testable in SSR). */
export function GoalVerifierModelCardView({
  labels,
  loading,
  saving,
  savedNotice,
  error,
  selection,
  providers,
  efforts,
  loadingEfforts,
  onSelectModelKey,
  onSelectEffort,
  onResetFollow,
  onRefresh,
}: {
  readonly labels: Labels
  readonly loading: boolean
  readonly saving: boolean
  readonly savedNotice: boolean
  readonly error: string
  readonly selection: VerifierModelSelection
  readonly providers: readonly VerifierCatalogProvider[]
  readonly efforts: VerifierModelEfforts | null
  readonly loadingEfforts: boolean
  readonly onSelectModelKey: (key: string) => void
  readonly onSelectEffort: (effort: string) => void
  readonly onResetFollow: () => void
  readonly onRefresh: () => void
}) {
  const isCustom = selection.mode === 'custom' && selection.provider.length > 0 && selection.model.length > 0
  const selectedKey = isCustom ? encodeModelKey(selection.provider, selection.model) : ''
  const routeAvailable = !isCustom || isModelInCatalog(providers, selection.provider, selection.model)
  const providersWithModels = providers.filter(p => p.models.length > 0)
  const failedProviders = providers.filter(p => typeof p.error === 'string' && p.error.length > 0)
  const effortOptions = efforts?.efforts ?? []
  const defaultEffortLabel = efforts?.defaultEffort
    ? (effortOptions.find(e => e.id === efforts.defaultEffort)?.name ?? efforts.defaultEffort)
    : ''
  const selectedEffortKnown = selection.reasoningEffort.length === 0
    || effortOptions.some(e => e.id === selection.reasoningEffort)
  const showEffortField = isCustom && (loadingEfforts || effortOptions.length > 0 || selection.reasoningEffort.length > 0)

  const modelSelectId = 'dgv-verifier-model-select'
  const effortSelectId = 'dgv-verifier-effort-select'

  return (
    <section
      className="dgv-settings-card"
      data-goal-verifier-model-card
      aria-busy={loading || saving}
    >
      <div className="dgv-settings-head">
        <div className="dgv-settings-identity">
          <h3 className="dgv-settings-title">{labels.modelCardTitle}</h3>
          <span className="dgv-settings-tag" data-goal-verifier-model-mode={selection.mode}>
            {isCustom ? (
              <span
                className={routeAvailable
                  ? 'dgv-settings-status-dot dgv-settings-status-dot-ok'
                  : 'dgv-settings-status-dot dgv-settings-status-dot-warn'}
                aria-hidden="true"
              />
            ) : null}
            <span>
              {!isCustom
                ? labels.modelCardTagFollow
                : routeAvailable
                  ? labels.modelCardTagCustom
                  : labels.modelCardTagUnavailable}
            </span>
          </span>
        </div>
        <div className="dgv-settings-actions">
          {isCustom ? (
            <button
              type="button"
              className="dgv-settings-btn"
              disabled={loading || saving}
              onClick={onResetFollow}
            >
              {labels.modelResetButton}
            </button>
          ) : null}
          <button
            type="button"
            className="dgv-settings-btn"
            disabled={loading || saving}
            onClick={onRefresh}
          >
            {labels.modelRefreshButton}
          </button>
        </div>
      </div>

      <p className="dgv-settings-desc">
        {isCustom ? labels.modelCardDescCustom : labels.modelCardDescFollow}
      </p>

      {loading && providers.length === 0 ? (
        <p className="dgv-settings-note" role="status">{labels.modelLoading}</p>
      ) : (
        <div className="dgv-settings-fields">
          <div className="dgv-settings-field">
            <label htmlFor={modelSelectId} className="dgv-settings-label">
              {labels.modelSelectLabel}
            </label>
            <select
              id={modelSelectId}
              className="dgv-settings-select"
              value={selectedKey}
              disabled={loading || saving}
              onChange={(event) => onSelectModelKey(event.target.value)}
            >
              <option value="">{labels.modelFollowOption}</option>
              {isCustom && !routeAvailable ? (
                <option value={selectedKey} disabled>
                  {labels.modelUnavailableOption(selection.provider, selection.model)}
                </option>
              ) : null}
              {providersWithModels.map((provider) => (
                <optgroup key={provider.id} label={provider.name}>
                  {provider.models.map((model) => {
                    const key = encodeModelKey(provider.id, model.id)
                    return (
                      <option key={key} value={key}>
                        {`${provider.name} / ${model.name || model.id}`}
                      </option>
                    )
                  })}
                </optgroup>
              ))}
            </select>
          </div>

          {showEffortField ? (
            <div className="dgv-settings-field">
              <label htmlFor={effortSelectId} className="dgv-settings-label">
                {labels.modelEffortLabel}
              </label>
              {loadingEfforts && effortOptions.length === 0 ? (
                <p className="dgv-settings-note" role="status">{labels.modelEffortLoading}</p>
              ) : (
                <select
                  id={effortSelectId}
                  className="dgv-settings-select"
                  value={selection.reasoningEffort}
                  disabled={loading || saving || loadingEfforts}
                  onChange={(event) => onSelectEffort(event.target.value)}
                >
                  <option value="">
                    {defaultEffortLabel
                      ? labels.modelEffortDefaultWith(defaultEffortLabel)
                      : labels.modelEffortDefault}
                  </option>
                  {!selectedEffortKnown ? (
                    <option value={selection.reasoningEffort} disabled>
                      {labels.modelEffortUnsupportedOption(selection.reasoningEffort)}
                    </option>
                  ) : null}
                  {effortOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.name || opt.id}
                    </option>
                  ))}
                </select>
              )}
            </div>
          ) : null}
        </div>
      )}

      {!loading && providersWithModels.length === 0 && failedProviders.length === 0 ? (
        <p className="dgv-settings-note">{labels.modelEmpty}</p>
      ) : null}

      {isCustom && !loading && !routeAvailable ? (
        <p className="dgv-settings-warn" role="status">
          {labels.modelUnavailableWarn(selection.provider, selection.model)}
        </p>
      ) : null}

      {failedProviders.length > 0 ? (
        <p className="dgv-settings-note">
          {labels.modelPartialProviders(failedProviders.map(p => p.name).join('、'))}
        </p>
      ) : null}

      {error || saving || savedNotice ? (
        <div className="dgv-settings-meta">
          {error ? (
            <div className="dgv-settings-error" role="alert">
              <span>{error}</span>
              <button type="button" className="dgv-settings-btn" onClick={onRefresh}>
                {labels.modelRetryButton}
              </button>
            </div>
          ) : saving ? (
            <p className="dgv-settings-note" role="status">{labels.modelSaving}</p>
          ) : savedNotice ? (
            <p className="dgv-settings-saved" role="status">{labels.modelSaved}</p>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

const DEFAULT_SELECTION: VerifierModelSelection = {
  mode: 'follow-session',
  provider: '',
  model: '',
  reasoningEffort: '',
  source: 'default',
}

function createGoalVerifierModelCard(remoteBus: RemoteBusLike | undefined): React.ComponentType {
  return function GoalVerifierModelCard() {
    const labels = useActiveLabels()
    const [loading, setLoading] = useState(true)
    const [saving, setSaving] = useState(false)
    const [savedNotice, setSavedNotice] = useState(false)
    const [error, setError] = useState('')
    const [selection, setSelection] = useState<VerifierModelSelection>(DEFAULT_SELECTION)
    const [providers, setProviders] = useState<readonly VerifierCatalogProvider[]>([])
    const [efforts, setEfforts] = useState<VerifierModelEfforts | null>(null)
    const [loadingEfforts, setLoadingEfforts] = useState(false)
    const [reloadTick, setReloadTick] = useState(0)

    const saveSeqRef = useRef(0)
    const confirmedSelectionRef = useRef<VerifierModelSelection>(DEFAULT_SELECTION)
    const confirmedEffortsRef = useRef<VerifierModelEfforts | null>(null)
    const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const effortAbortRef = useRef<AbortController | null>(null)
    const mountedRef = useRef(true)

    useEffect(() => {
      mountedRef.current = true
      const releaseStyles = acquireStyles()
      return () => {
        mountedRef.current = false
        if (savedTimerRef.current !== null) clearTimeout(savedTimerRef.current)
        effortAbortRef.current?.abort()
        releaseStyles()
      }
    }, [])

    // Auto-refresh catalog when providers or settings change above on the Models page.
    useEffect(() => {
      if (typeof remoteBus?.$on !== 'function') return
      const trigger = () => setReloadTick(v => v + 1)
      const offs = [
        remoteBus.$on('llm/adapters-updated', trigger),
        remoteBus.$on('llm/models-updated', trigger),
        remoteBus.$on('settings/document-updated', trigger),
      ]
      return () => { for (const off of offs) off?.() }
    }, [])

    useEffect(() => {
      const controller = new AbortController()
      setLoading(true)
      setError('')
      fetch(resolveApiUrl('/api/goal-verifier/model-config'), { signal: controller.signal })
        .then(async (res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          return (await res.json()) as VerifierModelConfigResponse
        })
        .then((data) => {
          if (controller.signal.aborted || !mountedRef.current) return
          confirmedSelectionRef.current = data.config
          confirmedEffortsRef.current = data.selectedEfforts
          setSelection(data.config)
          setProviders(data.providers)
          setEfforts(data.selectedEfforts)
          setLoading(false)
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted || !mountedRef.current) return
          const detail = err instanceof Error && err.message ? ` (${err.message})` : ''
          setError(`${labels.modelLoadError}${detail}`)
          setLoading(false)
        })
      return () => controller.abort()
    }, [reloadTick, labels.modelLoadError])

    const flashSaved = useCallback(() => {
      if (savedTimerRef.current !== null) clearTimeout(savedTimerRef.current)
      setSavedNotice(true)
      savedTimerRef.current = setTimeout(() => {
        savedTimerRef.current = null
        if (mountedRef.current) setSavedNotice(false)
      }, 2200)
    }, [])

    const persistSelection = useCallback((next: {
      readonly mode: VerifierModelMode
      readonly provider: string
      readonly model: string
      readonly reasoningEffort: string
    }) => {
      const seq = ++saveSeqRef.current
      effortAbortRef.current?.abort()
      setError('')
      setSavedNotice(false)
      setSaving(true)
      setSelection({ ...next, source: 'stored' })
      if (next.mode === 'follow-session') {
        setEfforts(null)
        setLoadingEfforts(false)
      } else {
        setLoadingEfforts(true)
      }

      fetch(resolveApiUrl('/api/goal-verifier/model-config'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(next),
      })
        .then(async (res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          return (await res.json()) as { config: VerifierModelSelection; selectedEfforts: VerifierModelEfforts | null }
        })
        .then((data) => {
          if (!mountedRef.current || saveSeqRef.current !== seq) return
          confirmedSelectionRef.current = data.config
          confirmedEffortsRef.current = data.selectedEfforts
          setSelection(data.config)
          setEfforts(data.selectedEfforts)
          setLoadingEfforts(false)
          setSaving(false)
          flashSaved()
        })
        .catch((err: unknown) => {
          if (!mountedRef.current || saveSeqRef.current !== seq) return
          const detail = err instanceof Error && err.message ? ` (${err.message})` : ''
          setSelection(confirmedSelectionRef.current)
          setEfforts(confirmedEffortsRef.current)
          setError(`${labels.modelSaveError}${detail}`)
          setLoadingEfforts(false)
          setSaving(false)
        })
    }, [flashSaved, labels.modelSaveError])

    const handleSelectModelKey = useCallback((key: string) => {
      const decoded = decodeModelKey(key)
      if (decoded === null) {
        persistSelection({ mode: 'follow-session', provider: '', model: '', reasoningEffort: '' })
        return
      }
      // Reset reasoningEffort to automatic when switching to a different model.
      persistSelection({
        mode: 'custom',
        provider: decoded.provider,
        model: decoded.model,
        reasoningEffort: '',
      })
    }, [persistSelection])

    const handleSelectEffort = useCallback((effort: string) => {
      if (selection.mode !== 'custom' || !selection.provider || !selection.model) return
      persistSelection({
        mode: 'custom',
        provider: selection.provider,
        model: selection.model,
        reasoningEffort: effort,
      })
    }, [persistSelection, selection.mode, selection.model, selection.provider])

    const handleResetFollow = useCallback(() => {
      persistSelection({ mode: 'follow-session', provider: '', model: '', reasoningEffort: '' })
    }, [persistSelection])

    const handleRefresh = useCallback(() => {
      setReloadTick(v => v + 1)
    }, [])

    return (
      <GoalVerifierModelCardView
        labels={labels}
        loading={loading}
        saving={saving}
        savedNotice={savedNotice}
        error={error}
        selection={selection}
        providers={providers}
        efforts={efforts}
        loadingEfforts={loadingEfforts}
        onSelectModelKey={handleSelectModelKey}
        onSelectEffort={handleSelectEffort}
        onResetFollow={handleResetFollow}
        onRefresh={handleRefresh}
      />
    )
  }
}

export function handoffForRow(
  records: readonly GoalVerificationRecord[] | undefined, key: 'compaction' | 'turn-trigger', data: ChatNodeProps['node']['data'],
) {
  if (!Number.isSafeInteger(data.seq)) return
  if (key === 'compaction') return records?.find(record => record.outcome === 'complete'
    ? record.completionCheckpoint === data.seq
    : record.outcome === 'incomplete' && record.continuationPrompt && record.handoffRows?.checkpoint === data.seq)
  return records?.find(record => record.outcome === 'incomplete' && record.continuationPrompt &&
        record.handoffRows?.trigger === data.seq && data.source?.kind === 'goal'
        && data.source.goalId === record.goalId && data.source.revision === record.revision
  )
}

// The native /goal input already shows the objective. Keep edits, errors,
// status queries and real verifier handoffs (even on automatic round one).
export function isGoalSetupRow(key: string, data: ChatNodeProps['node']['data']): boolean {
  if (key === 'command') return data.name === 'goal' && data.outcome?.kind === 'success'
    && data.outcome.text?.startsWith('Goal created\nStatus: ') === true
  if (key === 'context') return data.source?.kind === 'goal-objective' && data.source.revision === 1
  return key === 'turn-trigger' && data.source?.kind === 'goal' && data.source.round === 1
    && data.content?.length === 1 && data.content[0]?.type === 'text'
    && data.content[0].text === '<goal_execution>\n' + GOAL_START + '\n</goal_execution>'
}

interface ChatProjection {
  kind: string
  groupTree?: string
  data: ChatNodeProps['node']['data']
}

interface ChatDefinition {
  kind: string
  target?: string
  buildViewNode?(context: unknown): ChatProjection | null
}

interface ChatEvents {
  entries(): readonly ChatDefinition[]
  subscribe(listener: () => void): () => void
}

// DSH groups projected nodes before rendering slots. Returning null from a
// command renderer leaves an empty process group. Keep the native input,
// key, location and renderer, but place /goal outside both folding levels.
// The registry only accepts one definition per kind. Decorate the two native
// builders for the plugin lifetime, including late registration/reload.
function installGoalGrouping(events: ChatEvents): () => void {
  const restore = new Map<ChatDefinition, () => void>()
  function sync() {
    const entries = events.entries()
    for (const [entry, undo] of restore) {
      if (entries.includes(entry)) continue
      undo()
      restore.delete(entry)
    }
    for (const entry of entries) {
      if (entry.target !== 'chat' || restore.has(entry)) continue
      if (entry.kind !== 'goal-command-input' && entry.kind !== 'command') continue
      const original = entry.buildViewNode
      if (!original || Object.isFrozen(entry)) continue
      const build = function (this: ChatDefinition, context: unknown) {
        const node = original.call(this, context)
        if (node?.kind === 'command-input' && entry.kind === 'goal-command-input') {
          return node.groupTree ? node : { ...node, groupTree: 'input' }
        }
        if (node?.kind !== 'command' || node.data.name !== 'goal') return node
        if (isGoalSetupRow('command', node.data)) return { ...node, visibility: 'hidden' }
        return node.groupTree ? node : { ...node, groupTree: 'turn' }
      }
      entry.buildViewNode = build
      restore.set(entry, () => {
        if (entry.buildViewNode === build) entry.buildViewNode = original
      })
    }
  }
  const unsubscribe = events.subscribe(sync)
  sync()
  return () => {
    unsubscribe()
    for (const undo of restore.values()) undo()
    restore.clear()
  }
}

function registerGoalRows(slots: ClientContext['slots']): void {
  const name = 'conversation.chat.node'
  if (!slots.entries || !slots.subscribe) return
  for (const key of ['turn-trigger', 'compaction', 'context', 'fork-after-compaction'] as const) {
    slots.inject(name, () => {
      let native: ChatEntry | undefined
      let remove: (() => void) | undefined
      function sync() {
        const entry = slots.entries!(name).find(item => item.options.key === key && !item.options.priority)
        if (native === entry) return
        native = entry
        remove?.()
        remove = undefined
        if (!entry) return
        const Native = entry.component
        const spec = { name, key, priority: -10, locale: entry.locale, inject: entry.inject }
        if (key === 'fork-after-compaction') {
          remove = slots.register(spec, (props: ChatNodeProps) =>
            <PositionedFork node={props.node}><Native {...props} /></PositionedFork>)
          return
        }
        if (key === 'context') {
          remove = slots.register(spec, (props: ChatNodeProps) =>
            isGoalSetupRow(key, props.node.data) ? null : <Native {...props} />)
          return
        }
        remove = slots.register(spec,
          function GoalRow(props: ChatNodeProps) {
            const { sessionId, node, t } = props
            const subscribe = useCallback((notify: () => void) => subscribeSessionStatus(sessionId, notify), [sessionId])
            const record = React.useSyncExternalStore(subscribe,
              () => handoffForRow(getSessionStatusSnapshot(sessionId)?.verifications, key, node.data),
              () => undefined)
            const labels = useActiveLabels()
            // Both completion and continuation already have a pre-review row.
            if (key === 'compaction' && record) return null
            if (!record?.continuationPrompt) return isGoalSetupRow(key, node.data) ? null : <Native {...props} />
            const data = { ...node.data, content: [{ type: 'text', text: record.continuationPrompt }] }
            return <Native {...props} node={{ ...node, data }}
              t={(id, ...args) => id === 'message.trigger.explanation' ? labels.verifyHandoffLabel : t(id, ...args)} />
          })
      }
      const unsubscribe = slots.subscribe!(name, sync)
      sync()
      return () => { unsubscribe(); remove?.() }
    })
  }
}

export const inject = ['slots', 'uiConversation']

export function apply(ctx: ClientContext): void {
  ctx.effect?.(() => installGoalGrouping(ctx.uiConversation.events), 'goal command grouping')
  registerGoalRows(ctx.slots)
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'goal-verifier-status',
    order: 11,
  }, GoalVerifierDockObserver))

  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail',
    id: 'goal-verifier-turn-divider',
    locale: 'chat',
    order: 99,
  }, (props: Omit<TurnTailSlotProps, 'ctx'>) => <GoalVerifierTurnDivider {...props} ctx={ctx} />))

  const remoteBus = ctx.get?.('remote') as RemoteBusLike | undefined
  const GoalVerifierModelCard = createGoalVerifierModelCard(remoteBus)
  ctx.slots.inject('settings.models.footer', () => ctx.slots.register({
    name: 'settings.models.footer',
    id: 'goal-verifier-model',
    order: 10,
  }, GoalVerifierModelCard))

  ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
    name: 'conversation.session.panel.section',
    id: 'goal-verifier-goal-status',
    order: 20,
    label: () => readActiveLabels().panelTitle,
  }, GoalStatusPanelSection))
}
