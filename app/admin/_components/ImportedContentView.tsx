'use client'

import { useState } from 'react'
import { parseQuiz, scoreQuiz } from '@/lib/frontendQuiz/quiz'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { ImportDraft } from '@/lib/localImportDrafts'
import { EditorialFrame } from './EditorialPreview'
import { readEditorialExport } from '@/lib/importedEditorial'
import { readImportedQuizPreview } from '@/lib/importedQuizPreview'

const button = 'rounded-xl border border-stone-300 px-4 py-2 text-sm font-medium hover:bg-stone-100 disabled:opacity-40'

function Body({ body }: { body: string }) {
  return <div className="prose prose-stone max-w-none break-words">
    <ReactMarkdown skipHtml urlTransform={(url, key, node) =>
      key === 'src' && node.tagName === 'img' && /^data:image\/webp;base64,[a-z0-9+/=]+$/i.test(url) ? url : defaultUrlTransform(url)
    } remarkPlugins={[remarkGfm]} components={{ img: props => <img {...props} loading="lazy" referrerPolicy="no-referrer" /> }}>{body}</ReactMarkdown>
  </div>
}

function QuizView({ draft }: { draft: ImportDraft }) {
  const quiz = readImportedQuizPreview(draft.body)
  const [step, setStep] = useState(-1)
  const [answers, setAnswers] = useState<Record<number, number>>({})
  const [resultIndex, setResultIndex] = useState(0)

  if (!quiz.questions.length) return <article className="mx-auto max-w-3xl px-5 py-7">
    <h1 className="mb-4 font-serif text-3xl font-bold">{draft.title}</h1>
    <p className="my-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">未识别到可试答的题目与选项。下方可核对原稿。</p>
    <Body body={draft.body} />
  </article>

  const question = quiz.questions[step]
  const result = quiz.results[resultIndex]
  const json = draft.body.trim().match(/^```json\s*\n([\s\S]*?)\n```$/i)
  let matched: string | undefined
  if (json && step === quiz.questions.length) {
    try {
      const raw = JSON.parse(json[1])
      const parsed = parseQuiz(raw)
      if (parsed.questions.length === quiz.questions.length && parsed.questions.every((entry, index) =>
        entry.options.length === quiz.questions[index].options.length)) {
        const outcome = scoreQuiz(parsed, parsed.questions.map((_, index) => answers[index]))
        matched = outcome.archetype?.archetypeId
          ? parsed.archetypes?.find(entry => entry.id === outcome.archetype?.archetypeId)?.name
          : outcome.result?.title
      }
    } catch {
      // Invalid payloads remain available for editorial preview.
    }
  }
  return <article className="mx-auto max-w-2xl px-4 py-6 sm:px-8">
    <div className="rounded-3xl border border-stone-200 bg-[#fffcf4] p-5 text-stone-900 sm:p-8">
      <p className="text-sm font-semibold text-orange-900">Quizzes · {quiz.questions.length} questions</p>
      <h1 className="mb-5 mt-3 font-serif text-3xl font-bold sm:text-4xl">{draft.title}</h1>
      {step < 0 ? <>
        {quiz.hook && <p className="mb-5 leading-relaxed text-stone-700">{quiz.hook}</p>}
        <button className="rounded-xl bg-stone-900 px-5 py-3 font-semibold text-white" onClick={() => setStep(0)}>Start the test</button>
      </> : question ? <>
        <div className="mb-4 h-2 overflow-hidden rounded-full bg-stone-200" role="progressbar" aria-label="答题进度" aria-valuemin={0} aria-valuemax={quiz.questions.length} aria-valuenow={step + 1}>
          <div className="h-full rounded-full bg-orange-700" style={{ width: `${(step + 1) / quiz.questions.length * 100}%` }} />
        </div>
        <p className="text-sm text-stone-600">Question {step + 1} of {quiz.questions.length}{question.scene && ` · ${question.scene}`}</p>
        <h2 className="my-4 text-xl font-semibold">{question.title}</h2>
        <div className="grid gap-2">{question.options.map((option, index) => <button key={index}
          aria-pressed={answers[step] === index} onClick={() => setAnswers({ ...answers, [step]: index })}
          className={`rounded-xl border px-4 py-3 text-left transition-colors hover:border-orange-600 ${answers[step] === index ? 'border-orange-700 bg-orange-50' : 'border-stone-300 bg-white'}`}>
          <span className="mr-2 font-semibold">{String.fromCharCode(65 + index)}.</span>{option}
        </button>)}</div>
        <div className="mt-5 flex justify-between gap-3">
          <button className={button} onClick={() => setStep(step - 1)}>Previous</button>
          <button className={button} disabled={answers[step] === undefined} onClick={() => setStep(step + 1)}>{step + 1 === quiz.questions.length ? '查看结果样式' : 'Next'}</button>
        </div>
      </> : <>
        <h2 className="text-xl font-semibold">结果页预览</h2>
        {matched
          ? <p className="my-3 text-sm font-medium text-emerald-800">本组答案命中：{matched}</p>
          : <p className="my-3 text-sm text-stone-600">当前稿件仅支持结果样式预览。带完整计分数据的 JSON 稿件可核对命中结果。</p>}
        {result && <>
          <select aria-label="选择结果" className={button} value={resultIndex} onChange={event => setResultIndex(Number(event.target.value))}>
            {quiz.results.map((entry, index) => <option key={index} value={index}>{entry.title}</option>)}
          </select>
          <h3 className="mt-4 font-serif text-2xl font-bold">{result.title}</h3>
          <p className="mt-3 whitespace-pre-wrap leading-relaxed">{result.description}</p>
        </>}
        {!result && <p className="text-sm text-stone-600">稿件未包含可识别的结果。</p>}
        <button className={`${button} mt-4`} onClick={() => { setStep(-1); setAnswers({}); setResultIndex(0) }}>返回开场</button>
      </>}
    </div>
    <details className="mt-4 rounded-xl border border-stone-200 bg-white p-4">
      <summary className="cursor-pointer text-sm font-medium">查看原始文稿</summary>
      <div className="mt-3"><Body body={draft.body} /></div>
    </details>
  </article>
}

export function ImportedContentView({ draft }: { draft: ImportDraft }) {
  const [expanded, setExpanded] = useState(true)
  if (draft.type === 'quizzes') return <QuizView draft={draft} />
  const editorial = readEditorialExport(draft.body)
  const channel = draft.type === 'articles' ? 'Briefs' : 'Stories'
  if (editorial?.body) {
    const label = editorial.category ? `${channel} · ${editorial.category}` : channel
    if (/<[a-z][\s>]/i.test(editorial.body)) {
      return <EditorialFrame type={label} title={draft.title} summary={editorial.excerpt} html={editorial.body} />
    }
    draft = { ...draft, body: editorial.body }
  }
  if (draft.type === 'articles') return <article className="mx-auto max-w-3xl px-4 py-6 sm:px-8">
    <div className="rounded-2xl border border-stone-200 bg-white p-5 sm:p-8">
      <p className="text-sm font-semibold text-orange-900">Briefs</p>
      <h1 className="my-3 font-serif text-3xl font-bold">{draft.title}</h1>
      <button className={button} aria-expanded={expanded} aria-controls="brief-import-body" onClick={() => setExpanded(!expanded)}>{expanded ? 'Collapse brief' : 'Read the brief'}</button>
      {expanded && <div id="brief-import-body" className="mt-5 border-t border-stone-200 pt-5"><Body body={draft.body} /></div>}
    </div>
  </article>
  return <article className="mx-auto max-w-3xl px-5 py-8 sm:px-10 sm:py-12">
    <header className="mb-7 border-b border-stone-200 pb-5">
      <p className="text-sm font-semibold text-orange-900">Stories</p>
      <h1 className="mt-3 font-serif text-4xl font-semibold leading-tight sm:text-5xl">{draft.title}</h1>
    </header>
    <Body body={draft.body} />
  </article>
}
