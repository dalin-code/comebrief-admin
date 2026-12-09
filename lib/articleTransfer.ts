import sanitizeHtml from 'sanitize-html'
import { readEditorialExport } from './importedEditorial'
import { countWords, htmlToPlainText, plainTextToHtml } from './storyPrompt'

const slots = {
  TITLE: 'title',
  EXCERPT: 'excerpt',
  BODY_HTML: 'content_html',
  TITLE_ZH: 'title_zh',
  EXCERPT_ZH: 'excerpt_zh',
  BODY_ZH_HTML: 'content_zh_html',
  SEO_TITLE: 'seo_title',
  SEO_DESCRIPTION: 'seo_description',
  TLDR: 'ai_tldr_summary',
} as const

type Article = Partial<Record<(typeof slots)[keyof typeof slots], string | null>> & {
  id: string
  format?: string | null
  content_md?: string | null
  content?: string | null
}

export function articleExportBody(row: Article) {
  return [
    `<!-- brief:${row.id} -->`,
    `| 格式 | ${row.format === 'standalone' ? 'STORY' : 'BRIEF'} |`,
    ...Object.entries(slots).map(([slot, field]) => {
      const value = row[field] || (slot === 'BODY_HTML' ? row.content_md || row.content || '' : '')
      return `## ${slot}\n\n${value}`
    }),
    '<!-- /brief -->',
  ].join('\n\n')
}

function cleanBody(value: string) {
  if (!value) return ''
  const html = /<[a-z][^>]*>/i.test(value) ? value : plainTextToHtml(value)
  return sanitizeHtml(html, {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, 'img', 'figure', 'figcaption', 'details', 'summary', 'del'],
    allowedAttributes: {
      a: ['href', 'title', 'rel'],
      img: ['src', 'alt', 'title', 'width', 'height'],
      ol: ['start'],
      td: ['rowspan', 'colspan'],
      th: ['rowspan', 'colspan', 'scope'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowProtocolRelative: false,
  }).trim()
}

export function articleRevisionPatch(row: Article, title: string, body: string) {
  const editorial = readEditorialExport(body)
  if (!editorial || !body.startsWith(`<!-- brief:${row.id} -->`)) {
    throw new Error('请保留下载稿件中的原文编号和正文分段。')
  }

  const patch: Record<string, string | number | null> = {}
  for (const [slot, column] of Object.entries(slots)) {
    if (!editorial.slots.has(slot)) continue
    const original = row[column] || (slot === 'BODY_HTML' ? row.content_md || row.content || '' : '')
    const value = slot === 'TITLE' && title !== row.title ? title : editorial.slots.get(slot)!.trim()
    if (value === original.trim()) continue
    if (column === 'title' && (!value || value.length > 500)) throw new Error('标题须为 1 至 500 个字符。')
    const isBody = column === 'content_html' || column === 'content_zh_html'
    const next = isBody ? cleanBody(value) : value
    if (isBody && original.trim() && !next) throw new Error('正文为空，请通过编辑器确认是否需要清空。')
    patch[column] = next || null
    if (column === 'content_html') {
      const words = countWords(htmlToPlainText(next))
      patch.word_count = words
      patch.read_minutes = Math.max(1, Math.ceil(words / 220))
    }
    if (column.endsWith('_zh') || column === 'content_zh_html') patch.zh_updated_at = new Date().toISOString()
  }
  return patch
}
