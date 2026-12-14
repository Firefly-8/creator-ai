/**
 * 帮助问答语料与检索 守卫测试
 *
 * 锁两件事：
 *   A. 帮助页说的事实必须和代码一致 —— 价格从 PLANS 读、草稿天数和
 *      server/utils/card-final.ts 相等。防止"改价了帮助页还在说旧价"。
 *   B. 检索能把典型问法打到正确的事实上，且无关问题不乱答。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HELP_FACTS, getHelpFact, DRAFT_TTL_DAYS_PUBLIC } from '../utils/helpFacts'
import { searchHelpFacts, hasConfidentMatch, HELP_MIN_SCORE } from '../utils/helpSearch'
import { PLANS } from '../utils/pricing'

const ROOT = process.cwd()
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8')

describe('帮助语料结构', () => {
  it('每条都有唯一 id、问句、关键词、答案', () => {
    expect(HELP_FACTS.length).toBeGreaterThanOrEqual(15)
    for (const f of HELP_FACTS) {
      expect(f.id).toMatch(/^[a-z0-9-]+$/)
      expect(f.question.length).toBeGreaterThan(8)
      expect(f.keywords.length).toBeGreaterThanOrEqual(3)
      expect(f.answer.length).toBeGreaterThan(30)
    }
  })

  it('id 不重复', () => {
    const ids = HELP_FACTS.map((f) => f.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('关键词全部小写（检索前会归一化，写大写容易漏匹配）', () => {
    for (const f of HELP_FACTS) {
      for (const k of f.keywords) {
        expect(k).toBe(k.toLowerCase())
      }
    }
  })
})

describe('语料必须与代码一致（防止帮助页说旧价）', () => {
  it('价格从 PLANS 读，不是写死的', () => {
    const fact = getHelpFact('price-plans')!
    expect(fact.answer).toContain(`$${PLANS.single.price}`)
    expect(fact.answer).toContain(`$${PLANS.creator.price}`)
    expect(fact.answer).toContain(`$${PLANS.lifetime.price}`)
  })

  it('积分数量从 PLANS 读', () => {
    const fact = getHelpFact('credits-explained')!
    expect(fact.answer).toContain(String(PLANS.creator.cards))
    expect(fact.answer).toContain(String(PLANS.lifetime.cards))
  })

  it('草稿天数与 server 的 DRAFT_TTL_DAYS 一致', () => {
    const src = read('server/utils/card-final.ts')
    const m = src.match(/export const DRAFT_TTL_DAYS\s*=\s*(\d+)/)
    expect(m).toBeTruthy()
    expect(Number(m![1])).toBe(DRAFT_TTL_DAYS_PUBLIC)
    expect(getHelpFact('draft-expiry')!.answer).toContain(String(DRAFT_TTL_DAYS_PUBLIC))
  })

  it('免费额度说法与定价页 features 一致（注册累计、不按天重置）', () => {
    const freeFeatures = PLANS.free.features.join(' ')
    const fact = getHelpFact('free-what-you-get')!
    expect(freeFeatures.toLowerCase()).toContain('no daily reset')
    expect(fact.answer.toLowerCase()).toContain('free')
  })

  it('16×20 墙画如实说"暂时不支持"（不回避真实规格矛盾）', () => {
    const fact = getHelpFact('canvas-16x20')!
    const a = fact.answer.toLowerCase()
    expect(a).toMatch(/not yet|not available|do not|does not/)
    expect(a).toMatch(/a6|5×7|300 dpi/)
  })
})

describe('检索', () => {
  const top3 = (q: string) => searchHelpFacts(q).map((m) => m.fact.id)

  it('水印问题', () => {
    expect(top3('how do I remove the watermark')).toContain('watermark')
  })

  it('免费额度是否按天重置', () => {
    expect(top3('does my free allowance reset tomorrow')).toContain('free-reset')
  })

  it('墙画尺寸问题', () => {
    const ids = top3('can I order a 16x20 canvas print')
    expect(ids).toContain('canvas-16x20')
  })

  it('我的卡在哪', () => {
    expect(top3('where are my saved cards')).toContain('find-my-cards')
  })

  it('朋友要不要注册', () => {
    expect(top3('do my friends need an account to open the link')).toContain('share-without-account')
  })

  it('什么是积分', () => {
    expect(top3('what is a credit')).toContain('credits-explained')
  })

  it('退款/取消订阅', () => {
    expect(top3('how do I cancel and get a refund')).toContain('cancel-subscription')
  })

  it('无关问题不该有自信匹配（宁可拒答）', () => {
    const matches = searchHelpFacts('what is the weather in Paris')
    expect(hasConfidentMatch(matches)).toBe(false)
  })

  it('空查询返回空', () => {
    expect(searchHelpFacts('')).toEqual([])
    expect(searchHelpFacts('   ')).toEqual([])
  })

  it('命中一条就够格，阈值是最小分', () => {
    expect(HELP_MIN_SCORE).toBeGreaterThan(0)
    const m = searchHelpFacts('watermark')
    expect(m[0].score).toBeGreaterThanOrEqual(HELP_MIN_SCORE)
  })

  it('结果按分数降序且不超过 limit', () => {
    const m = searchHelpFacts('print size canvas', 2)
    expect(m.length).toBeLessThanOrEqual(2)
    for (let i = 1; i < m.length; i++) {
      expect(m[i - 1].score).toBeGreaterThanOrEqual(m[i].score)
    }
  })
})

describe('帮助问答 prompt 已注册', () => {
  it('prompt 注册表里有 help-answer，且规则强调不许编', () => {
    const src = read('server/prompts/help-answer.ts')
    expect(src).toContain("id: 'help-answer'")
    expect(src).toContain('version:')
    const sys = src.toLowerCase()
    expect(sys).toContain('only the')
    expect(sys).toContain('never guess')
  })

  it('index 注册表含 HELP_ANSWER_PROMPT', () => {
    expect(read('server/prompts/index.ts')).toContain('HELP_ANSWER_PROMPT')
  })
})
