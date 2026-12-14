/**
 * RAG 模块入口
 *
 * 导出面刻意很小：语料构建 + 检索。检索层现在用词法（BM25），
 * 换 embedding 时只改 `cardMessages.ts` 的 `scoreDoc` 调用点，
 * 语料与注入格式不动。
 */
export {
  buildCardMessageCorpus,
  CORPUS_MAX_CHARS,
  KNOWN_PERSONAL_NAMES,
  normalizeForDedupe,
  sanitizeCorpusText,
  type CorpusEntry,
  type CorpusSource,
  type CorpusStats,
} from './corpus'

export {
  CARD_MESSAGE_EXAMPLE_K,
  DEFAULT_MMR_LAMBDA,
  getCardMessageCorpus,
  resetCardMessageCorpusCache,
  retrieveCardMessageExamples,
  SAME_SCENARIO_BOOST,
  selectWithMmr,
  type RetrievedExample,
  type RetrieveOptions,
} from './cardMessages'

export { buildLexicalIndex, cosineSimilarity, scoreDoc, tokenize } from './lexical'
