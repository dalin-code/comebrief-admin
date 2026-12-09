import { readEditorialExport } from './importedEditorial'
import { readImportedQuizPreview } from './importedQuizPreview'
import { contentTypes, type ContentType, type QueueItem } from './publishQueue'

const typeAliases = new Map<string, ContentType>([
  ['brief', 'articles'], ['article', 'articles'], ['briefs', 'articles'], ['articles', 'articles'], ['简报', 'articles'],
  ['quiz', 'quizzes'], ['quizzes', 'quizzes'], ['测验', 'quizzes'],
  ['story', 'stories'], ['stories', 'stories'], ['故事', 'stories'],
])

function titleKey(type: ContentType, title: string) {
  return `${type}:${title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()}`
}

export type ImportCheck = {
  row: number
  title: string
  type?: ContentType
  body: string
  errors: string[]
  warnings: string[]
  source?: { id: string; version: string }
}

export function inspectImportRows(table: unknown[][], existing: QueueItem[]): ImportCheck[] {
  const header = (table[0] || []).map(value => String(value ?? '').replace(/^\uFEFF/, '').trim().toLowerCase())
  const title = header.findIndex(value => ['title', '标题'].includes(value))
  const type = header.findIndex(value => ['type', '类型'].includes(value))
  const content = header.findIndex(value => ['content', '正文', '内容'].includes(value))
  const sourceId = header.indexOf('source-id')
  const sourceVersion = header.indexOf('source-version')
  if ([title, type, content].includes(-1)) throw new Error('表头须有 title（标题）、type（类型）和 content（正文）。')
  const known = new Set(existing.map(item => titleKey(item.type, item.title)))
  const seen = new Set<string>()
  const sources = new Set<string>()
  return table.slice(1).flatMap((row, index) => {
    if (row.every(cell => String(cell ?? '').trim() === '')) return []
    const name = String(row[title] ?? '').trim()
    const kind = typeAliases.get(String(row[type] ?? '').trim().toLowerCase())
    const errors: string[] = []
    const warnings: string[] = []
    if (!name) errors.push('缺少标题')
    if (!kind) errors.push(`内容类型须为 ${Object.values(contentTypes).map(value => value.label).join('、')}`)
    const body = String(row[content] ?? '')
    if (!body.trim()) errors.push('缺少正文')
    if (name && kind) {
      const key = titleKey(kind, name)
      if (known.has(key)) warnings.push('内容库已有同类型、同标题的内容')
      if (seen.has(key)) warnings.push('同一工作表有重复标题')
      seen.add(key)
    }
    const id = String(row[sourceId] ?? '').trim()
    const version = String(row[sourceVersion] ?? '').trim()
    const source = kind === 'articles' && id && version ? { id, version } : undefined
    if ((id || version) && (!source || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) || !Number.isFinite(Date.parse(version)))) {
      errors.push('原稿识别信息不完整，请重新下载原稿。')
    }
    if (source) {
      if (sources.has(source.id)) errors.push('同一篇原稿在本批出现多次，请保留一个版本。')
      sources.add(source.id)
    }
    return [{ row: index + 2, title: name, type: kind, body, errors, warnings, source }]
  })
}

export function contentMarkdown(title: string, type: string, body: string, source?: ImportCheck['source']) {
  const origin = source ? `\nsource-id: ${source.id}\nsource-version: ${source.version}` : ''
  return `---\ntitle: ${JSON.stringify(title)}\ntype: ${type}${origin}\n---\n\n${body.trim()}\n`
}

export function readContentBundle(source: string): unknown[][] {
  const bundle = JSON.parse(source.replace(/^\uFEFF/, ''))
  if (bundle?.format !== 'comebrief-content-v1' || !Array.isArray(bundle.items) || bundle.items.length > 500) {
    throw new Error('请上传 Sass 内容库导出的 JSON 内容包，每包最多 500 条。')
  }
  return [['title', 'type', 'content', 'source-id', 'source-version'], ...bundle.items.map((item: unknown) => {
    if (typeof item !== 'object' || item === null || !('title' in item) || !('type' in item) || !('body' in item)
      || typeof item.title !== 'string' || typeof item.type !== 'string' || typeof item.body !== 'string') {
      throw new Error('内容包中的稿件须包含 title、type 和 body 三项。')
    }
    const source = 'source' in item && item.source && typeof item.source === 'object' ? item.source : null
    return [item.title, item.type, item.body, source && 'id' in source ? source.id : '', source && 'version' in source ? source.version : '']
  })]
}

export function readContentMarkdown(source: string, fallbackType?: ContentType): unknown[][] {
  const file = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trimStart()
  if (!file.trim()) throw new Error('Markdown 文件是空的，请选择有正文的稿件。')
  const frontMatter = file.match(/^---[ \t]*\n([\s\S]*?)^---[ \t]*(?:\n|$)/m)
  const hasHeader = frontMatter?.index === 0 && /^[a-z][\w-]*:/im.test(frontMatter[1])
  const header = hasHeader ? frontMatter[1] : ''
  let body = hasHeader ? file.slice(frontMatter[0].length).trim() : file.trim()
  const value = (name: string) => {
    const raw = header.match(new RegExp(`^${name}:[ \\t]*(.*)$`, 'im'))?.[1]?.trim() ?? ''
    if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1).replace(/''/g, "'")
    if (!raw.startsWith('"')) return raw
    try {
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed === 'string') return parsed
    } catch {
      throw new Error(`${name} 的引号格式有误，请参考模板。`)
    }
    return raw
  }
  const leadingTitle = body.match(/^#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*(?:\n|$)/)
  const quizNote = /<!--\s*quiz\s*:[^\n]+-->/i.test(body)
  const quizTitle = quizNote ? body.match(/^TITLE:[ \t]*(\S.*)$/im)?.[1]?.trim() : undefined
  const editorial = readEditorialExport(body)
  if (editorial && (body.match(/^<!--[ \t]*brief:[a-z0-9_-]+[ \t]*-->[ \t]*$/gim) || []).length > 1) {
    throw new Error('这份文件包含多篇文章。请从导出目录选择单篇 .md 文件。')
  }
  const headerTitle = value('title')
  const title = headerTitle || editorial?.title || quizTitle || leadingTitle?.[1]?.trim() || ''
  const explicitType = value('type')
  const structuredQuiz = !explicitType && !quizNote && readImportedQuizPreview(body).questions.length > 0
  const chapterCount = (body.match(/^#{1,3}[ \t]+(?:chapter[ \t]+\d+|第[一二三四五六七八九十百零〇\d]+章)/gim) || []).length
  const detectedType = editorial?.type || (quizNote || structuredQuiz ? 'quizzes' : chapterCount >= 2 ? 'stories' : '')
  const type = explicitType || detectedType || fallbackType || ''
  if (!type) throw new Error('这份 Markdown 未注明内容类型。请在预检窗口选择 Briefs、Quizzes 或 Stories。')
  if (editorial && !editorial.body) throw new Error('没有找到可预览的正文，请检查 BODY_HTML 或 BODY_ZH_HTML。')
  if (leadingTitle && !headerTitle) body = body.slice(leadingTitle[0].length).trim()
  const id = value('source-id')
  const version = value('source-version')
  return id || version
    ? [['title', 'type', 'content', 'source-id', 'source-version'], [title, type, body, id, version]]
    : [['title', 'type', 'content'], [title, type, body]]
}
