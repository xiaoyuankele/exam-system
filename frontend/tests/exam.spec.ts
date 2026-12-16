import { expect, test, type Page } from '@playwright/test'
import { confirmSubmission, mockApi } from './fixtures'

const questions = [37, 82].map((number, index) => ({
  id: 'q' + (index + 1), number, stem: '请选择第 ' + number + ' 题的正确图形。',
  options: [{ id: 'B', text: '圆形' }, { id: 'A', text: '方形' }], images: [],
}))
const now = '2026-12-16T02:00:00Z'
const mock = { id: 'practice', kind: 'mock', title: '原创限时卷', started_at: now, deadline: '2026-12-16T02:00:06Z',
  server_now: now, questions }

test('题库设置限时模考，整卷按原题序发起，首页和题库均可接续', async ({ page }) => {
  const api = await mockApi(page)
  const posts: unknown[] = []
  await page.route('**/api/tasks/open*', route => route.fulfill({ json: { tasks: [{ ...mock, answered: 1, total: 2 }] } }))
  await page.route('**/api/bank/questions', route => route.fulfill({ json: {
    questions: questions.slice().reverse().map(q => ({ ...q, paper: mock.title, qid: String(q.number) })),
  } }))
  await page.route('**/api/bank/practices', route => {
    posts.push(route.request().postDataJSON())
    return route.fulfill({ status: 503, json: { message: '创建练习暂时失败' } })
  })
  await page.goto('/')
  await expect(page.getByRole('link', { name: /原创限时卷/ })).toHaveAttribute('href', '/practice/practice', { timeout: 2500 })
  await page.goto('/bank')
  await expect(page.getByRole('link', { name: /原创限时卷/ })).toContainText(/1\s*\/\s*2/)
  await page.getByRole('button', { name: '限时模考', exact: true }).click()
  const minutes = page.getByLabel('模考时长（分钟）')
  await expect(minutes).toHaveValue('120')
  await minutes.fill('301')
  await expect(page.getByRole('button', { name: '整卷开练' })).toBeDisabled()
  await minutes.fill('90')
  await page.getByRole('button', { name: '整卷开练' }).click()
  await expect(page.getByRole('alert')).toContainText('创建练习暂时失败')
  await page.getByRole('button', { name: '纸卷', exact: true }).click()
  await page.getByRole('checkbox').first().check()
  await page.getByRole('button', { name: '开始练习', exact: true }).click()
  await expect.poll(() => posts.length).toBe(2)
  expect(posts).toEqual([{ question_ids: ['q1', 'q2'], kind: 'mock', duration_minutes: 90 }, { question_ids: ['q2'], kind: 'paper' }])
  expect(api.unexpected).toEqual([])
})

test('限时只认服务器时钟，临近截止及时保存，到时重新读正式成绩，重叠需确认才登记一次', async ({ page }) => {
  const api = await mockApi(page)
  await page.clock.install({ time: new Date('2030-01-01T00:00:00Z') })
  let settled = false
  let recorded = false
  let credits = 0
  await page.route('**/api/tasks/practice', route => route.fulfill({ json: { task: {
    ...mock, attempt_id: settled ? 'result' : null,
  } } }))
  await page.route('**/api/attempts/result', route => route.fulfill({ json: {
    id: 'result', task_id: 'practice', kind: 'mock', score: 1, max_score: 2, answers: { q1: 'B' },
    duration_seconds: 6, study_time_overlap: true, study_time_recorded: recorded,
  } }))
  await page.route('**/api/attempts/result/study-time', route => {
    expect(route.request().method()).toBe('PUT')
    expect(route.request().postData()).toBeNull()
    credits++
    recorded = true
    return route.fulfill({ status: 204 })
  })
  await page.goto('/practice/practice')
  await expect(page.getByRole('timer')).toContainText('00:00:06', { timeout: 2500 })
  await expect(page.locator('.page-caption')).toHaveText('限时模考')
  await expect(page).toHaveTitle('限时模考 · 备考手记')
  await page.getByRole('radio', { name: '圆形' }).check()
  await expect.poll(() => api.decisions.get('practice/q1')?.selected).toBe('B')
  await page.clock.fastForward(3000)
  await expect(page.getByRole('timer')).toContainText('00:00:03')
  settled = true
  await page.clock.fastForward(3500)
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  await expect(page.getByRole('radio', { name: '圆形' })).toBeChecked()
  expect(api.submissions).toEqual([])
  await expect(page.getByText('模考用时 6 秒', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '记入备考时间' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('重叠')
  await expect(dialog.getByRole('button', { name: '确认记入' })).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认记入' }).click()
  await expect(page.getByText('已记入备考时间')).toBeVisible()
  await page.reload()
  await expect(page.getByText('已记入备考时间')).toBeVisible()
  expect(credits).toBe(1)
  expect(api.unexpected).toEqual([])
})

test('提前交卷保留模考实际时长，记账冲突提示核对', async ({ page }) => {
  const api = await mockApi(page)
  await page.route('**/api/tasks/practice', route => route.fulfill({ json: { task: {
    ...mock, deadline: '2026-12-16T03:00:00Z', attempt_id: api.savedAnswers ? 'result' : null,
  } } }))
  await page.route('**/api/attempts/result', route => route.fulfill({ json: {
    id: 'result', task_id: 'practice', kind: 'mock', score: 0, max_score: 2, answers: api.savedAnswers,
    duration_seconds: 65, study_time_recorded: false, study_time_overlap: false,
  } }))
  await page.route('**/api/attempts/result/study-time', route => route.fulfill({ status: 409, json: {
    code: 'mock_time_overlap', message: '已登记的模考时段重叠，请先核对。',
  } }))
  await page.goto('/practice/practice')
  await confirmSubmission(page)
  await expect(page.getByText('模考用时 1 分 5 秒', { exact: true })).toBeVisible({ timeout: 2500 })
  await page.getByRole('button', { name: '记入备考时间' }).click()
  await page.getByRole('button', { name: '确认记入' }).click()
  await expect(page.getByRole('alert')).toContainText('已登记的模考时段重叠')
  await page.getByRole('dialog').getByRole('button', { name: '取消' }).click()
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  expect(api.submissions).toHaveLength(1)
})

const pageUrl = '/api/tasks/practice/pages/'
const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

async function paperSetup(page: Page) {
  const api = await mockApi(page)
  const pages: { id: string, filename: string, url: string, revision: string, regions: unknown[] }[] = []
  await page.route('**/api/tasks/practice', route => route.fulfill({ json: { task: {
    ...mock, kind: 'paper', deadline: null, attempt_id: api.savedAnswers ? 'result' : null,
  } } }))
  await page.route('**/api/tasks/practice/pages', route => route.fulfill({ json: { pages } }))
  await page.route('**/api/tasks/practice/pages/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    const id = url.pathname.split('/').pop()!
    if (request.method() === 'GET') return route.fulfill({ contentType: 'image/png', body: picture })
    if (request.method() === 'DELETE') {
      pages.splice(pages.findIndex(item => item.id === id), 1)
      return route.fulfill({ status: 204 })
    }
    expect(request.method()).toBe('PUT')
    expect(request.postDataBuffer()).toEqual(picture)
    const item = { id, filename: url.searchParams.get('filename')!, url: pageUrl + id, regions: [], revision: 'upload-v1' }
    pages.push(item)
    return route.fulfill({ json: item })
  })
  await page.route('**/api/tasks/practice/pages/*/regions', route => {
    const { regions, base_revision } = route.request().postDataJSON()
    expect(base_revision).toBe(pages[0].revision)
    pages[0].regions = regions
    pages[0].revision = 'saved-' + regions.length
    return route.fulfill({ json: pages[0] })
  })
  return { api, pages }
}

test('纸卷原题号填涂，照片跨题框选与整页关联，识别确认后冻结回看', async ({ page }, info) => {
  const { api, pages } = await paperSetup(page)
  await page.route('**/api/tasks/practice/pages/*/recognize', route => route.fulfill({ json: {
    text: '37 A\n82 B', candidates: [{ question_id: 'q1', option_id: 'A' }, { question_id: 'q2', option_id: 'B' }],
  } }))
  await page.goto('/practice/practice')
  await page.getByRole('button', { name: '第 37 题选 B' }).click({ timeout: 2500 })
  await expect(page.locator('.page-caption')).toHaveText('纸卷作答')
  await expect(page).toHaveTitle('纸卷作答 · 备考手记')
  await page.getByRole('button', { name: '答卷照片', exact: true }).click()
  const file = page.getByLabel('选择照片', { exact: true })
  await file.setInputFiles({ name: '甲卷 1.png', mimeType: 'image/png', buffer: picture })
  const image = page.getByRole('img', { name: '甲卷 1.png' })
  await expect(image).toBeVisible()
  expect(pages[0].filename).toBe('甲卷 1.png')
  await page.getByRole('button', { name: '框选区域' }).click()
  const bounds = (await image.boundingBox())!
  await page.mouse.move(bounds.x + bounds.width * .1, bounds.y + bounds.height * .1)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width * .6, bounds.y + bounds.height * .4)
  await page.mouse.up()
  await page.getByLabel('区域批注').fill('核对比例')
  await page.getByRole('button', { name: '保存区域' }).click()
  await expect.poll(() => pages[0].regions.length).toBe(1)
  expect(pages[0].regions[0]).toMatchObject({ question_id: 'q1', x: expect.closeTo(.1, 1), width: expect.closeTo(.5, 1) })
  await page.getByLabel('关联题号').selectOption('q2')
  await page.getByRole('button', { name: '关联整页' }).click()
  await page.getByRole('button', { name: '保存区域' }).click()
  await expect.poll(() => pages[0].regions.length).toBe(2)
  expect(pages[0].regions[1]).toMatchObject({ question_id: 'q2', width: 1, height: 1 })
  await page.getByRole('button', { name: '本地识别' }).click()
  await expect(page.getByText('37 A\n82 B')).toBeVisible()
  expect(api.decisions.get('practice/q2')?.selected).toBeFalsy()
  await page.getByRole('button', { name: '确认填入第 82 题 B' }).click()
  await expect.poll(() => api.decisions.get('practice/q2')?.selected).toBe('B')
  await page.setViewportSize({ width: 320, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('paper.png') })
  await page.getByRole('button', { name: '快速填涂', exact: true }).click()
  await expect(page.getByRole('button', { name: '第 37 题选 B' })).toHaveAttribute('aria-pressed', 'true')
  await confirmSubmission(page)
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  expect(api.submissions).toEqual([{ answers: { q1: 'B', q2: 'B' } }])
  await page.reload()
  await page.getByRole('button', { name: '答卷照片', exact: true }).click()
  await expect(page.getByText('核对比例', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '删除照片' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '本地识别' })).toHaveCount(0)
  expect(api.unexpected).toEqual([])
})

test('手机传图只在点击后启动，停止会话与刷新同步，识别不可用时仍能手动核对和删除', async ({ page }) => {
  const { pages, api } = await paperSetup(page)
  const methods: string[] = []
  await page.route('**/api/tasks/practice/transfer', route => {
    methods.push(route.request().method())
    if (route.request().method() === 'DELETE') return route.fulfill({ status: 204 })
    return route.fulfill({ json: { url: 'http://127.0.0.1:4175/mock-upload',
      qr_url: 'data:image/png;base64,' + picture.toString('base64'), expires_at: new Date(Date.now() + 60000).toISOString() } })
  })
  await page.route('**/api/tasks/practice/pages/*/recognize', route => route.fulfill({ status: 503,
    json: { code: 'ocr_unavailable', message: '本机暂时无法识别' } }))
  await page.goto('/practice/practice')
  await page.getByRole('button', { name: '答卷照片', exact: true }).click({ timeout: 2500 })
  expect(methods).toEqual([])
  await page.getByRole('button', { name: '开启手机传图' }).click()
  await expect(page.getByRole('img', { name: /传图二维码/ })).toBeVisible()
  pages.push({ id: 'phone', filename: '手机拍摄.png', url: pageUrl + 'phone', regions: [], revision: 'phone-v1' })
  await page.getByRole('button', { name: '刷新照片' }).click()
  await expect(page.getByRole('img', { name: '手机拍摄.png' })).toBeVisible()
  await page.getByRole('button', { name: '停止传图' }).click()
  expect(methods).toEqual(['POST', 'DELETE'])
  await page.getByRole('button', { name: '本地识别' }).click()
  await expect(page.getByRole('alert')).toContainText('本机暂时无法识别')
  await page.getByRole('button', { name: '删除照片' }).click()
  await page.getByRole('button', { name: '确认删除' }).click()
  await expect.poll(() => pages.length).toBe(0)
  expect(api.unexpected).toEqual([])
})

test('答卷只接收合法格式，断网重试复用页 ID，编辑区域期间禁止交卷', async ({ page }) => {
  const { pages, api } = await paperSetup(page)
  const uploads: string[] = []
  await page.route('**/api/tasks/practice/pages/*', route => {
    if (route.request().method() !== 'PUT') return route.fallback()
    uploads.push(route.request().url())
    if (uploads.length === 1) return route.abort('connectionreset')
    return route.fallback()
  })
  await page.goto('/practice/practice')
  await page.getByRole('button', { name: '答卷照片', exact: true }).click()
  const file = page.getByLabel('选择照片', { exact: true })
  await file.setInputFiles({ name: 'bad.txt', mimeType: 'text/plain', buffer: Buffer.from('invalid') })
  await expect(page.getByRole('alert')).toContainText('15 MiB')
  expect(uploads).toHaveLength(0)
  await file.setInputFiles({ name: 'retry.png', mimeType: 'image/png', buffer: picture })
  await page.getByRole('button', { name: '重试上传' }).click()
  await expect(page.getByRole('img', { name: 'retry.png' })).toBeVisible()
  expect(uploads).toHaveLength(2)
  expect(uploads[0]).toBe(uploads[1])
  await page.getByRole('button', { name: '关联整页' }).click()
  await expect(page.getByRole('button', { name: '正式交卷' })).toBeDisabled()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await expect(page.getByRole('button', { name: '正式交卷' })).toBeEnabled()
  expect(pages[0].regions).toEqual([])
  expect(api.unexpected).toEqual([])
})

test('重开限时任务以服务端余时和已存选项为准，到期后网络恢复只读成绩', async ({ page }) => {
  const api = await mockApi(page)
  let reads = 0
  await page.clock.install({ time: new Date('2020-06-01T00:00:00Z') })
  await page.route('**/api/tasks/practice', route => {
    reads++
    if (reads === 3) return route.fulfill({ status: 503, json: { message: '收卷读取暂不可用' } })
    return route.fulfill({ json: { task: { ...mock,
      server_now: reads === 1 ? now : '2026-12-16T02:00:04Z', attempt_id: reads >= 4 ? 'result' : null,
    } } })
  })
  api.decisions.set('practice/q1', { question_id: 'q1', note: '', selected: 'A', excluded: [], uncertain: [],
    seconds: 1, choices: ['A'], confidence: 'independent', version: 1 })
  await page.goto('/practice/practice')
  await expect(page.getByRole('timer')).toContainText('00:00:06')
  await page.reload()
  await expect(page.getByRole('timer')).toContainText('00:00:02')
  await expect(page.getByRole('radio', { name: '方形' })).toBeChecked()
  api.savedAnswers = { q1: 'A' }
  await page.clock.fastForward(2500)
  await expect(page.getByRole('alert')).toContainText('收卷读取暂不可用')
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  await expect(page.getByRole('radio', { name: '方形' })).toBeDisabled()
  expect(api.submissions).toHaveLength(0)
  expect(api.unexpected).toEqual([])
})

test('手机触控从右下向左上框选，多处可归同题，离开照片关闭扫码入口', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
  const { pages, api } = await paperSetup(page)
  pages.push({ id: 'one', filename: '触控原稿.png', url: pageUrl + 'one', regions: [], revision: 'touch-initial' })
  const methods: string[] = []
  await page.route('**/api/tasks/practice/transfer', route => {
    methods.push(route.request().method())
    if (route.request().method() === 'DELETE') return route.fulfill({ status: 204 })
    return route.fulfill({ json: { url: 'http://127.0.0.1:4175/preview',
      qr_url: 'data:image/png;base64,' + picture.toString('base64'), expires_at: new Date(Date.now() + 60000).toISOString() } })
  })
  await page.goto('/practice/practice')
  const tap = (name: string) => page.getByRole('button', { name, exact: true }).tap()
  await tap('答卷照片')
  await tap('框选区域')
  const original = page.getByRole('img', { name: '触控原稿.png' })
  await original.scrollIntoViewIfNeeded()
  const bounds = (await original.boundingBox())!
  const session = await page.context().newCDPSession(page)
  for (const [type, fraction] of [['touchStart', .9], ['touchMove', .2], ['touchEnd', 0]] as const) {
    await session.send('Input.dispatchTouchEvent', {
      type, touchPoints: fraction ? [{ x: bounds.x + fraction * bounds.width, y: bounds.y + fraction * bounds.height }] : [],
    })
  }
  await tap('保存区域')
  await expect.poll(() => pages[0].regions.length).toBe(1)
  expect(pages[0].regions[0]).toMatchObject({ question_id: 'q1', x: expect.closeTo(.2, 1), height: expect.closeTo(.7, 1) })
  await tap('关联整页')
  await tap('保存区域')
  await expect.poll(() => pages[0].regions.length).toBe(2)
  expect(pages[0].regions[1]).toMatchObject({ question_id: 'q1' })
  await tap('开启手机传图')
  await expect(page.getByRole('img', { name: /传图二维码/ })).toBeVisible()
  await tap('逐题作答')
  await expect.poll(() => methods).toEqual(['POST', 'DELETE'])
  expect(api.pageErrors).toEqual([])
  await page.close()
})

test('模考断网重开立即同步所有题的草稿，剩余五秒可在截止前写入', async ({ page }) => {
  const api = await mockApi(page)
  await page.clock.install()
  let expired = false
  let offline = true
  const puts: string[] = []
  await page.route('**/api/tasks/practice', route => route.fulfill({ json: { task: {
    ...mock, server_now: '2026-12-16T02:00:01Z', attempt_id: expired ? 'result' : null,
  } } }))
  await page.route('**/api/tasks/practice/decisions/*', route => {
    puts.push(route.request().url().split('/').pop()!)
    return offline ? route.abort('connectionreset') : route.fallback()
  })
  await page.goto('/practice/practice')
  await page.getByRole('radio', { name: '圆形' }).check()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.evaluate(() => {
    sessionStorage.setItem('exam.question:practice', 'q2')
    sessionStorage.setItem('exam.practice.v1:practice', JSON.stringify({ q1: 'B', q2: 'A' }))
  })
  offline = false
  await page.reload()
  await expect(page.locator('#question-stem')).toContainText('82')
  await expect.poll(() => api.decisions.get('practice/q1')?.selected, { timeout: 1800 }).toBe('B')
  await expect.poll(() => api.decisions.get('practice/q2')?.selected).toBe('A')
  expect(puts.filter(id => id === 'q1')).toHaveLength(2)
  api.savedAnswers = Object.fromEntries(Array.from(api.decisions.values(), d => [d.question_id, d.selected!]))
  expired = true
  await page.clock.fastForward(5100)
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  await expect(page.getByRole('radio', { name: '圆形' })).toBeChecked()
  expect(api.submissions).toHaveLength(0)
})

test('照片过期修订保留新批注，载入最新区域后追加，删除携带已读版本', async ({ page }) => {
  const { pages } = await paperSetup(page)
  const image = { id: 'photo', filename: '修订.png', url: pageUrl + 'photo', regions: [] as unknown[], revision: 'first-blank' }
  pages.push(image)
  const versions: string[] = []
  await page.route('**/api/tasks/practice/pages/photo/regions', route => {
    const body = route.request().postDataJSON()
    versions.push(body.base_revision)
    if (body.base_revision !== image.revision) {
      return route.fulfill({ status: 409, json: { code: 'stale_page', message: '另一页面已更新区域' } })
    }
    image.regions = body.regions
    image.revision = 'new token'
    return route.fulfill({ json: image })
  })
  await page.goto('/practice/practice')
  await page.getByRole('button', { name: '答卷照片', exact: true }).click()
  await page.getByRole('button', { name: '关联整页' }).click()
  await page.getByLabel('区域批注').fill('窗口乙保留我的草稿')
  image.regions = [{ question_id: 'q2', x: 0, y: 0, width: 1, height: 1, note: '窗口甲刚刚保存' }]
  image.revision = 'other version'
  await page.getByRole('button', { name: '保存区域' }).click()
  await expect(page.getByRole('alert')).toContainText('另一页面')
  await page.getByRole('button', { name: '载入最新区域' }).click({ timeout: 2000 })
  await expect(page.getByText('窗口甲刚刚保存', { exact: true })).toBeVisible()
  await expect(page.getByLabel('区域批注')).toHaveValue('窗口乙保留我的草稿')
  await page.getByRole('button', { name: '保存区域' }).click()
  await expect.poll(() => image.regions.length).toBe(2)
  expect(versions).toEqual(['first-blank', 'other version'])
  expect(image.regions).toMatchObject([{ note: '窗口甲刚刚保存' }, { note: '窗口乙保留我的草稿' }])
  const deletion = page.waitForRequest(req => req.method() === 'DELETE')
  await page.getByRole('button', { name: '删除照片' }).click()
  await page.getByRole('button', { name: '确认删除' }).click()
  expect(new URL((await deletion).url()).searchParams.get('base_revision')).toBe('new token')
})

test('跨卷重号在填涂、关联、查看与读屏名称中都用练习序号区分', async ({ page }) => {
  const { pages, api } = await paperSetup(page)
  pages.push({ id: 'one', filename: '原稿.png', url: pageUrl + 'one', regions: [], revision: 'test-revision' })
  const duplicate = questions.map(q => ({ ...q, number: 37 }))
  await page.route('**/api/tasks/practice', route => route.fulfill({ json: { task: {
    ...mock, kind: 'paper', deadline: null, questions: duplicate,
  } } }))
  await page.goto('/practice/practice')
  const second = page.getByRole('button', { name: /原卷第 37 题.*练习第 2 题.*选 B/ })
  await second.click({ timeout: 2000 })
  await expect.poll(() => api.decisions.get('practice/q2')?.selected).toBe('B')
  expect(api.decisions.has('practice/q1')).toBe(false)
  await expect(page.locator('.bubble-number').last()).toContainText('练习第 2 题')
  await page.getByRole('button', { name: '答卷照片', exact: true }).click()
  await page.getByLabel('关联题号').selectOption({ label: '原卷第 37 题 · 练习第 2 题' })
  await page.getByRole('button', { name: '关联整页' }).click()
  await page.getByRole('button', { name: '保存区域' }).click()
  await page.getByRole('button', { name: /查看原卷第 37 题.*练习第 2 题/ }).click()
  await expect(page.locator('#question-stem')).toContainText('82')
})

test('开启传图回执丢失时撤销一次，退出时不误关后来开启的会话', async ({ page }) => {
  await paperSetup(page)
  const methods: string[] = []
  await page.route('**/api/tasks/practice/transfer', route => {
    methods.push(route.request().method())
    return route.request().method() === 'POST' ? route.abort('connectionreset') : route.fulfill({ status: 204 })
  })
  await page.goto('/practice/practice')
  await page.getByRole('button', { name: '答卷照片', exact: true }).click()
  await page.getByRole('button', { name: '开启手机传图' }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.getByRole('button', { name: '快速填涂', exact: true }).click()
  await expect.poll(() => methods, { timeout: 1600 }).toEqual(['POST','DELETE'])
})

test('同一纸卷由另一窗口重新开启传图，旧窗口退出不会撤销新会话', async ({ page, context }) => {
  const newer = await context.newPage()
  const requests: string[] = []
  for (const tab of [page, newer]) {
    await paperSetup(tab)
    await tab.route('**/api/tasks/practice/transfer', route => {
      requests.push((tab === page ? 'old ' : 'new ') + route.request().method())
      if (route.request().method() === 'DELETE') return route.fulfill({ status: 204 })
      return route.fulfill({ json: { url: 'http://127.0.0.1:4175/test',
        qr_url: 'data:image/png;base64,' + picture.toString('base64'), expires_at: new Date(Date.now() + 60000).toISOString() } })
    })
    await tab.goto('/practice/practice')
    await tab.getByRole('button', { name: '答卷照片', exact: true }).click()
    await tab.getByRole('button', { name: '开启手机传图' }).click()
    await expect(tab.getByRole('img', { name: /传图二维码/ })).toBeVisible()
  }
  await expect(page.getByRole('img', { name: /传图二维码/ })).toHaveCount(0)
  await page.getByRole('button', { name: '快速填涂', exact: true }).click()
  await newer.getByRole('button', { name: '停止传图' }).click()
  await expect(newer.getByRole('button', { name: '开启手机传图' })).toBeVisible()
  expect(requests).toEqual(['old POST', 'new POST', 'new DELETE'])
  await newer.close()
})

test('开启请求仍在传输时切走页面，主动尝试停止传图', async ({ page }) => {
  await paperSetup(page)
  const methods: string[] = []
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/tasks/practice/transfer', async route => {
    methods.push(route.request().method())
    if (route.request().method() === 'DELETE') return route.fulfill({ status: 204 })
    await hold
    await route.abort('connectionreset')
  })
  try {
    await page.goto('/practice/practice')
    await page.getByRole('button', { name: '答卷照片', exact: true }).click()
    await page.getByRole('button', { name: '开启手机传图' }).click()
    await expect.poll(() => methods).toEqual(['POST'])
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')))
    await expect.poll(() => methods).toEqual(['POST', 'DELETE'])
  } finally {
    release()
  }
  await expect(page.getByRole('alert')).toBeVisible()
  expect(methods).toEqual(['POST', 'DELETE'])
})
