/**
 * AI 写贺卡祝词
 *
 * 场景：用户点了「Write it for me」但不想自己动笔。
 * 约束：
 *   - 英文，1~2 句，温暖口语化（写给中老年收卡人，不要太正式）
 *   - 必须正确使用用户输入的名字（我们会把 name 原样给它）
 *   - 不用 emoji、不用 markdown、不加引号
 *   - 长度控制在 140 字符内，贺卡上放得下
 */
import { defineEventHandler, readBody, createError } from 'h3'
import { getDecryptedApiKey } from '../../utils/secureConfig'
import { chatCompletion } from '../../utils/minimax'
import { CARD_MESSAGE_PROMPT, sanitizeCardMessage } from '../../prompts'
import { getScenario } from '../../../utils/imageScenarios'
import { consumeDailyQuota, refundDailyQuota } from '../../utils/daily-usage'
import { recordGenerationFailure } from '../../utils/failure-monitor'
import { envBool } from '../../utils/env'
import { retrieveCardMessageExamples } from '../../rag'

export default defineEventHandler(async (event) => {
  const auth = event.context.auth
  if (!auth?.uid) throw createError({ statusCode: 401 })

  // 写文案也烧 MiniMax 额度 —— 单独一档（text），不跟图片生成抢额度
  await consumeDailyQuota(event, auth.uid, 'text')

  const body = await readBody(event).catch(() => ({}) as any)
  const scenarioId = String(body?.scenario || '')
  const name = String(body?.name || '').trim().slice(0, 60)
  const extra = String(body?.extra || '').trim().slice(0, 200)

  const scenario = getScenario(scenarioId)
  if (!scenario) {
    throw createError({ statusCode: 400, statusMessage: 'Unknown scenario' })
  }

  const apiKey = await getDecryptedApiKey()
  if (!apiKey) {
    throw createError({ statusCode: 503, statusMessage: 'Message service is not configured' })
  }

  // F1 · 检索增强：同场景的优质祝词做 few-shot
  //
  // ⚠️ 语料现状：预置 46 条（15 个场景），真实用户留言 ≈ 0（生产 0 / staging 8 条测试数据）。
  //    也就是说这条链路**通了，但检索质量还谈不上** —— 每个场景只有 3~4 条候选。
  //    开关默认开，可以用 env `RAG_CARD_MESSAGES=0` 关掉做前后对比。
  //    详见 docs/rag-llm-practice-plan.md 的 F1 一节。
  const examples = envBool(event, 'RAG_CARD_MESSAGES', true)
    ? retrieveCardMessageExamples({
        scenarioId: scenario.id,
        label: scenario.label,
        desc: scenario.desc,
        extra,
        excludeName: name,
      }).map((e) => e.text)
    : []

  let message = ''
  try {
    // 统一封装：内部负责鉴权头、错误码归一、token/延迟落 llm_calls
    const call = await chatCompletion({
      event,
      userId: auth.uid,
      endpoint: 'image/message',
      promptId: CARD_MESSAGE_PROMPT.id,
      promptVersion: CARD_MESSAGE_PROMPT.version,
      system: CARD_MESSAGE_PROMPT.buildSystem(),
      user: CARD_MESSAGE_PROMPT.buildUser({
        occasionLabel: scenario.label,
        occasionDesc: scenario.desc,
        name,
        extra,
        examples,
      }),
      model: CARD_MESSAGE_PROMPT.model,
      temperature: CARD_MESSAGE_PROMPT.temperature,
      maxTokens: CARD_MESSAGE_PROMPT.maxTokens,
    })
    message = call.content
  } catch (e) {
    console.error('[image/message] MiniMax 调用失败', e)
    // 失败流水 + 多用户失败告警判定
    // ⚠️ 这里有兜底文案，用户不会看到报错 —— 但上游确实挂了，必须记下来
    await recordGenerationFailure(event, {
      userId: auth.uid,
      endpoint: 'image/message',
      error: e,
    }).catch((err) => console.error('[failure-monitor] 记录失败出错:', err))
    // 兜底：给一条安全的预置祝词，别让用户对着空白
    message = scenario.presetMessages?.[0] || 'Thinking of you today. Have a wonderful day.'
    // 兜底文案不算真的生成了 → 把额度退回去
    await refundDailyQuota(event, auth.uid, 'text')
  }

  // 清理模型可能带上的引号/markdown/多余空白（兜底文案过一次也无害）
  message = sanitizeCardMessage(message)

  return { message, scenario: scenario.id }
})
