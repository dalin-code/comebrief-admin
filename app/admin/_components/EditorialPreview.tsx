'use client'

import { useEffect, useRef, useState } from 'react'
import { escapePreviewText } from '@/lib/editorialPreview'

type ReadingContent = { type: string; title: string; summary?: string; html: string }

export function EditorialFrame({ type, title, summary, html, mobile = false }: ReadingContent & { mobile?: boolean }) {
  const source = `<!doctype html><html><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
    <meta name="referrer" content="no-referrer">
    <style>
      body{margin:0;background:#fcfbf8;color:#262521;font-family:system-ui,sans-serif}
      article{max-width:720px;margin:auto;padding:clamp(20px,5vw,64px);overflow-wrap:anywhere}
      header{margin-bottom:2rem} small{color:#865034;font-weight:600}
      h1,h2,h3,h4{font-family:Georgia,serif;line-height:1.15;color:#262521}
      h1{font-size:clamp(36px,6vw,60px);margin:.45em 0}
      h2{font-size:clamp(25px,4vw,34px);margin:1.6em 0 .5em}
      h3{font-size:clamp(21px,3vw,26px);margin:1.4em 0 .5em}
      main,p{font-size:19px;line-height:1.75;color:#514a43}
      p{margin:0 0 1.5rem} img{display:block;height:auto;max-width:100%;border-radius:12px}
      figure{margin:1.5rem 0} figcaption{font-size:13px;color:#685d51;margin-top:.65rem}
      blockquote{margin:1.5rem 0;padding-left:1rem;border-left:3px solid #decab9}
      pre{white-space:pre-wrap} a{color:#865034;pointer-events:none} hr{border:0;border-top:1px solid #dedbd4}
    </style></head><body><article><header><small>${escapePreviewText(type)}</small>
    <h1>${escapePreviewText(title.trim() || '未命名内容')}</h1>
    ${summary ? `<p>${escapePreviewText(summary)}</p>` : ''}</header>
    <main>${html.trim() || '<p>暂未填写正文。</p>'}</main></article></body></html>`

  return <iframe title="整篇阅读样式" sandbox="" referrerPolicy="no-referrer" tabIndex={0} srcDoc={source}
    className={`mx-auto block h-[70vh] w-full bg-white ${mobile ? 'max-w-[390px]' : ''}`} />
}

export function EditorialPreview({ onClose, ...content }: ReadingContent & { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [mobile, setMobile] = useState(false)
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  return <dialog ref={dialog} aria-label="整篇内容预览" className="m-auto max-h-[94vh] w-[calc(100%-1rem)] max-w-5xl overflow-hidden rounded-xl bg-white p-0 backdrop:bg-slate-900/50"
    onCancel={event => { event.preventDefault(); onClose() }}>
    <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
      <h2 className="font-bold">整篇内容预览</h2>
      <div className="flex flex-wrap gap-2 text-sm">
        <button type="button" aria-pressed={!mobile} className={`rounded-lg border px-3 py-2 ${!mobile ? 'bg-indigo-50 text-indigo-800' : ''}`} onClick={() => setMobile(false)}>桌面</button>
        <button type="button" aria-pressed={mobile} className={`rounded-lg border px-3 py-2 ${mobile ? 'bg-indigo-50 text-indigo-800' : ''}`} onClick={() => setMobile(true)}>手机</button>
        <button type="button" className="rounded-lg bg-indigo-600 px-3 py-2 font-medium text-white" onClick={onClose}>返回编辑</button>
      </div>
    </header>
    <div className="bg-slate-100 px-2">
      <EditorialFrame {...content} mobile={mobile} />
    </div>
  </dialog>
}
