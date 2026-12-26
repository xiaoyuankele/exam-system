import { expect, test, type Page } from '@playwright/test'
import type { Attempt, AttemptSummary, Task } from '../src/api'
import { confirmSubmission, mockApi } from './fixtures'

test('历次复盘能重试获取正式作答并展示空态', async ({ page }) => {
  const api = await mockApi(page)
  let historyReads = 0
  await page.route('**/api/attempts', route => {
    historyReads++
    return historyReads === 1
      ? route.fulfill({ status: 503, json: { code: 'unavailable', message: '复盘记录暂不可用' } })
      : route.fulfill({ json: { attempts: [] } })
  })
  await page.goto('/review')
  await expect(page.getByRole('heading', { name: '历次复盘' })).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('复盘记录暂不可用')
  await page.getByRole('button', { name: /重试/ }).click()
  await expect(page.getByText('暂无交卷记录', { exact: true })).toBeVisible()
  expect(historyReads).toBe(2)
  expect(api.unexpected).toEqual([])
})

const options = [
  { id: 'one-box', text: '一盒' }, { id: 'two-boxes', text: '两盒' }, { id: 'three-boxes', text: '三盒' },
]
const questions = [7, 11, 23, 29].map((number, i) => ({
  number, id: 'count-' + number, stem: ['盒数减一后，剩余几盒？', '把两组盒子合并后，共有几盒？',
    '移走一盒以后，还剩几盒？', '把六件物品平均放入三个盒子，每盒有几件？'][i],
  images: [], options,
}))
const outcomes = ['correct', 'wrong', 'unanswered', 'wrong'] as const
const formula = { id: 'addition', alt: '加法公式',
  url: '/api/attempts/mixed-attempt/questions/count-11/images/addition' }
const checkFormula = { ...formula, id: 'check', alt: '验算公式',
  url: '/api/attempts/mixed-attempt/questions/count-11/images/check' }
const mixedTask: Task = { id: 'count 02', title: '原创算术练习 · 第二次', attempt_id: 'mixed-attempt', questions }
const allCorrectTask: Task = { id: 'previous', title: '原创算术练习 · 第一次', attempt_id: 'old-attempt', questions: [questions[0]] }
const mixedAttempt: Attempt = {
  id: 'mixed-attempt', task_id: mixedTask.id, score: 1, max_score: 4,
  answers: { 'count-7': 'two-boxes', 'count-11': 'one-box', 'count-29': 'three-boxes' },
  review: null, review_status: 'not_started',
  annotations: [{ id: 'note1', question_id: 'count-11', target: 'stem', option_id: null,
    start: 1, end: 3, quote: '两组', note: '当时漏算了第二组' }],
  results: questions.map((q, i) => ({
    question_id: q.id, correct_option_id: 'two-boxes', outcome: outcomes[i],
    explanation: i === 1 ? '先算[[image:1]]，再验证[[image:2]]，最后重看[[image:3]]。' : '',
    explanation_images: i === 1 ? [formula, checkFormula, formula] : [],
  })),
}
const oldAttempt: Attempt = {
  ...mixedAttempt, id: 'old-attempt', task_id: allCorrectTask.id, score: 1, max_score: 1,
  answers: { 'count-7': 'two-boxes' }, annotations: [], results: [mixedAttempt.results[0]],
}
const history: AttemptSummary[] = [
  { id: mixedAttempt.id, task_id: mixedTask.id, title: mixedTask.title, submitted_at: '2026-09-15T14:45:00+08:00',
    score: 1, max_score: 4, correct_count: 1, wrong_count: 2, unanswered_count: 1 },
  { id: oldAttempt.id, task_id: allCorrectTask.id, title: allCorrectTask.title, submitted_at: '2026-09-14T23:10:00+08:00',
    score: 1, max_score: 1, correct_count: 1, wrong_count: 0, unanswered_count: 0 },
]

async function reviewApi(page: Page) {
  const api = await mockApi(page)
  await page.route('**/api/attempts', route => route.fulfill({ json: { attempts: history } }))
  for (const task of [mixedTask, allCorrectTask]) {
    await page.route('**/api/tasks/' + encodeURIComponent(task.id), route => route.fulfill({ json: { task } }))
  }
  for (const attempt of [mixedAttempt, oldAttempt]) {
    await page.route('**/api/attempts/' + attempt.id, route => route.fulfill({ json: attempt }))
  }
  for (const asset of [formula, checkFormula]) {
    await page.route('**' + asset.url, route => route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="17"><text y="14">' +
        (asset === formula ? '1+1=2' : '2-1=1') + '</text></svg>',
    }))
  }
  return api
}

async function checkNarrowWidths(page: Page) {
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
}

test('从历史链接重新打开已交卷练习，核对错题、未答和图文解析', async ({ page }, info) => {
  const api = await reviewApi(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '复盘' }).click()
  await expect(page).toHaveURL(/\/review$/)
  const records = page.getByRole('list', { name: '交卷记录' }).getByRole('link')
  await expect(records).toHaveCount(2)
  await page.getByRole('button', { name: '有错题' }).click()
  await expect(records).toHaveCount(1)
  await page.getByRole('button', { name: '全部', exact: true }).click()
  await page.getByLabel('搜索交卷记录').fill('第一次')
  await expect(records).toHaveCount(1)
  await expect(records.first()).toHaveAccessibleName(allCorrectTask.title)
  await page.getByLabel('搜索交卷记录').clear()
  await expect(records).toHaveCount(2)
  const recent = records.first()
  await expect(recent).toHaveAccessibleName(mixedTask.title)
  await expect(recent).toHaveAttribute('href', '/practice/count%2002')
  await expect(recent.locator('time')).toHaveAttribute('datetime', history[0].submitted_at)
  await expect(recent).toContainText(/答对\s*1\s*题.*答错\s*2\s*题.*未答\s*1\s*题/)
  await expect(recent).toContainText(/1\s*\/\s*4/)
  await checkNarrowWidths(page)
  await page.screenshot({ path: info.outputPath('review-history-mobile.png'), fullPage: true })

  await recent.click()
  await expect(page.getByRole('heading', { name: mixedTask.title })).toBeVisible()
  await expect(page).toHaveTitle('作答复盘 · 备考手记')
  await expect(page.locator('.page-caption')).toHaveText('作答复盘')
  await page.reload()
  const main = page.getByRole('main')
  await expect(main.getByRole('heading', { name: '答题对照' })).toBeVisible()
  const score = main.getByRole('region', { name: '本次成绩' })
  for (const count of ['答对 1', '答错 2', '未答 1']) {
    await expect(score.getByText(count, { exact: true })).toBeVisible()
  }
  await expect(page.getByRole('button', { name: '第 1 题，答对' })).toBeVisible()
  await expect(page.getByRole('radio', { name: '两盒' })).toBeChecked()
  await page.getByRole('button', { name: '只看错题', exact: true }).click()
  const card = page.getByRole('navigation', { name: '题号导航' })
  await expect(card.getByRole('button')).toHaveCount(2)
  await expect(card.getByRole('button', { name: '第 2 题，答错' })).toBeVisible()
  await expect(main).toContainText('原卷第 11 题')
  await expect(main).toContainText('（当时漏算了第二组）')
  await expect(main).toContainText(/我的选择\s*A/)
  await expect(main).toContainText(/参考答案\s*B/)
  await expect(page.getByRole('radio', { name: '一盒' })).toBeChecked()
  await expect(main.getByRole('heading', { name: '题源解析' })).toBeVisible()
  await expect(main.getByRole('img', { name: '加法公式' })).toHaveCount(2)
  await expect(main.getByRole('img', { name: '验算公式' })).toBeVisible()
  await expect.poll(() => main.getByRole('img').evaluateAll(items => items.every(
    img => (img as HTMLImageElement).naturalWidth > 0,
  ))).toBe(true)
  const textWithImages = await main.evaluate(root => {
    const copy = root.cloneNode(true) as HTMLElement
    for (const img of copy.querySelectorAll('img')) img.replaceWith('【' + img.alt + '】')
    return copy.textContent
  })
  expect(textWithImages).toContain('先算【加法公式】，再验证【验算公式】，最后重看【加法公式】。')
  await expect(main).not.toContainText('[[image:')
  await checkNarrowWidths(page)
  await page.screenshot({ path: info.outputPath('review-wrong-mobile.png'), fullPage: true })

  const previous = page.getByRole('button', { name: '上一题', exact: true })
  const next = page.getByRole('button', { name: '下一题', exact: true })
  await expect(previous).toBeDisabled()
  await next.click()
  await expect(main).toContainText('原卷第 29 题')
  await expect(next).toBeDisabled()
  await previous.click()
  await expect(main).toContainText('原卷第 11 题')
  await card.getByRole('button', { name: '第 4 题，答错' }).click()
  await expect(main).toContainText('原卷第 29 题')
  await expect(main).toContainText('暂无题源解析。')
  await page.getByRole('button', { name: '只看未答', exact: true }).click()
  await expect(card.getByRole('button')).toHaveCount(1)
  await expect(main).toContainText('原卷第 23 题')
  await expect(main).toContainText(/我的选择\s*未答/)
  await expect(main).toContainText(/参考答案\s*B/)
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0)
  await page.getByRole('button', { name: '全部', exact: true }).click()
  await expect(card.getByRole('button')).toHaveCount(4)
  expect(api.unexpected).toEqual([])
  expect(api.pageErrors).toEqual([])
})

test('全对练习筛选错题为空，仍可切回查看原记录', async ({ page }) => {
  const api = await reviewApi(page)
  await page.route('**/api/attempts/old-attempt/review', route => route.fulfill({ json: {
    ...oldAttempt, review_status: 'ready', review: { source: 'rules', summary: '全部答对，核对判断依据。',
      items: [{ ...mockReport().items[3], signals: [], evidence: ['选择与参考一致。'], prompt: '能复述依据吗？' }] },
  } }))
  await page.goto('/review')
  await page.getByRole('link', { name: allCorrectTask.title }).click()
  await page.getByRole('button', { name: '只看错题', exact: true }).click()
  await expect(page.getByText('本次练习没有错题。', { exact: true })).toBeVisible()
  await expect(page.getByRole('radio')).toHaveCount(0)
  await page.getByRole('button', { name: '全部', exact: true }).click()
  await expect(page.getByRole('radio', { name: '两盒' })).toBeChecked()
  await expect(page.getByText('暂无题源解析。', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '生成规则复盘' }).click()
  await expect(page.getByText('全部答对，核对判断依据。')).toBeVisible()
  await expect(page.getByText('能复述依据吗？')).toBeVisible()
  await expect(page.getByLabel('我的错因')).toHaveValue('')
  expect(api.unexpected).toEqual([])
})

test('乱序纯图选项保留原卷字母，混合 ID 按展示顺序编号', async ({ page }) => {
  const api = await mockApi(page)
  const picture = (id: string, shape: string) => ({
    id, text: '', images: [{ id, alt: id === 'B' ? '圆形' : '方形',
      url: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24">' + shape + '</svg>') }],
  })
  const task: Task = { id: 'practice', title: '选项标号核对', questions: [
    { id: 'q1', stem: '选出方形。', images: [], options: [
      picture('B', '<circle cx="12" cy="12" r="8"/>'), picture('A', '<rect x="4" y="4" width="16" height="16"/>'),
    ] },
    { id: 'q2', stem: '选出偶数。', images: [], options: [{ id: 'B', text: '一' }, { id: 'two', text: '二' }] },
  ] }
  const explanation = 'A 是方形，B 是圆形。'
  api.results = [
    { question_id: 'q1', correct_option_id: 'A', outcome: 'wrong', explanation, explanation_images: [] },
    { question_id: 'q2', correct_option_id: 'two', outcome: 'wrong', explanation: '二是偶数。', explanation_images: [] },
  ]
  await page.route('**/api/tasks/today', route => route.fulfill({ json: { task } }))
  await page.goto('/today')

  const letters = page.locator('.option-letter')
  await expect(letters).toHaveText(['B', 'A'])
  const first = page.locator('.option').first()
  await expect(first.getByRole('img', { name: '圆形' })).toBeVisible()
  await first.getByRole('button', { name: '批注选项 B' }).click()
  const editor = page.getByRole('group', { name: '编辑标注' })
  await expect(editor).toContainText('选项 B · 整项')
  await editor.getByRole('button', { name: '取消' }).click()
  await first.getByRole('radio', { name: '选项 B' }).check()

  const next = page.getByRole('button', { name: '下一题' })
  await next.click()
  await expect(letters).toHaveText(['A', 'B'])
  await page.getByRole('radio', { name: '一' }).check()
  await confirmSubmission(page)
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  expect(api.submissions).toEqual([{ answers: { q1: 'B', q2: 'B' } }])
  const comparison = page.getByRole('region', { name: '答题对照' })
  await expect(letters).toHaveText(['B', 'A'])
  await expect(comparison).toContainText(/我的选择\s*B\s*参考答案\s*A/)
  await expect(comparison).toContainText(explanation)
  await next.click()
  await expect(comparison).toContainText(/我的选择\s*A\s*参考答案\s*B/)
  expect(api.unexpected).toEqual([])
  expect(api.pageErrors).toEqual([])
})

function mockReport() {
  return {
    summary: '4 题中有 2 道答错，建议先核对第二题。', source: 'rules',
    items: [11, 29, 23, 7].map((n, i) => ({
      question_id: 'count-' + n, version: 0, cause: '', reflection: '', concept_id: null, plan_item_id: null,
      signals: [n === 7 ? 'guess' : n === 23 ? 'unanswered' : 'wrong'],
      evidence: ['本次定稿证据 ' + n, ...(i === 0 ? ['纸卷第 1 页选区（分组笔记）'] : [])],
      prompt: '核对条件 ' + n, suggestion: '比较两组数量 ' + n, ai_prompt: null as string | null,
    })),
  }
}

async function prepareReview(page: Page, local = false) {
  const api = await reviewApi(page)
  const detail = { ...structuredClone(mixedAttempt), kind: 'paper', review: null as ReturnType<typeof mockReport> | null,
    decisions: [{ question_id: 'count-11', note: '第二组我先按一个算', selected: 'one-box', excluded: ['three-boxes'],
      uncertain: ['two-boxes'], choices: ['two-boxes', 'one-box'], confidence: 'guess', seconds: 23, version: 5 }],
    local_review_available: local, review_error: null as string | null }
  const report = mockReport()
  const path = '**/api/attempts/' + detail.id
  const starts: string[] = []
  await page.route(path, route => route.fulfill({ json: detail }))
  await page.route(path + '/review', route => {
    expect(route.request().method()).toBe('POST')
    const { mode } = route.request().postDataJSON()
    starts.push(mode)
    detail.review = report
    detail.review_error = null
    detail.review_status = mode === 'rules' ? 'ready' : 'running'
    return route.fulfill({ status: mode === 'rules' ? 200 : 202, json: detail })
  })
  await page.goto('/practice/count%2002')
  await expect(page.getByRole('heading', { name: '答题对照' })).toBeVisible()
  expect(starts).toEqual([])
  await page.getByRole('button', { name: '生成规则复盘' }).click({ timeout: 1800 })
  await page.getByRole('button', { name: /优先回看.*第 2 题/ }).click()
  await expect(page.getByText('本次定稿证据 11')).toBeVisible()
  return { api, path, starts, report, detail }
}

test('复盘图绑定已交卷的作答与本题，切题隔离，不改本人反思或正式判断',async({page})=>{
  const {api,detail}=await prepareReview(page)
  const writes:any[]=[]
  const original=structuredClone(detail)
  await page.route(u=>u.pathname.startsWith('/api/artworks'),r=>{
    const req=r.request(), url=new URL(req.url())
    if(req.method()==='PUT'){
      const data=req.postDataJSON()
      const item={...data,id:url.pathname.split('/').pop(),revision:1,source:null,
        preview_url:url.pathname+'/preview',source_url:null,original_url:null}
      writes.push(item)
      return r.fulfill({json:item})
    }
    if(url.pathname.endsWith('/preview'))return r.fulfill({body:Buffer.from(writes[0].preview_base64,'base64'),contentType:'image/png'})
    return r.fulfill({json:{items:writes.filter(row=>row.owner.question_id===url.searchParams.get('question_id'))}})
  })
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  await page.getByLabel('我的反思').fill('尚未提交的反思')
  await button('新建画稿').click()
  const canvas=page.getByLabel('画板',{exact:true})
  await canvas.click()
  await button('保存画稿').click()
  await expect(button('编辑画稿')).toHaveCount(1)
  expect(writes[0].owner).toEqual({kind:'review',id:detail.id,question_id:'count-11'})
  await button('下一题').click()
  await expect(page.getByText('本次定稿证据 23')).toBeVisible()
  await expect(button('编辑画稿')).toHaveCount(0)
  await button('上一题').click()
  await expect(button('编辑画稿')).toHaveCount(1)
  await expect(page.getByLabel('我的反思')).toHaveValue('尚未提交的反思')
  expect(detail).toEqual(original)
  expect(api.unexpected).toEqual([])
  expect(api.submissions).toEqual([])
})

test('无模型时按优先题回看，分题保留反思，订正可修改、采纳并导出文字证据', async ({ page }, info) => {
  const { readFile } = await import('node:fs/promises')
  const { api, starts, report, path } = await prepareReview(page)
  const top = report.items[0]
  const corrections: object[] = []
  await page.route(path + '/review/count-11', route => {
    expect(route.request().method()).toBe('PUT')
    const body = route.request().postDataJSON()
    corrections.push(body)
    Object.assign(top, body, { version: body.version + 1 })
    return route.fulfill({ json: top })
  })
  await page.route(path + '/review/count-11/adopt', route => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().postDataJSON()).toEqual({ day: '2026-12-23', minutes: 15, title: '比较盒子数量' })
    Object.assign(top, { plan_item_id: 'scheduled', concept_id: 'growth', plan_day: '2026-12-23', plan_status: 'todo' })
    return route.fulfill({ json: top })
  })
  await expect(page.getByText(/本机模型未就绪/)).toBeVisible()
  await expect(page.getByText('核对条件 11')).toBeVisible()
  await expect(page.getByRole('heading', { name: '题源解析' })).toBeVisible()
  const cause = page.getByLabel('我的错因')
  const reflection = page.getByLabel('我的反思')
  await cause.fill('漏读第二组')
  await reflection.fill('先列出各组')
  await page.getByRole('button', { name: '下一题' }).click()
  await expect(cause).toHaveValue('')
  await page.getByRole('button', { name: '上一题' }).click()
  await expect(reflection).toHaveValue('先列出各组')
  await page.getByRole('button', { name: '保存订正' }).click()
  await expect(page.getByText('订正已保存。')).toBeVisible()
  await reflection.fill('先画表格')
  await page.getByRole('button', { name: '保存订正' }).click()
  await expect.poll(() => corrections).toEqual([
    { cause: '漏读第二组', reflection: '先列出各组', version: 0 },
    { cause: '漏读第二组', reflection: '先画表格', version: 1 },
  ])
  await page.getByRole('button', { name: '采纳到计划' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('比较两组数量 11')
  await dialog.getByLabel('复习日期').fill('2026-12-23')
  await dialog.getByLabel('预计分钟').fill('15')
  await dialog.getByLabel('任务标题').fill('比较盒子数量')
  await dialog.getByRole('button', { name: '确认加入计划' }).click()
  await expect(page.getByRole('link', { name: /去考点验证/ })).toHaveAttribute('href', '/knowledge?concept=growth')
  await expect(page.getByRole('link', { name: /查看复习计划/ })).toHaveAttribute('href', /day=2026-12-23/)
  await expect(page.getByRole('button', { name: '采纳到计划' })).toHaveCount(0)
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出复盘' }).click()
  const md = await readFile(await (await download).path(), 'utf8')
  for (const field of ['B → A', '原卷第 11 题', '先算', '验算公式', '漏读第二组', '先画表格', '分组笔记', '第二组我先按一个算',
    '当时漏算了第二组', '核对条件 11', '比较两组数量 11', '比较两组数量 23', '未答', '排除', '待定', 'question=count-11']) expect(md).toContain(field)
  expect(md).not.toMatch(/\/pages\/|data:image|base64/)
  expect(starts).toEqual(['rules'])
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.screenshot({ path: info.outputPath('evidence-desktop.png'), fullPage: true })
  await checkNarrowWidths(page)
  await page.screenshot({ path: info.outputPath('evidence-phone.png'), fullPage: true })
  expect(api.unexpected).toEqual([])
})

test('本机精选异步失败后单独重试，保留作答与草稿，409 对照后再提交本人的版本', async ({ page }) => {
  const { detail, report, starts, path } = await prepareReview(page, true)
  const top = report.items[0]
  const writes: number[] = []
  await page.route(path + '/review/count-11', route => {
    const input = route.request().postDataJSON()
    writes.push(input.version)
    if (writes.length === 1) {
      Object.assign(top, { version: 2, cause: '另一页面的判断', reflection: '先核对数量' })
      return route.fulfill({ status: 409, json: { code: 'stale_review', message: '订正已更新' } })
    }
    Object.assign(top, input, { version: input.version + 1 })
    return route.fulfill({ json: top })
  })
  await page.getByRole('button', { name: '本机精选追问' }).click()
  await expect(page.getByText(/本机正在筛选/)).toBeVisible()
  const cause = page.getByLabel('我的错因')
  await cause.fill('保留我的原话')
  detail.review_status = 'failed'
  detail.review_error = '模型中断，请重试'
  await expect(page.getByText(/模型中断/)).toBeVisible()
  await expect(page.getByText('核对条件 11')).toBeVisible()
  await expect(cause).toHaveValue('保留我的原话')
  await page.getByRole('button', { name: '重试本机追问' }).click()
  await expect(page.getByText(/本机正在筛选/)).toBeVisible()
  Object.assign(top, { ai_prompt: '为何第二组只算一个？' })
  Object.assign(report, { source: 'local' })
  detail.review_status = 'ready'
  detail.review_error = null
  await expect(page.getByText('为何第二组只算一个？')).toBeVisible()
  await expect(cause).toHaveValue('保留我的原话')
  expect(starts).toEqual(['rules', 'local', 'local'])
  const save = page.getByRole('button', { name: '保存订正' })
  await save.click()
  await expect(page.getByText('另一页面的判断', { exact: true })).toBeVisible()
  await expect(save).toBeDisabled()
  await expect(cause).toHaveValue('保留我的原话')
  await page.getByRole('button', { name: '保留草稿并基于新版修改' }).click()
  await save.click()
  await expect(page.getByText('订正已保存。')).toBeVisible()
  expect(writes).toEqual([0, 2])
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出复盘' }).click()
  const { readFile } = await import('node:fs/promises')
  expect(await readFile(await (await download).path(), 'utf8')).toContain('为何第二组只算一个？')
})

test('复盘换题再开保留计划回链，改期、完成与取消后查当前日期并定位到可恢复条目', async ({ page }) => {
  const { report } = await prepareReview(page)
  const item = report.items[0]
  Object.assign(item, { plan_item_id: 'saved', plan_day: '2026-12-17', plan_status: 'todo' })
  const link = page.getByRole('link', { name: /查看复习计划/ })
  await page.goto('/practice/count%2002?question=count-11')
  await page.getByRole('button', { name: '下一题' }).click()
  await page.getByRole('button', { name: '上一题' }).click()
  await expect(link).toHaveAttribute('href', '/plan?day=2026-12-17#item-saved', { timeout: 1500 })
  Object.assign(item, { plan_day: '2026-12-25', plan_status: 'done' })
  await page.reload()
  await expect(link).toHaveAttribute('href', '/plan?day=2026-12-25#item-saved')
  await expect(link).toContainText('已完成')
  Object.assign(item, { plan_status: 'cancelled' })
  await page.setViewportSize({ width: 320, height: 680 })
  await page.reload()
  await expect(link).toContainText('已取消')
  const file = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出复盘' }).click()
  const { readFile } = await import('node:fs/promises')
  const cancelled = await readFile(await (await file).path(), 'utf8')
  expect(cancelled).toContain('已取消')
  expect(cancelled).toContain('2026-12-25')
  expect(cancelled).not.toContain('已采纳到计划')
  const row = { day: '2026-12-25', original_day: '2026-12-17', title: '重新核实数量', activity: 'review',
    criterion: '复核第二组', minutes: 10, status: 'todo', focus_id: null, concept_id: null, actual_seconds: 0 }
  const items = Array.from({ length: 18 }, (_, i) => ({ ...row, id: String(i), title: '任务 ' + i }))
  items.push({ ...row, id: 'saved', status: 'cancelled' })
  await page.route('**/api/plan?day=2026-12-25', route => route.fulfill({ json: {
    today: '2026-12-16', week_start: '2026-12-21', stages: [], focuses: [], items, carryover: [],
  } }))
  await link.click()
  await expect(page.getByLabel('查看日期')).toHaveValue('2026-12-25')
  await expect(page.locator('#item-saved').getByRole('button', { name: '恢复任务' })).toBeInViewport({ ratio: 1 })
})

test('更正作答方式后重读摘要与建议，保留原判断、本人订正和已筛选追问', async ({ page }) => {
  const { detail, report } = await prepareReview(page)
  Object.assign(report.items[0], { cause: '漏看范围', reflection: '先圈出时间', version: 1, ai_prompt: '还有哪一组？' })
  Object.assign(report, { source: 'local', summary: '按更正后的独立作答重新核对。' })
  Object.assign(detail.results[1], { mode: 'independent' })
  Object.assign(report.items[0], { suggestion: '按新口径核对两组', evidence: ['已确认独立作答'] })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByText('已确认独立作答')).toBeVisible()
  await expect(page.getByText('按更正后的独立作答重新核对。')).toBeVisible()
  await expect(page.getByText('当时标记为猜答')).toBeVisible()
  await expect(page.getByText('按新口径核对两组')).toBeVisible()
  await expect(page.getByText('还有哪一组？')).toBeVisible()
  await expect(page.getByLabel('我的错因')).toHaveValue('漏看范围')
})

test('同题较早的订正回包不会清除切题后新写的草稿，刷新后沿用已确认的版本', async ({ page }) => {
  const { report, path } = await prepareReview(page)
  const item = report.items[0]
  const versions: number[] = []
  let finish!: () => void
  const delayed = new Promise<void>(resolve => { finish = resolve })
  await page.route(path + '/review/count-11', async route => {
    const correction = route.request().postDataJSON()
    versions.push(correction.version)
    Object.assign(item, correction, { version: correction.version + 1 })
    if (versions.length === 1) await delayed
    await route.fulfill({ json: item })
  })
  const cause = page.getByLabel('我的错因')
  const save = page.getByRole('button', { name: '保存订正' })
  await cause.fill('慢响应保存1')
  await save.click()
  await expect.poll(() => versions.length).toBe(1)
  await page.getByRole('button', { name: '下一题' }).click()
  await page.getByRole('button', { name: '上一题' }).click()
  await cause.fill('后写草稿2')
  const response = page.waitForResponse(r => r.url().endsWith('/review/count-11'))
  finish()
  await response
  await expect(cause).toHaveValue('后写草稿2')
  await expect.poll(() => page.evaluate(() => Object.entries(sessionStorage).filter(([key]) => key.startsWith('exam.correction:'))
    .map(([, value]) => JSON.parse(value)).find(draft => draft.cause === '后写草稿2')?.version), { timeout: 1500 }).toBe(1)
  await expect(page).toHaveURL(/question=count-11/)
  await page.reload()
  await expect(cause).toHaveValue('后写草稿2')
  await save.click()
  await expect(page.getByText('订正已保存。')).toBeVisible()
  expect(versions).toEqual([0, 1])
  expect(item.cause).toBe('后写草稿2')
})

test('130 道全部未答的模考仅打开一份订正，末题可跳转并导出全卷', async ({ page }) => {
  const api = await mockApi(page)
  const questions = Array.from({ length: 130 }, (_, index) => ({
    id: 'q-' + index, number: index + 1, stem: '原创题目 ' + (index + 1), options, images: [],
  }))
  const task = { id: 'long-run', title: '个人模拟测验', kind: 'mock', attempt_id: 'long-attempt', questions }
  const review = { source: 'local', summary: '共 130 道，均未作答。', items: questions.map((q, index) => ({
    ...mockReport().items[0], question_id: q.id, signals: ['unanswered'], prompt: '原题怎么想 ' + index,
    ai_prompt: index < 3 ? '精选问题 ' + index : null,
  })) }
  const result = { id: 'long-attempt', task_id: task.id, answers: {}, score: 0, max_score: 130, kind: 'mock',
    annotations: [], decisions: [], duration_seconds: 600, study_time_recorded: true, study_time_overlap: false,
    review_status: 'ready', review, results: questions.map(q => ({
      question_id: q.id, outcome: 'unanswered', correct_option_id: 'two-boxes', explanation: '自己的解析', explanation_images: [],
    })) }
  await page.route('**/api/tasks/long-run', route => route.fulfill({ json: { task } }))
  await page.route('**/api/attempts/long-attempt', route => route.fulfill({ json: result }))
  await page.setViewportSize({ width: 320, height: 680 })
  await page.goto('/practice/long-run')
  await expect(page.getByRole('button', { name: /查看第 .* 题追问/ })).toHaveCount(3)
  await page.getByLabel('跳到复盘题目').selectOption('129')
  await expect(page.getByText('原题怎么想 129')).toBeVisible()
  await expect(page.getByLabel('我的错因')).toHaveCount(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出复盘' }).click()
  const { readFile } = await import('node:fs/promises')
  const md = await readFile(await (await download).path(), 'utf8')
  expect(md.match(/^## \[第 /gm)).toHaveLength(130)
  expect(md).toContain('原题怎么想 129')
  expect(api.unexpected).toEqual([])
})

test('采纳前发出的旧读取晚到，仍保留本次计划的标识、日期和状态', async ({ page }) => {
  const { detail, path, report } = await prepareReview(page)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const sent = page.waitForRequest(r => r.url().endsWith('/api/attempts/mixed-attempt'))
  await page.route(path, async route => {
    const old = structuredClone(detail)
    await pending
    await route.fulfill({ json: old })
  }, { times: 1 })
  await page.route(path + '/review/count-11/adopt', route => {
    Object.assign(report.items[0], { plan_item_id: 'timed', plan_day: '2026-12-25', plan_status: 'todo' })
    return route.fulfill({ json: report.items[0] })
  })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await sent
  await page.getByRole('button', { name: '采纳到计划' }).click()
  await page.getByLabel('复习日期').fill('2026-12-25')
  await page.getByRole('button', { name: '确认加入计划' }).click()
  const link = page.getByRole('link', { name: /已采纳.*查看复习计划/ })
  await expect(link).toBeVisible()
  const response = page.waitForResponse(r => r.url().endsWith('/api/attempts/mixed-attempt'))
  release()
  await response
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await expect(link).toHaveAttribute('href', '/plan?day=2026-12-25#item-timed', { timeout: 1400 })
})
