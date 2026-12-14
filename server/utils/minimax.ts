/**
 * MiniMax API 客户端 — 加密版本
 * API Key 运行时解密，请求签名验证
 */

import { sign, verifySignature } from './crypto'
import { IMAGE_PROMPT_OPTIMIZE, IMAGE_PROMPT_BATCH, sceneSystemHint } from '../prompts'
import { recordLlmCall, extractUsage } from './llm-observability'

export class MiniMaxError extends Error {
  statusCode: number
  constructor(statusCode: number, message: string) {
    super(message)
    this.statusCode = statusCode
    this.name = 'MiniMaxError'
  }
}

export type TokenPlanModelRemain = {
  model_name?: string
  start_time?: number
  end_time?: number
  remains_time?: number
  weekly_start_time?: number
  weekly_end_time?: number
  weekly_remains_time?: number
  current_interval_remaining_percent?: number
  current_weekly_remaining_percent?: number
  current_interval_status?: number
  current_weekly_status?: number
}

export type TokenPlanRemains = {
  model_remains?: TokenPlanModelRemain[]
  base_resp?: { status_code: number; status_msg: string }
}

/**
 * 获取配置 — API Key 运行时解密
 */
async function getConfig() {
  const { getDecryptedApiKey, getMiniMaxBaseUrl } = await import('./secureConfig')
  
  const apiKey = await getDecryptedApiKey()
  const baseUrl = getMiniMaxBaseUrl()

  if (!apiKey) {
    throw new MiniMaxError(500, 'MINIMAX_API_KEY is not configured')
  }

  return { apiKey, baseUrl }
}
/**
 * 统一的文本模型调用 —— 所有 chat/completions 都走这里
 *
 * 为什么集中：之前三处各自手写 fetch，导致
 *   - 一处漏了 max_tokens（默认值飘）
 *   - 一处传 aspect_ratio、函数签名收 aspectRatio（参数静默失效）
 *   - 三处都不记 token / 延迟 / prompt 版本 → 出问题无法归因
 *
 * 观测失败不影响主流程（recordLlmCall 内部吞异常）。
 */
export interface ChatCompletionOptions {
  event?: any
  userId?: string
  /** 入口标识，如 image/message */
  endpoint: string
  /** 我们自己的 prompt id / 版本（写进 llm_calls） */
  promptId: string
  promptVersion: string
  system: string
  user: string
  model?: string
  temperature?: number
  maxTokens?: number
}

export interface ChatCompletionResult {
  content: string
  model: string
  latencyMs: number
}

export async function chatCompletion(opts: ChatCompletionOptions): Promise<ChatCompletionResult> {
  const { apiKey, baseUrl } = await getConfig()
  const model = opts.model || 'MiniMax-M3'
  const started = Date.now()

  const body: Record<string, unknown> = {
    model,
    temperature: opts.temperature ?? 0.7,
    messages: [
      { role: 'system', content: opts.system },
      { role: 'user', content: opts.user },
    ],
  }
  if (opts.maxTokens) body.max_tokens = opts.maxTokens

  const record = (input: { ok: boolean; errorCode?: number | null; latencyMs: number; inputTokens?: number | null; outputTokens?: number | null }) =>
    recordLlmCall(opts.event, {
      userId: opts.userId,
      endpoint: opts.endpoint,
      promptId: opts.promptId,
      promptVersion: opts.promptVersion,
      model,
      inputTokens: input.inputTokens ?? null,
      outputTokens: input.outputTokens ?? null,
      latencyMs: input.latencyMs,
      ok: input.ok,
      errorCode: input.errorCode ?? null,
    })

  // 网络层 / 解析失败：单独兜，避免和业务错误码混在一起
  let res: Response
  let json: any
  try {
    res = await fetch(baseUrl + '/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + apiKey,
      },
      body: JSON.stringify(body),
    })
    json = await res.json().catch(() => ({}))
  } catch (err: any) {
    await record({ ok: false, latencyMs: Date.now() - started, errorCode: null })
    throw err
  }

  const latencyMs = Date.now() - started
  const code = json?.base_resp?.status_code

  if (typeof code === 'number' && code !== 0) {
    await record({ ok: false, errorCode: code, latencyMs })
    throw new MiniMaxError(code, json?.base_resp?.status_msg || 'MiniMax chat error')
  }
  if (!res.ok) {
    await record({ ok: false, errorCode: res.status, latencyMs })
    throw new MiniMaxError(res.status, json?.error?.message || json?.base_resp?.status_msg || 'MiniMax chat request failed')
  }

  const content = String(json?.choices?.[0]?.message?.content || '').trim()
  const usage = extractUsage(json)
  await record({ ok: true, latencyMs, inputTokens: usage.input, outputTokens: usage.output })

  return { content, model, latencyMs }
}


/**
 * 生成请求签名（防止请求被篡改）
 */
async function generateRequestSignature(
  path: string,
  body: Record<string, unknown>,
  timestamp: string,
  secret: string
): Promise<string> {
  const payload = `${path}:${timestamp}:${JSON.stringify(body)}`
  return sign(payload, secret)
}

/**
 * 发起 MiniMax API 请求（带签名）
 */
export async function minimaxFetch<T>(
  path: string,
  body: Record<string, unknown>,
  options?: { signRequest?: boolean }
): Promise<T> {
  const { apiKey, baseUrl } = await getConfig()
  const timestamp = Date.now().toString()
  
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
    'X-Request-Timestamp': timestamp,
  }

  // 可选：添加请求签名（高安全场景）
  if (options?.signRequest) {
    const config = useRuntimeConfig()
    const signSecret = config.requestSigningSecret || config.appSecret || ''
    if (signSecret) {
      const signature = await generateRequestSignature(path, body, timestamp, signSecret)
      headers['X-Request-Signature'] = signature
    }
  }

  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })

  const json = (await res.json().catch(() => ({}))) as any
  const statusCode = json?.base_resp?.status_code
  if (typeof statusCode === 'number' && statusCode !== 0) {
    throw new MiniMaxError(statusCode, json?.base_resp?.status_msg || 'MiniMax API error')
  }
  if (!res.ok) {
    throw new MiniMaxError(res.status, json?.base_resp?.status_msg || res.statusText || 'MiniMax request failed')
  }
  return json as T
}

/** Token Plan quota — GET /v1/token_plan/remains */
export async function fetchTokenPlanRemains(): Promise<TokenPlanRemains | null> {
  try {
    const { apiKey, baseUrl } = await getConfig()
    const res = await fetch(`${baseUrl}/v1/token_plan/remains`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
    })
    const json = (await res.json().catch(() => ({}))) as TokenPlanRemains
    if (!res.ok || (json.base_resp?.status_code && json.base_resp.status_code !== 0)) {
      return null
    }
    return json
  } catch {
    return null
  }
}

// ============ 音乐生成 ============

export interface MusicResult {
  data?: {
    audio?: string
    audio_url?: string
  }
  extra_info?: {
    music_duration?: number
    duration?: number
  }
}

export function generateMusic(payload: Record<string, unknown>) {
  return minimaxFetch<MusicResult>('/v1/music_generation', {
    response_format: 'url',
    ...payload,
  })
}

export async function generateLyrics(input: {
  mode: 'write_full_song' | 'edit'
  prompt?: string
  lyrics?: string
  title?: string
}) {
  const { apiKey, baseUrl } = await getConfig()
  const res = await fetch(`${baseUrl}/v1/lyrics_generation`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(input),
  })

  const json = (await res.json().catch(() => ({}))) as any
  const statusCode = json?.base_resp?.status_code
  if (typeof statusCode === 'number' && statusCode !== 0) {
    throw new MiniMaxError(statusCode, json?.base_resp?.status_msg || 'Lyrics generation failed')
  }
  if (!res.ok) {
    throw new MiniMaxError(res.status, json?.base_resp?.status_msg || 'Lyrics generation failed')
  }
  return json
}

// ============ 图片生成 ============

export interface ImageGenerationResult {
  data?: {
    image_urls?: string[]
    image_base64?: string[]
  }
  base_resp?: { status_code: number; status_msg: string }
}

export function generateImage(payload: Record<string, unknown>) {
  return minimaxFetch<ImageGenerationResult>('/v1/image_generation', {
    response_format: 'url',
    n: 1,
    prompt_optimizer: true,
    ...payload,
  })
}

export async function optimizeImagePrompt(
  input: { prompt: string; scene?: string; aspectRatio?: string; aspect_ratio?: string },
  meta?: { event?: any; userId?: string },
): Promise<{ optimized: string; notes: string }> {
  const call = await chatCompletion({
    event: meta?.event,
    userId: meta?.userId,
    endpoint: 'image/optimize',
    promptId: IMAGE_PROMPT_OPTIMIZE.id,
    promptVersion: IMAGE_PROMPT_OPTIMIZE.version,
    system: IMAGE_PROMPT_OPTIMIZE.buildSystem(input.scene),
    user: IMAGE_PROMPT_OPTIMIZE.buildUser({
      prompt: input.prompt,
      scene: input.scene,
      // 兼容两种写法：image/optimize 路由历史上传的是 aspect_ratio（下划线），
      // 而函数签名是 aspectRatio —— 之前这个参数静默失效，宽高比从来没传给模型
      aspectRatio: input.aspectRatio || input.aspect_ratio,
    }),
    model: IMAGE_PROMPT_OPTIMIZE.model,
    temperature: IMAGE_PROMPT_OPTIMIZE.temperature,
    maxTokens: IMAGE_PROMPT_OPTIMIZE.maxTokens,
  })

  const parsed = parseOptimizeJson(call.content)
  if (parsed?.optimized) return parsed

  const cleaned = call.content.replace(/^```[\s\S]*?\n|```$/g, '').trim()
  return {
    optimized: cleaned.slice(0, 1500) || input.prompt,
    notes: 'Prompt polished with chat model',
  }
}


/**
 * 批量需求拆解 — 将一句话需求拆解为 4 个不同风格的结构化 prompt
 * 沿用 optimizeImagePrompt 的结构化规范，确保每个 prompt 高质量
 */
export async function decomposePromptToBatch(
  input: { prompt: string; scene?: string; aspectRatio?: string; aspect_ratio?: string },
  meta?: { event?: any; userId?: string },
): Promise<{ prompts: Array<{ style: string; prompt: string; colorMood: string }>; notes: string }> {
  const call = await chatCompletion({
    event: meta?.event,
    userId: meta?.userId,
    endpoint: 'image/generate-batch:decompose',
    promptId: IMAGE_PROMPT_BATCH.id,
    promptVersion: IMAGE_PROMPT_BATCH.version,
    system: IMAGE_PROMPT_BATCH.buildSystem(input.scene),
    user: IMAGE_PROMPT_BATCH.buildUser({
      prompt: input.prompt,
      scene: input.scene,
      aspectRatio: input.aspectRatio || input.aspect_ratio,
    }),
    model: IMAGE_PROMPT_BATCH.model,
    temperature: IMAGE_PROMPT_BATCH.temperature,
    maxTokens: IMAGE_PROMPT_BATCH.maxTokens,
  })

  const parsed = parseBatchJson(call.content)
  if (parsed) return parsed

  // 兜底：模型没按 JSON 输出时，把原需求当单一方向，至少能出图
  return {
    prompts: [{ style: '默认', prompt: input.prompt, colorMood: 'neutral' }],
    notes: '使用原始需求生成（拆解服务暂不可用）',
  }
}

/**
 * 解析批量拆解 JSON 输出
 */
function parseBatchJson(text: string): { prompts: Array<{ style: string; prompt: string; colorMood: string }>; notes: string } | null {
  const match = text.match(/\{[\s\S]*\}/)
  if (!match) return null
  try {
    const obj = JSON.parse(match[0])
    if (Array.isArray(obj.prompts) && obj.prompts.length >= 1) {
      return {
        prompts: obj.prompts.map((p: any) => ({
          style: String(p.style || '风格').trim(),
          prompt: String(p.prompt || '').trim().slice(0, 1500),
          colorMood: String(p.colorMood || 'neutral').trim(),
        })).slice(0, 4),
        notes: String(obj.notes || '已生成多种风格方案').trim(),
      }
    }
  } catch {
    // ignore
  }
  return null
}

// ============ Cover 翻唱 ============

export async function coverPreprocess(input: { audio: string }) {
  const { apiKey, baseUrl } = await getConfig()
  const res = await fetch(`${baseUrl}/v1/cover_generation/preprocess`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(input),
  })
  return res.json()
}

export async function generateCover(payload: Record<string, unknown>) {
  const { apiKey, baseUrl } = await getConfig()
  const res = await fetch(`${baseUrl}/v1/cover_generation`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
  })
  return res.json()
}

// ============ 工具函数 ============

// sceneSystemHint 已移到 ../prompts/image-prompts.ts（prompt 需要版本化）

function parseOptimizeJson(text: string): { optimized: string; notes: string } | null {
  const match = text.match(/\{[\s\S]*\}/)
  if (!match) return null
  try {
    const obj = JSON.parse(match[0])
    if (typeof obj.optimized === 'string' && obj.optimized.trim()) {
      return {
        optimized: String(obj.optimized).trim().slice(0, 1500),
        notes: String(obj.notes || 'Prompt optimized').trim(),
      }
    }
  } catch {
    // ignore
  }
  return null
}

export function extractAudioPayload(result: MusicResult): { url?: string; hex?: string; durationMs: number } {
  const durationMs = Number(result?.extra_info?.music_duration || result?.extra_info?.duration || 0)
  const candidates = [
    result?.data?.audio,
    result?.data?.audio_url,
    result?.audio,
    result?.url,
    result?.data?.url,
  ].filter((v): v is string => typeof v === 'string' && v.length > 0)

  for (const value of candidates) {
    if (value.startsWith('http://') || value.startsWith('https://')) {
      return { url: value, durationMs }
    }
  }
  const hex = candidates.find((v) => !v.startsWith('http'))
  if (hex) return { hex, durationMs }
  return { durationMs }
}

export function mapMiniMaxErrorMessage(code: number, msg: string): string {
  const map: Record<number, string> = {
    1002: 'Too many requests, please try again in about 1 minute',
    1004: 'API authentication failed, please check your API key',
    1008: 'MiniMax account balance insufficient, please top up or switch to pay-as-you-go key',
    1026: 'Content triggered safety review, please modify your prompt and try again',
    2013: 'Invalid request parameters',
    2049: 'API key invalid or does not match region',
    2056: 'Token plan quota exhausted',
  }
  return map[code] || msg || `MiniMax error ${code}`
}

export async function resolveMiniMaxUserMessage(code: number, msg: string): Promise<string> {
  return mapMiniMaxErrorMessage(code, msg)
}
