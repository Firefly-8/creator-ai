/**
 * 2026-12-08 交互修复的源码级守卫
 *
 * 这一批修的都是「能跑、但不工作」的问题（拖不动、点了没反应、手机上变形），
 * 不会抛错、测试也不会自然红 —— 所以用源码断言把它们钉住：
 *   1. 拖字：指针捕获必须设在 canvas（监听 move/up 的那个元素）上
 *   2. 触屏：手柄要可见、touch-action: none
 *   3. 点文字能跳到输入框
 *   4. initialTexts 变了卡面要跟着变
 *   5. 手机端不写死 canvas 高度（否则纵向拉伸）
 *   6. 长留言换行/缩字/截断
 *   7. 没改动不上报、切图不串卡
 *   8. 旧草稿不能覆盖 URL 入口
 *   9. 样例/草稿照片不再谎报 Added
 *  10. 邀请函日期地点上卡；extra 真的进 prompt
 *  11. 服务端：空结果退额度、finalize 校验、分享水印字段
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')

const canvas = read('composables/useCardCanvas.ts')
const composer = read('components/cards/CardComposer.vue')
const cards = read('pages/cards.vue')
const scenarios = read('utils/imageScenarios.ts')
const layouts = read('utils/cardLayouts.ts')
const generate = read('server/api/image/generate.post.ts')
const finalize = read('server/api/images/[id]/finalize.post.ts')
const share = read('server/api/images/[id]/share.get.ts')
const cardFinal = read('server/utils/card-final.ts')

describe('拖字 + 触屏 + 点字编辑', () => {
  it('拖拽不走 pointer capture（会吞掉 click），改 window 级监听', () => {
    // 捕获设在兄弟节点上时 canvas 收不到 move；设在 canvas 上又会吞掉按钮的 click
    expect(canvas).not.toContain('setPointerCapture')
    expect(canvas).toContain("window.addEventListener('pointermove', moveDrag")
    // 不管在哪松手都要结束拖拽（否则文字粘手）
    expect(canvas).toContain("window.addEventListener('pointerup', endDrag")
  })

  it('点一下（没拖动）也要能聚焦输入框', () => {
    expect(canvas).toContain('tapSeq')
    expect(canvas).toContain('lastTapId')
    expect(composer).toMatch(/watch\(tapSeq/)
  })

  it('触屏能看到手柄、且不会把页面滚动抢走', () => {
    expect(composer).toMatch(/touch-action:\s*none/)
    expect(composer).toMatch(/@media \(hover: none\)/)
  })

  it('点文字跳到对应输入框（提示语说的 Tap to edit 必须是真的）', () => {
    expect(composer).toContain('@click="focusField(t.id)"')
    expect(composer).toContain('data-text-id')
    expect(composer).toContain('function focusField')
  })

  it('命中层和 canvas 共用无 padding 的定位容器（否则手柄偏 7px）', () => {
    expect(composer).toContain('ck-comp__canvas-wrap')
    expect(composer).toMatch(/\.ck-comp__canvas-wrap \{ position: relative; \}/)
  })
})

describe('文案联动 + 状态重置', () => {
  it('initialTexts 变了要跟着改卡面（Message ideas 以前点了没反应）', () => {
    expect(composer).toContain('() => props.initialTexts')
    // 同 kind 只改字，不重置位置
    expect(composer).toMatch(/draft\.value\.texts\.find\(t => t\.kind === kind\)/)
  })

  it('换候选图重置 finalized（否则 Finish 卡在 Saved）', () => {
    expect(composer).toContain('watch(() => props.cardId')
    expect(composer).toContain('finalized.value = false')
  })

  it('拖完一次进 Undo 历史', () => {
    expect(composer).toMatch(/watch\(dragging, \(cur, prev\) => \{\s*if \(prev && !cur\) pushHistory\(\)/)
  })

  it('长文有上限（配合换行/缩字）', () => {
    expect(composer).toContain('maxLenOf')
    expect(composer).toContain('ck-field__count')
  })
})

describe('手机端比例 + 长文换行', () => {
  it('不写死 canvas 内联高度（那会让窄屏纵向拉伸）', () => {
    expect(canvas).toContain("canvas.style.height = ''")
    expect(canvas).not.toMatch(/canvas\.style\.height = `\$\{h\}px`/)
  })

  it('文字排版走 layoutText：换行 + 自动缩字 + 截断', () => {
    expect(canvas).toContain('function layoutText')
    expect(canvas).toContain('function wrapLines')
    expect(canvas).toContain('MAX_LINES')
    // 不能再有"单行直接画"的旧写法
    expect(canvas).not.toContain('ctx.fillText(t.text, 0, 0)')
  })
})

describe('自动保存 + 切图不串卡', () => {
  it('内容没变不算改动（打开编辑器不再自动 PUT + 报错）', () => {
    expect(cards).toContain('if (key === lastCardKey) return')
    expect(cards).toContain('resetCardSave')
    // 初始状态走独立事件，不算用户改动
    expect(composer).toContain("emit('card-ready'")
    expect(composer).toMatch(/if \(!cardReady\) return/)
    expect(cards).toContain('@card-ready="onCardReady"')
  })

  it('防抖期间切了候选图 → 不把 A 卡的排版写到 B 卡', () => {
    expect(cards).toContain('if (id !== picked.value)')
    expect(cards).toMatch(/function pickCandidate\(id: string\) \{\s*resetCardSave\(\)/)
  })

  it('生成成功清本地草稿（否则它会一直覆盖下次入口）', () => {
    expect(cards).toContain('draftStore.clear()')
  })
})

describe('草稿 / 照片 / 入口参数', () => {
  it('旧草稿不能覆盖 URL 的 format / scenario', () => {
    expect(cards).toContain("const urlFormat = String(route.query.format || '')")
    expect(cards).toContain("const urlScenario = String(route.query.scenario || '')")
    expect(cards).toContain('if (st.format && !urlFormat)')
    expect(cards).toContain('if (st.scenario && !urlScenario)')
  })

  it('草稿照片只剩缩略图 → chip 不再谎报 Added', () => {
    expect(cards).toContain('photoStale')
    expect(cards).toContain('photoChipLabel')
    expect(cards).toMatch(/if \(photoStale\.value\) return 'Re-add'/)
  })

  it('样例照片真的变成 File（以前只塞预览，生成根本不用）', () => {
    expect(cards).toContain('toJpegBlob')
    expect(cards).toContain("new File([jpeg], 'sample.jpg'")
  })
})

describe('邀请函 / extra / 必填', () => {
  it('邀请函的日期地点是卡面上的 title 文字层', () => {
    expect(cards).toContain("kind: 'title'")
    expect(cards).toContain("cardFormat.value === 'invite' && extra.value.trim()")
    expect(layouts).toContain('title?: CardLayoutText')
  })

  it('extra 真的会进 prompt（24 个模板都没有 {extra}，以前整段被丢掉）', () => {
    expect(scenarios).toContain("scenario.template.includes('{extra}')")
    expect(scenarios).toContain('also featuring:')
  })

  it('邀请函的日期地点不进 prompt（画面里不许有字）', () => {
    expect(generate).toContain("body?.formatClause === 'invite' ? '' : String(body?.extra || '')")
  })

  it('名字标了必填就真的校验（墙画类 askName=false 不问）', () => {
    expect(cards).toContain('scenario.value?.askName !== false && !name.value.trim()')
    expect(cards).toContain('Please add their name')
  })
})

describe('服务端防线', () => {
  it('模型一张图都没给 → 抛错退额度，不再 200 + 空数组', () => {
    expect(generate).toContain('if (!imagePaths.length)')
  })

  it('finalize 不信客户端：校 PNG + 免费档限 1024px + 水印由服务端定', () => {
    expect(finalize).toContain('function pngSize')
    expect(finalize).toContain('peekDailyQuota')
    expect(finalize).toContain('if (!paid && size.w > 1024)')
    expect(finalize).toContain('watermarked: !paid')
    expect(finalize).not.toContain('watermarked: !!body?.watermarked')
  })

  it('分享页不再硬编码 watermarked: true', () => {
    expect(share).toContain('watermarked: pub.watermarked ?? null')
    expect(share).not.toMatch(/assetType === 'work' \? true : null/)
  })

  it('草稿过期按最后修改时间（编辑会续期）', () => {
    expect(cardFinal).toContain('img.updated_at || img.created_at')
  })
})
