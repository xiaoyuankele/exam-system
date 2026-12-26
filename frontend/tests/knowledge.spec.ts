import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { mockApi, confirmSubmission } from './fixtures'
import type { KnowledgeTopic } from '../src/api'

const today = '2026-12-16'
const first: KnowledgeTopic = {
  module: '资料分析', category: '增长', topic: '增长量', builtin: true,
  question: '相比去年，多了多少？', reference: '先做减法。',
  concept_ids: [], learned: false, retold: false, unresolved: false, material_bookmarks: [],
  available: 0, attempted: 0, correct: 0, wrong: 0, unanswered: 0, assisted: 0, guess: 0, reasons: [],
  open_task_id: null, open_concept_id: null, due_day: null, interval_days: 0, last_rating: null, history: [],
}
const old = { id: 'old', day: '2026-12-15', answer: '我的旧说法', question: '之前的问题', reference: '之前的要点',
  rating: 'good' as const, interval_days: 1, due_day: today }
const next = { ...first, topic: '混合增长率', question: '混合后在什么范围？', reference: '位于两者之间。' }
const personal = { ...first, category: '自定义', topic: '我记的口诀', builtin: false, learned: true, reference: null }
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const catalog = (page: Page) => page.getByRole('region', { name: '考点目录' })
const choose = (page: Page, name: string) => catalog(page).getByRole('button', { name, exact: true }).click({ timeout: 1800 })
const answer = (page: Page) => page.getByLabel('我的回答', { exact: true })
const allTopics = (page: Page) => page.getByRole('button', { name: /^全部考点/ }).click()

async function setup(page: Page, topics: KnowledgeTopic[]) {
  const api = await mockApi(page)
  const data = { today, topics }
  await page.route('**/api/knowledge', route => route.fulfill({ json: data }))
  return { api, data }
}

test('参考目录与自定义分别计算，检索筛选、切换和刷新保留本人草稿且不会泄露参考', async ({ page }, info) => {
  const groups = JSON.parse(readFileSync('../content/outline.json', 'utf8')) as { module: string, category: string, topics: string[] }[]
  const topics = groups.flatMap(g => g.topics.map(topic => ({ ...first, module: g.module, category: g.category, topic })))
  const { api } = await setup(page, [...topics, personal])
  await page.goto('/knowledge')
  await expect(page.getByRole('heading', { name: '知识地图' })).toBeVisible({ timeout: 1800 })
  await expect(page.getByText(/参考目录.*0\s*\/\s*120/)).toBeVisible()
  await allTopics(page)
  await expect(catalog(page).getByRole('heading', { level: 2, name: '考点目录' })).toHaveCount(1)
  await expect(page.getByText(/参考目录.*0\s*\/\s*120/)).toBeVisible()
  await expect(button(page, '展开参考')).toBeDisabled()
  await expect(page.getByText(first.reference!)).toHaveCount(0)
  await answer(page).fill('第一条草稿')
  await page.getByLabel('筛选模块').selectOption('资料分析')
  await page.getByLabel('筛选分类').selectOption('增长')
  await page.getByLabel('搜索考点').fill('混合')
  await expect(catalog(page).getByRole('button', { name: '增长量' })).toHaveCount(0)
  await choose(page, '混合增长率')
  await expect(answer(page)).toHaveValue('')
  await expect(page.getByText(/已保留.*草稿/)).toBeVisible()
  await answer(page).fill('第二条草稿')
  await page.reload()
  await expect(answer(page)).toHaveValue('第二条草稿')
  await choose(page, '核心概念')
  await expect(answer(page)).toHaveValue('第一条草稿')
  await page.getByLabel('筛选学习进度').selectOption({ label: '自定义' })
  await choose(page, personal.topic)
  await answer(page).fill('自己的记忆方法')
  await button(page, '展开参考').click()
  await expect(page.getByText(/暂无参考/)).toBeVisible()
  await expect(page.getByRole('link', { name: /去题库/ })).toHaveAttribute('href', /\/bank/)
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 720 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('map-' + width + '.png') })
  }
  expect(api.unexpected).toEqual([])
})

test('自评重试保留同一编号，204 后按服务端间隔展示历史，跨日显示到期', async ({ page }) => {
  const topic = structuredClone(first)
  const { data } = await setup(page, [topic])
  const writes: string[] = []
  await page.route('**/api/knowledge/checks/*', route => {
    const req = route.request()
    expect(req.method()).toBe('PUT')
    const id = req.url().split('/').pop()!
    writes.push(id)
    const body = req.postDataJSON()
    expect(body).toEqual({ module: first.module, topic: first.topic, answer: '我先做差', rating: 'good' })
    if (writes.length === 1) return route.abort()
    Object.assign(topic, { history: [{ ...old, id, day: today, question: first.question, reference: first.reference,
      answer: body.answer, interval_days: 3, due_day: '2026-12-19' }], due_day: '2026-12-19', interval_days: 3, last_rating: 'good' })
    return route.fulfill({ status: 204 })
  })
  await page.goto('/knowledge')
  await allTopics(page)
  await answer(page).fill('我先做差', { timeout: 1800 })
  await button(page, '展开参考').click()
  await expect(page.getByText(first.reference!)).toBeVisible()
  await button(page, '记得').click()
  await expect(page.getByRole('alert')).toContainText('重试')
  await page.reload()
  await button(page, '重试保存自评').click()
  await expect(page.getByText(/下次复习.*2026-12-19/).first()).toBeVisible()
  expect(writes).toEqual([writes[0], writes[0]])
  await expect(page.getByText(/参考目录.*0\s*\/\s*1/)).toBeVisible()
  await expect(page.getByText(/独立新题.*0\s*\/\s*0/).first()).toBeVisible()
  data.today = '2026-12-20'
  await page.reload()
  await expect(page.getByRole('button', { name: /到期复习.*1/ })).toBeVisible()
  await page.getByText(/历史自检/).first().click()
  await expect(page.getByText('我先做差', { exact: true })).toBeVisible()
  expect(writes).toHaveLength(2)
})

test('到期入口、当前待巩固和历史累计分开，保留课段和原笔记，采纳明日安排不会重复创建', async ({ page }) => {
  const reviewed = { ...first, wrong: 3, guess: 1, attempted: 2, correct: 1, learned: true, retold: true }
  const due = { ...next, concept_ids: ['c1'], history: [old], due_day: today, last_rating: old.rating, interval_days: 1,
    reasons: ['已到复习日期', '仍有未解决的疑问'], unresolved: true, material_bookmarks: [
      { id: 'b', material_id: 'movie', title: '方法课', kind: 'video' as const, position: 55.5, note: '基准' },
    ] }
  const { api } = await setup(page, [reviewed, due, { ...personal, reasons: ['借助提示 1 次'], assisted: 1 }])
  const items: object[] = [{ id: 'manual', title: '考点复习 · 资料分析 · 混合增长率', activity: 'review', status: 'todo', day: '2026-12-17' }]
  await page.route('**/api/plan?day=2026-12-17', route => route.fulfill({ json: { today, items } }))
  await page.route('**/api/knowledge/schedule', route => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().postDataJSON()).toEqual({ day: '2026-12-17', module: '资料分析', topic: '混合增长率' })
    items.push({ id: 'auto', title: '已修改标题', activity: 'review', status: 'todo', day: '2026-12-17',
      review_module: '资料分析', review_topic: '混合增长率', concept_id: 'c1' })
    return route.fulfill({ json: { id: 'auto' } })
  })
  await page.goto('/')
  await page.getByRole('link', { name: /到期复习.*1/ }).click({ timeout: 2200 })
  await expect(page.getByRole('heading', { name: next.topic })).toBeVisible()
  await expect(page.getByRole('link', { name: /方法课/ })).toHaveAttribute('href', '/materials/movie?position=55.5')
  await expect(page.getByRole('link', { name: /原笔记/ })).toHaveAttribute('href', /learning\?concept=c1/)
  await page.getByText(/历史自检/).first().click()
  await expect(page.getByText('之前的要点')).toBeVisible()
  await page.getByRole('button', { name: /待巩固.*2/ }).click()
  await expect(catalog(page).getByRole('button', { name: first.topic })).toHaveCount(0)
  await expect(catalog(page)).toContainText('借助提示 1 次')
  await button(page, '加入明日计划').click()
  await expect(page.getByRole('link', { name: /查看明日计划/ })).toHaveAttribute('href', '/plan?day=2026-12-17')
  await page.reload()
  await expect(page.getByRole('link', { name: /查看明日计划/ })).toBeVisible()
  expect(items).toHaveLength(2)
  await page.getByRole('button', { name: /全部考点/ }).click()
  await choose(page, first.topic)
  await expect(page.getByText(/答错 3 次/)).toBeVisible()
  await expect(page.getByText(/独立新题.*1\s*\/\s*2/).first()).toBeVisible()
  expect(api.unexpected).toEqual([])
})

test('新题交卷后回到原考点确认独立作答，后端证据更新后才计数', async ({ page }) => {
  const topic = { ...next, available: 1 }
  const { api } = await setup(page, [first, topic])
  const practice = { task_id: 'practice', question_id: 'q1', mode: 'unknown', outcome: null, attempt_id: null, submitted_at: null }
  await page.route('**/api/knowledge/practice', route => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().postDataJSON()).toEqual({ module: next.module, topic: next.topic })
    Object.assign(topic, { available: 0, open_task_id: 'practice', open_concept_id: 'c', concept_ids: ['c'] })
    return route.fulfill({ json: { task_id: 'practice', concept_id: 'c' } })
  })
  await page.route('**/api/tasks/practice', route => route.fulfill({ json: { task: { id: 'practice', title: '练习',
    attempt_id: practice.attempt_id, questions: [{ id: 'q1', stem: '观察比较对象', options: [{ id: 'x', text: '上期' }], images: [] }] } } }))
  await page.route('**/api/learning', route => route.fulfill({ json: { today, concepts: [{ id: 'c', concept: next.topic, practices: [practice] }] } }))
  api.onSubmit = async (route, answers) => {
    api.savedAnswers = answers
    Object.assign(practice, { attempt_id: 'result', outcome: 'correct', submitted_at: '2026-12-16T04:00:00Z' })
    Object.assign(topic, { open_task_id: null, open_concept_id: null })
    return route.fulfill({ json: { attempt_id: 'result' } })
  }
  await page.route('**/api/learning/practices/practice/mode', route => {
    expect(route.request().postDataJSON()).toEqual({ mode: 'independent' })
    practice.mode = 'independent'
    Object.assign(topic, { attempted: 1, correct: 1 })
    return route.fulfill({ status: 204 })
  })
  await page.goto('/knowledge')
  await allTopics(page)
  await choose(page, next.topic)
  await button(page, '开始新题练习').click()
  await page.getByRole('link', { name: '返回考点' }).click()
  await button(page, '继续练习').click()
  await page.getByRole('radio', { name: '上期' }).check()
  await confirmSubmission(page)
  await page.getByRole('link', { name: /返回考点，确认作答方式/ }).click()
  await expect(page.getByRole('heading', { name: next.topic })).toBeVisible()
  await expect(page.getByText(/独立新题.*0\s*\/\s*0/).first()).toBeVisible()
  await button(page, '独立作答').click()
  await expect(page.getByText(/独立新题.*1\s*\/\s*1/).first()).toBeVisible()
  expect(api.unexpected).toEqual([])
})

test('窄屏深链转为桌面后目录显示当前考点，标明笔记和独立验证的不同口径', async ({ page }) => {
  const topics = Array.from({ length: 100 }, (_, i) => ({ ...first, topic: String(i) + ' 计数', correct: 1, attempted: 1 }))
  await setup(page, topics)
  await page.setViewportSize({ width: 375, height: 740 })
  const params = new URLSearchParams({ module: first.module, topic: '95 计数' })
  await page.goto('/knowledge?' + params)
  await expect(page.getByRole('heading', { name: '95 计数' })).toBeVisible()
  await page.setViewportSize({ width: 1390, height: 820 })
  await expect(catalog(page).getByRole('button', { name: '95 计数' })).toBeInViewport({ timeout: 1300 })
  await expect(page.getByText(/未记笔记.*待复述/)).toBeVisible()
  await expect(page.getByText(/独立新题答对 1 \/ 1/)).toBeVisible()
})

test('筛选后前后考点只在匹配范围跳转，缺题 409 能到题库对应分类', async ({ page }) => {
  await setup(page, [first, { ...first, module: '数量关系', topic: '工程问题' }, { ...next, available: 1 }])
  await page.route('**/api/knowledge/practice', route => route.fulfill({ status: 409,
    json: { code: 'no_new_question', message: '没有可用的新题。' } }))
  await page.goto('/knowledge')
  await allTopics(page)
  await page.getByLabel('筛选模块').selectOption('资料分析')
  await button(page, '下一考点').click()
  await expect(page.getByRole('heading', { name: next.topic })).toBeVisible({ timeout: 1200 })
  await expect(button(page, '下一考点')).toBeDisabled()
  await button(page, '开始新题练习').click()
  await expect(page.getByRole('alert')).toContainText('没有可用的新题')
  const href = await page.getByRole('link', { name: /去题库/ }).getAttribute('href')
  expect(Object.fromEntries(new URL(href!, page.url()).searchParams)).toEqual({ module: '资料分析', category: '增长', topic: next.topic })
})

test('新建本人考点沿用学习速记，名称和复述归入自定义且不增加目录分母', async ({ page }) => {
  const { data } = await setup(page, [first])
  let record: { day: string, source_id: string, id: string }
  await page.route('**/api/learning', route => route.fulfill({ json: { today, concepts: [
    { id: 'a', concept: '分母口诀', module: '笔记', records: [record], practices: [] },
  ] } }))
  await page.route('**/api/learning/imports/preview', route => {
    const archive = route.request().postDataJSON()
    record = { day: archive.day, source_id: archive.source_id, id: archive.entries[0].id }
    expect(archive.entries[0]).toMatchObject({ module: '笔记', concept: '分母口诀', self_explanation: '先找基准。' })
    return route.fulfill({ json: { archive, id: 'notes', items: [{ issues: [] }], issues: [] } })
  })
  await page.route('**/api/learning/imports/notes/commit', route => {
    data.topics.push({ ...personal, module: '笔记', topic: '分母口诀', retold: true, concept_ids: ['a'] })
    return route.fulfill({ json: { added: 1, revised: 0, skipped: 0, concept_ids: { [record.id]: 'a' } } })
  })
  await page.goto('/knowledge')
  await button(page, '自定义考点').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('模块', { exact: true }).fill('笔记')
  await dialog.getByLabel('考点名称').fill('分母口诀')
  await dialog.getByLabel('本人复述').fill('先找基准。')
  await button(page, '保存考点').click()
  await expect(page.getByRole('heading', { name: '分母口诀' })).toBeVisible()
  await expect(page.getByText(/已学 · 已复述/)).toBeVisible()
  await expect(page.getByText(/参考目录.*0\s*\/\s*1/)).toBeVisible()
})

test('重名别名按速记日期、来源和条目标识定位到实际考点，手机重开不跳回目录首项', async ({ page }) => {
  const original = { ...first, concept_ids: ['rate'] }
  await setup(page, [{ ...first, module: '政治理论', topic: '核心概念', concept_ids: ['other'] }, original, next])
  let record: { day: string, source_id: string, id: string } | undefined
  await page.route('**/api/learning/imports/preview', route => {
    const archive = route.request().postDataJSON()
    record = { day: archive.day, source_id: archive.source_id, id: archive.entries[0].id }
    return route.fulfill({ json: { archive, id: 'alias', issues: [], items: [{ issues: [], matched_concept: '增长量' }] } })
  })
  await page.route('**/api/learning/imports/alias/commit', route => {
    original.retold = true
    return route.fulfill({ json: { added: 1, revised: 0, skipped: 0 } })
  })
  await page.route('**/api/learning', route => route.fulfill({ json: { today, concepts: [
    { id: 'other', practices: [], records: record ? [{ ...record, day: '2026-12-14' }, { ...record, id: 'other' },
      { ...record, source_id: 'other' }] : [] },
    { id: 'rate', concept: '增长量', practices: [], records: record ? [record] : [] },
  ] } }))
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/knowledge')
  await allTopics(page)
  await button(page, '搜索和选择考点').click()
  await page.getByLabel('搜索考点').fill('核心概念')
  await button(page, '自定义考点').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('模块', { exact: true }).fill('资料分析')
  await dialog.getByLabel('考点名称').fill('我的增量')
  await dialog.getByLabel('本人复述').fill('两期的差。')
  await button(page, '保存考点').click()
  const heading = page.getByRole('heading', { level: 2, name: first.topic, exact: true })
  await expect(heading).toBeVisible({ timeout: 1500 })
  await expect(page.getByRole('article').getByText(/· 已复述 ·/)).toBeVisible()
  expect(new URL(page.url()).searchParams.get('concept')).toBe('rate')
  await button(page, '搜索和选择考点').click()
  await expect(page.getByLabel('搜索考点')).toHaveValue('')
  await page.reload()
  await expect(heading).toBeVisible()
})

test('手机零到期隐藏空目录开关，切回全部后仍能展开并选考点', async ({ page }) => {
  await setup(page, [first, next])
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/knowledge?view=due')
  await expect(button(page, '浏览全部考点')).toBeVisible()
  await expect(button(page, '搜索和选择考点')).toHaveCount(0, { timeout: 800 })
  await button(page, '浏览全部考点').click()
  await button(page, '搜索和选择考点').click()
  await choose(page, next.topic)
  await expect(page.getByRole('heading', { name: next.topic })).toBeVisible()
})

test('手机选申论目录最后一项转桌面后整行不被视口底边裁掉', async ({ page }) => {
  const groups = JSON.parse(readFileSync('../content/outline.json', 'utf8')) as { module: string, category: string, topics: string[] }[]
  await setup(page, groups.flatMap(g => g.topics.map(topic => ({ ...first, module: g.module, category: g.category, topic }))))
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/knowledge?' + new URLSearchParams({ module: '申论', topic: '开头与结尾' }))
  await expect(page.getByRole('heading', { name: '开头与结尾', exact: true })).toBeVisible()
  for (const [width, height] of [[1280, 720], [1366, 768], [1024, 680], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    await expect(catalog(page).getByRole('button', { name: '开头与结尾' })).toBeInViewport({ ratio: 1, timeout: 1400 })
  }
})

test('全景七个题签与模块总览共用实际范围，补充考点独立计数，全景速记不关联默认题',async({page})=>{
  const groups = JSON.parse(readFileSync('../content/outline.json','utf8')) as {module:string,category:string,topics:string[]}[]
  const topics = groups.flatMap(g=>g.topics.map(topic=>({...first,module:g.module,category:g.category,topic})))
  Object.assign(topics[0], {learned:true, reasons:['仍有未解疑问'],due_day:today,concept_ids:['linked']})
  const {api}=await setup(page,[...topics,personal,{...personal,module:'个人笔记',topic:'读题顺序'}])
  await page.goto('/knowledge')
  await expect(answer(page)).toHaveCount(0)
  await expect(page.getByText(/参考目录.*1\s*\/\s*120/)).toBeVisible()
  const map=page.getByRole('group',{name:'山水全景'})
  await expect(map.getByRole('button')).toHaveCount(7,{timeout:1600})
  const ledger=page.getByRole('region',{name:'模块总览'})
  const row=ledger.getByRole('button',{name:/政治理论/})
  await expect(row).toContainText('时事政治')
  await expect(row).toHaveAccessibleName(/已学 1 .*12.*待巩固 1.*到期复习 1/)
  await expect(ledger.getByRole('button',{name:/资料分析/})).toContainText('补充 1')
  await button(page,'随手记').click()
  await expect(page.getByRole('dialog')).toContainText('手动速记')
  await page.keyboard.press('Escape')
  await map.getByRole('button',{name:'政治理论',exact:true}).press('Enter')
  await expect(page.getByRole('heading',{level:1,name:'政治理论'})).toBeVisible()
  await expect(catalog(page).getByRole('button')).toHaveCount(12)
  await expect(catalog(page)).not.toContainText('增长量')
  await choose(page,'重要会议')
  await answer(page).fill('两场会议先分时间')
  await page.reload()
  await expect(answer(page)).toHaveValue('两场会议先分时间')
  await expect(catalog(page).getByRole('button')).toHaveCount(12)
  await button(page,'返回知识全景').click()
  await expect(map).toBeVisible()
  await page.goForward()
  await expect(answer(page)).toHaveValue('两场会议先分时间')
  await page.goBack()
  await expect(map).toBeVisible()
  await ledger.getByRole('button',{name:/个人笔记/}).click()
  await expect(page.getByRole('heading',{name:'读题顺序'})).toBeVisible()
  expect(api.pageErrors).toEqual([])
})

test('全景搜索可按原题名直达，同名结果区分模块，键盘进入后只在该模块切换',async({page})=>{
  await setup(page,[{...first,topic:'倍数与翻番'},first,next,{...first,module:'数量关系',category:'计算'}])
  await page.goto('/knowledge')
  const search=page.getByLabel('搜索考点')
  await search.fill('倍数与翻番')
  await button(page,'倍数与翻番').click()
  await expect(answer(page)).toBeVisible()
  await button(page,'返回知识全景').click()
  await search.fill('增长量')
  await expect(page.getByRole('button',{name:/增长量.*资料分析/})).toBeVisible()
  await expect(page.getByRole('button',{name:/增长量.*数量关系/})).toBeVisible()
  await search.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading',{name:'数量关系',level:1})).toBeVisible()
  await expect(button(page,'下一考点')).toBeDisabled()
  await button(page,'返回知识全景').click()
  await search.fill('资料分析 混合')
  await search.press('Enter')
  await expect(page.getByRole('heading',{name:next.topic})).toBeFocused()
})

test('返回全景后即使绘制帧延迟，键盘已选第二项也不会被过期的焦点恢复打断',async({page})=>{
  await setup(page,[first,next,{...first,module:'数量关系',category:'计算'}])
  await page.goto('/knowledge')
  const search=page.getByLabel('搜索考点')
  await search.fill(next.topic)
  await button(page,next.topic).click()
  await expect(answer(page)).toBeVisible()
  await page.evaluate(()=>{
    const frame=window.requestAnimationFrame.bind(window)
    const waiting:FrameRequestCallback[]=[]
    window.requestAnimationFrame=fn=>location.search ? frame(fn) : waiting.push(fn)
    window.addEventListener('release-focus',()=>{
      window.requestAnimationFrame=frame
      for(const fn of waiting) fn(performance.now())
    },{once:true})
  })
  await button(page,'返回知识全景').click()
  await expect(page.getByRole('heading',{name:'知识地图',level:1})).toBeVisible()
  await search.fill('增长量')
  await search.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  const result=page.getByRole('button',{name:/增长量.*数量关系/})
  await expect(result).toBeFocused()
  await page.evaluate(()=>window.dispatchEvent(new Event('release-focus')))
  await expect(result).toBeFocused({timeout:800})
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading',{level:1,name:'数量关系'})).toBeVisible()
})

test('模块内到期范围和并排后续操作适配窄屏，深链直达，外部返回不循环',async({page})=>{
  await setup(page,[first,{...next,due_day:today},{...personal,module:'个人笔记',due_day:today}])
  await page.goto('/learning')
  await page.goto('/knowledge?module=资料分析&topic=增长量')
  await page.getByRole('button',{name:/到期复习.*1/}).click()
  await expect(page.getByRole('heading',{name:next.topic})).toBeVisible()
  await page.reload()
  await expect(catalog(page).getByRole('button')).toHaveCount(1)
  await answer(page).fill('我会先比较')
  await button(page,'展开参考').click()
  const practice=page.getByRole('region',{name:'新题验证'})
  const plan=page.getByRole('region',{name:'明日安排'})
  for (const width of [1440,1280,1024,390,320]) {
    await page.setViewportSize({width,height:800})
    const a=await practice.boundingBox()
    const b=await plan.boundingBox()
    expect(a).toBeTruthy()
    expect(b).toBeTruthy()
    if (width>=1024) {
      expect(Math.abs(a!.y-b!.y)).toBeLessThan(2)
      expect(a!.x+a!.width).toBeLessThanOrEqual(b!.x+1)
    } else expect(b!.y).toBeGreaterThanOrEqual(a!.y+a!.height-1)
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
  }
  await button(page,'返回知识全景').click()
  await expect(page.getByRole('region',{name:'模块总览'})).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/\/learning$/)
})

test('手机全景按实际模块切换，搜索和分类筛选不跨模块，空范围可恢复',async({page})=>{
  await setup(page,[first,next,personal,{...first,module:'数量关系',topic:'工程问题'}])
  await page.setViewportSize({width:320,height:568})
  await page.goto('/knowledge')
  const ledger=page.getByRole('region',{name:'模块总览'})
  await ledger.getByRole('button',{name:/资料分析/}).click()
  await page.getByLabel('搜索考点').fill('混合')
  await choose(page,next.topic)
  await expect(page.getByRole('heading',{name:next.topic})).toBeVisible()
  await page.getByRole('button',{name:/明日到期/}).click()
  await expect(button(page,'搜索和选择考点')).toHaveCount(0)
  await button(page,'浏览全部考点').click()
  await button(page,'搜索和选择考点').click()
  await page.getByLabel('筛选学习进度').selectOption('custom')
  await choose(page,personal.topic)
  await expect(page.getByRole('heading',{name:personal.topic})).toBeVisible()
  await button(page,'返回知识全景').click()
  await expect(ledger).toBeVisible()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
})

test('失效考点不能自动落到首项或写入学习操作，允许主动回模块，概念深链优先',async({page})=>{
  const {api}=await setup(page,[first,{...next,concept_ids:['active']}])
  const query=new URLSearchParams({module:'资料分析',topic:'已失效名称'})
  await page.goto('/knowledge?'+query)
  await expect(page.getByRole('heading',{name:'未找到这个考点'})).toBeVisible({timeout:1500})
  await expect(answer(page)).toHaveCount(0)
  await expect(button(page,'考点速记')).toHaveCount(0)
  await expect(button(page,'加入明日计划')).toHaveCount(0)
  await button(page,'随手记').click()
  await expect(page.getByRole('dialog')).toContainText('手动速记')
  await page.keyboard.press('Escape')
  expect(new URL(page.url()).searchParams.get('topic')).toBe('已失效名称')
  await button(page,'浏览本模块').click()
  await expect(page.getByRole('heading',{level:2,name:first.topic})).toBeVisible()
  await expect(answer(page)).toBeVisible()
  await page.goto('/knowledge?'+query+'&concept=active')
  await expect(page.getByRole('heading',{level:2,name:next.topic})).toBeVisible()
  await page.goto('/knowledge?module=gone&topic=missing')
  await expect(page.getByRole('heading',{name:'未找到这个考点'})).toBeVisible()
  await expect(button(page,'浏览本模块')).toHaveCount(0)
  await button(page,'返回知识全景').click()
  await expect(page.getByRole('region',{name:'模块总览'})).toBeVisible()
  expect(api.pageErrors).toEqual([])
})

for (const quantity of [1,2]) {
  test('到期直达 '+quantity+' 项，自评后保留结果和操作，手动切换才离开', async ({page})=>{
    const a = {...first,due_day:today,history:[old]}
    const b = {...next,due_day:today}
    await setup(page,quantity===1?[a]:[a,b])
    await page.route('**/api/knowledge/checks/*',route=>{
      const request = route.request()
      expect(request.postDataJSON().topic).toBe(first.topic)
      const record = {...old,id:request.url().split('/').pop()!,answer:'核对基数',day:today,
        rating:'good' as const,interval_days:3,due_day:'2026-12-19'}
      Object.assign(a,{due_day:record.due_day,history:[record,old]})
      return route.fulfill({status:204})
    })
    await page.goto('/knowledge?view=due')
    await answer(page).fill('核对基数')
    await button(page,'展开参考').click()
    await button(page,'记得').click()
    await expect(button(page,'到期复习 '+(quantity-1))).toBeVisible()
    await expect(page.getByText('已自评 · 记得')).toBeVisible({timeout:1300})
    await expect(page.getByRole('heading',{name:first.topic,exact:true})).toBeVisible()
    await expect(button(page,'加入明日计划')).toBeVisible()
    await expect(page.getByText(/下次复习.*2026-12-19/)).toBeVisible()
    if (quantity===1) {
      await expect(button(page,'下一考点')).toBeDisabled()
      await page.reload()
      await expect(page.getByRole('heading',{name:first.topic,exact:true})).toBeVisible()
      await button(page,'到期复习 0').click()
      await expect(button(page,'浏览全部考点')).toBeVisible()
    } else {
      await button(page,'下一个考点').click()
      await expect(page.getByRole('heading',{name:next.topic,exact:true})).toBeVisible()
      await expect(answer(page)).toHaveValue('')
    }
  })
}
