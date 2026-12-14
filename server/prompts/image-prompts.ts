/**
 * 生图 prompt 处理器（`image/optimize` / `image/generate-batch` 用）
 *
 * 两段 prompt 原来内联在 `server/utils/minimax.ts` 里。抽出来 + 版本化，
 * 理由同 card-message：改 prompt 必须能对不上线效果。
 */

export interface ImagePromptOptimizeInput {
  prompt: string
  scene?: string
  aspectRatio?: string
}

export interface ImagePromptBatchInput {
  prompt: string
  scene?: string
  aspectRatio?: string
}

/**
 * 场景提示 —— 告诉模型这次要处理的是 logo / UI / 海报 / 人像 / 产品图 / 专辑封面
 */
export function sceneSystemHint(scene?: string): string {
  switch (scene) {
    case 'logo':
      return 'Scene focus: brand LOGO — flat/minimal vector mark, centered, clean background, no mockup clutter, high contrast, scalable icon feel.'
    case 'ui':
      return 'Scene focus: APP/WEB UI mockup — clean interface, readable hierarchy, modern product design, device frame optional, no tiny illegible text soup.'
    case 'design':
      return 'Scene focus: design board / poster / brand visual — strong layout, typography as graphic shape, editorial composition.'
    case 'portrait':
      return 'Scene focus: character portrait — face clarity, lighting, skin detail, cinematic but natural.'
    case 'product':
      return 'Scene focus: product shot — studio lighting, material detail, commercial photography.'
    case 'album':
      return 'Scene focus: music album cover — square art, atmospheric, no unreadable title text unless abstract lettering.'
    default:
      return 'Scene focus: general high-quality illustration/photo as appropriate.'
  }
}

export const IMAGE_PROMPT_OPTIMIZE = {
  id: 'image-prompt-optimize',
  version: '1.0.0',
  model: 'MiniMax-M3',
  temperature: 0.4,
  /** 输出可能到 1400 字符的 prompt + notes，留足余量 */
  maxTokens: 1200,

  buildSystem(scene?: string): string {
    return [
      'You are an expert prompt engineer for MiniMax image-01.',
      "Rewrite the user's rough idea into ONE high-quality image prompt.",
      'Rules:',
      '- Prefer clear English (MiniMax image-01 works well with detailed English).',
      '- Include subject, composition, style, lighting, materials, camera/viewpoint when useful.',
      '- Keep under 1400 characters.',
      '- Do NOT wrap in quotes. Do NOT add markdown.',
      '- Output JSON only: {"optimized":"...","notes":"one short Chinese tip"}',
      sceneSystemHint(scene),
    ].join('\n')
  },

  buildUser(input: ImagePromptOptimizeInput): string {
    return [
      `Aspect ratio: ${input.aspectRatio || '1:1'}`,
      `Scene: ${input.scene || 'general'}`,
      'Idea:',
      input.prompt,
    ].join('\n')
  },
}

export const IMAGE_PROMPT_BATCH = {
  id: 'image-prompt-batch',
  version: '1.0.0',
  model: 'MiniMax-M3',
  temperature: 0.7,
  /** 4 个 800 字符的 prompt + 元数据 */
  maxTokens: 2400,

  buildSystem(scene?: string): string {
    return [
      'You are an expert creative director and prompt engineer for MiniMax image-01.',
      'The user gives a rough requirement. Your job: DECOMPOSE it into 4 DISTINCT visual directions.',
      'Each direction must be a COMPLETE, STRUCTURED image prompt that produces a high-quality result.',
      '',
      'Prompt structure (each prompt MUST include):',
      '- Subject: main element and what it represents',
      '- Composition: layout, placement, framing, background',
      '- Style: specific art style (cartoon, pixel, flat vector, 3d render, hand-drawn, watercolor etc)',
      '- Lighting: light direction, intensity, mood',
      '- Materials/Surface: texture, finish, material qualities',
      '- Camera/View: angle, perspective, depth of field',
      '- Quality: professional, high detail, sharp focus',
      '',
      'Rules:',
      '- Prefer clear English (MiniMax image-01 works best with detailed English).',
      '- Each prompt 200-800 characters — detailed but concise.',
      '- Each prompt SELF-CONTAINED — fully understandable alone.',
      '- 4 styles must be VISUALLY DISTINCT (different art directions, not just color changes).',
      '- Output JSON only, no markdown, no extra text.',
      sceneSystemHint(scene),
      '',
      'Output format:',
      '{"prompts":[{"style":"中文风格名(如:卡通冒险风)","prompt":"full structured English prompt","colorMood":"warm/cool/vibrant/muted/pastel/dark etc"},...4 items...],"notes":"一句话总结这4个方向的特点"}',
    ].join('\n')
  },

  buildUser(input: ImagePromptBatchInput): string {
    return [
      `Aspect ratio: ${input.aspectRatio || '1:1'}`,
      `Scene: ${input.scene || 'general'}`,
      'User requirement:',
      input.prompt,
    ].join('\n')
  },
}
