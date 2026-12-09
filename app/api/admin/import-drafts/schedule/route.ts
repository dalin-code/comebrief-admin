import type { NextRequest } from 'next/server'
import { authorizeContentAdmin } from '@/lib/authorizeContentAdmin'
import { scheduledImport } from '@/lib/importSchedule'

export async function POST(request: NextRequest) {
  const client = await authorizeContentAdmin(request)
  if (client instanceof Response) return client
  const multipart = request.headers.get('content-type')?.startsWith('multipart/form-data')
  const form = multipart ? await request.formData().catch(() => null) : null
  const input = multipart ? form && Object.fromEntries(form) : await request.json().catch(() => null)
  const time = typeof input?.time === 'string' ? Date.parse(input.time) : NaN
  const imported = typeof input?.id === 'string' && input.id.startsWith('local-')
  const coverType = input?.type ?? 'quizzes'
  if (typeof input?.id !== 'string' || (!imported && !multipart)
    || (multipart && coverType !== 'quizzes' && coverType !== 'stories')
    || !/^(?:local-)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.id)
    || typeof input.version !== 'string' || !Number.isFinite(Date.parse(input.version))
    || !Number.isFinite(time) || time <= Date.now()) {
    return Response.json({ error: '请先保存云端草稿，并选择有效的未来发布时间。' }, { status: 400 })
  }
  const { data: record, error } = imported
    ? await client.from('admin_import_drafts').select('id,type,title,body').eq('id', input.id).eq('updated_at', input.version).is('archived_at', null).maybeSingle()
    : await client.from(coverType).select('*').eq('id', input.id).eq('updated_at', input.version).eq('status', 'draft').maybeSingle()
  if (error) return Response.json({ error: '读取云端草稿失败，请重试。' }, { status: 502 })
  if (!record || record.archived_at) return Response.json({ error: '草稿已修改、排期或删除，请重新打开后再排期。' }, { status: 409 })
  const draft = imported ? record : { ...record, id: 'local-' + record.id, type: coverType, body: JSON.stringify(record.raw_data ?? {}) }
  if (multipart && draft.type !== coverType) return Response.json({ error: '封面分类与草稿不匹配。' }, { status: 400 })
  const scheduledAt = new Date(time).toISOString()
  let payload: { id: string; scheduled_at: string; raw_data?: Record<string, unknown>; cover_url?: string }
  try {
    if (!imported && coverType === 'stories') {
      const chapters = record.raw_data?.chapters ?? record.raw_data?.episodes
      if (Array.isArray(chapters) && chapters.length
        ? chapters.some(chapter => !String(chapter?.content_text || chapter?.content || '').trim())
        : !String(record.content || '').trim()) throw new Error('请补齐故事章节正文。')
      payload = { id: record.id, scheduled_at: scheduledAt, raw_data: record.raw_data }
    } else payload = scheduledImport(draft, scheduledAt)
  }
  catch (cause) {
    return Response.json({ error: cause instanceof Error ? cause.message : '稿件校验失败。' }, { status: 422 })
  }
  let coverPath: string | undefined
  if (multipart) {
    const cover = form?.get('cover')
    if (!(cover instanceof File) || !cover.size || cover.size > 4 * 1024 * 1024) {
      return Response.json({ error: '请选择不超过 4 MB 的封面。' }, { status: 400 })
    }
    const signature = Buffer.from(await cover.slice(0, 12).arrayBuffer())
    const image = signature.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'png'
      : signature.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ? 'jpeg'
      : signature.toString('ascii', 0, 4) === 'RIFF' && signature.toString('ascii', 8, 12) === 'WEBP' ? 'webp'
      : null
    if (!image) return Response.json({ error: '封面必须是 PNG、JPEG 或 WebP 图片。' }, { status: 422 })
    if (imported) {
      const existing = await client.from(coverType).select('id').eq('id', payload.id).maybeSingle()
      if (existing.error) return Response.json({ error: '读取排期记录失败，请重试。' }, { status: 502 })
      if (existing.data) return Response.json({ error: '这篇稿件已经排期，请到发布队列查看。' }, { status: 409 })
    }
    coverPath = `covers/${coverType === 'stories' ? 'story' : 'quiz'}-${payload.id}-${crypto.randomUUID()}.${image}`
    const bucket = client.storage.from('aura')
    const uploaded = await bucket.upload(coverPath, cover, { contentType: `image/${image}` })
    if (uploaded.error) return Response.json({ error: '封面上传失败，测验未排期。' }, { status: 502 })
    const url = bucket.getPublicUrl(coverPath).data.publicUrl
    payload = { ...payload, cover_url: url, raw_data: { ...payload.raw_data, cover_url: url } }
  }
  const table = client.from(draft.type)
  const result = imported
    ? await table.insert(payload).select('id').single()
    : await table.update({
      status: 'scheduled', active: false, scheduled_at: payload.scheduled_at, published_at: null,
      cover_url: payload.cover_url, raw_data: { ...record.raw_data, cover_url: payload.cover_url },
    }).eq('id', input.id).eq('status', 'draft').eq('updated_at', input.version).select('id').maybeSingle()
  if (result.error?.code && coverPath) await client.storage.from('aura').remove([coverPath])
  if (result.error?.code === '23505') {
    return Response.json({ error: '这份稿件已生成发布记录。请在发布队列查看或修改排期。' }, { status: 409 })
  }
  if (result.error) {
    console.error('[import-schedule]', result.error.code)
    return Response.json({ error: '写入发布队列失败，请重试。' }, { status: 502 })
  }
  if (!result.data) {
    if (coverPath) await client.storage.from('aura').remove([coverPath])
    return Response.json({ error: '草稿状态已变化，请刷新后再排期。' }, { status: 409 })
  }
  return Response.json({ id: result.data.id }, { status: 201 })
}
