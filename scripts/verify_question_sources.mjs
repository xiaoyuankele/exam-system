// verify_workspace.mjs checks the disposable server and seeds an original practice set.
import assert from 'node:assert/strict'

async function makeLecture(page, title) {
  const sheet = await page.context().newPage()
  try {
    await sheet.setContent(`<!doctype html><meta charset="utf-8">
      <style>body{font-size:23px}section{break-before:page}</style>
      <h1>${title}</h1><p>课堂小结</p>
      <section><p>第 1 题　今年该馆接待观众总人次的同比增长率是多少？</p>
      <p>A. 20%</p><p>B. 25%</p><p>C. 80%</p><p>D. 125%</p></section>`)
    const data = await sheet.pdf({ format: 'A4' })
    const r = await page.request.post('/api/materials', {
      params: { filename: title + '.pdf', module: '资料分析' },
      headers: { 'Content-Type': 'application/octet-stream' }, data,
    })
    assert(r.ok())
    return await r.json()
  } finally {
    await sheet.close()
  }
}

export async function verifyQuestionSources({ page, visit, button, api, expect }) {
  const status = await api('/ai/status')
  assert.equal(status.configured, false)
  const before = await api('/reports/week')
  const attempts = await api('/attempts')
  const bank = async () => (await api('/bank/questions')).questions
  const initial = await bank()
  const target = initial.find(q => q.qid === 'foundation-01')
  assert(target && !target.sources.length)
  const a = await makeLecture(page, '增长率入门课')
  const b = await makeLecture(page, '同比复习课')
  const pageNumber = page.getByLabel('页码', { exact: true })
  const drawer = page.getByRole('dialog', { name: '提取例题', exact: true })
  const field = name => drawer.getByLabel(name, { exact: true })
  const route = doc => '/materials/' + doc.id
  const saved = async doc => (await api(route(doc) + '/questions')).items

  await visit(route(a))
  await button('下一页').click()
  await expect(pageNumber).toHaveValue('2')
  await button('提取例题').click()
  await expect(field('提取页码')).toHaveValue('2')
  await expect(button('云端提取')).toBeDisabled()
  await button('本机提取').click()
  await expect(field('题干')).toHaveValue(/同比增长率/, { timeout: 15000 })
  await expect(field('选项 B')).toHaveValue('25%')
  await expect(drawer.getByRole('link', { name: '查看原页' })).toHaveAttribute('href', a.url + '#page=2')
  await field('题干').fill(target.stem)
  await field('题源卷别').fill('课堂自编')
  assert.equal((await saved(a)).length, 0)
  await button('确认收录').click()
  await expect.poll(async () => (await saved(a)).length).toBe(1)
  assert.equal((await saved(a))[0].question_id, null)
  await button('关闭提题').click()
  await expect(pageNumber).toHaveValue('2')
  await page.reload()
  await button('提取例题').click()
  await drawer.getByRole('button', { name: /今年该馆接待观众总人次/ }).first().click()
  await expect(field('题源卷别')).toHaveValue('课堂自编')
  await button('关联题库').click()
  await field('查找题库题目').fill(target.stem)
  await drawer.getByRole('button', { name: /第 1 题/ }).filter({ hasText: target.stem }).click()
  await button('保存修改').click()
  await expect.poll(async () => (await saved(a))[0].question_id).toBe(target.id)
  await button('关闭提题').click()

  // A second reference must not duplicate the graded item or create a practice attempt.
  const { candidate } = (await saved(a))[0]
  const body = { page: 2, candidate, question_id: target.id }
  for (const existing of [false, true]) {
    const r = await page.request.post('/api' + route(b) + '/questions', { data: body })
    assert(r.ok())
    assert.equal((await r.json()).existing, existing)
  }
  const rename = await page.request.patch('/api' + route(b), {
    data: { title: '同比复习课修订名', base_revision: b.metadata_revision },
  })
  assert(rename.ok())
  const revised = await bank()
  assert.equal(revised.length, initial.length)
  assert.equal(revised.find(q => q.id === target.id).sources.length, 2)
  await visit('/bank?question=' + encodeURIComponent(target.id))
  await expect(page.getByRole('link', { name: a.title + ' · 第 2 页' })).toBeVisible()
  await page.getByRole('link', { name: '同比复习课修订名 · 第 2 页' }).click()
  await expect(pageNumber).toHaveValue('2')
  assert.equal(new URL(page.url()).pathname, route(b))
  assert.deepEqual(await api('/attempts'), attempts)
  assert.deepEqual(await api('/reports/week'), before)
  assert.deepEqual((await api('/ai/status')).usage, status.usage)
  console.log('通过。讲义选页提题、人工确认、多份出处与题库原页回链。')
}
