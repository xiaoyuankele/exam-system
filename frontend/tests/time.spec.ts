import { expect, test, type Page, type Route } from '@playwright/test'
import type { StudyEntry, StudyEntryInput, StudyTime, TimerCommand, WeekPlan } from '../src/api'
import { mockApi } from './fixtures'

const today = '2026-06-10'
const thisMonday = '2026-06-08'
const lastMonday = '2026-06-01'
const nextMonday = '2026-06-15'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function weekStart(day: string) {
  const date = new Date(day + 'T12:00:00Z')
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7)
  return date.toISOString().slice(0, 10)
}

async function setup(page: Page) {
  const api = await mockApi(page)
  const data = {
    entries: [] as StudyEntry[],
    plans: new Map<string, number | null>(),
    timer: null as StudyTime['timer'],
    reads: [] as (string | null)[],
    failNextRead: false,
  }
  await page.route(url => url.pathname === '/api/study-time', route => {
    const day = new URL(route.request().url()).searchParams.get('day')
    data.reads.push(day)
    if (data.failNextRead) {
      data.failNextRead = false
      return unavailable(route)
    }
    const week = weekStart(day ?? today)
    const entries = data.entries.filter(entry => weekStart(entry.day) === week)
    return route.fulfill({ json: {
      today, week_start: week, planned_minutes: data.plans.get(week) ?? null, entries,
      total_seconds: entries.reduce((total, entry) => total + entry.seconds, 0), timer: data.timer,
    } satisfies StudyTime })
  })
  return { data, api }
}

function unavailable(route: Route) {
  return route.fulfill({ status: 503, json: { code: 'unavailable', message: '服务暂时不可用' } })
}

test('从主导航切周、保存和清空目标，成功后的读取失败只重读', async ({ page }) => {
  const { api, data } = await setup(page)
  const plans: WeekPlan[] = []
  await page.route('**/api/study-time/plan', route => {
    if (route.request().method() !== 'PUT') return route.fallback()
    const body: WeekPlan = route.request().postDataJSON()
    plans.push(body)
    data.plans.set(lastMonday, body.planned_minutes)
    data.failNextRead = plans.length === 1
    return route.fulfill({ status: 204 })
  })
  await page.goto('/')
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '备考时间' }).click()
  await expect(page).toHaveURL(/\/time$/)
  await expect(page.getByRole('heading', { name: '备考时间', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '下一周' }).click()
  await expect.poll(() => data.reads).toContain(nextMonday)
  await expect(page.getByRole('region', { name: '周计划' })).not.toContainText('今日已记')
  await page.getByRole('button', { name: '本周' }).click()
  await page.getByRole('button', { name: '上一周' }).click()
  await expect.poll(() => data.reads.at(-1)).toBe(lastMonday)
  expect(data.reads[0]).toBe(null)
  await page.getByRole('button', { name: '设置周目标' }).click()
  const minutes = page.getByRole('spinbutton', { name: '周目标（分钟）' })
  await minutes.fill('75')
  await page.getByRole('button', { name: '保存周目标' }).click()
  await expect(page.getByRole('alert')).toContainText('服务暂时不可用')
  expect(plans).toEqual([{ day: lastMonday, planned_minutes: 75 }])
  const readsBeforeRetry = data.reads.length
  await page.getByRole('button', { name: /重试|重新读取/ }).click()
  await expect(page.getByRole('region', { name: '周计划' })).toContainText(/计划\s*1\s*小时\s*15\s*分/)
  await page.getByRole('button', { name: '修改周目标' }).click()
  await expect(minutes).toHaveValue('75')
  expect(data.reads.length).toBe(readsBeforeRetry + 1)
  expect(plans).toHaveLength(1)
  await minutes.fill('')
  await page.getByRole('button', { name: '保存周目标' }).click()
  await expect(page.getByRole('button', { name: '设置周目标' })).toBeVisible()
  expect(plans[1]).toEqual({ day: lastMonday, planned_minutes: null })
  expect(api.unexpected).toEqual([])
  expect(api.pageErrors).toEqual([])
})

test('补记失败重用 UUID，更正计时保留秒数和来源并切到所属周', async ({ page }, info) => {
  const { api, data } = await setup(page)
  const timedEntry: StudyEntry = {
    id: '57c9aeb3-45c9-4fcd-89a1-a262ca8126c5', activity: 'mock', day: '2026-06-09', seconds: 367, source: 'timer',
  }
  data.plans.set(thisMonday, 10)
  data.entries.push(timedEntry, {
    id: '8aad1b8c-5f76-43de-a521-2bd9e8cd22fa', activity: 'theory', day: today, seconds: 125, source: 'manual',
  })
  const writes: { id: string, body: StudyEntryInput }[] = []
  await page.route('**/api/study-time/entries/*', route => {
    if (route.request().method() !== 'PUT') return route.fallback()
    const id = new URL(route.request().url()).pathname.split('/').pop()!
    const body: StudyEntryInput = route.request().postDataJSON()
    writes.push({ id, body })
    if (writes.length === 1) return unavailable(route)
    const existing = data.entries.find(entry => entry.id === id)
    if (existing) Object.assign(existing, body)
    else data.entries.push({ ...body, id, source: 'manual' })
    return route.fulfill({ status: 204 })
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/time')
  await page.getByRole('button', { name: '补记时长' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('日期').fill('2026-06-08')
  await dialog.getByRole('combobox', { name: '活动' }).selectOption('theory')
  await dialog.getByRole('spinbutton', { name: '分钟', exact: true }).fill('4')
  await dialog.getByRole('spinbutton', { name: '秒', exact: true }).fill('5')
  const save = dialog.getByRole('button', { name: '保存记录' })
  await save.click()
  await expect(dialog.getByRole('alert')).toContainText('服务暂时不可用')
  await expect(dialog.getByRole('spinbutton', { name: '秒', exact: true })).toHaveValue('5')
  await save.click()
  await expect(dialog).toHaveCount(0)
  expect(writes).toHaveLength(2)
  expect(writes[0].id).toMatch(uuid)
  expect(writes[1]).toEqual(writes[0])
  expect(writes[1].body).toEqual({ day: '2026-06-08', activity: 'theory', seconds: 245 })
  const plan = page.getByRole('region', { name: '周计划' })
  await expect(plan).toContainText(/今日已记\s*2\s*分\s*5\s*秒/)
  await expect(plan).toContainText(/12\s*分\s*17\s*秒/)
  await expect(plan).toContainText(/超出目标\s*2\s*分\s*17\s*秒/)
  const summary = page.getByRole('region', { name: '活动汇总' })
  await expect(summary).toContainText(/理论学习\s*6\s*分\s*10\s*秒/)
  await expect(summary).toContainText(/整卷模考\s*6\s*分\s*7\s*秒/)
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await page.screenshot({ path: info.outputPath('study-time-mobile.png'), fullPage: true })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.screenshot({ path: info.outputPath('study-time-desktop.png'), fullPage: true })

  const records = page.getByRole('list', { name: '学习记录' }).getByRole('listitem')
  await expect(records).toHaveCount(3)
  await expect(records.filter({ hasText: '理论学习' }).first()).toContainText('补记')
  const row = records.filter({ hasText: '整卷模考' })
  await row.getByRole('button', { name: /更正/ }).click()
  await expect(dialog.getByRole('spinbutton', { name: '分钟', exact: true })).toHaveValue('6')
  await expect(dialog.getByRole('spinbutton', { name: '秒', exact: true })).toHaveValue('7')
  await dialog.getByLabel('日期').fill('2026-06-05')
  await dialog.getByRole('combobox', { name: '活动' }).selectOption('review')
  await save.click()
  await expect(dialog).toHaveCount(0)
  expect(writes[2]).toEqual({ id: timedEntry.id, body: { day: '2026-06-05', activity: 'review', seconds: 367 } })
  await expect.poll(() => data.reads.at(-1)).toMatch(/2026-06-0[15]/)
  await expect(records).toHaveCount(1)
  await expect(plan).not.toContainText('今日已记')
  await expect(records.first()).toContainText(/计时/)
  await expect(records.first()).toContainText('复盘复测')
  await expect(records.first().locator('time')).toHaveAttribute('datetime', '2026-06-05')
  expect(api.unexpected).toEqual([])
  expect(api.pageErrors).toEqual([])
})

test('计时暂停、刷新、继续及版本冲突恢复，结束后只累计一次', async ({ page }) => {
  const { api, data } = await setup(page)
  const commands: TimerCommand[] = []
  let conflict = true
  await page.clock.install({ time: new Date(today + 'T12:00:00+08:00') })
  await page.route('**/api/study-time/timer', route => {
    if (route.request().method() !== 'POST') return route.fallback()
    const command: TimerCommand = route.request().postDataJSON()
    commands.push(command)
    const base = { id: command.id, day: today, activity: 'review' as const }
    switch (command.action) {
      case 'start':
        data.timer = { ...base, state: 'running', version: 1, elapsed_seconds: 0 }
        break
      case 'pause':
        data.timer = { ...base, state: 'paused', version: 2, elapsed_seconds: 13 }
        break
      case 'resume':
        data.timer = { ...base, state: 'running', version: 3, elapsed_seconds: 13 }
        break
      case 'finish':
        if (conflict) {
          conflict = false
          data.timer = { ...base, state: 'paused', version: 4, elapsed_seconds: 20 }
          return route.fulfill({ status: 409, json: { code: 'timer_conflict', message: '计时已在另一窗口暂停' } })
        }
        data.entries.push({ ...base, seconds: 20, source: 'timer' })
        data.timer = null
    }
    return route.fulfill({ status: 204 })
  })
  await page.goto('/time')
  await page.getByRole('combobox', { name: '活动' }).selectOption('review')
  await page.getByRole('button', { name: '开始计时' }).click()
  const display = page.getByRole('timer')
  await expect(page.getByRole('button', { name: '暂停计时' })).toBeVisible()
  await expect(display).toContainText('00:00:00')
  await page.clock.fastForward(2500)
  await expect(display).toHaveText(/00:00:0[23]/)
  await page.getByRole('button', { name: '暂停计时' }).click()
  await expect(display).toHaveText('00:00:13')
  await page.clock.fastForward(8000)
  await expect(display).toHaveText('00:00:13')
  await expect(page.getByRole('region', { name: '周计划' })).toContainText(/今日已记\s*0 秒/)
  await page.reload()
  await expect(display).toHaveText('00:00:13')
  const nav = page.getByRole('navigation', { name: '主导航' })
  await nav.getByRole('link', { name: '今日任务' }).click()
  await page.getByRole('link', { name: '进入今日练习', exact: true }).click()
  await expect(page.getByRole('heading', { name: '行测专项练习' })).toBeVisible()
  await nav.getByRole('link', { name: '备考时间' }).click()
  await expect(display).toHaveText('00:00:13')
  await page.getByRole('button', { name: '继续计时' }).click()
  await expect(page.getByRole('button', { name: '暂停计时' })).toBeVisible()
  const finish = page.getByRole('button', { name: '结束计时' })
  const reads = data.reads.length
  await finish.click()
  await expect(page.getByRole('button', { name: '继续计时' })).toBeVisible()
  await expect(display).toHaveText('00:00:20')
  expect(data.reads.length).toBeGreaterThan(reads)
  await finish.click()
  await expect(page.getByRole('button', { name: '开始计时' })).toBeVisible()
  const id = commands[0].id
  expect(id).toMatch(uuid)
  expect(commands[0].activity).toBe('review')
  expect(commands.map(command => [command.id, command.action, command.version])).toEqual([
    [id, 'start', 0], [id, 'pause', 1], [id, 'resume', 2], [id, 'finish', 3], [id, 'finish', 4],
  ])
  const records = page.getByRole('list', { name: '学习记录' }).getByRole('listitem')
  await expect(records).toHaveCount(1)
  await expect(records.first()).toContainText('复盘复测')
  await expect(records.first()).toContainText(/20\s*秒/)
  await expect(page.getByRole('region', { name: '周计划' })).toContainText(/20\s*秒/)
  expect(api.unexpected).toEqual([])
  expect(api.pageErrors).toEqual([])
})

test('开始计时遇到网络异常，确认服务端仍空后复用同一个 ID', async ({ page }) => {
  const { api, data } = await setup(page)
  const commands: TimerCommand[] = []
  await page.route('**/api/study-time/timer', route => {
    if (route.request().method() !== 'POST') return route.fallback()
    const command: TimerCommand = route.request().postDataJSON()
    commands.push(command)
    if (commands.length === 1) return route.abort('connectionreset')
    data.timer = { id: command.id, day: today, activity: 'practice', elapsed_seconds: 0, state: 'running', version: 1 }
    return route.fulfill({ status: 204 })
  })
  await page.goto('/time')
  await page.getByRole('combobox', { name: '活动' }).selectOption('practice')
  const start = page.getByRole('button', { name: '开始计时' })
  const initialReads = data.reads.length
  await start.click()
  await expect.poll(() => data.reads.length).toBeGreaterThan(initialReads)
  await expect(page.getByText(/计时操作未能确认/)).toBeVisible()
  await expect(start).toBeEnabled()
  const readsAfterError = data.reads.length
  await start.click()
  await expect(page.getByRole('button', { name: '暂停计时' })).toBeVisible()
  expect(data.reads.length).toBeGreaterThan(readsAfterError)
  expect(commands).toHaveLength(2)
  expect(commands[0]).toEqual({ id: expect.stringMatching(uuid), action: 'start', version: 0, activity: 'practice' })
  expect(commands[1]).toEqual(commands[0])
  expect(api.unexpected).toEqual([])
  expect(api.pageErrors).toEqual([])
})
