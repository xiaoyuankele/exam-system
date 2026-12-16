import { expect, test as base } from '@playwright/test'
import { confirmSubmission, mockApi, openTask } from './fixtures'

const test = base.extend<{ api: Awaited<ReturnType<typeof mockApi>> }>({
  api: async ({ page }, use) => {
    const api = await mockApi(page)
    await use(api)
    expect(api.unexpected).toEqual([])
    expect(api.pageErrors).toEqual([])
  },
})

test('今日任务经复盘页往返后恢复本任务的选择，交卷后以正式记录为准', async ({ page, api }) => {
  await page.route('**/api/attempts', route => route.fulfill({ json: { attempts: [] } }))
  await openTask(page)
  await page.getByRole('radio', { name: '圆形' }).check()
  await page.getByRole('link', { name: '复盘' }).click()
  await expect(page.getByRole('heading', { name: '历次复盘' })).toBeVisible()
  await page.getByRole('link', { name: '今日任务' }).click()
  await page.getByRole('link', { name: '进入今日练习', exact: true }).click()
  await expect(page.getByRole('radio', { name: '圆形' })).toBeChecked()
  await page.reload()
  await expect(page.getByRole('radio', { name: '圆形' })).toBeChecked()
  api.savedAnswers = { q1: 'square' }
  await page.reload()
  await expect(page.getByRole('radio', { name: '正方形' })).toBeChecked()
  await expect(page.getByRole('radio', { name: '正方形' })).toBeDisabled()
  expect(await page.evaluate(() => sessionStorage.getItem('exam.practice.v1:practice'))).toBeNull()
})

test('今日任务交卷后才展示参考答案与题源解析', async ({ page, api }) => {
  const explanation = '图形的边界由一条闭合曲线构成。'
  api.results = [
    { question_id: 'q1', correct_option_id: 'circle', outcome: 'correct', explanation, explanation_images: [] },
    { question_id: 'q2', correct_option_id: 'two', outcome: 'unanswered', explanation: '', explanation_images: [] },
  ]
  await openTask(page)
  await page.getByRole('radio', { name: '圆形' }).check()
  expect(api.detailRequests).toBe(0)
  await expect(page.getByText('参考答案', { exact: true })).toHaveCount(0)
  await expect(page.getByText(explanation)).toHaveCount(0)
  await confirmSubmission(page)
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  await expect(page.getByText(explanation)).toBeVisible()
  await expect(page.getByRole('region', { name: '答题对照' })).toContainText(/参考答案\s*B/)
})

test('空任务显示空状态，不能交卷', async ({ page, api }) => {
  api.empty = true
  await page.goto('/today')
  await expect(page.getByRole('heading', { name: '今日暂无任务' })).toBeVisible()
  await expect(page.getByRole('button', { name: '正式交卷' })).toHaveCount(0)
  expect(api.submissions).toHaveLength(0)
})

test('长卷可用键盘切换阅读样式，刷新接续原题并直接定位未答', async ({ page, api }) => {
  const questions = Array.from({ length: 130 }, (_, index) => ({
    id: 'q' + index, stem: '练习题 ' + (index + 1), images: [], options: [{ id: 'a', text: '第一项' }],
  }))
  await page.route('**/api/tasks/today', route => route.fulfill({ json: { task: { id: 'practice', title: '长卷练习', questions } } }))
  await page.goto('/today')
  const large = page.getByRole('button', { name: '大字' })
  await large.press('Enter')
  await expect(large).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '专注阅读' }).press('Enter')
  await expect(page.getByRole('button', { name: '显示答题卡' })).toBeVisible()
  await page.getByRole('button', { name: '第 130 题，未答' }).click()
  await page.getByRole('radio', { name: '第一项' }).check()
  await page.reload()
  await expect(page.locator('#question-stem')).toHaveText('练习题 130')
  await expect(page.getByRole('radio', { name: '第一项' })).toBeChecked()
  await page.getByRole('button', { name: '定位未答' }).click()
  await expect(page.locator('#question-stem')).toHaveText('练习题 1')
  expect(api.submissions).toHaveLength(0)
})

test('带图题与纯文本题切换，漏答交卷后刷新恢复成绩', async ({ page, api }, info) => {
  const consoleErrors: string[] = []
  page.on('console', msg => {
    if (['error', 'warning'].includes(msg.type())) consoleErrors.push(msg.text())
  })
  await openTask(page)
  await expect(page).toHaveTitle(/今日任务/)
  await expect(page.locator('vite-error-overlay')).toHaveCount(0)
  const diagram = page.getByRole('img', { name: '图中是一个圆形' })
  await expect(diagram).toBeVisible()
  await expect.poll(() => diagram.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(120)
  await page.getByRole('radio', { name: /圆形/ }).check()
  await page.screenshot({ path: info.outputPath('desktop.png') })
  await page.getByRole('button', { name: '下一题' }).click()
  await expect(page.getByText('下列哪个数是偶数？')).toBeVisible()
  await expect(diagram).toHaveCount(0)

  await page.getByRole('button', { name: '正式交卷' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(/未答|漏答/)
  await dialog.getByRole('button', { name: '继续作答' }).click()
  expect(api.submissions).toHaveLength(0)
  await confirmSubmission(page)
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  expect(api.submissions).toEqual([{ answers: { q1: 'circle' } }])
  const detailRequests = api.detailRequests

  await page.reload()
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  await expect(page.getByRole('radio', { name: /圆形/ })).toBeChecked()
  await expect(page.getByRole('radio', { name: /圆形/ })).toBeDisabled()
  await expect(page.getByRole('region', { name: '本次成绩' })).toContainText(/3\s*\/\s*7 分/)
  await page.getByRole('button', { name: '第 2 题，未答' }).click()
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '正式交卷' })).toHaveCount(0)
  expect(consoleErrors).toEqual([])
  expect(api.detailRequests).toBeGreaterThan(detailRequests)
  expect(api.submissions).toHaveLength(1)
})

test('移动端的题图加载失败后仍可作答', async ({ page, api }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  api.brokenImage = true
  await openTask(page)
  await expect(page.getByText(/配图加载失败/).first()).toBeVisible()
  await page.getByRole('radio', { name: /圆形/ }).check()
  await expect(page.getByRole('radio', { name: /圆形/ })).toBeChecked()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('mobile.png'), fullPage: true })
  await confirmSubmission(page)
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
})

test('提交中锁定操作，响应丢失后使用同一答案重试', async ({ page, api }) => {
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  api.onSubmit = async (route, answers) => {
    api.savedAnswers = answers
    await hold
    await route.abort('connectionreset')
  }
  await openTask(page)
  await page.getByRole('radio', { name: /正方形/ }).check()
  await confirmSubmission(page)
  try {
    await expect.poll(() => api.submissions.length).toBe(1)
    await expect(page.getByRole('radio').first()).toBeDisabled()
    await expect(page.getByRole('button', { name: /正在交卷/ })).toBeDisabled()
  } finally {
    release()
  }

  const retryButton = page.getByRole('button', { name: '重试交卷' })
  await expect(retryButton).toBeVisible()
  api.onSubmit = undefined
  await retryButton.click()
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  expect(api.submissions).toEqual([
    { answers: { q1: 'square' } }, { answers: { q1: 'square' } },
  ])
})

test('交卷成功后成绩暂不可用，重试只读取成绩', async ({ page, api }) => {
  api.detailFailures = 1
  await openTask(page)
  await page.getByRole('button', { name: '正式交卷' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('2 题未答')
  await dialog.getByRole('button', { name: '继续作答' }).click()
  expect(api.submissions).toHaveLength(0)
  await confirmSubmission(page)
  await expect(page.getByText(/成绩暂时无法读取/)).toBeVisible()
  await page.getByRole('button', { name: /重试|重新/ }).click()
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  expect(api.submissions).toEqual([{ answers: {} }])
  expect(api.detailRequests).toBe(2)
})

test('另一窗口已经交卷，冲突后恢复服务端保存的答案', async ({ page, api }) => {
  api.onSubmit = async route => {
    api.savedAnswers = { q1: 'circle' }
    await route.fulfill({ status: 409, json: { code: 'conflict', message: '该任务已交卷' } })
  }
  await openTask(page)
  await page.getByRole('radio', { name: /正方形/ }).check()
  await confirmSubmission(page)
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  await expect(page.getByRole('radio', { name: /圆形/ })).toBeChecked()
  await expect(page.getByRole('radio', { name: /正方形/ })).not.toBeChecked()
  expect(api.todayRequests).toBeGreaterThanOrEqual(2)
  expect(api.submissions).toHaveLength(1)
})

test('非法答案返回 422 后可改选并再次确认', async ({ page, api }) => {
  api.onSubmit = async route => {
    await route.fulfill({ status: 422, json: { code: 'invalid_option', message: '选项已失效，请重新选择' } })
  }
  await openTask(page)
  await page.getByRole('radio', { name: /正方形/ }).check()
  await confirmSubmission(page)
  await expect(page.getByRole('alert')).toContainText('选项已失效')
  api.onSubmit = undefined
  await page.getByRole('radio', { name: /圆形/ }).check()
  await confirmSubmission(page)
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  expect(api.submissions).toEqual([
    { answers: { q1: 'square' } }, { answers: { q1: 'circle' } },
  ])
})

test('今日任务读取失败后可从首页重新获取', async ({ page, api }) => {
  await page.route('**/api/tasks/today', route => route.fulfill({
    status: 503, json: { code: 'unavailable', message: '服务暂时不可用' },
  }), { times: 1 })
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText('服务暂时不可用')
  await page.getByRole('button', { name: '重试' }).click()
  await page.getByRole('link', { name: '进入今日练习', exact: true }).click()
  await expect(page.getByRole('heading', { name: '行测专项练习' })).toBeVisible()
  expect(api.submissions).toHaveLength(0)
})
