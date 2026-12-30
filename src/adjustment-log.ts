import { appendFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { TokenUsage } from '@deepseek-ai/dsh-llm/types'
import { dshHome } from './model-config-store.js'
import { sessionFileStem } from './verification-store.js'

export function adjustmentLogPath(sessionId: string, home = dshHome()): string {
  return join(home, 'plugin', 'data', 'goal-verifier', 'adjustments', sessionFileStem(sessionId) + '.jsonl')
}

export interface AdjustmentRecord {
  sessionId: string
  messageIds: string[]
  goalId: string
  revision: number
  appliedRevision?: number
  checklist?: 'keep' | 'extend' | 'revise'
  startedAt: number
  provider?: string
  model?: string
  decision?: 'update' | 'unchanged'
  outcome: 'updated' | 'unchanged' | 'identical' | 'superseded' | 'stale' | 'cancelled' | 'timeout'
    | 'invalid_output' | 'request_failed' | 'edit_failed' | 'no_model'
}

// Keep disk I/O off the adjustment queue. Never persist prompt, response or error text.
interface LogRecord { sessionId: string; startedAt: number }

export class RequestLog<T extends LogRecord = LogRecord> {
  private readonly writes = new Map<string, Promise<void>>()

  constructor(private readonly warn: (message: string) => void, private readonly home = dshHome(), private readonly pathFor = errorLogPath) {}

  append(record: T, usage?: TokenUsage): void {
    const { sessionId } = record
    const durationMs = Math.max(0, Date.now() - record.startedAt)
    const write = (this.writes.get(sessionId) ?? Promise.resolve()).then(async () => {
      const path = this.pathFor(sessionId, this.home)
      const row = { ...record, durationMs, usage: usage ? {
        inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, totalTokens: usage.totalTokens,
        cacheReadTokens: usage.cacheReadTokens, cacheWriteTokens: usage.cacheWriteTokens,
        reasoningTokens: usage.reasoningTokens,
      } : null }
      await mkdir(dirname(path), { recursive: true })
      await appendFile(path, JSON.stringify(row) + '\n', { mode: 0o600 })
    }).catch(() => this.warn('goal-verifier: failed to append request log')).finally(() => {
      if (this.writes.get(sessionId) === write) this.writes.delete(sessionId)
    })
    this.writes.set(sessionId, write)
  }

  async flush(sessionId?: string): Promise<void> {
    if (sessionId !== undefined) await this.writes.get(sessionId)
    else await Promise.all(this.writes.values())
  }
}

function errorLogPath(sessionId: string, home: string): string {
  return join(home, 'plugin', 'data', 'goal-verifier', 'errors', sessionFileStem(sessionId) + '.jsonl')
}

export class AdjustmentLog extends RequestLog<AdjustmentRecord> {
  constructor(warn: (message: string) => void, home = dshHome()) {
    super(warn, home, adjustmentLogPath)
  }
}
