import type { NextRequest } from 'next/server'
import { authorizeContentAdmin } from '@/lib/authorizeContentAdmin'
import { articleRevisionPatch } from '@/lib/articleTransfer'
import { notifyFrontendRevalidate } from '@/lib/revalidateFrontend'

export async function POST(request: NextRequest) {
  const client = await authorizeContentAdmin(request)
  if (client instanceof Response) return client
  const input = await request.json().catch(() => null)
  const source = input?.source
  if (typeof source?.id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(source.id)
    || typeof source.version !== 'string' || !Number.isFinite(Date.parse(source.version))
    || typeof input.title !== 'string' || typeof input.body !== 'string' || Buffer.byteLength(input.body) > 10 * 1024 * 1024) {
    return Response.json({ error: '稿件格式无效或超过 10 MB。' }, { status: 400 })
  }

  const table = client.from('articles')
  const existing = await table.select('*').eq('id', source.id).maybeSingle()
  if (existing.error) return Response.json({ error: '无法读取原文。' }, { status: 502 })
  if (!existing.data || existing.data.archived_at) return Response.json({ error: '原文已删除或移入回收站。' }, { status: 404 })
  if (Date.parse(existing.data.updated_at) !== Date.parse(source.version)) {
    return Response.json({ error: '原文已更新，请重新下载最新稿件后再修改。' }, { status: 409 })
  }

  let patch
  try {
    patch = articleRevisionPatch(existing.data, input.title.trim(), input.body.trim())
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : '稿件校验失败。' }, { status: 422 })
  }
  if (!Object.keys(patch).length) return Response.json({ changed: false })

  const update = table.update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', source.id).eq('updated_at', existing.data.updated_at)
  if (Object.hasOwn(existing.data, 'archived_at')) update.is('archived_at', null)
  const saved = await update.select('id').maybeSingle()
  if (saved.error) return Response.json({ error: '无法更新原文，请重试。' }, { status: 502 })
  if (!saved.data) return Response.json({ error: '原文在保存前已被修改，请重新下载。' }, { status: 409 })
  if (existing.data.status === 'published') await notifyFrontendRevalidate('article-import-update')
  return Response.json({ changed: true })
}
