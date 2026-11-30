'use client'

import { getFreshAccessToken } from '@/lib/clientAuth'

/**
 * 后台页面对 `/api/admin/telegram-publish` 的唯一封装。
 *
 * 为什么单独一个文件：三个地方要用同一套「取票 → 敲路由 → 把服务端的话转成人话」——
 * 编辑器保存后的自动同步（fire-and-forget）、GrowthPanel 里的手动按钮、Quiz Studio
 * 的发布切换。复制三遍必然有一遍忘了区分 409（还没发布）和 503（没配 token）。
 *
 * 服务端已经做了幂等：不带 `force` 时，`raw_data.telegram_synced_at` 有值就跳过。
 * 所以「自动同步」可以放心地每次都调用 —— 重复保存不会重复发。
 */

export type TelegramSyncInput = {
  type: 'brief' | 'quiz'
  /** 内容 id（保存后才有） */
  id?: string
  /** 没有 id 时用 slug；两者都没有就不同步 */
  slug?: string
  /** 已经发过一次、站长二次确认后要再发一条 */
  force?: boolean
}

export type TelegramSyncOutcome = {
  ok: boolean
  /** 给站长看的一句话（服务端原文优先，不自己改写错误） */
  message: string
  /** 服务端判定「早就发过」，本次没发 */
  deduped?: boolean
  /** 没配 token / channel，属于空跑，不算失败 */
  skipped?: boolean
  syncedAt?: string
  messageId?: number | null
  url?: string
}

/** 后端 503 = admin 路由连不上 Supabase Auth，或没配 Telegram 变量；401 = 票过期。 */
function describeStatus(status: number): string {
  if (status === 401) return '登录已过期，请刷新页面重新登录'
  if (status === 503) return '服务端暂时不可用，稍后重试即可'
  return `请求失败（HTTP ${status}）`
}

/**
 * 同步一条内容到频道。
 *
 * 永远不抛错 —— 调用方（保存流程）不该因为频道挂了而把稿子判成「保存失败」。
 */
export async function syncToTelegram(input: TelegramSyncInput): Promise<TelegramSyncOutcome> {
  try {
    if (!input.id && !input.slug) {
      return { ok: false, skipped: true, message: '这条内容还没保存过，先保存再同步' }
    }

    const token = await getFreshAccessToken()
    if (!token) return { ok: false, message: '登录已过期，请刷新页面重新登录' }

    const params = new URLSearchParams({ type: input.type })
    if (input.id) params.set('id', input.id)
    else if (input.slug) params.set('slug', input.slug)
    if (input.force) params.set('force', '1')

    const res = await fetch(`/api/admin/telegram-publish?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    })
    const data: any = await res.json().catch(() => null)

    if (!res.ok) {
      const message = String(data?.error || describeStatus(res.status))
      // 503 + skipped = 服务端没配 TELEGRAM_*，属于「本地/预览环境正常空跑」，别吓人
      if (data?.skipped === true) {
        return { ok: false, skipped: true, message: `没发出去：${message}` }
      }
      return { ok: false, message }
    }

    if (data?.deduped === true) {
      return {
        ok: true,
        deduped: true,
        message: String(data?.message || '这条内容已经同步过频道，本次跳过'),
        syncedAt: String(data?.synced_at || ''),
        messageId: Number(data?.message_id) || null,
        url: String(data?.url || ''),
      }
    }

    const messageId = Number(data?.message_id)
    const warning = String(data?.warning || '')
    return {
      ok: true,
      deduped: false,
      message: warning
        ? `已发到 Telegram，但同步标记没写进去（${warning}），下次保存可能重复发`
        : `已发到 Telegram 频道${Number.isFinite(messageId) && messageId > 0 ? `（message #${messageId}）` : ''}`,
      syncedAt: String(data?.synced_at || new Date().toISOString()),
      messageId: Number.isFinite(messageId) && messageId > 0 ? messageId : null,
      url: String(data?.url || ''),
    }
  } catch (e: any) {
    return { ok: false, message: String(e?.message || e) }
  }
}

/**
 * 保存流程里的「后台顺手推一条」。
 *
 * 不 await、不阻塞跳转，失败只打一行 console —— 站长不需要为「频道没推到」
 * 做任何决定，重开编辑页点一次「同步到 Telegram」就能补。
 */
export function autoSyncToTelegram(input: TelegramSyncInput): void {
  void syncToTelegram(input).then((result) => {
    if (result.deduped) {
      console.log('[telegram] 自动同步跳过：这条内容早就发过频道')
      return
    }
    if (!result.ok) {
      console.warn('[telegram] 自动同步没成功：', result.message)
      return
    }
    console.log('[telegram]', result.message)
  })
}

/** 按钮上的时间标记：`11-30 14:05`（本地时区）。 */
export function formatTelegramTime(value?: string | null): string {
  const text = String(value || '').trim()
  if (!text) return ''
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
