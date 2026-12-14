/**
 * POST /api/images/:id/finalize — 提交「完成设计」的成品图
 *
 * 原型对齐：编辑器里用户写好名字/留言、拖好位置后点「完成设计」，
 * 把客户端 canvas 合成好的成品（带水印或付费无水印）上传落库。
 * 之后分享页 /card/:id 和「我的作品」卡片展示的就是这张成品，而不是模型底图。
 *
 * 安全：
 *   - 必须登录 + 校验图片归属（IDOR）
 *   - 只接受受控 format id；finalPath 由服务端按 id 生成，不信任客户端路径
 *   - body 大小由 Nitro 默认限制约束；base64 图解码后写 R2
 */
import { defineEventHandler, getRouterParam, readBody, createError } from 'h3'
import { getImage, finalizeImage, publicImage } from '../../../utils/images'
import { writeFile } from '../../../utils/storage'
import { finalFileName } from '../../../utils/card-final'
import { peekDailyQuota } from '../../../utils/daily-usage'

interface FinalizeBody {
  /** data URL（data:image/png;base64,...）或裸 base64 */
  imageBase64?: string
  format?: string
  watermarked?: boolean
}

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, statusMessage: 'Missing id' })

  const auth = event.context.auth
  if (!auth?.uid) throw createError({ statusCode: 401, statusMessage: 'Not signed in' })

  const img = await getImage(id, auth.uid)
  if (!img) throw createError({ statusCode: 404, statusMessage: 'Image not found' })

  const body = await readBody<FinalizeBody>(event)
  const raw = String(body?.imageBase64 || '')
  if (!raw) throw createError({ statusCode: 400, statusMessage: 'Missing image data' })

  // 解 base64（兼容 data URL 前缀）
  const base64 = raw.includes('base64,') ? raw.split('base64,')[1] : raw
  let bytes: Uint8Array
  try {
    const binary = atob(base64)
    bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  } catch {
    throw createError({ statusCode: 400, statusMessage: 'Invalid image data' })
  }

  // ── 服务端校验（2026-12-08）────────────────────────────
  // 以前这里**完全信任客户端**：它说「没水印」就存没水印、要多大就多大。
  // 免费用户只要 POST 一张干净的 2K 图，就能拿到付费档的成品（付费点被绕开）。
  // 现在：必须是 PNG，并且免费档限 1024px 宽（带水印那一档）。
  const size = pngSize(bytes)
  if (!size) {
    throw createError({ statusCode: 400, statusMessage: 'Finished card must be a PNG image' })
  }
  const quota = await peekDailyQuota(event, auth.uid)
  const paid = !!quota.paid || !!quota.image?.unlimited
  if (!paid && size.w > 1024) {
    throw createError({ statusCode: 400, statusMessage: 'Free finished cards are limited to 1024px wide' })
  }

  // 文件名完全由服务端生成，避免客户端塞任意路径
  const finalPath = finalFileName(id)
  await writeFile('image', finalPath, bytes, 'image/png', event)

  const format = body?.format === 'invite' || body?.format === 'card' ? body.format : undefined
  const updated = await finalizeImage(id, finalPath, {
    format,
    // 水印状态由服务端权益决定，**不信客户端自报**
    watermarked: !paid,
  })

  // ⚠️ 返回**签名 URL**：裸路径 /api/images/:id/final-file 匿名打不开，
  //    前端拿到裸路径也用不了（以前这里返回的就是裸路径）。
  const pub = updated ? await publicImage(updated) : null
  return {
    ok: true,
    id,
    finalUrl: pub?.finalUrl || null,
    assetType: 'work',
    watermarked: !paid,
    finalizedAt: updated?.updated_at || null,
  }
})

/**
 * 读 PNG 尺寸（只认 PNG：客户端导出就是 PNG，顺便挡掉任意二进制塞进来）。
 * 布局：8 字节签名 + IHDR（宽高在 16..24 大端 uint32）。
 */
function pngSize(bytes: Uint8Array): { w: number; h: number } | null {
  const SIG = [137, 80, 78, 71, 13, 10, 26, 10]
  if (bytes.length < 24) return null
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== SIG[i]) return null
  }
  const w = ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0
  const h = ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0
  if (!w || !h) return null
  return { w, h }
}
