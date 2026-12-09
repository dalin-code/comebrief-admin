'use client'

import Link from 'next/link'
import dynamic from 'next/dynamic'
import { useSearchParams } from 'next/navigation'
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { ArrowUpRight, Download, Eye, FileSpreadsheet, Pencil, RotateCcw, Search, Trash2, Upload, X } from 'lucide-react'
import { importDraftRow, readImportDrafts, removeVerifiedLocalDraft, saveImportDraft, type ImportDraft } from '@/lib/localImportDrafts'
import { applyArticleRevision, ContentTrashSchemaError, ImportDraftsSchemaError, loadContentItems, requestImportDrafts, requestQueue } from '@/lib/adminContentClient'
import { contentMarkdown, inspectImportRows, readContentBundle, readContentMarkdown, type ImportCheck } from '@/lib/contentImportPreflight'
import { contentTypes, dayFormat, isQueuePreview, queueItemTime, queueState, stateLabels, type ContentType, type QueueItem } from '@/lib/publishQueue'

const loadingEditor = () => <p role="status" className="rounded-lg bg-white p-4 text-sm text-slate-600">正在打开编辑器…</p>
const MarkdownDraft = dynamic(() => import('./MarkdownDraft').then(module => module.MarkdownDraft), { loading: loadingEditor })
const EditorialSample = dynamic(() => import('./EditorialSample').then(module => module.EditorialSample), { loading: loadingEditor })
const QuizSetupPreview = dynamic(() => import('./QuizSetupPreview').then(module => module.QuizSetupPreview), { loading: loadingEditor })

const storyCreationPath = '/admin/trends/edit?format=story'
const card = 'rounded-xl border border-slate-200 bg-white'
const control = 'rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 hover:border-indigo-300 disabled:opacity-50'
const rowAction = 'inline-grid size-9 shrink-0 place-items-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-700 disabled:opacity-50'
const primary = 'inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 active:bg-indigo-800'
const quizSampleMarkdown = contentMarkdown('What Helps You Focus at Work?', 'Quizzes', [
  'HOOK: See what helps you get back on track when work gets busy.',
  '',
  '## 结果 1/1 · The Quiet Starter',
  '> SUMMARY   You make space for one task before taking on the next.',
  '',
  '## 题目',
  '**Q1** `First thing in the morning`',
  'Your inbox is full. What do you do first?',
  '- **A.** Pick one thing and finish it.',
  '- **B.** Scan for urgent messages.',
  '- **C.** Make a short list.',
  '- **D.** Ask the team what needs attention.',
].join('\n'))
const sampleMarkdown = contentMarkdown('周末可以慢一点', 'Briefs', '## 给自己留一点时间\n\n在这里填写 Markdown 正文。type 可填 Briefs、Quizzes 或 Stories。')

function downloadFile(name: string, source: string, mime = 'text/markdown;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([source], { type: mime }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function ContentLibrary() {
  const [hidden, setHidden] = useState<QueueItem[]>([])
  const [localDrafts, setLocalDrafts] = useState<ImportDraft[]>([])
  const [browserDrafts, setBrowserDrafts] = useState<ImportDraft[]>([])
  const [activeDraft, setActiveDraft] = useState<ImportDraft | null>(null)
  const [draftError, setDraftError] = useState('')
  const importIds = useRef(new Map<number, string>())
  const [items, setItems] = useState<QueueItem[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [query, setQuery] = useState('')
  const params = useSearchParams()
  const category = params.get('type') || ''
  const type = Object.hasOwn(contentTypes, category) ? category as ContentType : ''
  function setType(value: string) {
    const url = new URL(window.location.href)
    if (value) url.searchParams.set('type', value)
    else url.searchParams.delete('type')
    window.history.replaceState(null, '', url)
  }
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(0)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')
  const [editorialSample, setEditorialSample] = useState<QueueItem | null>(null)
  const [quizSetup, setQuizSetup] = useState<QueueItem | null>(null)
  const [notice, setNotice] = useState('')
  const [selected, setSelected] = useState<QueueItem | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const importFiles = useRef<File[]>([])
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  const [transferBusy, setTransferBusy] = useState(false)
  const [markdownType, setMarkdownType] = useState<ContentType | ''>('')
  const [fileName, setFileName] = useState('')
  const [checks, setChecks] = useState<ImportCheck[] | null>(null)
  const [fileError, setFileError] = useState('')
  const [reading, setReading] = useState(false)
  const request = useRef(0)
  const detail = useRef<HTMLDialogElement>(null)
  const preflight = useRef<HTMLDialogElement>(null)

  function load() {
    setLoadError('')
    void loadContentItems().then(setItems).catch(error => setLoadError(error.message || '读取内容失败'))
  }

  useEffect(() => { setPage(0) }, [type])

  useEffect(() => {
    try {
      const drafts = readImportDrafts()
      setLocalDrafts(drafts)
      setBrowserDrafts(drafts)
      setHidden(readBrowserTrash())
    }
    catch { setDraftError('无法读取本机草稿，请检查浏览器存储权限。') }
    load()
    if (!isQueuePreview) {
      void requestImportDrafts().then(({ drafts }: { drafts: ImportDraft[] }) => {
        setLocalDrafts(local => [...drafts, ...local.filter(item => !drafts.some(draft => draft.id === item.id))])
      }).catch(error => setDraftError(error.message))
    }
  }, [])

  useEffect(() => {
    if (importOpen && preflight.current && !preflight.current.open) preflight.current.showModal()
    if (selected && detail.current && !detail.current.open) detail.current.showModal()
  }, [importOpen, selected])

  async function checkFiles(files: File[], selectedType = markdownType) {
    if (transferBusy) return
    importFiles.current = files
    const current = ++request.current
    setFileName(files.length === 1 ? files[0].name : `已选择 ${files.length} 个文件`)
    setFileError('')
    setChecks(null)
    importIds.current.clear()
    setReading(true)
    try {
      const table: unknown[][] = [['title', 'type', 'content', 'source-id', 'source-version']]
      const issues: string[] = []
      if (files.length > 500 || files.reduce((total, file) => total + file.size, 0) > 25 * 1024 * 1024) {
        throw new Error('每批最多 500 个文件、合计 25 MB，请分批上传。')
      }
      for (const file of files) {
        if (current !== request.current) return
        try {
          if (file.size > 25 * 1024 * 1024) throw new Error('单个文件超过 25 MB。')
          let rows: unknown[][]
          if (/\.md$/i.test(file.name)) {
            rows = readContentMarkdown(await file.text(), selectedType || undefined)
          } else if (/\.json$/i.test(file.name)) {
            rows = readContentBundle(await file.text())
          } else if (/\.(xlsx|xls|csv)$/i.test(file.name)) {
            const xlsx = await import('xlsx')
            const book = xlsx.read(await file.arrayBuffer(), { type: 'array', sheetRows: 502, sheets: 0, codepage: 65001 })
            const sheet = book.Sheets[book.SheetNames[0]]
            if (!sheet) throw new Error('文件没有可读取的工作表。')
            const grid = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: false })
            if (grid.length > 501) throw new Error('首个工作表超过 500 条，请拆分后上传。')
            rows = inspectImportRows(grid, []).map(row => [row.title, row.type ?? '', row.body, row.source?.id, row.source?.version])
            rows.unshift(table[0])
          } else throw new Error('请选择 Markdown、内容包 JSON、Excel 或 CSV。')
          table.push(...rows.slice(1))
        } catch (error) {
          issues.push(`${file.name}：${error instanceof Error ? error.message : '无法读取文件'}`)
        }
        if (table.length > 501) throw new Error('本批超过 500 篇，请拆分后上传。')
      }
      if (current === request.current) setFileError(issues.join('\n'))
      const result = inspectImportRows(table, [...(items ?? []), ...localDrafts.map(importDraftRow)])
      if (!result.length && !issues.length) throw new Error('没有可检查的内容行。')
      if (current === request.current) setChecks(result)
    } catch (error) {
      if (current === request.current) setFileError(error instanceof Error ? error.message : '无法读取文件。')
    } finally {
      if (current === request.current) setReading(false)
    }
  }

  const itemKey = (item: QueueItem) => `${item.type}:${item.id}`

  async function readExportItem(item: QueueItem) {
    const query = new URLSearchParams({ type: item.type, id: item.id })
    const draft = localDrafts.find(entry => entry.type === item.type && entry.id === item.id)
    const result = draft ? { body: draft.body } : isQueuePreview ? { body: '此处是样例正文。' } : await requestQueue(undefined, '?' + query)
    return { title: item.title, type: item.type, body: String(result.body ?? ''), source: result.source as ImportCheck['source'] }
  }

  async function exportItems(targets: QueueItem[], bundle: boolean) {
    if (exporting || !targets.length) return
    setExporting(true)
    setExportError('')
    try {
      const entries = []
      for (let index = 0; index < targets.length; index += 6) {
        entries.push(...await Promise.all(targets.slice(index, index + 6).map(readExportItem)))
      }
      if (bundle) {
        const source = JSON.stringify({ format: 'comebrief-content-v1', items: entries }, null, 2)
        downloadFile(`ComeBrief-内容-${dayFormat.format(new Date())}.json`, source, 'application/json;charset=utf-8')
      } else {
        const [entry] = entries
        const name = entry.title.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 96) || 'ComeBrief-Content'
        downloadFile(name + '.md', contentMarkdown(entry.title, contentTypes[entry.type].label, entry.body, entry.source))
      }
      setNotice(`已下载 ${entries.length} 篇稿件。`)
    } catch (error) {
      setExportError(error instanceof Error ? error.message : '导出失败，请重试。')
    } finally {
      setExporting(false)
    }
  }

  function pickFile(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? [])
    if (files.length) void checkFiles(files)
    event.target.value = ''
  }

  function closeImport() {
    request.current++
    importFiles.current = []
    setChecks(null)
    setFileName('')
    setFileError('')
    setImportOpen(false)
    setReading(false)
  }

  function asDraft(row: ImportCheck): ImportDraft | null {
    if (!row.type || row.errors.length) return null
    const id = importIds.current.get(row.row) || 'local-' + crypto.randomUUID()
    importIds.current.set(row.row, id)
    return { id, title: row.title, body: row.body, type: row.type }
  }

  async function saveDraft(draft: ImportDraft) {
    if (isQueuePreview) saveImportDraft(draft)
    else {
      const oldLocal = browserDrafts.find(item => item.id === draft.id)
      const result = await requestImportDrafts(draft)
      if (oldLocal && result.draft.id === draft.id && result.draft.body === draft.body) {
        removeVerifiedLocalDraft(oldLocal)
        setBrowserDrafts(readImportDrafts())
      }
      draft = result.draft
    }
    setLocalDrafts(current => [draft, ...current.filter(item => item.id !== draft.id)])
    setActiveDraft(null)
    setSelected(null)
    closeImport()
    setQuery('')
    setType(draft.type)
    setStatus('draft')
    setPage(0)
    setNotice(`已保存到 ${contentTypes[draft.type].label} 的${draft.updated_at ? '云端草稿' : '本机草稿'}。可在下方继续预览、编辑或导出。`)
  }

  async function transferDrafts(source: ImportDraft[], fromBrowser: boolean) {
    if (!source.length || transferBusy) return
    setTransferBusy(true)
    setDraftError('')
    setFileError('')
    const saved: ImportDraft[] = []
    const errors: string[] = []
    try {
      for (const draft of source) {
        try {
          if (isQueuePreview) {
            saveImportDraft(draft)
            saved.push(draft)
            continue
          }
          const { draft: remote } = await requestImportDrafts(draft)
          const verified = remote?.id === draft.id && remote.type === draft.type
            && remote.title === draft.title.trim() && remote.body === draft.body && remote.updated_at
          if (!verified) throw new Error('云端回执与原稿不一致，已保留原稿。')
          if (fromBrowser) removeVerifiedLocalDraft(draft)
          saved.push(remote)
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : '保存失败'
          errors.push(`${draft.title}：${message}`)
          if (cause instanceof ImportDraftsSchemaError) break
        }
      }
      if (saved.length) {
        if (fromBrowser) setBrowserDrafts(readImportDrafts())
        setLocalDrafts(current => [...saved, ...current.filter(item => !saved.some(entry => entry.id === item.id))])
        if (!fromBrowser) {
          const completed = new Set(saved.map(item => item.id))
          setChecks(current => current?.filter(row => !completed.has(importIds.current.get(row.row) ?? '')) ?? null)
        }
      }
      const pending = source.length - saved.length
      setNotice(`成功保存 ${saved.length} 篇${isQueuePreview ? '本机草稿' : '云端草稿'}${pending ? `，${pending} 篇待处理` : ''}。${fromBrowser && saved.length ? '已移除对应本机副本。' : ''}`)
      if (errors.length) (fromBrowser ? setDraftError : setFileError)(errors.join('\n'))
      if (!pending && !fromBrowser) {
        closeImport()
        setQuery('')
        setType('')
        setStatus('draft')
        setPage(0)
      }
    } finally {
      setTransferBusy(false)
    }
  }

  async function applyRevisions(rows: ImportCheck[]) {
    const targets = rows.filter(row => row.source && !row.errors.length)
    if (!targets.length || transferBusy || isQueuePreview) return
    if (!window.confirm(`更新 ${targets.length} 篇原文？已上线的文章保存后会更新前台内容，现有发布状态和排期会保留。`)) return
    setTransferBusy(true)
    setFileError('')
    const completed = new Set<number>()
    const failures: string[] = []
    let changed = 0
    try {
      for (const row of targets) {
        try {
          const result = await applyArticleRevision(row.source!, row.title, row.body)
          if (result.changed) changed++
          completed.add(row.row)
        } catch (error) {
          failures.push(`${row.title}：${error instanceof Error ? error.message : '更新失败'}`)
        }
      }
      setChecks(current => current?.filter(row => !completed.has(row.row)) ?? null)
      const summary = `更新原文 ${changed} 篇，内容无变化 ${completed.size - changed} 篇，失败 ${failures.length} 篇。`
      setNotice(summary)
      if (failures.length) setFileError([summary, ...failures].join('\n'))
      else if (checks?.length === completed.size) closeImport()
      if (changed) load()
    } finally {
      setTransferBusy(false)
    }
  }

  const [showTrash, setShowTrash] = useState(false)
  const [trash, setTrash] = useState<QueueItem[]>([])
  const [trashBusy, setTrashBusy] = useState(false)

  function readBrowserTrash(): QueueItem[] {
    return JSON.parse(localStorage.getItem('comebrief-content-trash') || '[]')
  }

  async function openTrash() {
    setTrashBusy(true)
    setDraftError('')
    try {
      const local = readBrowserTrash()
      const remote = isQueuePreview ? [] : await Promise.allSettled([
        requestQueue(undefined, '?trash=1').then(result => result.items),
        requestImportDrafts(undefined, '?trash=1').then(result => result.drafts.map(importDraftRow)),
      ])
      const rows = [...local]
      let localOnly = false
      for (const result of remote) {
        if (result.status === 'fulfilled') rows.push(...result.value)
        else if (result.reason instanceof ContentTrashSchemaError || result.reason instanceof ImportDraftsSchemaError) localOnly = true
        else throw result.reason
      }
      setTrash(rows)
      setShowTrash(true)
      setPage(0)
      if (localOnly) setDraftError('云端回收站尚未初始化，本机草稿仍可恢复。')
    } catch (cause) {
      setDraftError(cause instanceof Error ? cause.message : '无法读取回收站。')
    } finally { setTrashBusy(false) }
  }

  function sameItem(left: QueueItem, right: QueueItem) {
    return left.type === right.type && left.id === right.id
  }

  async function moveContent(item: QueueItem, restore = false) {
    const draft = localDrafts.find(entry => entry.id === item.id)
    const action = restore ? 'restore' : 'trash'
    if (!restore && !window.confirm(`将「${item.title}」移入回收站？已上线内容会撤下，已有排期会取消。恢复后回到草稿。`)) return
    setTrashBusy(true)
    setDraftError('')
    try {
      const browserTrash = readBrowserTrash()
      const cached = browserTrash.some(entry => entry.type === item.type && entry.id === item.id)
      if (isQueuePreview || cached || (draft && !draft.updated_at)) {
        const next = restore ? browserTrash.filter(entry => entry.type !== item.type || entry.id !== item.id) : [...browserTrash, item]
        if (restore && isQueuePreview && !draft) {
          const key = 'comebrief-preview-restored'
          const restored: string[] = JSON.parse(localStorage.getItem(key) || '[]')
          localStorage.setItem(key, JSON.stringify([...new Set([...restored, item.id])]))
          setItems(await loadContentItems())
        }
        localStorage.setItem('comebrief-content-trash', JSON.stringify(next))
        setHidden(next)
      } else if (item.id.startsWith('local-')) {
        const { draft: saved } = await requestImportDrafts({ id: item.id, action })
        setLocalDrafts(current => restore ? [saved, ...current.filter(entry => entry.id !== item.id)]
          : current.filter(entry => entry.id !== item.id))
      } else {
        const { item: saved } = await requestQueue({ id: item.id, type: item.type, action })
        setItems(current => {
          const remaining = (current ?? []).filter(entry => !sameItem(entry, item))
          return restore ? [saved, ...remaining] : remaining
        })
      }
      if (restore) setTrash(current => current.filter(entry => entry.type !== item.type || entry.id !== item.id))
      setPage(0)
      setNotice(restore ? '已从回收站恢复。' : '已移入回收站。')
    } catch (cause) {
      setDraftError(cause instanceof Error ? cause.message : '操作失败，请重试。')
    } finally { setTrashBusy(false) }
  }

  const libraryItems = (showTrash ? trash : [...localDrafts.map(importDraftRow), ...(items ?? [])])
    .filter(item => showTrash || !hidden.some(entry => entry.type === item.type && entry.id === item.id))
  const filtered = libraryItems.filter(item =>
    (!type || item.type === type) && (showTrash || !status || queueState(item) === status)
    && item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const pageSize = 12
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const visible = filtered.slice(page * pageSize, (page + 1) * pageSize)
  const selectedRows = libraryItems.filter(item => selectedKeys.has(itemKey(item)))
  const pageSelected = visible.length > 0 && visible.every(item => selectedKeys.has(itemKey(item)))
  const transferable = browserDrafts.filter(draft => !hidden.some(item => item.id === draft.id && item.type === draft.type))

  function selectRows(rows: QueueItem[], selected: boolean) {
    setSelectedKeys(previous => {
      const next = new Set(previous)
      for (const row of rows) {
        if (selected) next.add(itemKey(row))
        else next.delete(itemKey(row))
      }
      return next
    })
  }

  const blocked = checks?.filter(row => row.errors.length).length ?? 0
  const warned = checks?.filter(row => !row.errors.length && row.warnings.length).length ?? 0

  return <div className="mx-auto max-w-[1440px] space-y-6 p-4 text-slate-900 sm:p-6 xl:p-8">
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div><h1 className="text-3xl font-bold tracking-tight">内容库</h1><p className="mt-2 text-sm text-slate-600">查找 Briefs、Quizzes 和 Stories，查看状态、打开编辑器并预检导入文件。</p></div>
      <div className="flex flex-wrap gap-2">
        <button className={control} disabled={trashBusy} onClick={() => {
          if (showTrash) { setShowTrash(false); setPage(0); setDraftError('') }
          else void openTrash()
        }}>{showTrash ? '返回内容列表' : '回收站'}</button>
        <details className="relative">
          <summary className={control + ' cursor-pointer'}>新建内容</summary>
          <div className="absolute right-0 z-10 mt-1 grid min-w-max gap-1 rounded-lg border border-slate-200 bg-white p-1 shadow-sm">
            {Object.entries(contentTypes).map(([key, value]) => {
              const kind = key as ContentType
              const label = { articles: '新建简报', quizzes: '制作测验', stories: '新建故事' }[kind]
              return isQueuePreview
                ? <button key={key} className={control} onClick={event => {
                  event.currentTarget.closest('details')?.removeAttribute('open')
                  setActiveDraft({ id: 'local-' + crypto.randomUUID(), type: kind, title: '', body: '' })
                }}>{label}</button>
                : <Link key={key} className={control} href={kind === 'stories' ? storyCreationPath : value.editor}>{label}</Link>
            })}
          </div>
        </details>
      <button className={primary} onClick={() => setImportOpen(true)}><Upload size={16} /> 导入内容</button>
      </div>
    </header>
    {isQueuePreview && <p className="rounded-lg border border-indigo-100 bg-indigo-50 px-4 py-3 text-sm text-indigo-900">本地样例预览 · 文件在当前浏览器内检查。</p>}
    {draftError && <p role="alert" className="whitespace-pre-line text-sm text-rose-800">{draftError}</p>}
    {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
    {!isQueuePreview && transferable.length > 0 && <section className={`${card} flex flex-wrap items-center justify-between gap-3 p-4`} aria-label="旧草稿迁移">
      <div>
        <h2 className="font-semibold">此浏览器有 {transferable.length} 篇旧草稿</h2>
        <p className="mt-1 text-sm text-slate-600">云端确认保存后，自动清掉对应本机副本。</p>
      </div>
      <button className={primary} disabled={transferBusy} onClick={() => void transferDrafts(transferable, true)}>{transferBusy ? '正在保存…' : '迁移到云端'}</button>
    </section>}
    <div className="grid grid-cols-3 gap-3" aria-label="按内容类型查看">
      {Object.entries(contentTypes).map(([key, value]) => <button key={key} aria-pressed={type === key} onClick={() => { setType(type === key ? '' : key); setPage(0) }} className={`${card} px-3 py-4 text-left hover:border-indigo-300 sm:p-5 ${type === key ? 'border-indigo-400 bg-indigo-50' : ''}`}>
        <span className="block text-sm text-slate-600">{value.label}</span>
        <span className="mt-2 block text-2xl font-bold tabular-nums">{items || localDrafts.length ? libraryItems.filter(item => item.type === key).length : '—'}</span>
      </button>)}
    </div>
    {type && (!isQueuePreview || type === 'stories') && <nav aria-label="栏目创作入口" className="flex flex-wrap items-center gap-2">
      {!isQueuePreview && <>
      <Link className={primary} href={type === 'stories' ? storyCreationPath : contentTypes[type].editor}>
        {{ articles: '新建简报', quizzes: '制作测验', stories: '新建故事' }[type]}
      </Link>
      <Link className={control} href={contentTypes[type].list}>
        {{ articles: '简报工作区', quizzes: '测验工作室', stories: '故事工作区' }[type]}
      </Link>
      </>}
      {type === 'stories' && <details className="relative">
        <summary className={control + ' cursor-pointer'}>创作设置</summary>
        <div className="absolute left-0 z-10 mt-1 grid min-w-max gap-1 rounded-lg border border-slate-200 bg-white p-1 shadow-sm">
          {isQueuePreview ? <div className="space-y-1 px-3 py-2 text-sm text-slate-700">
            <p>创作标签 · 写作风格</p>
            <p className="text-xs text-slate-600">登录后台后可管理</p>
          </div> : <>
            <Link className={control} href="/admin/story-tags">创作标签</Link>
            <Link className={control} href="/admin/story-skills">写作风格</Link>
          </>}
        </div>
      </details>}
    </nav>}
    <section className={card} aria-label="内容列表">
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-4">
        <label className="flex min-w-40 flex-1 items-center gap-2 rounded-lg border border-slate-200 px-3 text-slate-500"><Search size={16} /><input className="min-w-0 flex-1 py-2 text-sm text-slate-900" aria-label="搜索内容标题" placeholder="搜索内容标题" value={query} onChange={event => { setQuery(event.target.value); setPage(0) }} /></label>
        <select aria-label="内容类型" className={control} value={type} onChange={event => { setType(event.target.value); setPage(0) }}><option value="">全部类型</option>{Object.entries(contentTypes).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}</select>
        <select aria-label="内容状态" className={control} value={status} onChange={event => { setStatus(event.target.value); setPage(0) }}><option value="">全部状态</option>{Object.entries(stateLabels).map(([key, value]) => <option key={key} value={key}>{value}</option>)}</select>
      </div>
      {!showTrash && <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3 text-sm">
        <button className={control} disabled={exporting || !selectedRows.length} onClick={() => void exportItems(selectedRows, true)}><Download size={15} className="mr-1 inline" /> 下载所选{selectedRows.length > 0 && `（${selectedRows.length}）`}</button>
        <button className={control} disabled={exporting || !filtered.length} onClick={() => void exportItems(filtered, true)}>下载当前筛选结果</button>
        {selectedRows.length > 0 && <button className={control} onClick={() => setSelectedKeys(new Set())}>清空选择</button>}
        {exporting && <span role="status">正在导出…</span>}
      </div>}
      {!selected && exportError && <p role="alert" className="px-4 py-2 text-sm text-rose-800">{exportError}</p>}
      {loadError && <div role="alert" className="p-4 text-sm text-rose-800">{loadError} <button className={control} onClick={load}>重试</button></div>}
      {!items && !localDrafts.length && !loadError ? <p role="status" className="p-5 text-sm text-slate-500">正在读取内容…</p>
        : !visible.length ? <p className="p-8 text-center text-sm text-slate-500">没有符合条件的内容。</p>
        : <>
          <div className="overflow-x-auto"><table className="w-full min-w-[570px] text-left text-sm">
            <thead className="bg-slate-50 text-slate-600"><tr>{!showTrash && <th scope="col" className="px-4 py-3"><input type="checkbox" aria-label="选择本页全部稿件" checked={pageSelected} onChange={event => selectRows(visible, event.target.checked)} /></th>}{['标题', '类型', '状态', '发布时间', '操作'].map(label => <th key={label} scope="col" className="px-4 py-3 font-medium">{label}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">{visible.map(item => {
              const local = localDrafts.find(draft => draft.id === item.id)
              const date = queueItemTime(item)
              return <tr key={`${item.type}:${item.id}`} className="hover:bg-slate-50">
                {!showTrash && <td className="px-4 py-3"><input type="checkbox" aria-label={`选择 ${item.title}`} checked={selectedKeys.has(itemKey(item))} onChange={event => selectRows([item], event.target.checked)} /></td>}
                <th scope="row" className="px-4 py-3 font-semibold">{item.title}</th><td className="px-4 py-3">{contentTypes[item.type].label}</td>
                <td className="whitespace-nowrap px-4 py-3 text-slate-600">{showTrash ? '回收站' : local ? (local.updated_at ? '云端草稿' : '本机草稿') : stateLabels[queueState(item)]}</td>
                <td className="whitespace-nowrap px-4 py-3 text-slate-600">{date ? dayFormat.format(new Date(date)) : '—'}</td>
                <td className="px-4 py-3"><div className="flex items-center gap-1.5">
                  {showTrash ? (
                    <button type="button" className={rowAction} title="恢复" aria-label="恢复" disabled={trashBusy} onClick={() => void moveContent(item, true)}>
                      <RotateCcw size={17} aria-hidden="true" />
                    </button>
                  ) : <>
                    <button type="button" className={rowAction} title="下载" aria-label="下载" disabled={exporting} onClick={() => void exportItems([item], false)}>
                      <Download size={17} aria-hidden="true" />
                    </button>
                    <button type="button" className={rowAction} title="查看" aria-label="查看" onClick={() => { setExportError(''); setSelected(item) }}>
                      <Eye size={17} aria-hidden="true" />
                    </button>
                    {local || isQueuePreview ? (
                      <button type="button" className={rowAction} title="预览与编辑" aria-label="预览与编辑" onClick={() => {
                        if (local) setActiveDraft(local)
                        else {
                          setNotice('')
                          if (item.type === 'quizzes') setQuizSetup(item)
                          else setEditorialSample(item)
                        }
                      }}>
                        <Pencil size={17} aria-hidden="true" />
                      </button>
                    ) : (
                      <Link className={rowAction} title="预览与编辑" aria-label="预览与编辑" href={`${contentTypes[item.type].editor}?id=${encodeURIComponent(item.id)}`}>
                        <Pencil size={17} aria-hidden="true" />
                      </Link>
                    )}
                    <button type="button" className={rowAction + ' text-rose-700 hover:border-rose-200 hover:bg-rose-50'} title="删除" aria-label="删除" disabled={trashBusy} onClick={() => void moveContent(item)}>
                      <Trash2 size={17} aria-hidden="true" />
                    </button>
                  </>}
                </div></td>
              </tr>
            })}</tbody>
          </table></div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 p-4 text-sm text-slate-600">
            <span>共 {filtered.length} 条 · 第 {page + 1} / {totalPages} 页</span>
            <div className="flex gap-2"><button className={control} disabled={page === 0} onClick={() => setPage(page - 1)}>上一页</button><button className={control} disabled={page + 1 >= totalPages} onClick={() => setPage(page + 1)}>下一页</button></div>
          </div>
        </>}
    </section>
    {activeDraft && <MarkdownDraft key={activeDraft.id} draft={activeDraft} onClose={() => setActiveDraft(null)} onSave={saveDraft} />}
    {editorialSample && <EditorialSample item={editorialSample} onClose={() => setEditorialSample(null)} />}
    {quizSetup && <QuizSetupPreview item={quizSetup} onClose={() => setQuizSetup(null)} onSave={() => { setQuizSetup(null); setNotice('封面和主题分类已保存到本地样例。') }} />}
    {selected && <dialog ref={detail} className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl p-5 backdrop:bg-slate-900/40" aria-labelledby="content-details" onCancel={event => { event.preventDefault(); if (!exporting) setSelected(null) }}>
      <h2 id="content-details" className="text-lg font-semibold">{selected.title}</h2>
      <p className="my-3 text-sm text-slate-600">{contentTypes[selected.type].label} · {stateLabels[queueState(selected)]}</p>
      {exportError && <p role="alert" className="my-2 text-sm text-rose-800">{exportError}</p>}
      <div className="flex flex-wrap justify-end gap-2"><button className={control} disabled={exporting} onClick={() => setSelected(null)}>关闭</button>
        <button className={control} disabled={exporting} onClick={() => void exportItems([selected], false)}><Download size={15} className="mr-2 inline" />{exporting ? '导出中…' : '导出 Markdown'}</button>
        {!isQueuePreview && !localDrafts.some(draft => draft.id === selected.id) && <Link className={primary} href={`${contentTypes[selected.type].editor}?id=${encodeURIComponent(selected.id)}`}>打开编辑器 <ArrowUpRight size={15} /></Link>}
      </div>
    </dialog>}
    {importOpen && <dialog ref={preflight} className="m-auto max-h-[88vh] w-[calc(100%-2rem)] max-w-2xl rounded-xl p-0 backdrop:bg-slate-900/40" aria-labelledby="preflight-title" onCancel={event => { event.preventDefault(); if (!transferBusy) closeImport() }}>
      <div className="space-y-4 p-5">
        <header className="flex items-start justify-between gap-3"><div><h2 id="preflight-title" className="text-xl font-bold">导入预检</h2><p className="mt-1 text-sm text-slate-600">支持模板、已有题库稿和普通 Markdown。普通稿件用一级标题（# 标题），并在下方选择类型。下载的简报保留原稿识别信息后，可在这里更新原文。</p></div><button className={control} aria-label="关闭导入预检" disabled={transferBusy} onClick={closeImport}><X size={17} /></button></header>
        <div className="rounded-xl border border-dashed border-indigo-300 bg-indigo-50/60 p-5">
          <div className="flex flex-wrap items-center gap-3"><FileSpreadsheet size={20} className="text-indigo-700" />
            <label className={`${control} cursor-pointer focus-within:ring-2 focus-within:ring-indigo-400`}>选择一个或多个文件<input type="file" multiple disabled={transferBusy} className="sr-only" aria-label="选择预检文件" accept=".md,.json,.xlsx,.xls,.csv" onChange={pickFile} /></label>
            <button className="text-sm font-medium text-indigo-700 underline" onClick={() => downloadFile('ComeBrief-Import-Template.md', sampleMarkdown)}>下载 Markdown 模板</button>
            {isQueuePreview && <button className={control} onClick={() => void checkFiles([new File([type === 'quizzes' ? quizSampleMarkdown : sampleMarkdown], 'ComeBrief-Import-Sample.md', { type: 'text/markdown' })])}>试用样例</button>}
          </div>
          <p className="mt-2 break-all text-sm text-slate-600">{fileName || '支持 Markdown、内容包 JSON、Excel 和 CSV。每批最多 500 篇，合计 25 MB。'}</p>
        </div>
        {/\.md$/i.test(fileName) && checks?.[0]?.type && (
          <p className="rounded-lg bg-indigo-50 p-3 text-sm text-indigo-900">保存位置：内容库 → {contentTypes[checks[0].type].label} → {isQueuePreview ? '本机草稿' : '云端草稿'}</p>
        )}
        {(!checks?.[0]?.type || !!markdownType) && <label className="block text-sm font-medium">Markdown 内容类型（文件未注明时）
          <select className={`${control} ml-2`} value={markdownType} onChange={event => {
            const kind = event.target.value as ContentType | ''
            setMarkdownType(kind)
            if (importFiles.current.length) void checkFiles(importFiles.current, kind)
          }}>
            <option value="">请选择类型</option>
            {Object.entries(contentTypes).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}
          </select>
        </label>}
        {reading && <p role="status" className="text-sm text-slate-600">正在读取文件…</p>}
        {fileError && <p role="alert" className="whitespace-pre-line rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{fileError}</p>}
        {checks && <>
          <p role="status" className="rounded-lg bg-slate-100 p-3 text-sm">共 {checks.length} 条 · 通过 {checks.length - blocked - warned} · 提醒 {warned} · 需修正 {blocked}</p>
          {checks.some(row => row.type && !row.errors.length) && <button className={primary} disabled={transferBusy || reading} onClick={() => {
            const ready = checks.flatMap(row => { const draft = asDraft(row); return draft ? [draft] : [] })
            void transferDrafts(ready, false)
          }}>{transferBusy ? '正在保存…' : `保存为新草稿（${checks.length - blocked}）`}</button>}
          {!isQueuePreview && checks.filter(row => row.source && !row.errors.length).length > 1 &&
            <button className={control} disabled={transferBusy || reading} onClick={() => void applyRevisions(checks)}>批量更新原文</button>}
          {!items && <p className="text-sm text-amber-800">内容库暂不可用，本次仅检查文件内的重复标题。</p>}
          <ul className="max-h-72 divide-y overflow-auto" aria-label="预检结果">
            {checks.map(row => <li key={row.row} className="py-2 text-sm">
              <p className="break-words font-medium">{!/\.md$/i.test(fileName) && `第 ${row.row} 行 · `}{row.title || '未填写标题'}{row.type ? ` · ${contentTypes[row.type].label}` : ''}</p>
              {row.errors.map(error => <p key={error} className="text-rose-800">{error}</p>)}
              {row.warnings.map(warning => <p key={warning} className="text-amber-800">{warning}</p>)}
              {!row.errors.length && !row.warnings.length && <p className="text-emerald-800">格式检查通过</p>}
              {!row.errors.length && row.type && <div className="mt-2 flex flex-wrap gap-2">
                <button className={control} disabled={transferBusy} onClick={() => setActiveDraft(asDraft(row))}>前台样式预览</button>
                {row.source && !isQueuePreview && <button className={control} disabled={transferBusy} onClick={() => void applyRevisions([row])}>更新这篇原文</button>}
                <button className={primary} disabled={transferBusy} onClick={() => {
                  const draft = asDraft(row)
                  if (!draft) return
                  setActiveDraft(draft)
                }}>编辑并保存</button>
              </div>}
            </li>)}
          </ul>
        </>}
      </div>
    </dialog>}
  </div>
}
