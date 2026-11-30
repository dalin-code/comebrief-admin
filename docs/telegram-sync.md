# Telegram 频道同步（@comebrief）

## 它做什么

Brief（`articles`）和 Quiz（`quizzes`）**第一次变成 `published`** 时，自动往
Telegram 频道 `@comebrief` 发一条带 OG 预览的消息；编辑器里也可以随时手动补推。

```
📰 Why Teachers Quit

Three patterns show up in every exit interview. Roughly a third say the
schedule was never the problem — the paperwork was.

https://comebrief.com/briefs/why-teachers-quit?utm_source=telegram&utm_medium=channel
```

消息的结构固定：`emoji + 标题` → 空行 → 摘要 → 空行 → 带 UTM 的链接。
没有摘要就不留空行，不会硬编「点击查看详情」这类套话。

## 涉及的文件

| 文件 | 职责 |
|---|---|
| `lib/telegram.ts` | 全部纯逻辑 + 发送 + 写标记（链接、消息体、去重、错误翻译、批量） |
| `app/api/admin/telegram-publish/route.ts` | 唯一出口：鉴权 → 校验 → 发 → 写 `raw_data` |
| `app/admin/_components/telegram/actions.ts` | 前端封装（`syncToTelegram` / `autoSyncToTelegram`） |
| `app/admin/_components/telegram/TelegramSyncButton.tsx` | 「同步到 Telegram」按钮（自带 toast） |
| `app/admin/_components/growth/GrowthPanel.tsx` | 按钮挂载点（SEO / GEO 面板的「Telegram 频道」一行） |
| `app/api/cron/publish/route.ts` | 定时发布的稿子是机器翻正的，必须在这里补推一次 |
| `scripts/check-telegram.mts` | 离线断言（CI 里跑，不联网） |

## 环境变量

```bash
TELEGRAM_BOT_TOKEN=123456789:AA...   # @BotFather → /mybots → API Token
TELEGRAM_CHANNEL_ID=@comebrief       # 私有频道用数字 chat_id（-100...）
```

两条硬要求：

1. **机器人必须是频道管理员**，且勾了「发布消息」。否则 Telegram 回 `403 Forbidden:
   bot is not a member of the channel chat` —— 提示语里会直接告诉你去做这一步。
2. **公开频道用 `@用户名`，私有频道用数字 id**。填错的表现是 `400 Bad Request:
   chat not found`。

没配这两个变量时，所有调用点都**安静跳过**（`skipped: true` + 一行日志）：
本地开发和预览部署不会因为「没有频道」而报错，后台按钮会提示「去配环境变量」。

## 为什么会重复 / 怎么保证不重复

去重只靠一个键：`raw_data.telegram_synced_at`。

- 发送成功后立刻把 `telegram_synced_at` / `telegram_message_id` / `telegram_url`
  写回这一行的 `raw_data`（其它键原样保留）；
- 之后的每一次调用（保存、cron、按钮）都先看这个键，有值就跳过；
- 只有 `force=1` 才允许再发一条 —— 后台按钮在「已经发过」时会 `window.confirm`
  二次确认，确认后才带这个参数。

用 `raw_data` 而不是新加一列，是因为它一直是 `articles` / `quizzes` 的旁挂元数据位
（`format` / `hook` / `meta` / `axes` 都在这里），审计信息不需要索引与排序，
不值得为它跑一次迁移。

**唯一需要人工关注的失败**：消息发出去了、`raw_data` 没写进去（RLS 拒绝等）。
这时接口会返回 `warning`，按钮会显示「已发出，但同步标记没写进去」—— 下次保存可能
重复发，点一次「再发一次」之前先手动确认频道里已经有了。

## 触发点

| 场景 | 代码 | 说明 |
|---|---|---|
| Brief 编辑器保存并发布 | `trends/edit/page.tsx` | 只在「打开时不是 published」时推，改错别字不会重发 |
| Quiz 编辑器保存并发布 | `quizzes/create/page.tsx` | 同上；新建时靠 `insert().select('id')` 回读 id |
| Quiz Studio 发布 / 矩阵保存并发布 | `quiz-studio/page.tsx` | 列表里的「发布」是一次真实的上线动作 |
| 定时发布到点 | `api/cron/publish/route.ts` | `publishRowsToTelegram()` 批量补，已同步过的自动跳过 |
| 手动补推 / 重发 | `GrowthPanel` → `TelegramSyncButton` | 走 `?id=`（或 `?slug=`）单条模式 |

自动触发全部是 **fire-and-forget**：不 `await`、不影响保存结论、失败只打日志。
稿子已经在库里了，频道推不出去不该让站长以为保存失败。

## 接口

```bash
# 演练：只回显「会发什么」，不发、不写标记
curl 'https://<admin-host>/api/admin/telegram-publish?id=<uuid>&dry=1' \
  -H "Authorization: Bearer $CRON_SECRET"

# 单条（默认按 raw_data 去重）
curl -X POST 'https://<admin-host>/api/admin/telegram-publish?type=quiz&slug=career-test' \
  -H "Authorization: Bearer $CRON_SECRET"

# 强制再发一条
curl -X POST 'https://<admin-host>/api/admin/telegram-publish?id=<uuid>&force=1' \
  -H "Authorization: Bearer $CRON_SECRET"
```

鉴权两条通道（与 `/api/admin/index-push` 一致）：

1. `Authorization: Bearer <Supabase access token>` —— 后台按钮走这条，服务端用
   `requireAdmin` 验票；
2. `Authorization: Bearer $CRON_SECRET` 或 `?secret=` —— cron / curl。

状态码：`409` 内容还没发布（带 `force=1` 可越过）、`503` 没配 Telegram 变量或连不上
鉴权服务、`502` Telegram 拒收（`error` 里是翻译过的人话）、`404` 找不到这行。

## 排查

| 症状 | 原因 | 处理 |
|---|---|---|
| 按钮提示「没有配置 TELEGRAM_BOT_TOKEN」 | 变量缺失 | 补 `.env.local` 与 Vercel 环境变量，重启 dev server |
| 「Bot token 无效或已被吊销」 | token 被 BotFather 重置过 | 重新取一个，**同时**更新线上变量 |
| 「机器人不在频道里或没有发消息权限」 | 机器人不是管理员 | 频道 → 管理员 → 添加机器人 → 勾「发布消息」 |
| 「chat_id 不对 —— 频道用户名要带 @」 | 填成了 `comebrief` | 改成 `@comebrief` 或数字 id |
| 频道里出现两条一样的 | 上次 `raw_data` 没写进去 | 看一条 `warning` 日志；修完 RLS 后手动删除多余那条 |
| 定时发布的内容没进频道 | cron 里那段被 try/catch 吞了 | 看 `/api/cron/publish` 返回里的 `telegram` 字段（含 `skipped.reason`） |

## 自检

```bash
npm run check:telegram
```

断言覆盖：链接前缀与 UTM、消息体（含 4096 截断、特殊字符不转义）、摘要降级顺序、
去重键的读写往返、`force` 语义、没配变量时零请求、401/403/400 的提示语、网络异常
不抛错、批量去重只发一次。**不联网**，CI 里与其它 `check:*` 一起跑。
