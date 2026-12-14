/**
 * 场景推荐校验 单测
 *
 * 模型返回的 JSON 不能直接信：可能给不存在的场景 id、可能给该场景
 * 根本不支持的画风、也可能给会在 i2i 下失效的画风。
 * 这些都必须被丢掉，且不能让前端拿到无效值。
 */
import { describe, expect, it } from 'vitest'
import { IMAGE_SCENARIOS, IMAGE_STYLES } from '../utils/imageScenarios'
import { safeStylesFor, parseSuggestion, normalizeSuggestion } from '../utils/scenarioSuggest'

const first = IMAGE_SCENARIOS[0]
const refScenarios = IMAGE_SCENARIOS.filter((s) => s.needReference)

describe('safeStylesFor', () => {
  it('返回的画风一定属于该场景的 styles', () => {
    for (const sc of IMAGE_SCENARIOS) {
      for (const id of safeStylesFor(sc)) {
        expect(sc.styles, `${sc.id} 不支持 ${id}`).toContain(id)
      }
    }
  })

  it('每个场景至少有一个可用画风（否则推荐出来是空的）', () => {
    for (const sc of IMAGE_SCENARIOS) {
      expect(safeStylesFor(sc).length, sc.id).toBeGreaterThan(0)
    }
  })

  it('需要参考图的场景只给 i2iSafe 画风', () => {
    expect(refScenarios.length).toBeGreaterThan(0)
    for (const sc of refScenarios) {
      for (const id of safeStylesFor(sc)) {
        const style = IMAGE_STYLES.find((s) => s.id === id)!
        expect(style.i2iSafe, `${sc.id} 推荐了非 i2iSafe 的 ${id}`).not.toBe(false)
      }
    }
  })
})

describe('parseSuggestion', () => {
  it('能从纯 JSON 里取字段', () => {
    const r = parseSuggestion('{"scenarioId":"birthday","styleIds":["watercolor"],"reason":"a birthday"}')
    expect(r.scenarioId).toBe('birthday')
    expect(r.styleIds).toEqual(['watercolor'])
    expect(r.reason).toBe('a birthday')
  })

  it('能穿过 markdown 围栏', () => {
    const fence = String.fromCharCode(96).repeat(3)
    const raw = fence + 'json\n{"scenarioId":"pet","styleIds":["photo"],"reason":"x"}\n' + fence
    expect(parseSuggestion(raw).scenarioId).toBe('pet')
  })

  it('没有 JSON 时返回空对象', () => {
    expect(parseSuggestion('sorry, I cannot help')).toEqual({})
  })

  it('styleIds 里的非字符串被丢掉', () => {
    const r = parseSuggestion('{"scenarioId":"birthday","styleIds":["watercolor",1,null,"oil"]}')
    expect(r.styleIds).toEqual(['watercolor', 'oil'])
  })
})

describe('normalizeSuggestion', () => {
  it('合法输出原样通过', () => {
    const r = normalizeSuggestion('{"scenarioId":"birthday","styleIds":["watercolor"],"reason":"a birthday"}')
    expect(r).not.toBeNull()
    expect(r!.scenarioId).toBe('birthday')
    expect(r!.styleIds).toEqual(['watercolor'])
  })

  it('模型编了不存在的场景 → null（前端回退手动选择）', () => {
    expect(normalizeSuggestion('{"scenarioId":"made-up-scene","styleIds":["photo"]}')).toBeNull()
  })

  it('大写 id 也能识别', () => {
    const r = normalizeSuggestion('{"scenarioId":"BIRTHDAY","styleIds":["photo"]}')
    expect(r?.scenarioId).toBe('birthday')
  })

  it('不给该场景支持的画风会被过滤掉', () => {
    const sc = IMAGE_SCENARIOS.find((s) => !s.styles.includes('cartoon')) || first
    const r = normalizeSuggestion(JSON.stringify({ scenarioId: sc.id, styleIds: ['not-a-style', 'cartoon'] }))
    expect(r).not.toBeNull()
    expect(r!.styleIds).not.toContain('not-a-style')
    if (!sc.styles.includes('cartoon')) expect(r!.styleIds).not.toContain('cartoon')
  })

  it('画风全非法时用该场景首选兜底（不留空数组）', () => {
    const r = normalizeSuggestion('{"scenarioId":"birthday","styleIds":["nope","nope2"]}')
    expect(r!.styleIds.length).toBe(1)
    expect(safeStylesFor(IMAGE_SCENARIOS.find((s) => s.id === 'birthday')!)).toContain(r!.styleIds[0])
  })

  it('最多返回 3 个画风', () => {
    const all = safeStylesFor(first)
    const r = normalizeSuggestion(JSON.stringify({ scenarioId: first.id, styleIds: all }))
    expect(r!.styleIds.length).toBeLessThanOrEqual(3)
  })

  it('空输入 → null', () => {
    expect(normalizeSuggestion('')).toBeNull()
    expect(normalizeSuggestion('{}')).toBeNull()
  })
})

describe('推荐接口的守卫（源码级）', () => {
  const src = () => require('node:fs').readFileSync('server/api/cards/suggest.post.ts', 'utf8')

  it('要求登录 + 只做速率限制，不占创作额度', () => {
    const s = src()
    expect(s).toContain('statusCode: 401')
    expect(s).toContain('rateLimitMiddleware')
    expect(s).not.toContain('consumeDailyQuota')
  })

  it('失败不报错，返回 suggestion: null 让前端手动选', () => {
    const s = src()
    expect(s).toContain('suggestion: null')
  })
})
