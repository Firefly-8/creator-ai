/**
 * 用户可问的产品事实 —— 帮助问答的**唯一语料源**
 *
 * ⚠️ 为什么不用 docs/*.md 当语料（这是设计上的关键取舍）：
 *   docs/ 是**内部架构文档** —— Worker 绑定怎么配、D1 迁移怎么对齐、
 *   PayPal 的 6 个坑位。用户不会问这些，答了也是泄漏内部实现。
 *   用户真正会问的是：
 *     「能印多大？」「有水印吗？」「免费几次？」「草稿会消失吗？」
 *   这些事实散在 utils/pricing.ts、server/utils/card-final.ts 和定价页文案里。
 *
 * 所以这里把事实抽成结构化数据：
 *   1) 价格数字从 PLANS 读，不写死 —— 改价不会和帮助页脱钩
 *   2) 每条带 keywords，现在用关键词打分检索；将来换向量检索只换检索层
 *   3) 前端帮助页直接渲染这份数据 —— 一份数据两用，不重复维护
 *
 * ⚠️ 有一条必须诚实：16×20 / A3 的墙画规格目前**编辑器导不出来**。
 *   定价页的 features 里写了 Canvas prints (16×20 / A3)，但实际最大
 *   只有 5×7 / 4×6 / A6。这条在这里如实回答，不回避 ——
 *   帮助问答的价值就在于让用户在付款**前**看到真实规格。
 *   （真正的修法是改文案或加墙画规格，属于产品决策，不在本文件范围内。）
 */

import { PLANS } from './pricing'

/**
 * 草稿保留天数。
 *
 * ⚠️ 必须与 server/utils/card-final.ts 的 DRAFT_TTL_DAYS 一致。
 *   那边在 server/ 下（前端导入会把服务端代码打进客户端包），
 *   所以这里重新声明一份，并由 tests/help-facts.test.ts 断言两者相等。
 */
export const DRAFT_TTL_DAYS_PUBLIC = 3

export type HelpCategory = 'getting-started' | 'pricing' | 'download' | 'card' | 'privacy'

export interface HelpFact {
  id: string
  category: HelpCategory
  /** 用户视角的疑问句 */
  question: string
  /** 用户可能用的说法（小写，用于关键词检索） */
  keywords: string[]
  /** 直接可读的答案（英文，与站点语言一致） */
  answer: string
}

const free = PLANS.free
const single = PLANS.single
const monthly = PLANS.creator
const pack = PLANS.lifetime

export const HELP_FACTS: HelpFact[] = [
  {
    id: 'free-what-you-get',
    category: 'getting-started',
    question: 'What do I get for free?',
    keywords: [
      'free', 'trial', 'try', 'no card', 'free plan', 'how many free',
      'start', 'without paying', 'cost',
    ],
    answer: `You can make ${free.cards === 0 ? 3 : free.cards} cards in total for free — no card required.
Free cards are 1024 px downloads and carry a small mark on the file.
Everything else about the editor is the same: you pick an occasion, a style, add a name and a message, and you can share or keep the card.`,
  },
  {
    id: 'free-reset',
    category: 'getting-started',
    question: 'Does my free allowance reset every day?',
    keywords: [
      'reset', 'daily', 'every day', 'tomorrow', 'come back', 'renew',
      'free again', 'limit reset', 'per day',
    ],
    answer: `No. The free allowance is 3 generations in total per account, not a daily quota.
It does not reset the next day and it does not refill over time.
Paid plans add credits on top of that.`,
  },
  {
    id: 'how-many-per-generation',
    category: 'getting-started',
    question: 'How many cards does one generation give me?',
    keywords: [
      'one generation', 'how many', 'per generation', 'batch', 'four', 'multiple',
      'several', 'credits per', 'how many at once',
    ],
    answer: 'One card per generation. One generation costs one credit.',
  },
  {
    id: 'watermark',
    category: 'download',
    question: 'Why is there a mark on my card?',
    keywords: [
      'watermark', 'mark', 'logo on file', 'remove mark', 'branding',
      'small mark', 'clean file', 'no watermark',
    ],
    answer: `Free cards carry a small mark on the file. Any paid plan — one card, monthly, or the one-off pack — removes it.
You still keep the card you already made; buying a plan lets you export a clean copy.`,
  },
  {
    id: 'print-size',
    category: 'download',
    question: 'What size print can I make?',
    keywords: [
      'print', 'size', 'resolution', 'dpi', '2k', 'how big', 'inches',
      'print quality', 'canvas', 'poster',
    ],
    answer: `Paid downloads are 2K files at 300 DPI, ready to print at 5×7, 4×6, or A6 — the common greeting-card sizes.
The editor lets you export those sizes directly from the Take menu.
Free downloads are 1024 px, which is fine for on-screen use but not for printing.`,
  },
  {
    id: 'canvas-16x20',
    category: 'download',
    question: 'Can I order a 16×20 canvas print?',
    keywords: [
      'canvas', '16x20', '16 x 20', 'a3', 'wall art', 'large print',
      'poster size', 'big print',
    ],
    answer: `Not yet — and we would rather say so than have you find out after paying.
The editor currently exports up to A6 / 5×7 at 300 DPI. The listed canvas sizes (16×20 / A3) are not available as an export yet.
If a large print is what you need, please write to us before buying a plan and we will tell you what is possible right now.`,
  },
  {
    id: 'price-plans',
    category: 'pricing',
    question: 'How much does it cost?',
    keywords: [
      'price', 'cost', 'how much', 'plans', 'pricing', 'subscription',
      'pay', 'usd', 'dollar',
    ],
    answer: `${single.name} — $${single.price} for ${single.cards} card.
${monthly.name} — $${monthly.price} per month for ${monthly.cards} credits, cancel any time.
${pack.name} — $${pack.price} for ${pack.cards} cards with no expiry.
Free gives you a few cards first so you can see the result before paying.`,
  },
  {
    id: 'credits-explained',
    category: 'pricing',
    question: 'What is a credit?',
    keywords: [
      'credit', 'credits', 'what is a credit', 'deduct', 'balance',
      'how charged', 'consume',
    ],
    answer: `One credit makes one card. A generation costs exactly one credit.
A monthly plan adds ${monthly.cards} credits each billing cycle. The one-off pack gives ${pack.cards} credits that never expire.
Your remaining credits are shown in your account menu.`,
  },
  {
    id: 'cancel-subscription',
    category: 'pricing',
    question: 'How do I cancel my subscription?',
    keywords: [
      'cancel', 'stop', 'unsubscribe', 'refund', 'stop paying', 'end subscription',
    ],
    answer: `Cancel any time from your PayPal account, under the automatic payments for this merchant — it takes effect at the end of the current period.
Credits you have already received stay usable until they are spent.`,
  },
  {
    id: 'draft-expiry',
    category: 'card',
    question: 'Why did my unfinished card disappear?',
    keywords: [
      'draft', 'expire', 'disappear', 'gone', 'lost', 'deleted', 'missing',
      'not saved', 'three days',
    ],
    answer: `Unfinished cards are kept for ${DRAFT_TTL_DAYS_PUBLIC} days and then cleaned up.
Once you press "Finish & save", the card becomes a finished piece and is kept permanently — it will not expire.
You can find both lists under My assets.`,
  },
  {
    id: 'find-my-cards',
    category: 'card',
    question: 'Where are my finished cards?',
    keywords: [
      'where', 'find', 'my cards', 'my assets', 'download again', 'history',
      'saved', 'reopen', 'my account',
    ],
    answer: 'Open My assets from the account menu. Finished cards are listed permanently, drafts are listed separately and expire after a few days.',
  },
  {
    id: 'share-without-account',
    category: 'card',
    question: 'Do my friends need an account to see the card?',
    keywords: [
      'share', 'link', 'friend', 'recipient', 'no account', 'public link',
      'send card', 'recipient open',
    ],
    answer: 'No. A share link opens without signing in, and it shows the card exactly as you designed it — your message, your layout. Drafts cannot be shared.',
  },
  {
    id: 'photo-privacy',
    category: 'privacy',
    question: 'Will other people see my photos?',
    keywords: [
      'privacy', 'private', 'photo', 'picture', 'see my photo', 'upload',
      'stored', 'who can see', 'public',
    ],
    answer: 'Your photos are used only to make your card. They are not added to any public gallery, and cards are private unless you create a share link yourself.',
  },
  {
    id: 'which-photo',
    category: 'card',
    question: 'Can I use a photo of my family?',
    keywords: [
      'photo', 'picture', 'use my photo', 'upload photo', 'reference',
      'family photo', 'pet photo', 'image',
    ],
    answer: 'Yes. Add a photo and the card is built around it — faces, pets, and places all work. If you skip the photo, the card is drawn from the occasion and the style you picked.',
  },
  {
    id: 'styles',
    category: 'card',
    question: 'What styles can I choose?',
    keywords: [
      'style', 'look', 'art', 'watercolor', 'oil painting', 'cartoon',
      'photo style', 'design', 'template',
    ],
    answer: 'There is a set of visual styles — photoreal, watercolour, oil pastel, vintage postcard, paper cut, cartoon and a few others — and they differ visibly from one another. The default is chosen for the occasion, so you can accept it and still get a good card.',
  },
  {
    id: 'message-help',
    category: 'card',
    question: 'I do not know what to write.',
    keywords: [
      'message', 'what to write', 'words', 'message ideas', 'write for me',
      'stuck', 'say', 'text',
    ],
    answer: 'There is a "Write it for me" button that drafts a short message for the occasion, and you can edit whatever it gives you. The message stays on the card in your own handwriting style — it is never sent to the image model.',
  },
  {
    id: 'human-support',
    category: 'getting-started',
    question: 'I need to talk to a person.',
    keywords: [
      'contact', 'support', 'human', 'email', 'help me', 'talk to someone',
      'refund request', 'complaint',
    ],
    answer: 'Use the feedback form (or the contact link in the footer) and describe what happened. Please include the card link if you have one — it lets us look at the exact file.',
  },
]

/** 按 id 取一条事实（测试与前端深链用） */
export function getHelpFact(id: string): HelpFact | undefined {
  return HELP_FACTS.find((f) => f.id === id)
}
