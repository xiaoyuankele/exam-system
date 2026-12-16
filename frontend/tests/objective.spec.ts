import { expect, test, type Page } from '@playwright/test'
import { confirmSubmission, mockApi } from './fixtures'
import { readFile } from 'node:fs/promises'

const types = ['single', 'multiple', 'judgment', 'variable'] as const
const questions = types.map((question_type, i) => ({
  id: 'q' + i, number: i + 5, stem: '独立练习 ' + (i + 1), images: [], question_type,
  options: (i === 0 ? ['old-id','opaque'] : i === 2 ? ['A','B'] : ['C','A','B','D']).map(id => ({
    id, text: i === 2 ? id === 'A' ? '正确' : '错误' : '内容' + id, images: [],
  })),
}))

async function setup(page: Page, kind = 'practice') {
  const api = await mockApi(page)
  await page.route('**/api/tasks/practice', route => route.fulfill({ json: { task: {
    id: 'practice', kind, title: '题型混排', questions, attempt_id: api.savedAnswers ? 'result' : null,
    ...(kind === 'mock' ? { server_now: '2026-12-16T12:00:00Z', deadline: '2026-12-16T12:02:00Z' } : {}),
  } } }))
  const results = questions.map((q, index) => ({ question_id: q.id, question_type: q.question_type, explanation_images: [],
    correct_option_id: ['opaque','AC','B','A'][index], outcome: index === 3 ? 'wrong' : 'correct', explanation: '保密的原解析 ' + index }))
  api.results = results
  await page.route('**/api/attempts/result/review', route => route.fulfill({ json: {
    id: 'result', task_id: 'practice', answers: api.savedAnswers, decisions: [...api.decisions.values()], results,
    score: 3, max_score: 4, review_status: 'ready', review: { summary: '核对原题', source: 'rules', items: [] },
  } }))
  await page.goto('/practice/practice')
  await expect(page.getByRole('heading', { name: '题型混排' })).toBeVisible()
  return api
}
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const box = (p: Page, id: string) => p.getByRole('checkbox', { name: '内容' + id, exact: true })

test('四类客观题混排，组合按字母排序，切换刷新、待定和改选记录、判分对照及导出一致', async ({ page }) => {
  const api = await setup(page)
  await page.keyboard.press('b')
  await expect(page.getByRole('radio', { name: '内容opaque' })).toBeChecked({ timeout: 1300 })
  await page.keyboard.press('ArrowRight')
  await expect(page.getByText(/完全一致/)).toBeVisible()
  await expect(page.locator('main')).not.toContainText(/保密的原解析|参考答案/)
  await button(page, '排除 C').click()
  await button(page, '待定 B').click()
  await box(page, 'C').check()
  await expect(button(page, '排除 C')).toBeDisabled()
  await page.keyboard.press('a')
  await expect(box(page, 'A')).toBeChecked()
  await expect(button(page, '排除 A')).toBeDisabled()
  await expect(button(page, '待定 B')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText(/已选.*A、C/)).toBeVisible()
  await page.reload()
  await expect(box(page, 'A')).toBeChecked()
  await expect(box(page, 'C')).toBeChecked()
  await button(page, '下一题').click()
  await expect.poll(() => api.decisions.get('practice/q1')?.selected).toBe('AC')
  expect(api.decisions.get('practice/q1')).toMatchObject({ excluded: [], uncertain: ['B'], choices: ['C', 'AC'] })
  await expect(page.getByRole('radio', { name: '错误' })).toBeVisible()
  await page.keyboard.press('b')
  await expect(page.getByRole('radio', { name: '错误' })).toBeChecked()
  await button(page, '下一题').click()
  await box(page, 'A').check()
  await box(page, 'D').check()
  await box(page, 'A').uncheck()
  await button(page, '清空本题').click()
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0)
  await page.keyboard.press('b')
  await page.keyboard.press('d')
  await confirmSubmission(page)
  await expect.poll(() => api.submissions[0]?.answers).toEqual({ q0: 'opaque', q1: 'AC', q2: 'B', q3: 'BD' })
  expect(api.decisions.get('practice/q3')?.choices).toEqual(['A','AD','D','','B','BD'])
  await page.getByRole('button', { name: /第 2 题，答对/ }).click()
  await expect(page.getByRole('region', { name: '答题对照' })).toContainText('A、C')
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(2)
  await page.keyboard.press('d')
  await expect(box(page, 'D')).not.toBeChecked()
  await button(page, '下一题').click()
  await expect(page.getByRole('region', { name: '答题对照' })).toContainText('B（错误）')
  await button(page, '下一题').click()
  await expect(page.getByRole('region', { name: '答题对照' })).toContainText('B、D')
  await button(page, '生成规则复盘').click()
  const file = page.waitForEvent('download')
  await button(page, '导出复盘').click()
  const md = await readFile(await (await file).path(), 'utf8')
  for (const evidence of ['A、C', 'B（错误）', 'B、D', '未选', '多选', '不定项']) expect(md).toContain(evidence)
  expect(api.unexpected).toEqual([])
})

test('限时练习字母键遵守编辑、组合输入、修饰键与弹窗，允许撤回最后一项', async ({ page }) => {
  const api = await setup(page, 'mock')
  await button(page, '下一题').click()
  await expect(box(page, 'B')).toBeVisible({ timeout: 1300 })
  await button(page, '作答思路').click()
  await page.getByLabel('整题思路').pressSequentially('abcd')
  await button(page, '大字').click()
  await page.keyboard.press('Shift+a')
  await page.keyboard.press('Control+b')
  await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', isComposing: true, bubbles: true }))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', repeat: true, bubbles: true }))
  })
  await button(page, '正式交卷').click()
  await page.keyboard.press('a')
  await button(page, '继续作答').click()
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0)
  await button(page, '专注阅读').click()
  await page.keyboard.press('d')
  await expect.poll(() => api.decisions.get('practice/q1')?.selected).toBe('D')
  await page.keyboard.press('d')
  await expect.poll(() => api.decisions.get('practice/q1')?.selected).toBeNull()
  await confirmSubmission(page)
  await expect.poll(() => api.submissions[0]?.answers).toEqual({})
})

test('纸卷筛漏时仍可补选同一道题，清除与逐题页同步，识别只接受完整候选', async ({ page }) => {
  const api = await setup(page, 'paper')
  await page.setViewportSize({ width: 320, height: 748 })
  await page.getByLabel('只看漏答').check()
  await button(page, '第 6 题选 C').click()
  await button(page, '第 6 题选 A').click({ timeout: 1200 })
  await expect.poll(() => api.decisions.get('practice/q1')?.selected).toBe('AC')
  await button(page, '查看第 6 题').click()
  await expect(box(page, 'A')).toBeChecked()
  await expect(box(page, 'C')).toBeChecked()
  await button(page, '快速填涂').click()
  await button(page, '清除第 6 题').click()
  await expect.poll(() => api.decisions.get('practice/q1')?.selected).toBeNull()
  await page.route('**/api/tasks/practice/pages', route => route.fulfill({ json: { pages: [
    { id: 'page', filename: '测试卷.png', url: '/api/tasks/practice/pages/page', revision: 'original', regions: [] },
  ] } }))
  await page.route('**/api/tasks/practice/pages/page', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"></svg>' }))
  await page.route('**/api/tasks/practice/pages/page/recognize', route => route.fulfill({ json: {
    text: '6 CA', candidates: [{ question_id: 'q1', option_id: 'CA' }, { question_id: 'q3', option_id: 'AA' }],
  } }))
  await button(page, '答卷照片').click()
  await button(page, '本地识别').click()
  await expect(page.getByRole('button', { name: /确认填入/ })).toHaveCount(1)
  await button(page, '确认填入第 6 题 A、C').click()
  await expect.poll(() => api.decisions.get('practice/q1')?.selected).toBe('AC')
  await button(page, '快速填涂').click()
  for (const id of ['A','C']) await expect(button(page, '第 6 题选 ' + id)).toHaveAttribute('aria-pressed','true')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('旧草稿不拆分单选标识，拒绝重复或越界组合，合法倒序组合可还原', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('exam.practice.v1:practice', JSON.stringify({q0:'opaque',q1:'CA',q2:'AB',q3:'DD'})))
  const api = await setup(page)
  await button(page, '下一题').click()
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(2, { timeout: 1300 })
  await confirmSubmission(page)
  await expect.poll(() => api.submissions[0]?.answers).toEqual({ q0:'opaque',q1:'AC' })
})

test('首末题聚焦单选时左右箭头只翻题，边界不改答案或轨迹，上下键仍能选项', async ({ page }) => {
  const api = await mockApi(page)
  const ordered = [
    { ...questions[1], question_type: 'single', options: [...questions[1].options].sort((a,b) => a.id.localeCompare(b.id)) },
    questions[2],
  ]
  await page.route('**/api/tasks/practice', route => route.fulfill({ json: { task: {
    id: 'practice', title: '首末题键盘边界', questions: ordered, attempt_id: api.savedAnswers ? 'result' : null,
  } } }))
  await page.goto('/practice/practice')
  const first = page.getByRole('radio', { name: '内容C' })
  await first.click()
  await first.press('ArrowLeft')
  await expect(first).toBeChecked({ timeout: 1000 })
  await first.press('ArrowRight')
  const last = page.getByRole('radio', { name: '正确' })
  await last.click()
  await last.press('ArrowRight')
  await expect(last).toBeChecked({ timeout: 1000 })
  await last.press('ArrowDown')
  await expect(page.getByRole('radio', { name: '错误' })).toBeChecked()
  await confirmSubmission(page)
  await expect.poll(() => api.submissions[0]?.answers).toEqual({ q1: 'C', q2: 'B' })
  expect(api.decisions.get('practice/q1')?.choices).toEqual(['C'])
  expect(api.decisions.get('practice/q2')?.choices).toEqual(['A','B'])
})

for (const failure of [false, true]) {
  test('翻题等待保存时锁住字母、鼠标和重复翻题，' + (failure ? '失败仍留在上题' : '完成后仅切一题'), async ({ page }) => {
    const api = await setup(page)
    let release!: () => void
    const delayed = new Promise<void>(resolve => { release = resolve })
    const outgoing: string[] = []
    await page.route('**/api/tasks/practice/decisions/q0', async route => {
      outgoing.push(route.request().postDataJSON().selected)
      await delayed
      if (failure && outgoing.length === 1) return route.fulfill({ status: 503, json: { message: '模拟保存失败' } })
      await route.fallback()
    })
    const original = page.getByRole('radio', { name: '内容opaque' })
    const next = button(page, '下一题')
    await original.click()
    await page.keyboard.press('ArrowRight')
    try {
      await expect.poll(() => outgoing.length).toBe(1)
      await page.keyboard.press('a')
      await page.keyboard.press('ArrowRight')
      await expect(original).toBeChecked()
      await expect(original).toBeDisabled({ timeout: 1000 })
      await expect(next).toBeDisabled()
      await expect(button(page, '正式交卷')).toBeDisabled()
      await expect(button(page, '第 4 题，未答')).toBeDisabled()
      await expect(page.getByText(/正在保存当前题/)).toBeVisible()
    } finally { release() }
    if (failure) {
      await expect(page.getByRole('alert')).toContainText('模拟保存失败')
      await page.keyboard.press('a')
      await expect(original).toBeChecked()
      await button(page, '重试保存思路').click()
      await expect(page.getByRole('alert')).toHaveCount(0)
      await next.click()
    }
    await expect(box(page, 'C')).toBeVisible()
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0)
    await expect.poll(() => api.decisions.get('practice/q0')?.choices).toEqual(['opaque'])
    await page.keyboard.press('a')
    await expect(box(page, 'A')).toBeChecked()
  })
}
