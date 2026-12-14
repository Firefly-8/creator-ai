/**
 * LLM 调用观测 — 每次调用都落一行
 *
 * ⚠️ 为什么要有这个文件（2026-12-14）：
 *   在这之前，全站三个文本模型调用（贺卡祝词 / prompt 优化 / 批量拆解）
 *   **一条成功记录都不留**。能回答的问题只有「失败了没有」（靠
 *   ops_generation_failures），回答不了：
 *     - 模型最近是不是变慢了？（没有延迟）
 *     - 一次调用花多少 token / 多少钱？（没有 token）
 *     - 改了 prompt 之后效果变化是不是因为这个（没有版本号）
 *     - 命中缓存的调用有多少（没有 cached 标记）
 *
 * 设计约束：
 *   1) **绝不抛异常** —— 观测失败不能把用户的请求带崩（同 failure-monitor）
 *   2) D1 不可用时静默跳过 —— 本地开发 / 单元测试没有 D1 是常态
 *   3) 用 waitUntil 让写入不阻塞响应（CF Pages 上是 event.waitUntil，
 *      本地 dev / vitest 里没有，就 await）
 */

import { nanoid } from 'nanoid'
import { getDB } from './db-runtime'

export interface LlmCallRecord {
  userId?: string
  endpoint: string
  promptId?: string
  promptVersion?: string
  model: string
  inputTokens?: number | null
  outputTokens?: number | null
  latencyMs: number
  ok: boolean
  errorCode?: number | null
  cached?: boolean
}

/**
 * 拿一个可用的 D1（binding 配错时 getDB 仍可能返回 truthy，但 .prepare 会炸）
 */
function getUsableDB(event: any): D1Database | undefined {
  try {
    const db = getDB(event) as any
    if (!db || typeof db.prepare !== 'function') return undefined
    return db as D1Database
  } catch {
    return undefined
  }
}

/**
 * 记录一次 LLM 调用。**不抛异常。**
 */
export async function recordLlmCall(event: any, rec: LlmCallRecord): Promise<void> {
  const db = getUsableDB(event)
  if (!db) return

  const now = new Date()
  const write = db
    .prepare(
      `INSERT INTO llm_calls
         (id, user_id, endpoint, prompt_id, prompt_version, model,
          input_tokens, output_tokens, latency_ms, ok, error_code, cached,
          created_at, created_ts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      nanoid(12),
      rec.userId || 'anonymous',
      rec.endpoint,
      rec.promptId || null,
      rec.promptVersion || null,
      rec.model,
      rec.inputTokens ?? null,
      rec.outputTokens ?? null,
      Math.max(0, Math.round(rec.latencyMs)),
      rec.ok ? 1 : 0,
      rec.errorCode ?? null,
      rec.cached ? 1 : 0,
      now.toISOString(),
      now.getTime(),
    )
    .run()

  // 尽量不阻塞响应：CF 上有 waitUntil，本地没有就老实 await
  const waitUntil = (event as any)?.waitUntil
  if (typeof waitUntil === 'function') {
    try {
      waitUntil.call(event, write.catch(() => {}))
      return
    } catch {
      // 落到下面 await
    }
  }
  try {
    await write
  } catch (err: any) {
    console.error('[llm-observability] 写调用记录失败:', err?.message || err)
  }
}

/** 从 OpenAI 兼容响应里取 token 用量（MiniMax 也返回 usage） */
export function extractUsage(json: any): { input?: number | null; output?: number | null } {
  const u = json?.usage
  if (!u || typeof u !== 'object') return {}
  const input = Number(u.prompt_tokens ?? u.input_tokens)
  const output = Number(u.completion_tokens ?? u.output_tokens)
  return {
    input: Number.isFinite(input) ? input : null,
    output: Number.isFinite(output) ? output : null,
  }
}
