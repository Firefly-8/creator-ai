/**
 * 「A little detail」/「When & where」以前被整段丢掉（24 个模板都没 {extra}）。
 * 现在没有占位符的场景也要把这段细节拼进画面描述 —— 限长、压平空白。
 */
import { describe, expect, it } from 'vitest'
import { buildScenarioPrompt, NO_TEXT_CLAUSE } from '../utils/imageScenarios'

describe('buildScenarioPrompt · extra 细节', () => {
  it('模板没有 {extra} 时也拼进 prompt', () => {
    const b = buildScenarioPrompt('birthday', 'watercolor', 'Margaret', 'her 70th, the garden')
    expect(b).toBeTruthy()
    expect(b!.prompt).toContain('also featuring: her 70th, the garden')
  })

  it('extra 为空/纯空白不拼', () => {
    const b = buildScenarioPrompt('birthday', 'watercolor', 'Margaret', '   ')
    expect(b!.prompt).not.toContain('also featuring')
  })

  it('限长 120 字符 + 压平换行（防止长文本污染 prompt）', () => {
    const b = buildScenarioPrompt('birthday', 'watercolor', 'Margaret', 'a\nb\nc ' + 'x'.repeat(400))
    const detail = b!.prompt.split('also featuring: ')[1].split(', no text')[0]
    expect(detail.length).toBeLessThanOrEqual(120)
    expect(detail).not.toContain('\n')
  })

  it('负面约束（画面里不许有字）仍然在', () => {
    const b = buildScenarioPrompt('birthday', 'watercolor', 'Margaret', 'a red rose')
    expect(b!.prompt).toContain(NO_TEXT_CLAUSE)
  })

  it('名字为空时 extra 兜底当 subject（旧行为不变）', () => {
    const b = buildScenarioPrompt('birthday', 'watercolor', '', 'my sister')
    expect(b!.prompt).toContain('my sister')
  })
})
