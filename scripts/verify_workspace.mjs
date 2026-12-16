// Run with scripts/verify_workspace.py. The launcher owns the server and database.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const require = createRequire(resolve('frontend/package.json'))
const { chromium, expect } = require('@playwright/test')
const port = Number(process.argv[2])
assert(Number.isInteger(port) && port > 0 && port < 65536 && process.env.STUDY_CHECK_ID)
const baseURL = 'http://127.0.0.1:' + port
const channel = process.env.PW_CHANNEL ?? 'chrome'
const browser = await chromium.launch(channel === 'chromium' ? {} : { channel })

try {
  const page = await browser.newPage({ baseURL, viewport: { width: 1366, height: 860 } })
  page.setDefaultTimeout(7000)
  const failures = []
  page.on('pageerror', err => failures.push(err.message))
  page.on('response', r => {
    if (r.status() >= 400) failures.push([r.status(), r.url()])
  })
  const api = async path => {
    const response = await page.request.get('/api' + path)
    assert(response.ok(), path)
    return response.json()
  }
  assert.equal((await api('/test-workspace')).id, process.env.STUDY_CHECK_ID)
  assert.deepEqual((await api('/bank/questions')).questions, [])
  assert.deepEqual((await api('/attempts')).attempts, [])
  const role = (kind, name) => page.getByRole(kind, { name, exact: typeof name === 'string' })
  const button = name => role('button', name)
  const link = name => role('link', name)
  const visit = async path => {
    await page.goto(path)
    await expect(page.locator('main h1').first()).toBeVisible()
  }

  await visit('/')
  await visit('/materials')
  await button('导入资料').click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('input[type=file]').setInputFiles({
    name: '课堂笔记.md', mimeType: 'text/markdown',
    buffer: Buffer.from('倍数与翻番\n\n每翻一番，数量乘以 2。'),
  })
  await dialog.getByLabel('科目').fill('资料分析')
  await button('确认导入').click()
  await expect(dialog).toHaveCount(0)
  const [lesson] = (await api('/materials')).materials
  await visit('/materials/' + lesson.id)
  await button('下一段').click()
  await button('课段速记').click()
  await dialog.getByLabel('概念', { exact: true }).fill('倍数与翻番')
  await dialog.getByLabel('本人复述').fill('翻番的次数就是乘二的次数。')
  await button('保存速记').click()
  await link('在学习中心查看').click()
  await expect(page.locator('main')).toContainText('翻番的次数就是乘二的次数。')
  const { bookmarks } = await api('/materials/' + lesson.id)
  assert.equal(bookmarks[0].position, 2)
  assert(bookmarks[0].concept_id)

  await visit('/bank')
  await button('预览原创专项').click()
  const preview = role('region', '导入预览')
  await expect(preview).toContainText('增长率的比较基准')
  await expect(preview).not.toContainText('20% 用错了分母')
  assert.equal((await api('/bank/questions')).questions.length, 0)
  await button('确认入库').click()
  await expect(page.locator('.bank-row')).toHaveCount(24)
  assert.equal((await api('/bank/questions')).questions.length, 24)

  await visit('/knowledge')
  await page.getByLabel('搜索考点').fill('倍数与翻番')
  await button('倍数与翻番').click()
  const answer = page.getByLabel('我的回答', { exact: true })
  await answer.fill('4 倍，翻了 2 番。')
  await page.reload()
  await expect(answer).toHaveValue('4 倍，翻了 2 番。')
  await button('展开参考').click()
  await button('记得').click()
  await expect(page.locator('main')).toContainText('已自评')
  await button('加入明日计划').click()
  await expect(link(/查看明日计划/)).toBeVisible()
  await button('开始新题练习').click()
  await role('radio', '2 番').check()
  await button('正式交卷').click()
  await button('确认交卷').click()
  await expect(role('heading', '本次成绩')).toBeVisible()
  await link(/返回考点，确认作答方式/).click()
  await button('独立作答').click()
  const current = async () => (await api('/knowledge')).topics.find(t => t.topic === '倍数与翻番')
  await expect.poll(async () => (await current()).correct).toBe(1)
  const result = await current()
  assert.equal(result.attempted, 1)
  assert.equal(result.available, 2)
  assert.equal(result.history.length, 1)
  const [first] = (await api('/attempts')).attempts
  assert.equal(first.score, 1)
  assert.equal(first.max_score, 1)

  await visit('/practice/' + first.task_id)
  await button('生成规则复盘').click()
  const reflection = page.getByLabel('我的反思')
  const note = '先算两者之比，再写成 2 的乘方。'
  await reflection.fill(note)
  await button('保存订正').click()
  await expect(page.getByText('订正已保存。')).toBeVisible()
  await page.reload()
  await expect(reflection).toHaveValue(note)
  const saved = await api('/attempts/' + first.id)
  assert.equal(saved.review.source, 'rules')
  assert.equal(saved.review.items[0].reflection, note)
  assert.equal(saved.score, first.score)

  const match = await page.request.post('/api/search', { data: { query: note, scope: 'review' } })
  const [reviews] = (await match.json()).groups
  assert.equal(reviews.total, 1)
  assert.equal(reviews.results[0].url, '/practice/' + first.task_id + '?question=' + saved.results[0].question_id)

  const mixed = await (await page.request.post('/api/bank/imports/mixed')).json()
  const imported = await page.request.post('/api/bank/imports/' + mixed.id + '/commit')
  assert.equal((await imported.json()).added, 6)
  const essay = (await api('/bank/questions')).questions.find(q => q.qid === 'reading-05')
  const created = await page.request.post('/api/bank/practices', { data: { question_ids: [essay.id] } })
  const { task_id } = await created.json()
  await visit('/practice/' + task_id)
  const prose = '一、开放时间与需求错位。\n二、缺少线下预约渠道。'
  await role('textbox', '作答正文').fill(prose)
  await button('正式交卷').click()
  await button('确认交卷').click()
  await page.getByLabel('我的自评分').fill('4.5')
  await button('保存自评').click()
  await expect(page.getByText(/已自评.*\d{4}/).first()).toBeVisible()
  const written = await api('/attempts/' + (await api('/tasks/' + task_id)).task.attempt_id)
  assert.equal(written.score, null)
  assert.equal(written.answers[essay.id], prose)
  assert.equal(written.results[0].self_assessment.score, 4.5)
  const week = await api('/reports/week')
  const total = key => week.current.days.reduce((n, day) => n + day[key], 0)
  assert.equal(total('written'), 1)
  assert.equal(total('objective_total'), 1)
  assert.equal(total('independent_correct'), 1)

  for (const width of [1366, 390, 320]) {
    await page.setViewportSize({ width, height: 770 })
    for (const url of ['/', '/materials', '/learning', '/knowledge', '/bank', '/review', '/stats', '/time', '/plan']) {
      await visit(url)
      await expect(page.getByRole('alert')).toHaveCount(0)
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), url + ' @ ' + width)
    }
  }
  assert.deepEqual(failures, [])
  console.log('通过。课程、题库、自检、计划、独立答题、订正回查、申论原稿和自评、周报与三种屏宽。')
} finally {
  await browser.close()
}
