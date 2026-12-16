import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { mockApi, confirmSubmission } from './fixtures'
import type { WrittenAssessment } from '../src/api'

const prompt = { id: 'w1', question_type: 'written', number: 5, word_limit: 12, self_max_score: 10,
  stem: '请概括社区阅读服务存在的问题。', images: [], options: [],
  material: { id: 'case', text: '图书室只接受线上预约。', images: [] } }
const free = { ...prompt, id: 'w2', number: 6, word_limit: null, self_max_score: null, stem: '谈谈你的理解。' }
const objective = { id: 'q', number: 2, question_type: 'single', stem: '选一个', images: [], options: [{ id: 'x', text: '甲' }] }
const now = '2026-12-16T11:10:00Z'
const prose = '第一段，线上预约不便。\n\n第二段，需要现场渠道。'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const editor = (page: Page) => page.getByRole('textbox', { name: '作答正文', exact: true })
const score = (page: Page) => page.getByLabel('我的自评分')
const reflection = (page: Page) => page.getByLabel('自评反思', { exact: true })
const emptyPage = { id: 'sheet-a', filename: '原稿一.png', url: '/api/tasks/practice/pages/page', revision: 'r',
  regions: [{ question_id: 'w1', x: 0, y: 0, width: 1, height: 1, note: '第一页' }] }

async function setup(page: Page, options: { mixed?: boolean, paper?: boolean, scores?: boolean, submitted?: boolean } = {}) {
  const api = await mockApi(page)
  const questions = options.mixed ? [prompt, objective, free] : [prompt, free]
  const task = { id: 'practice', kind: options.paper ? 'paper' : 'practice', title: '社区练笔', questions }
  const assessments: Record<string, WrittenAssessment> = {}
  const writes: { id: string, score: number | null, reflection: string, version: number }[] = []
  if (options.submitted) api.savedAnswers = options.scores ? { w1: prose } : {}
  const paper = [emptyPage, { ...emptyPage, id: 'sheet-b', filename: '原稿二.png' }]
  function detail() {
    const results = questions.map(q => {
      const written = q.question_type === 'written'
      const hasPaper = options.paper && q.id === 'w1'
      const done = Boolean(api.savedAnswers?.[q.id] || hasPaper)
      return { ...q, question_id: q.id, correct_option_id: written ? null : 'x',
        outcome: written ? done ? 'written' : 'unanswered' : 'correct', mode: 'unknown',
        reference_answer: q.id === 'w1' ? '参考示例，预约渠道单一。' : null,
        explanation: q.id === 'w1' ? '渠道限制，材料依据各一分。' : '', explanation_images: [],
        self_assessment: assessments[q.id] ?? null, has_paper_answer: !!hasPaper,
        paper_page_ids: hasPaper ? ['sheet-a','sheet-b'] : [] }
    })
    const done = results.filter(r => r.outcome === 'written')
    return { task_id: 'practice', title: task.title, kind: task.kind, id: 'result', questions, results, written_total: 2,
      written_count: done.length, written_pending: done.filter(r => !r.self_assessment).length,
      score: options.mixed ? 1 : null, max_score: options.mixed ? 1 : null,
      annotations: [], decisions: [...api.decisions.values()], answers: api.savedAnswers || {}, review: null, review_status: 'not_started' }
  }
  await page.route('**/api/tasks/practice', route => route.fulfill({ json: { task: { ...task, attempt_id: api.savedAnswers ? 'result' : null } } }))
  await page.route('**/api/tasks/practice/pages', route => route.fulfill({ json: { pages: paper } }))
  await page.route('**/api/tasks/practice/pages/page', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"></svg>' }))
  await page.route('**/api/attempts/result', route => route.fulfill({ json: detail() }))
  await page.route('**/api/attempts/result/written/*', route => {
    const request = route.request()
    expect(request.method()).toBe('PUT')
    const id = request.url().split('/').pop()!
    const body = request.postDataJSON()
    writes.push({ id, ...body })
    if (body.version !== (assessments[id]?.version ?? 0)) return route.fulfill({ status: 409, json: {
      code: 'stale_assessment', message: '另一窗口已评阅。' } })
    assessments[id] = { ...body, version: body.version + 1, assessed_at: now }
    return route.fulfill({ json: assessments[id] })
  })
  await page.route('**/api/attempts', route => route.fulfill({ json: { attempts: [
    { ...detail(), submitted_at: now, correct_count: options.mixed ? 1 : 0, wrong_count: 0, unanswered_count: 0 },
  ] } }))
  await page.route('**/api/performance*', route => route.fulfill({ json: { today: '2026-12-16', rows: detail().results.map((r,i) => ({
    ...r, title: task.title, task_id: task.id, attempt_id: 'result', day: '2026-12-16', kind: task.kind, position: i+1, seconds: 20,
    points: r.question_type === 'written' ? null : 1, earned: r.question_type === 'written' ? null : 1, module: '申论', category: '概括', topic: '服务',
  })) } }))
  return { api, assessments, writes }
}

test('混排主观正文保留换行、输入法和长段，先定稿后展示参考；零分与小数自评版本独立', async ({ page }) => {
  const { api, writes } = await setup(page, { mixed: true })
  await page.goto('/practice/practice')
  await expect(editor(page)).toBeVisible({ timeout: 1800 })
  await expect(page.locator('main')).not.toContainText('参考示例')
  await editor(page).focus()
  await editor(page).dispatchEvent('compositionstart')
  await page.keyboard.insertText('中文')
  await page.keyboard.press('ArrowRight')
  await editor(page).dispatchEvent('compositionend')
  await expect(editor(page)).toHaveValue('中文')
  await editor(page).fill(prose)
  await expect(page.getByText(/超出建议/)).toBeVisible()
  await page.reload()
  await expect(editor(page)).toHaveValue(prose)
  await button(page,'下一题').click()
  await page.getByRole('radio',{ name: '甲' }).check()
  expect(api.decisions.get('practice/w1')).toMatchObject({ selected: prose, choices: [], excluded: [], uncertain: [] })
  await button(page,'下一题').click()
  await editor(page).fill('长文练笔。'.repeat(4000))
  await expect(editor(page)).toHaveValue('长文练笔。'.repeat(4000))
  await confirmSubmission(page)
  await expect(page.getByText('参考示例，预约渠道单一。')).toBeVisible()
  await expect(page.getByText('渠道限制，材料依据各一分。')).toBeVisible()
  expect(api.savedAnswers?.w1).toBe(prose)
  expect(api.savedAnswers?.w2.length).toBe(20000)
  await expect(page.locator('.score-block')).toContainText(/1\s*\/\s*1/)
  await expect(page.locator('.score-block')).toContainText('待自评 2')
  await expect(page.locator('.written-original')).toHaveText(prose)
  await score(page).fill('0')
  await button(page,'保存自评').click()
  await expect(page.getByText(/已自评.*2026/)).toBeVisible()
  await expect(page.locator('.score-block')).toContainText('待自评 1')
  await score(page).fill('8.5')
  await reflection(page).fill('第二次已核对材料')
  await button(page,'保存自评').click()
  await expect.poll(() => writes).toEqual([
    { id: 'w1', score: 0, reflection: '', version: 0 },
    { id: 'w1', score: 8.5, reflection: '第二次已核对材料', version: 1 },
  ])
  await page.reload()
  await expect(score(page)).toHaveValue('8.5')
  await expect(reflection(page)).toHaveValue('第二次已核对材料')
  await button(page,'第 3 题，已写').click()
  await expect(score(page)).toHaveCount(0)
  await expect(page.getByText(/未提供参考答案/)).toBeVisible()
  await reflection(page).fill('自查结构')
  await button(page,'保存自评').click()
  await expect(page.locator('.score-block')).toContainText('待自评 0')
  await expect(page.getByText(/独立作答/)).toHaveCount(0)
  await page.setViewportSize({width:320,height:670})
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(api.unexpected).toEqual([])
})

test('空白无纸面不能评分，只可写反思；纯主观定稿、历史、统计不会报告客观分，支持重练', async ({ page }) => {
  const { writes } = await setup(page, { submitted: true })
  await page.goto('/practice/practice')
  await expect(page.getByText('未写', { exact: true }).first()).toBeVisible({ timeout: 1800 })
  await expect(score(page)).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText(/0\s*\/\s*0|null|正确率|答错 0/)
  await reflection(page).fill('先列提纲')
  await button(page,'保存自评').click()
  await expect.poll(() => writes[0]).toEqual({ id: 'w1', score: null, reflection: '先列提纲', version: 0 })
  await page.goto('/review')
  await expect(page.locator('.history-record')).toContainText('已写 0')
  await expect(page.locator('.history-record')).not.toContainText(/0\s*\/\s*0|null|练习分|答错/)
  await page.goto('/stats')
  await expect(page.getByText('主观练笔', {exact:true}).first()).toBeVisible()
  await expect(page.locator('main')).not.toContainText(/0\s*\/\s*0|null|正确率|答错/)
  await page.goto('/review')
  await button(page, '错题本').click()
  await button(page, '未答').click()
  await expect(page.getByRole('link',{name:/请概括社区/})).toHaveCount(0)
  await button(page, '主观练笔').click()
  await expect(page.getByRole('link',{name:/请概括社区/})).toHaveAttribute('href','/practice/practice?question=w1')
  await page.route('**/api/attempts/result/retry',route=>{
    expect(route.request().postDataJSON()).toEqual({question_ids:['w1']})
    return route.fulfill({json:{task_id:'practice'}})
  })
  await page.getByLabel('选择第 1 题').check()
  await button(page,'重练所选').click()
  await expect(page).toHaveURL(/practice\/practice/)
})

test('同题多个纸上区域只算一道，链接原图、无正文可自评，导出不编造正文', async ({ page }) => {
  const { api, writes } = await setup(page, { paper: true })
  await page.goto('/practice/practice')
  await expect(page.getByRole('region', { name: '原卷快速填涂' })).toContainText('还有 1 题未答', { timeout: 1600 })
  await expect(page.getByText(/仅有纸面作答/).first()).toBeVisible()
  await confirmSubmission(page)
  await expect(page.getByText(/仅有纸面作答/).first()).toBeVisible()
  await expect(page.locator('.score-block')).toContainText('已写 1')
  expect(api.savedAnswers).toEqual({})
  await button(page,'查看关联原图 2').click()
  await expect(page.getByRole('img',{name:'原稿二.png'})).toBeVisible()
  await button(page,'逐题作答').click()
  await score(page).fill('9')
  await button(page,'保存自评').click()
  await expect.poll(() => writes[0]?.score).toBe(9)
  await page.getByText(/已自评.*2026/).waitFor()
  const file=page.waitForEvent('download')
  await button(page,'导出作答').click()
  const text=await readFile(await (await file).path(),'utf8')
  expect(text).toContain('仅有纸面作答')
  expect(text).toContain('9 分')
  expect(text).not.toMatch(/0\s*\/\s*0|选项未记录|data:image|原稿二.png/)
})

test('本人自评发生版本冲突保留完整手稿，主动选择新版后重新提交', async ({ page }) => {
  const { assessments, writes } = await setup(page,{ submitted:true, scores:true })
  await page.goto('/practice/practice')
  await score(page).fill('6.5',{ timeout: 1800 })
  await reflection(page).fill('手稿不丢失')
  assessments.w1 = {score:7,reflection:'另一窗口的反思',version:1,assessed_at:now}
  await button(page,'保存自评').click()
  await expect(page.getByText('另一窗口的反思',{exact:true})).toBeVisible()
  await expect(reflection(page)).toHaveValue('手稿不丢失')
  await expect(button(page,'保存自评')).toBeDisabled()
  await page.reload()
  await expect(reflection(page)).toHaveValue('手稿不丢失')
  await button(page,'保留手稿并基于新版修改').click()
  await button(page,'保存自评').click()
  await expect.poll(() => writes.at(-1)).toEqual({ id:'w1',score:6.5,reflection:'手稿不丢失',version:1 })
  await expect(page.locator('.written-original')).toHaveText(prose)
})

test('混合样卷仅展开后显示参考与解析，学习统计客观题分母排除主观题', async ({ page }) => {
  await setup(page,{mixed:true,submitted:true,scores:true})
  await page.route('**/api/bank/questions',route=>route.fulfill({json:{questions:[]}}))
  await page.route('**/api/bank/imports/mixed',route=>route.fulfill({json:{paper:'我的混合样卷',id:'batch',issues:[],
    questions:[{...prompt, qid:'q',module:'申论',category:'概括',topic:'要点',status:'new',answer:'',reference_answer:'参考原文',
      explanation:'逐点核验',explanation_images:[]}]}}))
  await page.goto('/bank')
  const sample = '社区阅读 · 混合练习'
  await expect(page.getByRole('heading',{name:sample,level:2})).toBeVisible()
  await button(page,'预览混合练习').click({ timeout:1800 })
  await expect(page.getByRole('heading',{name:sample,level:3})).toBeVisible()
  await expect(page.getByRole('link',{name:/下载混合/})).toHaveAttribute('href','/api/bank/mixed.md')
  await expect(page.locator('.import-preview')).toContainText('主观题')
  await expect(page.locator('.import-preview')).not.toContainText('参考原文')
  await button(page,'查看答案与解析').click()
  await expect(page.locator('.import-preview')).toContainText('参考原文')
  await expect(page.locator('.import-preview')).toContainText('逐点核验')
  await page.goto('/stats')
  await expect(page.locator('.stats-summary')).toContainText(/1\s*\/\s*1/)
  await expect(page.locator('.stats-summary')).not.toContainText(/1\s*\/\s*3/)
  await expect(page.getByText('主观练笔',{exact:true})).toBeVisible()
  await page.getByLabel('筛选题型').selectOption('written')
  await expect(page.locator('main')).not.toContainText(/0\s*\/\s*0|正确率/)
})

test('在答卷照片页直接交卷，刚保存和刚移除的主观题区域都按最新状态确认', async ({page}) => {
  await setup(page,{paper:true})
  const sheet={...emptyPage,regions:[]}
  await page.route('**/api/tasks/practice', route=>route.fulfill({json:{task:{
    id:'practice',title:'纸上练笔',kind:'paper',questions:[prompt],attempt_id:null,
  }}}))
  await page.route('**/api/tasks/practice/pages', route=>route.fulfill({json:{pages:[sheet]}}))
  await page.route('**/api/tasks/practice/pages/*/regions', route=>{
    sheet.regions=route.request().postDataJSON().regions
    return route.fulfill({json:sheet})
  })
  await page.goto('/practice/practice')
  await button(page,'答卷照片').click()
  await button(page,'关联整页').click()
  await button(page,'保存区域').click()
  await expect(button(page,'移除关联')).toBeVisible()
  await button(page,'正式交卷').click()
  await expect(page.locator('#confirm-note')).toContainText('已完成全部 1 道题',{timeout:1000})
  await button(page,'继续作答').click()
  await button(page,'快速填涂').click()
  await expect(page.getByText('仅有纸面作答')).toBeVisible()
  await button(page,'答卷照片').click()
  await button(page,'移除关联').click()
  await expect(button(page,'移除关联')).toHaveCount(0)
  await button(page,'正式交卷').click()
  await expect(page.locator('#confirm-note')).toContainText('还有 1 题未答')
})
