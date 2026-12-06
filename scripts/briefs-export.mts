#!/usr/bin/env node
/**
 * Briefs 全量导出（按分类分卷 · 供人工 / AI 扩写后再回灌）
 *
 * 背景
 *   后台「BRIEFS 简报」就是 `articles` 表：`format = brief` 的短稿上前台
 *   `/briefs`（500–800 词），`format = standalone` 的长文上前台 `/stories`。
 *   两种格式共用同一个编辑器（/admin/trends/edit），所以这次一并导出、分开
 *   分卷 —— 要扩写的通常是 brief，但长文也常要补写，一次摊开省得再跑一遍。
 *
 * 这个脚本只做一件事：把库里能改的文案摊成 Markdown。
 *   **不写库、不改 schema、不碰任何字段** —— 只 select + 写 `exports/`。
 *
 * 产物（`exports/briefs-export-<stamp>/`）
 *   README.md                     改稿规则 / 回传方式 / 可直接投喂 AI 的提示词
 *   _index.md                     分类总表 + 数据体检 + 多话题清单
 *   briefs/<分类>/<seq>-<slug>.md 一稿一文件（回灌的最小编辑单元）
 *   briefs/_by-category/<seq>-<分类>.md
 *                                 同一批 brief 按类合并（整类投喂 AI / 通读时用）
 *   stories/...                   同上，`format = standalone` 的长文
 *   snapshot-<stamp>.json         全量快照（回灌基线，也是「原文」备份）
 *   manifest.json                 机器可读索引（id → 文件路径 / 分类 / 词数）
 *
 * 为什么回灌锚点是 `<!-- brief:<id> -->` 而不是标题或 slug
 *   标题、slug 都可能被作者顺手改掉，id 不会。回灌按 id 找行；找不到 id 的段
 *   会被跳过并报出来，不会静默写错人。slug 只用来命名文件，改文件名不影响回灌。
 *
 * 为什么正文给的是 HTML（不是 Markdown）
 *   前台渲染的就是 `content_html`。导出成 Markdown 再转回去，`<img>` / `<code>`
 *   / 嵌套列表必然有损耗 —— 那样「没改过」的文件回灌也会被当成改动。所以正文
 *   原样导出；导入时如果整段完全没有 HTML 标签，才当 Markdown 兜底转换
 *   （见 scripts/briefs-import.mts）。
 *
 * 用法
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON \
 *        --import ./scripts/_ts-resolve.mts scripts/briefs-export.mts
 *
 *   --out-dir=exports        输出根目录（默认 exports）
 *   --stamp=2026-12-03       覆盖日期戳（同一天重跑会覆盖同目录）
 *   --format=brief           只导短稿：all（默认）/ brief / standalone
 *   --status=published       只导某几个状态（逗号分隔；默认全导）
 *   --category=Romance       只导某几个分类（逗号分隔；按主分类 + 次分类匹配）
 *   --slug=a,b               只导这几篇（按 slug 或 id 匹配，便于单篇返工）
 *   --no-per-article         只生成按类合集，不写一稿一文件
 */
import { createClient } from '@supabase/supabase-js'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { articleCategoryList, FALLBACK_CATEGORY, normalizeCategoryName } from '../lib/categoryNames.ts'
import { DEFAULT_SITE_URL, normalizeSiteUrl } from '../lib/siteUrl.ts'
import { htmlToPlainText, slugify } from '../lib/storyPrompt.ts'

/* ============================================================
 * 0. 环境与参数
 * ============================================================ */

if (existsSync('.env.local')) {
  for (const line of readFileSync('.env.local', 'utf8').split('\n')) {
    const s = line.trim()
    if (!s || s.startsWith('#')) continue
    const i = s.indexOf('=')
    if (i <= 0) continue
    const k = s.slice(0, i).trim()
    if (!process.env[k]) process.env[k] = s.slice(i + 1).trim().replace(/^["']|["']$/g, '')
  }
}

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || ''
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || ''

if (!URL || !KEY) {
  console.error('缺少 NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY')
  process.exit(1)
}

const db = createClient(URL, KEY, { auth: { persistSession: false } })

/**
 * BRIEF 的英文字数区间。改这里就等于改「前台 /briefs 收多长的稿」——
 * 后台编辑器、scripts/briefs-import.mts 用的是同一组数字（2026-12 起 500–800）。
 */
const BRIEF_MIN_WORDS = 500
const BRIEF_MAX_WORDS = 800

const argv = process.argv.slice(2)
const value = (name: string, fallback = '') => {
  const hit = argv.find((a) => a.startsWith(`${name}=`))
  return hit ? hit.slice(name.length + 1) : fallback
}
const has = (name: string) => argv.includes(name)
const list = (name: string) =>
  value(name, '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

const STAMP = value('--stamp', new Date().toISOString().slice(0, 10))
const OUT_ROOT = value('--out-dir', 'exports')
const OUT_DIR = join(OUT_ROOT, `briefs-export-${STAMP}`)
const FORMAT_FILTER = (value('--format', 'all') || 'all').toLowerCase()
const STATUS_FILTER = list('--status')
const CATEGORY_FILTER = list('--category')
const SLUG_FILTER = list('--slug')
const PER_ARTICLE = !has('--no-per-article')
const SITE = normalizeSiteUrl(process.env.NEXT_PUBLIC_SITE_URL) || DEFAULT_SITE_URL

/* ============================================================
 * 1. 槽位与通用小工具
 * ============================================================ */

/**
 * 可编辑槽位 = 导出文件里的 9 个 `## NAME` 段，顺序就是文件里的顺序。
 * 改这里要同步改 scripts/briefs-import.mts 的 SLOT_COLUMNS。
 */
const SLOTS = [
  ['TITLE', 'title', '标题：前台卡片、详情页 H1、<title> 都用它'],
  ['EXCERPT', 'excerpt', '摘要：卡片与分享描述；留空则前台自动截正文'],
  ['BODY_HTML', 'content_html', '英文正文（前台真正渲染的那份），HTML 片段'],
  ['TITLE_ZH', 'title_zh', '中文原稿标题 —— 只存档，前台不读'],
  ['EXCERPT_ZH', 'excerpt_zh', '中文原稿摘要 —— 只存档'],
  ['BODY_ZH_HTML', 'content_zh_html', '中文原稿正文 —— 只存档'],
  ['SEO_TITLE', 'seo_title', 'SEO 标题；留空则前台用「标题 | ComeBrief」'],
  ['SEO_DESCRIPTION', 'seo_description', 'SEO 描述；留空则前台用摘要'],
  ['TLDR', 'ai_tldr_summary', 'AI TL;DR：GEO / 摘要区那句话'],
] as const

type Row = Record<string, any>

/** 与编辑器同一口径：先去标签，再按空白切词。 */
function countEnglishWords(html: unknown) {
  const text = htmlToPlainText(String(html || ''))
  return text ? text.split(/\s+/).filter(Boolean).length : 0
}

/** 列表页顺序：新稿在前（与后台 /admin/trends 的 created_at desc 对齐）。 */
function sortKey(row: Row) {
  return String(row.published_at || row.scheduled_at || row.created_at || row.updated_at || '')
}

function fmtDate(raw: unknown) {
  const text = String(raw || '').trim()
  if (!text) return ''
  const d = new Date(text)
  if (Number.isNaN(d.getTime())) return text
  return d.toISOString().slice(0, 10)
}

function oneLine(raw: unknown) {
  return String(raw ?? '').replace(/\s+/g, ' ').trim()
}

/** 表格单元格里不能出现 `|` 和换行，否则整张表都会错位。 */
function cell(raw: unknown) {
  const text = String(raw ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
  return text || '—'
}

function publicPath(row: Row) {
  return String(row.format) === 'standalone' ? `/stories/${row.slug}` : `/briefs/${row.slug}`
}


/* ============================================================
 * 2. 渲染：一篇文章 = 一个带锚点的块
 * ============================================================ */

function renderArticleBlock(row: Row, extraCategories: string[]) {
  const cats = articleCategoryList(row)
  const primary = cats[0] || FALLBACK_CATEGORY
  const secondary = extraCategories.filter((c) => c && c !== primary)
  const words = countEnglishWords(row.content_html)
  const zhWords = countEnglishWords(row.content_zh_html)
  const isBrief = String(row.format) !== 'standalone'
  const link = `${SITE}${publicPath(row)}`

  const meta: Array<[string, string]> = [
    ['slug', `\`${row.slug}\``],
    ['分类', secondary.length ? `${primary}（主）· 另见 ${secondary.join(' / ')}` : primary],
    [
      '格式',
      isBrief
        ? `BRIEF · 前台 /briefs · ${BRIEF_MIN_WORDS}–${BRIEF_MAX_WORDS} 词 · 当前 ${words} 词`
        : `STORY · 前台 /stories · 当前 ${words} 词`,
    ],
    [
      '状态',
      [
        row.status || '—',
        fmtDate(row.published_at) ? `发布 ${fmtDate(row.published_at)}` : '',
        fmtDate(row.scheduled_at) ? `排期 ${fmtDate(row.scheduled_at)}` : '',
        fmtDate(row.updated_at) ? `最后改 ${fmtDate(row.updated_at)}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    ],
    ['语言', `${row.language || '—'}${zhWords > 0 ? ` · 中文原稿 ${zhWords} 词` : ' · 无中文原稿'}`],
    ['封面', row.cover_url ? `有 · ${row.cover_url}` : '无'],
    ['作者', row.author_name ? `${row.author_name}${row.author_avatar ? '（有头像）' : ''}` : '—'],
    ['阅读 / 浏览', `${row.read_minutes || row.reading_time || 1} min · ${row.views_count ?? 0} 次`],
    ['前台链接', link],
  ]

  const head = [
    `<!-- brief:${row.id} -->`,
    `# ${oneLine(row.title) || '(未命名)'}`,
    '',
    '> 回灌锚点在第一行（HTML 注释 `brief:id`），**不要改**。H1 只用于阅读定位，改标题请改下面的 `## TITLE`。',
    '',
    '| 字段 | 值 |',
    '| --- | --- |',
    ...meta.map(([k, v]) => `| ${k} | ${cell(v)} |`),
  ]

  const body = SLOTS.map(([slot, column, hint]) => {
    const raw = row[column]
    const text = raw === null || raw === undefined ? '' : String(raw)
    return [`## ${slot}`, '', `<!-- ${hint} -->`, '', text.trim(), ''].join('\n')
  })

  return `${head.join('\n')}\n\n${body.join('\n')}<!-- /brief -->\n`
}

/** 分类合集：把同一类的块直接拼起来，回灌脚本照样按 id 找段。 */
function renderCategoryFile(opts: {
  title: string
  kind: 'brief' | 'story'
  blocks: string[]
  meta: { count: number; words: number }
}) {
  const kindLabel = opts.kind === 'brief' ? 'BRIEFS' : 'STORIES'
  const header = [
    `# ${opts.title} · ${kindLabel}`,
    '',
    `> 本卷 ${opts.meta.count} 篇 · 合计 ${opts.meta.words.toLocaleString('en-US')} 词 · 主分类：${opts.title}`,
    '> 由 `scripts/briefs-export.mts` 生成。改稿规则见 `../../README.md`；每个 `<!-- brief:<id> -->` 就是一篇，可整卷改完一次性回灌。',
  ].join('\n')

  return `${header}\n\n---\n\n${opts.blocks.join('\n---\n\n')}`
}

/* ============================================================
 * 3. 读库 + 筛选 + 分组
 * ============================================================ */

function buildCategoryOrder(tableRows: Row[], articles: Row[]) {
  const known = tableRows.map((r) => normalizeCategoryName(r.name)).filter(Boolean)
  const extra = [...new Set(articles.map((r) => articleCategoryList(r)[0] || FALLBACK_CATEGORY))]
    .filter((name) => !known.some((k) => k.toLowerCase() === name.toLowerCase()))
    .sort((a, b) => a.localeCompare(b))
  return { known, extra, all: [...known, ...extra] }
}

const { data: articleRows, error: articleError } = await db
  .from('articles')
  .select('*')
  .order('created_at', { ascending: true })

if (articleError) {
  console.error('读取 articles 失败：', articleError.message)
  process.exit(1)
}

const { data: categoryRows, error: categoryError } = await db
  .from('categories')
  .select('name,created_at')
  .order('created_at', { ascending: true })

if (categoryError) {
  console.warn('读取 categories 失败（按文章出现的顺序分卷）：', categoryError.message)
}

const allRows = (articleRows || []) as Row[]
const categoryOrder = buildCategoryOrder((categoryRows || []) as Row[], allRows)

const wantedSlug = new Set(SLUG_FILTER.map((s) => s.toLowerCase()))
const rows = allRows.filter((row) => {
  if (FORMAT_FILTER === 'brief' && String(row.format) !== 'brief') return false
  if (FORMAT_FILTER === 'standalone' && String(row.format) !== 'standalone') return false
  if (STATUS_FILTER.length && !STATUS_FILTER.includes(String(row.status))) return false
  if (wantedSlug.size) {
    const slug = String(row.slug || '').toLowerCase()
    const id = String(row.id || '').toLowerCase()
    if (!wantedSlug.has(slug) && !wantedSlug.has(id)) return false
  }
  if (CATEGORY_FILTER.length) {
    const cats = articleCategoryList(row).map((c) => c.toLowerCase())
    if (!CATEGORY_FILTER.some((c) => cats.includes(c.toLowerCase()))) return false
  }
  return true
})

if (rows.length === 0) {
  console.error('没有命中任何文章，请检查 --format / --status / --category / --slug。')
  process.exit(1)
}

/** 分类 → 这一类的稿子。按「主分类」(categories[0]) 归卷，避免同一篇在两卷里打架。 */
const primaryOf = (row: Row) => articleCategoryList(row)[0] || FALLBACK_CATEGORY
const kindOf = (row: Row): 'brief' | 'story' => (String(row.format) === 'standalone' ? 'story' : 'brief')

const groups = new Map<string, Row[]>()
for (const row of rows) {
  const key = primaryOf(row).toLowerCase()
  const bucket = groups.get(key) || []
  bucket.push(row)
  groups.set(key, bucket)
}
for (const bucket of groups.values()) bucket.sort((a, b) => sortKey(b).localeCompare(sortKey(a)))

const orderedNames = categoryOrder.all.filter((name) => groups.has(name.toLowerCase()))
/** groups 里但不在 categories 表里的名字（例如历史遗留的 `AI`）追加到末尾。 */
for (const key of [...groups.keys()]) {
  if (!orderedNames.some((n) => n.toLowerCase() === key)) {
    orderedNames.push(primaryOf(groups.get(key)![0]))
  }
}

/* ============================================================
 * 4. 写盘：一稿一文件 + 按类合集 + 清单
 * ============================================================ */

/** 只允许覆盖自己生成的目录，避免 --out-dir 手滑清掉别的东西。 */
if (existsSync(OUT_DIR)) {
  const base = OUT_DIR.split('/').pop() || ''
  if (!base.startsWith('briefs-export-')) {
    console.error(`拒绝覆盖非导出目录：${OUT_DIR}`)
    process.exit(1)
  }
  rmSync(OUT_DIR, { recursive: true, force: true })
}
mkdirSync(OUT_DIR, { recursive: true })

function writeFile(relPath: string, content: string) {
  const full = join(OUT_DIR, relPath)
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, content.endsWith('\n') ? content : `${content}\n`, 'utf8')
  return relPath
}

const KIND_DIR = { brief: 'briefs', story: 'stories' } as const

type ManifestItem = {
  id: string
  slug: string
  title: string
  format: string
  status: string
  language: string
  primaryCategory: string
  categories: string[]
  words: number
  wordsZh: number
  articleFile: string | null
  categoryFile: string
}

const manifest: {
  stamp: string
  generatedAt: string
  site: string
  filters: Record<string, unknown>
  totals: Record<string, unknown>
  categories: Array<Record<string, any>>
  articles: ManifestItem[]
} = {
  stamp: STAMP,
  generatedAt: new Date().toISOString(),
  site: SITE,
  filters: {
    format: FORMAT_FILTER,
    status: STATUS_FILTER,
    category: CATEGORY_FILTER,
    slug: SLUG_FILTER,
  },
  totals: {},
  categories: [],
  articles: [],
}

for (const kind of ['brief', 'story'] as const) {
  const baseDir = KIND_DIR[kind]
  const dirNames = new Set<string>()
  let position = 0

  orderedNames.forEach((name) => {
    const bucket = (groups.get(name.toLowerCase()) || []).filter((row) => kindOf(row) === kind)
    if (bucket.length === 0) return
    position += 1

    const base = `${String(position).padStart(2, '0')}-${slugify(name) || 'category'}`
    let dirName = base
    let suffix = 2
    while (dirNames.has(dirName)) dirName = `${base}-${suffix++}`
    dirNames.add(dirName)

    const blocks: string[] = []
    const words = bucket.reduce((sum, row) => sum + countEnglishWords(row.content_html), 0)

    bucket.forEach((row, i) => {
      const block = renderArticleBlock(row, articleCategoryList(row).slice(1))
      blocks.push(block)

      const articleFile = PER_ARTICLE
        ? writeFile(`${baseDir}/${dirName}/${String(i + 1).padStart(2, '0')}-${row.slug}.md`, block)
        : null

      manifest.articles.push({
        id: String(row.id),
        slug: String(row.slug || ''),
        title: String(row.title || ''),
        format: String(row.format || ''),
        status: String(row.status || ''),
        language: String(row.language || ''),
        primaryCategory: name,
        categories: articleCategoryList(row),
        words: countEnglishWords(row.content_html),
        wordsZh: countEnglishWords(row.content_zh_html),
        articleFile,
        categoryFile: `${baseDir}/_by-category/${dirName}.md`,
      })
    })

    const mergedFile = writeFile(
      `${baseDir}/_by-category/${dirName}.md`,
      renderCategoryFile({ title: name, kind, blocks, meta: { count: bucket.length, words } })
    )

    manifest.categories.push({
      name,
      kind,
      count: bucket.length,
      words,
      published: bucket.filter((r) => r.status === 'published').length,
      scheduled: bucket.filter((r) => r.status === 'scheduled').length,
      draft: bucket.filter((r) => r.status !== 'published' && r.status !== 'scheduled').length,
      withZh: bucket.filter((r) => htmlToPlainText(String(r.content_zh_html || '')).trim()).length,
      dir: `${baseDir}/${dirName}`,
      mergedFile,
    })
  })
}

/* ============================================================
 * 5. 统计 / 数据体检 / 索引
 * ============================================================ */

const wordsOf = (row: Row) => countEnglishWords(row.content_html)
const statusOf = (row: Row) => String(row.status || 'unknown')
const briefRows = rows.filter((r) => kindOf(r) === 'brief')
const storyRows = rows.filter((r) => kindOf(r) === 'story')
const totalWords = rows.reduce((sum, r) => sum + wordsOf(r), 0)

const tally = (items: Row[], pick: (row: Row) => string) => {
  const out: Record<string, number> = {}
  for (const item of items) out[pick(item)] = (out[pick(item)] || 0) + 1
  return out
}

/** 前台 /briefs 只收 500–800 词；越界的已发布稿要么补写 / 删减，要么转 standalone。 */
const briefOutOfRange = briefRows.filter((row) => {
  const s = statusOf(row)
  if (s !== 'published' && s !== 'scheduled') return false
  const w = wordsOf(row)
  return w < BRIEF_MIN_WORDS || w > BRIEF_MAX_WORDS
})
const emptyBody = rows.filter((row) => !htmlToPlainText(String(row.content_html || '')).trim())
const zhOnly = emptyBody.filter((row) => htmlToPlainText(String(row.content_zh_html || '')).trim())
const emptyTitle = rows.filter((row) => !String(row.title || '').trim())
const noCover = rows.filter((row) => !String(row.cover_url || '').trim())
const multiCat = rows.filter((row) => articleCategoryList(row).length > 1)
const unknownCat = rows.filter(
  (row) => !categoryOrder.known.some((name) => name.toLowerCase() === primaryOf(row).toLowerCase())
)

manifest.totals = {
  articles: rows.length,
  briefs: briefRows.length,
  stories: storyRows.length,
  words: totalWords,
  byStatus: tally(rows, statusOf),
  byLanguage: tally(rows, (r) => String(r.language || 'unknown')),
  withZhOriginal: rows.filter((r) => htmlToPlainText(String(r.content_zh_html || '')).trim()).length,
  withoutCover: noCover.length,
}

function categoryTable(kind: 'brief' | 'story') {
  const items = manifest.categories.filter((c) => c.kind === kind)
  const label =
    kind === 'brief'
      ? `BRIEFS（前台 \`/briefs\` · ${BRIEF_MIN_WORDS}–${BRIEF_MAX_WORDS} 词）`
      : 'STORIES（前台 `/stories` · 长文）'
  const lines = [
    `### ${label} · \`${KIND_DIR[kind]}/\``,
    '',
    '| # | 分类 | 篇数 | 已发布 | 定时 | 草稿 | 有中文稿 | 词数 | 合集 | 单篇目录 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ]
  items.forEach((c, i) => {
    lines.push(
      `| ${i + 1} | ${cell(c.name)} | ${c.count} | ${c.published} | ${c.scheduled} | ${c.draft} | ${c.withZh} | ` +
        `${Number(c.words).toLocaleString('en-US')} | [${cell(c.name)}.md](${c.mergedFile}) | \`${c.dir}/\` |`
    )
  })
  const sum = (key: string) => items.reduce((n, c) => n + Number(c[key] || 0), 0)
  lines.push(
    `| — | **合计** | **${sum('count')}** | ${sum('published')} | ${sum('scheduled')} | ${sum('draft')} | ` +
      `${sum('withZh')} | **${sum('words').toLocaleString('en-US')}** | — | — |`
  )
  return lines.join('\n')
}

const statusPairs = Object.entries(tally(rows, statusOf))
  .map(([k, v]) => `${k} ${v}`)
  .join(' · ')
const languagePairs = Object.entries(tally(rows, (r) => String(r.language || 'unknown')))
  .map(([k, v]) => `${k} ${v}`)
  .join(' · ')

const healthLines: string[] = []
healthLines.push(
  `- 已发布 / 定时中的 **BRIEF 词数越界**（应在 ${BRIEF_MIN_WORDS}–${BRIEF_MAX_WORDS}）：**${briefOutOfRange.length} 篇**` +
    (briefOutOfRange.length
      ? `\n${briefOutOfRange
          .map((r) => `  - ${cell(r.title)} · ${wordsOf(r)} 词 · \`${r.slug}\``)
          .join('\n')}`
      : '')
)
healthLines.push(
  `- 英文正文为空：**${emptyBody.length} 篇**` +
    (emptyBody.length
      ? `（其中中文稿有内容：${zhOnly.length} 篇${zhOnly.length ? ` —— ${zhOnly.map((r) => `\`${r.slug}\``).join(' / ')}` : ''}）`
      : '')
)
healthLines.push(
  `- 标题为空：**${emptyTitle.length} 篇**${emptyTitle.length ? `（${emptyTitle.map((r) => `\`${r.slug}\``).join(' / ')}）` : ''}`
)
healthLines.push(`- 没有封面：**${noCover.length} 篇**（不影响扩写；发布前补图即可）`)
healthLines.push(
  `- 主分类不在 \`categories\` 表里：**${unknownCat.length} 篇**` +
    (unknownCat.length
      ? `（${unknownCat.map((r) => `${primaryOf(r)} → \`${r.slug}\``).join(' / ')}）`
      : '')
)
healthLines.push(`- 一稿多话题：**${multiCat.length} 篇**（归卷按主分类，其余话题在文件头「分类」一行注明）`)

const index = [
  `# Briefs 导出索引 · ${STAMP}`,
  '',
  `> 来源：Supabase \`articles\` · 站点 ${SITE}`,
  `> 本次导出 **${rows.length} 篇**（BRIEF ${briefRows.length} · STORY ${storyRows.length}）· 合计 **${totalWords.toLocaleString('en-US')} 词**`,
  '> 生成脚本 `scripts/briefs-export.mts` · 改稿规则与回传方式见 [README.md](README.md)',
  '',
  '## 一眼看懂',
  '',
  '| 项 | 值 |',
  '| --- | --- |',
  `| 导出时间 | ${manifest.generatedAt} |`,
  `| 筛选 | format=${FORMAT_FILTER}${STATUS_FILTER.length ? ` · status=${STATUS_FILTER.join(',')}` : ''}${CATEGORY_FILTER.length ? ` · category=${CATEGORY_FILTER.join(',')}` : ''}${SLUG_FILTER.length ? ` · slug=${SLUG_FILTER.join(',')}` : ''} |`,
  `| 篇数 | ${rows.length}（BRIEF ${briefRows.length} / STORY ${storyRows.length}） |`,
  `| 状态 | ${statusPairs} |`,
  `| 语言标记 | ${languagePairs} |`,
  `| 有中文原稿 | ${Number(manifest.totals.withZhOriginal)} 篇 |`,
  `| 总词数（英文正文） | ${totalWords.toLocaleString('en-US')} |`,
  `| 快照 | \`snapshot-${STAMP}.json\`（回灌基线，别删） |`,
  '| 机器索引 | `manifest.json` |',
  '',
  ...(briefRows.length ? ['## BRIEFS', '', categoryTable('brief'), ''] : []),
  ...(storyRows.length ? ['## STORIES', '', categoryTable('story'), ''] : []),
  '## 数据体检（导出时点）',
  '',
  ...healthLines,
  '',
  '## 多话题文章',
  '',
  ...(multiCat.length
    ? [
        '| 主分类 | 全部话题 | 标题 |',
        '| --- | --- | --- |',
        ...multiCat.map(
          (r) => `| ${cell(primaryOf(r))} | ${cell(articleCategoryList(r).join(' / '))} | ${cell(r.title)} |`
        ),
      ]
    : ['（无）']),
  '',
].join('\n')

writeFile('_index.md', index)

/* ============================================================
 * 6. README：改稿规则 / 回传方式 / AI 提示词
 * ============================================================ */

const readme = [
  '# Briefs 扩写包 · 使用说明',
  '',
  '> 生成时间 ' + manifest.generatedAt + ' · 来源 Supabase `articles` · 站点 ' + SITE,
  '> 生成脚本 `scripts/briefs-export.mts` · 回灌脚本 `scripts/briefs-import.mts`',
  '',
  '## 1. 包里有什么',
  '',
  '| 路径 | 用途 |',
  '| --- | --- |',
  '| `_index.md` | 分类总表：篇数 / 状态 / 词数 / 数据体检。先看这个。 |',
  '| `briefs/<分类>/<序号>-<slug>.md` | 一稿一文件，最小编辑单元。 |',
  '| `briefs/_by-category/<序号>-<分类>.md` | 同一分类的全部 brief 合集，适合整卷投喂 AI / 通读。 |',
  '| `stories/...` | 同上，`format = standalone` 的长文（前台 `/stories`）。 |',
  '| `snapshot-<日期>.json` | 全量快照：回灌基线，也是原文备份。**别删、别改**。 |',
  '| `manifest.json` | 机器可读索引：id → 文件 / 分类 / 词数。 |',
  '',
  '两种粒度随便用：可以只改单篇文件，也可以把整卷合集交给 AI 批量改。回灌脚本会把目录下所有 `.md` 里的文章块都扫一遍，按 id 认人；同一个 id 在两处都改了且内容不一致会报冲突，不会瞎猜。',
  '',
  '## 2. 一篇长什么样',
  '',
  '```markdown',
  '<!-- brief:6a1f...-uuid -->',
  '# The Airport Duet                     ← H1 只用于阅读定位，改了也不入库',
  '',
  '| 字段 | 值 |                          ← 元信息：只读，回灌不写这些列',
  '| --- | --- |',
  '| slug | ... |',
  '| 分类 | Romance（主）· 另见 Fantasy |',
  '| ... | ... |',
  '',
  '## TITLE                               ← 从这里开始是 9 个可编辑槽位',
  '',
  '<!-- 标题：前台卡片、详情页 H1、<title> 都用它 -->',
  '',
  'The Airport Duet',
  '',
  '## EXCERPT',
  '...',
  '## BODY_HTML',
  '...',
  '<!-- /brief -->                        ← 结束标记，别删',
  '```',
  '',
  '9 个槽位（顺序固定）：`TITLE` · `EXCERPT` · `BODY_HTML` · `TITLE_ZH` · `EXCERPT_ZH` · `BODY_ZH_HTML` · `SEO_TITLE` · `SEO_DESCRIPTION` · `TLDR`。',
  '',
  '每个槽位的正文从 `## 槽位名` 的下一行开始，到下一个 `## 槽位名`（文件末尾则是 `<!-- /brief -->`）为止。槽位上方那行 `<!-- 说明 -->` 注释可以留也可以删，回灌会忽略。',
  '',
  '## 3. 能改什么 / 不能改什么',
  '',
  '**可以改**：9 个槽位里的文字。',
  '',
  '**不要改**：',
  '- `<!-- brief:<id> -->` 锚点行 —— 回灌靠它认行，改了就找不到这篇；',
  '- 元信息表 —— slug / 分类 / 状态 / 词数只是展示，改了不会生效；',
  '- `## 槽位名` 本身 —— 改名等于这个槽位消失，回灌会跳过并报告；',
  '- `<!-- /brief -->` 结束标记。',
  '',
  '**可以改但没必要**：文件名、H1、目录里的顺序 —— 回灌按 id 找段，不按文件名。',
  '',
  '## 4. 正文 HTML 规则',
  '',
  '`BODY_HTML` 就是前台渲染的那段 HTML，请保持它是 HTML：',
  '',
  '- 一段一个 `<p>…</p>`；小标题用 `<h2>` / `<h3>` / `<h4>`，**不要用 Markdown 的 `##` 行**（会和槽位标题冲突）；',
  '- 允许：`p` `h2` `h3` `h4` `strong` `em` `ul` `ol` `li` `blockquote` `hr` `br` `img` `a` `code`；',
  '- 不要写 `<script>` `<style>` `<iframe>`，也不要写 `onclick=` 这类事件属性 —— 回灌会拒绝并报错；',
  '- 行内图片保留原来的 `<img src="…">`，不要换成 Markdown 的 `![]()`；',
  '- 空行、缩进随意；正文写成一行或多行都行。',
  '',
  '如果整段**完全没有 HTML 标签**（纯文本 / 纯 Markdown），回灌会当 Markdown 兜底转换（`##` → h3、空行分段），但粗体、列表、链接这类格式可能丢 —— 能保持 HTML 就保持 HTML。',
  '',
  '## 5. 扩写 BRIEF 的词数规则（重要）',
  '',
  `前台 \`/briefs\` 只收 **${BRIEF_MIN_WORDS}–${BRIEF_MAX_WORDS} 词**的 brief（后台编辑器是同一套护栏）。所以：`,
  '',
  '| 你的目标 | 怎么做 |',
  '| --- | --- |',
  `| 仍然发在 \`/briefs\` | \`BODY_HTML\` 控制在 ${BRIEF_MIN_WORDS}–${BRIEF_MAX_WORDS} 词 |`,
  `| 扩成完整长文 | 随便写；回灌时加 \`--reformat=auto\`，脚本把 \`format\` 自动改成 \`standalone\`（前台改到 \`/stories\`），并同步词数 / 阅读时长 |`,
  `| 已发布 / 定时稿被改到不足 ${BRIEF_MIN_WORDS} 词 | 默认拒绝写入；确实要短就加 \`--force-length\` |`,
  '| 草稿 | 不受词数限制 |',
  '',
  '词数口径与后台编辑器一致：去掉 HTML 标签后按空白切词（英文正文）。',
  '',
  '## 6. 中文槽位与 SEO 槽位',
  '',
  '- `TITLE_ZH` / `EXCERPT_ZH` / `BODY_ZH_HTML`：中文原稿存档，前台不读。扩写英文时不用动；顺手补了中文回灌也会保存（并更新 `zh_updated_at`）。',
  '- `SEO_TITLE` / `SEO_DESCRIPTION` / `TLDR`：留空时前台有回退（「标题 | ComeBrief」/ 摘要 / 正文）。不写不影响发布。',
  '',
  '## 7. 回传方式',
  '',
  '1. 整个 `briefs-export-<日期>/` 打包回传；或者只回改过的 `.md`（保持相对路径）；',
  '2. 不要改锚点、不要删 `<!-- /brief -->`；',
  '3. 单篇和合集都改了也没关系 —— 同一篇两处内容一致就合并，不一致会报「冲突」并列出两个文件；',
  '4. 想清空某个非正文字段（例如不要 SEO 描述了），把它留空即可，但回灌要加 `--allow-clear`，否则空槽位会被当成「没填」跳过；',
  '5. 如果某一篇在后台也被改过（晚于这次导出），回灌**不会**覆盖，会列在「库里另有 N 处晚于导出的改动」里 —— 重新导出一份再改即可。',
  '',
  '## 8. 回灌命令',
  '',
  '```bash',
  '# 1) 预演：只打印「哪篇、哪些列、词数怎么变」，不写库',
  'node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON \\',
  '     --import ./scripts/_ts-resolve.mts scripts/briefs-import.mts \\',
  '     --dir=exports/briefs-export-' + STAMP,
  '',
  '# 2) 确认无误后写库',
  'node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON \\',
  '     --import ./scripts/_ts-resolve.mts scripts/briefs-import.mts \\',
  '     --dir=exports/briefs-export-' + STAMP + ' --apply',
  '```',
  '',
  '常用参数：',
  '',
  '| 参数 | 作用 |',
  '| --- | --- |',
  '| `--dir=...` | 导出目录（默认自动取 `exports/` 下最新的 `briefs-export-*`） |',
  '| `--apply` | 真正写库（不加就是预演） |',
  '| `--only=slug或id,...` | 只回灌这几篇 |',
  `| \`--reformat=auto\` | BRIEF 超出 ${BRIEF_MAX_WORDS} 词时自动转 \`standalone\`（前台搬到 \`/stories\`，只升不降）；草稿超 ${BRIEF_MAX_WORDS} 词默认只警告 |`,
  `| \`--force-length\` | 强行保留 \`brief\` 格式（${BRIEF_MIN_WORDS}–${BRIEF_MAX_WORDS} 之外也写） |`,
  '| `--allow-clear` | 允许用空槽位清空 `EXCERPT` / `SEO_*` / `TLDR` 等字段 |',
  '| `--allow-shrink` | 允许正文大幅变短（低于原文 40% 时默认拒绝，防误删） |',
  '| `--allow-unsafe` | 允许写入带 `<script>` / `on*=` 的 HTML（不建议） |',
  '| `--no-revalidate` | 写库后不通知前台刷新（默认会 POST `/api/revalidate`） |',
  '',
  '命令在仓库根目录执行（脚本从 `.env.local` 读 Supabase 凭据）；`--dir=` 按当前目录解析。',
  '',
  '回灌只写这 9 个槽位对应的列（正文变更时顺带同步 `word_count` / `read_minutes` / `raw_data.word_count`）。**不会**改状态、发布时间、分类、封面、作者，也不会触发 Telegram 推送；前台是 ISR，60 秒内自己刷新。',
  '',
  '## 9. 直接投喂 AI 的提示词（按需改目标词数）',
  '',
  '```text',
  'You are a senior English editor for ComeBrief, a short-fiction and lifestyle site.',
  '',
  'I am giving you one or more article blocks. Each block looks like:',
  '  <!-- brief:<id> -->',
  '  # <title>',
  '  | 字段 | 值 |        (read-only metadata table)',
  '  ## TITLE / ## EXCERPT / ## BODY_HTML / ## TITLE_ZH / ## EXCERPT_ZH /',
  '  ## BODY_ZH_HTML / ## SEO_TITLE / ## SEO_DESCRIPTION / ## TLDR',
  '  <!-- /brief -->',
  '',
  'Rules you MUST follow:',
  '1. Keep the <!-- brief:<id> --> anchor and the <!-- /brief --> marker exactly as they are.',
  '2. Keep all nine "## SLOT" headings, in the same order. Do not add or rename slots.',
  '3. Only rewrite the text inside TITLE, EXCERPT and BODY_HTML (plus SEO_TITLE,',
  '   SEO_DESCRIPTION and TLDR if they are non-empty). Leave the ZH slots untouched.',
  '4. BODY_HTML must stay a valid HTML fragment. Allowed tags: p, h2, h3, h4, strong,',
  '   em, ul, ol, li, blockquote, hr, br, img, a, code. Never use Markdown syntax inside',
  '   BODY_HTML, and never start a line with "## ".',
  '5. Preserve every fact, name, number, place and cause-effect beat from the original',
  '   unless I explicitly ask you to change the story. Expand with sensory detail,',
  '   interiority and concrete action, not with abstractions.',
  '6. Tone: warm, specific, lightly wry. No "AI smell" (no "delve", "tapestry",',
  '   "in a world where"), and no moralizing summary at the end.',
  '7. Target length for BODY_HTML: <TARGET_WORDS> words (default 550-750).',
  '8. Output the complete block, metadata table included. No commentary before or after.',
  '```',
  '',
  `把 \`<TARGET_WORDS>\` 换成目标词数；只想改标题 / 摘要的话，把第 7 条删掉即可。要保住 \`/briefs\` 的位置就把目标词数设在 ${BRIEF_MIN_WORDS}–${BRIEF_MAX_WORDS} 之间。`,
  '',
].join('\n')

writeFile('README.md', readme)

/* ============================================================
 * 7. 快照 + 清单 + 收尾
 * ============================================================ */

const snapshot = {
  stamp: STAMP,
  generatedAt: manifest.generatedAt,
  table: 'articles',
  site: SITE,
  filters: manifest.filters,
  count: rows.length,
  rows,
}

writeFile(`snapshot-${STAMP}.json`, JSON.stringify(snapshot, null, 2))
writeFile('manifest.json', JSON.stringify(manifest, null, 2))

const articleFileCount = manifest.articles.filter((a) => a.articleFile).length

console.log('')
console.log(`✅ 导出完成：${OUT_DIR}`)
console.log(`   文章 ${rows.length} 篇（BRIEF ${briefRows.length} · STORY ${storyRows.length}）· ${totalWords.toLocaleString('en-US')} 词`)
console.log(`   分类 ${manifest.categories.length} 卷 · 单篇 ${articleFileCount} 个 · 合集 ${manifest.categories.length} 个`)
console.log(
  `   体检：BRIEF 词数越界 ${briefOutOfRange.length} · 正文为空 ${emptyBody.length} · 无封面 ${noCover.length} · 多话题 ${multiCat.length}`
)
console.log('   下一步：README.md 一起发给作者；改完用 scripts/briefs-import.mts 预演，再 --apply 写库。')
