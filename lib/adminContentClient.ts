import { getFreshAccessToken } from '@/lib/clientAuth'
import { dayFormat, isQueuePreview, type QueueItem } from '@/lib/publishQueue'

export class ContentAdminPermissionError extends Error {}
export class ImportDraftsSchemaError extends Error {}
export class ContentTrashSchemaError extends Error {}

function sampleItems(now: number): QueueItem[] {
  const iso = (days: number, time: string) => new Date(`${dayFormat.format(now + days * 86_400_000)}T${time}:00+08:00`).toISOString()
  const titles = [
    '工作中，什么最能让你开心？', '给自己留一个无手机的星期日', '周二面摊的约定',
    '你在团队里扮演什么角色？', '工作消息里的微妙语气', '把一天还给自己',
    '你的性格是什么颜色？', '小鼠的茶桌对话', '三分钟整理你的注意力',
  ]
  return titles.map((title, index) => ({
    id: String(index + 1), title, type: (['quizzes', 'articles', 'stories'] as const)[index % 3],
    status: index < 5 || index === 8 ? 'scheduled' : index === 5 ? 'published' : 'draft',
    scheduled_at: index < 5 ? iso(1 + Math.floor(index / 2), index % 2 === 0 ? '09:00' : '19:30') : index === 8 ? iso(-1, '09:00') : null,
    published_at: index === 5 ? iso(0, '07:00') : null,
    publish_error: index === 8 ? '样例：发布任务未完成。请检查内容后重新安排。' : null,
  }))
}

async function requestAdmin(path: string, method: string, body?: object) {
  const token = await getFreshAccessToken()
  if (!token) throw new Error('登录已过期，请重新登录')
  const response = await fetch(path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  }).catch(() => { throw new Error('无法连接后台服务，请确认服务已启动后重试。') })
  if (response.status === 401) throw new Error('登录已过期，请重新登录。')
  const data = await response.json().catch(() => { throw new Error('后台返回异常，请稍后重试。') })
  if (response.status === 403 || data.code === 'CONTENT_ADMIN_UNCONFIGURED') {
    throw new ContentAdminPermissionError(data.error || '当前账号没有访问权限')
  }
  if (data.code === 'IMPORT_DRAFTS_SCHEMA_MISSING') throw new ImportDraftsSchemaError(data.error)
  if (data.code === 'CONTENT_TRASH_SCHEMA_MISSING') throw new ContentTrashSchemaError(data.error)
  if (!response.ok) throw new Error(data.error || '操作失败，请重试')
  return data
}


export function requestQueue(body?: object, search = '') {
  return requestAdmin('/api/admin/publish-queue' + search, body ? 'PATCH' : 'GET', body)
}

export function requestImportDrafts(body?: object, search = '') {
  return requestAdmin('/api/admin/import-drafts' + search, body ? 'PUT' : 'GET', body)
}

export async function loadContentItems(): Promise<QueueItem[]> {
  if (isQueuePreview) {
    const saved = sessionStorage.getItem('comebrief-queue-preview')
    const items: QueueItem[] = saved ? JSON.parse(saved) : sampleItems(Date.now())
    const restored: string[] = JSON.parse(localStorage.getItem('comebrief-preview-restored') || '[]')
    return items.map(item => restored.includes(item.id)
      ? { ...item, status: 'draft', scheduled_at: null, published_at: null, publish_error: null }
      : item)
  }
  return (await requestQueue()).items
}

export function scheduleImportDraft(id: string, version: string, time: string, cover?: File, type: 'quizzes' | 'stories' = 'quizzes') {
  if (cover) {
    const form = new FormData()
    form.set('id', id)
    form.set('version', version)
    form.set('time', time)
    form.set('cover', cover)
    form.set('type', type)
    return requestAdmin('/api/admin/import-drafts/schedule', 'POST', form)
  }
  return requestAdmin('/api/admin/import-drafts/schedule', 'POST', { id, version, time })
}

export function applyArticleRevision(source: { id: string; version: string }, title: string, body: string) {
  return requestAdmin('/api/admin/article-revisions', 'POST', { source, title, body })
}
