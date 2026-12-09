type PreviewQuestion = { title: string; scene?: string; options: string[] }
type PreviewResult = { title: string; description: string }
type QuizPreview = { hook: string; questions: PreviewQuestion[]; results: PreviewResult[] }

const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''

export function readImportedQuizPreview(body: string): QuizPreview {
  const quiz: QuizPreview = { hook: '', questions: [], results: [] }
  const json = body.trim().match(/^```json\s*\n([\s\S]*?)\n```$/i)
  if (json) {
    try {
      const parsed = JSON.parse(json[1])
      quiz.hook = text(parsed.hook || parsed.description)
      if (Array.isArray(parsed.questions)) {
        quiz.questions = parsed.questions.flatMap(q => {
          const title = text(q?.title || q?.text)
          const options = Array.isArray(q?.options) ? q.options.map(o => text(o?.text ?? o)).filter(Boolean) : []
          return title && options.length ? [{ title, scene: text(q?.scene), options }] : []
        })
      }
      const results = parsed.archetypes ?? parsed.results
      if (Array.isArray(results)) {
        quiz.results = results.flatMap(r => {
          const title = text(r?.title || r?.name)
          const description = text(r?.summary || r?.description || r?.headline)
          return title ? [{ title, description }] : []
        })
      }
      return quiz
    } catch { return quiz }
  }

  const source = body.replace(/<!--[\s\S]*?-->/g, '')
  quiz.hook = source.match(/^HOOK:[ \t]*(.+)$/im)?.[1].trim() || ''
  const questionStart = /^\s*\*\*Q\d+\*\*[ \t]*`([^`]+)`[ \t]*$/gm
  const starts = [...source.matchAll(questionStart)]
  for (let i = 0; i < starts.length; i++) {
    const marker = starts[i]
    const block = source.slice(marker.index! + marker[0].length, starts[i + 1]?.index ?? source.length)
    const options = [...block.matchAll(/^-[ \t]+\*\*[A-D]\.\*\*[ \t]+(.+)$/gm)].map(match =>
      match[1].replace(/[ \t]+`i[123](?: bold)?`[^\n]*$/, '').trim())
    const title = block.split('\n').map(line => line.trim()).find(Boolean) || ''
    if (title && options.length) quiz.questions.push({ title, scene: marker[1], options })
  }
  const resultStarts = [...source.matchAll(/^##[ \t]+结果[ \t]+\d+\/\d+[ \t]+·[ \t]+(.+)$/gm)]
  for (let i = 0; i < resultStarts.length; i++) {
    const marker = resultStarts[i]
    const block = source.slice(marker.index! + marker[0].length, resultStarts[i + 1]?.index ?? source.length).split(/^##[ \t]+题目/m)[0]
    const summary = block.match(/^>[ \t]+SUMMARY[ \t]+(.+)$/m)?.[1]
    const paragraphs = [...block.matchAll(/^(?:CORE|MECHANICS|STRENGTHS|BLIND|TAKEAWAY):[ \t]*(.+)$/gm)].map(match => match[1].trim()).filter(Boolean)
    quiz.results.push({ title: marker[1].trim(), description: [summary, ...paragraphs].filter(Boolean).join('\n\n') })
  }
  return quiz
}
