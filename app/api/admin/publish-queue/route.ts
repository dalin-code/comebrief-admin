import { notifyFrontendRevalidate } from '@/lib/revalidateFrontend'
import type { NextRequest } from 'next/server'
import { authorizeContentAdmin as authorize } from '@/lib/authorizeContentAdmin'
import { contentTypes, type ContentType, type QueueItem } from '@/lib/publishQueue'
import { articleCategoryList } from '@/lib/categoryNames'
import { quizCategories } from '@/lib/quizStudio'

const types = Object.keys(contentTypes) as ContentType[]
const schemaRetryMs = 60_000
const missingArchiveUntil = new Map<ContentType, number>()
const missingPublishErrorUntil = new Map<ContentType, number>()
const missingCategoriesUntil = new Map<ContentType, number>()

export async function GET(request: NextRequest) {
  const client = await authorize(request)
  if (client instanceof Response) return client
  const trash = request.nextUrl.searchParams.get('trash') === '1'
  try {
    const type = request.nextUrl.searchParams.get('type') as ContentType
    const id = request.nextUrl.searchParams.get('id')
    if (type || id) {
      if (!types.includes(type) || !id) return Response.json({ error: '内容编号或类型无效' }, { status: 400 })
      const { data: row, error } = await client.from(type).select('*').eq('id', id).maybeSingle()
      if (error) throw error
      if (!row) return Response.json({ error: '内容不存在' }, { status: 404 })
      if (type === 'articles') {
        const { articleExportBody } = await import('@/lib/articleTransfer')
        const source = row.updated_at && !row.archived_at ? { id: row.id, version: row.updated_at } : undefined
        return Response.json({ body: articleExportBody(row), source }, { headers: { 'Cache-Control': 'no-store' } })
      }
      let body = row.content_md || row.content_html || row.content || ''
      if (type === 'stories') {
        const chapters = row.raw_data?.chapters ?? row.raw_data?.episodes
        if (Array.isArray(chapters) && chapters.length) {
          body = chapters.map((chapter, index) =>
            `## ${chapter.title || `第 ${index + 1} 章`}\n\n${chapter.content_text || chapter.content || ''}`).join('\n\n')
        }
      }
      if (type === 'quizzes' && row.raw_data) {
        body = '```json\n' + JSON.stringify(row.raw_data, null, 2) + '\n```'
      }
      return Response.json({ body }, { headers: { 'Cache-Control': 'no-store' } })
    }
    const groups = await Promise.all(types.map(async type => {
      const rows: QueueItem[] = []
      const pageSize = 200
      for (let from = 0; ; from += pageSize) {
        const columns = 'id,title,status,scheduled_at,published_at,updated_at'
        const read = (withError: boolean, withTrash: boolean, withCategories: boolean) => {
          const query = client.from(type).select(columns + (withError ? ',publish_error' : '') + (withCategories ? ',category,categories' : ''))
          if (withTrash) {
            if (trash) query.not('archived_at', 'is', null)
            else query.is('archived_at', null)
          }
          return query.order('id').range(from, from + pageSize - 1)
            .overrideTypes<(Omit<QueueItem, 'type' | 'categories'> & { category?: unknown; categories?: unknown })[], { merge: false }>()
        }
        let withError = (missingPublishErrorUntil.get(type) ?? 0) <= Date.now()
        let withTrash = trash || (missingArchiveUntil.get(type) ?? 0) <= Date.now()
        let withCategories = type !== 'stories' && (missingCategoriesUntil.get(type) ?? 0) <= Date.now()
        let result = await read(withError, withTrash, withCategories)
        while (result.error?.code === '42703') {
          if (withError && result.error.message.includes('publish_error')) {
            withError = false
            missingPublishErrorUntil.set(type, Date.now() + schemaRetryMs)
          } else if (!trash && withTrash && result.error.message.includes('archived_at')) {
            withTrash = false
            missingArchiveUntil.set(type, Date.now() + schemaRetryMs)
          } else if (withCategories && /\b(?:category|categories)\b/.test(result.error.message)) {
            withCategories = false
            missingCategoriesUntil.set(type, Date.now() + schemaRetryMs)
          } else break
          result = await read(withError, withTrash, withCategories)
        }
        const { data, error } = result
        if (error) throw error
        rows.push(...data.map(({ id, title, status, scheduled_at, published_at, publish_error, updated_at, category, categories }) => ({
          type, id: String(id), title, status, scheduled_at, published_at, publish_error, updated_at,
          categories: type === 'articles' ? articleCategoryList({ category, categories })
            : type === 'quizzes' ? quizCategories({ categories: [
              ...quizCategories({ categories }), ...quizCategories({ categories: category }),
            ] }) : [],
        })))
        if (data.length < pageSize) return rows
      }
    }))
    return Response.json({ items: groups.flat() }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (trash && error && typeof error === 'object' && 'code' in error && error.code === '42703'
      && 'message' in error && String(error.message).includes('archived_at')) {
      return Response.json({ error: '云端回收站尚未初始化。', code: 'CONTENT_TRASH_SCHEMA_MISSING' }, { status: 503 })
    }
    console.error('[publish-queue] load', error)
    return Response.json({ error: '读取内容失败，请重试' }, { status: 502 })
  }
}

export async function PATCH(request: NextRequest) {
  const client = await authorize(request)
  if (client instanceof Response) return client
  const body = await request.json().catch(() => null)
  if (body && types.includes(body.type) && typeof body.id === 'string' && body.id
    && (body.action === 'trash' || body.action === 'restore')) {
    const restore = body.action === 'restore'
    const query = client.from(body.type).update({
      archived_at: restore ? null : new Date().toISOString(),
      status: 'draft', ...(body.type === 'articles' ? {} : { active: false }), scheduled_at: null, published_at: null,
    }).eq('id', body.id)
    if (restore) query.not('archived_at', 'is', null)
    else query.is('archived_at', null)
    const { data, error } = await query.select('id,title,status,scheduled_at,published_at').maybeSingle()
    if (error) return Response.json({ error: '回收站操作失败，请检查数据库迁移后重试。' }, { status: 502 })
    if (data && !restore) await notifyFrontendRevalidate('content-trash')
    return data ? Response.json({ item: { ...data, type: body.type } }) : Response.json({ error: '内容状态已变化，请刷新重试。' }, { status: 409 })
  }
  if (!body || !types.includes(body.type) || typeof body.id !== 'string' || !body.id ||
    (body.status !== 'scheduled' && !(body.status === 'draft' && body.time !== null)) ||
    !(body.previousTime === null || (typeof body.previousTime === 'string' && Number.isFinite(Date.parse(body.previousTime)))) ||
    !(body.time === null || (typeof body.time === 'string' && Date.parse(body.time) > Date.now()))) {
    return Response.json({ error: '请选择有效的未来发布时间' }, { status: 400 })
  }
  const status = body.time === null ? 'draft' : 'scheduled'
  const scheduled_at = body.time === null ? null : new Date(body.time).toISOString()
  const fields = { status, scheduled_at, ...(body.type === 'articles' ? {} : { active: false }) }
  const update = (clearError: boolean) => {
    const query = client.from(body.type).update(clearError ? { ...fields, publish_error: null } : fields)
      .eq('id', body.id).eq('status', body.status)
    return (body.previousTime === null
      ? query.is('scheduled_at', null)
      : query.eq('scheduled_at', body.previousTime)).select('id').maybeSingle()
  }
  let result = await update(true)
  if (result.error?.code === 'PGRST204' && result.error.message.includes('publish_error')) result = await update(false)
  if (result.error) {
    console.error('[publish-queue] update', result.error)
    return Response.json({ error: '保存排期失败，请重试' }, { status: 502 })
  }
  if (!result.data) return Response.json({ error: '这条内容的状态已变化，请刷新后再试' }, { status: 409 })
  await notifyFrontendRevalidate('publish-queue-schedule')
  return Response.json({ status, scheduled_at, publish_error: null })
}
