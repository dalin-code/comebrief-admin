/**
 * Telegram 频道同步（@comebrief）—— 服务端唯一入口。
 *
 * 三件事都在这一个文件里，因为它们的形状必须一致：
 *   ① 拼消息：标题 + 摘要 + 带 UTM 的前台链接（`composeTelegramMessage()`）；
 *   ② 发消息：`sendMessage`（`publishToTelegram()`）；
 *   ③ 记状态：把 `telegram_synced_at` / `telegram_message_id` 写回 `raw_data`
 *      （`telegramMarkerOf()` / `withTelegramMarker()` / `writeTelegramMarker()`）。
 *
 * 为什么用 `raw_data` 而不是新加一列：
 *   `articles` / `quizzes` 的 `raw_data` 一直是后台的「旁挂元数据」位（format、hook、
 *   meta、axes…都在这儿）。加一列要走迁移，而审计记录这种字段不参与查询与排序，
 *   没必要为它改表结构；JSONB 里多两个键，前后台都不会受影响。
 *
 * 为什么失败一律不抛：
 *   同步是「发布成功之后的旁路」。频道挂了、token 过期、Telegram 抽风，都不该让
 *   站长看到「保存失败」——稿子明明已经在库里了。函数只回一个结构化结果，由调用方
 *   决定怎么提示；`skipped` 表示「没配环境变量 / 没 slug」，属于正常的空跑。
 *
 * 本文件被后台页面 import 的只有 `telegramMarkerOf()` 这个纯函数（读同步时间用于
 * 显示）。token / channel 只在函数体里从 `process.env` 读，客户端 bundle 里恒为
 * undefined，因此不存在把密钥打进浏览器的路径。
 */

import { contentPathFor } from './growth'
import { SITE_URL } from './siteUrl'

/* ------------------------------------------------------------------ *
 * 1. 契约
 * ------------------------------------------------------------------ */

/** 能同步到频道的两类内容（stories 暂不推送：它们没有稳定的公开详情页策略）。 */
export const TELEGRAM_TYPES = ['brief', 'quiz'] as const
export type TelegramContentType = (typeof TELEGRAM_TYPES)[number]

export function isTelegramContentType(value: unknown): value is TelegramContentType {
  return value === 'brief' || value === 'quiz'
}

/** 内容类型 → 表名 / 消息前缀。少写一个，推出去的就是 404。 */
const CONTENT: Record<TelegramContentType, { table: 'articles' | 'quizzes'; emoji: string; label: string }> = {
  brief: { table: 'articles', emoji: '📰', label: 'Brief' },
  quiz: { table: 'quizzes', emoji: '🧠', label: 'Quiz' },
}

export function telegramTableFor(type: TelegramContentType): 'articles' | 'quizzes' {
  return CONTENT[type].table
}

/** `articles` / `quizzes` → 内容类型。别的表返回 null（调用方据此跳过）。 */
export function telegramTypeForTable(table: string): TelegramContentType | null {
  if (table === 'articles') return 'brief'
  if (table === 'quizzes') return 'quiz'
  return null
}

/** 频道链接的渠道标记。看后台「增长」里的渠道占比时，Telegram 能单独成一行。 */
export const TELEGRAM_UTM_SOURCE = 'telegram'
export const TELEGRAM_UTM_MEDIUM = 'channel'

/** Telegram 单条消息上限 4096 字符（含链接），留 1 个字符给截断省略号。 */
export const TELEGRAM_TEXT_LIMIT = 4096
export const TELEGRAM_TITLE_LIMIT = 160
export const TELEGRAM_EXCERPT_LIMIT = 220

const API_BASE = 'https://api.telegram.org'
/** 8 秒就够：Telegram 的 p99 在 1 秒级，超时说明网络有问题，别让发布流程干等。 */
const REQUEST_TIMEOUT_MS = 8000

/* ------------------------------------------------------------------ *
 * 2. 消息内容（纯函数，scripts/check-telegram.mts 直接断言这一段）
 * ------------------------------------------------------------------ */

/** 一条 articles / quizzes 行。列可能缺（SQL 没跑全），一律按可选处理。 */
export type TelegramRow = Record<string, any>

const asText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

const rawOf = (row: TelegramRow | null | undefined): TelegramRow =>
  row?.raw_data && typeof row.raw_data === 'object' && !Array.isArray(row.raw_data) ? row.raw_data : {}

/**
 * 折叠空白 + 按上限截断。
 *
 * 超长时退到最近的空格断句（只在退完还剩 60% 以上时才退）—— 中文没有空格，
 * 退不到就硬切。两种语言都不会出现「半个词 + 省略号」的难看结果。
 */
export function clampText(value: unknown, limit: number): string {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return ''
  if (text.length <= limit) return text
  const cut = text.slice(0, limit)
  const space = cut.lastIndexOf(' ')
  const body = space > limit * 0.6 ? cut.slice(0, space) : cut
  return `${body.trimEnd()}…`
}

/** 标题：正文标题优先，raw_data 兜底（axes 卷的 title 存在 raw_data 里）。 */
export function telegramTitleOf(row: TelegramRow | null | undefined): string {
  const raw = rawOf(row)
  const title = asText(row?.title) || asText(raw.title) || 'Untitled'
  return clampText(title, TELEGRAM_TITLE_LIMIT)
}

/**
 * 摘要：按「人手写过的优先级」取第一个非空项，不调用 AI。
 *
 *   brief → excerpt → seo_description → TL;DR → 正文首段（剥标签）
 *   quiz  → description → seo_description → TL;DR → hook
 *
 * 全都空就返回 `''`，消息里少一段，而不是硬编一句「点击查看详情」。
 */
export function telegramExcerptOf(
  type: TelegramContentType,
  row: TelegramRow | null | undefined
): string {
  const raw = rawOf(row)
  const candidates =
    type === 'brief'
      ? [
          row?.excerpt,
          raw.excerpt,
          row?.seo_description,
          raw.seo_description,
          row?.ai_tldr_summary,
          raw.ai_tldr_summary,
          stripHtml(row?.content_html ?? row?.content ?? raw.content_html),
        ]
      : [
          row?.description,
          raw.description,
          row?.seo_description,
          raw.seo_description,
          row?.ai_tldr_summary,
          raw.ai_tldr_summary,
          raw.hook,
        ]
  for (const candidate of candidates) {
    const text = clampText(candidate, TELEGRAM_EXCERPT_LIMIT)
    if (text) return text
  }
  return ''
}

/** 详情页 key：有 slug 用 slug，没有就用 id（前台会 301 到 slug 版）。 */
export function telegramSlugOf(row: TelegramRow | null | undefined): string {
  return asText(row?.slug) || asText(row?.id)
}

/** 粗剥 HTML（只用于摘出正文首段做摘要，不做渲染）。 */
export function stripHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
}

/**
 * 频道里那条链接：站内路径 + UTM。
 *
 * 用 `lib/growth.ts` 的 `contentPathFor()` 拼路径（与 IndexNow、社媒文案同一份
 * 前缀表），用 `lib/siteUrl.ts` 的 `SITE_URL` 拼域名（脏环境变量会被归一化），
 * 所以预览环境推出去的是预览域名，线上推出去的是主域。
 */
export function telegramContentUrl(
  type: TelegramContentType,
  slugOrId: unknown,
  origin: string = SITE_URL
): string {
  const key = String(slugOrId ?? '').trim()
  if (!key) return ''
  const path = contentPathFor(CONTENT[type].table, key)
  if (!path) return ''
  try {
    const url = new URL(path, origin)
    url.searchParams.set('utm_source', TELEGRAM_UTM_SOURCE)
    url.searchParams.set('utm_medium', TELEGRAM_UTM_MEDIUM)
    return url.toString()
  } catch {
    return ''
  }
}

export type TelegramMessageInput = {
  type: TelegramContentType
  title: string
  excerpt?: string | null
  url: string
}

/**
 * 一条频道消息的正文。
 *
 *    📰 标题
 *
 *    摘要
 *
 *    https://comebrief.com/briefs/xxx?utm_source=telegram&utm_medium=channel
 *
 * 不用 `parse_mode`：标题与摘要都是用户内容，Markdown/HTML 模式下任何一个
 * `*` `_` `&` `<` 都可能让 Telegram 直接 400（"can't parse entities"）。
 * 纯文本 + 链接预览（Telegram 自己抓 OG 卡）视觉上已经够，且绝不会因为文案
 * 里带了个星号就发不出去。
 */
export function composeTelegramMessage(input: TelegramMessageInput): string {
  const head = `${CONTENT[input.type].emoji} ${clampText(input.title, TELEGRAM_TITLE_LIMIT)}`.trim()
  const excerpt = clampText(input.excerpt, TELEGRAM_EXCERPT_LIMIT)
  const url = String(input.url ?? '').trim()
  const lines = [head]
  if (excerpt) lines.push('', excerpt)
  if (url) lines.push('', url)
  const text = lines.join('\n')
  return text.length <= TELEGRAM_TEXT_LIMIT
    ? text
    : `${text.slice(0, TELEGRAM_TEXT_LIMIT - 1).trimEnd()}…`
}

/* ------------------------------------------------------------------ *
 * 3. 同步标记（raw_data.telegram_synced_at / telegram_message_id）
 * ------------------------------------------------------------------ */

export type TelegramMarker = { syncedAt: string; messageId: number | null }

/** 读标记；没同步过返回 null（老内容都走这条路）。 */
export function telegramMarkerOf(raw: unknown): TelegramMarker | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const source = raw as Record<string, unknown>
  const syncedAt = asText(source.telegram_synced_at)
  if (!syncedAt) return null
  const id = Number(source.telegram_message_id)
  return { syncedAt, messageId: Number.isFinite(id) && id > 0 ? id : null }
}

/**
 * 写入标记（纯函数，返回新的 raw_data）。
 *
 * 只动三个键，其余键（format / hook / meta / axes / 全部题目）原样保留 ——
 * 写标记绝不能顺手把内容「洗」一遍。
 */
export function withTelegramMarker(
  raw: unknown,
  marker: { syncedAt: string; messageId?: number | null; url?: string }
): Record<string, unknown> {
  const base =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {}
  const next: Record<string, unknown> = {
    ...base,
    telegram_synced_at: marker.syncedAt,
    telegram_message_id: marker.messageId ?? null,
  }
  if (marker.url) next.telegram_url = marker.url
  return next
}

/* ------------------------------------------------------------------ *
 * 4. 环境变量
 * ------------------------------------------------------------------ */

const cleanEnv = (value: unknown): string =>
  String(value ?? '')
    .trim()
    .replace(/^["']|["']$/g, '')

export type TelegramConfig = {
  ok: boolean
  token: string
  channel: string
  /** 缺了哪几个（用于提示「去 Vercel 补哪一项」） */
  missing: string[]
}

/**
 * 读 `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHANNEL_ID`。
 *
 * 每次调用都现读 `process.env`，不在模块顶层缓存：Vercel 上改环境变量不会
 * 重启已存在的函数实例，缓存住就会出现「配了但一直说没配」。
 */
export function telegramConfig(): TelegramConfig {
  const token = cleanEnv(process.env.TELEGRAM_BOT_TOKEN)
  const channel = cleanEnv(process.env.TELEGRAM_CHANNEL_ID)
  const missing: string[] = []
  if (!token) missing.push('TELEGRAM_BOT_TOKEN')
  if (!channel) missing.push('TELEGRAM_CHANNEL_ID')
  return { ok: missing.length === 0, token, channel, missing }
}

/** 频道地址可以公开显示（@comebrief）；token 永远不出现在任何返回值里。 */
export function telegramChannelLabel(): string {
  return telegramConfig().channel || '@comebrief'
}

/**
 * token 的「形状」自检：`123456789:AAHdqTcv…`（纯数字 ID + 冒号 + 35 位字符）。
 *
 * 为什么要在发请求前先看形状：少粘了 `数字ID:` 那一半时，Telegram **不会**回 401，
 * 而是直接 404 `Not Found` —— 那句话完全看不出「是你少复制了一半」，只会在后台
 * 变成一个看起来像「接口没了」的报错。这里提前说清楚，一个请求都不用发。
 *
 * 返回空串 = 形状没问题（真正的有效性只有 getMe 才知道，见 scripts/telegram-probe.mts）。
 */
export function telegramTokenShapeProblem(token: unknown): string {
  const value = cleanEnv(token)
  if (!value) return ''
  const cut = value.indexOf(':')
  if (cut <= 0) {
    return 'TELEGRAM_BOT_TOKEN 少了前半段：完整形式是「数字ID:35位字符」（@BotFather 里那一整行，冒号前面的数字也要复制）'
  }
  if (!/^\d+$/.test(value.slice(0, cut))) {
    return 'TELEGRAM_BOT_TOKEN 冒号前面应该是纯数字的机器人 ID，现在是别的字符 —— 大概是复制的时候串行了'
  }
  if (value.slice(cut + 1).length < 20) {
    return 'TELEGRAM_BOT_TOKEN 冒号后面那半段太短（正常 35 位）—— 多半没复制完整'
  }
  return ''
}

/* ------------------------------------------------------------------ *
 * 5. 发送
 * ------------------------------------------------------------------ */

export type TelegramPublishInput = {
  type: TelegramContentType
  title: string
  excerpt?: string | null
  /** slug 或 id */
  slug: string
}

export type TelegramPublishResult = {
  ok: boolean
  /** 没发出去但**不是错误**：缺环境变量、没 slug。调用方不要提示成「失败」。 */
  skipped?: boolean
  url: string
  text: string
  messageId: number | null
  /** 给人看的一句话（不含 token） */
  error?: string
  /** Telegram 的 error_code，或 HTTP 状态 */
  status?: number
}

/** Telegram 的英文原文 → 站长能照着做的一句话。 */
export function describeTelegramError(errorCode: number, description: string): string {
  const detail = String(description || '').trim()
  if (errorCode === 401) {
    return 'Bot token 无效或已被吊销（Telegram 返回 Unauthorized）：去 @BotFather → /mybots → 选中机器人 → API Token 重新取一个'
  }
  if (errorCode === 403) {
    return `机器人不在频道里或没有发消息权限：把机器人加为频道管理员（Telegram 原文：${detail || 'Forbidden'}）`
  }
  if (errorCode === 400) {
    return `Telegram 拒收这条消息：${detail || 'chat_id 不对 —— 频道用户名要带 @'}`
  }
  if (errorCode === 429) {
    return '发得太频繁，Telegram 限流了，过一两分钟再试'
  }
  if (errorCode === 404) {
    return `Telegram 说 Not Found：多半是 TELEGRAM_BOT_TOKEN 少了「数字ID:」前半段，其次才是频道用户名写错（原文：${detail || 'Not Found'}）`
  }
  return detail || `Telegram 返回 HTTP ${errorCode}`
}

/**
 * 发一条消息到频道。**永不抛错**。
 *
 * 返回 `skipped: true` 的两种正常情况：没配 token/channel（本地、预览），
 * 或者这条内容没有 slug/id（还没保存过）。
 */
export async function publishToTelegram(input: TelegramPublishInput): Promise<TelegramPublishResult> {
  const url = telegramContentUrl(input.type, input.slug)
  const text = composeTelegramMessage({
    type: input.type,
    title: input.title,
    excerpt: input.excerpt,
    url,
  })

  const config = telegramConfig()
  if (!config.ok) {
    // 本地开发 / 预览部署没有这两个变量是常态：只打一行日志，绝不抛错。
    console.log('[telegram] 跳过：没有配置', config.missing.join(' / '))
    return {
      ok: false,
      skipped: true,
      url,
      text,
      messageId: null,
      error: `没有配置 ${config.missing.join(' / ')}`,
    }
  }
  if (!url) {
    console.log('[telegram] 跳过：这条内容没有 slug / id，拼不出前台链接')
    return {
      ok: false,
      skipped: true,
      url,
      text,
      messageId: null,
      error: '没有 slug / id，拼不出前台链接',
    }
  }
  // 形状不对时 Telegram 只会回一句 404 Not Found（不是 401），看不出来是少粘了一半。
  const shapeProblem = telegramTokenShapeProblem(config.token)
  if (shapeProblem) {
    console.error('[telegram] 跳过：', shapeProblem)
    return { ok: false, skipped: true, url, text, messageId: null, error: shapeProblem }
  }

  try {
    const res = await fetch(`${API_BASE}/bot${config.token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: config.channel,
        text,
        // 让 Telegram 自己抓 OG 卡（/og 路由已在边缘缓存）。
        // show_above_text: false —— 先读标题与摘要，再看到大图；置 true 会把图顶到
        // 首屏之外，频道里那条消息看起来就只剩一张图。
        link_preview_options: { is_disabled: false, show_above_text: false, prefer_large_media: true },
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    const data: any = await res.json().catch(() => null)

    if (!res.ok || data?.ok !== true) {
      const errorCode = Number(data?.error_code) || res.status
      const error = describeTelegramError(errorCode, String(data?.description || ''))
      console.error('[telegram] sendMessage 失败：', errorCode, error)
      return { ok: false, url, text, messageId: null, error, status: errorCode }
    }

    const messageId = Number(data?.result?.message_id)
    return { ok: true, url, text, messageId: Number.isFinite(messageId) ? messageId : null }
  } catch (e: any) {
    const reason =
      e?.name === 'TimeoutError' ? `请求超时（${REQUEST_TIMEOUT_MS}ms）` : String(e?.message || e)
    console.error('[telegram] sendMessage 抛错：', reason)
    return { ok: false, url, text, messageId: null, error: reason }
  }
}

/* ------------------------------------------------------------------ *
 * 6. 写库（标记 + 批量）
 * ------------------------------------------------------------------ */

/**
 * 把同步标记写回这一行的 `raw_data`。
 *
 * 失败**不抛**，但要打日志：标记没写进去 = 下次保存还会再发一遍，
 * 「频道里出现两条一模一样的」的根因就在这里。
 */
export async function writeTelegramMarker(
  client: any,
  table: 'articles' | 'quizzes',
  row: TelegramRow,
  result: Pick<TelegramPublishResult, 'url' | 'messageId'>,
  syncedAt: string = new Date().toISOString()
): Promise<{ ok: boolean; raw?: Record<string, unknown>; error?: string }> {
  const raw = withTelegramMarker(row?.raw_data, {
    syncedAt,
    messageId: result.messageId,
    url: result.url,
  })
  const { error } = await client.from(table).update({ raw_data: raw }).eq('id', row.id)
  if (error) {
    console.error('[telegram] 同步标记写入失败：', table, row?.id, error?.message || error)
    return { ok: false, error: String(error?.message || error) }
  }
  return { ok: true, raw }
}

export type TelegramBatchResult = {
  sent: Array<{ id: string; messageId: number | null; url: string }>
  /** 已经同步过 / 缺配置 / 没 slug —— 不是错误 */
  skipped: Array<{ id: string; reason: string }>
  failed: Array<{ id: string; error: string }>
  /** 发成功但标记没写进去：下次会重复发 */
  warnings: string[]
  /** 环境变量是否齐（false = 整段空跑，调用方应在响应里说明） */
  configured: boolean
}

/**
 * 批量推（定时发布用）：按 id 读行 → 逐条判定 → 发 → 写标记。
 *
 * 不给 `force` 时，`raw_data.telegram_synced_at` 已存在的一律跳过 ——
 * 这是「重复保存不会重复发」的唯一闸门。
 */
export async function publishRowsToTelegram(
  client: any,
  table: 'articles' | 'quizzes',
  ids: string[],
  options: { force?: boolean } = {}
): Promise<TelegramBatchResult> {
  const result: TelegramBatchResult = {
    sent: [],
    skipped: [],
    failed: [],
    warnings: [],
    configured: telegramConfig().ok,
  }

  const type = telegramTypeForTable(table)
  const list = (ids || []).map((id) => String(id || '').trim()).filter(Boolean)
  if (!type || list.length === 0) return result

  const { data, error } = await client.from(table).select('*').in('id', list)
  if (error) {
    console.error('[telegram] 读取待同步内容失败：', error?.message || error)
    result.failed.push({ id: list.join(','), error: String(error?.message || error) })
    return result
  }

  for (const row of (data || []) as TelegramRow[]) {
    const marker = telegramMarkerOf(row?.raw_data)
    if (marker && !options.force) {
      result.skipped.push({ id: String(row.id), reason: `已同步过（${marker.syncedAt}）` })
      continue
    }

    const published = await publishToTelegram({
      type,
      title: telegramTitleOf(row),
      excerpt: telegramExcerptOf(type, row),
      slug: telegramSlugOf(row),
    })
    if (published.skipped) {
      result.skipped.push({ id: String(row.id), reason: published.error || '缺少配置' })
      continue
    }
    if (!published.ok) {
      result.failed.push({ id: String(row.id), error: published.error || '发送失败' })
      continue
    }

    result.sent.push({ id: String(row.id), messageId: published.messageId, url: published.url })
    const saved = await writeTelegramMarker(client, table, row, published)
    if (!saved.ok) {
      result.warnings.push(
        `${row.id}：已发到频道，但同步标记没写进去（${saved.error}），下次保存可能重复发`
      )
    }
  }

  return result
}



