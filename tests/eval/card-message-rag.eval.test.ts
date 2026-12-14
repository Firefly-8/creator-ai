/**
 * F1 检索评测（评测集就是回归测试）
 *
 * 这个文件回答两个不同的问题，别混在一起看：
 *
 *   A. 生产路径命中率 = 「场景已知（用户自己选的）时，注入的示例是否都来自本场景」
 *      —— 这条必须 100%，否则等于把别的场合的祝词塞进 prompt。
 *
 *   B. 跨场景改写鲁棒性 = 「只给一句自然语言，能不能猜对场合」
 *      —— **这不是 F1 的职责**（猜场合是 F3 的 LLM 任务），
 *      这里量它是为了留一条基线，作为「什么时候该换 embedding」的触发依据。
 *      2026-12-14 实测 hit@1 = 0.57：词法检索对改写不鲁棒
 *      （"retiring" 对不上 "Retirement"、"passed away" 对不上 "In loving memory"）。
 *
 * ⚠️ 样本量声明：语料 46 条、评测 query 14 条。这个规模的数字只能当**基线**，
 *    不能当「检索质量达标」的证据。语料到千条级再谈调参。
 */
import { describe, expect, it } from 'vitest'
import { IMAGE_SCENARIOS } from '../../utils/imageScenarios'
import { buildCardMessageCorpus, KNOWN_PERSONAL_NAMES, retrieveCardMessageExamples } from '../../server/rag'

const corpus = buildCardMessageCorpus().entries

describe('A · 生产路径（场景已知）', () => {
  it('注入的示例必须全部来自请求场景', () => {
    const scenarios = IMAGE_SCENARIOS.filter((s) => (s.presetMessages || []).length > 0)
    expect(scenarios.length).toBeGreaterThanOrEqual(14)

    for (const s of scenarios) {
      const out = retrieveCardMessageExamples({
        scenarioId: s.id,
        label: s.label,
        desc: s.desc,
        extra: 'wishing them all the best today',
        k: 3,
        corpus,
      })
      expect(out.length).toBeGreaterThan(0)
      for (const e of out) {
        expect(e.scenario).toBe(s.id)
        expect(e.text.length).toBeLessThanOrEqual(140)
        for (const name of KNOWN_PERSONAL_NAMES) expect(e.text).not.toContain(name)
      }
    }
  })

  it('返回条数不超过该场景实际候选数', () => {
    const byScenario = new Map<string, number>()
    for (const e of corpus) byScenario.set(e.scenario, (byScenario.get(e.scenario) || 0) + 1)
    for (const [scenario, count] of byScenario) {
      const out = retrieveCardMessageExamples({ scenarioId: scenario, k: 5, corpus })
      expect(out.length).toBeLessThanOrEqual(count)
      expect(out.length).toBeLessThanOrEqual(5)
    }
  })

  it('收礼人名字不会被注入（同名条目不进示例）', () => {
    const out = retrieveCardMessageExamples({
      scenarioId: 'milestone',
      label: 'Milestone',
      extra: 'seventy years young',
      excludeName: 'Margaret',
      k: 3,
      corpus,
    })
    for (const e of out) expect(e.text.toLowerCase()).not.toContain('margaret')
  })
})

describe('B · 跨场景改写鲁棒性（基线，不是 F1 的验收指标）', () => {
  const CASES: Array<{ q: string; expect: string[] }> = [
    { q: 'my mum turns 70 next week, she loves gardening', expect: ['milestone', 'birthday'] },
    { q: 'she is retiring after forty years at the plant', expect: ['retirement'] },
    { q: 'our first baby is coming home from the hospital', expect: ['new-baby'] },
    { q: 'he finally finished his degree', expect: ['graduation'] },
    { q: 'thank you for helping us move house', expect: ['thank-you'] },
    { q: 'she is in hospital, hope she gets better soon', expect: ['get-well'] },
    { q: 'our grandfather passed away last night', expect: ['sympathy'] },
    { q: 'christmas dinner at our place this year', expect: ['christmas'] },
    { q: 'easter egg hunt with the kids', expect: ['easter'] },
    { q: 'diwali lights and sweets with the family', expect: ['diwali'] },
    { q: 'lunar new year reunion dinner', expect: ['lunar-new-year'] },
    { q: 'my daughter is getting married in june', expect: ['wedding'] },
    { q: 'happy hanukkah, may your lights shine', expect: ['hanukkah'] },
    { q: 'thanks for everything you did for me', expect: ['thank-you'] },
  ]

  it('hit@1 / hit@3 不低于实测基线（防回退）', () => {
    let hit1 = 0
    let hit3 = 0
    for (const c of CASES) {
      const out = retrieveCardMessageExamples({
        scenarioId: '',
        label: '',
        extra: c.q,
        k: 3,
        corpus,
        restrictToScenario: false,
      })
      if (out[0] && c.expect.includes(out[0].scenario)) hit1 += 1
      if (out.some((e) => c.expect.includes(e.scenario))) hit3 += 1
    }
    const rate1 = hit1 / CASES.length
    const rate3 = hit3 / CASES.length
    // 2026-12-14 实测 0.57 / 0.57；这里锁成下限，掉下去说明打分逻辑被改坏了
    expect(rate1).toBeGreaterThanOrEqual(0.5)
    expect(rate3).toBeGreaterThanOrEqual(0.5)
  })

  it('完全无关的问题不会硬塞示例（拒答基线）', () => {
    const out = retrieveCardMessageExamples({
      scenarioId: '',
      label: '',
      extra: 'how do i cancel my subscription',
      k: 3,
      corpus,
      restrictToScenario: false,
    })
    const topScore = out[0]?.score ?? 0
    // 词法层能给的唯一保证是「分数很低」，而不是「返回空」——
    // 阈值拒答这件事属于 F2（帮助问答），这里只记录事实
    expect(topScore).toBeLessThan(3)
  })
})
