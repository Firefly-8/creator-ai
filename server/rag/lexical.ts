/**
 * 极简词法检索内核（BM25 + 稀疏余弦）
 *
 * 为什么先做词法、不做向量（2026-12-14）：
 *   本项目语料 46 条预置祝词，全部 < 140 字符。这个量级下：
 *     - 向量检索要新增 Workers AI 绑定 + 一次部署 + 一次离线索引
 *     - 词法检索零基础设施、延迟微秒级、**结果可解释**（能说清为什么排第一）
 *   而且检索质量在 46 条上根本无法证明比 BM25 好 —— 先练链路与评测，
 *   等语料过千条再换 embedding，换的时候只替换 `similarity` 与 `scoreDoc`。
 *
 * 这里的实现刻意不引依赖：workerd 里跑，包体越小越好。
 */

/** 英文虚词 —— 不参与打分，否则 "you/for/the" 会把所有条目拉平 */
const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'but', 'by', 'can', 'could',
  'did', 'do', 'does', 'for', 'from', 'had', 'has', 'have', 'he', 'her', 'his',
  'how', 'i', 'if', 'in', 'is', 'it', 'its', 'just', 'may', 'me', 'more', 'my',
  'no', 'not', 'of', 'on', 'or', 'our', 'out', 'she', 'so', 'that', 'the',
  'their', 'them', 'then', 'there', 'these', 'they', 'this', 'to', 'up', 'us',
  'was', 'we', 'were', 'what', 'when', 'which', 'who', 'will', 'with', 'would',
  'you', 'your', 'yours',
])

/**
 * 分词：小写 → 去标点 → 去虚词 → 去单字符 → 去复数词尾
 *
 * 为什么去复数词尾而不是做完整 stemming：语料只有 46 条，完整词干化会
 * 引入边界情况（"loved" vs "love" vs "lovely"），收益不抵复杂度。
 * 这里只处理最常见的 -s，够用且行为可预测。
 */
export function tokenize(text: string): string[] {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/'s\b/g, '')
    .split(/\s+/)
    .map((t) => t.replace(/^'+|'+$/g, ''))
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map((t) => (t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t))
    .filter((t) => t.length > 1)
}

export interface LexicalDoc {
  id: string
  text: string
}

interface IndexedDoc {
  id: string
  /** term → 词频 */
  tf: Map<string, number>
  length: number
}

export interface LexicalIndex {
  docs: IndexedDoc[]
  byId: Map<string, IndexedDoc>
  /** term → 含该词的文档数 */
  df: Map<string, number>
  avgLength: number
  size: number
}

/**
 * 建索引（一次性、内存态）
 *
 * 46 条语料建索引是微秒级；即使到 2000 条也在毫秒级，
 * 所以不需要缓存到 KV/D1 —— 每次请求建一次反而更简单、无失效问题。
 */
export function buildLexicalIndex(docs: LexicalDoc[]): LexicalIndex {
  const indexed: IndexedDoc[] = []
  const df = new Map<string, number>()

  for (const d of docs) {
    const tokens = tokenize(d.text)
    const tf = new Map<string, number>()
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1)
    for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1)
    indexed.push({ id: d.id, tf, length: tokens.length })
  }

  const total = indexed.reduce((n, d) => n + d.length, 0)
  return {
    docs: indexed,
    byId: new Map(indexed.map((d) => [d.id, d])),
    df,
    avgLength: indexed.length ? total / indexed.length : 0,
    size: indexed.length,
  }
}

const K1 = 1.2
const B = 0.75

/**
 * BM25 打分
 *
 * 选 BM25 而不是「命中关键词个数」：祝词都是短句，命中数会把
 * "Thinking of you" 这种通用句和场景专有句打平（都只命中 1~2 个词）。
 * BM25 会给罕见词（Christmas / Retirement）更高权重，正好是我们想要的。
 */
export function scoreDoc(index: LexicalIndex, docId: string, queryTokens: string[]): number {
  const doc = index.byId.get(docId)
  if (!doc || doc.length === 0) return 0

  const unique = Array.from(new Set(queryTokens))
  let score = 0
  for (const term of unique) {
    const tf = doc.tf.get(term)
    if (!tf) continue
    const df = index.df.get(term) || 0
    const idf = Math.log(1 + (index.size - df + 0.5) / (df + 0.5))
    score += idf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * doc.length) / (index.avgLength || 1))))
  }
  return score
}

/** 稀疏向量余弦（词频，用于 MMR 判断「两条祝词是否在说同一件事」） */
export function cosineSimilarity(a: string, b: string): number {
  const ta = new Map<string, number>()
  for (const t of tokenize(a)) ta.set(t, (ta.get(t) || 0) + 1)
  const tb = new Map<string, number>()
  for (const t of tokenize(b)) tb.set(t, (tb.get(t) || 0) + 1)

  let dot = 0
  for (const [t, v] of ta) dot += v * (tb.get(t) || 0)
  if (dot === 0) return 0

  let na = 0
  for (const v of ta.values()) na += v * v
  let nb = 0
  for (const v of tb.values()) nb += v * v
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}
