import assert from 'node:assert/strict'
import test from 'node:test'
import { contentMarkdown, inspectImportRows, readContentMarkdown } from '../lib/contentImportPreflight'
import { readEditorialExport, updateEditorialSlot } from '../lib/importedEditorial'
import { readImportedQuizPreview } from '../lib/importedQuizPreview'
import { importDraftRow, readImportDrafts, saveImportDraft } from '../lib/localImportDrafts'
import { escapePreviewText, insertIllustration, storyPreviewHtml } from '../lib/editorialPreview'
import { hasCreative, sanitizeAdPatch } from '../lib/adsAdmin'
import { AD_SLOTS } from '../lib/adsSlots'
import { dayFormat, queueItemTime, queueState, type QueueItem } from '../lib/publishQueue'

const brief = `<!-- brief:sample-story -->
# A small editorial sample

| 分类 | Daily |
| 格式 | BRIEF · 前台 /briefs |

## TITLE

A small editorial sample

## EXCERPT

<!-- Note for editors -->

A short summary.

## BODY_HTML

<p>Opening paragraph.</p>
<p>Closing paragraph.</p>

## TITLE_ZH

标题

## BODY_ZH_HTML

<p>中文正文。</p>

## SEO_TITLE

Search title

<!-- /brief -->
`

const quiz = `<!-- quiz: regression-sample -->
# Review title

TITLE: Pick a morning routine
HOOK: Find your pace.

## 结果 1/1 · The early bird
> SUMMARY   You enjoy a quiet start.
CORE: You plan before the day gets busy.

## 题目
**Q1** \`Morning\`
What do you do first?
- **A.** Open a book. \`i2 bold\` · \`a+2\`
- **B.** Make some tea. \`i1\` · \`b+2\`
`

const item: QueueItem = { id: 'queue-item', type: 'quizzes', title: 'Focus', status: 'scheduled', scheduled_at: '2026-12-08T08:00:00Z', published_at: null }

test('Markdown template preserves title punctuation and a body heading', () => {
  const source = contentMarkdown('Learn "C#"', 'Briefs', '# Lesson 1\n\nFirst paragraph.')
  assert.deepEqual(readContentMarkdown('\uFEFF' + source.replaceAll('\n', '\r\n'))[1], ['Learn "C#"', 'Briefs', '# Lesson 1\n\nFirst paragraph.'])
})

test('plain Markdown keeps a literal trailing # in the title', () => {
  assert.equal(readContentMarkdown('# Learn C#\n\nA lesson.', 'articles')[1][0], 'Learn C#')
  assert.equal(readContentMarkdown('# A lesson ###\n\nBody.', 'articles')[1][0], 'A lesson')
})

test('recognized type takes priority over the fallback for old Brief, Story and Quiz exports', () => {
  const cases = [
    [brief, 'articles', 'A small editorial sample'],
    [brief.replace('BRIEF · 前台 /briefs', 'STORY · 前台 /stories'), 'stories', 'A small editorial sample'],
    [quiz, 'quizzes', 'Pick a morning routine'],
  ]
  for (const [source, type, title] of cases) {
    const row = inspectImportRows(readContentMarkdown(source, 'stories'), [])[0]
    assert.equal(row.type, type)
    assert.equal(row.title, title)
    assert.deepEqual(row.errors, [])
  }
})

test('unknown type, empty file and multiple exports show actionable errors', () => {
  assert.throws(() => readContentMarkdown('# A title\n\nBody'), /选择/)
  assert.throws(() => readContentMarkdown(' \n '), /空的/)
  assert.throws(() => readContentMarkdown(brief + brief), /多篇/)
})

test('table import flags missing fields and duplicate titles without conflating types', () => {
  const rows = inspectImportRows([
    ['标题', '类型', '正文'],
    [' Ｆｏｃｕｓ  ', 'Quiz', 'Example text'],
    ['Focus', 'Briefs', 'Different item'],
    ['Focus', 'Quizzes', 'Another revision'],
    ['', 'Stories', ''],
  ], [item])
  assert.equal(rows[0].warnings.length, 1)
  assert.deepEqual(rows[1].warnings, [])
  assert.equal(rows[2].warnings.length, 2)
  assert.equal(rows[3].errors.length, 2)
  assert.throws(() => inspectImportRows([['标题', '正文']], []), /表头/)
})

test('editing English slots preserves Chinese fields, SEO, identity and closing marker', () => {
  const updated = updateEditorialSlot(updateEditorialSlot(brief, 'EXCERPT', 'New summary.'), 'BODY_HTML', '<p>First.</p><img src="https://example.com/image.webp"><p>Second.</p>')
  const parsed = readEditorialExport(updated)!
  assert.equal(parsed.excerpt, 'New summary.')
  assert.equal(parsed.slots.get('BODY_ZH_HTML'), '<p>中文正文。</p>')
  assert.equal(parsed.slots.get('SEO_TITLE'), 'Search title')
  assert.match(parsed.body, /First.*img.*Second/)
  assert.match(updated, /^<!-- brief:sample-story -->/)
  assert.match(updated, /<!-- \/brief -->/)
})

test('a field name in a fenced example stays in the body through editing', () => {
  const body = 'Opening.\n\n```md\n## EXCERPT\nThis is an example.\n```\n\nClosing.'
  const withExample = updateEditorialSlot(brief, 'BODY_HTML', body)
  assert.equal(readEditorialExport(withExample)?.body, body)
  const edited = updateEditorialSlot(withExample, 'EXCERPT', 'Updated summary.')
  assert.equal(readEditorialExport(edited)?.body, body)
  assert.equal(readEditorialExport(edited)?.excerpt, 'Updated summary.')
})

test('Quiz preview separates public options from scoring annotations', () => {
  const preview = readImportedQuizPreview(quiz)
  assert.equal(preview.questions.length, 1)
  assert.deepEqual(preview.questions[0].options, ['Open a book.', 'Make some tea.'])
  assert.equal(preview.results[0].title, 'The early bird')
  assert.match(preview.results[0].description, /You plan before/)
})

test('local draft saves, updates the same ID and remains a draft', () => {
  const memory = new Map<string, string>()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
  } })
  try {
    saveImportDraft({ id: 'local-test', title: 'Original', body: brief, type: 'articles' })
    const [stored] = readImportDrafts()
    saveImportDraft({ ...stored, title: 'Revised' })
    assert.equal(readImportDrafts().length, 1)
    assert.equal(readImportDrafts()[0].body, brief)
    assert.equal(importDraftRow(readImportDrafts()[0]).status, 'draft')
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})

test('inline WebP appears in the intended paragraph and plain text is escaped', () => {
  const text = insertIllustration('First paragraph.\n\nSecond paragraph.', 3, 'https://example.com/photo.webp', 'Cover [art]')
  assert.equal(storyPreviewHtml(text), '<p>First paragraph.</p><figure><img src="https://example.com/photo.webp" alt="Cover art"></figure><p>Second paragraph.</p>')
  assert.equal(escapePreviewText('<tag> & "quote"'), '&lt;tag&gt; &amp; &quot;quote&quot;')
})

test('scheduled items transition at the deadline and reject invalid dates', () => {
  const time = Date.parse(item.scheduled_at!)
  assert.equal(queueState(item, time - 1), 'scheduled')
  assert.equal(queueState(item, time), 'due')
  assert.equal(queueState({ ...item, publish_error: 'offline' }, time), 'failed')
  assert.equal(queueState({ ...item, scheduled_at: 'invalid' }, time), 'failed')
  assert.equal(dayFormat.format(new Date('2026-12-08T16:00:00Z')), '2026-12-09')
})

test('published dates take priority over old scheduling fields', () => {
  const published = { ...item, status: 'published' as const, published_at: '2026-12-12T00:00:00+08:00' }
  assert.equal(queueItemTime(published), '2026-12-11T16:00:00.000Z')
  assert.equal(queueItemTime({ ...item, status: 'draft' }), null)
  assert.equal(queueItemTime({ ...item, scheduled_at: 'invalid' }), null)
})

test('ad slots have unique IDs and image creatives require a destination', () => {
  assert.equal(new Set(AD_SLOTS.map(slot => slot.id)).size, AD_SLOTS.length)
  assert.equal(hasCreative({ image_url: 'https://example.com/banner.webp' }), false)
  assert.equal(hasCreative({ image_url: 'https://example.com/banner.webp', link: '/quizzes' }), true)
  assert.equal(hasCreative({ ad_code: '<p>Sample placement</p>' }), true)
})

test('ad settings normalize dates, weights and duplicate categories', () => {
  const { patch, warnings } = sanitizeAdPatch({
    title: '  Local example  ', active: false, weight: 101, start_at: '2026-12-08T09:30:00+08:00',
    end_at: 'invalid', categories: ['Daily', ' Daily ', ''],
  })
  assert.equal(patch.title, 'Local example')
  assert.equal(patch.active, false)
  assert.equal(patch.weight, 100)
  assert.equal(patch.start_at, '2026-12-08T01:30:00.000Z')
  assert.equal(patch.end_at, undefined)
  assert.deepEqual(patch.categories, ['Daily'])
  assert.equal(warnings.length, 1)
})
