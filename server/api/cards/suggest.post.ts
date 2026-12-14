/**
 * POST /api/cards/suggest — 一句话推荐场合与画风
 *
 * 设计要点：
 *   1) **不扣创作额度** —— 这是引导用户起步的功能，先扣一次额度会直接劝退。
 *      防滥用走 KV 速率限制。
 *   2) **模型输出必须校验**：scenarioId 不在候选里 → 退化为 null，
 *      前端保持手动选择。绝不让模型编的 id 传到 UI 上。
 *   3) 候选清单按 i2iSafe 过滤画风 —— 有参考图的场景不能推荐会被压制失效的画风。
 */
import { defineEventHandler, readBody, createError } from 'h3'
import { IMAGE_SCENARIOS } from '../../../utils/imageScenarios'
import { normalizeSuggestion, safeStylesFor } from '../../../utils/scenarioSuggest'
import { SCENARIO_SUGGEST_PROMPT } from '../../prompts'
import { chatCompletion } from '../../utils/minimax'
import { rateLimitMiddleware } from '../../utils/rate-limit'
import { getDecryptedApiKey } from '../../utils/secureConfig'
import { recordGenerationFailure } from '../../utils/failure-monitor'

export default defineEventHandler(async (event) => {
  const auth = event.context.auth
  if (!auth?.uid) throw createError({ statusCode: 401 })

  await rateLimitMiddleware(event, 'api')

  const body = await readBody(event).catch(() => ({}) as any)
  const description = String(body?.description || '').trim().slice(0, 240)
  if (description.length < 3) {
    throw createError({ statusCode: 400, statusMessage: 'description is required' })
  }

  const options = IMAGE_SCENARIOS
    .filter((s) => s.id !== 'free')
    .map((s) => ({
      id: s.id,
      label: s.label,
      desc: s.desc,
      styles: safeStylesFor(s),
    }))

  const apiKey = await getDecryptedApiKey()
  if (!apiKey) {
    // 没配置模型时不报错，让前端保持手动选择
    return { suggestion: null, reason: 'unavailable' }
  }

  try {
    const call = await chatCompletion({
      event,
      userId: auth.uid,
      endpoint: 'cards/suggest',
      promptId: SCENARIO_SUGGEST_PROMPT.id,
      promptVersion: SCENARIO_SUGGEST_PROMPT.version,
      system: SCENARIO_SUGGEST_PROMPT.buildSystem(),
      user: SCENARIO_SUGGEST_PROMPT.buildUser({ description, options }),
      model: SCENARIO_SUGGEST_PROMPT.model,
      temperature: SCENARIO_SUGGEST_PROMPT.temperature,
      maxTokens: SCENARIO_SUGGEST_PROMPT.maxTokens,
    })

    // 校验在 utils/scenarioSuggest 里做（可单测）：模型编的 id / 不安全的画风
    // 都会在这里被丢掉；结果无效就返回 null，前端继续手动选择
    const suggestion = normalizeSuggestion(call.content)
    if (!suggestion) return { suggestion: null, reason: 'no_match' }
    return { suggestion }
  } catch (err) {
    await recordGenerationFailure(event, {
      userId: auth.uid,
      endpoint: 'cards/suggest',
      error: err,
    }).catch((e) => console.error('[failure-monitor] 记录失败出错:', e))
    // 推荐失败不影响用户 —— 前端继续手动选
    return { suggestion: null, reason: 'error' }
  }
})
