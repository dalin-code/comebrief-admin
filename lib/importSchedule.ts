import { parseQuiz } from '@/lib/frontendQuiz/quiz'
import { normalizeAxeQuiz } from './quizAxes'
import { readEditorialExport } from './importedEditorial'
import { splitChapters, toChapters } from './storyImport'
import type { ImportDraft } from './localImportDrafts'
import { buildDraftRow, inspectQuizText } from './quizText'

export function scheduledImport(draft: ImportDraft, time: string) {
  const id = draft.id.slice('local-'.length)
  const base = {
    id, slug: 'import-' + id, title: draft.title,
    status: 'scheduled', active: false, scheduled_at: time, published_at: null,
  }
  const editorial = readEditorialExport(draft.body)
  const body = (editorial?.body ?? draft.body).trim()
  if (!body) throw new Error('请先填写可发布的正文。')
  if (draft.type === 'quizzes') {
    const source = body.replace(/^```json\s*\n([\s\S]*?)\n```$/i, '$1')
    let raw
    try { raw = JSON.parse(source) } catch {
      const { entries } = inspectQuizText(body)
      const compiled = entries.length === 1 ? buildDraftRow(entries[0]) : null
      if (!compiled) throw new Error('请提供一份包含题目、选项、结果和计分规则的测验模板或 JSON。')
      raw = compiled.raw_data
    }
    const quiz = parseQuiz(raw)
    const axes = normalizeAxeQuiz(raw)
    const validScoring = raw?.model === 'axes'
      ? axes && !axes.issues.length && axes.quiz.archetypes.length >= 2
      : quiz.results.length > 0 && quiz.results.every(result => result.title)
        && Array.isArray(raw?.questions) && raw.questions.every(question => Array.isArray(question?.options)
          && question.options.every(option => raw.model === 'personality'
            ? typeof option?.tag === 'string' && !!option.tag.trim()
            : typeof option?.score === 'number' && Number.isFinite(option.score)))
    if (!validScoring || !quiz.questions.length
      || quiz.questions.some(question => !question.title || question.options.length < 2)) {
      throw new Error('请补齐有效题目、选项、结果及计分规则。')
    }
    return { ...base, raw_data: { ...raw, title: draft.title }, questions_count: quiz.questions.length }
  }
  if (/<\/?[a-z][^>]*>/i.test(body)) {
    throw new Error('排期正文请使用 Markdown。含 HTML 的稿件须先转换为 Markdown。')
  }
  if (draft.type === 'stories') {
    const { parts } = splitChapters(body, { minPreambleChars: 0 })
    const chapters = toChapters(parts, { freeCount: parts.length })
    if (!chapters.length || chapters.some(chapter => !chapter.content_text.trim())) throw new Error('请补齐故事章节正文。')
    return { ...base, content: chapters[0].content_text, raw_data: { title: draft.title, chapters, body_format: 'markdown' } }
  }
  return { ...base, format: 'brief', content: body, content_md: body, excerpt: editorial?.excerpt || null }
}
