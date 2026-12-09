import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) return nextResolve(new URL('../' + specifier.slice(2) + '.ts', import.meta.url).href, context)
    return nextResolve(specifier, context)
  },
})

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'https://comebrief-test.invalid',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-public-key',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  NEXT_PUBLIC_QUEUE_PREVIEW: '0',
  QUEUE_ADMIN_USER_IDS: 'test-admin',
  CRON_SECRET: 'test-cron-secret',
  TELEGRAM_BOT_TOKEN: '',
  TELEGRAM_CHANNEL_ID: '',
  NEXT_PUBLIC_SITE_URL: 'https://preview.comebrief-test.invalid',
  INDEXNOW_KEY: 'test-indexnow-key',
})

function request(path: string, init?: RequestInit) {
  const url = new URL(path, 'http://localhost:3001')
  return Object.assign(new Request(url, init), { nextUrl: url }) as unknown as import('next/server').NextRequest
}

const queue = await import('../app/api/admin/publish-queue/route.ts')
const draft = await import('../app/api/admin/articles/draft/route.ts')
const cron = await import('../app/api/cron/publish/route.ts')
const adminHeaders = { Authorization: 'Bearer test-admin-token', 'Content-Type': 'application/json' }

function stubBackend(t: import('node:test').TestContext, handler: (url: URL, init: RequestInit) => Response) {
  const fake = t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input)
    if (url.href === 'https://api.indexnow.org/indexnow') {
      assert.equal(init.method, 'POST')
      for (const target of JSON.parse(String(init.body)).urlList) {
        assert.equal(new URL(target).origin, 'https://preview.comebrief-test.invalid')
      }
      return new Response(null, { status: 200 })
    }
    assert.equal(url.origin, 'https://comebrief-test.invalid', '联调仅使用模拟服务')
    if (url.pathname === '/auth/v1/user') {
      const token = new Headers(init.headers).get('authorization')
      return Response.json({ id: token === 'Bearer test-admin-token' ? 'test-admin' : 'test-user' })
    }
    return handler(url, init)
  })
  return fake
}

test('publish queue rejects users outside the admin allowlist', async t => {
  const fake = stubBackend(t, () => { throw new Error('不应访问内容表') })
  const res = await queue.GET(request('/api/admin/publish-queue', { headers: { Authorization: 'Bearer test-user-token' } }))
  assert.equal(res.status, 403)
  assert.equal(fake.mock.callCount(), 1)
})

test('rescheduling preserves state and rejects a stale edit', async t => {
  const original = '2025-01-01T00:00:00.000Z'
  const future = new Date(Date.now() + 86_400_000).toISOString()
  let date = original
  stubBackend(t, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/stories')
    assert.equal(init.method, 'PATCH')
    assert.equal(url.searchParams.get('status'), 'eq.scheduled')
    if (url.searchParams.get('scheduled_at') !== 'eq.' + date) return Response.json(null)
    const patch = JSON.parse(String(init.body))
    assert.equal(patch.status, 'scheduled')
    assert.equal(patch.active, false)
    assert.equal(patch.publish_error, null)
    date = patch.scheduled_at
    return Response.json({ id: 'story-fixture' })
  })
  const send = () => queue.PATCH(request('/api/admin/publish-queue', {
    method: 'PATCH', headers: adminHeaders,
    body: JSON.stringify({ type: 'stories', id: 'story-fixture', status: 'scheduled', previousTime: original, time: future }),
  }))
  assert.equal((await send()).status, 200)
  assert.equal(date, future)
  assert.equal((await send()).status, 409)
})

test('cron dry-run checks the due backlog without updates or notifications', async t => {
  stubBackend(t, (url, init) => {
    assert.equal(init.method, 'GET')
    assert.equal(url.searchParams.get('status'), 'eq.scheduled')
    assert.match(url.searchParams.get('scheduled_at') || '', /^not\.is\.null$/)
    return Response.json(url.pathname.endsWith('/stories') ? [{ id: 'story-fixture', scheduled_at: '2025-01-01T00:00:00Z' }] : [])
  })
  const response = await cron.GET(request('/api/cron/publish?dry=1', { headers: { Authorization: 'Bearer test-cron-secret' } }))
  assert.equal(response.status, 200)
  const data = await response.json()
  assert.deepEqual(data.results.find(r => r.table === 'stories').would_publish, ['story-fixture'])
  assert.equal(data.telegram, null)
  assert.equal(data.indexnow, null)
})

test('cron reports an individual publish failure instead of returning success', async t => {
  let recorded = false
  stubBackend(t, (url, init) => {
    if (init.method === 'GET') return Response.json(url.pathname.endsWith('/stories') ? [{ id: 'broken-story', scheduled_at: '2025-01-01T00:00:00Z' }] : [])
    const patch = JSON.parse(String(init.body))
    if (patch.status === 'published') {
      assert.equal(patch.active, true)
      return Response.json({ message: 'fixture write failed', code: 'TEST' }, { status: 400 })
    }
    assert.match(patch.publish_error, /失败/)
    recorded = true
    return new Response(null, { status: 204 })
  })
  const response = await cron.POST(request('/api/cron/publish', { method: 'POST', headers: { Authorization: 'Bearer test-cron-secret' } }))
  assert(recorded)
  const data = await response.json()
  assert.equal(data.ok, false)
  assert.equal(response.status, 502)
  assert.equal(data.errors[0].id, 'broken-story')
})

test('the existing article draft endpoint writes a draft with no publication time', async t => {
  stubBackend(t, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/articles')
    assert.equal(init.method, 'POST')
    const body = JSON.parse(String(init.body))
    assert.equal(body.status, 'draft')
    assert.equal(body.published_at, undefined)
    assert.match(body.content_zh_html, /测试内容/)
    return Response.json({ id: 'draft-fixture', status: 'draft', title: body.title }, { status: 201 })
  })
  const res = await draft.POST(request('/api/admin/articles/draft', {
    method: 'POST', headers: adminHeaders,
    body: JSON.stringify({ title: '临时联调稿', content_zh_html: '<p>测试内容。</p>' }),
  }))
  assert.equal(res.status, 200)
  assert.equal((await res.json()).data.status, 'draft')
})

test('a due Story becomes active and a second cron run does not publish it twice', async t => {
  const scheduled = '2025-01-01T00:00:00Z'
  let published = false
  let writes = 0
  stubBackend(t, (url, init) => {
    if (!url.pathname.endsWith('/stories')) return Response.json([])
    if (init.method === 'GET') {
      if (url.searchParams.get('select') === 'id,slug') return Response.json([])
      return Response.json(published ? [] : [{ id: 'story-fixture', scheduled_at: scheduled }])
    }
    writes++
    assert.equal(url.searchParams.get('scheduled_at'), 'eq.' + scheduled)
    assert.deepEqual(JSON.parse(String(init.body)), {
      status: 'published', active: true, published_at: scheduled, publish_error: null,
    })
    published = true
    return Response.json([{ id: 'story-fixture' }])
  })
  const run = () => cron.POST(request('/api/cron/publish', { method: 'POST', headers: { Authorization: 'Bearer test-cron-secret' } }))
  const first = await run()
  assert.equal(first.status, 200)
  assert.equal((await first.json()).updated.stories, 1)
  const second = await run()
  assert.equal(second.status, 200)
  assert.equal((await second.json()).updated.stories, 0)
  assert.equal(writes, 1)
})

test('moving a scheduled story to trash clears its release and restoration keeps it a draft', async t => {
  let archived = false
  stubBackend(t, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/stories')
    const patch = JSON.parse(String(init.body))
    assert.equal(patch.status, 'draft')
    assert.equal(patch.active, false)
    assert.equal(patch.scheduled_at, null)
    assert.equal(patch.published_at, null)
    assert.equal(url.searchParams.get('archived_at'), archived ? 'not.is.null' : 'is.null')
    archived = patch.archived_at !== null
    return Response.json({ id: 'story-fixture' })
  })
  const move = (action: string) => queue.PATCH(request('/api/admin/publish-queue', {
    method: 'PATCH', headers: adminHeaders,
    body: JSON.stringify({ type: 'stories', id: 'story-fixture', action }),
  }))
  assert.equal((await move('trash')).status, 200)
  assert.equal(archived, true)
  assert.equal((await move('restore')).status, 200)
  assert.equal(archived, false)
})

test('saved import is converted to a scheduled Story through the admin endpoint', async t => {
  const { POST } = await import('../app/api/admin/import-drafts/schedule/route.ts')
  const id = 'local-643dbfea-20bf-4f39-bdc1-de4db101be79'
  const version = '2025-01-01T00:00:00.000Z'
  const time = new Date(Date.now() + 86_400_000).toISOString()
  stubBackend(t, (url, init) => {
    if (url.pathname.endsWith('/admin_import_drafts')) {
      assert.equal(url.searchParams.get('updated_at'), 'eq.' + version)
      assert.equal(url.searchParams.get('archived_at'), 'is.null')
      return Response.json({ id, title: 'Test Story', type: 'stories', body: '## Chapter 1\n\nTest content.' })
    }
    assert.equal(url.pathname, '/rest/v1/stories')
    const payload = JSON.parse(String(init.body))
    assert.equal(payload.id, id.slice(6))
    assert.equal(payload.status, 'scheduled')
    assert.equal(payload.active, false)
    assert.equal(payload.scheduled_at, time)
    assert.equal(payload.raw_data.chapters[0].content_text, 'Test content.')
    return Response.json({ id: payload.id })
  })
  const response = await POST(request('/api/admin/import-drafts/schedule', {
    method: 'POST', headers: adminHeaders, body: JSON.stringify({ id, version, time }),
  }))
  assert.equal(response.status, 201)
})

test('an existing draft can be scheduled from the queue', async t => {
  const future = new Date(Date.now() + 86_400_000).toISOString()
  stubBackend(t, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/articles')
    assert.equal(url.searchParams.get('status'), 'eq.draft')
    assert.equal(url.searchParams.get('scheduled_at'), 'is.null')
    assert.deepEqual(JSON.parse(String(init.body)), {
      status: 'scheduled', scheduled_at: future, publish_error: null,
    })
    return Response.json({ id: 'article-draft' })
  })
  const result = await queue.PATCH(request('/api/admin/publish-queue', {
    method: 'PATCH', headers: adminHeaders,
    body: JSON.stringify({ type: 'articles', id: 'article-draft', status: 'draft', previousTime: null, time: future }),
  }))
  assert.equal(result.status, 200)
  assert.equal((await result.json()).scheduled_at, future)
})

test('downloaded article can update the original, while an older version is rejected', async t => {
  const id = '74098231-5712-4c59-85ba-fbcc11c2f1c7'
  const version = '2026-10-01T00:00:00.000Z'
  const article = { id, updated_at: version, title: 'Draft', content_html: '<p>Old body</p>', content_zh_html: '<p>中文原稿</p>', status: 'draft' }
  const revisions = await import('../app/api/admin/article-revisions/route.ts')
  let stored = { ...article }
  stubBackend(t, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/articles')
    if (init.method === 'PATCH') {
      assert.equal(url.searchParams.get('updated_at'), 'eq.' + version)
      const patch = JSON.parse(String(init.body))
      assert.equal(patch.content_html, '<p>Updated <strong>body</strong></p>')
      assert.equal(patch.content_zh_html, undefined)
      assert.equal(patch.status, undefined)
      stored = { ...stored, ...patch }
      return Response.json({ id })
    }
    return Response.json(stored)
  })
  const exportResult = await queue.GET(request(`/api/admin/publish-queue?type=articles&id=${id}`, { headers: adminHeaders }))
  const exported = await exportResult.json()
  assert.deepEqual(exported.source, { id, version })
  const submit = () => revisions.POST(request('/api/admin/article-revisions', {
    method: 'POST', headers: adminHeaders,
    body: JSON.stringify({ ...exported, title: article.title, body: exported.body.replace('Old body', 'Updated <strong>body</strong>') }),
  }))
  assert.equal((await submit()).status, 200)
  assert.equal((await submit()).status, 409)
})

test('retrying an identical cloud draft returns the verified saved copy', async t => {
  const create = await import('../app/api/admin/import-drafts/route.ts')
  const draft = { id: 'local-74098231-5712-4c59-85ba-fbcc11c2f1c7', type: 'articles', title: 'Draft', body: 'Body' }
  const saved = { ...draft, updated_at: '2026-10-01T00:00:00.000Z' }
  stubBackend(t, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/admin_import_drafts')
    if (init.method === 'POST') return Response.json({ code: '23505' }, { status: 409 })
    assert.equal(url.searchParams.get('archived_at'), 'is.null')
    return Response.json(saved)
  })
  const response = await create.PUT(request('/api/admin/import-drafts', {
    method: 'PUT', headers: adminHeaders, body: JSON.stringify(draft),
  }))
  assert.equal(response.status, 200)
  assert.deepEqual((await response.json()).draft, saved)
})

test('queue list reuses a recent missing-column check on the next load', async t => {
  let archiveChecks = 0
  stubBackend(t, (url) => {
    if (url.searchParams.has('archived_at')) {
      archiveChecks++
      return Response.json({ code: '42703', message: 'column archived_at does not exist' }, { status: 400 })
    }
    return Response.json([])
  })
  const loadList = () => queue.GET(request('/api/admin/publish-queue', { headers: adminHeaders }))
  assert.equal((await loadList()).status, 200)
  assert.equal(archiveChecks, 3)
  assert.equal((await loadList()).status, 200)
  assert.equal(archiveChecks, 3)
})

test('a batch cover schedules the existing quiz with the uploaded image in both cover fields', async t => {
  const { POST } = await import('../app/api/admin/import-drafts/schedule/route.ts')
  const id = '643dbfea-20bf-4f39-bdc1-de4db101be79'
  const version = '2025-01-01T00:00:00.000Z'
  const time = new Date(Date.now() + 86_400_000).toISOString()
  const raw = { questions: [{ title: 'Choose', options: [{ text: 'A', score: 1 }, { text: 'B', score: 2 }] }],
    results: [{ title: 'Result', min_score: 1, max_score: 2 }] }
  let uploaded = false
  stubBackend(t, (url, init) => {
    if (url.pathname.startsWith('/storage/v1/object/aura/covers/')) {
      uploaded = true
      return Response.json({ Key: 'cover' })
    }
    assert.equal(url.pathname, '/rest/v1/quizzes')
    assert.equal(url.searchParams.get('status'), 'eq.draft')
    assert.equal(url.searchParams.get('updated_at'), 'eq.' + version)
    if (init.method !== 'PATCH') return Response.json({ id, title: 'Test quiz', raw_data: raw })
    assert.ok(uploaded)
    const patch = JSON.parse(String(init.body))
    assert.equal(patch.status, 'scheduled')
    assert.equal(patch.active, false)
    assert.equal(patch.scheduled_at, time)
    assert.match(patch.cover_url, /\/aura\/covers\/quiz-.*\.png$/)
    assert.equal(patch.raw_data.cover_url, patch.cover_url)
    return Response.json({ id })
  })
  const form = new FormData()
  form.set('id', id)
  form.set('version', version)
  form.set('time', time)
  form.set('cover', new File([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL9sAAAAASUVORK5CYII=', 'base64')], 'cover.png', { type: 'image/png' }))
  const response = await POST(request('/api/admin/import-drafts/schedule', {
    method: 'POST', headers: { Authorization: 'Bearer test-admin-token' }, body: form,
  }))
  assert.equal(response.status, 201, await response.text())
})

test('a batch cover schedules the existing story with the uploaded image in both cover fields', async t => {
  const { POST } = await import('../app/api/admin/import-drafts/schedule/route.ts')
  const id = '643dbfea-20bf-4f39-bdc1-de4db101be79'
  const version = '2025-01-01T00:00:00.000Z'
  const time = new Date(Date.now() + 86_400_000).toISOString()
  const raw = { chapters: [{ title: 'Chapter 1', content_text: '<p>Chapter body</p>', is_locked: true }] }
  let uploaded = false
  stubBackend(t, (url, init) => {
    if (url.pathname.startsWith('/storage/v1/object/aura/covers/')) {
      uploaded = true
      return Response.json({ Key: 'cover' })
    }
    assert.equal(url.pathname, '/rest/v1/stories')
    assert.equal(url.searchParams.get('status'), 'eq.draft')
    assert.equal(url.searchParams.get('updated_at'), 'eq.' + version)
    if (init.method !== 'PATCH') return Response.json({ id, title: 'Test story', raw_data: raw })
    assert.ok(uploaded)
    const patch = JSON.parse(String(init.body))
    assert.equal(patch.status, 'scheduled')
    assert.equal(patch.active, false)
    assert.equal(patch.scheduled_at, time)
    assert.match(patch.cover_url, /\/aura\/covers\/story-.*\.png$/)
    assert.equal(patch.raw_data.cover_url, patch.cover_url)
    assert.deepEqual(patch.raw_data.chapters, raw.chapters)
    return Response.json({ id })
  })
  const form = new FormData()
  form.set('id', id)
  form.set('version', version)
  form.set('time', time)
  form.set('type', 'stories')
  form.set('cover', new File([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL9sAAAAASUVORK5CYII=', 'base64')], 'cover.png', { type: 'image/png' }))
  const response = await POST(request('/api/admin/import-drafts/schedule', {
    method: 'POST', headers: { Authorization: 'Bearer test-admin-token' }, body: form,
  }))
  assert.equal(response.status, 201, await response.text())
})

test('queue returns saved topic categories separately from the content type', async t => {
  stubBackend(t, url => {
    const select = url.searchParams.get('select') ?? ''
    if (url.pathname.endsWith('/quizzes')) {
      assert.ok(select.includes(',category,categories'))
      return Response.json([{ id: 'quiz', title: 'Test', categories: ['Relationships'], category: 'relationships' }])
    }
    if (url.pathname.endsWith('/stories')) assert.ok(!select.includes('categories'))
    return Response.json([])
  })
  const response = await queue.GET(request('/api/admin/publish-queue', { headers: adminHeaders }))
  assert.equal(response.status, 200)
  const { items } = await response.json()
  assert.equal(items[0].type, 'quizzes')
  assert.deepEqual(items[0].categories, ['Relationships'])
})
