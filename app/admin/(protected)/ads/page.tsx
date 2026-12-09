'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { CircleHelp, Eye, Image as ImageIcon, Laptop, LayoutGrid, Megaphone, Moon, MousePointerClick, Pencil, RefreshCw, Smartphone, Trash2, Upload, X } from 'lucide-react'
import imageCompression from 'browser-image-compression'
import { getFreshAccessToken } from '@/lib/clientAuth'
import { supabase } from '@/lib/supabase'
import { AD_SLOTS, type AdSlotId } from '@/lib/adsSlots'
import type { AdPatch } from '@/lib/adsAdmin'
import { dayFormat, isQueuePreview, timeFormat } from '@/lib/publishQueue'

type Stats = { clicks7d: number; impressions7d: number; clicksTotal: number; ctr: number | null }
type Ad = AdPatch & { id: string | null; position: AdSlotId; updated_at?: string | null }
type AdsData = { ads: Ad[]; stats: Record<string, Stats>; notes: string[]; unknownPositions: string[] }
type Filter = 'all' | 'running' | 'off' | 'scheduled' | 'ended' | 'empty'
const panel = 'rounded-2xl border border-slate-200 bg-white shadow-sm'
const focus = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-700'
const control = `inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${focus}`
const button = `${control} border border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50`
const primary = `${control} bg-slate-900 px-4 text-white hover:bg-slate-700`
const input = 'mt-1.5 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-cyan-700 focus:outline focus:outline-1 focus:outline-cyan-700'
const previewKey = 'comebrief-ads-preview'
const creativeFields = ['ad_code', 'mobile_ad_code', 'image_url', 'mobile_image_url', 'dark_image_url', 'link'] as const
const fields = [
  { key: 'title', label: '素材名称', group: 'creative' },
  { key: 'link', label: '目标链接', group: 'creative' },
  { key: 'image_url', label: '桌面图片地址', group: 'creative' },
  { key: 'mobile_image_url', label: '移动端图片地址', group: 'creative' },
  { key: 'dark_image_url', label: '深色备选图片地址', group: 'creative' },
  { key: 'start_at', label: '开始时间', type: 'datetime-local', group: 'delivery' },
  { key: 'end_at', label: '结束时间', type: 'datetime-local', group: 'delivery' },
  { key: 'categories', label: '分类定向', placeholder: '留空表示不限分类', group: 'delivery' },
  { key: 'weight', label: '权重（1–100）', type: 'number', group: 'delivery' },
  { key: 'ad_code', label: '桌面广告代码', multiline: true, group: 'code' },
  { key: 'mobile_ad_code', label: '移动端广告代码', multiline: true, group: 'code' },
] as const
type Field = typeof fields[number]['key']
type ImageField = 'image_url' | 'mobile_image_url' | 'dark_image_url'
const filterOrder = ['all', 'running', 'scheduled', 'ended', 'off', 'empty'] as const

const states: Record<Exclude<Filter, 'all'>, { label: string; badge: string }> = {
  running: { label: '投放中', badge: 'bg-emerald-50 text-emerald-800' },
  off: { label: '已关闭', badge: 'bg-slate-100 text-slate-700' },
  scheduled: { label: '待开始', badge: 'bg-cyan-50 text-cyan-900' },
  ended: { label: '已结束', badge: 'bg-amber-50 text-amber-800' },
  empty: { label: '缺少素材', badge: 'bg-slate-100 text-slate-700' },
}

function nonEmpty(value?: string | null) {
  return Boolean(value?.trim()) && !/^(null|undefined)$/i.test(value!.trim())
}

function hasCreative(ad: AdPatch) {
  return nonEmpty(ad.ad_code) || nonEmpty(ad.mobile_ad_code)
    || ([ad.image_url, ad.mobile_image_url, ad.dark_image_url].some(nonEmpty) && nonEmpty(ad.link))
}

function statusOf(ad: Ad, now: number): Exclude<Filter, 'all'> {
  if (!hasCreative(ad)) return 'empty'
  if (!ad.active) return 'off'
  if (ad.end_at && Date.parse(ad.end_at) <= now) return 'ended'
  if (ad.start_at && Date.parse(ad.start_at) > now) return 'scheduled'
  return 'running'
}

function creativeSource(ad: Ad) {
  const code = `${ad.ad_code || ''} ${ad.mobile_ad_code || ''}`
  if (/adsbygoogle|googlesyndication|doubleclick/i.test(code)) return 'AdSense / AdX'
  if (/click-\d|anrdoezrs|tkqlhce|jdoqocy|kqzyfj|dpbolvw|awltovhc|lduhtrp|tqlkg|ftjcfx/i.test(code)) return 'Affiliate (CJ)'
  if (nonEmpty(code)) return 'HTML / JS'
  return hasCreative(ad) ? '图片 + 链接' : '未配置'
}

function timeLabel(value?: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return ''
  const date = new Date(value)
  return `${dayFormat.format(date)}T${timeFormat.format(date)}`
}

function fieldValue(ad: Ad, key: Field): string {
  if (key === 'categories') return ad.categories?.join(', ') || ''
  if (key === 'start_at' || key === 'end_at') return timeLabel(ad[key])
  return String(ad[key] ?? (key === 'weight' ? 1 : ''))
}

function adSample(): AdsData {
  const now = Date.now()
  const creative = { image_url: '/icon.svg', link: '/quizzes' }
  return {
    ads: [
      { id: 'example-home', position: 'HOME_MID', title: 'ComeBrief 测验精选', ...creative, active: true },
      { id: 'example-detail', position: 'DETAIL_BOTTOM', title: 'Stories 精选', ...creative, link: '/stories', active: false },
      { id: 'example-quiz', position: 'QUIZ_FOOTER', title: '周末简报', ...creative, link: '/briefs', active: true, start_at: new Date(now + 86_400_000).toISOString() },
    ],
    stats: { 'example-home': { clicks7d: 32, impressions7d: 1260, clicksTotal: 167, ctr: 32 / 1260 } },
    notes: [],
    unknownPositions: [],
  }
}

async function apiCall(body?: { position: AdSlotId; action: 'save' | 'clear'; patch?: AdPatch }) {
  const token = await getFreshAccessToken()
  if (!token) throw new Error('登录已过期，请重新登录。')
  const response = await fetch('/api/admin/ads', {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok || result.ok === false) throw new Error(result.error || `请求失败（${response.status}）`)
  return result
}

export default function AdsAdmin() {
  const [data, setData] = useState<AdsData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [now, setNow] = useState(0)
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [editing, setEditing] = useState<Ad | null>(null)
  const [draft, setDraft] = useState<Partial<Record<Field, string>>>({})
  const [editorError, setEditorError] = useState('')
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop')
  const [dark, setDark] = useState(false)
  const [imageTarget, setImageTarget] = useState<ImageField>('image_url')
  const [discard, setDiscard] = useState(false)
  const [noticeIsWarning, setNoticeIsWarning] = useState(false)
  const [clear, setClear] = useState<Ad | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const clearDialog = useRef<HTMLDialogElement>(null)
  const lock = useRef(false)
  const staged = useRef<Partial<Record<ImageField, { file: File; url: string; remote?: string }>>>({})

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const stored = isQueuePreview ? sessionStorage.getItem(previewKey) : null
      setData(isQueuePreview ? (stored ? JSON.parse(stored) : adSample()) : await apiCall())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法加载广告位。')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    setNow(Date.now())
    void load()
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [load])

  useEffect(() => {
    if (editing && !dialog.current?.open) dialog.current?.showModal()
    if (clear && !clearDialog.current?.open) clearDialog.current?.showModal()
  }, [editing, clear])

  async function commit(ad: Ad, patch: AdPatch | null, fromEditor = false) {
    if (!data || lock.current || loading) return
    lock.current = true
    setBusy(true)
    setError('')
    setEditorError('')
    setNotice('')
    try {
      const payload = patch ?? { ...Object.fromEntries(creativeFields.map(key => [key, null])), active: false }
      let row: Ad
      let warnings: string[] = []
      if (isQueuePreview) {
        row = { ...ad, ...payload, id: ad.id ?? `example-${ad.position}`, updated_at: new Date().toISOString() }
        if (!hasCreative(row)) row.active = false
      } else {
        if (fromEditor && patch) {
          const storage = supabase.storage.from('ad-images')
          for (const [key, asset] of Object.entries(staged.current) as [ImageField, { file: File; url: string; remote?: string }][]) {
            if (patch[key] !== asset.url) continue
            if (!asset.remote) {
              const path = `fallbacks/${ad.position}-${crypto.randomUUID()}.webp`
              const { error } = await storage.upload(path, asset.file, { cacheControl: '3600' })
              if (error) throw error
              asset.remote = storage.getPublicUrl(path).data.publicUrl
            }
            patch[key] = asset.remote
          }
        }
        const result = await apiCall({ position: ad.position, action: patch ? 'save' : 'clear', patch: patch ?? undefined })
        if (!result.row) throw new Error('保存响应缺少广告数据，请刷新后核对。')
        row = result.row
        warnings = result.warnings || []
      }
      const next = { ...data, ads: [...data.ads.filter(item => item.position !== row.position), row] }
      if (isQueuePreview) sessionStorage.setItem(previewKey, JSON.stringify(next))
      setData(next)
      setNoticeIsWarning(warnings.length > 0)
      setNotice(warnings.length ? warnings.join('。') : patch ? (isQueuePreview ? '样例广告配置已保存。' : '广告配置已保存。') : '已清空素材并关闭广告位。')
      if (fromEditor) setEditing(null)
      setClear(null)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '保存失败，请重试。'
      if (fromEditor) setEditorError(message)
      else setError(message)
      if (!patch) setClear(null)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  function edit(ad: Ad) {
    staged.current = {}
    setDraft({})
    setEditorError('')
    setDevice('desktop')
    setDark(false)
    setImageTarget('image_url')
    setDiscard(false)
    setEditing(ad)
  }

  async function uploadImage(file: File) {
    if (!editing || uploading || busy) return
    setUploading(true)
    setEditorError('')
    try {
      const compressed = await imageCompression(file, { maxSizeMB: 0.2, maxWidthOrHeight: 1920, useWebWorker: true, fileType: 'image/webp' })
      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(new Error('读取图片失败。'))
        reader.readAsDataURL(compressed)
      })
      staged.current[imageTarget] = { file: compressed, url }
      setDraft(previous => ({ ...previous, [imageTarget]: url }))
      setDevice(imageTarget === 'mobile_image_url' ? 'mobile' : 'desktop')
      setDark(imageTarget === 'dark_image_url')
    } catch (cause) {
      setEditorError(cause instanceof Error ? cause.message : '图片上传失败。')
    } finally {
      setUploading(false)
    }
  }

  function saveEditor(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editing || busy || uploading || discard) return
    const patch: AdPatch = {}
    for (const key of Object.keys(draft) as Field[]) {
      const value = draft[key]!.trim()
      if (value === fieldValue(editing, key)) continue
      if (key === 'weight') {
        if (!Number.isInteger(Number(value)) || Number(value) < 1 || Number(value) > 100) {
          setEditorError('权重须为 1 到 100 之间的整数。')
          return
        }
        patch.weight = Number(value)
      } else if (key === 'categories') {
        patch.categories = [...new Set(value.split(/[,，]/).map(category => category.trim()).filter(Boolean))]
      } else if (key === 'start_at' || key === 'end_at') {
        patch[key] = value ? new Date(`${value}:00+08:00`).toISOString() : null
      } else {
        if (key === 'link' && value && !/^(https?:\/\/|\/(?!\/))/i.test(value)) {
          setEditorError('目标链接须以 https://、http:// 或站内 / 开头。')
          return
        }
        patch[key] = value || null
      }
    }
    const updated = { ...editing, ...patch }
    if (updated.start_at && updated.end_at && Date.parse(updated.end_at) <= Date.parse(updated.start_at)) {
      setEditorError('结束时间必须晚于开始时间。')
      return
    }
    if (Object.keys(patch).length) void commit(editing, patch, true)
  }

  const cards = AD_SLOTS.map(slot => {
    const ad: Ad = data?.ads.find(item => item.position === slot.id) || { id: null, position: slot.id, active: false }
    return { slot, ad, state: statusOf(ad, now) }
  })
  const filtered = cards.filter(card => filter === 'all' || card.state === filter)
  const stats = cards.reduce((sum, { ad }) => {
    const current = ad.id ? data?.stats[ad.id] : null
    return { impressions: sum.impressions + (current?.impressions7d || 0), clicks: sum.clicks + (current?.clicks7d || 0) }
  }, { impressions: 0, clicks: 0 })

  const editSlot = AD_SLOTS.find(slot => slot.id === editing?.position)
  const valueOf = (key: Field) => editing ? draft[key] ?? fieldValue(editing, key) : ''
  const hasChanges = Boolean(editing && fields.some(field => valueOf(field.key).trim() !== fieldValue(editing, field.key)))
  function requestCloseEditor() {
    if (busy || uploading) return
    if (hasChanges) setDiscard(true)
    else setEditing(null)
  }

  function renderFields(group: typeof fields[number]['group']) {
    return fields.filter(field => field.group === group).map(field => (
      <label className={`min-w-0 text-sm font-medium ${'multiline' in field ? 'sm:col-span-2' : ''}`} key={field.key}>
        {field.label}
        {'multiline' in field
          ? <textarea rows={3} maxLength={20000} className={`${input} font-mono`} value={valueOf(field.key)} onChange={event => setDraft(previous => ({ ...previous, [field.key]: event.target.value }))} />
          : <input type={'type' in field ? field.type : 'text'} min={field.key === 'weight' ? 1 : undefined} max={field.key === 'weight' ? 100 : undefined} className={input} placeholder={'placeholder' in field ? field.placeholder : undefined} value={valueOf(field.key)} onChange={event => setDraft(previous => ({ ...previous, [field.key]: event.target.value }))} />}
      </label>
    ))
  }

  const mobile = device === 'mobile'
  const previewCode = valueOf(mobile ? 'mobile_ad_code' : 'ad_code')
  const desktopImage = (dark && nonEmpty(valueOf('dark_image_url')))
    ? valueOf('dark_image_url')
    : valueOf('image_url')
  const previewImage = mobile && nonEmpty(valueOf('mobile_image_url'))
    ? valueOf('mobile_image_url')
    : desktopImage
  const validImage = /^(https?:\/\/|\/(?!\/))/i.test(previewImage) || ((isQueuePreview || Object.values(staged.current).some(asset => asset.url === previewImage)) && /^data:image\/(webp|png|jpeg);base64,/i.test(previewImage))

  return <div className="mx-auto max-w-[1440px] space-y-5 px-4 py-6 text-slate-900 sm:px-6 xl:px-8 xl:py-9">
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div className="flex min-w-0 items-center gap-3">
        <span className="hidden h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-slate-900 text-cyan-300 sm:flex"><Megaphone size={21} aria-hidden="true" /></span>
        <div><h1 className="text-2xl font-bold tracking-tight sm:text-3xl">广告管理</h1><p className="mt-1 text-sm text-slate-600">管理广告素材、排期和投放表现</p></div>
      </div>
      <button type="button" className={button} disabled={loading || busy} onClick={() => void load()}><RefreshCw size={15} className={loading ? 'motion-safe:animate-spin' : ''} /> {loading ? '正在刷新' : '刷新数据'}</button>
    </header>
    {isQueuePreview && <p className="rounded-lg border border-indigo-100 bg-indigo-50 px-4 py-3 text-sm text-indigo-900">本地样例预览 · 开关、素材和排期的改动仅保存在当前浏览器标签页。</p>}
    {error && <p role="alert" className="rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</p>}
    {notice && <p role="status" className={`rounded-xl border px-4 py-3 text-sm ${noticeIsWarning ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>{notice}</p>}
    {loading && !data && <div className={`${panel} p-5 text-sm text-slate-600`} role="status">正在加载广告位…</div>}
    {data && <>
      <section className="grid grid-cols-2 gap-3 xl:grid-cols-4" aria-label="广告投放概览">
        {[
          { label: '广告位', value: cards.length, icon: LayoutGrid },
          { label: '投放中', value: cards.filter(card => card.state === 'running').length, icon: Megaphone },
          { label: '近 7 天曝光', value: stats.impressions, icon: Eye },
          { label: '近 7 天点击', value: stats.clicks, icon: MousePointerClick },
        ].map(({ label, value, icon: Icon }) => <div key={label} className={`${panel} p-4 sm:p-5`}>
          <div className="flex items-center justify-between gap-2 text-sm font-medium text-slate-600">{label}<span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-cyan-50 text-cyan-800"><Icon size={16} aria-hidden="true" /></span></div>
          <p className="mt-2 text-3xl font-semibold tracking-tight tabular-nums">{value.toLocaleString('zh-CN')}</p>
        </div>)}
      </section>
      <section className={panel} aria-labelledby="ads-list-title" aria-busy={loading || busy}>
        <header className="flex items-center justify-between gap-4 px-4 pb-3 pt-5 sm:px-5">
          <h2 id="ads-list-title" className="font-semibold">广告位列表</h2>
          <span className="text-sm tabular-nums text-slate-600" role="status">{filtered.length} 个广告位</span>
        </header>
        <div className="flex flex-wrap gap-1.5 border-b border-slate-200 px-4 pb-4 sm:px-5" role="group" aria-label="筛选投放状态">
          {filterOrder.map(key => {
            const total = key === 'all' ? cards.length : cards.filter(card => card.state === key).length
            return <button type="button" key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}
              className={`${control} min-h-9 gap-1.5 ${filter === key ? 'bg-slate-900 text-white' : 'bg-slate-50 text-slate-700 hover:bg-slate-100'}`}>
              {key === 'all' ? '全部' : states[key].label}<span className="text-xs tabular-nums opacity-75">{total}</span>
            </button>
          })}
        </div>
        {!filtered.length ? <div className="space-y-3 px-4 py-10 text-center">
          <p className="text-sm text-slate-600">没有符合当前状态的广告位。</p>
          <button type="button" className={button} onClick={() => setFilter('all')}>查看全部广告位</button>
        </div>
          : <ul className="divide-y divide-slate-100">
            {filtered.map(({ slot, ad, state }) => {
              const figures = ad.id ? data.stats[ad.id] : null
              const unavailable = !ad.active && !hasCreative(ad)
              return <li key={slot.id} className="grid min-w-0 gap-3 px-4 py-4 hover:bg-slate-50/70 sm:px-5 xl:grid-cols-[minmax(0,1fr)_minmax(9rem,0.75fr)_18rem] xl:items-center">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold">{slot.name}</h3>
                    <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${states[state].badge}`}>{states[state].label}</span>
                  </div>
                  <p className="mt-1 break-words text-sm text-slate-600">{ad.title || creativeSource(ad)}</p>
                </div>
                <div className="text-sm text-slate-600">
                  <p>近 7 天曝光 <span className="font-medium text-slate-900">{figures?.impressions7d ?? '—'}</span> · 点击 <span className="font-medium text-slate-900">{figures?.clicks7d ?? '—'}</span></p>
                  {figures && <p className="mt-1 text-xs">点击率 {figures.ctr == null ? '—' : `${(figures.ctr * 100).toFixed(1)}%`} · 累计点击 {figures.clicksTotal}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2 xl:justify-end">
                  <button type="button" role="switch" aria-checked={Boolean(ad.active)} aria-label={`${slot.name}投放开关`}
                    disabled={busy || loading || unavailable} onClick={() => void commit(ad, { active: !ad.active })} className={button}>
                    <span aria-hidden="true" className={`relative h-5 w-9 shrink-0 rounded-full ${ad.active ? 'bg-cyan-700' : 'bg-slate-300'}`}>
                      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${ad.active ? 'left-[18px]' : 'left-0.5'}`} />
                    </span>
                    {unavailable ? '需配置素材' : '投放'}
                  </button>
                  <button type="button" className={`${control} bg-slate-100 text-slate-900 hover:bg-slate-200`} disabled={busy || loading} onClick={() => edit(ad)}><Pencil size={14} /> 编辑素材</button>
                  {(ad.active || creativeFields.some(key => nonEmpty(ad[key]))) &&
                    <button type="button" className={`${control} text-slate-600 hover:bg-rose-50 hover:text-rose-800`} disabled={busy || loading} onClick={() => setClear(ad)}><Trash2 size={14} /> 清空</button>}
                </div>
              </li>
            })}
          </ul>}
      </section>
      {(data.notes.length > 0 || data.unknownPositions.length > 0) && <details className={`${panel} px-4 py-3 text-sm text-slate-600`}>
        <summary className={`cursor-pointer font-medium ${focus}`}><CircleHelp size={16} className="mr-2 inline" aria-hidden="true" /> 数据说明</summary>
        <div className="mt-3 space-y-2">
          {data.notes.map(note => <p key={note}>{note}</p>)}
          {data.unknownPositions.length > 0 && <p>旧广告位 {data.unknownPositions.join('、')} 未列入当前投放位置。</p>}
        </div>
      </details>}
    </>}
    {editing && editSlot && <dialog ref={dialog} className="m-auto max-h-[92dvh] w-[calc(100%-1.5rem)] max-w-5xl overflow-hidden rounded-2xl p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/50" aria-labelledby="edit-ad-title" onCancel={event => { event.preventDefault(); requestCloseEditor() }}>
      <form onSubmit={saveEditor} className="flex max-h-[92dvh] flex-col">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-4 py-4 sm:px-6">
          <div><h2 id="edit-ad-title" className="text-lg font-semibold sm:text-xl">{editSlot.name}</h2><p className="mt-1 text-sm text-slate-600">{editSlot.where}</p></div>
          <button type="button" className={button} aria-label="关闭编辑" disabled={busy || uploading} onClick={requestCloseEditor}><X size={16} /></button>
        </header>
        <div className="min-h-0 overflow-y-auto overscroll-contain bg-slate-50 px-4 py-4 sm:px-6">
          <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
            <div className="grid min-w-0 gap-3">
              <section className={`${panel} p-4`}>
                <h3 className="mb-3 font-semibold">素材与链接</h3>
                <fieldset disabled={busy || uploading} className="grid min-w-0 gap-3 sm:grid-cols-2">
                  <legend className="sr-only">素材与链接</legend>{renderFields('creative')}
                </fieldset>
              </section>
              <section className={`${panel} p-4`}>
                <h3 className="font-semibold">投放设置</h3>
                <p className="mb-3 mt-1 text-xs text-slate-600">北京时间（UTC+8）。开始时间留空即立即开始，结束时间留空即长期展示。</p>
                <fieldset disabled={busy || uploading} className="grid min-w-0 gap-3 sm:grid-cols-2">
                  <legend className="sr-only">投放设置</legend>{renderFields('delivery')}
                </fieldset>
              </section>
              <details className={`${panel} p-4`}>
                <summary className={`cursor-pointer font-semibold ${focus}`}>广告代码</summary>
                <fieldset disabled={busy || uploading} className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2">
                  <legend className="sr-only">广告代码</legend>{renderFields('code')}
                </fieldset>
              </details>
            </div>
            <section className={`${panel} min-w-0 space-y-3 p-4 lg:sticky lg:top-0`}>
              <h3 className="font-semibold">素材预览</h3>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="预览设备和主题">
                <button type="button" aria-pressed={device === 'desktop'} className={`${button} aria-pressed:border-cyan-300 aria-pressed:bg-cyan-50`} onClick={() => setDevice('desktop')}><Laptop size={15} /> 桌面</button>
                <button type="button" aria-pressed={device === 'mobile'} className={`${button} aria-pressed:border-cyan-300 aria-pressed:bg-cyan-50`} onClick={() => setDevice('mobile')}><Smartphone size={15} /> 移动端</button>
                <button type="button" aria-pressed={dark} className={`${button} aria-pressed:border-cyan-300 aria-pressed:bg-cyan-50`} onClick={() => setDark(!dark)}><Moon size={15} /> 深色</button>
              </div>
            <div className={`flex min-h-32 items-center justify-center rounded-lg border p-4 text-center text-sm ${dark ? 'bg-slate-900 text-white' : 'bg-slate-50 text-slate-600'}`}>
              {nonEmpty(previewCode) ? <span>已配置广告代码。可在正式站点查看供应商渲染效果。</span>
                : validImage ? (
                  // 预览使用尚未保存的 data URL 或任意广告素材域名。
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={previewImage} alt="广告图片素材" referrerPolicy="no-referrer" className="max-h-44 max-w-full object-contain" />
                )
                : <span className="flex items-center gap-2"><ImageIcon size={17} /> 暂无图片素材</span>}
            </div>
            <p className="text-xs text-slate-500">建议尺寸 {device === 'mobile' ? editSlot.mobile : editSlot.desktop}。使用图片素材时需同时填写目标链接。</p>
            {editing.updated_at && <p className="text-xs text-slate-500">最近更新 {timeLabel(editing.updated_at).replace('T', ' ')}（北京时间）</p>}
            <div className="space-y-2 border-t border-slate-200 pt-3">
              <label className="block text-sm font-medium">图片上传位置
                <select className={input} value={imageTarget} disabled={uploading || busy} onChange={event => setImageTarget(event.target.value as ImageField)}>
                  <option value="image_url">桌面图片</option>
                  <option value="mobile_image_url">移动端图片</option>
                  <option value="dark_image_url">深色备选图片</option>
                </select>
              </label>
              <label className={`${button} w-full cursor-pointer focus-within:ring-2 focus-within:ring-cyan-600`}><Upload size={15} /> {uploading ? '正在处理图片…' : '选择图片'}
                <input type="file" className="sr-only" aria-label="上传广告图片" accept="image/png,image/jpeg,image/webp" disabled={uploading || busy} onChange={event => { const file = event.target.files?.[0]; if (file) void uploadImage(file); event.target.value = '' }} />
              </label>
            </div>
            </section>
          </div>
        </div>
        <footer className="shrink-0 space-y-2 border-t border-slate-200 bg-white px-4 py-3 sm:px-6">
          {editorError && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{editorError}</p>}
          {discard ? <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="text-sm font-medium text-rose-800">有未保存的修改，要放弃吗？</p>
            <div className="flex gap-2">
              <button type="button" className={button} autoFocus onClick={() => setDiscard(false)}>继续编辑</button>
              <button type="button" className={`${control} bg-rose-700 text-white hover:bg-rose-800`} onClick={() => setEditing(null)}>放弃修改</button>
            </div>
          </div> : <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-slate-600" role="status">{busy ? '正在保存修改…' : hasChanges ? '有未保存的修改' : '没有待保存的修改'}</p>
            <div className="flex gap-2">
              <button type="button" className={button} disabled={busy || uploading} onClick={requestCloseEditor}>取消</button>
              <button type="submit" className={primary} disabled={busy || uploading || !hasChanges}>{busy ? '保存中…' : '保存修改'}</button>
            </div>
          </div>}
        </footer>
      </form>
    </dialog>}
    {clear && <dialog ref={clearDialog} className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl p-5 backdrop:bg-slate-900/40" aria-labelledby="clear-title" onCancel={event => { event.preventDefault(); if (!busy) setClear(null) }}>
      <h2 id="clear-title" className="text-lg font-bold">清空广告素材？</h2>
      <p className="mt-2 text-sm font-medium">{AD_SLOTS.find(slot => slot.id === clear.position)?.name}</p>
      <p className="my-3 text-sm text-slate-600">将移除该广告位的代码、图片和目标链接，并关闭投放。</p>
      <div className="flex justify-end gap-2"><button className={button} disabled={busy} autoFocus onClick={() => setClear(null)}>取消</button><button className="rounded-lg bg-rose-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy} onClick={() => void commit(clear, null)}>{busy ? '处理中…' : '确认清空'}</button></div>
    </dialog>}
  </div>
}
