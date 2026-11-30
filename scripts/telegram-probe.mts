#!/usr/bin/env node
/**
 * Telegram 配置探针（会联网，但只读 —— 除非加 --send）。
 *
 * 为什么单独一个脚本：`check:telegram` 是离线断言，证明「消息拼得对」；
 * 但它不能回答「这把 token / 这个频道 id 现在能不能用」。真出问题时，
 * 要一眼分清是哪一层坏了：
 *
 *   ① getMe      —— token 本身有效吗（401 = token 失效，去 BotFather 重取）
 *   ② getChat    —— 这个 chat_id 机器人看得见吗（400 chat not found / 403 不是成员）
 *   ③ sendMessage —— 有发布权限吗（403 not enough rights，去把机器人设为管理员）
 *
 * 用法（值从 .env.local 读，不打印 token）：
 *   node --import ./scripts/_ts-resolve.mts scripts/telegram-probe.mts
 *   node --import ./scripts/_ts-resolve.mts scripts/telegram-probe.mts --send
 *
 * `--send` 会往频道真发一条「测试消息」，用来确认整链路通了。
 */
import { existsSync, readFileSync } from 'node:fs'

function readLocal(key: string): string {
  for (const envFile of ['.env.local', '.env']) {
    if (!existsSync(envFile)) continue
    for (const line of readFileSync(envFile, 'utf8').split('\n')) {
      const s = line.trim()
      if (!s || s.startsWith('#')) continue
      const i = s.indexOf('=')
      if (i <= 0 || s.slice(0, i).trim() !== key) continue
      const v = s.slice(i + 1).trim().replace(/^["']|["']$/g, '')
      if (v) return v
    }
  }
  return String(process.env[key] || '').trim()
}

const token = readLocal('TELEGRAM_BOT_TOKEN')
const channel = readLocal('TELEGRAM_CHANNEL_ID')
const send = process.argv.includes('--send')

if (!token) {
  console.error('✗ TELEGRAM_BOT_TOKEN 是空的 —— 先在 .env.local 里填上（@BotFather → /mybots → API Token）')
  process.exit(1)
}
if (!channel) {
  console.error('✗ TELEGRAM_CHANNEL_ID 是空的 —— 公开频道填 @comebrief，私有频道填 -100xxx')
  process.exit(1)
}

// 形状不对时没必要联网：Telegram 对「少了 数字ID: 前半段」的 token 只回一句 404 Not Found，
// 那句话看不出真正原因。这里用的是 lib/telegram.ts 里同一套判断，线上表现一致。
const { telegramTokenShapeProblem } = await import('../lib/telegram.ts')
const shapeProblem = telegramTokenShapeProblem(token)
if (shapeProblem) {
  console.error(`✗ ${shapeProblem}`)
  console.error(`  （当前值 ${token.length} 个字符、${token.includes(':') ? '含' : '不含'}冒号）`)
  process.exit(1)
}

/** token 只在拼 URL 时出现；任何输出里都换成 ***。 */
const mask = (text: string) => String(text).split(token).join('***')

async function call(method: string, body?: Record<string, unknown>) {
  const url = `https://api.telegram.org/bot${token}/${method}`
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(15000),
    })
    const json: any = await res.json().catch(() => null)
    return { status: res.status, json, network: '' }
  } catch (e: any) {
    // 本机在墙里 / 断网时是最常见的一种失败，不能甩一段 undici 堆栈给人看
    const reason =
      e?.name === 'TimeoutError'
        ? '连接 api.telegram.org 超时（15s）'
        : String(e?.cause?.code || e?.message || e)
    return { status: 0, json: null, network: reason }
  }
}

let failed = 0
const say = (ok: boolean, label: string, extra = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${extra ? ` —— ${extra}` : ''}`)
  if (!ok) failed += 1
}

const me = await call('getMe')
if (me.network) {
  console.log(`✗ getMe（token 有效） —— 网络不通：${me.network}`)
  console.log('  本机连不上 api.telegram.org（代理 / 断网 / 防火墙），与 token 无关；先确认网络再重跑。')
  process.exit(1)
}
say(
  me.json?.ok === true,
  'getMe（token 有效）',
  me.json?.ok === true ? `@${me.json.result.username}` : mask(me.json?.description || `HTTP ${me.status}`)
)
if (me.json?.ok !== true) {
  // 404 = 形状对但 token 不对（多半是旧的 / 已 /revoke）；401 = 同样去 BotFather 重取
  console.log('  token 被 Telegram 拒了：去 @BotFather → /mybots → 选中机器人 → API Token 重新取一个，')
  console.log('  并确认整行是「数字ID:35位字符」（冒号前面那串数字也在里面），改完重启 dev server。')
}

if (me.json?.ok === true) {
  const chat = await call('getChat', { chat_id: channel })
  const chatInfo = chat.json?.result
  const chatExtra = chat.json?.ok === true
    ? `${chatInfo?.title || ''} ${chatInfo?.type ? `(${chatInfo.type})` : ''}`.trim()
    : chat.network
      ? `网络不通：${chat.network}`
      : mask(chat.json?.description || `HTTP ${chat.status}`)
  say(chat.json?.ok === true, `getChat（机器人能看到 ${channel}）`, chatExtra)

  if (send) {
    const sent = await call('sendMessage', {
      chat_id: channel,
      text: '✅ ComeBrief 频道同步测试消息 —— 看到这条说明 token 与频道都通了。',
    })
    const id = sent.json?.result?.message_id
    const sentExtra = sent.json?.ok === true
      ? `message_id=${id}`
      : sent.network
        ? `网络不通：${sent.network}`
        : mask(sent.json?.description || `HTTP ${sent.status}`)
    say(sent.json?.ok === true, 'sendMessage（有发布权限）', sentExtra)
    if (sent.json?.ok === true && id) {
      // 测试消息不该留在频道里，发完立刻删掉（删失败也不影响结论）
      const del = await call('deleteMessage', { chat_id: channel, message_id: id })
      if (del.json?.ok === true) console.log('   已把测试消息删掉（频道保持干净）')
      else console.log('   （测试消息没删掉：机器人缺「删除消息」权限，手动删一条也行）')
    }
    if (sent.json?.ok !== true && !sent.network) {
      console.log('  403 = 机器人还不是频道管理员：频道 → 管理员 → 添加管理员 → 选中机器人 → 勾「发布消息」。')
    }
  } else {
    console.log('   （加 --send 会真发一条测试消息并立刻删除，用来验证发布权限）')
  }
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
