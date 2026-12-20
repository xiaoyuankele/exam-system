// Invoked only after verify_workspace.mjs has verified its disposable server.
import assert from 'node:assert/strict'

export async function verifyOutlines({ page, visit, button, link, api, expect, conceptId }) {
  const root = '/learning/outlines'
  const preview = async (version, expected, target) => {
    await page.getByLabel('选择大纲文件').setInputFiles('content/outlines/growth-' + version + '.mm')
    const panel = page.getByRole('region', { name: '导入预览' })
    if (target) {
      await expect(panel.getByRole('heading')).toHaveText(/请选择已有文档|核对变更/)
      if (await panel.getByText(/请选择已有文档/).count()) {
        await page.getByLabel('导入目标').selectOption(target)
      }
    }
    await expect(panel.getByRole('heading')).toHaveText(expected)
    return panel
  }
  const commit = async (label, version) => {
    await button(label).click()
    await expect.poll(async () => (await api(root)).items[0]?.version).toBe(version)
    await expect(page.getByLabel('搜索大纲')).toBeVisible()
    return (await api(root)).items[0]
  }
  const bind = async (title, existing) => {
    await button('关联概念 ' + title).click()
    const dialog = page.getByRole('dialog')
    if (existing) {
      await dialog.getByLabel('已有概念').selectOption(existing)
    } else {
      await dialog.getByLabel('模块', { exact: true }).fill('资料分析')
      await dialog.getByLabel('概念名称', { exact: true }).fill(title)
    }
    await button('确认关联').click()
    await expect(dialog).toHaveCount(0)
  }
  const before = await api('/reports/week')
  await visit('/learning')
  await link('幕布大纲').click()
  await preview(1, /建立第一版/)
  assert.deepEqual((await api(root)).items, [])
  const doc = await commit('确认导入', 1)
  const detail = () => api(root + '/' + doc.id)
  assert.equal(doc.version, 1)
  assert.equal(doc.node_count, 6)
  const growth = '增长率的比较基准'
  await bind(growth)
  await bind('倍数与翻番', conceptId)
  await bind('旧例题', conceptId)
  const original = (await detail()).nodes
  assert.deepEqual(original.map(n => n.title), ['资料分析 · 增长与倍数', growth, '增长量', '倍数与翻番', '旧例题', '材料定位'])
  assert.equal(original[1].note, '先圈出题目中的起点，再确定分母。')
  const growthId = original.find(n => n.title === growth).concept_id
  assert(growthId && growthId !== conceptId)
  const source = original.find(n => n.concept_id === conceptId)
  assert.equal(source.title, '倍数与翻番')
  const graph = await api('/learning/network')
  assert(graph.edges.some(e => e.kind === 'outline' && [e.from_id, e.to_id].includes(growthId)
    && [e.from_id, e.to_id].includes(conceptId)))
  assert(graph.sources.some(s => s.document_id === doc.id && s.node_id === source.id && !s.archived))
  await preview(1, /相同版本/)
  await button('取消预览').click()
  const changed = await preview(2, /核对变更/, doc.id)
  for (const kind of ['新增', '修改', '移动', '删除', '未变']) {
    await expect(changed.getByRole('button', { name: new RegExp(kind + ' [1-9]') })).toBeEnabled()
  }
  await button('取消预览').click()
  assert.deepEqual((await detail()).nodes, original)
  await preview(2, /核对变更/, doc.id)
  assert.equal((await commit('确认更新', 2)).id, doc.id)
  const latest = await detail()
  assert.equal(latest.nodes.find(n => n.id === source.id).concept_id, conceptId)
  assert.equal(latest.nodes.find(n => n.id === source.id).parent_id,
    latest.nodes.find(n => n.title === '材料定位').id)
  await preview(1, /历史版本/)
  await button('取消预览').click()
  assert.equal((await detail()).document.version, 2)
  assert.deepEqual((await api(root + '/' + doc.id + '?version=1')).nodes, original)
  assert.deepEqual(await api('/reports/week'), before)

  // The old parent-child edge disappears after the move; the deleted source remains legible.
  const revised = await api('/learning/network')
  assert(!revised.edges.some(e => e.kind === 'outline' && [e.from_id, e.to_id].includes(growthId)
    && [e.from_id, e.to_id].includes(conceptId)))
  assert(revised.sources.some(s => s.concept_id === conceptId && s.archived && s.version === 1))
  await visit('/learning?concept=' + conceptId)
  await link('知识网络与大纲出处').click()
  await expect(link('关联练习')).toHaveAttribute('href', '/learning?concept=' + conceptId + '#practices')
  const reason = '比较两个时期的数量，先确认谁是分母。'
  await button('添加关系').click()
  await page.getByLabel('关联目标').selectOption(growthId)
  await page.getByLabel('关联理由').fill(reason)
  await button('保存关系').click()
  await expect(page.getByText(reason, { exact: true })).toBeVisible()
  await page.reload()
  await button('切换到 资料分析 · ' + growth).click()
  await expect(link('概念详情')).toHaveAttribute('href', '/learning?concept=' + growthId)

  await link('个性化建议').click()
  const minutes = page.getByRole('spinbutton', { name: /明日.*分钟/ })
  await minutes.fill('0')
  await button('重新计算').click()
  await expect(page.getByText(/明日暂不安排/)).toBeVisible()
  await minutes.fill('15')
  await button('重新计算').click()
  const strategy = await api('/learning/strategy?minutes=15')
  assert(strategy.used <= 15)
  const item = strategy.items.find(s => s.concept_id === growthId)
  assert(item && !item.plan_item_id && item.reason)
  assert.equal(item.total, 0)
  const row = page.getByRole('listitem').filter({ has: link(growth) })
  await row.getByRole('button', { name: '采纳到计划' }).click()
  await button('确认采纳').click()
  await page.waitForURL(url => url.pathname === '/plan' && url.searchParams.get('day') === strategy.day)
  const plans = (await api('/plan?day=' + strategy.day)).items.filter(p =>
    p.day === strategy.day && p.concept_id === growthId && p.status !== 'cancelled')
  assert.equal(plans.length, 1)
  assert.equal(plans[0].minutes, item.minutes)
  await expect(page.locator('#item-' + plans[0].id)).toBeVisible()

  // The learner can start in the question bank without first writing a concept note.
  const bank = (await api('/bank/questions')).questions
  const independentAnswer = async (qid, answer) => {
    const question = bank.find(q => q.qid === qid)
    const start = await page.request.post('/api/bank/practices', { data: { question_ids: [question.id] } })
    assert(start.ok())
    await visit('/practice/' + (await start.json()).task_id)
    await page.getByRole('radio', { name: answer, exact: true }).check()
    await button('独立作答').click()
    await button('正式交卷').click()
    await button('确认交卷').click()
    await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  }
  const amountSuggestion = async () => (await api('/learning/strategy?minutes=15')).items
    .find(s => s.module === '资料分析' && s.concept === '增长量')
  await independentAnswer('foundation-02', '1600')
  const retry = await amountSuggestion()
  assert.equal(retry?.action, 'retest')
  assert.equal(retry.concept_id, null)
  assert.deepEqual([retry.correct, retry.total], [0, 1])
  await visit('/learning?view=strategy')
  await expect(page.getByText('独立新题答对 0 / 1', { exact: true })).toBeVisible()
  await independentAnswer('foundation-14', '160')
  assert.equal(await amountSuggestion(), undefined)
  const amount = (await api('/knowledge')).topics.find(t => t.module === '资料分析' && t.topic === '增长量')
  assert.deepEqual([amount.correct, amount.attempted], [1, 2])
  console.log('通过。大纲版本、历史关联、知识网络、建议采纳至明日计划和独立新题反馈。')
}
