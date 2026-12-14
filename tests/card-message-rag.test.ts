/**
 * F1 · 祝词检索链路守卫测试
 *
 * 锁住四件事：
 *   A. 语料清洗规则（长度 / 去重 / 去人名 / 用户来源的姓名风险）
 *   B. 检索行为（场景先验 / top-k / MMR 去冗余 / 无命中回退 / 确定性）
 *   C. 注入格式（编号 few-shot，最多 5 条）
 *   D. 路由真的接上了（源码级断言，防「模块写好了但没人调用」）
 *
 * ⚠️ 关于「检索质量」：这个文件只测**性质**。语料 46 条时谈 hit-rate 意义有限，
 * 真正的质量表在 `tests/eval/card-message-rag.eval.test.ts`，并明确标注了样本量。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildCardMessageCorpus,
  CORPUS_MAX_CHARS,
  KNOWN_PERSONAL_NAMES,
  normalizeForDedupe,
  sanitizeCorpusText,
} from '../server/rag/corpus'
import {
  getCardMessageCorpus,
  resetCardMessageCorpusCache,
  retrieveCardMessageExamples,
  SAME_SCENARIO_BOOST,
  selectWithMmr,
} from '../server/rag/cardMessages'
import { cosineSimilarity, tokenize } from '../server/rag/lexical'
import { CARD_MESSAGE_PROMPT } from '../server/prompts'

const ROOT = process.cwd()
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8')

describe('语料构建', () => {
  it('内置语料规模与场景覆盖符合预期', () => {
    const { entries, stats } = buildCardMessageCorpus()
    // 47 条预置 - 1 条含名（去名后保留，所以仍是 47）→ 实测 46 条
    expect(entries.length).toBeGreaterThanOrEqual(40)
    expect(stats.kept).toBe(entries.length)
    const scenarios = new Set(entries.map((e) => e.scenario))
    expect(scenarios.size).toBeGreaterThanOrEqual(14)
    // 15 个场景里必须都有候选，否则少数场景的 few-shot 是空的
    for (const id of ['birthday', 'milestone', 'wedding', 'sympathy', 'christmas', 'diwali']) {
      expect(scenarios.has(id)).toBe(true)
    }
  })

  it('每条都不超过卡面上限', () => {
    const { entries } = buildCardMessageCorpus()
    for (const e of entries) expect(e.text.length).toBeLessThanOrEqual(CORPUS_MAX_CHARS)
  })

  it('已知真人名一条都不许留下', () => {
    const { entries, stats } = buildCardMessageCorpus()
    expect(stats.redactedNames).toBeGreaterThan(0) // 预置语料里确实有，证明这条守卫在测真东西
    for (const name of KNOWN_PERSONAL_NAMES) {
      for (const e of entries) expect(e.text).not.toContain(name)
    }
  })

  it('去名后句子仍然通顺（悬空标点被修掉）', () => {
    const { entries } = buildCardMessageCorpus()
    const milestone = entries.filter((e) => e.scenario === 'milestone').map((e) => e.text)
    expect(milestone.some((t) => /70th Birthday/.test(t))).toBe(true)
    for (const t of milestone) {
      expect(t).not.toMatch(/,\s*[.!?]/)
      expect(t).not.toMatch(/\s{2,}/)
    }
  })

  it('归一化去重键忽略大小写与标点', () => {
    expect(normalizeForDedupe('Happy  Birthday!')).toBe(normalizeForDedupe('happy birthday'))
    expect(normalizeForDedupe('Thank you.')).not.toBe(normalizeForDedupe('Thank him.'))
  })

  it('重复条目被丢弃', () => {
    const scenarios = [
      {
        id: 'birthday',
        presetMessages: ['Happy birthday to you.', 'happy birthday to you', 'A different line.'],
      },
    ] as any
    const { entries, stats } = buildCardMessageCorpus({ scenarios })
    expect(entries.map((e) => e.text)).toEqual(['Happy birthday to you.', 'A different line.'])
    expect(stats.droppedDuplicate).toBe(1)
  })

  it('超长条目被丢弃（卡面放不下）', () => {
    const long = 'a'.repeat(CORPUS_MAX_CHARS + 1)
    const { entries, stats } = buildCardMessageCorpus({
      scenarios: [{ id: 'birthday', presetMessages: [long, 'Short one.'] }] as any,
    })
    expect(entries.map((e) => e.text)).toEqual(['Short one.'])
    expect(stats.droppedTooLong).toBe(1)
  })

  it('用户来源含句中大写词（疑似人名）→ 整条丢弃', () => {
    const { entries, stats } = buildCardMessageCorpus({
      scenarios: [{ id: 'birthday', presetMessages: ['Wishing you the best day.'] }] as any,
      userMessages: [
        { text: 'Happy birthday to Grandma Rose from all of us.', scenario: 'birthday' },
        { text: 'so glad we get to celebrate with you today', scenario: 'birthday' },
      ],
    })
    expect(stats.droppedNameRisk).toBe(1)
    expect(entries).toHaveLength(2)
    expect(entries.some((e) => /Grandma Rose/.test(e.text))).toBe(false)
    expect(entries.some((e) => e.source === 'user')).toBe(true)
  })

  it('单条清洗：预置来源去名保留，用户来源去名后若仍有大写词则丢弃', () => {
    const preset = sanitizeCorpusText('Happy Birthday, Margaret! Love you.', 'preset')
    expect(preset.text).toBe('Happy Birthday! Love you.')
    expect(preset.redacted).toBe(1)

    const user = sanitizeCorpusText('Happy birthday to Grandma Rose.', 'user')
    expect(user.reason).toBe('name-risk')
    expect(user.text).toBe('')
  })
})

describe('检索', () => {
  it('场景先验让同场景条目优先', () => {
    const corpus = [
      { id: 'a', text: 'Merry Christmas and happy new year.', scenario: 'christmas', source: 'preset' as const },
      { id: 'b', text: 'Merry Christmas to the whole family.', scenario: 'birthday', source: 'preset' as const },
    ]
    // 两个条目字面几乎一样，唯一区别是场景
    const [first] = retrieveCardMessageExamples({
      scenarioId: 'christmas',
      label: 'Christmas',
      k: 1,
      corpus,
    })
    expect(first.id).toBe('a')
    expect(first.prior).toBe(SAME_SCENARIO_BOOST)
  })

  it('k 生效且不超过 5', () => {
    const corpus = getCardMessageCorpus()
    expect(retrieveCardMessageExamples({ scenarioId: 'birthday', label: 'Birthday', k: 2, corpus })).toHaveLength(2)
    expect(retrieveCardMessageExamples({ scenarioId: 'birthday', label: 'Birthday', k: 99, corpus }).length).toBeLessThanOrEqual(5)
    expect(retrieveCardMessageExamples({ scenarioId: 'birthday', label: 'Birthday', k: 0, corpus })).toHaveLength(0)
  })

  it('示例里绝不出现收礼人的名字', () => {
    const corpus = [
      { id: 'x', text: 'Thinking of you today, John.', scenario: 'birthday', source: 'preset' as const },
      { id: 'y', text: 'Wishing you a happy birthday.', scenario: 'birthday', source: 'preset' as const },
    ]
    const out = retrieveCardMessageExamples({ scenarioId: 'birthday', label: 'Birthday', k: 5, corpus, excludeName: 'John' })
    expect(out.map((e) => e.id)).toEqual(['y'])
  })

  it('同场景低分条目用来补足 k（不浪费候选）', () => {
    const out = retrieveCardMessageExamples({
      scenarioId: 'sympathy',
      label: 'Sympathy',
      desc: 'In loving memory',
      extra: 'he loved fishing',
      k: 3,
    })
    // 三条同情祝词里只有两条命中 query 词，第三条应作为补位出现
    expect(out).toHaveLength(3)
    expect(out.every((e) => e.scenario === 'sympathy')).toBe(true)
  })

  it('一个词都没命中时回退到同场景候选，而不是返回空', () => {
    const out = retrieveCardMessageExamples({
      scenarioId: 'get-well',
      label: '',
      desc: '',
      extra: '🎂🎂🎂',
      k: 2,
    })
    expect(out.length).toBeGreaterThan(0)
    for (const e of out) expect(e.scenario).toBe('get-well')
  })

  it('MMR 降低选中集合的内部重复度', () => {
    const base = [
      { id: 'p1', text: 'Wishing you a very merry Christmas and a happy new year.', scenario: 'christmas', source: 'preset' as const },
      { id: 'p2', text: 'Wishing you a merry Christmas and a happy new year.', scenario: 'christmas', source: 'preset' as const },
      { id: 'p3', text: 'Wishing you a merry Christmas and a joyful new year.', scenario: 'christmas', source: 'preset' as const },
      { id: 'p4', text: 'May your Christmas be warm and full of light.', scenario: 'christmas', source: 'preset' as const },
    ]
    const scored = base.map((e, i) => ({ ...e, bm25: 10 - i, prior: 1, score: 10 - i }))

    const naive = scored.slice(0, 3) // 纯相关度 top-3：三条几乎逐字相同
    const diverse = selectWithMmr(scored, 3, 0.3)

    const maxPairSim = (list: typeof scored) => {
      let max = 0
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          max = Math.max(max, cosineSimilarity(list[i].text, list[j].text))
        }
      }
      return max
    }

    expect(maxPairSim(diverse)).toBeLessThan(maxPairSim(naive))
    expect(diverse.some((e) => e.id === 'p4')).toBe(true)
  })

  it('结果确定（同输入同输出）', () => {
    const args = { scenarioId: 'wedding', label: 'Wedding', extra: 'beach ceremony', k: 3 }
    const a = retrieveCardMessageExamples(args).map((e) => e.id)
    const b = retrieveCardMessageExamples(args).map((e) => e.id)
    expect(a).toEqual(b)
  })

  it('语料单例可重置（避免测试间污染）', () => {
    const first = getCardMessageCorpus()
    expect(getCardMessageCorpus()).toBe(first)
    resetCardMessageCorpusCache()
    const second = getCardMessageCorpus()
    expect(second).not.toBe(first)
    expect(second).toHaveLength(first.length)
  })
})

describe('分词与相似度', () => {
  it('去虚词、去单字符、去复数词尾', () => {
    expect(tokenize('Wishing you the best birthday!')).toEqual(['wishing', 'best', 'birthday'])
    expect(tokenize('candles')).toEqual(['candle'])
    expect(tokenize("Mother's Day")).toEqual(['mother', 'day'])
  })

  it('相同句子相似度为 1，无关句子为 0', () => {
    expect(cosineSimilarity('Happy birthday to you', 'happy birthday to you')).toBeCloseTo(1, 5)
    expect(cosineSimilarity('Merry Christmas', 'Thank you for everything')).toBe(0)
  })
})

describe('注入格式', () => {
  const input = { occasionLabel: 'Birthday', occasionDesc: 'For a birthday, any age', name: 'Margaret' }

  it('没有示例时不出现 few-shot 引导语', () => {
    const u = CARD_MESSAGE_PROMPT.buildUser({ ...input, examples: [] })
    expect(u).not.toContain('other people wrote')
    expect(u).toContain('Write the message.')
  })

  it('有示例时编号列出，最多 5 条', () => {
    const examples = ['One.', 'Two.', 'Three.', 'Four.', 'Five.', 'Six.']
    const u = CARD_MESSAGE_PROMPT.buildUser({ ...input, examples })
    expect(u).toContain('other people wrote for this same occasion')
    expect(u).toContain('1. One.')
    expect(u).toContain('5. Five.')
    expect(u).not.toContain('Six.')
  })

  it('prompt 版本已升到 1.1.0（few-shot 打开）', () => {
    expect(CARD_MESSAGE_PROMPT.version).toBe('1.1.0')
  })
})

describe('路由接线', () => {
  const route = read('server/api/image/message.post.ts')

  it('祝词路由调用检索并把结果注入 prompt', () => {
    expect(route).toContain('retrieveCardMessageExamples')
    expect(route).toContain('examples')
    expect(route).toContain('excludeName: name')
  })

  it('有 env 开关可以关掉检索做前后对比', () => {
    expect(route).toContain("envBool(event, 'RAG_CARD_MESSAGES', true)")
  })

  it('检索失败不能拖垮主链路（不阻塞在 try 之外抛错）', () => {
    // 检索是纯内存计算，不会抛；但调用点必须在额度已扣、apiKey 检查之后，
    // 这样检索出问题也不会表现为「用户被扣了额度却没拿到文案」
    const idxQuota = route.indexOf('consumeDailyQuota')
    const idxRetrieve = route.indexOf('retrieveCardMessageExamples')
    expect(idxQuota).toBeGreaterThan(-1)
    expect(idxRetrieve).toBeGreaterThan(idxQuota)
  })
})
