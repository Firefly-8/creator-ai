/**
 * 祝词语料构建（F1 检索增强的语料层）
 *
 * 语料从哪来（2026-12-14 实测）：
 *   1) `utils/imageScenarios.ts` 的 `presetMessages` —— 15 个场景 46 条，
 *      < 140 字符，**这是当前唯一可用的语料**
 *   2) `generated_images.meta_json.card` 里的真实用户留言 —— 生产 0 条、
 *      staging 8 条且全是测试数据，**现在索引它等于把测试措辞喂给模型**
 *
 * 所以本模块只做「语料层」，用户留言作为可选入参保留：链路是通的、
 * 有测试覆盖，但调用方暂时不传（见 docs/rag-llm-practice-plan.md 的 300 条触发线）。
 *
 * 清洗规则（每条都有测试）：
 *   - 长度 > 140 字符 → 丢弃（卡面放不下，检索进来也没用）
 *   - 归一化后完全重复 → 丢弃
 *   - 含已知真人名 → 去名后保留（预置语料里混了个 "Margaret"）
 *   - 用户来源的条目含「句中大写词」→ **整条丢弃**
 *     理由：宁可少一条候选，也不能把陌生人的名字检索给另一个用户。
 *     没做 NER，就不假装能脱敏。
 */
import { IMAGE_SCENARIOS, type ImageScenarioDef } from '../../utils/imageScenarios'

/** 卡面能放下的上限 —— 与 `CARD_MESSAGE_PROMPT` 的 140 字符约束一致 */
export const CORPUS_MAX_CHARS = 140

export type CorpusSource = 'preset' | 'user'

export interface CorpusEntry {
  id: string
  text: string
  /** 场景 id，用于元数据过滤与场景先验 */
  scenario: string
  source: CorpusSource
}

export interface CorpusStats {
  kept: number
  droppedTooLong: number
  droppedDuplicate: number
  droppedNameRisk: number
  redactedNames: number
}

/**
 * 已知真人名 —— 只放我们自己在预置语料里写死的名字。
 *
 * 这不是「PII 检测器」，就是一个显式清单：预置语料是我们自己写的，
 * 里面出现过谁的名字我们自己知道。测试会断言这些名字一条都不许出现在检索结果里。
 */
export const KNOWN_PERSONAL_NAMES = ['Margaret', 'Jim', 'MargaretRose']

/** 句中大写词检测：句首大写是正常英文，句中大写更可能是人名 */
const CAPITALIZED_TOKEN = /[A-Z][a-z]{2,}/

export interface SanitizeResult {
  text: string
  redacted: number
  reason?: 'too-long' | 'empty' | 'name-risk'
}

/**
 * 单条文本清洗
 *
 * @param raw 原始文本
 * @param source preset = 我们自己写的（去名后保留）；user = 用户写的（有风险就丢）
 */
export function sanitizeCorpusText(raw: string, source: CorpusSource): SanitizeResult {
  let text = String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!text) return { text: '', redacted: 0, reason: 'empty' }

  // 去已知人名 + 修掉留下的悬空标点（"Happy 70th Birthday, !" → "Happy 70th Birthday!"）
  let redacted = 0
  for (const name of KNOWN_PERSONAL_NAMES) {
    const re = new RegExp('\\s*\\b' + name + '\\b', 'g')
    if (re.test(text)) {
      redacted += 1
      text = text.replace(re, '')
    }
  }
  text = text
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/,\s*([.!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()

  if (!text) return { text: '', redacted, reason: 'empty' }

  // 用户来源：句中出现大写词就整条丢弃。句首那个不算（英文句首必然大写）。
  if (source === 'user') {
    const body = text.replace(/^[^A-Za-z]*[A-Z][a-z]*/, '')
    const sentences = body.split(/[.!?]\s+/)
    for (const s of sentences) {
      if (CAPITALIZED_TOKEN.test(s)) return { text: '', redacted, reason: 'name-risk' }
    }
  }

  if (text.length > CORPUS_MAX_CHARS) return { text: '', redacted, reason: 'too-long' }

  return { text, redacted }
}

/** 去重用的归一化键：小写、去标点、压空白 */
export function normalizeForDedupe(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface UserMessageInput {
  text: string
  /** 该留言所属场景 id */
  scenario: string
}

export interface BuildCorpusOptions {
  /** 覆盖内置场景表（测试用） */
  scenarios?: ImageScenarioDef[]
  /**
   * 真实用户留言。**现在恒为空** —— 生产 0 条、staging 8 条测试数据。
   * 保留入口是为了让「增量索引」这条链路有测试，而不是等有数据了再补。
   */
  userMessages?: UserMessageInput[]
}

export interface BuildCorpusResult {
  entries: CorpusEntry[]
  stats: CorpusStats
}

/**
 * 构建语料
 *
 * 为什么不做 chunking：**一条祝词就是一个 chunk**，它本身就是完整的语义单位。
 * 这是本项目语料天然绕开「切分策略」这个 RAG 最容易做错的部分。
 */
export function buildCardMessageCorpus(opts: BuildCorpusOptions = {}): BuildCorpusResult {
  const scenarios = opts.scenarios || IMAGE_SCENARIOS
  const stats: CorpusStats = {
    kept: 0,
    droppedTooLong: 0,
    droppedDuplicate: 0,
    droppedNameRisk: 0,
    redactedNames: 0,
  }

  const entries: CorpusEntry[] = []
  const seen = new Set<string>()

  const push = (raw: string, scenario: string, source: CorpusSource, idPrefix: string) => {
    const clean = sanitizeCorpusText(raw, source)
    if (clean.redacted > 0) stats.redactedNames += clean.redacted

    if (clean.reason === 'too-long') { stats.droppedTooLong += 1; return }
    if (clean.reason === 'name-risk') { stats.droppedNameRisk += 1; return }
    if (clean.reason === 'empty' || !clean.text) { stats.droppedDuplicate += 0; return }

    const key = normalizeForDedupe(clean.text)
    if (!key) return
    if (seen.has(key)) { stats.droppedDuplicate += 1; return }
    seen.add(key)

    entries.push({
      id: idPrefix + '-' + entries.length,
      text: clean.text,
      scenario,
      source,
    })
    stats.kept += 1
  }

  for (const s of scenarios) {
    for (const m of s.presetMessages || []) push(m, s.id, 'preset', 'preset')
  }
  for (const m of opts.userMessages || []) {
    if (!m?.text || !m?.scenario) continue
    push(m.text, m.scenario, 'user', 'user')
  }

  return { entries, stats }
}
