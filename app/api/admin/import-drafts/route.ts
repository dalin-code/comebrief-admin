import type { NextRequest } from 'next/server'
import { authorizeContentAdmin } from '@/lib/authorizeContentAdmin'
import { contentTypes } from '@/lib/publishQueue'

const fields = 'id,type,title,body,updated_at'
const unavailable = (error?: { code?: string }) => error?.code === 'PGRST205' || error?.code === '42P01'
  ? Response.json({ error: '云端草稿尚未初始化，稿件未保存。请保留原文件，待云端启用后重试。', code: 'IMPORT_DRAFTS_SCHEMA_MISSING' }, { status: 503 })
  : Response.json({ error: '云端草稿暂不可用，请保留原稿后重试。' }, { status: 503 })

export async function GET(request: NextRequest) {
  const client = await authorizeContentAdmin(request)
  if (client instanceof Response) return client
  const trash = request.nextUrl.searchParams.get('trash') === '1'
  const params = request.nextUrl.searchParams
  const id = params.get('id')
  const selection = params.get('summary') === '1' ? 'id,type,title,updated_at' : fields
  const table = client.from('admin_import_drafts')
  const query = table.select(selection)
  if (id) query.eq('id', id)
  if (trash) query.not('archived_at', 'is', null)
  else query.is('archived_at', null)
  let { data, error } = await query.order('updated_at', { ascending: false })
  if (!trash && error?.code === '42703') {
    const fallback = table.select(selection)
    if (id) fallback.eq('id', id)
    const result = await fallback.order('updated_at', { ascending: false })
    data = result.data
    error = result.error
  }
  return error ? unavailable(error) : Response.json({ drafts: data }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function PUT(request: NextRequest) {
  const client = await authorizeContentAdmin(request)
  if (client instanceof Response) return client
  const draft = await request.json().catch(() => null)
  if (draft && (draft.action === 'trash' || draft.action === 'restore') && typeof draft.id === 'string') {
    const restore = draft.action === 'restore'
    const query = client.from('admin_import_drafts').update({
      archived_at: restore ? null : new Date().toISOString(), updated_at: new Date().toISOString(),
    }).eq('id', draft.id)
    if (restore) query.not('archived_at', 'is', null)
    else query.is('archived_at', null)
    const { data, error } = await query.select(fields).maybeSingle()
    if (error) return unavailable(error)
    return data ? Response.json({ draft: data }) : Response.json({ error: '草稿状态已变化，请刷新重试。' }, { status: 409 })
  }
  if (!draft || typeof draft.id !== 'string' || !/^local-[0-9a-f-]{36}$/i.test(draft.id)
    || typeof draft.type !== 'string' || !Object.hasOwn(contentTypes, draft.type)
    || typeof draft.title !== 'string' || !draft.title.trim() || draft.title.length > 500
    || typeof draft.body !== 'string' || !draft.body.trim() || Buffer.byteLength(draft.body) > 10 * 1024 * 1024
    || (draft.updated_at != null && (typeof draft.updated_at !== 'string' || !Number.isFinite(Date.parse(draft.updated_at))))) {
    return Response.json({ error: '稿件格式无效，或超过大小限制。' }, { status: 400 })
  }

  const table = client.from('admin_import_drafts')
  const values = { title: draft.title.trim(), body: draft.body }
  const query = draft.updated_at
    ? table.update({ ...values, updated_at: new Date().toISOString() }).eq('id', draft.id).eq('type', draft.type).eq('updated_at', draft.updated_at).is('archived_at', null)
    : table.insert({ ...values, id: draft.id, type: draft.type })
  const { data, error } = await query.select(fields).maybeSingle()
  if (error?.code === '23505' && !draft.updated_at) {
    const existing = await table.select(fields).eq('id', draft.id).eq('type', draft.type).is('archived_at', null).maybeSingle()
    if (existing.data?.title === values.title && existing.data.body === values.body) {
      return Response.json({ draft: existing.data })
    }
  }
  if (error?.code === '23505' || (!error && !data)) {
    return Response.json({ error: '草稿已在其他页面保存。请导出当前编辑稿或重新打开最新版本。' }, { status: 409 })
  }
  return error ? unavailable(error) : Response.json({ draft: data })
}
