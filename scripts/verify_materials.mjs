// Called only after verify_workspace.mjs checks the disposable server identity.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

async function makeHandouts(context) {
  const paper = await context.newPage()
  try {
    const handouts = []
    for (const title of ['增长率的比较基准', '主旨概括', '加强与削弱']) {
      await paper.setContent(`<!doctype html><meta charset="utf-8">
        <h1>${title}</h1><p>课堂例题</p><h2 style="break-before:page">${title} · 第二页</h2>`)
      handouts.push(await paper.pdf({ format: 'A4' }))
    }
    return handouts
  } finally {
    await paper.close()
  }
}

async function importBatch({ page, button, dialog, expect, original, second, third }) {
  const oldName = '副本.pdf'
  const retryName = '推理讲义.pdf'
  const calls = []
  // Interrupt one upload once. All successful responses still come from the real service.
  const target = url => url.pathname === '/api/materials' && url.searchParams.has('filename')
  await page.route(target, route => {
    const name = new URL(route.request().url()).searchParams.get('filename')
    const fail = name === retryName && !calls.includes(name)
    calls.push(name)
    return fail ? route.abort('connectionreset') : route.continue()
  })
  await button('导入资料').click()
  const files = [[oldName, original], [retryName, third], ['阅读讲义.pdf', second]]
  await dialog.locator('input[type=file]').setInputFiles(files.map(([name, buffer]) =>
    ({ name, mimeType: 'application/pdf', buffer })))
  await dialog.getByLabel('统一科目').fill('课堂练习')
  await button('应用科目').click()
  await button('确认导入').click()
  await expect(dialog).toContainText('已完成 3 / 3')
  await expect(dialog).toContainText('已有 1')
  await expect(dialog).toContainText('失败 1')
  await expect(dialog).toContainText('新增 1')
  await button('只重试失败项').click()
  await expect(dialog).toContainText('新增 2')
  await expect(dialog).toContainText('失败 0')
  assert.deepEqual(calls, [...files.map(([name]) => name), retryName])
  await page.unroute(target)
  await button('关闭').click()
}

export async function verifyMaterials({ page, visit, button, api, expect, conceptId }) {
  const [original, second, third] = await makeHandouts(page.context())
  const dialog = page.getByRole('dialog')
  const field = name => dialog.getByLabel(name, { exact: true })
  const library = async () => (await api('/materials')).materials
  const before = await api('/reports/week')
  const created = await page.request.post('/api/materials', {
    params: { filename: '第一门课.pdf', module: '数量关系' },
    headers: { 'Content-Type': 'application/octet-stream' }, data: original,
  })
  assert(created.ok())
  const existing = await created.json()
  assert.equal(existing.import_status, 'created')
  const source = '/materials/' + existing.id
  const bookmark = randomUUID()
  const saved = await page.request.put('/api' + source + '/bookmarks/' + bookmark, {
    data: { position: 2, note: '先确定基期', concept_id: conceptId },
  })
  assert(saved.ok())
  await visit(source)
  await button('下一页').click()
  const card = async () => (await library()).find(m => m.id === existing.id)
  await expect.poll(async () => (await card()).position).toBe(2)
  const opened = await card()
  await button('课段速记').click()
  const thought = '第二页的比较基准需要再看看'
  await field('速记原话').fill(thought)
  await button('保存速记').click()
  await expect(dialog).toHaveCount(0)
  await button('编辑资料').click()
  await field('资料标题').fill('基础班 · 比较基准')
  await field('科目').fill('资料分析')
  await button('保存修改').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByLabel('页码', { exact: true })).toHaveValue('2')
  assert.equal((await card()).updated_at, opened.updated_at)

  await visit('/materials')
  await button('编辑资料 基础班 · 比较基准').click()
  await dialog.getByText('更多信息', { exact: true }).click()
  await field('课程').fill('春季班')
  await field('老师').fill('陈老师')
  await field('章节').fill('第一讲')
  await field('标签').fill('分母，易混，分母')
  await button('保存修改').click()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await page.getByLabel('搜索资料').fill('春季班 分母')
  await expect(button('编辑资料 基础班 · 比较基准')).toBeVisible()
  await page.getByLabel('搜索资料').clear()
  const edited = await card()
  assert.deepEqual(edited.tags, ['分母', '易混'])
  assert.equal(edited.module, '资料分析')
  assert.equal(edited.filename, existing.filename)

  await importBatch({ page, button, dialog, expect, original, second, third })
  const pdfs = async () => (await library()).filter(m => m.kind === 'pdf')
  await expect.poll(async () => (await pdfs()).length).toBe(3)
  assert.equal((await pdfs()).filter(m => m.module === '课堂练习').length, 2)
  assert.deepEqual(await card(), edited)
  const search = await page.request.post('/api/search', { data: { query: '陈老师', scope: 'material' } })
  const [matches] = (await search.json()).groups
  assert.equal(matches.results[0].title, edited.title)
  assert.equal(matches.results[0].url, source + '?position=2')
  await visit('/materials')
  await button('批量改科目').click()
  for (const material of await pdfs()) {
    if (material.id !== existing.id) {
      await page.getByRole('checkbox', { name: '选择 ' + material.title, exact: true }).check()
    }
  }
  await button('更改科目').click()
  await field('科目').fill('综合练习')
  await button('保存修改').click()
  await expect(dialog).toHaveCount(0)
  assert.equal((await pdfs()).filter(m => m.module === '综合练习').length, 2)
  assert.deepEqual(await card(), edited)
  const download = await page.request.get(existing.url)
  assert((await download.body()).equals(original), '编辑后须保持 PDF 原件不变')
  const detail = await api(source)
  assert.equal(detail.material.position, 2)
  assert.equal(detail.material.transcript_revision, existing.transcript_revision)
  assert(detail.bookmarks.some(b => b.id === bookmark && b.position === 2 && b.concept_id === conceptId))
  const [note] = (await api('/learning/captures?q=' + encodeURIComponent(thought))).items
  assert.equal(note.context.title, existing.title)
  assert.equal(note.context.module, existing.module)
  assert.equal(note.context.position, 2)
  await visit('/learning?view=captures&capture=' + note.id)
  await page.getByRole('link', { name: /回到基础班 · 比较基准/ }).click()
  await expect(page.getByLabel('页码', { exact: true })).toHaveValue('2')
  await visit('/learning?concept=' + conceptId)
  await page.getByRole('link', { name: /回到课程.*基础班 · 比较基准/ }).click()
  await expect(page.getByLabel('页码', { exact: true })).toHaveValue('2')
  assert.deepEqual(await api('/reports/week'), before)
  console.log('通过。讲义导入、资料编辑、原件、书签与概念回链。')
}
