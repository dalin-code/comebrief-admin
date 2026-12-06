#!/usr/bin/env node
/**
 * Briefs 回灌：把 exports/briefs-export-<stamp>/ 里改过的 Markdown 写回 `articles`
 *
 * 设计原则
 *   1. **只写 9 个文案列**（与 briefs-export.mts 的 SLOTS 一一对应）。状态、发布时间、
 *      分类、封面、作者、slug 一律不碰 —— 那些是运营字段，不该被一次「改稿」顺手改掉。
 *   2. **按 `<!-- brief:<id> -->` 认人**。标题、slug 都可能被作者改，id 不会。
 *   3. **只写真正改过的列**。文件和快照一致 = 没改 = 不发 SQL；这样一遍扫下来通常
 *      只有几篇会写库，也不会把别的字段搅浑。
 *   4. **双基线防覆盖**：文件必须是相对「导出快照」改的；如果库里这一列在导出之后
 *      也被改过（例如后台又编辑了一次），这一篇直接跳过并报冲突，不猜谁对。
 *   5. 默认 **dry-run**。真正写库要显式 `--apply` —— 这个脚本改的是线上内容。
 *
 * 用法
 *   # 预演（推荐先跑，看清会改哪几篇、哪几列）
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON \
 *        --import ./scripts/_ts-resolve.mts scripts/briefs-import.mts
 *
 *   # 写库
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON \
 *        --import ./scripts/_ts-resolve.mts scripts/briefs-import.mts --apply
 *
 * 参数
 *   --dir=exports/briefs-export-2026-12-03  导出目录（默认取 exports/ 下最新的一个）
 *   --apply                                  真正写库
 *   --only=slug或id,...                       只回灌这几篇
 *   --reformat=auto                          BRIEF 超 800 词时自动转 standalone（草稿默认只警告）
 *   --force-length                           保留 brief 格式（500–800 之外也写）
 *   --allow-clear                            允许用空槽位清空 EXCERPT / SEO_* / TLDR 等
 *   --allow-shrink                           允许正文大幅变短（默认低于原文 40% 就拒绝）
 *   --allow-unsafe                           允许写入 <script> / on*= 之类的 HTML
 *   --no-revalidate                          写库后不通知前台刷新
 */
import { createClient } from '@supabase/supabase-js'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { countWords, htmlToPlainText, plainTextToHtml } from '../lib/storyPrompt.ts'
import { DEFAULT_SITE_URL, normalizeSiteUrl } from '../lib/siteUrl.ts'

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

const argv = process.argv.slice(2)
const value = (name: string, fallback = '') => {
  const hit = argv.find((a) => a.startsWith(`${name}=`))
  return hit ? hit.slice(name.length + 1) : fallback
}
const has = (name: string) => argv.includes(name)

const APPLY = has('--apply')
const REFORMAT = (value('--reformat', 'off') || 'off').toLowerCase()
const FORCE_LENGTH = has('--force-length')
const ALLOW_CLEAR = has('--allow-clear')
const ALLOW_SHRINK = has('--allow-shrink')
const ALLOW_UNSAFE = has('--allow-unsafe')
const REVALIDATE = !has('--no-revalidate')
const ONLY = new Set(
  value('--only', '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
)

/**
 * BRIEF 的字数区间（英文正文）。与后台编辑器 / scripts/briefs-export.mts 的护栏同一套数字。
 * 2026-12 站长把 BRIEF 从 140–400 放宽到 500–800：短稿不再够用，长稿仍然要转 STORY。
 */
const BRIEF_MIN_WORDS = 500
const BRIEF_MAX_WORDS = 800

/* ============================================================
 * 1. 槽位 / 解析 / 小工具
 * ============================================================ */

/** 必须与 scripts/briefs-export.mts 的 SLOTS 完全一致（槽位名 → 数据库列）。 */
const SLOT_COLUMNS = {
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

type SlotName = keyof typeof SLOT_COLUMNS
const SLOT_NAMES = Object.keys(SLOT_COLUMNS) as SlotName[]
const ZH_SLOTS: SlotName[] = ['TITLE_ZH', 'EXCERPT_ZH', 'BODY_ZH_HTML']

type Row = Record<string, any>
type ParsedBlock = { id: string; file: string; slots: Map<SlotName, string> }

const norm = (raw: unknown) =>
  String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .trim()

const words = (html: unknown) => countWords(htmlToPlainText(String(html || '')))

/** 正文里到底有没有 HTML —— 没有才走 Markdown / 纯文本兜底。 */
const looksLikeHtml = (text: string) => /<\/?[a-z][a-z0-9-]*(\s[^>]*)?\/?>/i.test(text)

/** 与 lib/storyPrompt 的 DANGEROUS_TAGS 同一份名单（img / a 正文要用，不在名单里）。 */
const UNSAFE_TAG =
  /<\s*(script|style|iframe|object|embed|form|input|button|svg|video|audio|link|meta|base|noscript)\b/i
const UNSAFE_ATTR = /\son[a-z]+\s*=|javascript:/i

/** 去掉槽位内容前后空行，以及紧贴标题的那行 `<!-- 说明 -->`。 */
function takeSlotLines(lines: string[]) {
  const out = [...lines]
  while (out.length && !out[0].trim()) out.shift()
  if (out.length && /^<!--[\s\S]*-->$/.test(out[0].trim())) out.shift()
  while (out.length && !out[out.length - 1].trim()) out.pop()
  return out.join('\n').trim()
}

/**
 * 一篇文章 = 一个 `<!-- brief:<id> -->` … `<!-- /brief -->` 块。
 * 槽位标题只认 9 个已知名字；正文里如果出现 `## 别的东西`，那是 Markdown 小标题，
 * 留在正文里，不当切分点（AI 偶尔会把 `<h2>` 写成 `## `）。
 */
function parseFile(file: string, text: string, blocks: ParsedBlock[], problems: string[]) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let current: { id: string; slots: Map<SlotName, string>; slot: SlotName | null; buf: string[] } | null =
    null

  const flush = () => {
    if (!current) return
    if (current.slot) current.slots.set(current.slot, takeSlotLines(current.buf))
    blocks.push({ id: current.id, file, slots: current.slots })
    current = null
  }

  for (const line of lines) {
    const anchor = line.match(/^<!--\s*brief:([A-Za-z0-9_-]+)\s*-->\s*$/)
    if (anchor) {
      flush()
      current = { id: anchor[1], slots: new Map(), slot: null, buf: [] }
      continue
    }
    if (!current) continue

    if (/^<!--\s*\/brief\s*-->\s*$/.test(line)) {
      flush()
      continue
    }

    const heading = line.match(/^##\s+([A-Z_][A-Z0-9_]*)\s*$/)
    if (heading && (SLOT_NAMES as string[]).includes(heading[1])) {
      if (current.slot) current.slots.set(current.slot, takeSlotLines(current.buf))
      current.slot = heading[1] as SlotName
      current.buf = []
      continue
    }

    if (current.slot) current.buf.push(line)
  }

  if (current) {
    problems.push(`${file}：有一段的 <!-- /brief --> 结束标记丢了（已读到的部分仍会尝试回灌）`)
    flush()
  }
}

/** 目录里所有 .md（README / _index 是说明，不是稿子）。 */
function walkMarkdown(dir: string, out: string[] = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'README.md' || name === '_index.md') continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walkMarkdown(full, out)
    else if (name.endsWith('.md')) out.push(full)
  }
  return out
}

/* ============================================================
 * 2. 找到导出目录 → 读快照 → 解析所有 .md
 * ============================================================ */

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

function resolveExportDir() {
  const explicit = value('--dir', '')
  if (explicit) {
    const full = resolve(explicit)
    if (!existsSync(full)) fail(`找不到目录：${full}`)
    return full
  }
  const root = resolve('exports')
  if (!existsSync(root)) fail('找不到 exports/ —— 先跑 scripts/briefs-export.mts，或用 --dir= 指定目录')
  const candidates = readdirSync(root)
    .filter((name) => name.startsWith('briefs-export-'))
    .map((name) => join(root, name))
    .filter((path) => statSync(path).isDirectory())
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  if (candidates.length === 0) fail('exports/ 里没有 briefs-export-* 目录，或用 --dir= 指定目录')
  return candidates[0]
}

const EXPORT_DIR = resolveExportDir()
const snapshotName = readdirSync(EXPORT_DIR).find((name) => /^snapshot-.*\.json$/.test(name)) || ''
const snapshotRows = new Map<string, Row>()

if (snapshotName) {
  try {
    const parsed = JSON.parse(readFileSync(join(EXPORT_DIR, snapshotName), 'utf8'))
    for (const row of parsed.rows || []) snapshotRows.set(String(row.id), row as Row)
    console.log(`· 快照 ${snapshotName}：${snapshotRows.size} 篇（回灌基线）`)
  } catch (e: any) {
    console.warn(`· 快照读不了（${e?.message || e}），退回「只比数据库」模式`)
  }
} else {
  console.warn('· 目录里没有 snapshot-*.json，只能和数据库现值对比（无法区分「文件没改」和「库里改过」）')
}

const blocks: ParsedBlock[] = []
const problems: string[] = []
const mdFiles = walkMarkdown(EXPORT_DIR)
for (const file of mdFiles) {
  parseFile(relative(EXPORT_DIR, file), readFileSync(file, 'utf8'), blocks, problems)
}

if (blocks.length === 0) fail(`目录里没找到任何 <!-- brief:<id> --> 块：${EXPORT_DIR}`)

/* ---------------- 同一篇出现在两个文件（单篇 + 合集）时去重 ---------------- */

const sameSlots = (a: ParsedBlock, b: ParsedBlock) =>
  SLOT_NAMES.every((slot) => norm(a.slots.get(slot)) === norm(b.slots.get(slot)))

const grouped = new Map<string, ParsedBlock[]>()
for (const block of blocks) {
  const list = grouped.get(block.id) || []
  list.push(block)
  grouped.set(block.id, list)
}

const conflictedIds = new Set<string>()
const unique: ParsedBlock[] = []
const notes: string[] = []
let mergedDuplicates = 0

for (const [id, list] of grouped) {
  if (list.length === 1) {
    unique.push(list[0])
    continue
  }
  if (list.every((item) => sameSlots(list[0], item))) {
    unique.push(list[0])
    mergedDuplicates += list.length - 1
  } else {
    conflictedIds.add(id)
    notes.push(`⚠ ${id} 出现在 ${list.length} 个文件里且内容不一致，整篇跳过：${list.map((b) => b.file).join(' / ')}`)
  }
}

/* ============================================================
 * 3. 读库里现值（按 id）→ 过滤
 * ============================================================ */

async function fetchRowsById(ids: string[]) {
  const map = new Map<string, Row>()
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100)
    const { data, error } = await db.from('articles').select('*').in('id', chunk)
    if (error) fail(`读取 articles 失败：${error.message}`)
    for (const row of data || []) map.set(String(row.id), row as Row)
  }
  return map
}

const dbRows = await fetchRowsById(unique.map((b) => b.id))
const unknown = unique.filter((block) => !dbRows.has(block.id))
const known = unique.filter((block) => dbRows.has(block.id) && !conflictedIds.has(block.id))

const picked = ONLY.size
  ? known.filter((block) => {
      const row = dbRows.get(block.id)!
      return ONLY.has(block.id.toLowerCase()) || ONLY.has(String(row.slug || '').toLowerCase())
    })
  : known

const relDir = relative(process.cwd(), EXPORT_DIR)
console.log(`· 导出目录 ${relDir && !relDir.startsWith('..') ? relDir : EXPORT_DIR}`)
console.log(`· 扫描 ${mdFiles.length} 个 .md → ${blocks.length} 个文章块 → ${grouped.size} 篇不重复`)
if (mergedDuplicates > 0) {
  console.log(`· 单篇与分类合集重复 ${mergedDuplicates} 处，内容一致，已合并（改哪份都行）`)
}
console.log(`· 库里能对上 ${known.length} 篇${ONLY.size ? `，--only 选中 ${picked.length} 篇` : ''}`)
if (unknown.length) console.log(`· 库里没有这些 id（跳过）：${unknown.map((b) => b.id).join(', ')}`)
if (conflictedIds.size) console.log(`· 内容冲突（跳过）：${conflictedIds.size} 篇`)
for (const line of problems) console.log(`· ${line}`)
for (const line of notes) console.log(`· ${line}`)
if (ONLY.size && picked.length === 0) {
  console.log(`· --only=${[...ONLY].join(',')} 没匹配到任何一篇（可能 slug 写错，或这篇在冲突 / 库里找不到的名单里）`)
}

/* ============================================================
 * 4. 逐篇算差异（只算，不写）
 * ============================================================ */

type Plan = {
  kind: 'plan'
  id: string
  slug: string
  file: string
  patch: Record<string, unknown>
  changes: string[]
  warnings: string[]
  wordsBefore: number
  wordsAfter: number
  formatBefore: string
  formatAfter: string
}
type Skip = { kind: 'skip' | 'same'; id: string; slug: string; file: string; reason: string }

const driftNotes: string[] = []

function planOne(block: ParsedBlock): Plan | Skip {
  const row = dbRows.get(block.id)!
  const base = snapshotRows.get(block.id) || row
  const slug = String(row.slug || '')
  const skip = (reason: string): Skip => ({ kind: 'skip', id: block.id, slug, file: block.file, reason })

  const patch: Record<string, unknown> = {}
  const changes: string[] = []
  const warnings: string[] = []
  let bodyRaw: string | null = null

  for (const slot of SLOT_NAMES) {
    const column = SLOT_COLUMNS[slot]
    const fileVal = norm(block.slots.get(slot) ?? '')
    const baseVal = norm(base[column])
    const dbVal = norm(row[column])

    if (fileVal === baseVal) {
      if (dbVal !== baseVal) driftNotes.push(`${slug || block.id} · ${slot}（导出后有后台改动，按库里为准，不覆盖）`)
      continue
    }
    // 文件和库已经一致（上次回灌写进去了）—— 不用再发 SQL，也不算冲突
    if (fileVal === dbVal) continue
    // 文件改了，但库里这一列也改了 —— 谁后写的说不清，交给人工
    if (dbVal !== baseVal) return skip(`库里 ${slot} 在导出后被改过，先重新导出这一篇再回灌`)

    if (!fileVal) {
      if (slot === 'TITLE' || slot === 'BODY_HTML') return skip(`${slot} 不能为空`)
      if (!ALLOW_CLEAR) return skip(`${slot} 被清空；真要清库请加 --allow-clear`)
      patch[column] = null
      changes.push(`${slot}（清空）`)
      continue
    }

    if (slot === 'BODY_HTML') {
      bodyRaw = fileVal
      continue
    }

    patch[column] = fileVal
    changes.push(slot)
  }

  const wordsBefore = words(row.content_html)
  let wordsAfter = wordsBefore
  const formatBefore = String(row.format || 'brief')
  let formatAfter = formatBefore

  if (bodyRaw !== null) {
    const asHtml = looksLikeHtml(bodyRaw) ? bodyRaw : plainTextToHtml(bodyRaw)
    if (asHtml !== bodyRaw) {
      warnings.push('正文没有 HTML 标签，已按 Markdown / 纯文本兜底转换（粗体、链接可能丢失）')
    }
    if ((UNSAFE_TAG.test(asHtml) || UNSAFE_ATTR.test(asHtml)) && !ALLOW_UNSAFE) {
      return skip('正文里有 <script> / on*= / javascript:；确要写请加 --allow-unsafe')
    }

    wordsAfter = words(asHtml)
    if (wordsBefore >= 60 && wordsAfter < Math.round(wordsBefore * 0.4) && !ALLOW_SHRINK) {
      return skip(`正文从 ${wordsBefore} 词掉到 ${wordsAfter} 词，像是误删；确要保留请加 --allow-shrink`)
    }

    const status = String(row.status || '')
    if (formatBefore === 'brief') {
      if (wordsAfter > BRIEF_MAX_WORDS) {
        if (REFORMAT === 'auto') formatAfter = 'standalone'
        else if (status === 'published' || status === 'scheduled') {
          return skip(`BRIEF 超过 ${BRIEF_MAX_WORDS} 词（${wordsAfter}）；要改成长文请加 --reformat=auto`)
        } else {
          warnings.push(
            `草稿已超 ${BRIEF_MAX_WORDS} 词（${wordsAfter}）；发布前压到 ${BRIEF_MAX_WORDS} 以内，或加 --reformat=auto 转 standalone`
          )
        }
      } else if (wordsAfter < BRIEF_MIN_WORDS && (status === 'published' || status === 'scheduled') && !FORCE_LENGTH) {
        return skip(
          `已发布 / 定时的 BRIEF 不足 ${BRIEF_MIN_WORDS} 词（${wordsAfter}）；确要保留 brief 请加 --force-length`
        )
      }
    }

    patch.content_html = asHtml
    patch.word_count = wordsAfter
    patch.read_minutes = Math.max(1, Math.ceil(wordsAfter / 220))
    patch.raw_data = { ...((row.raw_data as Row) || {}), format: formatAfter, word_count: wordsAfter }
    changes.push(`BODY_HTML（${wordsBefore} → ${wordsAfter} 词）`)

    if (formatAfter !== formatBefore) {
      patch.format = formatAfter
      changes.push(`format ${formatBefore} → ${formatAfter}`)
    }
  }

  if (ZH_SLOTS.some((slot) => SLOT_COLUMNS[slot] in patch)) {
    patch.zh_updated_at = new Date().toISOString()
  }

  if (changes.length === 0) {
    return { kind: 'same', id: block.id, slug, file: block.file, reason: '文件没有改动' }
  }
  return {
    kind: 'plan',
    id: block.id,
    slug,
    file: block.file,
    patch,
    changes,
    warnings,
    wordsBefore,
    wordsAfter,
    formatBefore,
    formatAfter,
  }
}

const plans: Plan[] = []
const skips: Skip[] = []
let unchanged = 0
for (const block of picked) {
  const result = planOne(block)
  if (result.kind === 'plan') plans.push(result)
  else if (result.kind === 'same') unchanged += 1
  else skips.push(result)
}

console.log('')
if (unchanged > 0) console.log(`· 其余 ${unchanged} 篇无需写入（文件没改，或文件与库里已经一致）`)
if (plans.length === 0) {
  console.log('没有需要写库的改动。')
} else {
  console.log(`待写入 ${plans.length} 篇：`)
  for (const plan of plans) {
    console.log(`  ✎ ${plan.slug || plan.id}`)
    console.log(`     ${plan.changes.join(' · ')}`)
    for (const warning of plan.warnings) console.log(`     ! ${warning}`)
  }
}
if (skips.length) {
  console.log('')
  console.log(`跳过 ${skips.length} 篇：`)
  for (const item of skips) console.log(`  - ${item.slug || item.id}：${item.reason}`)
}
if (driftNotes.length) {
  console.log('')
  console.log(`库里另有 ${driftNotes.length} 处晚于导出的改动（回灌不覆盖）：`)
  for (const line of driftNotes.slice(0, 10)) console.log(`  - ${line}`)
  if (driftNotes.length > 10) console.log(`  … 还有 ${driftNotes.length - 10} 处`)
}

/* ============================================================
 * 5. 写库 → 通知前台
 * ============================================================ */

if (!APPLY) {
  console.log('')
  console.log(`预演模式：上面 ${plans.length} 篇会被写入。确认无误后加 --apply 真正执行。`)
  process.exit(0)
}

if (plans.length === 0) process.exit(0)

console.log('')
console.log(`开始写库（${plans.length} 篇）…`)
let ok = 0
const failures: string[] = []

for (const plan of plans) {
  const { error } = await db.from('articles').update(plan.patch).eq('id', plan.id)
  if (error) {
    failures.push(`${plan.slug || plan.id}：${error.message}`)
    console.log(`  ✗ ${plan.slug || plan.id}：${error.message}`)
    continue
  }
  ok += 1
  console.log(`  ✓ ${plan.slug || plan.id}`)
}

/**
 * 与 lib/revalidateFrontend.ts 同一个契约：POST 前台 `/api/revalidate`，
 * 密钥放在 `x-revalidate-secret`。这里直接 fetch 而不是 import 那个模块 ——
 * 它 import 了 `@/lib/aiGemini`，Node 脚本没有 Next 的路径别名。
 */
async function notifyFrontend(reason: string) {
  const secret = (process.env.REVALIDATE_SECRET || '').trim()
  const explicit = (process.env.FRONTEND_REVALIDATE_URL || '').trim()
  const site = normalizeSiteUrl(process.env.NEXT_PUBLIC_SITE_URL) || DEFAULT_SITE_URL
  const url = explicit || (site ? `${site}/api/revalidate` : '')

  if (!url || !secret) {
    console.log('· 未配置 FRONTEND_REVALIDATE_URL / REVALIDATE_SECRET，跳过刷新（前台 60 秒内自己更新）')
    return
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'x-revalidate-secret': secret, accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    })
    const json: any = await res.json().catch(() => null)
    if (!res.ok || json?.ok === false) {
      console.log(`· 前台拒绝刷新（HTTP ${res.status}）：${json?.error || ''}`)
      return
    }
    const pages = Array.isArray(json?.revalidated) ? json.revalidated.join(' / ') : 'ok'
    console.log(`· 前台已刷新（${reason}）：${pages}`)
  } catch (e: any) {
    console.log(`· 刷新通知失败（${e?.message || e}）；前台 60 秒内自己更新`)
  }
}

console.log('')
console.log(`✅ 写库完成：${ok} 篇成功${failures.length ? `，${failures.length} 篇失败` : ''}`)
for (const failure of failures) console.log(`  - ${failure}`)
if (ok > 0 && REVALIDATE) await notifyFrontend(`briefs-import ${ok} 篇`)

process.exit(failures.length > 0 ? 1 : 0)

