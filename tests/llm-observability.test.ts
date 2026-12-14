/**
 * LLM 调用可观测性 + prompt 版本化 守卫测试
 *
 * ⚠️ 背景（2026-12-14）：
 *   在这之前，全站三个文本模型调用都是**内联 prompt + 手写 fetch**：
 *     - `server/api/image/message.post.ts`（贺卡祝词）
 *     - `server/utils/minimax.ts` 的 optimizeImagePrompt / decomposePromptToBatch
 *   后果：
 *     1) 一条成功记录都不留 → 回答不了"模型变慢了吗""失败率多少"
 *     2) prompt 没有版本号 → 改完无法归因
 *     3) 各写各的 fetch → 一处漏 max_tokens、一处参数名不匹配（aspect_ratio vs
 *        aspectRatio）导致宽高比**静默失效**
 *
 * 这个测试锁住三件事：
 *   A. prompt 全部走注册表且带语义化版本
 *   B. chat/completions 只在 minimax.ts 里出现一次（统一封装）
 *   C. llm_calls 表结构与写入路径存在
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ALL_PROMPTS, CARD_MESSAGE_PROMPT, sanitizeCardMessage } from '../server/prompts'

const ROOT = process.cwd()
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8')

describe('prompt 注册表', () => {
  it('每个 prompt 都有 id、语义化版本、构建函数', () => {
    expect(ALL_PROMPTS.length).toBeGreaterThanOrEqual(3)
    for (const p of ALL_PROMPTS) {
      expect(p.id).toMatch(/^[a-z0-9-]+$/)
      expect(p.version).toMatch(/^\d+\.\d+\.\d+$/)
      expect(typeof p.buildSystem).toBe('function')
      expect(typeof p.buildUser).toBe('function')
      expect(typeof p.model).toBe('string')
      expect(p.buildSystem().length).toBeGreaterThan(50)
    }
  })

  it('prompt id 不重复', () => {
    const ids = ALL_PROMPTS.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('三个入口的 prompt 都已注册', () => {
    const ids = ALL_PROMPTS.map((p) => p.id)
    expect(ids).toContain('card-message')
    expect(ids).toContain('image-prompt-optimize')
    expect(ids).toContain('image-prompt-batch')
  })

  it('祝词 user 里带场景、名字与细节', () => {
    const u = CARD_MESSAGE_PROMPT.buildUser({
      occasionLabel: 'Birthday',
      occasionDesc: 'For a birthday, any age',
      name: 'Margaret',
      extra: 'loves gardening',
    })
    expect(u).toContain('Birthday')
    expect(u).toContain('Margaret')
    expect(u).toContain('loves gardening')
  })

  it('没有 examples 时不出现 few-shot 段落（当前默认状态）', () => {
    const u = CARD_MESSAGE_PROMPT.buildUser({
      occasionLabel: 'Birthday',
      occasionDesc: 'For a birthday, any age',
      name: 'Margaret',
    })
    expect(u).not.toContain('other people wrote')
  })

  it('给了 examples 就编号列出（RAG few-shot 入口可用）', () => {
    const u = CARD_MESSAGE_PROMPT.buildUser({
      occasionLabel: 'Birthday',
      occasionDesc: 'For a birthday, any age',
      examples: ['You are so loved.', 'Happy birthday, dear friend.'],
    })
    expect(u).toContain('other people wrote')
    expect(u).toContain('1. You are so loved.')
    expect(u).toContain('2. Happy birthday, dear friend.')
  })

  it('examples 最多注入 5 条，空值被过滤', () => {
    const u = CARD_MESSAGE_PROMPT.buildUser({
      occasionLabel: 'Birthday',
      occasionDesc: 'x',
      examples: ['a', '', '  ', 'b', 'c', 'd', 'e', 'f'],
    })
    expect(u).toContain('5. e')
    expect(u).not.toContain('6. f')
  })
})

describe('sanitizeCardMessage', () => {
  it('去掉 markdown 代码围栏', () => {
    const f = String.fromCharCode(96).repeat(3)
    expect(sanitizeCardMessage(f + 'json\nWishing you joy.\n' + f)).toBe('Wishing you joy.')
  })

  it('去掉首尾引号', () => {
    expect(sanitizeCardMessage('"Wishing you joy."')).toBe('Wishing you joy.')
  })

  it('压缩多余空白', () => {
    expect(sanitizeCardMessage('Wishing   you\n\njoy.')).toBe('Wishing you joy.')
  })

  it('截断到 200 字符（卡面放不下更长的）', () => {
    expect(sanitizeCardMessage('x'.repeat(500)).length).toBe(200)
  })

  it('空输入不炸', () => {
    expect(sanitizeCardMessage('')).toBe('')
  })
})

describe('不再有内联 prompt / 手写 chat 调用（防倒退）', () => {
  it('message 路由不再手写 /v1/chat/completions', () => {
    const src = read('server/api/image/message.post.ts')
    expect(src).not.toContain('/v1/chat/completions')
    expect(src).toContain('chatCompletion')
    expect(src).toContain('CARD_MESSAGE_PROMPT')
  })

  it('minimax.ts 里 chat/completions 只出现一次（统一封装）', () => {
    const src = read('server/utils/minimax.ts')
    const count = (src.match(/\/v1\/chat\/completions/g) || []).length
    expect(count).toBe(1)
  })

  it('minimax.ts 不再自己实现 sceneSystemHint', () => {
    const src = read('server/utils/minimax.ts')
    expect(src).not.toMatch(/^function sceneSystemHint/m)
    expect(src).toContain("from '../prompts'")
  })

  it('三个文本入口都记录 promptId 与 promptVersion', () => {
    const files = [
      'server/api/image/message.post.ts',
      'server/utils/minimax.ts',
    ]
    for (const f of files) {
      const src = read(f)
      expect(src).toMatch(/promptId:/)
      expect(src).toMatch(/promptVersion:/)
    }
  })

  it('optimize / batch / message 三个入口的 endpoint 名都在观测里', () => {
    expect(read('server/api/image/message.post.ts')).toContain("endpoint: 'image/message'")
    expect(read('server/utils/minimax.ts')).toContain("endpoint: 'image/optimize'")
    expect(read('server/utils/minimax.ts')).toContain("endpoint: 'image/generate-batch:decompose'")
  })
})

describe('llm_calls 观测表', () => {
  it('migration 存在且字段完整', () => {
    const sql = read('server/db/migrations/0009_llm_calls.sql')
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS llm_calls')
    for (const col of [
      'prompt_id',
      'prompt_version',
      'input_tokens',
      'output_tokens',
      'latency_ms',
      'error_code',
      'cached',
      'created_ts',
    ]) {
      expect(sql).toContain(col)
    }
    expect(sql).toContain('llm_calls_ts_idx')
  })

  it('观测写入绝不抛异常（不能把用户请求带崩）', () => {
    const src = read('server/utils/llm-observability.ts')
    expect(src).toContain('catch')
    expect(src).not.toMatch(/throw new /)
  })

  it('drizzle schema 与 migration 字段对齐', () => {
    const schema = read('server/db/schema.ts')
    expect(schema).toContain("sqliteTable('llm_calls'")
    expect(schema).toContain('latencyMs')
    expect(schema).toContain('promptVersion')
  })
})
