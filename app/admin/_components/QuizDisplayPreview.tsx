'use client'

import { useEffect, useRef } from 'react'
import { ArrowRight, Image as ImageIcon } from 'lucide-react'

type Question = { title: string; options: { text: string }[] }

export function QuizDisplayPreview({ title, cover, categories, questions, onClose }: {
  title: string
  cover: string
  categories: string[]
  questions?: Question[]
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  const firstQuestion = questions?.[0]
  return <dialog ref={dialog} aria-label="测验展示预览" className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-2xl rounded-xl bg-white p-5 backdrop:bg-slate-900/40" onCancel={event => { event.preventDefault(); onClose() }}>
    <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-xl font-bold">测验展示预览</h2><p className="mt-1 text-sm text-slate-600">使用当前编辑内容。关闭后可继续修改。</p></div>
      <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-sm hover:bg-slate-50" onClick={onClose}>关闭预览</button>
    </header>
    <div className="grid items-start gap-5 sm:grid-cols-2">
      <section aria-label="测验卡片" className="rounded-2xl border border-stone-200 bg-[#fffbf4] p-3 text-stone-900">
        <div className="flex aspect-[16/10] items-center justify-center overflow-hidden rounded-xl bg-stone-100 text-sm text-stone-600">
          {cover ? <img src={cover} alt="测验封面" className="h-full w-full object-cover" /> :
            <span className="flex items-center gap-2"><ImageIcon size={18} /> 暂未上传封面</span>}
        </div>
        <div className="px-2 pb-2 pt-4">
          <p className="text-xs font-semibold text-stone-600">{questions ? `Quiz · ${questions.length} questions` : 'Quiz'}</p>
          <h3 className="mt-2 line-clamp-3 break-words text-2xl font-extrabold leading-tight">{title.trim() || '未填写标题'}</h3>
          <p className="mt-4 flex items-center justify-between border-t border-dashed border-stone-300 pt-3 text-sm font-medium">Start the test <ArrowRight size={15} /></p>
        </div>
      </section>
      <div className="space-y-5">
        <section><h3 className="text-sm font-semibold">发布后的主题分类</h3>
          {categories.length ? <ul className="mt-2 flex flex-wrap gap-2">{categories.map(category =>
            <li key={category} className="rounded-lg bg-indigo-50 px-2.5 py-1 text-sm text-indigo-800">{category}</li>)}</ul>
            : <p className="mt-2 text-sm text-slate-500">暂未选择主题分类。</p>}
        </section>
        {questions && <section><h3 className="text-sm font-semibold">第一题</h3>
          <p className="mt-2 whitespace-pre-wrap break-words text-sm text-slate-700">{firstQuestion?.title.trim() || '暂未填写题目。'}</p>
          {!!firstQuestion?.options.length && <ol className="mt-3 space-y-2">{firstQuestion.options.map((option, index) =>
            <li key={index} className="break-words rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700">{option.text.trim() || '未填写选项'}</li>)}</ol>}
        </section>}
      </div>
    </div>
  </dialog>
}
