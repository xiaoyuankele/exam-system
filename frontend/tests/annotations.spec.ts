import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Annotation } from '../src/api'
import { confirmSubmission, mockApi } from './fixtures'

const stem = '先读🎯重复[[image:1]]再读重复，最后对比。'
const optionText = '图示[[image:1]]中差值不是总量。'
const image = { id: 'dot', url: '/api/questions/shared/images/dot', alt: '黑色圆点' }
const questions = [
  { id: 'shared', stem, images: [image], options: [
    { id: 'A', text: '', images: [image] },
    { id: 'B', text: optionText, images: [image] },
    { id: 'C', text: '先核对单位' },
  ] },
  { id: 'other', stem: '选择偶数。', images: [], options: [
    { id: 'A', text: '一' }, { id: 'B', text: '二' },
  ] },
]
async function setup(page: Page) {
  const api = await mockApi(page)
  const state = {
    notes: new Map<string, Annotation>(),
    snapshot: null as Annotation[] | null,
    answers: {} as Record<string, string>,
    writes: [] as Annotation[],
    submitted: 0, readsAfterSubmit: 0, failOnce: false,
    holdWrite: null as Promise<void> | null,
    events: [] as string[],
  }
  await page.route('**/api/questions/shared/images/dot', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="5"/></svg>',
  }))
  await page.route(/\/api\/tasks\/(today|first|second)$/, route => {
    const key = new URL(route.request().url()).pathname.split('/').pop()
    const id = key === 'second' ? 'second' : 'first'
    return route.fulfill({ json: { task: {
      id, title: '括注练习', questions, attempt_id: id === 'first' && state.snapshot ? 'saved-first' : null,
    } } })
  })
  await page.route(/\/api\/tasks\/(first|second)\/annotations$/, route => {
    const first = new URL(route.request().url()).pathname.includes('/first/')
    if (first && state.snapshot) state.readsAfterSubmit++
    return route.fulfill({ json: { annotations: first ? [...state.notes.values()] : [] } })
  })
  await page.route(/\/api\/tasks\/first\/annotations\/[^/]+$/, async route => {
    const request = route.request()
    const id = decodeURIComponent(new URL(request.url()).pathname.split('/').pop()!)
    if (request.method() === 'DELETE') {
      state.notes.delete(id)
      return route.fulfill({ status: 204 })
    }
    if (request.method() !== 'PUT') return route.fallback()
    const body = request.postDataJSON()
    if ('id' in body) api.unexpected.push('标注 id 应只在请求路径中传递')
    const note = { ...body, id }
    state.writes.push(note)
    state.events.push('annotation PUT')
    if (state.failOnce) {
      state.failOnce = false
      state.events.push('annotation 503')
      return route.fulfill({ status: 503, json: { code: 'offline', message: '标注暂时无法保存' } })
    }
    if (state.holdWrite) await state.holdWrite
    state.notes.set(id, note)
    state.events.push('annotation saved')
    return route.fulfill({ json: note })
  })
  await page.route('**/api/tasks/first/submission', route => {
    state.events.push('submission PUT')
    state.submitted++
    state.answers = route.request().postDataJSON().answers
    state.snapshot = [...state.notes.values()]
    state.notes.clear()
    return route.fulfill({ json: { attempt_id: 'saved-first' } })
  })
  await page.route('**/api/attempts/saved-first', route => route.fulfill({ json: {
    id: 'saved-first', task_id: 'first', answers: state.answers, score: 1, max_score: 2,
    review_status: 'not_started', review: null, annotations: state.snapshot,
  } }))
  return { state, api }
}

// Use glyph geometry only to aim the mouse. Chromium creates the actual selection.
async function dragText(page: Page, root: Locator, text: string, matchIndex = 0) {
  await root.scrollIntoViewIfNeeded()
  const points = await root.evaluate((el, { text, matchIndex }) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let match = 0
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const value = node.textContent ?? ''
      let start = value.indexOf(text)
      while (start >= 0) {
        if (match++ === matchIndex) {
          const range = document.createRange()
          range.setStart(node, start)
          range.setEnd(node, start + text.length)
          const rects = range.getClientRects()
          const first = rects[0], last = rects[rects.length - 1]
          return { x1: first.left + 1, y1: first.top + first.height / 2,
            x2: last.right - 1, y2: last.top + last.height / 2 }
        }
        start = value.indexOf(text, start + text.length)
      }
    }
    throw new Error('未找到可拖选文字：' + text)
  }, { text, matchIndex })
  await page.mouse.move(points.x1, points.y1)
  await page.mouse.down()
  await page.mouse.move(points.x2, points.y2, { steps: 12 })
  await page.mouse.up()
}

const editor = (page: Page) => page.getByRole('textbox', { name: '括注' })
const save = (page: Page) => page.getByRole('button', { name: '保存标注' }).click()

test('在图前后拖选重复词与 emoji，原位编辑、取消和删除', async ({ page }) => {
  const { state, api } = await setup(page)
  await page.goto('/today')
  const target = page.locator('#question-stem')
  await dragText(page, target, '重复', 1)
  await editor(page).fill('只看第二处')
  await save(page)
  await expect(target).toContainText('再读重复（只看第二处）')
  const offset = stem.lastIndexOf('重复')
  const last = state.writes[0]
  expect(last).toEqual({
    id: expect.any(String), question_id: 'shared', target: 'stem', option_id: null,
    start: offset, end: offset + 2, quote: '重复', note: '只看第二处',
  })

  await target.getByRole('button', { name: /只看第二处/ }).click()
  await editor(page).fill('取消这个修改')
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await expect(target).toContainText('再读重复（只看第二处）')
  expect(state.writes).toHaveLength(1)

  await target.getByRole('button', { name: /只看第二处/ }).click()
  await editor(page).fill('再核对范围')
  await save(page)
  await expect(target).toContainText('再读重复（再核对范围）')
  expect(state.writes.at(-1)).toEqual({ ...last, note: '再核对范围' })

  await dragText(page, target, '🎯重复')
  await editor(page).fill('图前条件')
  await save(page)
  await expect(target).toContainText('先读🎯重复（图前条件）')
  expect(state.writes.at(-1)).toMatchObject({
    start: stem.indexOf('🎯'), end: stem.indexOf('[[image:1]]'), quote: '🎯重复',
  })
  await target.getByRole('button', { name: /图前条件/ }).click()
  await page.getByRole('button', { name: '删除标注' }).click()
  await expect(target).not.toContainText('图前条件')
  expect([...state.notes.keys()]).toEqual([last.id])
  expect(api.unexpected).toEqual([])
  expect(api.pageErrors).toEqual([])
})

test('选项批注独立于答案，失败可重试，交卷后使用保存快照回看', async ({ page }, info) => {
  const { state, api } = await setup(page)
  await page.goto('/practice/first')
  const choiceC = page.getByRole('radio', { name: '先核对单位' })
  await page.getByText('先核对单位', { exact: true }).click()
  await expect(choiceC).toBeChecked()
  state.failOnce = true
  const textOption = page.locator('.option-text').filter({ hasText: '差值不是总量' })
  await dragText(page, textOption, '差值')
  await expect(choiceC).toBeChecked()
  await editor(page).fill('排除差值')
  await save(page)
  await expect(page.getByText(/标注暂时无法保存/)).toBeVisible()
  await expect(editor(page)).toHaveValue('排除差值')
  await expect(page.getByRole('button', { name: '正式交卷' })).toBeDisabled()
  expect(state.submitted).toBe(0)
  await page.reload()
  await expect(editor(page)).toHaveValue('排除差值')
  await save(page)
  await expect(page.getByRole('button', { name: /编辑.*排除差值/ })).toBeVisible()
  expect(state.writes[0]).toEqual(state.writes[1])
  expect(state.writes[1]).toMatchObject({
    target: 'option', question_id: 'shared', option_id: 'B', quote: '差值',
    start: optionText.indexOf('差值'), end: optionText.indexOf('差值') + 2, note: '排除差值',
  })
  await expect(choiceC).toBeChecked()
  await page.getByRole('button', { name: /编辑.*排除差值/ }).click()
  await expect(editor(page)).toHaveValue('排除差值')
  await expect(choiceC).toBeChecked()
  await page.getByRole('button', { name: '取消', exact: true }).click()

  await page.getByRole('button', { name: '批注选项 A' }).click()
  await editor(page).fill('排除整个图形')
  await save(page)
  await expect(page.getByRole('button', { name: /编辑.*排除整个图形/ })).toBeVisible()
  expect(state.writes.at(-1)).toMatchObject({
    target: 'option', question_id: 'shared', option_id: 'A', quote: '', start: null, end: null,
  })
  await expect(page.getByRole('radio', { name: /先核对单位/ })).toBeChecked()
  await page.getByRole('button', { name: '下一题' }).click()
  await expect(page.locator('main')).not.toContainText('排除差值')
  await page.getByRole('button', { name: '上一题' }).click()
  await expect(page.locator('main')).toContainText('（排除差值）')
  await page.goto('/practice/second')
  await expect(page.getByRole('radio', { name: /先核对单位/ })).not.toBeChecked()
  await expect(page.locator('main')).not.toContainText(/排除差值|排除整个图形/)
  await page.goto('/practice/first')
  await expect(page.getByRole('button', { name: /编辑.*排除差值/ })).toBeVisible()
  await confirmSubmission(page)
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  await page.reload()
  await expect(page.locator('main')).toContainText('（排除整个图形）')
  await expect(page.locator('main')).toContainText('（排除差值）')
  await expect(page.getByRole('button', { name: /编辑.*排除|批注选项/ })).toHaveCount(0)
  await expect(page.getByRole('radio', { name: /先核对单位/ })).toBeChecked()
  await page.screenshot({ path: info.outputPath('annotation-review.png'), fullPage: true })
  expect(state.readsAfterSubmit).toBe(0)
  expect(state.submitted).toBe(1)
  expect(state.answers).toEqual({ shared: 'C' })
  expect(api.unexpected).toEqual([])
  expect(api.pageErrors).toEqual([])
})

test('直接交卷必须先保存正在编辑的标注，失败后保留草稿', async ({ page }) => {
  const { state, api } = await setup(page)
  await page.goto('/practice/first')
  await dragText(page, page.locator('#question-stem'), '最后对比')
  await editor(page).fill('交卷前保留这个判断')
  state.failOnce = true
  await confirmSubmission(page)
  await expect(page.getByText(/标注暂时无法保存/)).toBeVisible()
  await expect(editor(page)).toHaveValue('交卷前保留这个判断')
  expect(state.events).toEqual(['annotation PUT', 'annotation 503'])

  await page.reload()
  await expect(editor(page)).toHaveValue('交卷前保留这个判断')
  let release!: () => void
  state.holdWrite = new Promise<void>(resolve => { release = resolve })
  try {
    await confirmSubmission(page)
    await expect.poll(() => state.writes.length).toBe(2)
    expect(state.submitted).toBe(0)
  } finally {
    release()
  }
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  await expect(page.locator('#question-stem')).toContainText('最后对比（交卷前保留这个判断）')
  expect(state.writes[1]).toEqual(state.writes[0])
  expect(state.events).toEqual([
    'annotation PUT', 'annotation 503', 'annotation PUT', 'annotation saved', 'submission PUT',
  ])
  expect(api.unexpected).toEqual([])
  expect(api.pageErrors).toEqual([])
})
