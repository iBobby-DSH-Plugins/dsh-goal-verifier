/**
 * dsh-goal-verifier Host entry.
 *
 * Replaces the built-in goal-round-driver with a three-state post-turn verifier
 * (complete / blocked / continue), removes update_goal while keeping create_goal
 * and get_goal, defers verification while subagents, background jobs, or active
 * session schedules can wake the agent, and serves a loopback status + SSE API
 * for the Goal bar waiting indicator.
 * @module dsh-goal-verifier
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import z from '@deepseek-ai/schemastery'
import type { HostContext } from './host-contract.js'
import { installGoalToolMask } from './tool-mask.js'
import { installGoalVerifierDriver } from './driver.js'
import { DEFAULT_VERIFIER_CONFIG } from './verifier.js'
import type { VerifierConfig } from './verifier.js'

export { GET_GOAL_DESCRIPTION, installGoalToolMask } from './tool-mask.js'
export { createWaitSourcesTracker, compactLabel } from './wait-sources.js'
export { DEFAULT_VERIFIER_CONFIG, escapeGoalPromptText, parseVerifierOutput, renderGoalContinuationPrompt, renderVerifierPrompt, runGoalVerifier } from './verifier.js'
export { installGoalVerifierDriver } from './driver.js'
export type { GoalVerifierDriverHandle } from './driver.js'
export type { GoalVerifierPhase, GoalVerifierStatusSnapshot, VerifierDecision, VerifierVerdict, WakeupItem, WakeupSourceKind } from './protocol.js'

export const name = 'goal-verifier'
export const inject = ['agents', 'goals', 'sessions', 'llm']

export interface Config {
  /** Optional provider override for verifier calls; empty reuses the session model. */
  verifierProvider?: string
  /** Optional model override for verifier calls; empty reuses the session model. */
  verifierModel?: string
  /** Output token cap for verifier JSON responses (default 1024). */
  maxTokens?: number
}

export const Config: z<Config> = z.object({
  verifierProvider: z.string().default(''),
  verifierModel: z.string().default(''),
  maxTokens: z.number().step(1).min(64).default(1024),
})

function resolveConfig(config: Config | undefined): VerifierConfig {
  const verifierProvider = typeof config?.verifierProvider === 'string' ? config.verifierProvider.trim() : ''
  const verifierModel = typeof config?.verifierModel === 'string' ? config.verifierModel.trim() : ''
  const maxTokens = typeof config?.maxTokens === 'number' && Number.isSafeInteger(config.maxTokens) && config.maxTokens >= 64
    ? config.maxTokens
    : DEFAULT_VERIFIER_CONFIG.maxTokens
  return { verifierProvider, verifierModel, maxTokens }
}

function isLocalBrowserRequest(req: IncomingMessage): boolean {
  const address = req.socket?.remoteAddress
  if (address !== '127.0.0.1' && address !== '::1' && address !== '::ffff:127.0.0.1') return false
  const host = req.headers?.host
  if (typeof host !== 'string') return false
  let hostname: string
  try { hostname = new URL('http://' + host).hostname } catch { return false }
  if (hostname !== '127.0.0.1' && hostname !== 'localhost' && hostname !== '[::1]') return false
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  try { return new URL(origin).hostname === hostname } catch { return false }
}

function jsonResponse(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

function sessionFromUrl(req: IncomingMessage): string {
  try { return new URL(req.url ?? '/', 'http://goal-verifier.local').searchParams.get('session') ?? '' } catch { return '' }
}

export function apply(ctx: HostContext, config?: Config): void {
  const resolved = resolveConfig(config)

  // 1. Hide update_goal and replace tool:goal guidance while preserving create_goal & get_goal.
  ctx.effect(() => installGoalToolMask(ctx), 'goal-verifier: tool mask')

  // 2. Install verifier-backed goal round driver with wakeup-source deferral.
  const driver = installGoalVerifierDriver(ctx, resolved)

  // 3. Serve loopback-only status & SSE endpoints when webServer is composed.
  ctx.effect(() => {
    const webServer = ctx.get('webServer')
    if (webServer === undefined) return () => {}

    const openStreams = new Set<() => void>()

    const offStatus = webServer.register({
      method: 'GET',
      path: '/api/goal-verifier/status',
      handler: async (req, res) => {
        if (!isLocalBrowserRequest(req)) { jsonResponse(res, 403, { error: 'forbidden' }); return }
        const sessionId = sessionFromUrl(req)
        if (sessionId.length === 0) { jsonResponse(res, 400, { error: 'missing session' }); return }
        const snapshot = await driver.getStatus(sessionId)
        jsonResponse(res, 200, snapshot)
      },
    })

    const offEvents = webServer.register({
      method: 'GET',
      path: '/api/goal-verifier/events',
      handler: async (req, res) => {
        if (!isLocalBrowserRequest(req)) { jsonResponse(res, 403, { error: 'forbidden' }); return }
        const sessionId = sessionFromUrl(req)
        if (sessionId.length === 0) { jsonResponse(res, 400, { error: 'missing session' }); return }

        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        })
        res.flushHeaders?.()

        let closed = false
        const writeSnapshot = (snapshot: unknown): void => {
          if (closed || res.writableEnded) return
          try {
            res.write(`data: ${JSON.stringify(snapshot)}\n\n`)
          } catch {
            cleanup()
          }
        }

        const unsubscribe = driver.subscribeStatus(sessionId, writeSnapshot)
        const heartbeat = setInterval(() => {
          if (closed || res.writableEnded) { cleanup(); return }
          try { res.write(': keepalive\n\n') } catch { cleanup() }
        }, 25_000)
        heartbeat.unref?.()

        const cleanup = (): void => {
          if (closed) return
          closed = true
          clearInterval(heartbeat)
          unsubscribe()
          openStreams.delete(cleanup)
          if (!res.writableEnded) {
            try { res.end() } catch { /* ignore */ }
          }
        }
        openStreams.add(cleanup)
        req.on('close', cleanup)
        req.on('aborted', cleanup)

        const initial = await driver.getStatus(sessionId)
        writeSnapshot(initial)
      },
    })

    return () => {
      offStatus()
      offEvents()
      for (const close of [...openStreams]) close()
      openStreams.clear()
    }
  }, 'goal-verifier: web routes')
}
