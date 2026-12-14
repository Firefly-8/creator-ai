<template>
  <!--
    帮助中心

    设计成两层，不是直接一个聊天框：
      1) 本地检索：输入时用 searchHelpFacts（同构，前端就能跑）实时过滤
         下面的事实列表。零延迟、零成本、未登录也能用 —— 大多数问题
         18 条事实已经覆盖了。
      2) 问 AI：只有本地检索没把握、且用户主动点「Ask」时才调 /api/help/ask。
         后端还会再检索一次，检索不到直接拒答，不烧模型额度。

    为什么答案来自 utils/helpFacts.ts 而不是 docs/：
      那些是内部架构文档（Worker 绑定、D1 迁移），用户不问，答了也是泄漏实现。
  -->
  <div class="ck-help">
    <div class="ck-wrap ck-wrap--narrow">
      <nav class="ck-help__crumb">
        <NuxtLink to="/" class="ck-help__back">
          <span class="i-ph-arrow-left" /> Home
        </NuxtLink>
      </nav>

      <h1 class="ck-h1">Help</h1>
      <p class="ck-help__lead">
        Straight answers about cards, printing, credits and privacy.
        Type your question below — most answers are already here.
      </p>

      <div class="ck-help__ask">
        <label class="ck-help__label" for="help-q">What do you want to know?</label>
        <div class="ck-help__input-row">
          <input
            id="help-q"
            v-model="query"
            class="ck-help__input"
            type="search"
            placeholder="e.g. Why is there a mark on my card?"
            @keyup.enter="onEnter"
          >
          <button
            v-if="needsAi"
            type="button"
            class="ck-help__btn"
            :disabled="asking"
            @click="askAi"
          >
            <span v-if="asking" class="ck-help__spin" aria-hidden="true" />
            {{ asking ? 'Asking…' : 'Ask our assistant' }}
          </button>
        </div>

        <p v-if="needsAi && !asking" class="ck-help__hint">
          Nothing matched exactly — the assistant can read all the help facts and answer.
        </p>
      </div>

      <!-- AI 回答 -->
      <div v-if="aiAnswer" class="ck-help__answer" role="status">
        <p class="ck-help__answer-text">{{ aiAnswer }}</p>
        <div v-if="aiSources.length" class="ck-help__sources">
          <span class="ck-help__sources-label">Based on:</span>
          <span v-for="s in aiSources" :key="s.id" class="ck-help__chip">{{ s.question }}</span>
        </div>
        <p v-if="aiDegraded" class="ck-help__degraded">
          The assistant is unavailable right now, so this is the matching help text itself.
        </p>
      </div>

      <p v-if="aiError" class="ck-help__error">{{ aiError }}</p>

      <!-- 事实列表 -->
      <div class="ck-help__body">
        <p v-if="query.trim() && !shown.length" class="ck-help__empty">
          No help page covers that yet. Try different words, or
          <NuxtLink to="/contact">send us a message</NuxtLink>.
        </p>

        <section v-for="group in grouped" :key="group.category" class="ck-help__section">
          <h2 class="ck-help__h2">{{ group.title }}</h2>
          <FaqAccordion :items="group.items" :default-open="-1" />
        </section>
      </div>

      <p class="ck-help__foot">
        Still stuck? <NuxtLink to="/contact">Write to us</NuxtLink> — include the card link if you have one.
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { HELP_FACTS, type HelpCategory, type HelpFact } from '~/utils/helpFacts'
import { searchHelpFacts, hasConfidentMatch } from '~/utils/helpSearch'

const query = ref('')
const asked = ref('')
const asking = ref(false)
const aiAnswer = ref('')
const aiSources = ref<Array<{ id: string; question: string; category: string }>>([])
const aiDegraded = ref(false)
const aiError = ref('')

/** 本地检索命中的事实；没有输入时为 null（显示全部） */
const localMatches = computed<HelpFact[] | null>(() => {
  const q = query.value.trim()
  if (!q) return null
  return searchHelpFacts(q, 5).map((m) => m.fact)
})

/** 本地检索没把握 → 才露出「问 AI」 */
const needsAi = computed(() => {
  const q = query.value.trim()
  if (q.length < 3) return false
  const matches = searchHelpFacts(q, 5)
  return !hasConfidentMatch(matches)
})

const CATEGORY_TITLES: Record<HelpCategory, string> = {
  'getting-started': 'Getting started',
  'pricing': 'Pricing and credits',
  'download': 'Downloading and printing',
  'card': 'Your cards',
  'privacy': 'Photos and privacy',
}

const grouped = computed(() => {
  const list = localMatches.value ?? HELP_FACTS
  const order: HelpCategory[] = ['getting-started', 'pricing', 'download', 'card', 'privacy']
  return order
    .map((category) => ({
      category,
      title: CATEGORY_TITLES[category],
      items: list
        .filter((f) => f.category === category)
        .map((f) => ({ q: f.question, a: f.answer })),
    }))
    .filter((g) => g.items.length > 0)
})

const shown = computed(() => localMatches.value ?? HELP_FACTS)

function onEnter() {
  if (needsAi.value) void askAi()
}

async function askAi() {
  const question = query.value.trim()
  if (!question || asking.value) return
  asking.value = true
  aiError.value = ''
  aiAnswer.value = ''
  aiDegraded.value = false
  aiSources.value = []
  asked.value = question

  try {
    const res = await $fetch<{
      answer: string
      sources: Array<{ id: string; question: string; category: string }>
      grounded: boolean
      degraded?: boolean
    }>('/api/help/ask', { method: 'POST', body: { question } })

    aiAnswer.value = res.answer
    aiSources.value = res.sources || []
    aiDegraded.value = !!res.degraded
  } catch (err: any) {
    const status = err?.statusCode || err?.status
    if (status === 401) {
      aiError.value = 'Sign in to ask the assistant — the help pages below work without an account.'
    } else if (status === 429 || status === 403) {
      aiError.value = 'You have used your message credits for now. The help pages below still apply.'
    } else {
      aiError.value = 'The assistant could not be reached. The help pages below still apply.'
    }
  } finally {
    asking.value = false
  }
}

useHead({
  title: 'Help — Create Keepsakes',
  meta: [
    {
      name: 'description',
      content:
        'Answers about printing sizes, watermarks, free generations, credits, draft expiry and photo privacy for Create Keepsakes.',
    },
  ],
})
</script>

<style scoped>
.ck-help {
  /* 站点营销页的浅色主题 —— 与 index / privacy / gallery 同一套。
     注意这些变量是**每页 scoped 各自定义**的（scoped 样式无法复用别页），
     所以这里必须写全，否则 var() 全部落空、样式静默失效。 */
  --ck-bg: #fbf7f1;
  --ck-cream: #f5ede1;
  --ck-white: #fffdfa;
  --ck-ink: #2a2420;
  --ck-ink-2: #6b5f55;
  --ck-line: rgba(58, 46, 38, 0.12);
  --ck-coral: #c8543d;
  --ck-coral-deep: #a53f2c;
  --ck-serif: 'Playfair Display', Georgia, serif;

  background: var(--ck-bg);
  color: var(--ck-ink);
  font-family: Manrope, system-ui, sans-serif;
  min-height: 70vh;
  padding: 2.5rem 0 5rem;
}
.ck-wrap {
  margin: 0 auto;
  max-width: 74rem;
  padding: 0 1.5rem;
}
.ck-wrap--narrow {
  max-width: 46rem;
}
.ck-h1 {
  font-family: var(--ck-serif);
  font-size: clamp(2.1rem, 4.6vw, 2.9rem);
  font-weight: 600;
  line-height: 1.1;
}
.ck-help__crumb {
  margin-bottom: 22px;
}
.ck-help__back {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.9rem;
  color: var(--ck-ink-2);
  text-decoration: none;
}
.ck-help__back:hover {
  color: var(--ck-ink);
}
.ck-help__lead {
  margin: 10px 0 26px;
  max-width: 62ch;
  color: var(--ck-ink-2);
  line-height: 1.65;
}

.ck-help__ask {
  padding: 18px;
  border: 1px solid var(--ck-line);
  border-radius: 1.25rem;
  background: var(--ck-white);
  margin-bottom: 14px;
}
.ck-help__label {
  display: block;
  font-size: 0.82rem;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--ck-ink-2);
  margin-bottom: 8px;
}
.ck-help__input-row {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.ck-help__input {
  flex: 1 1 260px;
  min-width: 0;
  padding: 12px 14px;
  font-size: 0.98rem;
  color: var(--ck-ink);
  background: var(--ck-bg);
  border: 1px solid var(--ck-line);
  border-radius: .9rem;
}
.ck-help__input:focus-visible {
  outline: 2px solid var(--ck-coral);
  outline-offset: 1px;
}
.ck-help__btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 12px 18px;
  font-size: 0.94rem;
  font-weight: 600;
  color: #fff;
  background: var(--ck-coral);
  border: 0;
  border-radius: .9rem;
  cursor: pointer;
}
.ck-help__btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.ck-help__spin {
  width: 13px;
  height: 13px;
  border: 2px solid rgba(255, 255, 255, 0.35);
  border-top-color: #fff;
  border-radius: 50%;
  animation: ck-help-spin 0.7s linear infinite;
}
@keyframes ck-help-spin {
  to {
    transform: rotate(360deg);
  }
}
.ck-help__hint {
  margin: 10px 0 0;
  font-size: 0.85rem;
  color: var(--ck-ink-2);
}

.ck-help__answer {
  margin: 0 0 18px;
  padding: 16px 18px;
  border-left: 3px solid var(--ck-coral);
  background: var(--ck-white);
  border-radius: .9rem;
}
.ck-help__answer-text {
  margin: 0;
  line-height: 1.65;
  color: var(--ck-ink);
  white-space: pre-line;
}
.ck-help__sources {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 12px;
}
.ck-help__sources-label {
  font-size: 0.78rem;
  color: var(--ck-ink-2);
}
.ck-help__chip {
  padding: 3px 9px;
  font-size: 0.76rem;
  color: var(--ck-ink-2);
  background: var(--ck-bg);
  border: 1px solid var(--ck-line);
  border-radius: 999px;
}
.ck-help__degraded {
  margin: 10px 0 0;
  font-size: 0.8rem;
  color: var(--ck-ink-2);
}
.ck-help__error {
  margin: 0 0 16px;
  padding: 12px 14px;
  font-size: 0.88rem;
  color: var(--ck-ink-2);
  background: var(--ck-white);
  border: 1px solid var(--ck-line);
  border-radius: .9rem;
}

.ck-help__section {
  margin-top: 30px;
}
.ck-help__h2 {
  margin: 0 0 12px;
  font-size: 1.05rem;
  font-weight: 650;
  color: var(--ck-ink);
}
.ck-help__empty {
  padding: 18px;
  color: var(--ck-ink-2);
  background: var(--ck-white);
  border: 1px dashed var(--ck-line);
  border-radius: .9rem;
}
.ck-help__foot {
  margin-top: 36px;
  font-size: 0.9rem;
  color: var(--ck-ink-2);
}
</style>
