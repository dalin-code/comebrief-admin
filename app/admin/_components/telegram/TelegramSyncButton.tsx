'use client'

import { useState } from 'react'
import { AlertCircle, CheckCircle2, Info, Loader2, Send } from 'lucide-react'
import { formatTelegramTime, syncToTelegram } from './actions'

/**
 * 「同步到 Telegram」按钮（@comebrief 频道）。
 *
 * 放在运营物料的社交分发区，形状对齐 `IndexNowButton`：自带 toast、不依赖页面
 * 本来没有的提示状态、任何页面插一个就能用。
 *
 * 三条行为上的讲究：
 *   ① **已经发过会先问一句**。`raw_data.telegram_synced_at` 有值 = 频道里已经有
 *      这一条了；再点是「重复推送」，必须让站长明确确认（`force=1`）。
 *   ② **没保存过就发不了**。没有 id / slug 时按钮置灰并说明原因 —— 否则点下去
 *      只会得到 404。
 *   ③ **没配 token 不算错误**。本地 / 预览环境下服务端返回 `skipped`，这里用琥珀色
 *      提示「去配环境变量」，不是红色报错。
 */

type ToastKind = 'success' | 'warn' | 'error'

const TOAST_STYLE: Record<ToastKind, string> = {
  success: 'bg-slate-900 text-white',
  warn: 'bg-amber-500 text-white',
  error: 'bg-rose-500 text-white',
}

export default function TelegramSyncButton({
  type,
  id,
  slug,
  syncedAt: syncedAtProp = '',
  className = '',
  iconSize = 13,
}: {
  type: 'brief' | 'quiz'
  /** 内容 id；新建未保存时为空 */
  id?: string
  /** 没有 id 时用 slug */
  slug?: string
  /** 已经同步过的时间（`raw_data.telegram_synced_at`） */
  syncedAt?: string
  /** 调用方补齐 padding / rounded / 字号 */
  className?: string
  iconSize?: number
}) {
  const [busy, setBusy] = useState(false)
  const [syncedAt, setSyncedAt] = useState(syncedAtProp)
  const [toast, setToast] = useState<{ kind: ToastKind; msg: string } | null>(null)

  const key = String(id || slug || '').trim()
  const already = Boolean(String(syncedAt || '').trim())

  const say = (kind: ToastKind, msg: string) => {
    setToast({ kind, msg })
    window.setTimeout(() => setToast(null), kind === 'error' ? 9000 : 5000)
  }

  const push = async () => {
    if (busy) return
    if (!key) {
      say('warn', '这条内容还没有前台地址，先保存一次再同步')
      return
    }
    // 已经发过一次：再发就是频道里出现第二条重复消息，必须确认
    if (already) {
      const when = formatTelegramTime(syncedAt) || '之前'
      const ok = window.confirm(`这条内容 ${when} 已经同步到 Telegram 频道了。\n\n要再发一条吗？（频道里会出现重复消息）`)
      if (!ok) return
    }

    setBusy(true)
    setToast(null)
    try {
      const result = await syncToTelegram({
        type,
        id: id ? String(id) : undefined,
        slug: id ? undefined : slug ? String(slug) : undefined,
        force: already,
      })

      if (result.syncedAt) setSyncedAt(result.syncedAt)

      if (result.skipped) say('warn', result.message)
      else if (!result.ok) say('error', result.message)
      else if (result.deduped) say('warn', result.message)
      else say('success', result.message)
    } catch (e: any) {
      say('error', e?.message || '同步失败')
    } finally {
      setBusy(false)
    }
  }

  const title = already
    ? `已经同步过频道（${formatTelegramTime(syncedAt)}）。再点会再发一条。`
    : key
      ? '把这条内容发到 Telegram 频道 @comebrief（带 utm_source=telegram 的链接）'
      : '先保存一次内容，才能同步到频道'

  return (
    <>
      <button
        type="button"
        onClick={push}
        disabled={busy}
        title={title}
        className={`flex items-center justify-center gap-1.5 border font-black tracking-widest shadow-sm transition-all disabled:cursor-not-allowed disabled:opacity-60 ${
          already
            ? 'border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100 hover:border-slate-300'
            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:border-slate-300'
        } ${className}`}
      >
        {busy ? <Loader2 size={iconSize} className="animate-spin" /> : <Send size={iconSize} />}
        <span>{busy ? '发送中…' : already ? '再发一次' : '同步到 Telegram'}</span>
      </button>

      {toast && (
        <div
          className={`fixed bottom-8 right-8 z-[300] flex max-w-md items-start gap-3 rounded-2xl px-6 py-4 shadow-2xl animate-in fade-in slide-in-from-bottom-4 ${TOAST_STYLE[toast.kind]}`}
        >
          {toast.kind === 'success' ? (
            <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-400" />
          ) : toast.kind === 'warn' ? (
            <Info size={16} className="mt-0.5 shrink-0" />
          ) : (
            <AlertCircle size={16} className="mt-0.5 shrink-0" />
          )}
          <p className="text-[11px] font-black leading-relaxed">{toast.msg}</p>
        </div>
      )}
    </>
  )
}
