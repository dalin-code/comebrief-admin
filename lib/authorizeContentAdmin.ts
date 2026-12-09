import type { NextRequest } from 'next/server'
import { requireAdmin } from '@/lib/aiGemini'
import { getSupabaseAdminClient } from '@/lib/supabaseAdmin'
import { isQueuePreview } from '@/lib/publishQueue'

export async function authorizeContentAdmin(request: NextRequest) {
  if (isQueuePreview) return Response.json({ error: '样例预览仅使用本地数据' }, { status: 403 })
  const auth = await requireAdmin(request)
  if (auth.ok === false) return auth.response
  const adminIds = (process.env.QUEUE_ADMIN_USER_IDS || '').split(',').map(id => id.trim()).filter(Boolean)
  if (!adminIds.length) {
    return Response.json({ error: '后台尚未配置发布与草稿管理账号', code: 'CONTENT_ADMIN_UNCONFIGURED' }, { status: 503 })
  }
  if (!adminIds.includes(auth.userId)) {
    return Response.json({ error: '当前账号未开通发布与草稿管理权限' }, { status: 403 })
  }
  const admin = getSupabaseAdminClient()
  return admin.ok ? admin.client : Response.json({ error: '发布队列数据源未配置' }, { status: 503 })
}
