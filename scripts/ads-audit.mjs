/**
 * 只读巡检：把线上 `ads` 表整表打印出来（ad_code 截断），
 * 供「阶段一 · 止损」在动手前确认每一行的真实状态。
 *
 *   node scripts/ads-audit.mjs                  # 打印整表
 *   node scripts/ads-audit.mjs --assert-clean   # 只做审核期断言，脏了就 exit 1
 *
 * `--assert-clean` 是给 `npm run check:ads` / 复投前的 `check:launch` 用的：
 *
 *   · `ad_code` / `mobile_ad_code` 里**不能**出现 `adsbygoogle`、`googlesyndication`、
 *     `pagead2.` —— 前台是 `innerHTML` 直插（`AdRenderer.tsx`），后台填什么就上什么，
 *     审核期出现一个 AdSense 单元就是「未获批即投放」；
 *   · 未激活的行可以有，那是运营留着的素材；但**全部**未激活等于这一批广告位都没在跑，
 *     只提示不判失败（复投时本来就可能是这个状态）。
 *
 * 不会写库。要清理/合并请用 scripts/ads-cleanup.mjs（带 --apply）。
 */
import fs from 'fs'
import path from 'path'
import { createClient } from '@supabase/supabase-js'

import { AD_SLOT_IDS } from '../lib/adsSlots'

function loadEnv() {
  const file = path.join(process.cwd(), '.env.local')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const env = {}
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)\s*=\s*(.*)$/)
    if (!m) continue
    let v = m[2].trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    env[m[1]] = v
  }
  return env
}

const env = loadEnv()
const url = env.NEXT_PUBLIC_SUPABASE_URL
const key = env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) {
  console.error('missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in .env.local')
  process.exit(1)
}
const role = JSON.parse(Buffer.from(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')).role
if (role !== 'service_role') {
  console.error(`SUPABASE_SERVICE_ROLE_KEY role is ${role}, expected service_role`)
  process.exit(1)
}

const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
const clip = (v, n = 160) => {
  const s = String(v ?? '')
  if (!s) return ''
  return s.length > n ? `${s.slice(0, n)}…(${s.length})` : s
}

const assertClean = process.argv.includes('--assert-clean')

const { data, error } = await supabase.from('ads').select('*').order('position', { ascending: true })
if (error) {
  console.error('select ads failed:', error.message, error.code || '')
  process.exit(1)
}

/*
  审核期的硬断言：未获批时，`ad_code` 里出现 AdSense 单元 = 已经在投放。
  放这里而不是只在文档里写一句，是因为这条规则只能靠「一定有人跑」来保证 ——
  改成 `npm run check:ads` 之后，复投前那一次 `check:launch` 就会跑到它。
*/
if (assertClean) {
  const risky = data.filter((row) =>
    /adsbygoogle|googlesyndication|pagead2\./i.test(`${row.ad_code ?? ''}${row.mobile_ad_code ?? ''}`)
  )
  if (risky.length) {
    console.error(`✗ ${risky.length} 条 ad_code 含 AdSense 单元（adsbygoogle / googlesyndication / pagead2.）：`)
    for (const row of risky) console.error(`  · ${row.id}  position=${row.position}`)
    console.error('审核期只能投放自有素材（image_url + link）；获批后再把单元代码填进后台。')
    process.exit(1)
  }

  /*
    坑位不在清单里 = 接口按 position 查不到它，永远不展示。**只在 active 时**判失败：
    一条停用的历史行留着不伤任何人，而「运营打开了它、页面却永远不显示」才是要拦的。
  */
  const unknown = data.filter((row) => !AD_SLOT_IDS.includes(row.position))
  const unknownActive = unknown.filter((row) => row.active)
  if (unknownActive.length) {
    console.error(`✗ ${unknownActive.length} 条 active 的 ads 行，position 不在坑位清单里（接口不会返回，等于投了也不展示）：`)
    for (const row of unknownActive) console.error(`  · ${row.id}  position=${row.position}`)
    process.exit(1)
  }

  console.log(`✓ ads 表干净：${data.length} 行，0 条 AdSense 单元，position 全部合法或已停用`)
  if (unknown.length) {
    console.log(`  （提示：${unknown.length} 条历史行的 position 不在清单里且未激活，可选择性清理）`)
    for (const row of unknown) console.log(`    · ${row.id}  position=${row.position}`)
  }
  if (!data.some((row) => row.active)) console.log('  （提示：当前没有一行 active —— 复投时广告位本来就不该在跑）')
  process.exit(0)
}

console.log(`ads rows: ${data.length}\n`)
for (const row of data) {
  console.log(
    JSON.stringify(
      {
        id: row.id,
        position: row.position,
        active: row.active,
        title: row.title,
        image_url: clip(row.image_url, 80),
        mobile_image_url: clip(row.mobile_image_url, 80),
        link: clip(row.link, 80),
        ad_code: clip(row.ad_code),
        mobile_ad_code: clip(row.mobile_ad_code),
        weight: row.weight,
        start_at: row.start_at,
        end_at: row.end_at,
        created_at: row.created_at,
        updated_at: row.updated_at,
        other: Object.keys(row).filter(
          (k) =>
            ![
              'id',
              'position',
              'active',
              'title',
              'image_url',
              'mobile_image_url',
              'dark_image_url',
              'link',
              'ad_code',
              'mobile_ad_code',
              'weight',
              'start_at',
              'end_at',
              'created_at',
              'updated_at',
            ].includes(k)
        ),
      },
      null,
      0
    )
  )
}

const { count: clickCount, error: clickErr } = await supabase
  .from('ad_click_events')
  .select('*', { count: 'exact', head: true })
console.log(`\nad_click_events rows: ${clickErr ? `(${clickErr.message})` : clickCount}`)
