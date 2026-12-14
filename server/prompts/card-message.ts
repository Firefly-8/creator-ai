/**
 * 贺卡祝词 prompt（`image/message` 用）
 *
 * 为什么抽出来并带版本号：
 *   这个 prompt 之前是内联在路由文件里的字符串，改完无法回归、无法对比。
 *   版本号会写进 `llm_calls.prompt_version`，以后能按版本看
 *   延迟 / 失败率 / 输出长度分布。
 *
 * 改这里的文本必须同步递增 `version` —— `tests/llm-observability.test.ts` 会检查。
 */

export interface CardMessageInput {
  /** 场景英文名，如 Birthday */
  occasionLabel: string
  /** 场景一句话说明，如 For a birthday, any age */
  occasionDesc: string
  /** 收礼人称呼（模型必须原样使用，不许改写） */
  name?: string
  /** 用户补充的细节 */
  extra?: string
  /**
   * 检索到的同场景优质文案（few-shot）。
   *
   * 现在恒为空 —— 真实用户留言实测只有 8 条（2026-12-14 查生产 D1），
   * 从 8 条里挑 3 条做 few-shot 等于没检索，还可能把测试措辞混进来。
   * 等累计到约 300 条再打开，见 docs/rag-llm-practice-plan.md。
   */
  examples?: string[]
}

/**
 * few-shot 的引导语 —— 与 system 分开，方便 RAG 打开/关闭时对比
 */
export const CARD_MESSAGE_EXAMPLE_HEADER =
  'Here are messages other people wrote for this same occasion. Match the warmth and tone, but write something new:'

export const CARD_MESSAGE_PROMPT = {
  id: 'card-message',
  /**
   * 1.0.0 — 抽出版本化，few-shot 恒为空
   * 1.1.0 — 打开检索增强：注入同场景 top-3 示例（`server/rag/cardMessages.ts`）
   *
   * 版本号会落进 `llm_calls.prompt_version`，所以「打开示例之后输出变好了吗」
   * 可以按版本对比，而不是凭感觉。
   */
  version: '1.1.0',
  model: 'MiniMax-M3',
  temperature: 0.8,
  maxTokens: 120,

  buildSystem(): string {
    return [
      'You write short messages for greeting cards.',
      'Rules:',
      '- Write in English only.',
      '- One or two sentences, warm and personal, like a family member would say.',
      "- Use the person's name naturally if it fits. NEVER misspell or change the name.",
      '- No emoji, no markdown, no quotation marks, no signature.',
      '- Maximum 140 characters.',
      '- Output ONLY the message text.',
    ].join('\n')
  },

  buildUser(input: CardMessageInput): string {
    const parts: string[] = [`Occasion: ${input.occasionLabel} (${input.occasionDesc}).`]
    if (input.name) parts.push(`Their name (use exactly): ${input.name}`)
    if (input.extra) parts.push(`A detail about them: ${input.extra}`)

    const examples = (input.examples || [])
      .map((e) => String(e || '').trim())
      .filter((e) => e.length > 0)
      .slice(0, 5)
    if (examples.length > 0) {
      parts.push(CARD_MESSAGE_EXAMPLE_HEADER)
      examples.forEach((ex, i) => parts.push(`${i + 1}. ${ex}`))
    }

    parts.push('Write the message.')
    return parts.join('\n')
  },
}

/**
 * 清理模型输出：去 markdown 围栏、去引号、压空白、截断
 *
 * 模型偶尔会把整段包进代码块或者加引号，卡面上不能带这些。
 */
export function sanitizeCardMessage(raw: string): string {
  return String(raw || '')
    .replace(/^```[\s\S]*?\n|```$/g, '')
    .replace(/^["'“”\s]+|["'“”\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
}
