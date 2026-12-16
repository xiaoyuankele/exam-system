import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './fixtures'

const sample = {
  attempt_id: 'a1', task_id: 'old', title: '数量与资料练习', day: '2026-12-15',
  module: '资料分析', category: '增长', topic: '基期', outcome: 'wrong', kind: 'practice',
  question_id: 'old-q', question_key: 'same', number: 8, position: 2, stem: '比较基准是哪一期？',
  earned: 0, points: 2, seconds: 24, mode: 'independent', changed: true,
}
const rows = [
  { ...sample, day: '2026-12-16', task_id: 'new', attempt_id: 'a2', question_id: 'revised',
    outcome: 'correct', mode: 'repeat', earned: 2, seconds: null },
  sample,
  ...['unknown', 'assisted', 'guess'].map((mode, index) => ({
    question_type: ['multiple', 'judgment', 'variable'][index],
    ...sample, question_id: mode, question_key: mode, day: '2026-12-14', module: '数量关系', category: '计算',
    topic: '合计', mode, outcome: index ? 'correct' : 'unanswered', earned: index ? 1 : 0, points: 1,
    seconds: null, kind: index ? 'mock' : 'paper', position: index + 3,
  })),
]

async function report(page: Page) {
  const api = await mockApi(page)
  const requests: string[] = []
  await page.route(url => url.pathname === '/api/performance', route => {
    const params = new URL(route.request().url()).searchParams
    requests.push(params.toString())
    const filtered = rows.filter(row => row.day >= (params.get('start') || '') && row.day <= (params.get('end') || '9999'))
    return route.fulfill({ json: { today: '2026-12-16', rows: filtered } })
  })
  return { api, requests }
}

test('统计按题计分、模式与卷型筛选、三级下钻和跨日原题定位', async ({ page }, info) => {
  const { api, requests } = await report(page)
  await page.goto('/stats')
  await expect(page.getByRole('heading', { name: '学习统计' })).toBeVisible({ timeout: 2500 })
  const summary = page.getByRole('region', { name: '练习概览' })
  await expect(summary).toContainText(/4\s*\/\s*7/)
  await expect(summary).toContainText(/3\s*\/\s*5/)
  await expect(summary).toContainText('24 秒')
  await expect(summary).toContainText(/4 题未知/)
  await page.getByLabel('筛选题型').selectOption('multiple', { timeout: 1300 })
  await expect(summary).toContainText(/0\s*\/\s*1/)
  await page.getByLabel('筛选题型').selectOption('single')
  await expect(summary).toContainText(/2\s*\/\s*4/)
  await page.getByLabel('筛选题型').selectOption('')
  await page.getByLabel('卷型').selectOption('mock')
  await expect(summary).toContainText(/2\s*\/\s*2/)
  await expect(summary).toContainText('未知')
  await page.getByLabel('卷型').selectOption('')
  await page.getByLabel('作答方式').selectOption('independent')
  await expect(summary).toContainText(/0\s*\/\s*2/)
  await expect(summary).toContainText(/0\s*\/\s*1/)
  await page.getByLabel('作答方式').selectOption('')
  const groups = page.getByRole('region', { name: '分层统计' })
  for (const label of ['资料分析', '增长', '基期']) {
    await groups.getByRole('button', { name: label, exact: true }).click()
  }
  await expect(summary).toContainText(/2\s*\/\s*4/)
  await expect(page.getByRole('link', { name: /比较基准/ }).first()).toHaveAttribute('href', '/practice/new?question=revised')
  await page.getByLabel('开始日期').fill('2026-12-16')
  await page.getByLabel('结束日期').fill('2026-12-16')
  await page.getByRole('button', { name: '查询' }).click()
  await expect.poll(() => requests.at(-1)).toBe('start=2026-12-16&end=2026-12-16')
  await expect(summary).toContainText(/1\s*\/\s*1/)
  await expect(page.getByRole('link', { name: /比较基准/ }).first()).toContainText('重做')
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 850 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('stats-' + width + '.png') })
  }
  expect(api.unexpected).toEqual([])
})

test('错题本按错题、未答、猜答回查原版本并按原作答重练', async ({ page }) => {
  const { api } = await report(page)
  await page.route('**/api/attempts', route => route.fulfill({ json: { attempts: [] } }))
  const payloads: unknown[] = []
  await page.route('**/api/attempts/a1/retry', route => {
    payloads.push(route.request().postDataJSON())
    return route.fulfill({ json: { task_id: 'retry task' } })
  })
  await page.route('**/api/tasks/retry%20task', route => route.fulfill({ json: { task: { id: 'retry task', title: '重练', questions: [] } } }))
  await page.goto('/review')
  await page.getByRole('button', { name: '错题本' }).click({ timeout: 2500 })
  const link = page.getByRole('link', { name: /比较基准/ })
  await expect(link).toHaveAttribute('href', '/practice/old?question=old-q')
  await page.getByRole('button', { name: '未答', exact: true }).click()
  await page.getByLabel('筛选题型').selectOption('single')
  await expect(link).toHaveCount(0)
  await page.getByLabel('筛选题型').selectOption('multiple')
  await expect(link).toHaveAttribute('href', '/practice/old?question=unknown')
  await page.getByLabel('筛选题型').selectOption('')
  await page.getByRole('button', { name: '猜答', exact: true }).click()
  await expect(link).toHaveAttribute('href', '/practice/old?question=guess')
  await page.getByRole('button', { name: '错题', exact: true }).click()
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: '重练所选' }).click()
  await expect(page).toHaveURL(/\/practice\/retry%20task$/)
  expect(payloads).toEqual([{ question_ids: ['old-q'] }])
  expect(api.unexpected).toEqual([])
})

test('日期重查保留原考点，空结果也能通过面包屑回到全部模块', async ({ page }) => {
  await mockApi(page)
  await page.route(url => url.pathname === '/api/performance', route => {
    const day = new URL(route.request().url()).searchParams.get('start')
    const other = { ...sample, module: '数量关系', category: '计算', topic: '求和', question_id: 'another',
      outcome: 'correct', earned: 2, day: day || sample.day }
    return route.fulfill({ json: { today: '2026-12-16', rows: day === '2026-12-16' ? [other] : [sample, other] } })
  })
  await page.goto('/stats')
  const groups = page.getByRole('region', { name: '分层统计' })
  for (const label of ['资料分析','增长','基期']) await groups.getByRole('button', { name: label, exact: true }).click()
  const summary = page.getByRole('region', { name: '练习概览' })
  for (const day of ['2026-12-15','2026-12-16']) {
    await page.getByLabel('开始日期').fill(day)
    await page.getByLabel('结束日期').fill(day)
    const done = page.waitForResponse(response => response.url().includes('start=' + day))
    await page.getByRole('button', { name: '查询' }).click()
    await done
    await expect(groups.getByRole('link', { name: /基期/ })).toBeVisible({ timeout: 2500 })
    await expect(summary).toContainText(day === '2026-12-15' ? /0\s*\/\s*1/ : /0\s*\/\s*0/)
  }
  await groups.getByRole('button', { name: '全部模块' }).click()
  await expect(summary).toContainText(/1\s*\/\s*1/)
})

test('题库联动筛选与批量分类，保存后回读更新', async ({ page }) => {
  const api = await mockApi(page)
  const catalog = [sample, rows[2]].map(row => ({ id: row.question_id, qid: row.question_key, number: row.position,
    paper: row.title, stem: row.stem, module: row.module, category: row.category, topic: row.topic }))
  await page.route('**/api/bank/questions', route => route.fulfill({ json: { questions: catalog } }))
  await page.route('**/api/outline', route => route.fulfill({ json: { groups: [
    { module: '资料分析', category: '增长', topics: ['基期', '现期'] },
  ] } }))
  await page.route('**/api/bank/classification', route => {
    expect(route.request().postDataJSON()).toEqual({ question_ids: ['old-q'], module: '资料分析', category: '增长', topic: '现期' })
    catalog[0].topic = '现期'
    return route.fulfill({ status: 204 })
  })
  await page.goto('/bank')
  await page.getByLabel('筛选模块').selectOption('资料分析', { timeout: 2500 })
  await page.getByLabel('筛选分类').selectOption('增长')
  await page.getByLabel('筛选考点').selectOption('基期')
  await expect(page.getByRole('checkbox')).toHaveCount(1)
  await page.getByRole('button', { name: '全选筛选结果' }).click()
  await page.getByRole('button', { name: '批量分类' }).click()
  const form = page.getByRole('dialog')
  await form.getByLabel('考点', { exact: true }).fill('现期')
  await form.getByRole('button', { name: '保存分类' }).click()
  await expect(page.locator('.bank-row').filter({ hasText: '现期' })).toHaveCount(1)
  expect(api.unexpected).toEqual([])
})

test('手机更多入口可用键盘操作，130 题六模块统计可直达原作答中的第 130 题', async ({ page }, info) => {
  const api = await mockApi(page)
  const modules = ['政治理论', '常识判断', '言语理解', '数量关系', '判断推理', '资料分析']
  const full = Array.from({ length: 130 }, (_, index) => ({
    ...sample, module: modules[[20, 35, 65, 75, 110, 130].findIndex(end => index < end)],
    position: index + 1, number: index + 1, question_id: 'old-' + index, question_key: 'stable-' + index,
    stem: '第 ' + (index + 1) + ' 道统计样题', seconds: index === 129 ? 66 : null,
  }))
  await page.route('**/api/performance', route => route.fulfill({ json: { rows: full, today: '2026-12-16' } }))
  await page.route('**/api/tasks/old', route => route.fulfill({ json: { task: {
    id: 'old', title: sample.title, attempt_id: 'a1', questions: full.map(q => ({
      id: q.question_id, number: q.number, stem: q.stem, images: [], options: [{ id: 'a', text: '第一项' }],
    })),
  } } }))
  await page.route('**/api/attempts/a1', route => route.fulfill({ json: {
    id: 'a1', task_id: 'old', answers: {}, score: 0, max_score: 260, results: [], annotations: [],
  } }))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  const more = page.getByRole('button', { name: '更多', exact: true })
  await more.press('Enter')
  const navLink = page.getByRole('link', { name: '学习统计' })
  await expect(navLink).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(navLink).toBeHidden()
  await more.press('Enter')
  await navLink.press('Enter')
  await expect(page.getByRole('region', { name: '练习概览' })).toContainText(/0\s*\/\s*130/)
  const groups = page.getByRole('region', { name: '分层统计' })
  for (const label of modules) await expect(groups.getByRole('button', { name: label, exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('stats-mobile.png') })
  await groups.getByRole('button', { name: '资料分析' }).click()
  await page.getByRole('link', { name: /第 130 道统计样题/ }).click()
  await expect(page).toHaveURL(/practice\/old\?question=old-129/)
  await expect(page.locator('#question-stem')).toHaveText('第 130 道统计样题')
  await expect(page.getByText('用时 未知')).toBeVisible()
  await page.reload()
  await expect(page.locator('#question-stem')).toHaveText('第 130 道统计样题')
  expect(api.unexpected).toEqual([])
})
