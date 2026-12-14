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
        // examples: 留空。RAG 的 few-shot 入口已经留好，但真实用户留言实测只有 8 条，
        // 现在打开检索没有意义（见 docs/rag-llm-practice-plan.md）。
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
