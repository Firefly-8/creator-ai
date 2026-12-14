/**
 * 帮助页守卫测试
 *
 * ⚠️ 背景（2026-12-14 实测踩到的坑）：
 *   站点的营销页（index / privacy / gallery / cards）都在各自 scoped style 的
 *   根类里**自定义一整套 --ck-* 变量**（scoped 样式无法引用别页定义）。
 *   我第一版帮助页直接用了 --ck-ink-1 / --ck-surface / --ck-accent /
 *   --ck-r-md 这些**不存在的变量** —— 页面照样 200、测试照样绿，
 *   只有肉眼看得见样式全塌（var() 落空 = 属性无效）。
 *
 * 这个测试锁住：页面里用到的每个 var(--ck-*) 必须在同一文件里定义过。
 */
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8')

/** 找出用到的变量与定义过的变量 */
function analyzeVars(file: string) {
  const src = read(file)
  const used = new Set<string>()
  const defined = new Set<string>()
  for (const m of src.matchAll(/var\((--[a-z0-9-]+)\)/g)) used.add(m[1])
  for (const m of src.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)) defined.add(m[1])
  return { used: [...used], defined: [...defined], src }
}

describe('帮助页样式变量完整性（防静默失效）', () => {
  it('页面用到的每个 --ck-* 都在本文件里定义过', () => {
    const { used, defined } = analyzeVars('pages/help.vue')
    const missing = used.filter((v) => !defined.includes(v))
    expect(missing, `未定义的 CSS 变量: ${missing.join(', ')}`).toEqual([])
  })

  it('定义了营销页那套浅色主题变量', () => {
    const { defined } = analyzeVars('pages/help.vue')
    for (const v of ['--ck-bg', '--ck-white', '--ck-ink', '--ck-ink-2', '--ck-line', '--ck-coral']) {
      expect(defined).toContain(v)
    }
  })

  it('自带 .ck-wrap / .ck-wrap--narrow / .ck-h1（scoped 无法继承别页）', () => {
    const src = read('pages/help.vue')
    expect(src).toMatch(/\.ck-wrap\s*\{/)
    expect(src).toMatch(/\.ck-wrap--narrow\s*\{/)
    expect(src).toMatch(/\.ck-h1\s*\{/)
  })
})

describe('帮助页功能结构', () => {
  it('页面存在且接入了语料与检索', () => {
    expect(existsSync(join(ROOT, 'pages/help.vue'))).toBe(true)
    const src = read('pages/help.vue')
    expect(src).toContain('HELP_FACTS')
    expect(src).toContain('searchHelpFacts')
    expect(src).toContain('/api/help/ask')
    expect(src).toContain('FaqAccordion')
  })

  it('本地检索先行：只有没把握才露出问 AI', () => {
    const src = read('pages/help.vue')
    expect(src).toContain('needsAi')
    expect(src).toContain('hasConfidentMatch')
  })

  it('问答接口要求登录，且检索不到时拒答', () => {
    const src = read('server/api/help/ask.post.ts')
    expect(src).toContain('statusCode: 401')
    expect(src).toContain('hasConfidentMatch')
    expect(src).toContain('NO_MATCH_ANSWER')
    // 拒答分支必须出现在 consumeDailyQuota 之前（不烧额度）
    const refuseAt = src.indexOf('hasConfidentMatch(matches)')
    // 用 'await consumeDailyQuota' 定位调用处 —— 直接用 'consumeDailyQuota'
    // 会先命中顶部的 import 语句
    const quotaAt = src.indexOf('await consumeDailyQuota')
    expect(refuseAt).toBeGreaterThan(-1)
    expect(quotaAt).toBeGreaterThan(refuseAt)
  })

  it('模型失败时降级为返回事实原文并退回额度', () => {
    const src = read('server/api/help/ask.post.ts')
    expect(src).toContain('refundDailyQuota')
    expect(src).toContain('degraded: true')
  })
})
