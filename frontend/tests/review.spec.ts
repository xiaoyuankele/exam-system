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
  await page.goto('/review')
  await page.getByRole('link', { name: allCorrectTask.title }).click()
  await page.getByRole('button', { name: '只看错题', exact: true }).click()
  await expect(page.getByText('本次练习没有错题。', { exact: true })).toBeVisible()
  await expect(page.getByRole('radio')).toHaveCount(0)
  await page.getByRole('button', { name: '全部', exact: true }).click()
  await expect(page.getByRole('radio', { name: '两盒' })).toBeChecked()
  await expect(page.getByText('暂无题源解析。', { exact: true })).toBeVisible()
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
