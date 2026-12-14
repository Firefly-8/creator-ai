/**
 * 场景与画风推荐 prompt
 *
 * 目的：用户不知道该选哪个场合（19 个场景要过 6 个分组两级导航），
 * 让他用一句话描述，直接落到场景 + 画风。
 *
 * 关键约束（**不能让模型自由发挥**）：
 *   1) scenarioId 必须来自传入的候选清单 —— 模型编一个不存在的 id，
 *      前端就找不到场景。校验在 API 层做。
 *   2) styleIds 必须是**该场景自己支持的画风**，而且要尊重 i2iSafe：
 *      有参考图时部分画风会被压制失效（见 utils/imageScenarios.ts 顶部实测记录）。
 *      所以候选清单里每条场景只列出它安全可用的画风。
 */

export interface ScenarioOption {
  id: string
  label: string
  desc: string
  /** 该场景安全可用的画风 id（已按 i2iSafe 过滤） */
  styles: string[]
}

export interface ScenarioSuggestInput {
  description: string
  options: ScenarioOption[]
}

export const SCENARIO_SUGGEST_PROMPT = {
  id: 'scenario-suggest',
  version: '1.0.0',
  model: 'MiniMax-M3',
  temperature: 0.3,
  maxTokens: 260,

  buildSystem(): string {
    return [
      'You help someone pick a greeting-card occasion and visual style.',
      'Rules:',
      '- Choose exactly ONE scenarioId from the provided list. Never invent an id.',
      '- Choose one to three styleIds, and ONLY from that scenario\'s own styles list.',
      '- The user may describe a person, an occasion, or a feeling. Map it to the closest occasion.',
      '- If the description is vague, pick the most common nearby occasion (birthday) rather than refusing.',
      '- Reply in English, one short sentence for "reason".',
      '- Output JSON only, no markdown:',
      '{"scenarioId":"...","styleIds":["..."],"reason":"one short sentence"}',
    ].join('\n')
  },

  buildUser(input: ScenarioSuggestInput): string {
    const lines: string[] = ['Available occasions:']
    for (const o of input.options) {
      lines.push(`- ${o.id}: ${o.label} — ${o.desc} (styles: ${o.styles.join(', ')})`)
    }
    lines.push('')
    lines.push(`What they said: ${input.description}`)
    lines.push('Pick the occasion and styles.')
    return lines.join('\n')
  },
}
