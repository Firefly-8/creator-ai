/**
 * 祝词检索（F1 的检索层）
 *
 * 链路：query(场景 + 用户细节) → BM25 打分 → 场景先验加成 → MMR 去冗余 → top-k
 *
 * 为什么加「场景先验」而不是纯语义检索：
 *   预置语料里跨场景有大量通用句（"Thinking of you" 同时出现在生日、康复、圣诞）。
 *   纯打分会让这些句子挤进任何场景的 few-shot，模型看到的就是几句放之四海皆准的
 *   废话 —— 比不给示例更糟。所以同场景条目乘一个固定加成，让「场景对」优先于
 *   「字面更像」。加成值 1.35 是拍的，但它是显式常量、可测、可调，不是埋在公式里。
 *
 * 为什么加 MMR：
 *   同场景预置语料高度相似（三条圣诞都在说 wishing/joy），直接取 top-3 会让模型
 *   抄同一句。MMR 用稀疏余弦度量重复度，是这里最自然的去冗余手段。
 */
import { buildCardMessageCorpus, type CorpusEntry } from './corpus'
import {
  buildLexicalIndex,
  cosineSimilarity,
  scoreDoc,
  tokenize,
} from './lexical'

/** few-shot 条数上限 —— 与 `CARD_MESSAGE_PROMPT.buildUser` 的 slice(0,5) 对齐 */
export const CARD_MESSAGE_EXAMPLE_K = 3

/** 同场景加成 */
export const SAME_SCENARIO_BOOST = 1.35

/** MMR 的相关性权重：0.7 偏向相关、留 0.3 给多样性 */
export const DEFAULT_MMR_LAMBDA = 0.7

export interface RetrievedExample extends CorpusEntry {
  /** 最终分 = bm25 × 场景先验 */
  score: number
  bm25: number
  prior: number
}

export interface RetrieveOptions {
  scenarioId: string
  /** 场景英文名，进 query */
  label?: string
  /** 场景说明，进 query */
  desc?: string
  /** 用户补充的细节 —— 检索信号最强的一段 */
  extra?: string
  k?: number
  lambda?: number
  /** 覆盖语料（测试用） */
  corpus?: CorpusEntry[]
  /**
   * 是否把候选限制在请求场景内（默认 true）
   *
   * 为什么默认限制：实测（2026-12-14）词法检索在自然语言改写上 hit@1 只有 0.57 ——
   * "she is retiring" 匹配不到 "Retirement"、"passed away" 匹配不到 "In loving memory"。
   * 跨场景乱猜会把**别的场合的祝词**注进 prompt，比不给示例更糟：
   * 用户给 70 岁生日写卡，模型看到三条退休祝词。
   *
   * 所以生产路径先按元数据过滤（场景已知，用户自己选的），场景内再排序；
   * 「从一句话猜场合」是 F3 的 LLM 任务，不是检索层该干的。
   * 关掉它只在评测/诊断时用。
   */
  restrictToScenario?: boolean
  /**
   * 收礼人名字。示例里**绝不能出现这个名字**：
   * 用户给妈妈写卡，示例里却写着别人的名字，模型很可能照抄。
   */
  excludeName?: string
}

/** 语料是模块级单例 —— 46 条，构建一次足够，且天然避免每请求重建 */
let cachedCorpus: CorpusEntry[] | null = null

export function getCardMessageCorpus(): CorpusEntry[] {
  if (!cachedCorpus) cachedCorpus = buildCardMessageCorpus().entries
  return cachedCorpus
}

/** 测试用：清缓存，避免跨用例污染 */
export function resetCardMessageCorpusCache(): void {
  cachedCorpus = null
}

/**
 * 检索同场景 few-shot 示例
 *
 * 返回值可能为空数组 —— 调用方必须能处理「没有示例」的情况（原本就是这样跑的）。
 */
export function retrieveCardMessageExamples(opts: RetrieveOptions): RetrievedExample[] {
  const k = Math.max(0, Math.min(opts.k ?? CARD_MESSAGE_EXAMPLE_K, 5))
  if (k === 0) return []

  const corpus = opts.corpus ?? getCardMessageCorpus()
  if (corpus.length === 0) return []

  const name = String(opts.excludeName || '').trim().toLowerCase()
  const usable = name
    ? corpus.filter((e) => !e.text.toLowerCase().includes(name))
    : corpus
  if (usable.length === 0) return []

  const restrict = opts.restrictToScenario !== false
  const sameScenario = usable.filter((e) => e.scenario === opts.scenarioId)
  // 场景过滤：该场景有候选就只在这个场景里挑
  const candidates = restrict && sameScenario.length > 0 ? sameScenario : usable

  const index = buildLexicalIndex(candidates.map((e) => ({ id: e.id, text: e.text })))
  const queryTokens = tokenize(
    [opts.label, opts.desc, opts.scenarioId.replace(/-/g, ' '), opts.extra].filter(Boolean).join(' '),
  )

  const scored: RetrievedExample[] = candidates.map((entry) => {
    const bm25 = scoreDoc(index, entry.id, queryTokens)
    const prior = entry.scenario === opts.scenarioId ? SAME_SCENARIO_BOOST : 1
    return { ...entry, bm25, prior, score: bm25 * prior }
  })

  const relevant = scored.filter((e) => e.score > 0)
  // 同场景但一个词都没命中的条目（比如 "Forever in our hearts." 不含任何 query 词）
  // 不参与排序，但**用来补足 k**：few-shot 的目的是让模型看到本场景的几种写法，
  // 只给 2 条而本场景明明有 3 条，是白白浪费候选。
  const fillers = scored.filter((e) => e.score === 0 && e.scenario === opts.scenarioId)
  const pool = [...relevant, ...fillers]

  if (pool.length === 0) return []

  return selectWithMmr(pool, k, opts.lambda ?? DEFAULT_MMR_LAMBDA)
}

/**
 * MMR 选择：每轮取「相关度 - 与已选条目的最大相似度」最高的那条
 */
export function selectWithMmr(
  candidates: RetrievedExample[],
  k: number,
  lambda: number,
): RetrievedExample[] {
  if (candidates.length === 0) return []
  const maxScore = Math.max(...candidates.map((c) => c.score), 0) || 1
  const remaining = candidates.slice().sort((a, b) => b.score - a.score)
  const picked: RetrievedExample[] = []

  while (picked.length < k && remaining.length > 0) {
    let bestIdx = 0
    let bestValue = -Infinity

    for (let i = 0; i < remaining.length; i++) {
      const rel = remaining[i].score / maxScore
      let maxSim = 0
      for (const p of picked) {
        const sim = cosineSimilarity(remaining[i].text, p.text)
        if (sim > maxSim) maxSim = sim
      }
      const value = lambda * rel - (1 - lambda) * maxSim
      if (value > bestValue) {
        bestValue = value
        bestIdx = i
      }
    }

    picked.push(remaining[bestIdx])
    remaining.splice(bestIdx, 1)
  }

  return picked
}
