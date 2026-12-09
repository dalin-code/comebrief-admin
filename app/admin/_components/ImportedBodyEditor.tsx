'use client'

import { useRef, useState } from 'react'
import { EditorContent, useEditor, useEditorState } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import ImageExtension from '@tiptap/extension-image'
import { Markdown } from 'tiptap-markdown'
import { prepareIllustration } from '@/lib/editorialPreview'

const tool = 'rounded-md border border-slate-200 px-2.5 py-1.5 text-sm font-medium hover:bg-slate-100 aria-pressed:bg-indigo-100 aria-pressed:text-indigo-900 disabled:opacity-50'

export function ImportedBodyEditor({ value, label, markdown, onChange, onBusy }: {
  value: string
  label: string
  markdown: boolean
  onChange: (value: string) => void
  onBusy: (value: boolean) => void
}) {
  const filePicker = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ message: string; error: boolean }>()
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ link: { openOnClick: false } }),
      ImageExtension.configure({ inline: false, allowBase64: true }),
      ...(markdown ? [Markdown.configure({ html: false })] : []),
    ],
    content: value,
    editorProps: {
      attributes: {
        'aria-label': label,
        role: 'textbox',
        'aria-multiline': 'true',
        class: 'prose prose-stone min-h-64 max-w-none break-words px-5 py-4 outline-none prose-img:my-4 prose-img:max-w-full prose-img:rounded-lg',
      },
    },
    onUpdate: ({ editor: updated }) => {
      const storage = updated.storage as unknown as { markdown?: { getMarkdown: () => string } }
      onChange(markdown ? storage.markdown?.getMarkdown() ?? value : updated.getHTML())
    },
  }, [markdown])

  const marks = useEditorState({
    editor,
    selector: context => ({
      bold: context.editor?.isActive('bold'),
      italic: context.editor?.isActive('italic'),
      heading: context.editor?.isActive('heading', { level: 2 }),
      list: context.editor?.isActive('bulletList'),
      quote: context.editor?.isActive('blockquote'),
      image: context.editor?.isActive('image'),
    }),
  })

  async function addImage(file: File) {
    if (!editor || busy) return
    const { from, to } = editor.state.selection
    const selected = editor.isActive('image')
    const previousAlt = editor.getAttributes('image').alt
    const doc = editor.state.doc
    setBusy(true)
    onBusy(true)
    setFeedback(undefined)
    try {
      const image = await prepareIllustration(file)
      const src = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(image)
      })
      if (editor.isDestroyed || !editor.state.doc.eq(doc)) throw new Error('正文位置已变化，请将光标放好后重试。')
      const inserted = editor.chain().focus().insertContentAt(selected ? { from, to } : from, {
        type: 'image', attrs: { src, alt: selected ? previousAlt : file.name.replace(/\.[^.]+$/, '') },
      }).run()
      if (!inserted) throw new Error('无法在这里插图，请将光标放到正文段落后重试。')
      setFeedback({ message: `${selected ? '已替换' : '已插入'} WebP · ${Math.ceil(file.size / 1024)} KB → ${Math.ceil(image.size / 1024)} KB`, error: false })
    } catch (cause) {
      setFeedback({ message: cause instanceof Error ? cause.message : '插图失败，请重试。', error: true })
    } finally {
      setBusy(false)
      onBusy(false)
    }
  }

  return <div className="overflow-hidden rounded-xl border border-slate-200">
    <div className="flex flex-wrap gap-1.5 border-b border-slate-200 bg-slate-50 p-2" role="group" aria-label="正文排版">
      <button type="button" className={tool} disabled={!editor || busy} aria-pressed={!!marks?.bold} onClick={() => editor?.chain().focus().toggleBold().run()}>加粗</button>
      <button type="button" className={tool} disabled={!editor || busy} aria-pressed={!!marks?.italic} onClick={() => editor?.chain().focus().toggleItalic().run()}>斜体</button>
      <button type="button" className={tool} disabled={!editor || busy} aria-pressed={!!marks?.heading} onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}>小标题</button>
      <button type="button" className={tool} disabled={!editor || busy} aria-pressed={!!marks?.list} onClick={() => editor?.chain().focus().toggleBulletList().run()}>列表</button>
      <button type="button" className={tool} disabled={!editor || busy} aria-pressed={!!marks?.quote} onClick={() => editor?.chain().focus().toggleBlockquote().run()}>引用</button>
      <button type="button" className={`${tool} text-indigo-800`} disabled={!editor || busy} onClick={() => filePicker.current?.click()}>{busy ? '正在处理图片…' : marks?.image ? '替换所选图片' : '插入图片'}</button>
      <input ref={filePicker} type="file" accept="image/png,image/jpeg,image/webp,image/avif" hidden onChange={event => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file) void addImage(file)
      }} />
      {marks?.image && <label className="flex items-center gap-2 text-sm">
        替代文字<input className={tool} key={editor?.state.selection.from} defaultValue={editor?.getAttributes('image').alt || ''} disabled={busy}
          onBlur={event => { editor?.commands.updateAttributes('image', { alt: event.target.value }) }} />
      </label>}
      {marks?.image && <button type="button" className={tool} disabled={busy} onClick={() => editor?.chain().focus().deleteSelection().run()}>移除所选图片</button>}
    </div>
    {feedback && <p role={feedback.error ? 'alert' : 'status'} className={`px-4 pt-2 text-sm ${feedback.error ? 'text-rose-800' : 'text-emerald-800'}`}>{feedback.message}</p>}
    <EditorContent editor={editor} />
  </div>
}
