'use client'

import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { QuizDisplayPreview } from './QuizDisplayPreview'
import { QUIZ_CATEGORIES } from '@/lib/quizPack'
import type { QueueItem } from '@/lib/publishQueue'

export function QuizSetupPreview({ item, onClose, onSave }: { item: QueueItem; onClose: () => void; onSave: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const key = `comebrief-quiz-setup-${item.id}`
  const [cover, setCover] = useState('')
  const [categories, setCategories] = useState<string[]>([])
  const [preview, setPreview] = useState(false)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    dialog.current?.showModal()
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || 'null')
      if (saved) { setCover(saved.cover); setCategories(saved.categories) }
    } catch {
      setError('无法读取之前保存的样例设置。')
    }
  }, [key])

  async function pickCover(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setError('')
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
      setError('请选择不超过 10 MB 的 PNG、JPG 或 WebP 图片。')
      return
    }
    setReading(true)
    try {
      const { default: compress } = await import('browser-image-compression')
      const image = await compress(file, { maxSizeMB: 0.3, maxWidthOrHeight: 1280, fileType: 'image/webp' })
      setCover(await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(image)
      }))
    } catch {
      setError('无法读取这张图片，请换一张试试。')
    } finally {
      setReading(false)
    }
  }

  return <dialog ref={dialog} aria-labelledby="quiz-setup-title" className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-xl rounded-xl p-5 backdrop:bg-slate-900/40" onCancel={event => { event.preventDefault(); if (!reading) onClose() }}>
    <form className="space-y-5" onSubmit={event => {
      event.preventDefault()
      try {
        sessionStorage.setItem(key, JSON.stringify({ cover, categories }))
        onSave()
      } catch {
        setError('当前浏览器无法保存样例，请尝试更小的封面图。')
      }
    }}>
      <div><h2 id="quiz-setup-title" className="text-xl font-bold">编辑测验设置</h2><p className="mt-1 text-sm text-slate-600">{item.title}</p></div>
      <section className="space-y-2">
        <h3 className="font-semibold">测验封面</h3>
        <p className="text-sm text-slate-600">手动上传图片，建议使用 16:9 横图。</p>
        {cover && <img src={cover} alt="测验封面预览" className="aspect-video w-full max-w-sm rounded-lg object-cover" />}
        <input type="file" accept="image/png,image/jpeg,image/webp" aria-label="上传测验封面" disabled={reading} onChange={pickCover} className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-3 file:py-2 file:text-indigo-800" />
        {reading && <p role="status" className="text-sm">正在处理图片…</p>}
        {cover && <button type="button" disabled={reading} className="text-sm text-slate-700 underline" onClick={() => setCover('')}>移除样例封面</button>}
      </section>
      <fieldset className="space-y-2">
        <legend className="font-semibold">测验主题分类</legend>
        <p className="text-sm text-slate-600">可以多选。它决定测验发布后归入哪些 Quizzes 主题页。</p>
        <div className="flex flex-wrap gap-2">{QUIZ_CATEGORIES.map(category => <button key={category} type="button" aria-pressed={categories.includes(category)}
          className={`rounded-lg border px-3 py-2 text-sm ${categories.includes(category) ? 'border-indigo-300 bg-indigo-50 text-indigo-800' : 'border-slate-200 text-slate-700'}`}
          onClick={() => setCategories(current => current.includes(category) ? current.filter(value => value !== category) : [...current, category])}>{category}</button>)}</div>
      </fieldset>
      {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" disabled={reading} className="rounded-lg border px-3 py-2 text-sm" onClick={onClose}>取消</button>
        <button type="button" disabled={reading} className="rounded-lg border px-3 py-2 text-sm" onClick={() => setPreview(true)}>预览</button>
        <button disabled={reading} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">保存样例</button>
      </div>
    </form>
    {preview && <QuizDisplayPreview title={item.title} cover={cover} categories={categories} onClose={() => setPreview(false)} />}
  </dialog>
}
