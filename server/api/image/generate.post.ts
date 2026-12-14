/**
 * 图片生成 API — D1 + MiniMax
 * 自动 prompt 优化 + 场景增强
 */

import { defineEventHandler, readBody, createError } from 'h3'
import { createJob, updateJob } from '../../utils/jobs'
import { createImageRecord, updateImage, processImageResult, publicImage } from '../../utils/images'
import { rateLimitMiddleware } from '../../utils/rate-limit'
import { generateImage, optimizeImagePrompt } from '../../utils/minimax'
import { buildSubjectReference, type SubjectReference } from '../../utils/image-reference'
import { buildScenarioPrompt } from '../../../utils/imageScenarios'
import { consumeQuota, refundQuota } from '../../utils/daily-usage'
import { recordGenerationFailure } from '../../utils/failure-monitor'

export default defineEventHandler(async (event) => {
  console.log("[Image Generate] === Start ===")
  // 1. 认证
  const auth = event.context.auth
  console.log("[Image Generate] auth:", auth ? `uid=${auth.uid}` : "null")
  if (!auth?.uid) throw createError({ statusCode: 401 })

  // 1.5 速率检查
  console.log("[Image Generate] Checking rate limit...")
  await rateLimitMiddleware(event, 'generate')
  console.log("[Image Generate] Rate limit OK")

  // 2. 解析参数
  const body = await readBody(event)
  let prompt = String(body?.prompt || '').trim()
  const scene = body?.scene || 'general'
  // 客户端显式指定了模型才算「用户选择」；场景模式不传 model，服务端自己定
  const modelExplicit = body?.model === 'image-01-live' || body?.model === 'image-01' ? body.model : ''
  const model = modelExplicit === 'image-01-live' ? 'image-01-live' : 'image-01'
  const mode = body?.uploadId ? 'i2i' : 't2i'
  const aspectRatio = body?.aspect_ratio || body?.aspectRatio || '1:1'
  const deepOptimize = !!body?.deepOptimize
  // 客户端可以显式传 true/false；不传时 t2i 开、i2i 关（参考图会压制画风）
  const promptOptimizerRaw = body?.promptOptimizer
  const usePromptOptimizer = promptOptimizerRaw !== false

  // 2.1 场景化生图：传了 scenario 就由服务端按「场景 + 画风 + 名字」拼 prompt，
  //     客户端不写 prompt（中老年用户不会写）
  let scenarioUsed = ''
  if (body?.scenario) {
    const built = buildScenarioPrompt(
      String(body.scenario),
      String(body?.style || ''),
      String(body?.name || ''),
      // 邀请函的「日期地点」要印在卡面上（客户端有 title 文字层），
      // 不能进 prompt —— 画面里有字必翻车，而且会和卡面文字重复。
      body?.formatClause === 'invite' ? '' : String(body?.extra || ''),
      // 卡片格式的 prompt 微调。只接受受控常量，防止客户端注入任意 prompt 片段。
      body?.formatClause === 'invite' ? 'a clean flat invitation artwork, space at the bottom for event details'
        : body?.formatClause === 'card' ? 'an inside-page illustration for a folded greeting card, centred composition, calm background for lettering'
          : '',
    )
    if (built) {
      prompt = built.prompt
      scenarioUsed = built.scenario.id
    }
  }

  if (!prompt) {
    throw createError({ statusCode: 400, statusMessage: 'prompt is required' })
  }

  // 2.2 额度（服务端强制，客户端绕不过）
  //     **按次扣**：一次生成 = 1 个单位。
  //     2026-11-23 起固定一次出 1 张 —— 不做「一次几张」选项，成本可控。
  //     必须在调 MiniMax 之前扣 —— 否则并发请求会超发。
  //     失败时按同样的单位数退还（用户没拿到就不该扣）。
  const imageQuota = await consumeQuota(event, auth.uid, 'image', 1)

  // 固定 1 张：忽略客户端传来的 n，防止绕过（前端也写死 n:1）
  const count = 1

  // 3. 自动 Prompt 优化（深度优化走两步，普通优化走一步）
  //    场景化生图的 prompt 已经按「场景+画风」拼好了，不能再被优化器改写，
  //    否则会稀释用户选的画风（实测 watercolor/anime 会被压成照片风）
  let finalPrompt = prompt
  let optimizeNotes = ''

  if (!scenarioUsed) {
    try {
      if (deepOptimize) {
        // 深度优化：M3 重写 + 场景增强
        const optimized = await optimizeImagePrompt({
          prompt,
          scene,
          aspectRatio,
        }, { event, userId: auth.uid })
        finalPrompt = optimized.optimized
        optimizeNotes = optimized.notes
      } else if (usePromptOptimizer && mode !== 'i2i') {
        // 普通优化：仅场景关键词注入 + MiniMax 内置 optimizer
        // i2i 时不注入通用场景词，避免和用户选的画风打架
        finalPrompt = injectSceneKeywords(prompt, scene)
      }
    } catch (err) {
      // 优化失败不阻断，用原始 prompt
      console.warn('[Image Generate] Prompt optimization failed:', err)
    }
  }

  // 4. 创建图片记录 + 任务
  //    固定 1 张，但处理循环仍按「每张图一条记录」写，兼容模型偶尔多给图的情况。
  //    记录先建好占着（失败时状态回写用）。
  const recordMeta = {
    title: String(body?.title || ''),
    prompt,
    prompt_final: finalPrompt,
    // ⚠️ 存 scenario id（而不是 body.scene 的 'general'）——
    //    「我的资产」列表要按场景显示「给妈妈的生日卡」这类人话，
    //    存 'general' 就只能显示一个泛泛的标签。
    scene: scenarioUsed || scene,
    model,
    mode,
    aspectRatio,
    // ⚠️ 2026-11-17：把**卡面数据**一起存进 meta_json。
    //    以前服务端只存"模型出的那张图"，用户在浏览器里写的字
    //    是下载时现排的 → 之后从「我的作品」打开旧卡，字没了，得重写一遍。
    //    现在名字/留言/版式都存下来 → 旧卡能真正复用。
    metaJson: JSON.stringify({
      card: {
        name: String(body?.name || ''),
        message: String(body?.message || ''),
        style: String(body?.style || ''),
        layout: String(body?.layout || ''),
      },
    }),
  }
  const image = await createImageRecord(auth.uid, recordMeta)

  const job = await createJob(auth.uid, 'image', {
    prompt, prompt_final: finalPrompt, scene, model, mode, aspectRatio,
  })

  // 5. 调用 MiniMax API
  try {
    // i2i（主体参考）：参考图要转成 MiniMax 认的格式，且必须用 image-01-live
    let subjectReference: SubjectReference[] | undefined
    let finalModel = model
    if (mode === 'i2i' && body?.uploadId) {
      subjectReference = await buildSubjectReference(String(body.uploadId), event)
      // image-01-live 才是 i2i 的主力模型（实测 subject_reference 在它上面稳定生效）。
      // 高级模式里用户显式选了 image-01 就尊重用户选择（它支持自定义宽高，做打印尺寸用）；
      // 场景模式不传 model，这里默认走 image-01-live。
      finalModel = modelExplicit === 'image-01' ? 'image-01' : 'image-01-live'
    }

    await updateJob(job.id, { status: 'processing' })

    console.log("[Image Generate] Calling MiniMax API...")
    // ⚠️ 必须走 generateImage（内部是 minimaxFetch），不能自己 fetch。
    //   MiniMax 的业务错误（2056 额度耗尽 / 1008 余额不足 / 1026 内容审核…）
    //   **全部是 HTTP 200 + body.base_resp.status_code != 0**。
    //   以前这里只判断 res.ok，于是额度用完会走成「成功但没图」的静默失败 ——
    //   用户看到空图，日志里一行错误都没有，告警也无从谈起。
    //   minimaxFetch 会把 base_resp.status_code 抛成 MiniMaxError.statusCode。
    const result = await generateImage({
      prompt: finalPrompt,
      model: finalModel,
      aspect_ratio: aspectRatio,
      n: count,
      response_format: 'url',
      // 参考图会强烈压制画风（实测：开优化器时 watercolor/anime 会被压成照片风），
      // 所以 i2i 默认关掉优化器，让用户选的风格词占主导
      prompt_optimizer: mode === 'i2i'
        ? promptOptimizerRaw === true
        : usePromptOptimizer,
      ...(subjectReference ? { subject_reference: subjectReference } : {}),
    })

    // 6. 处理图片结果（下载到 R2）
    const imagePaths = await processImageResult(result, event)

    // ⚠️ 2026-12-08：模型一张图都没给（审核拦掉 / 返回空）时，
    //   以前是 200 + images: [] → 前端进空编辑相、额度照扣不退。
    //   现在直接抛错，走下面的 catch：退额度 + 记失败 + 500。
    if (!imagePaths.length) {
      throw new Error('The model returned no image')
    }

    // 每张图一条记录 + 一个签名 URL
    //    ⚠️ 前端要的是数组 { images: [...] }，以前只返回单个 imageUrl，
    //    两边契约对不上 → 前端 `res.images` 是 undefined → 界面一片空白。
    const candidates: any[] = []
    for (let i = 0; i < imagePaths.length; i++) {
      const path = imagePaths[i]
      let rec
      if (i === 0) {
        rec = await updateImage(image.id, {
          status: 'ready',
          image_path: path,
          prompt_final: finalPrompt,
        })
      } else {
        const created = await createImageRecord(auth.uid, recordMeta)
        rec = await updateImage(created.id, {
          status: 'ready',
          image_path: path,
          prompt_final: finalPrompt,
        })
      }
      if (rec) candidates.push(await publicImage(rec))
    }

    // 模型少给了图 → 按次语义下**不退差额**：
    //   这次生成确实发生了，用户也拿到了图（要 2 张给了 1 张也是有的），
    //   额度算 1 次。完全没拿到的情况在下面的 catch 里退。

    await updateJob(job.id, {
      status: 'done',
      progress: '100%',
      result_json: JSON.stringify({ imagePaths, promptFinal: finalPrompt }),
    })

    return {
      jobId: job.id,
      imageId: candidates[0]?.id || image.id,
      status: 'ready',
      // 单张的旧字段保留（别的地方可能在用），数组是新契约
      imageUrl: candidates[0]?.imageUrl || null,
      images: candidates,
      promptFinal: finalPrompt,
      notes: optimizeNotes,
      scenario: scenarioUsed || null,
    }
  } catch (err: any) {
    // 失败流水 + 多用户失败告警判定
    // ⚠️ 放在最前面：额度退还和写失败状态都可能再抛错，
    //    告警记录不能被它们挤掉。
    await recordGenerationFailure(event, {
      userId: auth.uid,
      endpoint: 'image/generate',
      error: err,
    }).catch((e) => console.error('[failure-monitor] 记录失败出错:', e))

    // 生成失败 → 把额度退回去（用户什么都没拿到）
    //   ⚠️ 必须退**和扣的一样多**（1 个单位）。
    //   以前这里退 count 次，而扣只扣了 1 次 → 生成失败反而白赚额度（可被刷）。
    await refundQuota(event, auth.uid, 'image', 1, imageQuota.mode)
    await updateImage(image.id, {
      status: 'failed',
      error_message: err.message?.slice(0, 500) || 'Generation failed',
    })
    await updateJob(job.id, {
      status: 'error',
      error_message: err.message?.slice(0, 500) || 'Generation failed',
    })

    throw createError({
      statusCode: 500,
      statusMessage: `Generation failed: ${err.message}`,
    })
  }
})

/**
 * 场景关键词注入 — 在用户 prompt 中补充场景相关的质量关键词
 */
function injectSceneKeywords(prompt: string, scene: string): string {
  const sceneKeywords: Record<string, string> = {
    logo: ', clean vector, flat design, minimal, centered, high contrast, scalable, professional brand mark',
    ui: ', modern UI design, clean hierarchy, readable layout, professional product design, high-end interface',
    design: ', editorial design, bold typography, Swiss layout, print-ready, professional composition',
    portrait: ', cinematic portrait, soft lighting, shallow depth of field, natural skin detail, 85mm lens, photorealistic',
    product: ', studio product photography, softbox lighting, commercial catalog, sharp material detail, professional',
    album: ', album cover art, cinematic color grade, atmospheric, professional music artwork, square composition',
    general: ', high quality, detailed, professional, sharp focus, well-composed',
  }

  const suffix = sceneKeywords[scene] || sceneKeywords.general
  // 避免重复添加
  const lowerPrompt = prompt.toLowerCase()
  const alreadyHasKeywords = Object.values(sceneKeywords).some(kw =>
    kw.split(',').some(w => lowerPrompt.includes(w.trim().toLowerCase()))
  )

  if (alreadyHasKeywords) return prompt
  return prompt + suffix
}
