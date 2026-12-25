// Integration only. The launcher verifies a disposable database with loopback upload sessions.
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

async function exampleSheet(page, caption, expression) {
  const paper = await page.context().newPage()
  try {
    await paper.setViewportSize({ width: 950, height: 710 })
    await paper.setContent(`<!doctype html><meta charset="utf-8">
      <style>
        body { margin:0; padding:64px 80px; font:38px/75px Kaiti SC,STKaiti,serif; color:#232f49;
          background:repeating-linear-gradient(#fffdf4 0 73px,#dfdaca 74px,#fffdf4 75px) }
        h1 {margin:0;font-size:46px} p {margin:0} .hint{color:#805b32}
      </style>
      <h1>${caption}</h1><p>上期 8000　　本期 10000</p>
      <p>增加量 = 10000 − 8000 = 2000</p><p>${expression}</p>
      <p class="hint">比较的起点在哪里？</p>`)
    return await paper.screenshot()
  } finally {
    await paper.close()
  }
}

async function readImage(page, item, bytes) {
  const original = await page.request.get(item.image_url)
  assert(original.ok() && (await original.body()).equals(bytes))
  assert.match(original.headers()['cache-control'], /no-store/)
  const preview = await page.request.get(item.thumbnail_url)
  assert(preview.ok() && (await preview.body()).length > 0)
  assert.match(preview.headers()['content-type'], /^image\//)
}

export async function verifyScratch({ page, visit, button, link, api, expect, conceptId, today }) {
  const topic = '增长率与基期'
  const photo = await exampleSheet(page, topic, '2000 ÷ 8000 = 25%')
  const before = await api('/reports/week')
  const attempts = await api('/attempts')
  const usage = (await api('/ai/status')).usage
  const bank = (await api('/bank/questions')).questions
  const question = bank.find(item => item.qid === 'foundation-01')
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10)
  assert.equal((await api('/scratch')).total, 0)
  await visit('/learning')
  await link('演草纸').click()
  const screen = name => page.getByLabel(name, { exact: true })
  const list = page.getByRole('region', { name: '演草纸列表' })
  const dialog = page.getByRole('dialog', { name: '演草纸复盘' })
  const field = name => dialog.getByLabel(name, { exact: true })
  const sheet = id => api('/scratch/' + id)
  const file = { name: '试算.png', mimeType: 'image/png', buffer: photo }
  await expect(screen('学习日期')).toHaveValue(today)
  await screen('主题').fill(topic)
  await page.getByText('科目和标签', { exact: true }).click()
  await screen('科目').fill('资料分析')
  await screen('标签').fill('分母，增长率，分母')
  // Lose one acknowledgement after the server has stored the request ID.
  const submissions = []
  const target = url => url.pathname === '/api/scratch'
  await page.route(target, async route => {
    if (route.request().method() !== 'POST') return route.continue()
    const { id, day, topic, module, tags } = route.request().postDataJSON()
    submissions.push({ id, day, topic, module, tags })
    if (submissions.length !== 2) return route.continue()
    assert((await route.fetch()).ok())
    await route.abort('connectionreset')
  })
  await page.locator('input[type=file]').setInputFiles([file, { ...file, name: '改名副本.png' }])
  await button('确认收录').click()
  await expect(button('重试第 2 张')).toBeEnabled()
  await button('前一天').click()
  await button('重试第 2 张').click()
  await expect(page.getByText('已有', { exact: true })).toBeVisible()
  assert.equal(submissions.length, 3)
  assert.deepEqual(submissions[1], submissions[2])
  await page.unroute(target)
  await button('完成收录').click()
  await button('今天').click()
  await expect(list.getByRole('button')).toHaveCount(1)
  const result = await api('/scratch')
  assert.equal(result.total, 1)
  const first = result.items[0]
  assert.equal(first.day, today)
  assert.equal(first.topic, topic)
  assert.deepEqual(first.tags, ['分母', '增长率'])
  assert.equal(first.ocr_status, 'pending')
  await readImage(page, first, photo)

  await list.getByRole('button').first().click()
  await expect(dialog.getByRole('link', { name: '打开原图' })).toHaveAttribute('href', first.image_url)
  const extracted = page.waitForResponse(r => r.url().endsWith('/' + first.id + '/extract'), { timeout: 60000 })
  await button('本机提取').click()
  const corrected = '增加了 2000，原来是 8000，因此增长率为 25%。'
  await field('卡点').fill('容易拿本期数作分母')
  const response = await extracted
  assert(response.ok())
  const raw = await response.json()
  assert(['ready', 'failed'].includes(raw.ocr_status))
  assert.equal(raw.reviewed, false)
  await expect(field('卡点')).toHaveValue('容易拿本期数作分母')
  await field('校对文字').fill(corrected)
  await field('下一步').fill('明天换一道题复测')
  await field('已复盘').check()
  await button('关联题目').click()
  await field('查找题目').fill('同比增长率')
  await dialog.getByRole('button').filter({ hasText: question.stem }).first().click()
  await button('关联概念').click()
  await dialog.getByRole('button', { name: /倍数与翻番/ }).first().click()
  await button('保存修改').click()
  await expect.poll(async () => (await sheet(first.id)).reviewed).toBe(true)
  await visit('/learning?view=scratch&sheet=' + first.id)
  await expect(field('校对文字')).toHaveValue(corrected)
  await expect(field('已复盘')).toBeChecked()
  const reviewed = await sheet(first.id)
  assert.equal(reviewed.ocr_text, raw.ocr_text)
  assert.equal(reviewed.question_id, question.id)
  assert.equal(reviewed.concept_id, conceptId)
  const jump = dialog.getByRole('link', { name: '安排明日复习' })
  const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10)
  await expect(jump).toHaveAttribute('href', '/plan?day=' + tomorrow + '&concept=' + encodeURIComponent(conceptId))
  await expect(dialog.getByRole('link', { name: '查看题目' })).toHaveAttribute('href', '/bank?question=' + encodeURIComponent(question.id))
  await button('关闭').click()
  const duplicate = await page.request.post('/api/scratch', { data: {
    id: randomUUID(), day: today, topic: '不能覆盖', data_base64: photo.toString('base64'),
  } })
  assert(duplicate.ok())
  assert.deepEqual(await duplicate.json(), { item: reviewed, existing: true })

  // Only use the temporary upload-only listener on the loopback interface.
  await visit('/learning?view=scratch')
  await screen('学习日期').fill(yesterday)
  await screen('主题').fill('昨日补录')
  const opened = page.waitForResponse(r => r.url().endsWith('/scratch/transfer') && r.request().method() === 'POST')
  await button('扫码传图').click()
  const session = await (await opened).json()
  assert.equal(new URL(session.url).hostname, '127.0.0.1')
  await expect(page.getByRole('img', { name: '演草纸传图二维码' })).toBeVisible()
  const phone = await page.context().browser().newContext({ viewport: { width: 390, height: 800 } })
  try {
    const tab = await phone.newPage()
    await tab.goto(session.url)
    const sent = tab.waitForResponse(r => r.request().method() === 'POST')
    await tab.getByLabel('相册多选').setInputFiles(file)
    await tab.getByRole('button', { name: '发送到电脑' }).click()
    assert((await sent).ok())
    await expect.poll(async () => (await api('/scratch')).total).toBe(2)
    await expect(list).toContainText('昨日补录', { timeout: 8000 })
    const stopped = page.waitForResponse(r => r.url().endsWith('/scratch/transfer/' + session.id))
    await button('关闭传图').click()
    assert.equal((await stopped).status(), 204)
  } finally {
    await phone.close()
  }
  const backdated = await api('/scratch?start=' + yesterday + '&end=' + yesterday)
  assert.equal(backdated.total, 1)
  assert.equal(backdated.items[0].topic, '昨日补录')
  assert.notEqual(backdated.items[0].id, first.id)
  await readImage(page, backdated.items[0], photo)

  await visit('/learning?view=scratch')
  await page.getByRole('combobox', { name: '筛选主题' }).selectOption(topic)
  await page.getByRole('combobox', { name: '复盘状态' }).selectOption('true')
  await screen('关键词').fill('分母')
  await expect(list.getByRole('button')).toHaveCount(1)
  const downloading = page.waitForEvent('download')
  await button('导出 JSON').click()
  const output = JSON.parse(await readFile(await (await downloading).path(), 'utf8'))
  assert.deepEqual(output, { schema_version: 1, total: 1, items: [reviewed] })
  assert.deepEqual(await api('/attempts'), attempts)
  assert.deepEqual(await api('/reports/week'), before)
  assert.deepEqual((await api('/bank/questions')).questions, bank)
  assert.deepEqual((await api('/ai/status')).usage, usage)
  console.log('通过。演草纸收录、原图、提取、复盘、关联、手机传图、跨日去重和导出。')
}
