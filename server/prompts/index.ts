/**
 * 全站 prompt 注册表
 *
 * 目的：一处看全所有 prompt 与版本号，改 prompt 时不会漏。
 * `tests/llm-observability.test.ts` 会断言：
 *   1) 每个 prompt 都有 id / version / buildSystem / buildUser
 *   2) 路由里不再出现内联的 system prompt（防止退回散装写法）
 */

import { CARD_MESSAGE_PROMPT } from './card-message'
import { IMAGE_PROMPT_OPTIMIZE, IMAGE_PROMPT_BATCH, sceneSystemHint } from './image-prompts'
import { HELP_ANSWER_PROMPT } from './help-answer'
import { SCENARIO_SUGGEST_PROMPT } from './scenario-suggest'

export { CARD_MESSAGE_PROMPT, CARD_MESSAGE_EXAMPLE_HEADER, sanitizeCardMessage } from './card-message'
export type { CardMessageInput } from './card-message'
export { IMAGE_PROMPT_OPTIMIZE, IMAGE_PROMPT_BATCH, sceneSystemHint } from './image-prompts'
export { HELP_ANSWER_PROMPT } from './help-answer'
export type { HelpAnswerInput } from './help-answer'
export { SCENARIO_SUGGEST_PROMPT } from './scenario-suggest'
export type { ScenarioSuggestInput, ScenarioOption } from './scenario-suggest'
export type { ImagePromptOptimizeInput, ImagePromptBatchInput } from './image-prompts'

export const ALL_PROMPTS = [
  CARD_MESSAGE_PROMPT,
  IMAGE_PROMPT_OPTIMIZE,
  IMAGE_PROMPT_BATCH,
  HELP_ANSWER_PROMPT,
  SCENARIO_SUGGEST_PROMPT,
] as const

export type RegisteredPromptId = (typeof ALL_PROMPTS)[number]['id']
