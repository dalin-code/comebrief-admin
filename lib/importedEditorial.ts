const slotNames = new Set([
  'TITLE', 'EXCERPT', 'BODY_HTML', 'TITLE_ZH', 'EXCERPT_ZH', 'BODY_ZH_HTML',
  'SEO_TITLE', 'SEO_DESCRIPTION', 'TLDR',
])

export function readEditorialExport(source: string) {
  const anchor = /^<!--[ \t]*brief:[a-z0-9_-]+[ \t]*-->[ \t]*$/im
  if (!anchor.test(source)) return null
  const metadata = source.split(/^##[ \t]+TITLE[ \t]*$/m, 1)[0]
  const format = metadata.match(/^\|[ \t]*(?:格式|format)[ \t]*\|[ \t]*(STORY|BRIEF)\b/im)?.[1]?.toUpperCase()
  const category = metadata.match(/^\|[ \t]*(?:分类|category)[ \t]*\|[ \t]*([^|]+)\|/im)?.[1]?.trim()
  const { headings, end } = editorialSlotBoundaries(source)
  const slots = new Map(headings.map(({ name, start }, index) => [
    name,
    source.slice(start, headings[index + 1]?.index ?? end)
      .trim().replace(/^<!--[\s\S]*?-->[ \t]*(?:\r?\n|$)/, '').trim(),
  ]))
  return {
    type: format === 'STORY' ? 'stories' as const : 'articles' as const,
    category,
    slots,
    title: slots.get('TITLE') || metadata.match(/^#[ \t]+(.+)$/m)?.[1]?.trim(),
    excerpt: slots.get('EXCERPT'),
    body: slots.get('BODY_HTML') || slots.get('BODY_ZH_HTML') || '',
  }
}

function editorialSlotBoundaries(source: string) {
  const headings: { name: string; index: number; start: number }[] = []
  let end = source.length
  let fence = ''
  let offset = 0
  for (const line of source.split('\n')) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = ''
    } else if (marker) {
      fence = marker[1]
    } else {
      if (/^<!--[ \t]*\/brief[ \t]*-->[ \t]*\r?$/.test(line)) {
        end = offset
        break
      }
      const name = line.match(/^##[ \t]+([A-Z_]+)[ \t]*\r?$/)?.[1]
      if (name && slotNames.has(name)) headings.push({ name, index: offset, start: offset + line.length })
    }
    offset += line.length + 1
  }
  return { headings, end }
}

export function updateEditorialSlot(source: string, key: string, value: string) {
  if (!slotNames.has(key)) return source
  const { headings, end } = editorialSlotBoundaries(source)
  const index = headings.findIndex(heading => heading.name === key)
  if (index < 0) {
    if (!value.trim()) return source
    return source.slice(0, end).trimEnd() + `\n\n## ${key}\n\n${value.trim()}\n\n` + source.slice(end)
  }

  const heading = headings[index]
  const start = heading.start
  const stop = headings[index + 1]?.index ?? end
  const intro = source.slice(start, stop).match(/^\s*<!--[\s\S]*?-->/)?.[0].trim()
  return source.slice(0, start) + '\n\n' + (intro ? intro + '\n\n' : '') + value.trim() + '\n\n' + source.slice(stop)
}
