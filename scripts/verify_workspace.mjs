// Run with scripts/verify_workspace.py. The launcher owns the server and database.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { verifyMaterials } from './verify_materials.mjs'
import { verifyQuestionSources } from './verify_question_sources.mjs'
import { verifyScratch } from './verify_scratch.mjs'
import { verifyCourseNotes } from './verify_course_notes.mjs'
import { verifyWriting } from './verify_writing.mjs'
import { verifyTrash } from './verify_trash.mjs'
import { verifyArtworks } from './verify_artworks.mjs'
import { verifyCoursePractice } from './verify_course_practice.mjs'
import { verifyOutlines } from './verify_outlines.mjs'

const require = createRequire(resolve('frontend/package.json'))
const { chromium, expect } = require('@playwright/test')
const port = Number(process.argv[2])
assert(Number.isInteger(port) && port > 0 && port < 65536 && process.env.STUDY_CHECK_ID)
const baseURL = 'http://127.0.0.1:' + port
const channel = process.env.PW_CHANNEL ?? 'chrome'
const browser = await chromium.launch(channel === 'chromium' ? {} : { channel })

try {
  const context = await browser.newContext({ baseURL, viewport: { width: 1366, height: 860 } })
  context.setDefaultTimeout(7000)
  const failures = []
  context.on('page', tab => tab.on('pageerror', err => failures.push(err.message)))
  const diagnostics = []
  context.on('response', response => {
    if (response.status() < 400) return
    const error = {
      method: response.request().method(), status: response.status(),
      path: new URL(response.url()).pathname, source: new URL(response.frame().url()).pathname
    }
    failures.push(error)
    // Include the server error code without printing the answer, text, or body.
    diagnostics.push(response.json().then(json => { error.code = json.code }).catch(() => {}))
  })
  const page = await context.newPage()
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

  const dialog = page.getByRole('dialog')
  const saveCapture = async (entry, text, day) => {
    await button(entry).click()
    if (day) await dialog.getByLabel('记录日期').fill(day)
    await dialog.getByLabel('速记原话').fill(text)
    await button('保存速记').click()
    await expect(dialog).toHaveCount(0)
    const { items } = await api('/learning/captures?q=' + encodeURIComponent(text))
    assert.equal(items.length, 1)
    assert.equal(items[0].text, text)
    assert.equal(items[0].status, 'pending')
    return items[0]
  }

  await visit('/')
  await visit('/learning')
  const raw = await saveCapture('写速记', '为什么这里要除以上一期？')
  assert.equal(raw.context.kind, 'manual')
  assert.equal((await api('/learning')).concepts.length, 0)
  await link('速记收件箱').click()
  await page.reload()
  await page.getByLabel('搜索速记').fill('除以上一期')
  await expect(page.getByText(raw.text, { exact: true }).first()).toBeVisible()
  // The launcher explicitly disables the optional model in this temporary workspace.
  await button('本机分析').click()
  await expect.poll(async () => (await api('/learning/captures/' + raw.id)).version).toBeGreaterThan(raw.version)
  assert.equal((await api('/learning/captures/' + raw.id)).text, raw.text)
  await button('跳过').click()
  await expect.poll(async () => (await api('/learning/captures/' + raw.id)).status).toBe('skipped')
  await button('已跳过').click()
  await button('恢复').click()
  await expect.poll(async () => (await api('/learning/captures/' + raw.id)).status).toBe('pending')

  await visit('/materials')
  await button('导入资料').click()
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
  const clip = await saveCapture('课段速记', '翻两番是乘四，翻三番是乘八。')
  assert.equal(clip.context.material_id, lesson.id)
  assert.equal(clip.context.position, 2)
  assert.equal(clip.context.module, '资料分析')
  await button('课段速记').click()
  await button('详细录入').click()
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
  const questionNote = await saveCapture('本题速记', '先检查问的是几倍还是几番。')
  assert.equal(questionNote.context.kind, 'practice')
  // Organize captures in a second tab while the original question is still open.
  const inbox = await context.newPage()
  await inbox.goto('/learning')
  await inbox.getByRole('link', { name: '速记收件箱', exact: true }).click()
  for (const { text } of [questionNote, clip]) {
    await inbox.getByRole('article').filter({ hasText: text }).getByRole('checkbox').check()
  }
  await inbox.getByRole('button', { name: /批量整理/ }).click()
  const batch = inbox.getByRole('dialog')
  await expect(batch.getByLabel('内容', { exact: true })).toHaveCount(2)
  for (const [index, text] of (await batch.getByLabel('内容', { exact: true }).all()).entries()) {
    await batch.getByLabel('模块', { exact: true }).nth(index).fill('资料分析')
    await batch.getByLabel('概念', { exact: true }).nth(index).fill('倍数与翻番')
    await batch.getByLabel('类型', { exact: true }).nth(index).selectOption(
      (await text.inputValue()) === questionNote.text ? 'reflection' : 'tip')
  }
  await batch.getByRole('button', { name: '确认整理' }).click()
  await expect(batch).toHaveCount(0)
  await inbox.reload()
  await inbox.getByRole('button', { name: '已整理', exact: true }).click()
  await expect(inbox.getByRole('link', { name: /查看概念 · 倍数与翻番/ })).toHaveCount(2)
  await inbox.close()
  const related = (await api('/learning')).concepts.filter(t => t.concept === '倍数与翻番')
  assert.equal(related.length, 1)
  assert.equal(related[0].records.length, 3)
  const filed = (await api('/learning/captures?status=filed')).items
  assert.equal(filed.length, 2)
  for (const item of filed) {
    assert.equal(item.filed_entries[0].kind, item.id === questionNote.id ? 'reflection' : 'tip')
    assert.deepEqual(item.concept_ids, [related[0].id])
  }
  assert.deepEqual((await api('/learning/captures?status=pending')).items.map(c => c.id), [raw.id])
  await expect(role('radio', '2 番')).toBeChecked()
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
  assert.equal(questionNote.context.task_id, first.task_id)
  assert.equal(questionNote.context.question_id, saved.results[0].question_id)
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
  // Only the manually entered explanation counts as a retelling.
  assert.equal(total('retellings'), 1)
  assert.equal(total('written'), 1)
  assert.equal(total('objective_total'), 1)
  assert.equal(total('independent_correct'), 1)

  // Import a screenshot from this disposable session and check the stored original.
  await visit('/learning')
  const sample = await role('heading', '学习中心').screenshot()
  await button('写速记').click()
  await dialog.getByLabel('选择截图').setInputFiles({ name: '课堂截图.png', mimeType: 'image/png', buffer: sample })
  await expect(dialog.getByRole('img')).toBeVisible()
  await button('保存速记').click()
  await expect(dialog).toHaveCount(0)
  await link('速记收件箱').click()
  await expect(role('img', '原始截图')).toBeVisible()
  const attachment = (await api('/learning/captures?status=pending')).items.find(item => item.attachment_kind === 'image')
  const download = await page.request.get('/api/learning/captures/' + attachment.id + '/attachment')
  assert((await download.body()).equals(sample), '截图原件须完整保留')

  // A backdated note still links to the task after it moves to a different week.
  const itemId = randomUUID()
  const planDay = (offset) => new Date(Date.parse(raw.day) + offset * 86400000).toISOString().slice(0, 10)
  const planAt = day => page.request.put('/api/plan/items/' + itemId, { data: {
    day, title: '复核增长率分母', activity: 'theory', minutes: 10, criterion: '',
    focus_id: null, concept_id: null, status: 'todo',
  } })
  assert((await planAt(raw.day)).ok())
  await visit('/plan?day=' + raw.day)
  const backdated = await saveCapture('速记 复核增长率分母', '补记原来不明白的一步', planDay(-8))
  assert.equal(backdated.day, planDay(-8))
  assert((await planAt(planDay(8))).ok())
  await visit('/learning?view=captures')
  await page.getByLabel('速记日期').fill(backdated.day)
  await role('article', /速记/).filter({ hasText: backdated.text }).getByRole('link', { name: /回到/ }).click()
  assert.equal(new URL(page.url()).searchParams.get('day'), planDay(8))
  await expect(page.locator('#item-' + itemId)).toBeVisible()

  // Reuse the existing study evidence; imports must never create extra study activity.
  await verifyOutlines({ page, visit, role, button, link, api, expect, conceptId: related[0].id })
  await verifyMaterials({ page, visit, button, api, expect, conceptId: related[0].id })
  await verifyQuestionSources({ page, visit, button, api, expect })
  await verifyScratch({ page, visit, button, link, api, expect, conceptId: related[0].id, today: raw.day })
  await verifyCourseNotes({ page, visit, button, link, api, expect, today: raw.day, detailedId: lesson.id })
  await verifyWriting({ page, button, api, expect, today: raw.day })
  await verifyTrash({ page, visit, button, link, api, expect, today: raw.day })
  await verifyArtworks({ page, visit, button, link, api, expect, attempt:first })
  await verifyCoursePractice({ page, visit, button, link, api, expect, role })

  for (const width of [1366, 390, 320]) {
    await page.setViewportSize({ width, height: 770 })
    for (const url of ['/', '/materials', '/learning', '/learning?view=captures', '/learning?view=scratch',
      '/learning?view=outlines', '/learning?view=network', '/learning?view=strategy', '/learning?view=trash',
      '/knowledge', '/bank', '/course-practice', '/review', '/stats', '/stats?view=course', '/time', '/plan']) {
      await visit(url)
      await expect(page.getByRole('alert')).toHaveCount(0)
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), url + ' @ ' + width)
    }
  }
  await Promise.all(diagnostics)
  assert.deepEqual(failures, [])
  console.log('通过。速记检索、跳过恢复、课段与题目来源、跨窗口批量确认、复述及首答计数、订正、申论和周报。')
} finally {
  await browser.close()
}
