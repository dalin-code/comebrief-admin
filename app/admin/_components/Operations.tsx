'use client'

import Link from 'next/link'
import dynamic from 'next/dynamic'
import { ArrowRight, CalendarDays, ChevronLeft, ChevronRight, Clock, FileText, FolderOpen, Images, Plus, Search, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ContentAdminPermissionError, loadContentItems, requestImportDrafts, requestQueue, scheduleImportDraft } from '@/lib/adminContentClient'
import { importDraftRow, type ImportDraft, type ImportDraftSummary } from '@/lib/localImportDrafts'
import {
  contentTypes, dayFormat, isQueuePreview, queueItemTime as itemTime, queueState, stateLabels, timeFormat,
  type ContentType, type QueueItem,
} from '@/lib/publishQueue'

const panel = 'rounded-xl border border-slate-200 bg-white'
const button = 'inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 active:bg-slate-100 disabled:opacity-50'
const primary = 'inline-flex min-h-9 items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 active:bg-indigo-800 disabled:opacity-50'
const badge = {
  draft: 'bg-slate-100 text-slate-700',
  scheduled: 'bg-indigo-50 text-indigo-800',
  due: 'bg-amber-50 text-amber-800',
  published: 'bg-emerald-50 text-emerald-800',
  failed: 'bg-rose-50 text-rose-800',
}
const dayMs = 86400000
const contentEntries = Object.entries(contentTypes) as [ContentType, typeof contentTypes[ContentType]][]
const CoverBatch = dynamic(() => import('./CoverBatch').then(module => module.CoverBatch), {
  loading: () => <p role="status" className="text-sm text-slate-600">正在打开封面工具…</p>,
})

const MarkdownDraft = dynamic(() => import('./MarkdownDraft').then(module => module.MarkdownDraft))

export function Operations({ view }: { view: 'workbench' | 'queue' }) {
  const [items, setItems] = useState<QueueItem[] | null>(null)
  const [error, setError] = useState<{ message: string; forbidden: boolean } | null>(null)
  const [cloudDrafts, setCloudDrafts] = useState<ImportDraftSummary[]>([])
  const [draftError, setDraftError] = useState('')
  const [activeDraft, setActiveDraft] = useState<ImportDraft | null>(null)
  const [openingDraft, setOpeningDraft] = useState('')
  const [notice, setNotice] = useState('')
  const [coverBatch, setCoverBatch] = useState<{ type: 'quizzes' | 'stories'; drafts: ImportDraft[] } | null>(null)
  const [loadingCovers, setLoadingCovers] = useState(false)
  const [coverNotice, setCoverNotice] = useState('')
  const [query, setQuery] = useState('')
  const [type, setType] = useState('all')
  const [filter, setFilter] = useState('all')
  const [batchIds, setBatchIds] = useState<Set<string>>(new Set())
  const [week, setWeek] = useState(0)
  const [weekly, setWeekly] = useState(false)
  const [now, setNow] = useState(0)
  const [selected, setSelected] = useState<QueueItem | null>(null)
  const [slot, setSlot] = useState('')
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    if (selected && dialog.current && !dialog.current.open) dialog.current.showModal()
  }, [selected])

  async function load() {
    setError(null)
    try {
      const [queue, imported] = await Promise.allSettled([
        loadContentItems(),
        isQueuePreview ? Promise.resolve({ drafts: [] }) : requestImportDrafts(undefined, '?summary=1'),
      ])
      if (queue.status === 'rejected') throw queue.reason
      setItems(queue.value)
      setCloudDrafts(imported.status === 'fulfilled' ? imported.value.drafts : [])
      setDraftError(imported.status === 'rejected' ? '云端草稿读取失败，草稿列表和数量可能不完整。' : '')
    } catch (cause) {
      setError({
        message: cause instanceof Error ? cause.message : '读取失败',
        forbidden: cause instanceof ContentAdminPermissionError,
      })
    }
  }

  useEffect(() => {
    setNow(Date.now())
    void load()
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  const today = dayFormat.format(now)
  const queueRows = items || []
  const queueIds = new Set(queueRows.map(row => `${row.type}:${row.id}`))
  const pendingImports = cloudDrafts.filter(draft => !queueIds.has(`${draft.type}:${draft.id.replace(/^local-/, '')}`))
  const importedIds = new Set(pendingImports.map(draft => draft.id))
  const rows = [...pendingImports.map(importDraftRow), ...queueRows]

  async function openImportedDraft(id: string) {
    setDraftError('')
    setOpeningDraft(id)
    try {
      const { drafts }: { drafts: ImportDraft[] } = await requestImportDrafts(undefined, '?' + new URLSearchParams({ id }))
      if (!drafts[0]) throw new Error('这份草稿已移除，请刷新列表。')
      setActiveDraft(drafts[0])
    } catch (cause) {
      setDraftError(cause instanceof Error ? cause.message : '打开云端草稿失败。')
    } finally {
      setOpeningDraft('')
    }
  }
  const coverType = type === 'quizzes' || type === 'stories' ? type : null

  async function openCovers(kind: 'quizzes' | 'stories') {
    setLoadingCovers(true)
    setCoverNotice('')
    const matches = (title: string) => title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
    const existing = queueRows.flatMap(item => item.status === 'draft' && item.type === kind && item.updated_at && matches(item.title)
      ? [{ id: item.id, type: kind, title: item.title, updated_at: item.updated_at, body: '' }]
      : [])
    let imported: ImportDraft[] = []
    let message = ''
    try {
      const { drafts }: { drafts: ImportDraft[] } = await requestImportDrafts()
      const scheduledIds = new Set(queueRows.filter(row => row.type === kind).map(row => row.id))
      imported = drafts.filter(draft => draft.type === kind && draft.updated_at && matches(draft.title)
        && !scheduledIds.has(draft.id.replace(/^local-/, '')))
    } catch {
      message = '云端导入稿暂时读不到，可以继续处理发布队列里的现有草稿。'
    } finally {
      setLoadingCovers(false)
    }
    const eligible = [...existing, ...imported]
    if (eligible.length) {
      setFilter('draft')
      setCoverBatch({ type: kind, drafts: eligible })
    }
    setCoverNotice(message || (eligible.length ? '' : '当前分类和搜索条件下没有可排期的草稿。'))
  }
  const interval = Array.from({ length: 7 }, (_, index) => dayFormat.format(now + (week * 7 + index) * dayMs))
  const scheduled = rows.filter(item => queueState(item, now) === 'scheduled')
    .sort((a, b) => Date.parse(a.scheduled_at!) - Date.parse(b.scheduled_at!))
  const publishedToday = rows.filter(item => queueState(item, now) === 'published' && itemTime(item) && dayFormat.format(new Date(itemTime(item)!)) === today)
  const needsAttention = rows.filter(item => ['due', 'failed'].includes(queueState(item, now)))
  const drafts = rows.filter(item => item.status === 'draft')
  const counts = [
    { label: '今日已发布', value: publishedToday.length, icon: FileText, filter: 'published', hint: '当天已确认上线的内容' },
    { label: '等待发布', value: scheduled.length, icon: CalendarDays, filter: 'scheduled', hint: '已设置未来的发布时间' },
    { label: '待处理草稿', value: drafts.length, icon: Clock, filter: 'draft', hint: '可编辑或加入排期' },
    { label: '需要关注', value: needsAttention.length, icon: TriangleAlert, filter: 'attention', hint: '到期待确认或发布异常' },
  ]

  const visible = rows.filter(item => {
    const state = queueState(item, now)
    const time = itemTime(item)
    const inWeek = Boolean(time && interval.includes(dayFormat.format(new Date(time))))
    const match = filter === 'batch' ? batchIds.has(item.id)
      : filter === 'all' ? (state === 'scheduled' ? !weekly || inWeek : ['due', 'failed'].includes(state))
      : filter === 'attention' ? ['due', 'failed'].includes(state)
      : filter === 'published' ? state === filter && inWeek
      : state === filter && (filter !== 'scheduled' || !weekly || inWeek)
    return match && (type === 'all' || item.type === type) && item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  }).sort((a, b) => (itemTime(a) || '').localeCompare(itemTime(b) || ''))

  useEffect(() => {
    const initial = new URLSearchParams(window.location.search).get('status')
    if (['draft', 'published', 'scheduled', 'attention'].includes(initial || '')) setFilter(initial!)
  }, [])

  function editSlot(item: QueueItem) {
    setSelected(item)
    setNotice('')
    setFormError('')
    const date = itemTime(item)
    setSlot(date ? `${dayFormat.format(new Date(date))}T${timeFormat.format(new Date(date))}` : '')
  }

  async function saveSlot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected || busy) return
    const remove = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'remove'
    const time = remove ? null : new Date(`${slot}:00+08:00`)
    if (time && !(time.getTime() > Date.now())) {
      setFormError('请选择未来的日期和时间。')
      return
    }
    setBusy(true)
    setFormError('')
    try {
      if (importedIds.has(selected.id)) {
        if (!selected.updated_at || !time) throw new Error('请刷新草稿并选择发布时间。')
        await scheduleImportDraft(selected.id, selected.updated_at, time.toISOString())
        setCloudDrafts(current => current.filter(draft => draft.id !== selected.id))
        setSelected(null)
        setNotice('发布时间已保存。')
        await load()
        return
      }
      const body = {
        type: selected.type, id: selected.id, status: selected.status,
        previousTime: selected.scheduled_at ?? null, time: time?.toISOString() ?? null,
      }
      const update = isQueuePreview
        ? { status: remove ? 'draft' : 'scheduled', scheduled_at: body.time, publish_error: null }
        : await requestQueue(body)
      const next = queueRows.map(row => row.type === selected.type && row.id === selected.id ? { ...row, ...update } : row)
      if (isQueuePreview) sessionStorage.setItem('comebrief-queue-preview', JSON.stringify(next))
      setItems(next)
      setSelected(null)
      setNotice(remove ? '排期已取消，内容已移回草稿。' : '发布时间已保存。')
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : '操作失败，请重试')
    } finally {
      setBusy(false)
    }
  }

  function renderRows(list: QueueItem[], actions: boolean) {
    if (!list.length) return <p className="px-5 py-9 text-center text-sm text-slate-500">没有符合条件的内容。</p>
    return <ul className="divide-y divide-slate-100">
      {list.map(item => {
        const state = queueState(item, now)
        const time = itemTime(item)
        return <li key={`${item.type}:${item.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
          <span className="shrink-0 text-sm tabular-nums text-slate-500">{time ? `${actions ? '' : dayFormat.format(new Date(time)).slice(5) + ' '}${timeFormat.format(new Date(time))}` : '—'}</span>
          <div className="min-w-[9rem] flex-1">
            <div className="break-words text-sm font-semibold text-slate-900">{item.title}</div>
            {actions && <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
              <span>分类</span>
              {(item.categories?.length ? item.categories : ['未分类']).map(category => (
                <span key={category} className="rounded-md bg-slate-100 px-2 py-0.5 font-medium text-slate-700">{category}</span>
              ))}
            </div>}
            {item.publish_error && state === 'failed' && <p className="mt-1 break-words text-xs text-rose-700">{item.publish_error}</p>}
          </div>
          <span className="text-xs text-slate-500">{contentTypes[item.type].label}</span>
          <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${badge[state]}`}>{importedIds.has(item.id) ? '云端草稿' : stateLabels[state]}</span>
          {actions && <>
            {importedIds.has(item.id)
              ? <button className={button} disabled={Boolean(openingDraft)} onClick={() => void openImportedDraft(item.id)}>{openingDraft === item.id ? '打开中…' : '编辑'}</button>
              : !isQueuePreview && <Link className={button} href={`${contentTypes[item.type].editor}?id=${encodeURIComponent(item.id)}`}>编辑</Link>}
            {(item.status === 'scheduled' || item.status === 'draft') && <button className={button} onClick={() => editSlot(item)}>{item.status === 'draft' ? '安排发布' : '调整排期'}</button>}
          </>}
        </li>
      })}
    </ul>
  }

  const groups = new Map<string, QueueItem[]>()
  for (const item of visible) {
    const time = itemTime(item)
    const key = time ? dayFormat.format(new Date(time)) : '未安排发布时间'
    groups.set(key, [...(groups.get(key) || []), item])
  }

  return <div className="mx-auto max-w-[1440px] space-y-6 p-4 text-slate-900 sm:p-6 xl:p-8">
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">{view === 'workbench' ? '运营工作台' : '发布队列'}</h1>
        <p className="mt-2 text-sm text-slate-600">{view === 'workbench' ? '查看今日上线内容、近期排期和待处理事项。' : '集中查看 Briefs、Quizzes 和 Stories 的发布时间与状态。'}</p>
      </div>
      {items !== null && !error && <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-600">北京时间（UTC+8）</span>
        {view === 'workbench'
          ? <Link href="/admin/publish-queue" className={primary}><CalendarDays size={16} /> 发布队列</Link>
          : <button onClick={() => { setFilter('draft'); setQuery('') }} className={primary}><Plus size={16} /> {isQueuePreview ? '安排草稿' : '查看草稿'}</button>}
      </div>}
    </header>
    {(view === 'workbench' || error?.forbidden) && <section className={`${panel} p-5`} aria-labelledby="operations-shortcuts">
      <h2 id="operations-shortcuts" className="font-semibold">开始创作</h2>
      <div className="mt-3 flex flex-wrap gap-2">
        <Link href={contentTypes.articles.editor} className={button}><Plus size={15} /> 新建简报</Link>
        <Link href={contentTypes.quizzes.editor} className={button}><Plus size={15} /> 制作测验</Link>
        <Link href={contentTypes.stories.editor} className={button}><Plus size={15} /> 新建故事</Link>
        <Link href="/admin/content-library" className={button}><FolderOpen size={15} /> 查找或导入内容</Link>
      </div>
    </section>}
    {isQueuePreview && <p className="rounded-lg border border-indigo-100 bg-indigo-50 px-4 py-3 text-sm text-indigo-900">本地样例预览 · 排期修改仅保存在当前浏览器标签页。</p>}
    {error && (error.forbidden
      ? <section className={`${panel} flex items-start gap-3 p-5 text-sm text-slate-700`} role="status">
        <CalendarDays size={18} className="mt-0.5 shrink-0 text-slate-500" aria-hidden="true" />
        <div>
          <p className="font-semibold text-slate-900">{error.message}</p>
          <p className="mt-1">发布排期和云端草稿需要后台管理员权限。你仍可以使用上方的创作入口。</p>
        </div>
      </section>
      : <div role="alert" className="flex items-center justify-between gap-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error.message}<button className={button} onClick={() => void load()}>重试</button></div>)}
    {draftError && <div role="alert" className="flex items-center justify-between gap-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{draftError}<button className={button} onClick={() => void load()}>刷新</button></div>}
    {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
    {items === null && !error && <p role="status" className="py-8 text-sm text-slate-500">正在读取内容…</p>}
    {items !== null && view === 'workbench' && <>
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="内容概览">
        {counts.map(({ label, value, icon: Icon, hint, filter: status }) => <Link href={`/admin/publish-queue?status=${status}`} key={label} className={`${panel} p-5 transition hover:border-indigo-300 hover:shadow-sm`}>
          <div className="flex items-center justify-between text-sm font-medium text-slate-600">{label}<Icon className="text-indigo-600" size={17} /></div>
          <p className="mt-3 text-3xl font-bold tabular-nums">{value}</p>
          <p className="mt-2 text-xs text-slate-500">{hint}</p>
        </Link>)}
      </section>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <section className={panel}>
            <div className="flex items-center justify-between px-5 py-4"><h2 className="font-semibold">接下来发布</h2><Link href="/admin/publish-queue" className="inline-flex items-center gap-1 text-sm font-medium text-indigo-700">查看队列 <ArrowRight size={15} /></Link></div>
            {renderRows(scheduled.slice(0, 5), false)}
          </section>
          <section className={panel}>
            <div className="flex items-center justify-between px-5 py-4"><h2 className="font-semibold">需要关注</h2><Link href="/admin/publish-queue?status=attention" className="text-sm font-medium text-indigo-700">查看全部</Link></div>
            {renderRows(needsAttention.slice(0, 5), false)}
          </section>
        </div>
        <div className="space-y-4">
          <section className={`${panel} p-5`}>
            <h2 className="font-semibold">未来 7 天</h2>
            <ul className="mt-3 divide-y divide-slate-100">
              {interval.map(day => <li key={day} className="flex justify-between py-2.5 text-sm"><span>{day.slice(5)}{day === today ? '　今天' : ''}</span><span className="text-slate-600">{scheduled.filter(item => dayFormat.format(new Date(item.scheduled_at!)) === day).length} 条</span></li>)}
            </ul>
          </section>
        </div>
      </div>
    </>}
    {items !== null && view === 'queue' && <>
      <div className={`${panel} flex flex-wrap items-center gap-3 p-4`}>
        <label className="flex min-w-40 flex-1 items-center gap-2 rounded-lg border border-slate-200 px-3 text-slate-500">
          <Search size={17} />
          <input aria-label="搜索内容标题" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索内容标题" className="min-w-0 flex-1 bg-transparent py-2 text-sm text-slate-900" />
        </label>
        <div className="flex flex-wrap gap-1" role="group" aria-label="内容类型">
          <button type="button" className={type === 'all' ? primary : button} aria-pressed={type === 'all'} disabled={loadingCovers} onClick={() => { setType('all'); setCoverNotice('') }}>全部类型</button>
          {contentEntries.map(([key, value]) => <button type="button" key={key} className={type === key ? primary : button} aria-pressed={type === key} disabled={loadingCovers} onClick={() => { setType(key); setCoverNotice('') }}>{value.label}</button>)}
        </div>
        <select className={button} aria-label="发布状态" value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="all">全部排期</option>
          <option value="scheduled">待发布</option>
          <option value="attention">需要关注</option>
          <option value="published">已发布</option>
          <option value="draft">草稿</option>
          {batchIds.size > 0 && <option value="batch">本次排期（{batchIds.size}）</option>}
        </select>
        {coverType && !isQueuePreview && <button type="button" className={button} disabled={loadingCovers} onClick={() => void openCovers(coverType)}>
          <Images size={16} aria-hidden="true" /> {loadingCovers ? '正在读取草稿…' : '批量封面与排期'}
        </button>}
      </div>
      {coverNotice && <p role="status" className="text-sm text-slate-600">{coverNotice}</p>}
      {['all', 'scheduled', 'published'].includes(filter) && <div className="flex flex-wrap items-center gap-2">
        {filter !== 'published' && <div className="flex gap-1" role="group" aria-label="日期范围">
          <button type="button" className={weekly ? button : primary} aria-pressed={!weekly} onClick={() => setWeekly(false)}>全部日期</button>
          <button type="button" className={weekly ? primary : button} aria-pressed={weekly} onClick={() => setWeekly(true)}>按周查看</button>
        </div>}
        {(weekly || filter === 'published') && <>
          <button className={button} onClick={() => setWeek(week - 1)} aria-label="上一周"><ChevronLeft size={16} /></button>
          <span className="px-2 text-sm font-semibold tabular-nums">{interval[0]} 至 {interval[6]}</span>
          <button className={button} onClick={() => setWeek(week + 1)} aria-label="下一周"><ChevronRight size={16} /></button>
          {week !== 0 && <button className={button} onClick={() => setWeek(0)}>回到今天</button>}
        </>}
        <span role="status" className="px-2 text-sm text-slate-600">共 {visible.length} 条</span>
      </div>}
      {groups.size ? Array.from(groups, ([date, group]) => <section className={panel} key={date}>
        <h2 className="border-b border-slate-100 px-5 py-3 text-sm font-semibold">{date}{date === today ? ' · 今天' : ''}</h2>
        {renderRows(group, true)}
      </section>) : <section className={panel}>{renderRows([], true)}</section>}
    </>}
    {activeDraft && <MarkdownDraft key={activeDraft.id} draft={activeDraft}
      onClose={() => { setActiveDraft(null); void load() }}
      onSave={async draft => { await requestImportDrafts(draft); setActiveDraft(null); await load() }} />}
    {coverBatch && <CoverBatch type={coverBatch.type} drafts={coverBatch.drafts} onClose={() => setCoverBatch(null)} onScheduled={() => void load()}
      onViewScheduled={ids => {
        setBatchIds(new Set(ids))
        setType(coverBatch.type)
        setQuery('')
        setFilter('batch')
        setCoverBatch(null)
      }} />}
    {selected && <dialog ref={dialog} className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl bg-transparent p-0 backdrop:bg-slate-900/40" aria-labelledby="slot-title"
      onCancel={event => { event.preventDefault(); if (!busy) setSelected(null) }}>
      <form onSubmit={saveSlot} className={`${panel} w-full max-w-md space-y-4 p-5 shadow-xl`}>
        <h2 id="slot-title" className="text-lg font-bold">{selected.status === 'scheduled' ? '调整排期' : '安排发布'}</h2>
        <p className="text-sm text-slate-600">{selected.title}</p>
        <label className="block text-sm font-medium">发布时间（北京时间）
          <input autoFocus type="datetime-local" required value={slot} onChange={event => setSlot(event.target.value)} className="mt-2 block w-full rounded-lg border border-slate-300 p-2" />
        </label>
        {formError && <p role="alert" className="text-sm text-rose-700">{formError}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {selected.status === 'scheduled' && <button formNoValidate value="remove" className={`${button} mr-auto text-rose-700`} disabled={busy}>移回草稿</button>}
          <button type="button" className={button} disabled={busy} onClick={() => setSelected(null)}>关闭</button>
          <button className={primary} disabled={busy}>{busy ? '保存中…' : '保存排期'}</button>
        </div>
      </form>
    </dialog>}
  </div>
}
