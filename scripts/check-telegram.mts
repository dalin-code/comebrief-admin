#!/usr/bin/env node
/**
 * Telegram 频道同步的自检（**完全离线**）。
 *
 * 为什么需要它：
 *   ① 消息正文是纯文本拼出来的，一次多余的换行 / 少一个 UTM 参数，
 *      typecheck 一条都看不见；
 *   ② 「重复保存不要重复发」全靠 `raw_data.telegram_synced_at` 这一个键，
 *      名字打错（synced / sync / telegram_synced）时**表现是一切正常**，
 *      只是每次保存都在频道里多一条消息 —— 只能靠断言钉住；
 *   ③ 没配 token 时必须「安静地跳过」，绝不能把本地开发变成一片红色报错。
 *
 * 这里不发任何真实请求：fetch 被替换成一个记录器，断言的是「我们发了什么」。
 *
 * 用法：node --import ./scripts/_ts-resolve.mts scripts/check-telegram.mts
 */

// 断言要的是「没配」的状态；本地 .env.local 不该影响结论。
// dynamic import 必须在改完 env 之后（静态 import 会被提升到赋值之前）。
delete process.env.TELEGRAM_BOT_TOKEN
delete process.env.TELEGRAM_CHANNEL_ID

const tg = await import('../lib/telegram.ts')
const { SITE_URL } = await import('../lib/siteUrl.ts')

let failed = 0
const check = (name: string, cond: boolean, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ` —— ${extra}` : ''}`)
  if (!cond) failed += 1
}

/** 记录 fetch 调用，并按需返回一个 Telegram 风格的响应。 */
type Recorded = { url: string; body: any }
const calls: Recorded[] = []
let reply: { status: number; json: any } = { status: 200, json: { ok: true, result: { message_id: 42 } } }
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: any, init?: any) => {
  const body = init?.body ? JSON.parse(String(init.body)) : null
  calls.push({ url: String(input), body })
  const status = reply.status
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => reply.json,
  } as any
}) as any

/* ------------------------------------------------------------------ *
 * 1. 链接：站内路径 + UTM（前缀必须与 lib/growth 的 contentPathFor 一致）
 * ------------------------------------------------------------------ */
const briefUrl = tg.telegramContentUrl('brief', 'why-teachers-quit')
check(
  '1a Brief 链接走 /briefs/ 且带 UTM',
  briefUrl === `${SITE_URL}/briefs/why-teachers-quit?utm_source=telegram&utm_medium=channel`,
  briefUrl
)
const quizUrl = tg.telegramContentUrl('quiz', 'career-test')
check(
  '1b Quiz 链接走 /quizzes/ 且带 UTM',
  quizUrl === `${SITE_URL}/quizzes/career-test?utm_source=telegram&utm_medium=channel`,
  quizUrl
)
check(
  '1c 自定义 origin（预览部署）会被采用',
  tg.telegramContentUrl('quiz', 'x', 'https://preview.example.com') ===
    'https://preview.example.com/quizzes/x?utm_source=telegram&utm_medium=channel'
)
check('1d 空 slug → 空串（不猜地址）', tg.telegramContentUrl('brief', '') === '')
check('1e 只有空白的 slug → 空串', tg.telegramContentUrl('brief', '   ') === '')
check('1f 类型守卫只认 brief / quiz', tg.isTelegramContentType('brief') && tg.isTelegramContentType('quiz'))
check('1g 类型守卫拒绝 stories', tg.isTelegramContentType('story') === false)
check('1h 表名映射与前台路径同源', tg.telegramTableFor('brief') === 'articles' && tg.telegramTableFor('quiz') === 'quizzes')
check('1i 表 → 类型（cron 用）', tg.telegramTypeForTable('articles') === 'brief' && tg.telegramTypeForTable('quizzes') === 'quiz')
check('1j stories 不在可同步范围', tg.telegramTypeForTable('stories') === null)

/* 2. 消息正文 */
const full = tg.composeTelegramMessage({
  type: 'brief',
  title: 'Why Teachers Quit',
  excerpt: 'Three patterns show up in every exit interview.',
  url: briefUrl,
})
check('2a 首行带 emoji 前缀与标题', full.startsWith('📰 Why Teachers Quit'))
check('2b 摘要单独一段', full.includes('Three patterns show up in every exit interview.'))
check('2c 链接在最后一行且带 UTM', full.endsWith(briefUrl))
check('2d Quiz 用另一个前缀', tg.composeTelegramMessage({ type: 'quiz', title: 'X', url: quizUrl }).startsWith('🧠 X'))

const noExcerpt = tg.composeTelegramMessage({ type: 'brief', title: 'T', excerpt: '   ', url: briefUrl })
check('2e 空摘要不留空行', !noExcerpt.includes('\n\n\n'), JSON.stringify(noExcerpt))

const long = tg.composeTelegramMessage({
  type: 'quiz',
  title: 'x'.repeat(500),
  excerpt: 'y'.repeat(2000),
  // 输入本身就被分级截断（标题 160 / 摘要 220），所以只有「超长链接」能把消息顶过 4096
  url: `https://comebrief.com/quizzes/${'z'.repeat(5000)}`,
})
check('2f 超长消息截到 4096 以内', long.length <= tg.TELEGRAM_TEXT_LIMIT, String(long.length))
check('2g 截断后以省略号结尾', long.endsWith('…'))

const stars = tg.composeTelegramMessage({ type: 'brief', title: '*bold* _it_ <b>', url: briefUrl })
check('2h 特殊字符不被转义（纯文本模式不会 400）', stars.includes('*bold* _it_ <b>'))
check('2i 空白折叠成单空格', tg.composeTelegramMessage({ type: 'quiz', title: 'a \n\n b', url: quizUrl }).includes('🧠 a b'))

/* 3. 摘要的取值优先级（不调 AI，只按人手写过的字段降级） */
check(
  '3a Brief 优先用 excerpt',
  tg.telegramExcerptOf('brief', { excerpt: 'from excerpt', seo_description: 'from seo' }) === 'from excerpt'
)
check(
  '3b Brief 没 excerpt 用 seo_description',
  tg.telegramExcerptOf('brief', { seo_description: 'from seo' }) === 'from seo'
)
check(
  '3c Brief 只剩正文时剥标签取首段',
  tg.telegramExcerptOf('brief', { content_html: '<p>Hello <b>world</b></p>' }) === 'Hello world'
)
check(
  '3d Quiz 优先用 description，其次 raw_data.hook',
  tg.telegramExcerptOf('quiz', { description: 'short', raw_data: { hook: 'hook text' } }) === 'short' &&
    tg.telegramExcerptOf('quiz', { raw_data: { hook: 'hook text' } }) === 'hook text'
)
check('3e 全空时返回空串（不硬编套话）', tg.telegramExcerptOf('quiz', {}) === '')
check('3f 超长摘要被截断并带省略号', tg.telegramExcerptOf('brief', { excerpt: 'w'.repeat(400) }).endsWith('…'))

/* 4. 标题与 slug 的兜底 */
check('4a 没有标题时用 raw_data.title', tg.telegramTitleOf({ raw_data: { title: 'From raw' } }) === 'From raw')
check('4b 完全没有标题时给 Untitled', tg.telegramTitleOf({}) === 'Untitled')
check('4c slug 优先，退 id', tg.telegramSlugOf({ slug: 'a-b', id: 'uuid' }) === 'a-b' && tg.telegramSlugOf({ id: 'uuid' }) === 'uuid')

/* 5. 去重标记：名字必须逐字一致，写错就是「每次都重发」 */
check('5a 没同步过 → null', tg.telegramMarkerOf(undefined) === null && tg.telegramMarkerOf({}) === null)
check('5b 数组 / 字符串不是 raw_data', tg.telegramMarkerOf([]) === null && tg.telegramMarkerOf('x') === null)
const marked = tg.withTelegramMarker({ format: 'brief', title: 'T' }, { syncedAt: '2026-11-30T00:00:00.000Z', messageId: 7, url: briefUrl })
check('5c 写标记保留其它键', marked.format === 'brief' && marked.title === 'T')
const readBack = tg.telegramMarkerOf(marked)
check('5d 写进去能读出来', readBack?.syncedAt === '2026-11-30T00:00:00.000Z' && readBack?.messageId === 7)
check('5e messageId 缺失时是 null 而不是 NaN', tg.telegramMarkerOf({ telegram_synced_at: 'x' })?.messageId === null)
check('5f 空字符串不算同步过（避免「假去重」）', tg.telegramMarkerOf({ telegram_synced_at: '   ' }) === null)
const untouched = { a: 1 }
tg.withTelegramMarker(untouched, { syncedAt: 'now' })
check('5g 原始 raw_data 不被就地修改', untouched.a === 1 && !('telegram_synced_at' in untouched))

/* 6. 没配环境变量：安静跳过，一个请求都不发 */
const notConfigured = await tg.publishToTelegram({ type: 'brief', title: 'T', slug: 's' })
check('6a 没配 token → skipped，不抛错', notConfigured.skipped === true && notConfigured.ok === false)
check('6b 没配时零网络请求', calls.length === 0)
check('6c 原因里点名缺哪个变量', /TELEGRAM_BOT_TOKEN/.test(notConfigured.error || ''), notConfigured.error)
check('6d telegramConfig 报出两个缺失项', tg.telegramConfig().missing.length === 2)

/* 6e–6g token 形状自检：少粘一半时 Telegram 只回 404，本机就得拦住 */
check('6e 正常形状不报错', tg.telegramTokenShapeProblem('123456789:' + 'a'.repeat(35)) === '')
check(
  '6f 只有冒号后半段 → 点名缺前半段',
  /少了前半段/.test(tg.telegramTokenShapeProblem('AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw'))
)
check(
  '6g 冒号前不是数字 → 提示串行',
  /纯数字/.test(tg.telegramTokenShapeProblem('abc:' + 'a'.repeat(35))) && tg.telegramTokenShapeProblem('') === ''
)

/* 7. 配好之后：发出去的请求长什么样 */
// token 必须是「真形状」（纯数字 ID + 冒号 + 35 位），否则会被形状自检挡在本地
const FAKE_TOKEN = '123456789:TESTTOKENFORTESTSONLY1234567890ABCD'
process.env.TELEGRAM_BOT_TOKEN = FAKE_TOKEN
process.env.TELEGRAM_CHANNEL_ID = '@comebrief'
calls.length = 0
reply = { status: 200, json: { ok: true, result: { message_id: 99 } } }
const sent = await tg.publishToTelegram({
  type: 'quiz',
  title: 'Career Test',
  excerpt: 'Eight questions, one answer each.',
  slug: 'career-test',
})
check('7a 成功返回 messageId', sent.ok === true && sent.messageId === 99)
const call = calls[calls.length - 1]
check('7b 打到 sendMessage 端点', call.url === `https://api.telegram.org/bot${FAKE_TOKEN}/sendMessage`, call.url)
check('7c chat_id 用频道变量', call.body.chat_id === '@comebrief')
check('7d 不传 parse_mode（纯文本）', call.body.parse_mode === undefined)
check(
  '7e 链接预览开着、图在正文下方',
  call.body.link_preview_options?.is_disabled === false && call.body.link_preview_options?.show_above_text === false
)
check('7f 正文里的链接带 utm_source=telegram', String(call.body.text).includes('utm_source=telegram'))

/* 8. 失败路径：不抛错、说人话、不漏 token */
reply = { status: 401, json: { ok: false, error_code: 401, description: 'Unauthorized' } }
const unauthorized = await tg.publishToTelegram({ type: 'brief', title: 'T', slug: 's' })
check('8a 401 → ok:false 且不抛错', unauthorized.ok === false && unauthorized.status === 401)
check('8b 401 的提示指向 BotFather', /BotFather/.test(unauthorized.error || ''), unauthorized.error)
check('8c 错误信息里不含 token', !String(unauthorized.error).includes(FAKE_TOKEN))

// 404：Telegram 对「少了 数字ID: 前半段」的 token 就回这个，提示必须指向 token 本身
reply = { status: 404, json: { ok: false, error_code: 404, description: 'Not Found' } }
const notFound = await tg.publishToTelegram({ type: 'brief', title: 'T', slug: 's' })
check('8g 404 指向 token 形状而不是「接口没了」', /TELEGRAM_BOT_TOKEN/.test(notFound.error || ''), notFound.error)

reply = { status: 403, json: { ok: false, error_code: 403, description: 'Forbidden: bot is not a member' } }
const forbidden = await tg.publishToTelegram({ type: 'brief', title: 'T', slug: 's' })
check('8d 403 提示把机器人加为管理员', /管理员/.test(forbidden.error || ''), forbidden.error)

reply = { status: 400, json: { ok: false, error_code: 400, description: 'Bad Request: chat not found' } }
const badRequest = await tg.publishToTelegram({ type: 'brief', title: 'T', slug: 's' })
check('8e 400 带上 Telegram 原文', /chat not found/.test(badRequest.error || ''), badRequest.error)

// 网络层异常（DNS 挂了 / 超时）同样只能变成一句话，不能把异常抛给保存流程
globalThis.fetch = (async () => {
  throw new Error('getaddrinfo ENOTFOUND api.telegram.org')
}) as any
const offline = await tg.publishToTelegram({ type: 'brief', title: 'T', slug: 's' })
check('8f 网络异常被吞成结构化结果', offline.ok === false && /ENOTFOUND/.test(offline.error || ''), offline.error)

/* 9. 批量（cron / 补推）：「已同步就跳过」是唯一防重复的闸门 */
const requestLog: string[] = []
globalThis.fetch = (async (input: any) => {
  requestLog.push(String(input))
  return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 501 } }) } as any
}) as any

const rows = [
  { id: 'a', slug: 'a', title: 'Already', raw_data: { telegram_synced_at: '2026-11-01T00:00:00.000Z' } },
  { id: 'b', slug: 'b', title: 'Fresh' },
]
const updates: Array<{ id: string; raw: any }> = []
const fakeClient = {
  from() {
    return {
      select() {
        return {
          in: async (_column: string, ids: string[]) => ({
            data: rows.filter((row) => ids.includes(row.id)),
            error: null,
          }),
        }
      },
      update(payload: any) {
        return {
          eq: async (_column: string, id: string) => {
            updates.push({ id, raw: payload.raw_data })
            return { error: null }
          },
        }
      },
    }
  },
}

const batch = await tg.publishRowsToTelegram(fakeClient as any, 'quizzes', ['a', 'b'])
check('9a 已同步过的行被跳过', batch.skipped.some((s: any) => s.id === 'a'), JSON.stringify(batch.skipped))
check('9b 只发了没同步过的那一条', batch.sent.length === 1 && batch.sent[0].id === 'b')
check('9c 只发了一次请求', requestLog.length === 1, String(requestLog.length))
check(
  '9d 标记写回 raw_data 且带 messageId',
  updates.length === 1 && updates[0].id === 'b' && updates[0].raw.telegram_message_id === 501
)
check('9e 标记里是 ISO 时间', /^\d{4}-\d{2}-\d{2}T/.test(String(updates[0].raw.telegram_synced_at)))
check('9f configured 为 true', batch.configured === true)

requestLog.length = 0
const forced = await tg.publishRowsToTelegram(fakeClient as any, 'quizzes', ['a'], { force: true })
check('9g force=1 时已同步过的也重发', forced.sent.length === 1 && requestLog.length === 1)
check(
  '9h stories 之类不在范围内 → 空跑',
  (await tg.publishRowsToTelegram(fakeClient as any, 'stories' as any, ['a'])).sent.length === 0
)
check('9i 空 id 列表不发请求', (await tg.publishRowsToTelegram(fakeClient as any, 'quizzes', [])).sent.length === 0)

globalThis.fetch = realFetch
console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)







