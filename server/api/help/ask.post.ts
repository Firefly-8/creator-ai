/**
 * POST /api/help/ask — 帮助中心问答
 *
 * 流程刻意分成两段：
 *   1) 先做关键词检索。**检索不到就直接拒答** —— 不调模型。
 *      这一步省额度，也避免"拿不相关的事实硬编一个答案"。
 *   2) 只有检索有把握才调模型，并把检索到的事实作为唯一上下文。
 *   模型挂了的话，直接返回检索到的原文（不编、也不让用户对着报错）。
 *
 * ⚠️ 为什么**不扣**用户的 text 额度：
 *   免费档每天只有 3~10 次 text 额度，而这份额度是给「写贺卡祝词」用的。
 *   如果问「能印多大」也要扣一次，用户问三个问题就没法让 AI 写祝词了 ——
 *   帮助问答是降低客服成本的功能，不该抢创作额度。
 *   防滥用改用 KV 速率限制（10 次/分钟 + 100 次/小时）。
 *
 * 为什么不回答就调模型：
 *   这个产品的规则有大量反直觉细节（注册累计 3 次不重置、免费 1024px 带水印、
 *   承诺 16×20 实际导不出）。模型只靠训练知识一定会答错 —— 拒答比胡答好。
 */
import { defineEventHandler, readBody, createError } from 'h3'
import { searchHelpFacts, hasConfidentMatch } from '../../../utils/helpSearch'
import { chatCompletion } from '../../utils/minimax'
import { HELP_ANSWER_PROMPT } from '../../prompts'
import { getDecryptedApiKey } from '../../utils/secureConfig'
import { rateLimitMiddleware } from '../../utils/rate-limit'
import { recordGenerationFailure } from '../../utils/failure-monitor'

const NO_MATCH_ANSWER =
  "I'm not sure about that one — it isn't covered in the help pages. Use the feedback form and we'll get back to you."

export default defineEventHandler(async (event) => {
  const auth = event.context.auth
  if (!auth?.uid) throw createError({ statusCode: 401 })

  const body = await readBody(event).catch(() => ({}) as any)
  const question = String(body?.question || '').trim().slice(0, 300)
  if (!question) throw createError({ statusCode: 400, statusMessage: 'question is required' })

  // 只做速率限制，不消耗创作额度
  await rateLimitMiddleware(event, 'api')

  const matches = searchHelpFacts(question, 3)

  // 检索没把握 → 直接拒答，不烧额度、不调模型
  if (!hasConfidentMatch(matches)) {
    return { answer: NO_MATCH_ANSWER, sources: [], grounded: false }
  }

  const sources = matches.map((m) => ({
    id: m.fact.id,
    question: m.fact.question,
    category: m.fact.category,
  }))

  const apiKey = await getDecryptedApiKey()
  if (!apiKey) {
    throw createError({ statusCode: 503, statusMessage: 'Help service is not configured' })
  }

  try {
    const call = await chatCompletion({
      event,
      userId: auth.uid,
      endpoint: 'help/ask',
      promptId: HELP_ANSWER_PROMPT.id,
      promptVersion: HELP_ANSWER_PROMPT.version,
      system: HELP_ANSWER_PROMPT.buildSystem(),
      user: HELP_ANSWER_PROMPT.buildUser({
        question,
        facts: matches.map((m) => ({ question: m.fact.question, answer: m.fact.answer })),
      }),
      model: HELP_ANSWER_PROMPT.model,
      temperature: HELP_ANSWER_PROMPT.temperature,
      maxTokens: HELP_ANSWER_PROMPT.maxTokens,
    })

    const answer = call.content.trim()
    // 模型偶尔会返回空 —— 兜到原文，别让用户看到空白
    return {
      answer: answer || matches[0].fact.answer,
      sources,
      grounded: true,
    }
  } catch (err) {
    await recordGenerationFailure(event, {
      userId: auth.uid,
      endpoint: 'help/ask',
      error: err,
    }).catch((e) => console.error('[failure-monitor] 记录失败出错:', e))

    // 降级：直接给检索到的最相关原文，比报错有用
    return {
      answer: matches[0].fact.answer,
      sources,
      grounded: true,
      degraded: true,
    }
  }
})
