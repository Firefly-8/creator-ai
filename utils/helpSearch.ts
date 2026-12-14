/**
 * 帮助问答的检索层（关键词打分）
 *
 * 为什么先做关键词而不是向量：
 *   语料只有 18 条事实，而且问题集中在几个高频词（"print"、"watermark"、
 *   "free"、"draft"）。这个量级下关键词打分的准确率不比 embedding 差，
 *   延迟是零、成本是零、还能离线跑单元测试。
 *
 * 什么时候该换成向量：
 *   语料超过 ~100 条，或者用户开始用完全不同的措辞问同一件事
 *   （"how big can my print be" vs "dimensions"）。那时把 searchHelpFacts
 *   换成 embedding 检索即可，调用方不用改。
 */

import { HELP_FACTS, type HelpFact } from './helpFacts'

export interface HelpMatch {
  fact: HelpFact
  score: number
}

/** 低于这个分数就当作没检索到 —— 宁可拒答，也不要拿不相关的事实去编 */
export const HELP_MIN_SCORE = 3

const STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'do', 'does', 'did', 'can',
  'could', 'my', 'i', 'you', 'it', 'this', 'that', 'to', 'of', 'for', 'on',
  'in', 'at', 'and', 'or', 'if', 'how', 'what', 'why', 'when', 'where', 'me',
  'be', 'have', 'has', 'get', 'got', 'with', 'about', 'there', 'any', 'some',
])

function normalize(s: string): string {
  return String(s || '')
    .toLowerCase()
    // 保留 × 和多数字母（16×20 要能匹配）
    .replace(/[^a-z0-9×\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tokenize(s: string): string[] {
  return normalize(s)
    .split(' ')
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
}

/**
 * 检索与问题最相关的事实。
 * 返回按分数降序的候选，分数为 0 的不返回。
 */
export function searchHelpFacts(query: string, limit = 3): HelpMatch[] {
  const q = normalize(query)
  if (!q) return []
  const qTokens = tokenize(query)
  if (qTokens.length === 0) return []

  const scored = HELP_FACTS.map((fact) => {
    let score = 0

    // 关键词命中：短语（"16x20"、"no watermark"）权重更高
    for (const kw of fact.keywords) {
      const k = normalize(kw)
      if (!k) continue
      if (q.includes(k)) score += k.includes(' ') ? 4 : 3
    }

    // 问题文本重叠
    const qWords = new Set(tokenize(fact.question))
    const aWords = new Set(tokenize(fact.answer))
    for (const t of qTokens) {
      if (qWords.has(t)) score += 2
      else if (aWords.has(t)) score += 0.5
    }

    // 完全相同的问句直接顶格
    if (normalize(fact.question) === q) score += 10

    return { fact, score }
  })

  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
}

/** 是否够格交给模型回答（否则直接拒答） */
export function hasConfidentMatch(matches: HelpMatch[]): boolean {
  return matches.length > 0 && matches[0].score >= HELP_MIN_SCORE
}
