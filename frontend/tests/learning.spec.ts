import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { confirmSubmission, mockApi } from './fixtures'

const today = '2026-12-15'
const day = '2026-12-12'
const entry = {
  id: 'rate', module: '资料分析', concept: '增长率', aliases: ['增幅'], location: '讲义第 5 页',
  question: '为什么要除以上期？', explanation: '先确定比较基准。', self_explanation: '',
  unresolved: '下降时选哪一期？', example: '从 80 增至 100', next_step: '换成下降的例子', question_refs: [],
}
const archive = { version: 1, day, source: '课程一', source_id: 'lesson-one', entries: [entry] }
const record = { ...entry, day, source: archive.source, source_id: archive.source_id, revision: 2 }
const topic = {
  id: 'rate id', module: entry.module, concept: entry.concept, aliases: entry.aliases, records: [record],
  links: [], practices: [], reflection: '', resolved: false, defer_until: null,
  suggestion: { action: 'clarify', reason: '先处理下降时的比较基准。' },
}

async function learningApi(page: Page, concepts: unknown[] = []) {
  const api = await mockApi(page)
  await page.route('**/api/learning', route => route.fulfill({ json: { today, concepts } }))
  return api
}

test('今日无题也能从建议打开对应概念，刷新后保留原问题和出处', async ({ page }) => {
  const api = await learningApi(page, [topic])
  await page.route('**/api/tasks/today', route => route.fulfill({ json: {
    task: null, learning: { concept_id: topic.id, concept: topic.concept, reason: topic.suggestion.reason },
  } }))
  await page.goto('/')
  await expect(page.getByText('今日暂无任务')).toBeVisible()
  await expect(page.getByRole('button', { name: '添加任务', exact: true })).toBeVisible()
  await page.getByRole('link', { name: /增长率/ }).click({ timeout: 3000 })
  await page.reload()
  await expect(page.getByRole('heading', { name: '增长率', exact: true })).toBeVisible()
  await expect(page.getByText(entry.question, { exact: true })).toBeVisible()
  await expect(page.getByText(/讲义第 5 页/)).toBeVisible()
  expect(api.unexpected).toEqual([])
})

test('粘贴或选择 JSON，预览阻塞与行提醒，确认后回到历史学习日', async ({ page }) => {
  const concepts: unknown[] = []
  const api = await learningApi(page, concepts)
  let previews = 0
  let commits = 0
  await page.route('**/api/learning/imports/preview', route => {
    expect(route.request().postDataJSON()).toEqual(archive)
    previews++
    return route.fulfill({ json: {
      id: 'pending', archive, issues: previews === 1 ? ['来源冲突，请检查'] : [],
      items: [{ id: entry.id, status: 'revised', issues: ['题目待关联'], matched_concept: '增长率计算' }],
    } })
  })
  await page.route('**/api/learning/imports/pending/commit', route => {
    commits++
    concepts.push(topic)
    return route.fulfill({ json: { added: 0, skipped: 0, revised: 1 } })
  })
  await page.goto('/learning')
  await page.getByRole('button', { name: '导入归档' }).click({ timeout: 3000 })
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('粘贴 JSON').fill('{')
  await dialog.getByRole('button', { name: '预览导入' }).click()
  await expect(dialog.getByRole('alert')).toContainText('JSON')
  await dialog.getByLabel('粘贴 JSON').fill(JSON.stringify(archive))
  await dialog.getByRole('button', { name: '预览导入' }).click()
  await expect(dialog.getByText('来源冲突，请检查')).toBeVisible()
  await expect(dialog.getByRole('button', { name: '确认导入' })).toBeDisabled()
  expect(commits).toBe(0)
  await dialog.getByRole('button', { name: '返回修改' }).click()
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'lesson.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(archive)),
  })
  await dialog.getByRole('button', { name: '预览导入' }).click()
  await expect(dialog.getByText('题目待关联')).toBeVisible()
  await expect(dialog.getByText(/别名\s*增幅/)).toBeVisible()
  await expect(dialog.getByText(/条目标识\s*rate/)).toBeVisible()
  await expect(dialog.getByText('将并入「增长率计算」')).toBeVisible()
  await dialog.getByRole('button', { name: '确认导入' }).click()
  await expect(page.getByLabel('学习日期')).toHaveValue(day)
  await expect(page.getByText(/修订 1/)).toBeVisible()
  await expect(page.getByRole('link', { name: /增长率/ }).first()).toBeVisible()
  expect(commits).toBe(1)
  expect(api.unexpected).toEqual([])
})

test('本地归档按需读取，处理空列表与坏文件提醒，选中后仍需确认', async ({ page }) => {
  const api = await learningApi(page)
  let reads = 0
  await page.route('**/api/learning/inbox', route => {
    reads++
    return route.fulfill({ json: reads === 1 ? { files: [], issues: [] } : {
      files: [{ name: '2026-12-12-0123456789abcdef.json', archive }], issues: ['另有一份文件无法读取'],
    } })
  })
  await page.route('**/api/learning/imports/preview', route => {
    expect(route.request().postDataJSON()).toEqual(archive)
    return route.fulfill({ json: { id: 'chosen', archive, items: [{ id: entry.id, status: 'new', issues: [] }], issues: [] } })
  })
  await page.goto('/learning')
  await page.getByRole('button', { name: '导入归档' }).click()
  const dialog = page.getByRole('dialog')
  expect(reads).toBe(0)
  await dialog.getByRole('button', { name: '读取本地归档' }).click()
  await expect(dialog).toContainText('没有待导入的本地归档')
  await expect(dialog.getByLabel('粘贴 JSON')).toBeEditable()
  await dialog.getByRole('button', { name: '读取本地归档' }).click()
  await expect(dialog).toContainText('另有一份文件无法读取')
  await dialog.getByRole('button', { name: /课程一/ }).click()
  await expect(dialog.getByRole('button', { name: '确认导入' })).toBeEnabled()
  expect(api.unexpected).toEqual([])
})

test('速记可重试同一预览，模块与别名组合检索，日报和阶段报告导出', async ({ page }, info) => {
  const concepts: unknown[] = [topic]
  const api = await learningApi(page, concepts)
  await page.route(url => url.pathname === '/api/study-time', route => route.fulfill({ json: {
    today, week_start: '2026-12-14', planned_minutes: 90, total_seconds: 367, timer: null,
    entries: [{ id: 'timed', day: today, activity: 'practice', seconds: 367, source: 'timer' }],
  } }))
  let commits = 0
  let previews = 0
  await page.route('**/api/learning/imports/preview', route => {
    const draft = route.request().postDataJSON()
    expect(draft.entries[0]).toMatchObject({ module: '数量关系', concept: '比例', unresolved: '基数怎么找？' })
    expect(draft.day).toBe(today)
    previews++
    return route.fulfill({ json: { id: 'quick', archive: draft, issues: [],
      items: [{ id: draft.entries[0].id, status: 'new', issues: [] }] } })
  })
  await page.route('**/api/learning/imports/quick/commit', route => {
    commits++
    if (commits === 1) return route.fulfill({ status: 503, json: { message: '稍后再试' } })
    concepts.push({ ...topic, id: 'second', concept: '比例', module: '数量关系', aliases: [],
      records: [{ ...record, day: today, module: '数量关系', concept: '比例', aliases: [], unresolved: '基数怎么找？' }] })
    return route.fulfill({ json: { added: 1, skipped: 0, revised: 0 } })
  })
  await page.goto('/learning')
  await page.getByRole('button', { name: '写速记' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '详细录入' }).click()
  await dialog.getByLabel('模块', { exact: true }).fill('数量关系')
  await dialog.getByLabel('概念', { exact: true }).fill('比例')
  await dialog.getByLabel('待解疑问').fill('基数怎么找？')
  await dialog.getByRole('button', { name: '保存速记' }).click()
  await expect(dialog.getByRole('alert')).toContainText('稍后再试')
  await dialog.getByRole('button', { name: '确认导入' }).click()
  await expect(dialog).toHaveCount(0)
  expect(previews).toBe(1)
  const log = page.getByRole('region', { name: '学习日志' })
  await expect(log).toContainText('基数怎么找？')
  await page.getByRole('button', { name: '导出 Markdown' }).click()
  async function download() {
    const downloaded = page.waitForEvent('download')
    await dialog.getByRole('button', { name: '下载 Markdown' }).click()
    return readFile(await (await downloaded).path(), 'utf8')
  }
  const note = await download()
  expect(note).toContain('基数怎么找？')
  expect(note).not.toContain('## 资料分析')
  expect(note).toContain('Codex')
  await page.getByRole('button', { name: '导出 Markdown' }).click()
  await dialog.getByLabel('导出范围').selectOption('stage')
  await dialog.getByLabel('开始日期').fill(day)
  const report = await download()
  expect(report).toContain('增长率')
  expect(report).toContain('比例')
  await page.getByLabel('筛选模块').selectOption('资料分析')
  await page.getByLabel('搜索概念').fill('增幅')
  const library = page.getByRole('region', { name: '概念索引' })
  await expect(library.getByRole('link')).toHaveCount(1)
  await expect(library).toContainText('增长率')
  await page.getByLabel('筛选模块').selectOption('数量关系')
  await expect(library.getByRole('link')).toHaveCount(0)
  await page.getByLabel('搜索概念').fill('')
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 850 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('learning-' + width + '.png'), fullPage: true })
  }
  expect(api.unexpected).toEqual([])
  expect(api.pageErrors).toEqual([])
})

test('补复述、推迟和恢复，关联新题、交卷返回、确认方式并回看括注', async ({ page }, info) => {
  const concept = structuredClone(topic)
  const api = await learningApi(page, [concept])
  const changes: unknown[] = []
  const base = '**/api/learning/concepts/rate%20id/'
  await page.route(base + 'progress', route => {
    const data = route.request().postDataJSON()
    changes.push(data)
    Object.assign(concept, data, { suggestion: { action: 'link', reason: '再找一道新题。' } })
    return route.fulfill({ status: 204 })
  })
  await page.route('**/api/bank/questions', route => route.fulfill({ json: {
    questions: [{ id: 'bank-q', number: 18, paper: '原创资料卷', qid: 'rate-18', stem: '增长了多少？' }],
  } }))
  await page.route(base + 'links', route => {
    expect(route.request().postDataJSON()).toEqual({ question_ids: ['bank-q'] })
    Object.assign(concept, { links: [{ paper: '原创资料卷', number: 18, qid: 'rate-18', question_id: 'bank-q', seen: false }],
      suggestion: { action: 'practice', reason: '可以开始一次独立练习。' } })
    return route.fulfill({ status: 204 })
  })
  const practice = { task_id: 'practice', question_id: 'bank-q', mode: 'unknown', outcome: null, attempt_id: null, submitted_at: null }
  await page.route(base + 'practice', route => {
    Object.assign(concept, { practices: [practice], suggestion: { action: 'continue', reason: '练习未完成。' } })
    return route.fulfill({ json: { task_id: practice.task_id } })
  })
  await page.route('**/api/tasks/practice', route => route.fulfill({ json: { task: {
    id: 'practice', title: '增长率练习', attempt_id: practice.attempt_id,
    questions: [{ id: 'bank-q', stem: '增长了多少？', options: [{ id: 'a', text: '四分之一' }], images: [] }],
  } } }))
  api.onSubmit = async (route, answers) => {
    api.savedAnswers = answers
    Object.assign(practice, { attempt_id: 'result', outcome: 'correct', submitted_at: today + 'T10:00:00+08:00' })
    Object.assign(concept, { suggestion: { action: 'verify', reason: '确认作答方式。' } })
    await route.fulfill({ json: { attempt_id: 'result' } })
  }
  await page.route('**/api/attempts/result', route => route.fulfill({ json: {
    id: 'result', task_id: 'practice', answers: api.savedAnswers, score: 1, max_score: 1, review: null,
    review_status: 'not_started', annotations: [{ id: 'note', question_id: 'bank-q', target: 'stem',
      option_id: null, start: 0, end: 2, quote: '增长', note: '先找上期' }],
    results: [{ question_id: 'bank-q', outcome: 'correct', correct_option_id: 'a', explanation: '分母用上期。', explanation_images: [] }],
  } }))
  await page.route('**/api/learning/practices/practice/mode', route => {
    expect(route.request().postDataJSON()).toEqual({ mode: 'independent' })
    practice.mode = 'independent'
    concept.suggestion = { action: 'done', reason: '本次已独立答对。' }
    return route.fulfill({ status: 204 })
  })

  await page.goto('/learning?concept=rate%20id')
  await page.getByLabel('补充复述').fill('基准是上期。')
  await page.getByLabel('疑问已解决').check()
  await page.getByRole('button', { name: '保存学习进度' }).click()
  await expect(page.getByText('再找一道新题。')).toBeVisible()
  await page.getByLabel('推迟到').fill('2026-12-19')
  await page.getByRole('button', { name: '保存学习进度' }).click()
  await expect(page.getByRole('button', { name: '恢复建议' })).toBeEnabled()
  await page.getByLabel('补充复述').fill('还未想好')
  await expect(page.getByRole('button', { name: '恢复建议' })).toBeDisabled()
  await expect(page.getByText(/先保存或取消/)).toBeVisible()
  expect(changes).toHaveLength(2)
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('button', { name: '恢复建议' }).click()
  await expect.poll(() => changes.length).toBe(3)
  expect(changes[2]).toEqual({ reflection: '基准是上期。', resolved: true, defer_until: null })
  await page.getByRole('button', { name: '关联题目' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('checkbox', { name: /增长了多少/ }).check()
  await dialog.getByRole('button', { name: '确认关联' }).click()
  await page.getByRole('button', { name: '开始练习' }).click()
  await page.getByRole('radio', { name: '四分之一' }).check()
  await confirmSubmission(page)
  await expect(page.getByText('（先找上期）')).toBeVisible()
  await page.getByRole('link', { name: /返回概念/ }).click()
  await page.getByRole('button', { name: '独立作答' }).click()
  await expect(page.getByText('本次已独立答对。')).toBeVisible()
  await page.setViewportSize({ width: 320, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('concept.png'), fullPage: true })
  await page.getByRole('link', { name: '回看作答与括注' }).click()
  await expect(page.getByText('（先找上期）')).toBeVisible()
  expect(api.unexpected).toEqual([])
  expect(api.pageErrors).toEqual([])
})

test('只有练习的学习日按本地日期汇总，导出保留选项、括注与缺失详情链接', async ({ page }) => {
  const practice = {
    task_id: 'math', attempt_id: 'done', question_id: 'bank-q', submitted_at: today + 'T09:20:00+08:00',
    outcome: 'wrong', mode: 'independent',
  }
  const concept = { ...topic, practices: [
    practice, { ...practice, task_id: 'other', attempt_id: 'missing', mode: 'repeat', outcome: 'correct' },
    { ...practice, task_id: 'pending', attempt_id: null, submitted_at: null, outcome: null, mode: 'unknown' },
  ] }
  const api = await learningApi(page, [concept])
  let reads = 0
  await page.route('**/api/attempts/done', route => {
    reads++
    return route.fulfill({ json: {
      id: 'done', task_id: 'math', answers: { 'bank-q': 'B' }, score: 0, max_score: 1,
      results: [{ question_id: 'bank-q', correct_option_id: 'A', outcome: 'wrong', explanation: '用上期的值。', explanation_images: [] }],
      annotations: [{ id: 'n', question_id: 'bank-q', target: 'option', option_id: 'B', quote: '本期', note: '我在这里犹豫过' }],
    } })
  })
  await page.route('**/api/attempts/missing', route => route.fulfill({ status: 503, json: { message: '暂时不可用' } }))
  await page.route('**/api/tasks/math', route => route.fulfill({ json: { task: {
    id: 'math', questions: [{ id: 'bank-q', stem: '分母选哪期？', options: [{ id: 'B', text: '本期' }, { id: 'A', text: '上期' }] }],
  } } }))
  await page.route('**/api/tasks/other', route => route.fulfill({ status: 404, json: { message: '不可用' } }))
  await page.route(url => url.pathname === '/api/study-time', route => route.fulfill({ json: { entries: [] } }))
  await page.goto('/learning?day=' + day)
  const log = page.getByRole('region', { name: '学习日志' })
  await expect(log.getByRole('button', { name: '今天' })).toBeEnabled()
  await log.getByRole('button', { name: '今天' }).click()
  await expect(log).not.toContainText('还没有学习记录')
  await expect(log).toContainText(/答错.*独立作答/)
  await expect(log).toContainText('旧题重做')
  await expect(log.getByRole('link', { name: /回看作答/ })).toHaveCount(2)
  await expect(page.locator('.learn-stats')).toContainText('0 / 1')
  expect(reads).toBe(0)
  await page.getByRole('button', { name: '导出 Markdown' }).click()
  await page.getByLabel('导出范围').selectOption('week')
  const pending = page.waitForEvent('download')
  await page.getByRole('button', { name: '下载 Markdown' }).click()
  const report = await readFile(await (await pending).path(), 'utf8')
  expect(report).toContain('2026-12-14 至 2026-12-20')
  expect(report).toContain('我的选择　B')
  expect(report).toContain('参考答案　A')
  expect(report).toContain('我在这里犹豫过')
  expect(report).toContain('/practice/other')
  expect(reads).toBe(1)
  expect(api.unexpected).toEqual([])
})

test('跨来源记录按概念统计，已见题、提示、猜答不算独立新题，明日建议服从可用时长和推迟日期', async ({ page }) => {
  const practices = ['assisted', 'guess', 'repeat', 'unknown'].map(mode => ({
    task_id: mode, attempt_id: 'attempt-' + mode, question_id: mode, mode, outcome: 'correct',
    submitted_at: '2026-12-11T23:00:00+08:00',
  }))
  const continued = { ...topic, id: 'later', concept: '分数运算', defer_until: '2026-12-20',
    records: [{ ...record, id: 'another', concept: '分数运算' }],
    suggestion: { action: 'verify', reason: '稍后确认作答方式' } }
  const main = {
    ...topic, practices,
    records: [{ ...record, day: today, source_id: 'second', source: '同概念第二次', self_explanation: '以上期为基准。' }, record],
    links: [{ question_id: 'assisted', number: 9, qid: 'assisted', seen: true, paper: '已讲试卷' },
      { question_id: null, number: null, qid: 'absent', seen: false, paper: '待补试卷' }],
  }
  const api = await learningApi(page, [continued, main])
  await page.goto('/learning')
  const stats = page.locator('.learn-stats')
  await expect(stats).toContainText(/接触概念\s*2.*已复述\s*1.*待验证\s*2.*独立新题答对\s*0\s*\/\s*0/)
  const tomorrow = page.getByRole('region', { name: '明日建议' })
  await expect(tomorrow).toContainText('约 10 分钟')
  await tomorrow.getByLabel('明日可用分钟').fill('5')
  await expect(tomorrow.getByRole('link')).toHaveCount(0)
  await page.getByRole('region', { name: '学习日志' }).getByRole('button', { name: day }).click()
  await page.getByRole('region', { name: '学习日志' }).getByRole('link', { name: /课程一.*增长率/ }).first().click()
  await expect(page.getByText(entry.question, { exact: true }).last()).toBeVisible()
  await expect(page.getByText('待关联', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '开始练习' })).toHaveCount(0)
  await expect(page.getByText(/旧题重做，单独记录/)).toBeVisible()
  await page.getByRole('link', { name: '返回学习中心' }).click()
  await expect(page.getByLabel('学习日期')).toHaveValue(day)
  expect(api.unexpected).toEqual([])
})
