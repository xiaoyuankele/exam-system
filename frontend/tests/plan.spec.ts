import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './fixtures'
import type { PlanItem, PlanWeek, StudyTime, TimerCommand } from '../src/api'

const today = '2026-12-16'
const monday = '2026-12-14'
const name = '分清增长率的基期'
const concept = {
  id: '69ad871c-b7ef-4588-9138-d4727899e817', module: '资料分析', concept: '增长率', aliases: [],
  records: [], practices: [], links: [], reflection: '', resolved: false, defer_until: null,
  suggestion: { action: 'clarify', reason: '回顾比较基准' },
}

async function setup(page: Page) {
  const api = await mockApi(page)
  api.empty = true
  const plan: PlanWeek = { today, week_start: monday, stages: [], focuses: [], items: [], carryover: [] }
  const time: StudyTime = { today, week_start: monday, entries: [], total_seconds: 0, planned_minutes: 240, timer: null }
  const commands: TimerCommand[] = []
  const writes: string[] = []
  await page.route('**/api/learning', route => route.fulfill({ json: { today, concepts: [concept] } }))
  await page.route(url => url.pathname === '/api/plan', route => {
    const day = new URL(route.request().url()).searchParams.get('day') || plan.today
    const week_start = day >= '2026-12-21' ? '2026-12-21' : day < monday ? '2026-12-07' : monday
    return route.fulfill({ json: { ...plan, week_start } })
  })
  await page.route('**/api/plan/*/*', route => {
    const request = route.request()
    expect(request.method()).toBe('PUT')
    const [resource, id] = new URL(request.url()).pathname.split('/').slice(-2)
    const input = request.postDataJSON()
    expect(input).not.toHaveProperty('id')
    expect(input).not.toHaveProperty('actual_seconds')
    expect(input).not.toHaveProperty('original_day')
    writes.push(id)
    const list = plan[resource as 'stages' | 'focuses' | 'items']
    const old = list.find(item => item.id === id)
    if (old) Object.assign(old, input)
    else list.push({ ...input, id, original_day: input.day, actual_seconds: 0 })
    return route.fulfill({ status: 204 })
  })
  await page.route(url => url.pathname === '/api/study-time', route => route.fulfill({ json: time }))
  await page.route('**/api/study-time/timer', route => {
    const command: TimerCommand = route.request().postDataJSON()
    commands.push(command)
    if (command.action === 'finish') {
      const item = plan.items.find(row => row.id === time.timer?.plan_item_id)!
      item.actual_seconds += 73
      time.entries.push({ id: command.id, activity: item.activity, day: today, seconds: 73, source: 'timer', plan_item_id: item.id })
      time.total_seconds += 73
      time.timer = null
    } else {
      time.timer = { id: command.id, day: today, elapsed_seconds: 12, activity: command.activity ?? time.timer!.activity,
        plan_item_id: command.plan_item_id ?? time.timer?.plan_item_id, version: command.version + 1,
        state: command.action === 'pause' ? 'paused' : 'running' }
    }
    return route.fulfill({ status: 204 })
  })
  return { api, plan, time, commands, writes }
}

test('从空白工作台建立阶段、周重点和日任务，计时恢复后只记一次', async ({ page }, info) => {
  const { api, plan, commands } = await setup(page)
  await page.goto('/')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog')
  await page.getByRole('link', { name: '备考计划', exact: true }).click({ timeout: 3000 })
  await button('新增阶段').click()
  await dialog.getByLabel('阶段名称').fill('基础巩固')
  await dialog.getByLabel('阶段目标').fill('独立完成资料分析')
  await dialog.getByRole('button', { name: '保存阶段' }).click()
  await expect(page.getByText('基础巩固').first()).toBeVisible()
  await button('新增周重点').click()
  await dialog.getByLabel('周重点名称').fill('识别比较对象')
  await dialog.getByRole('button', { name: '保存周重点' }).click()
  await expect(page.getByText('识别比较对象').first()).toBeVisible()
  await button('添加任务').click()
  await dialog.getByLabel('任务名称').fill(name)
  await dialog.getByLabel('关联周重点').selectOption(plan.focuses[0].id)
  await dialog.getByLabel('关联概念').selectOption(concept.id)
  await dialog.getByLabel('完成标准').fill('复述一次，做一道新题')
  await dialog.getByRole('button', { name: '保存任务' }).click()
  await expect.poll(() => plan.items.length).toBe(1)
  expect(plan.items[0]).toMatchObject({ day: today, title: name, concept_id: concept.id, focus_id: plan.focuses[0].id })
  await page.getByRole('link', { name: '今日任务', exact: true }).click()
  await expect(page.getByRole('heading', { name })).toBeVisible()
  await page.screenshot({ path: info.outputPath('dashboard.png'), fullPage: true })
  await button('为' + name + '计时').click()
  const done = page.getByRole('checkbox', { name })
  await expect(done).toBeDisabled()
  await page.getByRole('button', { name: /编辑任务/ }).click()
  await expect(dialog.getByRole('button', { name: '取消任务' })).toBeDisabled()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await button('暂停计时').click()
  await expect(done).toBeEnabled()
  await done.check()
  await expect(button('继续计时')).toBeDisabled()
  await expect(button('结束计时')).toBeEnabled()
  await page.getByRole('link', { name: '备考时间', exact: true }).click()
  await expect(button('继续计时')).toBeDisabled()
  await page.getByRole('link', { name: '今日任务', exact: true }).click()
  await done.uncheck()
  await expect(button('继续计时')).toBeEnabled()
  await page.reload()
  await button('继续计时').click()
  await button('结束计时').click()
  await expect(page.getByText(/实记 1 分 13 秒/)).toBeVisible()
  expect(commands.map(command => command.version)).toEqual([0, 1, 2, 3])
  expect(commands[0].plan_item_id).toBe(plan.items[0].id)
  await page.getByRole('checkbox', { name }).check()
  await expect.poll(() => plan.items[0].status).toBe('done')
  await page.reload()
  await expect(page.getByRole('checkbox', { name })).toBeChecked()
  expect(api.unexpected).toEqual([])
  expect(api.pageErrors).toEqual([])
})

test('采纳建议后可延期、取消和恢复，保存失败保留同一任务标识', async ({ page }) => {
  const { api, plan } = await setup(page)
  let failedId = ''
  await page.route('**/api/plan/items/*', route => {
    failedId = route.request().url().split('/').pop()!
    return route.fulfill({ status: 503, json: { message: '暂时离线' } })
  }, { times: 1 })
  await page.goto('/learning')
  await page.getByRole('button', { name: '加入明日计划' }).click({ timeout: 3000 })
  const dialog = page.getByRole('dialog')
  const save = dialog.getByRole('button', { name: '保存任务' })
  await save.click()
  await expect(dialog.getByRole('alert')).toContainText('暂时离线')
  await save.click()
  await expect.poll(() => plan.items.length).toBe(1)
  expect(plan.items[0]).toMatchObject({ id: failedId, concept_id: concept.id, day: '2026-12-17', status: 'todo' })
  await page.goto('/plan?day=2026-12-17')
  await page.getByRole('button', { name: /编辑任务/ }).click()
  await dialog.getByLabel('安排日期').fill('2026-12-18')
  await save.click()
  await expect.poll(() => plan.items[0].day).toBe('2026-12-18')
  await page.getByRole('button', { name: /编辑任务/ }).click()
  await dialog.getByRole('button', { name: '取消任务' }).click()
  await expect.poll(() => plan.items[0].status).toBe('cancelled')
  await page.getByRole('button', { name: /恢复任务/ }).click()
  await expect.poll(() => plan.items[0].status).toBe('todo')
  expect(plan.items[0].original_day).toBe('2026-12-17')
  expect(api.unexpected).toEqual([])
})

test('首页短题签使用本地书法字，长题名和数字混排回到宋体，窄屏完整显示', async ({ page }) => {
  const { plan } = await setup(page)
  const item: PlanItem = { id: 'one', day: today, title: '弄清两期比重的变化', activity: 'theory',
    minutes: 25, criterion: '', focus_id: null, concept_id: null, status: 'todo', original_day: today, actual_seconds: 0 }
  plan.items.push(item)
  await page.setViewportSize({ width: 320, height: 680 })
  for (const [title, font] of [
    [item.title, 'Ma Shan Zheng'],
    ['计算 15% 的增长率', 'Noto Serif SC Variable'],
    ['比较两期比重时如何判断分子和分母的变化方向', 'Noto Serif SC Variable'],
  ]) {
    item.title = title
    await page.goto('/')
    const heading = page.getByRole('heading', { level: 1, name: title })
    await expect(heading).toBeVisible()
    const family = await heading.evaluate(async element => {
      await document.fonts.ready
      const first = getComputedStyle(element).fontFamily.split(',')[0].replace(/["']/g, '')
      return [...document.fonts].some(face => face.family.replace(/["']/g, '') === first && face.status === 'loaded')
        ? first : ''
    })
    expect(family).toBe(font)
    expect(await heading.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
})

test('计时数字换位时读数宽度稳定，仍保留可读时长', async ({ page }) => {
  const { time } = await setup(page)
  const positions: number[][] = []
  for (const [elapsed, label] of [[0, '00:00:00'], [40271, '11:11:11'], [86388, '23:59:48']] as const) {
    time.timer = { id: 'timer', day: today, activity: 'theory', state: 'paused', elapsed_seconds: elapsed,
      version: 1, plan_item_id: null }
    await page.goto('/')
    const clock = page.getByRole('timer')
    await expect(clock).toHaveText(label)
    await expect(clock).toHaveAttribute('datetime', 'PT' + elapsed + 'S')
    positions.push(await clock.evaluate(async el => {
      await document.fonts.ready
      // Measure the digit slots. A text range also includes glyph overhang.
      const origin = el.getBoundingClientRect().left
      return Array.from(el.children, digit => digit.getBoundingClientRect().right - origin)
    }))
  }
  expect(positions[0]).toHaveLength(8)
  expect(positions[1]).toEqual(positions[0])
  expect(positions[2]).toEqual(positions[0])
})

test('窄屏按周查看安排与待办，键盘可以选择日期', async ({ page }, info) => {
  const { plan } = await setup(page)
  const item: PlanItem = { id: 'one', day: '2026-12-17', title: name, activity: 'practice', minutes: 25,
    criterion: '列出判断步骤', focus_id: null, concept_id: null, status: 'todo', original_day: today, actual_seconds: 0 }
  plan.items.push(item)
  plan.carryover.push({ ...item, id: 'earlier', day: '2026-12-02', title: '补听上次课程' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.getByRole('button', { name: /12月17日/ }).press('Enter', { timeout: 3000 })
  await expect(page.getByRole('checkbox', { name })).toBeVisible()
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 850 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (width === 390) await page.screenshot({ path: info.outputPath('mobile.png') })
  }
})

test('手动补记选择关联任务，跨周改期保留原重点链接', async ({ page }) => {
  const { plan, time, api } = await setup(page)
  const item: PlanItem = {
    id: 'tracked', day: today, title: name, activity: 'review', minutes: 12, criterion: '',
    status: 'todo', focus_id: 'source', original_focus_id: 'source', concept_id: null,
    original_day: '2026-12-08', actual_seconds: 0,
  }
  plan.items.push(item)
  await page.route('**/api/study-time/entries/*', route => {
    const body = route.request().postDataJSON()
    expect(body).toEqual({ plan_item_id: item.id, activity: 'review', day: today, seconds: 310 })
    time.entries.push({ ...body, id: 'manual', source: 'manual' })
    time.total_seconds = 310
    item.actual_seconds = 310
    return route.fulfill({ status: 204 })
  })
  await page.goto('/time')
  await page.getByRole('button', { name: '补记时长' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('关联计划任务').selectOption(item.id)
  await dialog.getByLabel('分钟', { exact: true }).fill('5')
  await dialog.getByLabel('秒', { exact: true }).fill('10')
  await dialog.getByRole('button', { name: '保存记录' }).click()
  await expect(page.getByRole('list', { name: '学习记录' })).toContainText(name)
  await page.getByRole('link', { name: '今日任务' }).click()
  await expect(page.getByText('实记 5 分 10 秒')).toBeVisible()
  await expect(page.getByRole('link', { name: /原周重点/ })).toHaveAttribute('href', '/plan?day=2026-12-08#focus-source')
  expect(api.unexpected).toEqual([])
})

test('采纳建议的弹窗可用取消和 Escape 退出，关闭后刷新不再弹出', async ({ page }) => {
  const { writes } = await setup(page)
  for (const escape of [false, true]) {
    await page.goto('/plan?day=2026-12-17&concept=' + concept.id)
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    if (escape) await page.keyboard.press('Escape')
    else await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await expect(dialog).toHaveCount(0, { timeout: 1500 })
    await page.reload()
    await expect(page.getByRole('button', { name: '添加任务', exact: true })).toBeVisible()
    await expect(dialog).toHaveCount(0)
  }
  expect(writes).toEqual([])
})

test('周重点拆分和手选重点同周改期保留关联，超出阶段或跨周后明确提示', async ({ page }) => {
  const { plan } = await setup(page)
  plan.stages.push({ id: 'stage', start_day: monday, end_day: '2026-12-18', title: '基础周', goal: '', archived: false })
  plan.focuses.push({ id: 'focus', stage_id: 'stage', week_start: monday, title: '比较基准' })
  await page.goto('/plan')
  const dialog = page.getByRole('dialog')
  const focus = dialog.getByLabel('关联周重点')
  await page.getByRole('button', { name: '拆为任务' }).click()
  await dialog.getByLabel('安排日期').fill('2026-12-17')
  await expect(focus).toHaveValue('focus', { timeout: 1500 })
  await dialog.getByLabel('任务名称').fill(name)
  await dialog.getByRole('button', { name: '保存任务' }).click()
  await expect.poll(() => plan.items[0]?.focus_id).toBe('focus')
  await page.getByRole('button', { name: '添加任务' }).click()
  await focus.selectOption('focus')
  await dialog.getByLabel('安排日期').fill('2026-12-18')
  await expect(focus).toHaveValue('focus')
  await dialog.getByLabel('安排日期').fill('2026-12-19')
  await expect(focus).toHaveValue('')
  await expect(dialog.getByText(/已取消周重点关联/)).toBeVisible()
  await dialog.getByLabel('安排日期').fill(today)
  await focus.selectOption('focus')
  await dialog.getByLabel('安排日期').fill('2026-12-22')
  await expect(focus).toHaveValue('')
  await expect(dialog.getByText(/已取消周重点关联/)).toBeVisible()
})

test('跨周重新聚焦，计划保留所选周日，首页回到新的今天', async ({ page }) => {
  const { plan } = await setup(page)
  plan.today = '2026-12-20'
  await page.goto('/plan')
  const sunday = page.getByRole('button', { name: /12月20日/ })
  await sunday.click()
  await expect(sunday).toHaveAttribute('aria-pressed', 'true')
  plan.today = '2026-12-21'
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByRole('heading', { name: /12月20日清单/ })).toBeVisible({ timeout: 2000 })
  await expect(sunday).toHaveAttribute('aria-pressed', 'true')
  plan.today = '2026-12-20'
  await page.goto('/')
  await sunday.click()
  plan.today = '2026-12-21'
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByRole('button', { name: /12月21日/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('heading', { name: /今日清单/ })).toBeVisible()
})

test('手建同名任务不认领复习来源，改过标题的计划仍能回到真实考点和当时的题', async ({ page }) => {
  const { plan } = await setup(page)
  const base: PlanItem = { day: today, original_day: today, id: '1', title: '考点复习 · 资料分析 · 增长量',
    status: 'todo', activity: 'review', criterion: '', actual_seconds: 0, minutes: 10, focus_id: null, concept_id: null }
  plan.items.push(base, { ...base, id: '2', title: '修改过标题', review_module: '资料分析', review_topic: '增长量' },
    { ...base, id: '3', title: '来源题', source_attempt_id: 'old', source_task_id: 'task 1', source_question_id: 'q-3' })
  await page.goto('/plan')
  await expect(page.locator('li.plan-item').filter({ hasText: '修改过标题' }).getByRole('link', { name: '回到考点' }))
    .toHaveAttribute('href', '/knowledge?' + new URLSearchParams({ module: '资料分析', topic: '增长量' }), { timeout: 1800 })
  await expect(page.getByRole('link', { name: '回到考点' })).toHaveCount(1)
  const link = await page.getByRole('link', { name: '回看原题与思路' }).getAttribute('href')
  const source = new URL(link!, page.url())
  expect(source.pathname).toBe('/practice/task%201')
  expect(source.searchParams.get('question')).toBe('q-3')
  expect(source.searchParams.get('attempt')).toBe('old')
})

function dailyTasks(count: number, day = today): PlanItem[] {
  return Array.from({ length: count }, (_, i) => ({
    id: day + '-' + i, day, original_day: day, title: '学习任务 ' + (i + 1), activity: 'practice', minutes: 25,
    criterion: '独立完成并核对依据', status: 'todo', actual_seconds: 0, focus_id: null, concept_id: null,
  }))
}

test('桌面首页只预览两项，可用键盘展开、操作和收起，切日后清单和总数正确', async ({ page }) => {
  const { plan, commands } = await setup(page)
  const items = dailyTasks(8)
  items[6].status = 'done'
  items[7].status = 'cancelled'
  plan.items.push(...items, ...dailyTasks(3, '2026-12-17'))
  plan.carryover.push(...dailyTasks(1, '2026-12-08'))
  await page.goto('/')
  const rows = page.locator('.schedule .plan-item:visible')
  const toggle = page.getByRole('button', { name: '展开其余 6 项' })
  await expect(rows).toHaveCount(2, { timeout: 2000 })
  await expect(page.getByRole('heading', { name: /今日清单/ })).toContainText('1 / 7')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.press('Enter')
  await expect(rows).toHaveCount(8)
  const collapse = page.getByRole('button', { name: /收起.*6 项/ })
  await expect(collapse).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Tab')
  await expect(rows.nth(2).locator('input')).toBeFocused()
  await expect(rows.last().getByRole('button', { name: '恢复任务' })).toBeVisible()
  await rows.nth(3).getByRole('button', { name: /计时/ }).click()
  await expect(page.getByRole('button', { name: '暂停计时' })).toBeVisible()
  expect(commands[0].plan_item_id).toBe(items[3].id)
  await expect(rows).toHaveCount(8)
  await collapse.press('Space')
  await expect(rows).toHaveCount(2)
  await page.getByRole('button', { name: /12月17日/ }).click()
  await page.getByRole('button', { name: '展开其余 1 项' }).click()
  await expect(rows).toHaveCount(3)
  await page.getByRole('button', { name: /12月16日/ }).click()
  await expect(rows).toHaveCount(2)
  await page.getByText(/之前未完成的任务/).click()
  await expect(page.locator('.earlier-tasks .plan-item')).toBeVisible()
  await page.goto('/#item-' + items[5].id)
  await page.reload()
  await expect(page.locator('#item-' + items[5].id)).toBeFocused()
  await expect(rows).toHaveCount(8)
})

test('桌面工作台按内容排布，未交练习进度可读，计时与活动选择同行，窄屏和备考计划显示完整清单', async ({ page }) => {
  const { plan, api } = await setup(page)
  plan.stages.push({ id: 'stage', title: '阶段目标'.repeat(15), goal: '拆解知识点'.repeat(24),
    start_day: monday, end_day: '2026-12-31', archived: false })
  const tasks = [{ id: 'trial', kind: 'practice', title: '练习'.repeat(20), total: 13, answered: 5, hidden: false }]
  await page.route('**/api/tasks/open', route => route.fulfill({ json: { tasks } }))
  await page.goto('/')
  const clock = page.getByRole('timer')
  const activity = page.getByRole('combobox', { name: '活动', exact: true })
  const progress = page.getByRole('region', { name: '未交练习' }).getByRole('progressbar')
  await expect(progress).toHaveAttribute('value', '5', { timeout: 2000 })
  await expect(progress).toHaveAttribute('max', '13')
  await expect(page.getByText('今日暂无任务')).toBeVisible()
  const footer = page.locator('.current-stage, .open-practices, .resume-links')
  for (const width of [1440, 1280, 1024, 941]) {
    await page.setViewportSize({ width, height: 800 })
    await page.evaluate(() => document.fonts.ready)
    const tops = await footer.evaluateAll(els => els.map(el => el.getBoundingClientRect().top))
    expect(new Set(tops).size).toBe(1)
    const digits = (await clock.boundingBox())!
    const picker = (await activity.boundingBox())!
    expect(digits.x + digits.width).toBeLessThan(picker.x)
    expect(Math.abs((digits.y + digits.height / 2) - (picker.y + picker.height / 2))).toBeLessThan(2)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await activity.selectOption('review')
  await expect(activity).toHaveValue('review')
  plan.items.push(...dailyTasks(6))
  plan.stages = []
  tasks.length = 0
  await page.reload()
  await expect(page.getByRole('button', { name: '展开其余 4 项' })).toBeVisible()
  await expect(page.locator('.resume-links')).toBeVisible()
  await expect(page.locator('.current-stage, .open-practices')).toHaveCount(0)
  for (const width of [940, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(page.locator('.schedule .plan-item:visible')).toHaveCount(6)
    await expect(page.getByRole('button', { name: /展开其余/ })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/plan?day=' + today)
  await expect(page.locator('.schedule .plan-item:visible')).toHaveCount(6)
  await expect(page.getByRole('button', { name: /展开其余/ })).toHaveCount(0)
  expect(api.unexpected).toEqual([])
})

test('桌面计时下拉框的样式仅在计时区生效，首页的添加任务表单与计划页一致', async ({ page }) => {
  await setup(page)
  const styles = async (path: string) => {
    await page.goto(path)
    await page.getByRole('button', { name: '添加任务' }).click()
    const controls = page.getByRole('dialog').getByRole('combobox')
    await expect(controls).toHaveCount(3)
    return controls.evaluateAll(elements => elements.map(element => {
      const style = getComputedStyle(element)
      return [style.font, style.padding, style.backgroundColor, style.border, style.borderRadius, style.height]
    }))
  }
  for (const width of [1280, 1440]) {
    await page.setViewportSize({ width, height: 860 })
    const plan = await styles('/plan')
    expect(await styles('/')).toEqual(plan)
  }
})

test('未交练习区能在无目标时重试和展开，进度跟随收起操作，保留模考截止提示', async ({ page }) => {
  const { api } = await setup(page)
  const tasks = ['普通', '纸卷', '限时'].map((title, i) => ({
    id: 'p' + i, title, kind: ['practice', 'paper', 'mock'][i], total: 10, answered: i,
    deadline: i === 2 ? '2026-12-16T06:00:00Z' : null,
  }))
  await page.route('**/api/tasks/open', route => route.fulfill({ json: { tasks } }))
  await page.route('**/api/tasks/open', route => route.fulfill({ status: 503, json: { message: '稍后再试' } }), { times: 1 })
  await page.route('**/api/tasks/p0/visibility', route => {
    expect(route.request().postDataJSON()).toEqual({ hidden: true })
    tasks.shift()
    return route.fulfill({ status: 204 })
  })
  await page.goto('/')
  await page.getByRole('button', { name: '重试读取练习' }).click()
  const area = page.getByRole('region', { name: '未交练习' })
  await area.getByRole('button', { name: '全部 3 份' }).click()
  await expect(area.getByRole('progressbar')).toHaveCount(3)
  await expect(area.getByRole('link', { name: /限时.*截止/ })).toBeVisible()
  await area.getByRole('button', { name: '收起练习 普通' }).click()
  await expect(area.getByRole('progressbar')).toHaveCount(2)
  await expect(area.getByText('2 份')).toBeVisible()
  await expect(area.getByRole('button', { name: '收起练习 限时' })).toHaveCount(0)
  expect(api.unexpected).toEqual([])
})
