import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { confirmSubmission, mockApi } from './fixtures'

const zipPath = fileURLToPath(new URL('./data/original-exercise.zip', import.meta.url))
const paper = '原创计数甲卷'
const marker = '[[image:1]]'
const stem = '放入图中所示的两个圆片' + marker + '后，盒内共有多少个圆片？'
const stemImage = { id: 'pair', alt: '新增的两个圆片', url: '/api/questions/count/images/pair' }
const options = ['A', 'B', 'C', 'D'].map((id, i) => ({
  id, text: '', images: [{ id, url: '/api/questions/count/images/' + id, alt: '点阵选项' + (i + 1) }],
}))
const materialImage = { id: 'dots', alt: '圆片材料图', url: '/api/questions/count/images/dots' }
const formulaImage = { id: 'formula', alt: '计数解析公式', url: '/api/questions/count/images/formula' }
const material = { id: 'box', text: '盒内原有三个圆片' + marker + '，每个圆片大小相同。', images: [materialImage] }
const explanation = '把新增的两枚与原有数量相加。'

const mixedOption = {
  id: 'A', text: '比较图中的圆片' + marker + '，还剩两个。',
  images: [{ ...stemImage, alt: '选项中的圆片对照图' }],
}

const catalogue = [
  { id: 'count', qid: 'original-qid-a', number: 1, paper, stem: stem.replace(marker, '〔题图〕') },
  { id: 'other', qid: 'original-qid-b', number: 2, paper: '原创计数乙卷', stem: '拿走一个圆片后还剩几个？' },
  { id: 'extra', qid: 'original-qid-c', number: 3, paper, stem: '再放入一个圆片后还剩几个？' },
]

// Reconstruct reading order independently of the wrappers used to lay out images.
async function expectInPlace(scope: Locator, text: string, alt: string) {
  const img = scope.getByRole('img', { name: alt, exact: true })
  await expect(img).toHaveCount(1)
  await expect(img).toBeVisible()
  const readingOrder = await scope.evaluate(root => {
    const copy = root.cloneNode(true) as HTMLElement
    for (const image of copy.querySelectorAll('img')) image.replaceWith('《' + image.alt + '》')
    return copy.textContent
  })
  expect(readingOrder).toContain(text.replace(marker, '《' + alt + '》'))
}

async function setup(page: Page) {
  const api = await mockApi(page)
  api.empty = true
  await page.route(url => url.pathname.startsWith('/api/questions/count/images/'), route => {
    const imageId = new URL(route.request().url()).pathname.split('/').pop()
    const optionNumber = options.findIndex(option => option.id === imageId)
    const dotCount = imageId === 'pair' ? 2 : optionNumber < 0 ? 3 : optionNumber + 4
    const shape = imageId === 'formula'
      ? '<text x="2" y="17" font-size="16">3 + 2 = 5</text>'
      : Array.from({ length: dotCount }, (_, i) => '<circle cx="' + (8 + i * 13) + '" cy="12" r="4"/>').join('')
    return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="24">' + shape + '</svg>' })
  })
  return api
}

async function openBank(page: Page) {
  await page.goto('/')
  await page.getByRole('link', { name: '题库', exact: true }).click()
  await expect(page).toHaveURL(/\/bank$/)
}

test('130 题整卷开练按题序传递全部 ID，搜索可批选和取消批选', async ({ page }) => {
  const api = await setup(page)
  const questions = Array.from({ length: 130 }, (_, i) => ({
    id: 'v' + i, number: i + 1, qid: String(8000 + i), paper: '原创整卷',
    stem: i % 3 === 0 ? '判断比较基准' : '找出出现的数字',
  }))
  await page.route('**/api/bank/questions', route => route.fulfill({ json: { questions } }))
  let payload: unknown
  await page.route('**/api/bank/practices', route => {
    payload = route.request().postDataJSON()
    return route.fulfill({ status: 503, json: { message: '练习暂不可用' } })
  })
  await openBank(page)
  await page.getByLabel('搜索题库').fill('基准', { timeout: 3000 })
  await page.getByRole('button', { name: '全选筛选结果' }).click()
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(44)
  await page.getByRole('button', { name: '取消全选' }).click()
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0)
  await page.getByRole('button', { name: '整卷开练' }).click()
  await expect(page.getByRole('alert')).toContainText('练习暂不可用')
  expect(payload).toEqual({ question_ids: questions.map(q => q.id) })
  expect(api.unexpected).toEqual([])
})

test('ZIP 原始字节预览、阻塞问题、首次入库与再次跳过', async ({ page }, info) => {
  const api = await setup(page)
  const uploads: { method: string, mime: string, body: Buffer | null }[] = []
  let blocked = true
  let commits = 0
  let rejectCommit = true
  await page.route('**/api/bank/questions', route => route.fulfill({
    json: { questions: commits ? [catalogue[0]] : [] },
  }))
  await page.route('**/api/bank/imports/preview', route => {
    const request = route.request()
    uploads.push({ method: request.method(), mime: request.headers()['content-type'], body: request.postDataBuffer() })
    if (uploads.length === 1) {
      return route.fulfill({ status: 503, json: { code: 'unavailable', message: '预览暂时不可用' } })
    }
    return route.fulfill({ json: {
      id: 'sample', paper, issues: blocked ? ['缺少图片 figures/lost.png'] : [],
      questions: [{ ...catalogue[0], stem, status: commits ? 'duplicate' : 'new', options,
        images: [stemImage], material, answer: 'B', explanation: explanation + '[[image:1]]', explanation_images: [formulaImage] }],
    } })
  })
  await page.route('**/api/bank/imports/sample/commit', route => {
    if (rejectCommit) {
      rejectCommit = false
      return route.fulfill({ status: 503, json: { code: 'unavailable', message: '入库暂时不可用' } })
    }
    commits++
    return route.fulfill({ json: { added: commits === 1 ? 1 : 0, skipped: commits === 1 ? 0 : 1, revised: 0 } })
  })

  await openBank(page)
  await page.getByRole('button', { name: '导入试卷' }).click()
  const upload = page.locator('input[type=file]')
  const commitButton = page.getByRole('button', { name: '确认入库' })
  await upload.setInputFiles(zipPath)
  await page.getByRole('button', { name: '重试预览' }).click()
  await expect(page.getByText(/缺少图片 figures\/lost\.png/)).toBeVisible()
  await expect(commitButton).toBeDisabled()
  expect(commits).toBe(0)
  blocked = false
  await upload.setInputFiles(zipPath)
  const preview = page.getByRole('region', { name: '导入预览' })
  await expect(preview).toContainText(catalogue[0].qid)
  await expectInPlace(preview, stem, stemImage.alt)
  await expect(preview.getByRole('list', { name: '选项' }).getByRole('listitem')).toHaveCount(4)
  await expect(preview).not.toContainText('[[image:1]]')
  await expectInPlace(preview, material.text, materialImage.alt)
  await expect(preview).not.toContainText(explanation)
  await expect(preview.getByRole('img', { name: formulaImage.alt })).toHaveCount(0)
  await preview.getByRole('button', { name: '查看答案与解析' }).click()
  await expect(preview).toContainText(explanation)
  await expect(preview).toContainText(/答案\s*B/i)
  for (const image of [materialImage, formulaImage, ...options.map(option => option.images[0])]) {
    const img = preview.getByRole('img', { name: image.alt })
    await expect.poll(() => img.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  }
  await page.screenshot({ path: info.outputPath('bank-preview.png'), fullPage: true })
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await commitButton.click()
  await page.getByRole('button', { name: '重试入库' }).click()
  await expect(page.getByRole('checkbox', { name: /original-qid-a/ })).toBeVisible()
  await expect(page.getByText(/新增\s*1/)).toBeVisible()
  await upload.setInputFiles(zipPath)
  await expect(preview.getByText('重复', { exact: true })).toBeVisible()
  await expect(preview).not.toContainText(explanation)
  await commitButton.click()
  await expect(page.getByText(/跳过\s*1/)).toBeVisible()
  expect(commits).toBe(2)
  await expect(page.getByRole('checkbox')).toHaveCount(1)
  expect(uploads).toHaveLength(4)
  const bytes = readFileSync(zipPath)
  for (const upload of uploads) {
    expect(upload.method).toBe('POST')
    expect(upload.mime).toBe('application/zip')
    expect(upload.body).toEqual(bytes)
  }
  expect(api.unexpected).toEqual([])
  expect(api.pageErrors).toEqual([])
})

test('来源筛选跨卷组练、独立地址刷新与 409 恢复', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const api = await setup(page)
  let taskReads = 0
  let submissions = 0
  let detailReads = 0
  const creations: unknown[] = []
  await page.route('**/api/bank/questions', route => route.fulfill({ json: { questions: catalogue } }))
  await page.route('**/api/bank/practices', route => {
    creations.push(route.request().postDataJSON())
    return route.fulfill({ json: { task_id: 'custom-task' } })
  })
  await page.route('**/api/tasks/custom-task/annotations', route => {
    if (submissions) api.unexpected.push('read editable annotations after submission')
    return route.fulfill({ json: { annotations: [] } })
  })
  await page.route('**/api/tasks/custom-task', route => {
    taskReads++
    return route.fulfill({ json: { task: {
      id: 'custom-task', title: '原创组合练习', attempt_id: submissions ? 'saved-custom' : null,
      questions: [
        { id: 'count', stem, options, images: [stemImage], material },
        { id: 'other', stem: catalogue[1].stem, options: [mixedOption, { id: 'B', text: '还剩一个。' }], images: [], material },
      ],
    } } })
  })
  await page.route('**/api/tasks/custom-task/submission', route => {
    submissions++
    return route.fulfill({ status: 409, json: { code: 'conflict', message: '练习已经交卷' } })
  })
  await page.route('**/api/attempts/saved-custom', route => {
    detailReads++
    return route.fulfill({ json: {
      id: 'saved-custom', task_id: 'custom-task', answers: { count: 'B' }, score: 1, max_score: 2,
      review_status: 'not_started', review: null, annotations: [],
    } })
  })

  await openBank(page)
  const todayReads = api.todayRequests
  const sources = page.getByRole('combobox', { name: '试卷来源' })
  await sources.selectOption({ label: paper })
  await expect(page.getByRole('checkbox')).toHaveCount(2)
  await page.getByRole('checkbox', { name: /original-qid-a/ }).check()
  await sources.selectOption({ label: '原创计数乙卷' })
  await expect(page.getByRole('checkbox')).toHaveCount(1)
  await page.getByRole('checkbox', { name: /original-qid-b/ }).check()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('bank-mobile.png'), fullPage: true })
  await page.getByRole('button', { name: '开始练习' }).click()
  await expect(page).toHaveURL(/\/practice\/custom-task$/)
  await expect(page).toHaveTitle('自选练习 · 备考手记')
  await expect(page.locator('.page-caption')).toHaveText('自选练习')
  await expectInPlace(page.locator('main'), stem, stemImage.alt)
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0)
  await page.getByRole('radio', { name: '选项 A' }).check()
  const initialReads = taskReads
  await page.reload()
  await expectInPlace(page.locator('main'), material.text, materialImage.alt)
  await expectInPlace(page.locator('main'), stem, stemImage.alt)
  await expect(page.getByText(explanation)).toHaveCount(0)
  await expect(page.getByRole('img', { name: formulaImage.alt })).toHaveCount(0)
  await expect(page.getByRole('radio', { name: '选项 A' })).toBeChecked()
  await expect(page.locator('main')).not.toContainText(/✅|参考答案|正确答案|\[\[image:\d+\]\]/)
  for (const option of options) {
    await expect(page.getByRole('img', { name: option.images[0].alt })).toBeVisible()
  }
  expect(taskReads).toBeGreaterThan(initialReads)
  expect(creations).toEqual([{ question_ids: ['count', 'other'] }])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('custom-mobile.png'), fullPage: true })
  await page.getByRole('button', { name: '下一题' }).click()
  await expectInPlace(page.getByRole('group', { name: catalogue[1].stem }), mixedOption.text, mixedOption.images[0].alt)
  await expect(page.locator('main')).not.toContainText(marker)
  await confirmSubmission(page)
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  await expect(page).toHaveTitle('作答复盘 · 备考手记')
  await expect(page.locator('.page-caption')).toHaveText('作答复盘')
  await expect(page.getByRole('radio', { name: '选项 B' })).toBeChecked()
  const readsBeforeReload = detailReads
  await page.reload()
  await expect(page.getByRole('region', { name: '本次成绩' })).toContainText(/1\s*\/\s*2 分/)
  await expect(page).toHaveTitle('作答复盘 · 备考手记')
  await expect(page.locator('.page-caption')).toHaveText('作答复盘')
  await expect(page.getByRole('radio', { name: '选项 B' })).toBeDisabled()
  expect(detailReads).toBeGreaterThan(readsBeforeReload)
  expect(submissions).toBe(1)
  expect(api.todayRequests).toBe(todayReads)
  expect(api.unexpected).toEqual([])
  expect(api.pageErrors).toEqual([])
})

test('空题库从原创专项预览，切题和更换 MD 重新收起解析，按题型筛选入库题目', async ({ page }) => {
  const api = await setup(page)
  let started = 0
  let committed = false
  const questions = ['multiple', 'variable', 'judgment', 'single'].map((question_type, index) => ({
    id: 'mix' + index, qid: 'mixed-' + index, paper: '原创阅读', number: index + 1, question_type,
    module: '资料分析', category: '增长', topic: '年均增长率', status: index ? 'new' : 'duplicate',
    options: ['A','B','C','D'].slice(0, index === 2 ? 2 : 4).map(id => ({ id, text: '普通选项 ' + id, images: [] })),
    stem: '题型混排第 ' + (index + 1) + ' 题', answer: index ? 'B' : 'AC', explanation: '专属解析 ' + index,
    images: [], explanation_images: [], material: null,
  }))
  const preview = { id: 'common', paper: '原创阅读', issues: [], questions }
  await page.route('**/api/bank/questions', route => route.fulfill({ json: { questions: committed ? questions : [] } }))
  await page.route('**/api/bank/imports/starter', route => {
    started++
    expect(route.request().method()).toBe('POST')
    expect(route.request().postData()).toBeFalsy()
    return route.fulfill({ json: preview })
  })
  const bytes = Buffer.from('# 测试讲义\n**题型**：多选\n')
  await page.route('**/api/bank/imports/preview', route => {
    expect(route.request().headers()['content-type']).toBe('text/markdown')
    expect(route.request().postDataBuffer()).toEqual(bytes)
    return route.fulfill({ json: { ...preview, paper: '本人新卷' } })
  })
  await page.route('**/api/bank/imports/common/commit', route => {
    committed = true
    return route.fulfill({ json: { added: 3, skipped: 1, revised: 0 } })
  })
  await page.goto('/bank')
  const starter = page.getByRole('button', { name: /原创专项/ })
  await expect(starter).toBeVisible({ timeout: 2000 })
  expect(started).toBe(0)
  await expect(page.getByText(/6 份材料.*24.*8 个考点/)).toBeVisible()
  await starter.click()
  const area = page.getByRole('region', { name: '导入预览' })
  await expect(area).toContainText('年均增长率')
  await expect(area).toContainText('资料分析')
  await expect(area).toContainText('重复 1 题')
  await expect(area).not.toContainText('专属解析')
  await expect(area).not.toContainText('A、C')
  const reveal = area.getByRole('button', { name: '查看答案与解析' })
  await reveal.click()
  await expect(area).toContainText('A、C')
  await expect(area).toContainText('专属解析 0')
  await page.getByRole('button', { name: '下一道预览题' }).click()
  await expect(area).not.toContainText('专属解析')
  await expect(area).toContainText('不定项')
  await reveal.click()
  await page.locator('input[type=file]').setInputFiles({ name: '本人试卷.MD', mimeType: 'text/plain', buffer: bytes })
  await expect(area).toContainText('本人新卷')
  await expect(area).not.toContainText('专属解析')
  await expect(page.getByRole('link', { name: /下载.*模板/ })).toHaveAttribute('href', '/api/bank/starter.md')
  await page.getByRole('button', { name: '确认入库' }).click()
  await page.getByLabel('筛选题型').selectOption('judgment')
  await expect(page.getByRole('checkbox')).toHaveCount(1)
  await expect(page.getByRole('checkbox', { name: /mixed-2/ })).toBeVisible()
  await expect(page.locator('main')).not.toContainText('专属解析')
  expect(started).toBe(1)
  expect(api.unexpected).toEqual([])
})

test('六千题按页阅读，选题、全选和整卷开练跨页保留范围，精确 ID 直达', async ({ page }) => {
  const api = await setup(page)
  const questions = Array.from({ length: 6000 }, (_, index) => ({
    id: 'item ' + (index + 1), qid: 'large-' + (index + 1), paper: '题组 ' + Math.floor(index / 500),
    stem: index % 2 ? '比较两个方案' : '估算结果', number: index % 500 + 1, question_type: index % 2 ? 'multiple' : 'single',
  }))
  const starts: string[][] = []
  await page.route('**/api/bank/questions', route => route.fulfill({ json: { questions } }))
  await page.route('**/api/bank/practices', route => {
    starts.push(route.request().postDataJSON().question_ids)
    return route.fulfill({ status: 503, json: { message: '稍后重试' } })
  })
  await page.goto('/bank')
  const rows = page.locator('.bank-row')
  await expect(rows.first()).toBeVisible()
  expect(await rows.count()).toBeLessThanOrEqual(200)
  await rows.first().getByRole('checkbox').check()
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: /large-1\D/ })).toHaveCount(0)
  await rows.first().getByRole('checkbox').check()
  await expect(page.locator('.bank-actions')).toContainText(/已选\s*2 题/)
  await page.getByRole('button', { name: '开始练习', exact: true }).click()
  await expect.poll(() => starts[0]).toEqual(['item 1', 'item 151'])
  await page.getByRole('button', { name: '整卷开练' }).first().click()
  await expect.poll(() => starts[1]).toEqual(questions.slice(0, 500).map(q => q.id))
  await page.getByRole('button', { name: '清空选择' }).click()
  await page.getByLabel('搜索题库').fill('比较两个方案')
  await expect(rows.first()).toContainText('large-2')
  await page.getByRole('button', { name: '全选筛选结果' }).click()
  await expect(page.locator('.bank-actions')).toContainText(/已选\s*3000 题/)
  await page.getByRole('button', { name: '开始练习', exact: true }).click()
  await expect.poll(() => starts[2]?.length).toBe(3000)
  expect(starts[2].at(-1)).toBe('item 6000')
  await page.getByLabel('搜索题库').fill('')
  await page.getByLabel('题库页码').selectOption('40')
  await expect(rows.last()).toContainText('large-6000')
  await expect(rows.last().getByRole('checkbox')).toBeChecked()
  await page.getByLabel('筛选题型').selectOption('single')
  await expect(page.getByLabel('题库页码')).toHaveValue('1')
  await page.goto('/bank?question=item%205995')
  await expect(page.getByRole('checkbox', { name: /large-5995/ })).toBeInViewport()
  expect(await rows.count()).toBeLessThanOrEqual(200)
  await page.setViewportSize({ width: 320, height: 680 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(api.unexpected).toEqual([])
})
