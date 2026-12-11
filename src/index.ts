/**
 * dsh-goal-verifier Host entry.
 *
 * Replaces the built-in goal-round-driver with a three-state post-turn verifier
 * (complete / blocked / continue), removes update_goal while keeping create_goal
 * and get_goal, defers verification while subagents, background jobs, or active
 * session schedules can wake the agent, and serves loopback status/SSE and
 * verifier-model configuration APIs for the Goal bar and Settings -> Models UI.
 * @module dsh-goal-verifier
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import z from '@deepseek-ai/schemastery'
import type { HostContext } from './host-contract.js'
import { installGoalToolMask } from './tool-mask.js'
import { installGoalVerifierDriver } from './driver.js'
import {
  modelConfigStorePath,
  parseStoredVerifierModel,
  readStoredVerifierModelSync,
  resolveEffectiveSelection,
  writeStoredVerifierModel,
} from './model-config-store.js'
import type { PluginVerifierDefaults, StoredVerifierModelConfig } from './model-config-store.js'
import type {
  VerifierCatalogProvider,
  VerifierModelConfigResponse,
  VerifierModelEfforts,
  VerifierModelSelection,
} from './protocol.js'
import { DEFAULT_VERIFIER_CONFIG } from './verifier.js'
import type { VerifierConfig } from './verifier.js'

export { GET_GOAL_DESCRIPTION, installGoalToolMask } from './tool-mask.js'
export { createWaitSourcesTracker, compactLabel } from './wait-sources.js'
export { DEFAULT_VERIFIER_CONFIG, escapeGoalPromptText, parseVerifierOutput, renderGoalContinuationPrompt, renderVerifierPrompt, resolveVerifierRoute, runGoalVerifier } from './verifier.js'
export { installGoalVerifierDriver } from './driver.js'
export {
  dshHome,
  modelConfigStorePath,
  parseStoredVerifierModel,
  readStoredVerifierModelSync,
  resolveEffectiveSelection,
  writeStoredVerifierModel,
} from './model-config-store.js'
export {
  createVerificationStore,
  parseStoredVerifications,
  readSessionVerificationsSync,
  verificationStoreDir,
  verificationStoreFilePath,
  writeSessionVerifications,
} from './verification-store.js'
export type { StoredSessionVerifications, VerificationTimelineStore } from './verification-store.js'
export type { PluginVerifierDefaults, StoredVerifierModelConfig } from './model-config-store.js'
export type { GoalVerifierDriverHandle, GoalVerifierDriverOptions } from './driver.js'
export type {
  GoalVerificationOutcome,
  GoalVerificationRecord,
  GoalVerifierPhase,
  GoalVerifierStatusSnapshot,
  VerifierCatalogModel,
  VerifierCatalogProvider,
  VerifierDecision,
  VerifierModelConfigResponse,
  VerifierModelEfforts,
  VerifierModelMode,
  VerifierModelSelection,
  VerifierReasoningEffortOption,
  VerifierVerdict,
  WakeupItem,
  WakeupSourceKind,
} from './protocol.js'

export const name = 'goal-verifier'
export const inject = ['agents', 'goals', 'sessions', 'llm']

export interface Config {
  /** Optional provider override for verifier calls; empty reuses the session model. */
  verifierProvider?: string
  /** Optional model override for verifier calls; empty reuses the session model. */
  verifierModel?: string
  /** Optional reasoning effort for the dedicated verifier model; empty uses model default. */
  verifierReasoningEffort?: string
  /** Output token cap for verifier JSON responses (default 4096). */
  maxTokens?: number
}

export const Config: z<Config> = z.object({
  verifierProvider: z.string().default(''),
  verifierModel: z.string().default(''),
  verifierReasoningEffort: z.string().default(''),
  maxTokens: z.number().step(1).min(64).default(4096),
})

const MAX_JSON_BODY_BYTES = 64 * 1024

function resolvePluginDefaults(config: Config | undefined): PluginVerifierDefaults {
  const verifierProvider = typeof config?.verifierProvider === 'string' ? config.verifierProvider.trim() : ''
  const verifierModel = typeof config?.verifierModel === 'string' ? config.verifierModel.trim() : ''
  const verifierReasoningEffort = typeof config?.verifierReasoningEffort === 'string'
    ? config.verifierReasoningEffort.trim()
    : ''
  const maxTokens = typeof config?.maxTokens === 'number' && Number.isSafeInteger(config.maxTokens) && config.maxTokens >= 64
    ? config.maxTokens
    : DEFAULT_VERIFIER_CONFIG.maxTokens
  return { verifierProvider, verifierModel, verifierReasoningEffort, maxTokens }
}

function selectionToVerifierConfig(selection: VerifierModelSelection, maxTokens: number): VerifierConfig {
  if (selection.mode === 'custom' && selection.provider.length > 0 && selection.model.length > 0) {
    return {
      verifierProvider: selection.provider,
      verifierModel: selection.model,
      verifierReasoningEffort: selection.reasoningEffort,
      maxTokens,
    }
  }
  return {
    verifierProvider: '',
    verifierModel: '',
    verifierReasoningEffort: '',
    maxTokens,
  }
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

function queryParam(req: IncomingMessage, key: string): string {
  try { return new URL(req.url ?? '/', 'http://goal-verifier.local').searchParams.get(key)?.trim() ?? '' } catch { return '' }
}

async function readJsonBody(req: IncomingMessage): Promise<{ ok: true; value: unknown } | { ok: false; status: number; error: string }> {
  return await new Promise((resolve) => {
    const chunks: Buffer[] = []
    let total = 0
    let settled = false
    const finish = (result: { ok: true; value: unknown } | { ok: false; status: number; error: string }) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    req.on('data', (chunk: Buffer | string) => {
      if (settled) return
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      total += buf.length
      if (total > MAX_JSON_BODY_BYTES) {
        finish({ ok: false, status: 413, error: 'request body too large' })
        return
      }
      chunks.push(buf)
    })
    req.on('end', () => {
      if (settled) return
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (text.length === 0) {
        finish({ ok: false, status: 400, error: 'empty request body' })
        return
      }
      try {
        finish({ ok: true, value: JSON.parse(text) })
      } catch {
        finish({ ok: false, status: 400, error: 'invalid json body' })
      }
    })
    req.on('error', () => {
      finish({ ok: false, status: 400, error: 'failed to read request body' })
    })
  })
}

async function listCatalogProviders(ctx: HostContext): Promise<VerifierCatalogProvider[]> {
  if (typeof ctx.llm.listProviders !== 'function') return []
  let registered: readonly { readonly id: string; readonly name: string }[] = []
  try {
    registered = ctx.llm.listProviders() ?? []
  } catch (error: unknown) {
    ctx.logger.warn(`goal-verifier: listProviders failed: ${error instanceof Error ? error.message : String(error)}`)
    return []
  }
  const results = await Promise.all(registered.map(async (provider): Promise<VerifierCatalogProvider> => {
    if (typeof ctx.llm.listModels !== 'function') {
      return { id: provider.id, name: provider.name || provider.id, models: [] }
    }
    try {
      const models = await ctx.llm.listModels(provider.id)
      return {
        id: provider.id,
        name: provider.name || provider.id,
        models: models.map(m => ({
          id: m.id,
          name: m.name || m.id,
          ...m.description ? { description: m.description } : {},
        })),
      }
    } catch (error: unknown) {
      return {
        id: provider.id,
        name: provider.name || provider.id,
        models: [],
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }))
  return results
}

async function resolveRouteEfforts(
  ctx: HostContext,
  provider: string,
  model: string,
): Promise<VerifierModelEfforts | null> {
  if (provider.length === 0 || model.length === 0 || typeof ctx.llm.resolveModelInfo !== 'function') {
    return null
  }
  try {
    const info = await ctx.llm.resolveModelInfo(provider, model)
    const reasoning = info.reasoning
    if (reasoning === undefined || reasoning.efforts.length === 0) {
      return { efforts: [] }
    }
    return {
      efforts: reasoning.efforts.map(e => ({
        id: String(e.id),
        name: e.name || String(e.id),
        ...e.description ? { description: e.description } : {},
      })),
      ...reasoning.defaultEffort ? { defaultEffort: String(reasoning.defaultEffort) } : {},
    }
  } catch {
    return null
  }
}

export function apply(ctx: HostContext, config?: Config): void {
  const pluginDefaults = resolvePluginDefaults(config)
  let storedSelection: StoredVerifierModelConfig | undefined = readStoredVerifierModelSync(
    undefined,
    message => ctx.logger.warn(message),
  )
  let writeChain: Promise<unknown> = Promise.resolve()

  const currentSelection = (): VerifierModelSelection => resolveEffectiveSelection(storedSelection, pluginDefaults)
  const currentVerifierConfig = (): VerifierConfig => selectionToVerifierConfig(currentSelection(), pluginDefaults.maxTokens)

  // 1. Hide update_goal, clean get_goal description, and suppress tool:goal prompt text.
  ctx.effect(() => installGoalToolMask(ctx), 'goal-verifier: tool mask')

  // 2. Install verifier-backed goal round driver with wakeup-source deferral & hot model config.
  const driver = installGoalVerifierDriver(ctx, currentVerifierConfig)

  // 3. Serve loopback-only status, SSE, and verifier model config endpoints when webServer is composed.
  ctx.effect(() => {
    const webServer = ctx.get('webServer')
    if (webServer === undefined) return () => {}

    const openStreams = new Set<() => void>()

    const offStatus = webServer.register({
      method: 'GET',
      path: '/api/goal-verifier/status',
      handler: async (req, res) => {
        if (!isLocalBrowserRequest(req)) { jsonResponse(res, 403, { error: 'forbidden' }); return }
        const sessionId = queryParam(req, 'session')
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
        const sessionId = queryParam(req, 'session')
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

    const offModelConfigGet = webServer.register({
      method: 'GET',
      path: '/api/goal-verifier/model-config',
      handler: async (req, res) => {
        if (!isLocalBrowserRequest(req)) { jsonResponse(res, 403, { error: 'forbidden' }); return }
        const selection = currentSelection()
        const [providers, selectedEfforts] = await Promise.all([
          listCatalogProviders(ctx),
          selection.mode === 'custom'
            ? resolveRouteEfforts(ctx, selection.provider, selection.model)
            : Promise.resolve(null),
        ])
        const payload: VerifierModelConfigResponse = {
          config: selection,
          providers,
          selectedEfforts,
        }
        jsonResponse(res, 200, payload)
      },
    })

    const offModelEffortsGet = webServer.register({
      method: 'GET',
      path: '/api/goal-verifier/model-efforts',
      handler: async (req, res) => {
        if (!isLocalBrowserRequest(req)) { jsonResponse(res, 403, { error: 'forbidden' }); return }
        const provider = queryParam(req, 'provider')
        const model = queryParam(req, 'model')
        if (provider.length === 0 || model.length === 0) {
          jsonResponse(res, 400, { error: 'missing provider or model' })
          return
        }
        const resolved = await resolveRouteEfforts(ctx, provider, model)
        jsonResponse(res, 200, resolved ?? { efforts: [] })
      },
    })

    const offModelConfigPost = webServer.register({
      method: 'POST',
      path: '/api/goal-verifier/model-config',
      handler: async (req, res) => {
        if (!isLocalBrowserRequest(req)) { jsonResponse(res, 403, { error: 'forbidden' }); return }
        const body = await readJsonBody(req)
        if (!body.ok) { jsonResponse(res, body.status, { error: body.error }); return }
        const candidate = body.value !== null && typeof body.value === 'object' && !Array.isArray(body.value)
          ? body.value as Record<string, unknown>
          : null
        const mode = candidate?.mode
        if (mode !== 'follow-session' && mode !== 'custom') {
          jsonResponse(res, 400, { error: 'mode must be "follow-session" or "custom"' })
          return
        }
        const provider = typeof candidate?.provider === 'string' ? candidate.provider.trim() : ''
        const model = typeof candidate?.model === 'string' ? candidate.model.trim() : ''
        const reasoningEffort = typeof candidate?.reasoningEffort === 'string' ? candidate.reasoningEffort.trim() : ''
        if (mode === 'custom' && (provider.length === 0 || model.length === 0)) {
          jsonResponse(res, 400, { error: 'custom mode requires both provider and model' })
          return
        }
        const validated = parseStoredVerifierModel({
          version: 1,
          mode,
          provider,
          model,
          reasoningEffort,
        })
        if (validated === undefined) {
          jsonResponse(res, 400, { error: 'invalid verifier model configuration' })
          return
        }

        try {
          const persist = writeChain.then(async () => {
            const saved = await writeStoredVerifierModel(validated)
            storedSelection = saved
            return saved
          })
          writeChain = persist.catch(() => {})
          await persist
        } catch (error: unknown) {
          const detail = error instanceof Error ? error.message : String(error)
          ctx.logger.warn(`goal-verifier: failed to persist model config to ${modelConfigStorePath()}: ${detail}`)
          jsonResponse(res, 500, { error: 'failed to save verifier model configuration' })
          return
        }

        const selection = currentSelection()
        const selectedEfforts = selection.mode === 'custom'
          ? await resolveRouteEfforts(ctx, selection.provider, selection.model)
          : null
        jsonResponse(res, 200, { config: selection, selectedEfforts })
      },
    })

    return () => {
      offStatus()
      offEvents()
      offModelConfigGet()
      offModelEffortsGet()
      offModelConfigPost()
      for (const close of [...openStreams]) close()
      openStreams.clear()
    }
  }, 'goal-verifier: web routes')
}
