import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { mockApi } from './fixtures'
import type { LearningPreview, MaterialDetail, MaterialInfo } from '../src/api'

const text: MaterialInfo = {
  id: 'handout', title: '资料分析原理讲义', module: '资料分析', filename: '讲义原件.md', kind: 'text',
  course: '', teacher: '', chapter: '', tags: [], metadata_revision: 0,
  url: '/api/materials/handout/file', size: 108, position: 2, updated_at: '2026-12-16T00:00:00Z',
  transcript_status: 'ready', transcript_source: 'original', transcript_revision: 1, duration_seconds: null, error: null, segment_count: 3,
}
const lecture: MaterialInfo = {
  ...text, id: 'lesson', title: '计算方法课', module: '数量关系', filename: '练习视频.mp4', kind: 'video',
  url: '/api/materials/lesson/file', position: 1.25, transcript_status: 'empty', transcript_source: null,
  transcript_revision: 0, duration_seconds: 15, segment_count: 0,
}
const paragraphs = ['# 资料分析', '上期数量是分母。', '比较两个时期的变化。'].map((text, i) => ({ text, position: i + 1 }))

async function setup(page: Page, material = text) {
  const api = await mockApi(page)
  const detail: MaterialDetail = {
    material: { ...material }, segments: material.kind === 'text' ? paragraphs : [], bookmarks: [],
  }
  const positions: number[] = []
  await page.route('**/api/materials', route => route.fulfill({ json: { materials: [detail.material, lecture] } }))
  await page.route('**/api/materials/' + material.id, route => route.fulfill({ json: detail }))
  await page.route('**/api/materials/' + material.id + '/position', route => {
    const { position } = route.request().postDataJSON()
    positions.push(position)
    detail.material.position = position
    return route.fulfill({ status: 204 })
  })
  await page.route('**/api/materials/' + material.id + '/bookmarks/*', route => {
    const request = route.request()
    const id = new URL(request.url()).pathname.split('/').pop()!
    detail.bookmarks = detail.bookmarks.filter(b => b.id !== id)
    if (request.method() === 'PUT') detail.bookmarks.push({ id, ...request.postDataJSON() })
    return route.fulfill({ status: 204 })
  })
  if (material.kind === 'video') {
    await page.route('**/api/materials/lesson/file', route => route.fulfill({ status: 404 }))
  }
  return { api, detail, positions }
}

test('课程列表按标题与模块查找，同一文件上传重试后保留原进度', async ({ page }) => {
  const { api } = await setup(page)
  const uploads: string[] = []
  await page.route('**/api/materials?*', route => {
    const request = route.request()
    expect(request.method()).toBe('POST')
    const params = new URL(request.url()).searchParams
    expect(params.get('filename')).toBe('复习 1.md')
    expect(params.get('module')).toBe('资料分析')
    expect(params.get('title')).toBe('温习')
    uploads.push(request.postDataBuffer()!.toString('utf8'))
    return uploads.length === 1 ? route.fulfill({ status: 507, json: { message: '空间不足' } }) : route.fulfill({ json: text })
  })
  await page.goto('/')
  await expect(page.getByRole('link', { name: /资料分析原理讲义/ })).toBeVisible({ timeout: 2500 })
  await page.getByRole('link', { name: '课程与讲义' }).click()
  await page.getByLabel('筛选科目').selectOption('资料分析')
  await page.getByLabel('搜索资料').fill('计算')
  await expect(page.getByText('没有匹配的资料')).toBeVisible()
  await page.getByLabel('搜索资料').fill('原理')
  await expect(page.getByRole('link', { name: /资料分析原理讲义/ })).toHaveCount(1)
  await page.getByRole('button', { name: '导入资料' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('input[type=file]').setInputFiles({ name: '复习 1.md', mimeType: 'text/markdown', buffer: Buffer.from('讲义原件') })
  await dialog.getByLabel('资料标题').fill('温习')
  await dialog.getByLabel('科目').fill('资料分析')
  const upload = dialog.getByRole('button', { name: '确认导入' })
  await upload.click()
  await expect(dialog.getByRole('alert')).toContainText('空间不足')
  await upload.click()
  await expect(page.getByRole('status')).toContainText('已在资料库')
  expect(uploads).toEqual(['讲义原件', '讲义原件'])
  await expect(page.getByRole('link', { name: /资料分析原理讲义/ })).toContainText('第 2 段')
  expect(api.unexpected).toEqual([])
})

test('从文稿段落保存书签、重开定位、导出课段笔记并删除', async ({ page }, info) => {
  const { api, detail, positions } = await setup(page)
  await page.goto('/materials/handout')
  const heading = page.getByRole('heading', { name: text.title })
  await expect(heading).toBeVisible({ timeout: 2500 })
  await page.getByLabel('搜索正文或字幕').fill('变化')
  await page.getByRole('button', { name: /第 3 段.*变化/ }).click()
  await expect.poll(() => positions.at(-1)).toBe(3)
  await page.getByRole('button', { name: '记书签' }).click()
  await page.getByLabel('书签或疑问').fill('两期怎么比较？')
  await page.getByRole('button', { name: '保存书签' }).click()
  await expect.poll(() => detail.bookmarks.length).toBe(1)
  expect(detail.bookmarks[0]).toMatchObject({ position: 3, note: '两期怎么比较？', concept_id: null })
  await page.reload()
  await expect(page.getByText('第 3 段', { exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: /书签与疑问/ }).click()
  await expect(page.getByText('两期怎么比较？', { exact: true })).toBeVisible()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出笔记' }).click()
  const contents = await readFile(await (await download).path(), 'utf8')
  for (const source of [text.title, '第 3 段', '两期怎么比较？', '/materials/handout?position=3']) expect(contents).toContain(source)
  await page.getByRole('button', { name: '删除书签' }).click()
  await page.getByRole('button', { name: '确认删除' }).click()
  await expect.poll(() => detail.bookmarks.length).toBe(0)
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('reader-' + width + '.png') })
  }
  expect(api.unexpected).toEqual([])
})

test('字幕手稿遇 409 保留内容，对照新版并确认后才能以新修订保存', async ({ page }) => {
  const { api, detail } = await setup(page, lecture)
  Object.assign(detail.material, { transcript_status: 'ready', transcript_source: 'machine', transcript_revision: 3, segment_count: 1 })
  detail.segments = [{ position: 2.3, text: '原来的自动转写' }]
  const writes: { text: string, base_revision: number }[] = []
  await page.route('**/api/materials/lesson/transcript', route => {
    writes.push(route.request().postDataJSON())
    if (writes.length === 1) {
      detail.material.transcript_revision = 4
      detail.segments = [{ position: 2.3, text: '另一窗口刚改的字幕' }]
      return route.fulfill({ status: 409, json: { code: 'stale_transcript', message: '字幕已更新' } })
    }
    detail.material.transcript_revision = 5
    detail.material.transcript_source = 'manual'
    detail.segments = [{ position: 2.3, text: '保留我的校正' }]
    return route.fulfill({ json: detail.material })
  })
  await page.goto('/materials/lesson')
  await page.getByRole('button', { name: '校正字幕' }).click({ timeout: 2500 })
  const dialog = page.getByRole('dialog')
  const textarea = dialog.getByLabel('字幕手稿')
  await expect(textarea).toHaveValue(/00:00:02[,.]300/)
  const draft = 'WEBVTT\n\n00:02.300 --> 00:06.000\n保留我的校正'
  await textarea.fill(draft)
  const save = dialog.getByRole('button', { name: '保存字幕' })
  await save.click()
  await expect(dialog.getByRole('alert')).toContainText('字幕已更新')
  await expect(textarea).toHaveValue(draft)
  await expect(save).toBeDisabled()
  await dialog.getByRole('button', { name: '对照最新版本' }).click()
  await expect(dialog).toContainText('另一窗口刚改的字幕')
  expect(writes).toHaveLength(1)
  await dialog.getByRole('button', { name: '保留手稿并基于新版校正' }).click()
  await save.click()
  await expect(dialog).toHaveCount(0)
  expect(writes).toEqual([{ text: draft, base_revision: 3 }, { text: draft, base_revision: 4 }])
  await expect(page.getByText('保留我的校正', { exact: true }).first()).toBeVisible()
  expect(api.unexpected).toEqual([])
})

test('课程导出按资料与书签双重定位速记，手工关联仅保留链接，学习记录不可用时仍能导出', async ({ page }) => {
  const { detail } = await setup(page)
  detail.bookmarks = [
    { id: 'quick', position: 2, note: '基准怎么选？', concept_id: 'linked' },
    { id: 'manual', position: 3, note: '手工关联', concept_id: 'linked' },
  ]
  const record = {
    id: 'quick', source_id: 'material-handout', day: '2026-12-16', location: '第 2 段', source: '课堂练习', revision: 2,
    concept: '基准', question: '上期数量是几？', explanation: '先区分两个时期。', self_explanation: '我会先找分母。',
    unresolved: '基准怎么选？', example: '去年与今年', next_step: '重画时间线',
  }
  const records = [record, { ...record, source_id: 'material-other', self_explanation: '其他资料' },
    { ...record, id: 'unrelated', self_explanation: '其他课段' }, { ...record, id: 'manual', source_id: 'other', self_explanation: '其他笔记' }]
  let unavailable = false
  await page.route('**/api/learning', route => unavailable ? route.fulfill({ status: 503, json: {} })
    : route.fulfill({ json: { concepts: [{ id: 'linked', records }] } }))
  await page.goto('/materials/handout')
  async function download() {
    const file = page.waitForEvent('download')
    await page.getByRole('button', { name: '导出笔记' }).click()
    return readFile(await (await file).path(), 'utf8')
  }
  const md = await download()
  for (const value of ['本人复述', '我会先找分母。', '待解疑问', '基准怎么选？', '原问题', '上期数量是几？',
    '讲解', '先区分两个时期。', '去年与今年', '重画时间线', '课堂练习', '2026-12-16', '第 2 版', '手工关联']) expect(md).toContain(value)
  expect(md).not.toMatch(/其他资料|其他课段|其他笔记/)
  expect(md.match(/基准怎么选？/g)).toHaveLength(1)
  expect(md.match(/\/learning\?concept=linked/g)).toHaveLength(2)
  expect(md.split('## [第 3 段').at(-1)).not.toContain('本人复述')
  unavailable = true
  const fallback = await download()
  expect(fallback).toContain('基准怎么选？')
  expect(fallback).toContain('/learning?concept=linked')
  expect(fallback).not.toContain('本人复述')
  await expect(page.getByRole('status')).toContainText('学习记录')
})

test('无字幕视频转写失败后重试，任务完成时可检索并跳到匹配处', async ({ page }) => {
  const { detail, positions } = await setup(page, lecture)
  let starts = 0
  await page.route('**/api/materials/lesson/transcribe', route => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().postData()).toBeFalsy()
    if (++starts === 1) return route.fulfill({ json: { ...lecture, transcript_status: 'failed', error: '本地模型未就绪' } })
    Object.assign(detail.material, { transcript_status: 'ready', transcript_source: 'machine', transcript_revision: 1, segment_count: 1 })
    detail.segments = [{ position: 6.25, text: '先读材料。'.repeat(45) + '区分基期与现期。' }]
    return route.fulfill({ json: { ...lecture, transcript_status: 'running' } })
  })
  await page.goto('/materials/lesson')
  await page.getByRole('button', { name: '本地转写' }).click()
  await expect(page.getByRole('alert')).toContainText('本地模型未就绪')
  await page.getByRole('button', { name: '重试转写' }).click()
  await expect(page.getByRole('status')).toContainText('本地转写中')
  await expect(page.getByText(/机器转写.*待核对/)).toBeVisible()
  await page.getByLabel('搜索正文或字幕').fill('基期')
  await page.locator('.course-segments mark').filter({ hasText: '基期' }).click({ timeout: 1000 })
  await expect.poll(() => positions.at(-1)).toBe(6.25)
  expect(starts).toBe(2)
})

test('上一段写入未确认就离开，重开资料使用本标签页的最新位置并补写', async ({ page }) => {
  const { detail, positions } = await setup(page, { ...text, position: 1 })
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/materials/handout/position', async route => {
    const position = route.request().postDataJSON().position
    positions.push(position)
    detail.material.position = position
    if (position === 2) await delayed
    await route.fulfill({ status: 204 })
  })
  await page.goto('/materials/handout')
  await page.getByRole('button', { name: '下一段' }).click()
  await expect.poll(() => positions).toEqual([2])
  await page.getByRole('button', { name: '下一段' }).click()
  await page.locator('.reader-header > a').click()
  release()
  const item = page.getByRole('link', { name: /资料分析原理讲义/ })
  await expect(item).toContainText('第 3 段', { timeout: 1400 })
  await item.click()
  await expect(page.getByLabel('段号')).toHaveValue('3')
  await expect.poll(() => positions.at(-1)).toBe(3)
  detail.material.position = 1
  await page.reload()
  await expect(page.getByLabel('段号')).toHaveValue('1')
})

test('无时间戳字幕只按点击的序号选中，不擅自跳转或为书签引用末条', async ({ page }) => {
  const { detail, positions } = await setup(page, { ...lecture, transcript_status: 'ready', transcript_source: 'manual', segment_count: 3 })
  detail.segments = ['开场讲解', '中间问题', '最后结束'].map(text => ({ position: 0, text }))
  detail.bookmarks.push({ id: 'first', note: '思考', concept_id: null, position: 1.25 })
  await page.goto('/materials/lesson')
  const snippets = page.locator('.course-segments button')
  await expect(snippets).toHaveCount(3)
  await expect(page.locator('.course-segments [aria-current]')).toHaveCount(0)
  await snippets.first().click()
  await expect(page.locator('.current-subtitle')).toHaveText('开场讲解')
  await expect(page.locator('.course-segments [aria-current]')).toContainText('第 1 段')
  await page.getByLabel('搜索正文或字幕').fill('中间')
  await snippets.first().click()
  await expect(page.locator('.current-subtitle')).toHaveText('中间问题')
  expect(positions).toEqual([])
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出笔记' }).click()
  const md = await readFile(await (await download).path(), 'utf8')
  expect(md).toContain('思考')
  expect(md).not.toMatch(/最后结束|中间问题|开场讲解/)
})

test('速记已入库但课段关联失败，校正字幕和刷新后仍可重试，保留最小信息且不重复入库', async ({ page }) => {
  const { detail } = await setup(page, lecture)
  let archive: LearningPreview['archive']
  let commits = 0
  await page.route('**/api/learning/imports/preview', route => {
    archive = route.request().postDataJSON()
    return route.fulfill({ json: { id: 'quick', archive, issues: [], items: [{ issues: [] }] } })
  })
  await page.route('**/api/learning/imports/quick/commit', route => {
    commits++
    return route.fulfill({ json: { added: 1, skipped: 0, revised: 0 } })
  })
  await page.route('**/api/learning', route => route.fulfill({ json: { concepts: [{ id: 'concept',
    records: [{ ...archive.entries[0], day: archive.day, source_id: archive.source_id }] }] } }))
  await page.route('**/api/materials/lesson/bookmarks/*', route => route.fulfill({ status: 503, json: {} }), { times: 1 })
  await page.route('**/api/materials/lesson/transcript', route => {
    Object.assign(detail.material, { transcript_status: 'ready', transcript_source: 'manual', transcript_revision: 1, segment_count: 1 })
    detail.segments = [{ position: 0, text: '本人字幕' }]
    return route.fulfill({ json: detail.material })
  })
  await page.goto('/materials/lesson')
  const quick = page.getByRole('button', { name: '课段速记' })
  await quick.click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '详细录入' }).click()
  await dialog.getByLabel('概念', { exact: true }).fill('估算')
  await dialog.getByLabel('待解疑问').fill('能否用分数？')
  await dialog.getByLabel('本人复述').fill('我先约分')
  await page.getByRole('button', { name: '保存速记' }).click()
  const retry = page.getByRole('button', { name: '重试关联课段' })
  await expect(retry).toBeVisible()
  expect(archive!.source_id).toBe('material-lesson')
  expect(archive!.entries[0].location).toBe('00:00:01.250')
  await page.getByRole('button', { name: '导入或录入字幕' }).click()
  await dialog.getByLabel('字幕手稿').fill('本人字幕')
  await page.getByRole('button', { name: '保存字幕' }).click()
  await expect(page.getByRole('button', { name: '校正字幕' })).toBeVisible()
  await expect(retry).toBeVisible({ timeout: 1000 })
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toMatch(/我先约分|能否用分数/)
  await page.reload()
  await retry.click()
  await expect(quick).toBeEnabled()
  await expect(retry).toHaveCount(0)
  expect(commits).toBe(1)
  expect(detail.bookmarks).toEqual([{ id: archive!.entries[0].id, concept_id: 'concept', position: 1.25, note: '能否用分数？' }])
  await page.reload()
  await expect(quick).toBeEnabled()
  await expect(retry).toHaveCount(0)
})

test('窄屏长文稿滚动到末段能重开接读，专注模式隐藏导航并可用 Escape 退出', async ({ page }) => {
  const { detail, positions } = await setup(page, { ...text, position: 1, segment_count: 70, filename: 'longname'.repeat(24) + '.md' })
  detail.segments = Array.from({ length: 70 }, (_, i) => ({ text: '测量从这一段开始。', position: i + 1 }))
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('/materials/handout')
  await page.getByRole('button', { name: '专注模式' }).click()
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeHidden({ timeout: 1000 })
  await page.locator('.prose-reader').evaluate(pane => { pane.scrollTop = pane.scrollHeight })
  await expect.poll(() => positions.at(-1)).toBe(70)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('段号')).toHaveValue('70')
  await expect(page.locator('.prose-reader [aria-current]')).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('手机点中长段末尾的检索结果，正文高亮进入视口并保留段落进度', async ({ page }) => {
  const { detail, positions } = await setup(page, { ...text, segment_count: 180 })
  detail.segments = Array.from({ length: 180 }, (_, i) => ({
    position: i + 1, text: i === 144 ? '长段落内容。'.repeat(440) + '<b>末尾关键词</b>' : '下一段。',
  }))
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/materials/handout')
  await page.getByLabel('搜索正文或字幕').fill('末尾关键词')
  await page.locator('.course-segments button').click()
  const mark = page.locator('.prose-reader mark')
  await expect(mark).toBeInViewport({ timeout: 1500 })
  await expect(mark).toHaveText('末尾关键词')
  await expect(page.locator('.prose-reader b')).toHaveCount(0)
  await expect.poll(() => positions.at(-1)).toBe(145)
  await page.getByRole('button', { name: '下一段', exact: true }).click()
  await expect(mark).toHaveCount(0)
  await expect(page.getByLabel('段号')).toHaveValue('146')
})
