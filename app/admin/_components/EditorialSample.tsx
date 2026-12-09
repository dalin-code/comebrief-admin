'use client'

import { useEffect, useRef, useState } from 'react'
import { EditorialPreview } from './EditorialPreview'
import { insertIllustration, prepareIllustration, storyPreviewHtml } from '@/lib/editorialPreview'
import { contentTypes, type QueueItem } from '@/lib/publishQueue'

const initialBody = '把脚步放慢一点。路边的灯刚刚亮起来，窗里有人在准备晚饭。\n\n有些事情不必赶在今天完成。先坐下来，给自己留一点时间。'
const button = 'rounded-lg border border-slate-200 px-3 py-2 text-sm hover:bg-slate-50 disabled:opacity-50'

export function EditorialSample({ item, onClose }: { item: QueueItem; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const [title, setTitle] = useState(item.title)
  const [body, setBody] = useState(initialBody)
  const [images, setImages] = useState<Record<string, string>>({})
  const [feedback, setFeedback] = useState('')
  const [preview, setPreview] = useState(false)
  const [inserting, setInserting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  async function addImage(file: File) {
    const position = textarea.current?.selectionEnd ?? body.length
    setInserting(true)
    setError('')
    setFeedback('')
    try {
      const image = await prepareIllustration(file)
      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(image)
      })
      const imageId = 'local-image:' + crypto.randomUUID()
      setImages(previous => ({ ...previous, [imageId]: url }))
      setBody(text => insertIllustration(text, position, imageId, file.name.replace(/\.[^.]+$/, '')))
      setFeedback(`图片已插入 · WebP · ${Math.max(1, Math.ceil(image.size / 1024))} KB`)
      setPreview(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '插图失败，请重试。')
    } finally {
      setInserting(false)
    }
  }

  return <dialog ref={dialog} aria-labelledby="sample-editor" className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-2xl rounded-xl p-5 backdrop:bg-slate-900/40"
    onCancel={event => { event.preventDefault(); if (!inserting) onClose() }}>
    <div className="space-y-4">
      <div><h2 id="sample-editor" className="text-xl font-bold">编辑样例正文</h2><p className="mt-1 text-sm text-slate-600">在要插图的段落放置光标，再选择图片。可预览当前修改。</p></div>
      <label className="block text-sm font-medium">标题<input className="mt-1 block w-full rounded-lg border border-slate-300 p-2" value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label className="block text-sm font-medium">正文<textarea ref={textarea} rows={9} readOnly={inserting} value={body} onChange={event => setBody(event.target.value)} className="mt-1 block w-full resize-y rounded-lg border border-slate-300 p-3 leading-relaxed" /></label>
      {feedback && <p role="status" className="text-sm text-emerald-800">{feedback}</p>}
      {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
      <footer className="flex flex-wrap justify-end gap-2">
        <div className="mr-auto min-w-0">
          <label htmlFor="sample-illustration" className="block text-sm font-medium">{inserting ? '正在压缩图片…' : '插入正文图片'}</label>
          <input id="sample-illustration" className="mt-1 max-w-full text-sm file:mr-2 file:rounded-lg file:border file:border-slate-200 file:bg-white file:px-3 file:py-2"
            type="file" accept="image/png,image/jpeg,image/webp,image/avif" disabled={inserting}
            onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void addImage(file) }} />
        </div>
        <button className={button} disabled={inserting} onClick={onClose}>关闭样例</button>
        <button className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={inserting} onClick={() => setPreview(true)}>整篇预览</button>
      </footer>
    </div>
    {preview && <EditorialPreview title={title} type={contentTypes[item.type].label} html={storyPreviewHtml(body, images)} onClose={() => setPreview(false)} />}
  </dialog>
}
