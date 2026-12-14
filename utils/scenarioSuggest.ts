/**
 * 场景推荐的结果校验 —— 同构模块，可单测，前端也能复用
 *
 * 为什么单独抽出来：
 *   模型返回的 JSON 不能直接信。要校验 scenarioId 真的存在、
 *   styleIds 真的是这个场景支持的画风（还要尊重 i2iSafe）。
 *   这段逻辑埋在处理函数里就只能做源码断言，抽出来后能真跑用例。
 */

import { IMAGE_SCENARIOS, IMAGE_STYLES, type ImageScenarioDef } from './imageScenarios'

export interface SuggestResult {
  scenarioId: string
  styleIds: string[]
  reason: string
}

/**
 * 某个场景可以安全推荐的画风 id
 *
 * 有参考图（needReference）的场景只能给 i2iSafe 的画风 ——
 * 实测 sepia / vintage-postcard 在 i2i 下会失效，impressionist 会改写主体
 * （见 utils/imageScenarios.ts 顶部记录）。
 */
export function safeStylesFor(scenario: ImageScenarioDef): string[] {
  const allowed = new Set(scenario.styles || [])
  return IMAGE_STYLES
    .filter((s) => allowed.has(s.id))
    .filter((s) => (scenario.needReference ? s.i2iSafe !== false : true))
    .map((s) => s.id)
}

/** 从模型输出里抠出 JSON 字段（模型偶尔包 markdown） */
export function parseSuggestion(raw: string): {
  scenarioId?: string
  styleIds?: string[]
  reason?: string
} {
  const m = String(raw || '').match(/\{[\s\S]*\}/)
  if (!m) return {}
  try {
    const obj = JSON.parse(m[0])
    return {
      scenarioId: typeof obj.scenarioId === 'string' ? obj.scenarioId.trim() : undefined,
      styleIds: Array.isArray(obj.styleIds)
        ? obj.styleIds
            .filter((x: unknown) => typeof x === 'string')
            .map((x: string) => x.trim())
            .filter(Boolean)
        : undefined,
      reason: typeof obj.reason === 'string' ? obj.reason.trim().slice(0, 200) : undefined,
    }
  } catch {
    return {}
  }
}

/**
 * 校验并规整。返回 null 表示「这次不给建议」，调用方应回退到手动选择。
 */
export function normalizeSuggestion(
  raw: string,
  scenarios: ImageScenarioDef[] = IMAGE_SCENARIOS,
): SuggestResult | null {
  const parsed = parseSuggestion(raw)
  if (!parsed.scenarioId) return null

  const wanted = parsed.scenarioId.toLowerCase()
  const chosen = scenarios.find((s) => s.id === wanted)
  if (!chosen) return null

  const safe = new Set(safeStylesFor(chosen))
  let styleIds = (parsed.styleIds || []).filter((id) => safe.has(id)).slice(0, 3)

  // 模型没给可用画风时，用该场景的首选画风兜底
  if (styleIds.length === 0) {
    const fallback = safeStylesFor(chosen)[0]
    if (fallback) styleIds = [fallback]
  }

  return {
    scenarioId: chosen.id,
    styleIds,
    reason: parsed.reason || '',
  }
}
