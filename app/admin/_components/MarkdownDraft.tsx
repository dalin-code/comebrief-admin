'use client'

import Link from 'next/link'
import { scheduleImportDraft } from '@/lib/adminContentClient'
import { useEffect, useRef, useState } from 'react'
import { ImportedBodyEditor } from './ImportedBodyEditor'
import { readEditorialExport, updateEditorialSlot } from '@/lib/importedEditorial'
import { readImportedQuizPreview } from '@/lib/importedQuizPreview'
import { ImportedContentView } from './ImportedContentView'
import { contentTypes, isQueuePreview } from '@/lib/publishQueue'
import type { ImportDraft } from '@/lib/localImportDrafts'

const button = 'rounded-lg border border-slate-200 px-3 py-2 text-sm hover:bg-slate-50 disabled:opacity-50'

export function MarkdownDraft({ draft, onClose, onSave }: {
  draft: ImportDraft
  onClose: () => void
  onSave: (draft: ImportDraft) => Promise<void>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [current, setCurrent] = useState(draft)
  const [editing, setEditing] = useState(!draft.title)
  const [busy, setBusy] = useState(false)
  const [language, setLanguage] = useState<'en' | 'zh'>('en')
  const [saving, setSaving] = useState(false)
  const [mobile, setMobile] = useState(false)
  const [slot, setSlot] = useState('')
  const [scheduled, setScheduled] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])
  const editorial = readEditorialExport(current.body)
  const selectedSlot = language === 'en' ? 'BODY_HTML' : 'BODY_ZH_HTML'
  const content = editorial ? editorial.slots.get(selectedSlot) || '' : current.body
  const field = 'mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2 text-sm'
  function updateSlot(key: string, value: string) {
    setCurrent(previous => ({ ...previous, body: updateEditorialSlot(previous.body, key, value) }))
  }
  const locale = language === 'en' ? '' : '_ZH'
  const quiz = current.type === 'quizzes' ? readImportedQuizPreview(current.body) : null
  const findings = [
    !current.title.trim() && '请填写标题。',
    !(editorial ? editorial.body.trim() : current.body.trim()) && '请填写正文。',
    quiz && !quiz.questions.length && '未识别到可试答的题目和选项。',
    quiz && !quiz.results.length && '未识别到测验结果。',
  ].filter(Boolean)

  return <dialog ref={dialog} aria-labelledby="import-draft-title" className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-6xl overflow-hidden rounded-xl p-0 backdrop:bg-slate-900/50"
    onCancel={event => { event.preventDefault(); if (!busy && !saving) onClose() }}>
    <header className="flex flex-wrap items-center justify-between gap-3 border-b p-4">
      <h2 id="import-draft-title" className="font-bold">{editing ? '编辑导入正文' : contentTypes[current.type].label + ' 前台样式预览'}</h2>
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={busy || saving} onClick={onClose}>返回</button>
        <button className={button} disabled={busy || saving} onClick={() => setEditing(!editing)}>{editing ? '前台样式预览' : '编辑正文'}</button>
        <button className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy || saving || !current.title.trim() || !current.body.trim()}
          onClick={async () => {
            setSaving(true)
            setError('')
            try {
              const title = current.title.trim()
              const body = editorial && title !== editorial.title ? updateEditorialSlot(current.body, 'TITLE', title) : current.body
              await onSave({ ...current, title, body })
            }
            catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败，请重试。') }
            finally { setSaving(false) }
          }}>{saving ? '保存中…' : isQueuePreview ? '保存为本机草稿' : '保存为云端草稿'}</button>
      </div>
    </header>
    <div className="max-h-[72vh] overflow-auto">
      <p className="border-b bg-indigo-50 px-5 py-3 text-sm text-indigo-900">{current.updated_at ? '最近保存 ' + new Date(current.updated_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : isQueuePreview ? '草稿仅保存在当前浏览器。' : '保存后可从内容库重新打开草稿。'}</p>
      {!isQueuePreview && current.updated_at && <form className="flex flex-wrap items-end gap-3 border-b px-5 py-3 text-sm" onSubmit={async event => {
        event.preventDefault()
        setError('')
        if (current.title !== draft.title || current.body !== draft.body) {
          setError('请先保存本次编辑，再重新打开草稿安排发布。')
          return
        }
        setSaving(true)
        try {
          await scheduleImportDraft(current.id, current.updated_at!, new Date(slot + ':00+08:00').toISOString())
          setScheduled(true)
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : '排期失败，请重试。')
        } finally { setSaving(false) }
      }}>
        {scheduled ? <p role="status">已加入发布队列。<Link className="ml-2 text-indigo-700 underline" href="/admin/publish-queue">查看发布队列</Link></p> : <>
          <label>发布时间（北京时间）<input type="datetime-local" required className={field} value={slot} onChange={event => setSlot(event.target.value)} /></label>
          <button className={button} disabled={busy || saving || !slot}>安排发布</button>
        </>}
      </form>}
      <details className="border-b px-5 py-3 text-sm">
        <summary className="cursor-pointer font-medium">稿件检查 · {contentTypes[current.type].label}</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-slate-700">
          {findings.length ? findings.map(item => <li key={String(item)}>{item}</li>) : <li>标题、正文和栏目已就绪。</li>}
          <li>请在预览中核对正文图片和封面。</li>
          {quiz && <li>题目与结果结构可预览。正式计分需在测验编辑器校验。</li>}
        </ul>
      </details>
      {error && <p role="alert" className="px-5 pt-2 text-sm text-rose-800">{error}</p>}
      <div className={editing ? "grid lg:grid-cols-2" : ""}>
      {editing && <div className="min-w-0 space-y-5 p-5">
        <section className="space-y-3 rounded-xl border border-slate-200 p-4">
          <h3 className="font-semibold">基本信息</h3>
          <label className="block text-sm font-medium">标题<input className={field} value={current.title} onChange={event => setCurrent(previous => ({ ...previous, title: event.target.value }))} /></label>
          {editorial?.category && <p className="text-sm text-slate-600">分类：{editorial.category}</p>}
        </section>
        {current.type === 'quizzes' ? <details className="rounded-xl border border-slate-200 p-4">
          <summary className="cursor-pointer text-sm font-semibold">高级：编辑测验原稿</summary>
          <textarea aria-label="测验原稿" className={field} rows={16} value={current.body} onChange={event => setCurrent(previous => ({ ...previous, body: event.target.value }))} />
        </details> : <section className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="mr-auto font-semibold">正文排版</h3>
            {editorial && <>
              <button type="button" className={button} disabled={busy || saving} aria-pressed={language === 'en'} onClick={() => setLanguage('en')}>前台英文稿</button>
              <button type="button" className={button} disabled={busy || saving} aria-pressed={language === 'zh'} onClick={() => setLanguage('zh')}>中文原稿</button>
            </>}
          </div>
          {editorial && <>
            {language === 'zh' && <label className="block text-sm font-medium">中文标题<input className={field} defaultValue={editorial.slots.get('TITLE_ZH') || ''} onChange={event => updateSlot('TITLE_ZH', event.target.value)} /></label>}
            <label className="block text-sm font-medium">{language === 'en' ? '摘要' : '中文摘要'}<textarea key={locale} rows={3} className={field} defaultValue={editorial.slots.get('EXCERPT' + locale) || ''} onChange={event => updateSlot('EXCERPT' + locale, event.target.value)} /></label>
          </>}
          <p className="text-sm text-slate-600">点击正文中要修改的位置。加图时，将光标放在目标段落，再点「插入图片」。</p>
          <ImportedBodyEditor key={editorial ? language : 'body'} value={content} label={language === 'en' ? '正文编辑区' : '中文正文编辑区'}
            markdown={!editorial}
            onChange={value => editorial ? updateSlot(selectedSlot, value) : setCurrent(previous => ({ ...previous, body: value }))}
            onBusy={setBusy} />
        </section>}
        {editorial && <details className="rounded-xl border border-slate-200 p-4">
          <summary className="cursor-pointer text-sm font-semibold">SEO 和阅读摘要</summary>
          <div className="mt-4 space-y-3">
            {([
              ['SEO_TITLE', 'SEO 标题'],
              ['SEO_DESCRIPTION', 'SEO 描述'],
              ['TLDR', '速读摘要'],
            ] as const).map(([key, label]) => <label key={key} className="block text-sm font-medium">{label}
              <textarea rows={key === 'SEO_TITLE' ? 1 : 3} className={field} defaultValue={editorial.slots.get(key) || ''} onChange={event => updateSlot(key, event.target.value)} />
            </label>)}
          </div>
        </details>}
      </div>}
      <div className="min-w-0 bg-[#fcfbf8]">
        <div className="flex justify-end gap-2 border-b p-3">
          <button className={button} aria-pressed={!mobile} onClick={() => setMobile(false)}>桌面预览</button>
          <button className={button} aria-pressed={mobile} onClick={() => setMobile(true)}>手机宽度预览</button>
        </div>
        <div className={mobile ? 'mx-auto max-w-[390px] border-x' : ''}><ImportedContentView draft={current} /></div>
      </div>
      </div>
    </div>
  </dialog>
}
