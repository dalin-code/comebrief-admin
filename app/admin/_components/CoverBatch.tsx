'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Download, Upload, X } from 'lucide-react'
import { requestQueue, scheduleImportDraft } from '@/lib/adminContentClient'
import { scheduledImport } from '@/lib/importSchedule'
import type { ImportDraft } from '@/lib/localImportDrafts'
import { contentTypes, dayFormat, timeFormat } from '@/lib/publishQueue'

type Row = { draft: ImportDraft; issue?: string }
const control = 'inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 disabled:opacity-50'
const primary = 'rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50'
const normalizeTitle = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const stem = (name: string) => name.replace(/\.[^.]+$/, '')
const coverName = (draft: ImportDraft) => `${draft.type === 'stories' ? 'story' : 'quiz'}-${draft.id.replace(/^local-/, '')}`
const maxCoverSize = 4 * 1024 * 1024
const targetCoverSize = 180 * 1024
const compressionPasses = [[1280, 0.78], [1280, 0.65], [1080, 0.65], [900, 0.6], [768, 0.56], [640, 0.55]]

async function compressCover(file: File): Promise<File> {
  if (!file.size || !/\.(png|jpe?g|webp|avif)$/i.test(file.name)) {
    throw new Error('请选择 PNG、JPEG、WebP 或 AVIF 图片。')
  }

  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw new Error('浏览器无法压缩图片。')
    let best: Blob | null = /\.(png|jpe?g|webp)$/i.test(file.name) ? file : null
    for (const [maxEdge, quality] of compressionPasses) {
      const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height))
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', quality))
      if (blob?.type === 'image/webp' && (!best || blob.size < best.size)) best = blob
      if (best && best.size <= targetCoverSize) break
    }
    if (!best || best.size > maxCoverSize) throw new Error('压缩后仍超过 4 MB，或浏览器不支持转为 WebP。')
    return best === file ? file : new File([best], `${stem(file.name)}.webp`, { type: 'image/webp' })
  } finally {
    bitmap.close()
  }
}

export function CoverBatch({ drafts, type, onClose, onScheduled, onViewScheduled }: {
  drafts: ImportDraft[]
  type: 'quizzes' | 'stories'
  onClose: () => void
  onScheduled: () => void
  onViewScheduled: (ids: string[]) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [rows, setRows] = useState<Row[]>(() => drafts.map(draft => ({ draft })))
  const [checking, setChecking] = useState(true)
  const [files, setFiles] = useState<File[]>([])
  const [assignment, setAssignment] = useState<Record<string, number>>({})
  const [previews, setPreviews] = useState<string[]>([])
  const [first, setFirst] = useState('')
  const [gap, setGap] = useState('24')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<Map<string, { id: string; time: string }>>(new Map())
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [failures, setFailures] = useState<Record<string, string>>({})
  const [notice, setNotice] = useState('')
  const [compression, setCompression] = useState<{ done: number; total: number } | null>(null)
  const [compressionErrors, setCompressionErrors] = useState<string[]>([])
  const [now, setNow] = useState(Date.now)

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    let current = true
    async function check() {
      const validated: Row[] = []
      for (let offset = 0; offset < drafts.length && current; offset += 6) {
        const group = await Promise.all(drafts.slice(offset, offset + 6).map(async draft => {
          try {
            const body = draft.id.startsWith('local-') ? draft.body
              : (await requestQueue(undefined, '?' + new URLSearchParams({ id: draft.id, type: draft.type }))).body
            if (draft.type !== 'stories' || draft.id.startsWith('local-')) {
              scheduledImport({ ...draft, body }, new Date().toISOString())
            } else if (typeof body !== 'string' || !body.trim()) throw new Error('请补齐故事正文。')
            return { draft }
          } catch (error) {
            return { draft, issue: error instanceof Error ? error.message : '稿件内容需要检查。' }
          }
        }))
        validated.push(...group)
      }
      if (current) {
        setRows(validated)
        setChecking(false)
      }
    }
    void check()
    return () => { current = false }
  }, [drafts])
  useEffect(() => () => previews.forEach(url => URL.revokeObjectURL(url)), [previews])

  async function choose(chosen: File[]) {
    if (compression || busy) return
    setCompression({ done: 0, total: chosen.length })
    setCompressionErrors([])
    setNotice('')
    const pool: File[] = []
    const errors: string[] = []
    let originalBytes = 0
    for (const [index, file] of chosen.entries()) {
      try {
        pool.push(await compressCover(file))
        originalBytes += file.size
      } catch (error) {
        errors.push(`${file.name}：${error instanceof Error ? error.message : '压缩失败'}`)
      }
      setCompression({ done: index + 1, total: chosen.length })
    }
    const pending = rows.filter(({ draft }) => !done.has(draft.id))
    const matches = new Map<string, number[]>()
    pool.forEach((file, index) => {
      const name = stem(file.name)
      const numbered = pending.filter(({ draft }) => {
        const code = coverName(draft)
        return name.toLowerCase() === code || name.toLowerCase().startsWith(code + '-')
      })
      const candidates = numbered.length ? numbered : pending.filter(({ draft }) => normalizeTitle(name) === normalizeTitle(draft.title))
      if (candidates.length !== 1) return
      if (candidates[0].issue) return
      const id = candidates[0].draft.id
      matches.set(id, [...(matches.get(id) ?? []), index])
    })
    setFiles(pool)
    setPreviews(pool.map(file => URL.createObjectURL(file)))
    setAssignment(Object.fromEntries([...matches].filter(([, indices]) => indices.length === 1).map(([id, [index]]) => [id, index])))
    const finalBytes = pool.reduce((sum, file) => sum + file.size, 0)
    const size = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`
    setNotice(pool.length ? `已处理 ${pool.length} 张，合计 ${size(originalBytes)} → ${size(finalBytes)}。` : '')
    setCompressionErrors(errors)
    setCompression(null)
  }

  function downloadList() {
    const text = ['建议文件名\t内容标题', ...rows.map(({ draft }) => `${coverName(draft)}.webp\t${draft.title.replace(/[\t\r\n]+/g, ' ')}`)].join('\n')
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${contentTypes[type].label}-封面清单.txt`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  function move(index: number, direction: number) {
    const next = [...rows]
    const other = index + direction
    if (other < 0 || other >= next.length) return
    ;[next[index], next[other]] = [next[other], next[index]]
    setRows(next)
  }

  const start = first ? Date.parse(`${first}:00+08:00`) : NaN
  const hours = Number(gap)
  const validTime = start > now && Number.isFinite(hours) && hours >= 0.25 && hours <= 720
  const used = new Set(Object.values(assignment))
  const ready = rows.flatMap(({ draft, issue }, index) => !checking && !compression && !issue && !done.has(draft.id) && files[assignment[draft.id]] && validTime
    ? [{ draft, cover: files[assignment[draft.id]], time: new Date(start + index * hours * 3_600_000).toISOString() }] : [])
  const times = new Map(ready.map(row => [row.draft.id, row.time]))

  async function submit() {
    if (busy || !ready.length || !window.confirm(`将 ${ready.length} 篇内容加入发布队列？它们将在预览中的北京时间发布。`)) return
    setBusy(true)
    const failed: Record<string, string> = {}
    const successful = new Map(done)
    setProgress({ done: 0, total: ready.length })
    for (const [index, { draft, cover, time }] of ready.entries()) {
      try {
        const result = await scheduleImportDraft(draft.id, draft.updated_at!, time, cover, type)
        successful.set(draft.id, { id: result.id, time })
      } catch (error) {
        failed[draft.id] = error instanceof Error ? error.message : '排期失败。'
      }
      setProgress({ done: index + 1, total: ready.length })
    }
    setDone(successful)
    setFailures(failed)
    setProgress(null)
    if (successful.size > done.size) onScheduled()
    setBusy(false)
  }

  return <dialog ref={dialog} aria-labelledby="quiz-batch-title" className="m-auto max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-5xl rounded-2xl p-0 text-slate-900 shadow-xl backdrop:bg-slate-950/50"
    onCancel={event => { event.preventDefault(); if (!busy && !compression) onClose() }}>
    <div className="flex max-h-[90dvh] flex-col">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b p-4 sm:p-5">
        <div><h2 id="quiz-batch-title" className="text-lg font-semibold">{contentTypes[type].label} 批量封面与排期</h2><p className="mt-1 text-sm text-slate-600">按清单命名图片，或使用与稿件完全相同的标题。核对封面和时间后再确认。</p></div>
        <button type="button" className={control} title="关闭" aria-label="关闭" disabled={busy || !!compression} onClick={onClose}><X size={16} /></button>
      </header>
      <div className="min-h-0 space-y-4 overflow-y-auto p-4 sm:p-5">
        <div className="flex flex-wrap items-end gap-3">
          <button type="button" className={control} disabled={busy} onClick={downloadList}><Download size={16} /> 下载封面清单</button>
          <label className={`${control} cursor-pointer focus-within:ring-2 focus-within:ring-cyan-600`}><Upload size={16} /> 选择封面图片
            <input className="sr-only" type="file" multiple accept="image/png,image/jpeg,image/webp,image/avif,.avif" disabled={busy || checking || !!compression} onChange={event => { if (event.target.files?.length) void choose(Array.from(event.target.files)); event.target.value = '' }} />
          </label>
          <label className="text-sm">首次发布（北京时间）<input type="datetime-local" className={`${control} ml-2`} value={first} disabled={busy} onChange={event => setFirst(event.target.value)} /></label>
          <label className="text-sm">间隔（小时）<input type="number" min="0.25" max="720" step="0.25" className={`${control} ml-2 w-24`} value={gap} disabled={busy} onChange={event => setGap(event.target.value)} /></label>
        </div>
        {checking && <p role="status" className="text-sm text-slate-600">正在核对稿件…</p>}
        {first && !validTime && <p role="status" className="text-sm text-rose-700">请选择未来时间，间隔为 0.25 至 720 小时。</p>}
        {compression && <p role="status" className="text-sm text-slate-600">正在本机压缩封面 · {compression.done} / {compression.total}</p>}
        {notice && <p role="status" className="text-sm text-slate-700">{notice}</p>}
        {compressionErrors.length > 0 && <details className="text-sm text-amber-800">
          <summary className="cursor-pointer">{compressionErrors.length} 张图片未处理，查看原因</summary>
          <ul className="mt-1 list-inside list-disc">{compressionErrors.map((error, index) => <li key={index}>{error}</li>)}</ul>
        </details>}
        {files.length > 0 && <p className="text-sm text-slate-600">已选 {files.length} 张 · {files.length - used.size} 张未匹配。可在下方手动选择。</p>}
        <ul className="divide-y rounded-xl border border-slate-200">
          {rows.map(({ draft, issue }, index) => {
            const cover = assignment[draft.id]
            const saved = done.get(draft.id)
            const time = saved?.time ?? times.get(draft.id)
            const displayTime = time ? `${dayFormat.format(new Date(time))} ${timeFormat.format(new Date(time))}` : ''
            return <li key={draft.id} className="grid items-center gap-3 p-3 sm:grid-cols-[minmax(0,1fr)_12rem_7rem]">
              <div className="flex min-w-0 items-center gap-3">
                <div className="h-12 w-20 shrink-0 overflow-hidden rounded-md bg-slate-100">
                  {previews[cover] && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={previews[cover]} alt="" className="h-full w-full object-cover" />
                  )}
                </div>
                <div className="min-w-0"><p className="break-words text-sm font-medium">{draft.title}</p>
                  <p className={`mt-1 text-xs ${issue || failures[draft.id] ? 'text-rose-700' : 'text-slate-500'}`}>
                    {saved ? `已排期 · ${displayTime}` : issue || failures[draft.id] || (displayTime || (files[cover] ? '待设置发布时间' : '待匹配封面'))}
                  </p>
                </div>
              </div>
              <select aria-label={`${draft.title} 的封面`} className={`${control} w-full min-w-0`} value={cover ?? ''} disabled={busy || !!issue || done.has(draft.id)} onChange={event => {
                const next = { ...assignment }
                if (event.target.value === '') delete next[draft.id]
                else next[draft.id] = Number(event.target.value)
                setAssignment(next)
              }}>
                <option value="">选择封面</option>
                {files.map((file, fileIndex) => <option key={fileIndex} value={fileIndex} disabled={used.has(fileIndex) && cover !== fileIndex}>{file.name}</option>)}
              </select>
              <div className="flex gap-2">
                <button type="button" className={control} disabled={busy || checking || index === 0} aria-label={`上移 ${draft.title}`} onClick={() => move(index, -1)}><ArrowUp size={15} /></button>
                <button type="button" className={control} disabled={busy || checking || index === rows.length - 1} aria-label={`下移 ${draft.title}`} onClick={() => move(index, 1)}><ArrowDown size={15} /></button>
              </div>
            </li>
          })}
        </ul>
      </div>
      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-white p-4">
        <p role="status" className={`text-sm ${done.size && !busy ? 'font-medium text-emerald-800' : 'text-slate-700'}`}>
          {progress ? `正在上传并排期 · 已处理 ${progress.done} / ${progress.total}`
            : done.size ? `成功排期 ${done.size} 篇${rows.length > done.size ? ` · ${rows.length - done.size} 篇仍留在草稿` : ''}`
              : `可排期 ${ready.length} 篇`}
        </p>
        <div className="flex flex-wrap gap-2">
          {done.size > 0 && !busy && <button type="button" className={ready.length ? control : primary} onClick={() => onViewScheduled([...done.values()].map(item => item.id))}>查看本次排期</button>}
          {(!done.size || ready.length > 0 || busy) && <button type="button" className={primary} disabled={!ready.length || busy} onClick={() => void submit()}>{busy ? '正在处理…' : `确认上传并排期（${ready.length}）`}</button>}
        </div>
      </footer>
    </div>
  </dialog>
}
