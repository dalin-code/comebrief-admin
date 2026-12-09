import assert from 'node:assert/strict'
import test from 'node:test'

const origin = new URL(process.env.COMEBRIEF_TEST_ORIGIN || 'http://127.0.0.1:3001')
if (!['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname) || origin.protocol !== 'http:') {
  throw new Error('后台冒烟测试只接受本机 HTTP 预览地址。')
}

const pages = [
  ['/admin', '运营工作台'],
  ['/admin/content-library?type=quizzes', '内容库'],
  ['/admin/publish-queue?status=attention', '发布队列'],
]

function get(path) {
  return fetch(new URL(path, origin), { redirect: 'manual', signal: AbortSignal.timeout(15_000) })
}

for (const [path, name] of pages) {
  test(`${name} · 登录验证前只展示加载界面`, async () => {
    const response = await get(path)
    assert.equal(response.status, 200, path)
    const page = await response.text()
    assert.match(page, /AURA SECURITY BOUNDARY SYNCING/)
    assert.ok(!page.includes(`>${name}<`), `登录前提前渲染了页面标题 ${name}`)
  })
}

test('样例模式下的发布队列接口拒绝访问真实队列', async () => {
  const response = await get('/api/admin/publish-queue')
  assert.equal(response.status, 403)
  assert.equal((await response.json()).error, '样例预览仅使用本地数据')
})
