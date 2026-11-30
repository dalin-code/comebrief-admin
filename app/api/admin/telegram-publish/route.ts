import type { NextRequest } from 'next/server'
import { requireAdmin } from '@/lib/aiGemini'
import { getSupabaseWriteClient } from '@/lib/supabaseAdmin'
import { effectiveStatus } from '@/lib/scheduled'
import {
  composeTelegramMessage,
  isTelegramContentType,
  publishToTelegram,
  telegramChannelLabel,
  telegramConfig,
  telegramContentUrl,
  telegramExcerptOf,
  telegramMarkerOf,
  telegramSlugOf,
  telegramTableFor,
  telegramTitleOf,
  writeTelegramMarker,
  type TelegramContentType,
  type TelegramRow,
} from '@/lib/telegram'

/**
 * 把一条已发布内容推到 Telegram 频道（@comebrief）。
 *
 * 三种调用者，同一个路由：
 *   ① 后台按钮 / 保存后的自动同步：`Authorization: Bearer <Supabase access token>`
 *   ② cron / curl：`Authorization: Bearer <CRON_SECRET>` 或 `?secret=<CRON_SECRET>`
 *   ③ 只演练：加 `?dry=1`，回显「要发什么」，不发也不写标记
 *
 * 为什么要有这个路由，而不是让每个页面自己 fetch Telegram：
 *   token 只在服务端。页面（浏览器）拿不到，也不该拿到；同时「发消息 + 写
 *   `raw_data.telegram_synced_at`」必须是一次原子的服务端动作 —— 拆到两个地方，
 *   就会出现「发了但没记」「记了但没发」两种重复/丢消息。
 *
 * 幂等：
 *   默认 `raw_data.telegram_synced_at` 有值就跳过（`deduped: true`）。
 *   `force=1` 才允许再发一条 —— 后台按钮在「已经发过一次」时会二次确认，
 *   确认后才带这个参数。
 *
 * 用法：
 *   curl -X POST 'https://<admin-host>/api/admin/telegram-publish?id=<id>&dry=1' \
 *        -H 'Authorization: Bearer $CRON_SECRET'
 *   curl -X POST 'https://<admin-host>/api/admin/telegram-publish?type=quiz&slug=career-test' \
 *        -H 'Authorization: Bearer $CRON_SECRET'
 *   curl -X POST 'https://<admin-host>/api/admin/telegram-publish?id=<id>&force=1' \
 *        -H 'Authorization: Bearer $CRON_SECRET'
 */

export const runtime = 'nodejs'
export const maxDuration = 30
/** 绝不缓存：这是「现在发一条」的动作，被缓存住就等于点了没反应 */
export const dynamic = 'force-dynamic'

const getBearer = (req: NextRequest) => {
  const header = req.headers.get('authorization') || ''
  const match = header.match(/^Bearer\s+(.+)$/i)
  return match?.[1]?.trim() || ''
}

function jsonNoStore(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store, max-age=0' },
  })
}

/** 状态 → 中文（提示语里要能直接读）。 */
function statusLabel(status: string): string {
  if (status === 'published') return '已发布'
  if (status === 'scheduled') return '定时'
  if (status === 'draft') return '草稿'
  return status || '未知'
}

/**
 * 通过返回 null；不通过返回要直接吐给前端的响应。
 * 顺序：先 secret（零网络成本），再 admin（要打一次 Supabase getUser）。
 */
async function authorize(req: NextRequest): Promise<Response | null> {
  const secret = (process.env.CRON_SECRET || '').trim()
  const headerToken = getBearer(req)
  const querySecret = (new URL(req.url).searchParams.get('secret') || '').trim()

  // ① cron / curl 路径
  if (secret && (headerToken === secret || querySecret === secret)) return null

  // ② 后台按钮路径：带了 Bearer 但不是 CRON_SECRET，就当成登录票去验。
  if (headerToken) {
    const auth = await requireAdmin(req)
    if (auth.ok !== false) return null
    // 401 带「登录已过期」、503 表示连不上 Supabase Auth —— 原样透传，前端据此决定是否让人重登
    return auth.response
  }

  if (secret) return jsonNoStore({ ok: false, error: 'unauthorized' }, 401)

  if (process.env.NODE_ENV === 'production') {
    return jsonNoStore(
      {
        ok: false,
        error:
          'CRON_SECRET is not configured, and no admin token was provided. Log in to the admin panel and use the Telegram button, or set CRON_SECRET in the Vercel project env.',
      },
      503
    )
  }

  return null
}

async function handle(req: NextRequest) {
  const denied = await authorize(req)
  if (denied) return denied

  const params = new URL(req.url).searchParams
  const body = req.method === 'GET' ? {} : await req.json().catch(() => ({}))
  const pick = (key: string) => String((body as any)?.[key] ?? params.get(key) ?? '').trim()

  const dry = pick('dry') === '1'
  const force = pick('force') === '1'
  const rawType = pick('type') || 'brief'
  const contentId = pick('id')
  const slugKey = pick('slug')

  if (!isTelegramContentType(rawType)) {
    return jsonNoStore({ ok: false, error: `type 只认 brief / quiz，收到「${rawType}」` }, 400)
  }
  const type: TelegramContentType = rawType
  if (!contentId && !slugKey) {
    return jsonNoStore({ ok: false, error: '缺少 id 或 slug（传 ?id=<uuid> 或 ?slug=<slug>）' }, 400)
  }

  const token = getBearer(req)
  const write = getSupabaseWriteClient(token)
  if (!write.ok || !write.client) {
    return jsonNoStore(
      {
        ok: false,
        error: write.error || '没有可用的写库身份',
        hint: '服务端需要 SUPABASE_SERVICE_ROLE_KEY，或调用者带一张有效的后台登录票',
      },
      500
    )
  }

  const table = telegramTableFor(type)
  let query = write.client.from(table).select('*')
  query = contentId ? query.eq('id', contentId) : query.eq('slug', slugKey)
  const { data: row, error } = await query.maybeSingle()

  if (error) {
    // slug 撞上多行时 maybeSingle 会报 PGRST116 —— 这种数据本身就不该推，说清楚
    return jsonNoStore({ ok: false, error: `读取 ${table} 失败：${error.message || error}` }, 500)
  }
  if (!row) {
    return jsonNoStore({ ok: false, error: `${table} 里找不到这条内容（${contentId || slugKey}）` }, 404)
  }

  // `id` 是这一行的主键，TelegramRow 的索引签名不能证明它存在 —— 显式补上，
  // 这样 `effectiveStatus` / `writeTelegramMarker` 都能直接吃这一行。
  const content = row as TelegramRow & { id: string }
  const status = effectiveStatus(content)
  if (status !== 'published' && !force) {
    return jsonNoStore(
      {
        ok: false,
        error: `这条内容现在是「${statusLabel(status)}」，先发布到线上再同步（确实要发就带 force=1）`,
        status,
      },
      409
    )
  }

  const payload = {
    type,
    title: telegramTitleOf(content),
    excerpt: telegramExcerptOf(type, content),
    slug: telegramSlugOf(content),
  }
  const url = telegramContentUrl(type, payload.slug)

  const marker = telegramMarkerOf(content.raw_data)
  if (marker && !force) {
    return jsonNoStore({
      ok: true,
      deduped: true,
      type,
      id: content.id,
      url,
      synced_at: marker.syncedAt,
      message_id: marker.messageId,
      message: `这条内容 ${marker.syncedAt} 已经同步过频道，本次跳过`,
    })
  }

  // 演练：不发、不写标记，只把「会发出去的那条消息」原样回显。
  if (dry) {
    const config = telegramConfig()
    return jsonNoStore({
      ok: true,
      dry: true,
      type,
      id: content.id,
      status,
      channel: config.channel || telegramChannelLabel(),
      configured: config.ok,
      missing: config.missing,
      url,
      text: composeTelegramMessage({ ...payload, url }),
    })
  }

  const published = await publishToTelegram(payload)
  if (!published.ok) {
    return jsonNoStore(
      {
        ok: false,
        skipped: published.skipped === true,
        type,
        id: content.id,
        url: published.url || url,
        status: published.status,
        error: published.error || '发送失败',
        text: published.text,
      },
      published.skipped ? 503 : 502
    )
  }

  const saved = await writeTelegramMarker(write.client, table, content, published)
  return jsonNoStore({
    ok: true,
    deduped: false,
    type,
    id: content.id,
    url: published.url,
    message_id: published.messageId,
    channel: telegramChannelLabel(),
    synced_at: saved.ok ? String(saved.raw?.telegram_synced_at || '') : '',
    // 发出去了但标记没写：明确告诉前端「下次可能重复」，别让它看起来一切正常。
    warning: saved.ok ? '' : `已发出，但同步标记没写进去：${saved.error}`,
  })
}

export async function POST(req: NextRequest) {
  return handle(req)
}

// GET 也放开：后台按钮与 curl 都是 GET，浏览器里点一下就能演练。
export async function GET(req: NextRequest) {
  return handle(req)
}

