/**
 * 路由级集成测试：祝词路由 → 检索 → prompt 拼装
 *
 * 为什么必须有这个测试（而不是只测 server/rag 的纯函数）：
 *   单元测试证明「检索函数是对的」，但证明不了「路由真的在用它」。
 *   上一批就吃过这个亏：模块写好了、测试全绿，路由里却没人调用。
 *   这里把 handler 真跑一遍，把发给模型的 user prompt 抓下来断言。
 *
 * 做法：mock 掉所有外部依赖（API key / 模型调用 / 额度 / 失败流水），
 * 用 h3 的 `_requestBody` 伪造请求体 —— 不出网、不连 D1。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const captured: { user?: string; system?: string; promptVersion?: string } = {}

vi.mock('../server/utils/secureConfig', () => ({
  getDecryptedApiKey: async () => 'test-key',
}))

vi.mock('../server/utils/minimax', () => ({
  chatCompletion: async (opts: any) => {
    captured.user = opts.user
    captured.system = opts.system
    captured.promptVersion = opts.promptVersion
    return { content: 'Happy birthday, Tom!', usage: { input: 1, output: 1 } }
  },
}))

vi.mock('../server/utils/daily-usage', () => ({
  consumeDailyQuota: async () => {},
  refundDailyQuota: async () => {},
}))

vi.mock('../server/utils/failure-monitor', () => ({
  recordGenerationFailure: async () => {},
}))

import handler from '../server/api/image/message.post'

/**
 * 伪造一个 h3 event
 *
 * readBody() 的第一步就是查 `event.node.req[Symbol.for('h3ParsedBody')]`，
 * 命中就直接返回 —— 所以不用真的造请求流。这个符号是 h3 v1 的公开约定。
 */
function makeEvent(body: Record<string, unknown>) {
  const req: any = { headers: {} }
  req[Symbol.for('h3ParsedBody')] = body
  return {
    context: { auth: { uid: 'user-1' } },
    node: { req, res: {} },
  } as any
}

describe('image/message 路由接入检索', () => {
  beforeEach(() => {
    captured.user = undefined
    captured.system = undefined
  })

  it('把同场景示例注入到发给模型的 user prompt 里', async () => {
    const res = await handler(makeEvent({ scenario: 'birthday', name: 'Tom', extra: 'he loves tea' }))
    expect(res).toMatchObject({ scenario: 'birthday' })

    const user = captured.user || ''
    expect(user).toContain('Here are messages other people wrote for this same occasion')
    expect(user).toMatch(/\n1\. .+/)
    expect(user).toContain('Their name (use exactly): Tom')
    expect(user).toContain('he loves tea')
  })

  it('注入的示例不会是别的场合的祝词', async () => {
    await handler(makeEvent({ scenario: 'sympathy', name: 'Mr Hale', extra: 'he loved fishing' }))
    const user = captured.user || ''
    const exampleBlock = user.split('other people wrote for this same occasion')[1] || ''
    // 同情场景不会出现「生日快乐」「圣诞快乐」这类词
    expect(exampleBlock.toLowerCase()).not.toContain('birthday')
    expect(exampleBlock.toLowerCase()).not.toContain('christmas')
    expect(exampleBlock).toContain('sympathy')
  })

  it('示例里不会出现收礼人的名字', async () => {
    // milestone 场景的语料里有一条原本写着 "Margaret"（已在语料层抹掉）
    await handler(makeEvent({ scenario: 'milestone', name: 'Margaret', extra: 'turns 70' }))
    const user = captured.user || ''
    const exampleBlock = user.split('other people wrote for this same occasion')[1] || ''
    expect(exampleBlock).not.toMatch(/margaret/i)
  })

  it('prompt 版本号随 few-shot 一起升到 1.1.0', async () => {
    await handler(makeEvent({ scenario: 'wedding', name: 'Ana', extra: 'beach' }))
    expect(captured.promptVersion).toBe('1.1.0')
  })
})
