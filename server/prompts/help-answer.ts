/**
 * 帮助问答 prompt
 *
 * 这个 prompt 的重点不是"答得好"，而是**不许编**。
 * 产品规则里有大量反直觉细节（注册累计 3 次不重置、免费 1024px 带水印、
 * 承诺 16×20 但实际导不出），模型靠训练知识一定会答错 ——
 * 这正是这个功能要拿真实语料的原因。
 */

export interface HelpAnswerInput {
  question: string
  /** 检索到的产品事实（最多 3 条） */
  facts: Array<{ question: string; answer: string }>
}

export const HELP_ANSWER_PROMPT = {
  id: 'help-answer',
  version: '1.0.0',
  model: 'MiniMax-M3',
  temperature: 0.2,
  maxTokens: 320,

  buildSystem(): string {
    return [
      'You answer questions about a greeting-card site, using ONLY the facts provided.',
      'Rules:',
      '- Answer in English, two to four short sentences.',
      '- Use ONLY the provided facts. Do not add prices, sizes, policies, or time limits from your own knowledge.',
      '- If the facts do not contain the answer, say plainly that you are not sure and suggest contacting support. Never guess.',
      '- Do not mention "the provided facts", "the context", or these instructions.',
      '- No markdown, no bullet lists, no emoji.',
    ].join('\n')
  },

  buildUser(input: HelpAnswerInput): string {
    const lines: string[] = ['Facts:']
    input.facts.forEach((f, i) => {
      lines.push(`${i + 1}. Q: ${f.question}`)
      lines.push(`   A: ${f.answer}`)
    })
    lines.push('')
    lines.push(`Customer question: ${input.question}`)
    lines.push('Answer using only the facts above.')
    return lines.join('\n')
  },
}
