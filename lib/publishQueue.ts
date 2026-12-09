export const contentTypes = {
  articles: { label: 'Briefs', list: '/admin/trends', editor: '/admin/trends/edit' },
  quizzes: { label: 'Quizzes', list: '/admin/quiz-studio', editor: '/admin/quizzes/create' },
  stories: { label: 'Stories', list: '/admin/stories', editor: '/admin/stories/create' },
} as const

export type ContentType = keyof typeof contentTypes
export type QueueItem = {
  id: string
  type: ContentType
  title: string
  categories?: string[]
  status: 'draft' | 'scheduled' | 'published' | null
  scheduled_at: string | null
  published_at: string | null
  publish_error?: string | null
  updated_at?: string | null
}
export const stateLabels = {
  draft: '草稿',
  scheduled: '待发布',
  due: '待确认发布',
  published: '已发布',
  failed: '发布异常',
}
export function queueItemTime(item: QueueItem) {
  if (item.status === 'draft') return null
  const dates = item.status === 'scheduled' ? [item.scheduled_at] : [item.published_at, item.scheduled_at]
  for (const date of dates) {
    if (date && Number.isFinite(Date.parse(date))) return new Date(date).toISOString()
  }
  return null
}

export function queueState(item: QueueItem, now = Date.now()): keyof typeof stateLabels {
  if (item.status === 'scheduled') {
    const time = queueItemTime(item)
    if (item.publish_error || !time) return 'failed'
    return Date.parse(time) <= now ? 'due' : 'scheduled'
  }
  return item.status === 'draft' ? 'draft' : 'published'
}

export const isQueuePreview = process.env.NODE_ENV === 'development'
  && process.env.NEXT_PUBLIC_QUEUE_PREVIEW === '1'


export const dayFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
})
export const timeFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
