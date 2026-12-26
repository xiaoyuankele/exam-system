// Cross-module regression on the disposable service created by verify_workspace.py.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const ref = ({ kind, id, module, topic }) => ({ kind, id, module, topic })
const filter = query => '/course-notes?' + new URLSearchParams(query)

async function prepareLesson(page, api, today) {
  // Use the original lecture bookmark, an unfiled quick note and a reviewed scratch
  // sheet created by the preceding workflows. The example must belong to this PDF.
  const { materials } = await api('/materials')
  const lecture = materials.find(item => item.title === '基础班 · 比较基准')
  const other = materials.find(item => item.title === '增长率入门课')
  assert(lecture && other)
  const path = '/materials/' + lecture.id
  const [example] = (await api('/materials/' + other.id + '/questions')).items
  const response = await page.request.post('/api' + path + '/questions', {
    data: { page: 2, candidate: example.candidate, question_id: example.question_id },
  })
  assert(response.ok())
  const { item } = await response.json()
  const getRefs = async (kind, q = '') => {
    const query = new URLSearchParams({ kind, q })
    return (await api(path + '/note-sources?' + query)).items
  }
  const [capture] = await getRefs('capture')
  const [bookmark] = await getRefs('bookmark')
  const [exercise] = await getRefs('example')
  const [scratch] = await getRefs('scratch', '增长率与基期')
  const knowledge = (await getRefs('knowledge', '倍数与翻番')).find(s => s.topic === '倍数与翻番')
  assert(capture && bookmark && exercise && scratch && knowledge, '应能从课程找到五类引用')
  assert.equal(exercise.id, item.id)
  assert.notEqual(exercise.id, example.id)
  const sources = [capture, bookmark, exercise, scratch, knowledge]
  const fields = {
    title: '第一讲 · 同比增长', day: today, position: 2, summary: '起点决定比较的分母。',
    theory: '增长率等于增长量除以基期量。', techniques: '先圈出基期和单位。', pitfalls: '不要用现期作分母。',
    questions: '如何区分增加一倍与翻一番？', reflection: '我会先用数字画出两期变化。', next_step: '换一道新题。',
    refs: sources.map(ref),
  }
  return { path, lecture, other, sources, fields }
}

export async function verifyCourseNotes({ page, visit, button, link, api, expect, today, detailedId }) {
  assert.equal((await api('/course-notes')).total, 0)
  const { path, lecture, other, sources, fields } = await prepareLesson(page, api, today)
  const before = await api('/reports/week')
  const attempts = await api('/attempts')
  const usage = (await api('/ai/status')).usage
  const library = await api('/materials')
  const id = randomUUID()
  const url = path + '/notes/' + id
  const save = async (endpoint, data) => {
    const r = await page.request.put('/api' + endpoint, { data })
    assert(r.ok(), '保存课程笔记 ' + r.status())
    return r.json()
  }
  const first = await save(url, { ...fields, base_revision: 0 })
  assert.equal(first.revision, 1)
  assert.deepEqual(first.refs.map(ref), fields.refs)
  const retried = await save(url, { ...fields, base_revision: 0 })
  assert.equal(retried.revision, first.revision)
  assert.equal((await api(url + '/history')).items.length, 1)
  for (const source of sources) {
    assert(!source.missing && source.url.startsWith('/'))
    const query = source.kind === 'knowledge'
      ? { kind: 'knowledge', module: source.module, topic: source.topic }
      : { kind: source.kind, ref_id: source.id }
    const result = await api(filter(query))
    assert.deepEqual(result.items.map(n => n.id), [id])
  }
  assert.equal((await api(filter({ material_id: other.id }))).total, 0)
  assert.deepEqual(await api('/materials'), library)

  // Existing detailed captures are backed by lesson bookmarks, not the quick inbox.
  const detail = await api('/materials/' + detailedId + '/note-sources?kind=bookmark')
  assert(detail.items.some(s => s.position === 2 && (s.label + s.excerpt).includes('翻番的次数')))
  const route = path + '?note=' + id
  const body = page.getByLabel('总结正文', { exact: true })
  await page.goto(route)
  await expect(body).toHaveValue(fields.summary)
  const revised = '第二稿：标清基期，再比较增长量。'
  await body.fill(revised)
  await expect.poll(async () => (await api(url)).summary).toBe(revised)
  await page.reload()
  await expect(body).toHaveValue(revised)
  await button('版本历史').click()
  await button('查看第 1 版').click()
  await expect(page.getByRole('dialog')).toContainText(fields.summary)
  await button('恢复此版').click()
  assert.equal((await api(url)).summary, revised)
  await button('确认恢复').click()
  await expect.poll(async () => (await api(url)).summary).toBe(fields.summary)
  const history = (await api(url + '/history')).items
  assert.deepEqual(history.map(n => n.revision), [3, 2, 1])
  assert.equal(history[1].summary, revised)
  const download = page.waitForEvent('download')
  await button('导出 Markdown').click()
  const md = await readFile(await (await download).path(), 'utf8')
  for (const part of [fields.title, fields.summary, fields.theory, fields.next_step, 'example=', 'sheet=', 'capture=', '/knowledge?']) {
    assert(md.includes(part), '导出缺少 ' + part)
  }
  assert(!md.includes(revised) && !md.includes('data:image') && !md.includes('翻番的次数就是乘二的次数'))
  assert.deepEqual(await api('/materials'), library)

  for (const source of sources) {
    await page.goto(source.url)
    if (source.kind === 'example') {
      const drawer = page.getByRole('dialog', { name: '提取例题' })
      await expect(drawer.getByLabel('题干', { exact: true })).toHaveValue(/同比增长率/)
    }
    if (source.kind === 'bookmark') {
      await expect(page.getByLabel('页码', { exact: true })).toHaveValue('2')
      await page.getByRole('button', { name: /书签与疑问/ }).click()
    }
    await button('相关课程笔记').click()
    const related = page.getByRole('dialog', { name: '相关课程笔记' })
    await expect(related.getByRole('link', { name: /第一讲 · 同比增长/ })).toHaveAttribute('href', route)
  }

  await visit(path + '?position=1')
  await expect(page.getByLabel('页码', { exact: true })).toHaveValue('1')
  await link('课程笔记').click()
  await button('新建笔记').click()
  await expect(page.getByLabel('记录位置')).toHaveValue('1')
  await expect(button('保存笔记')).toBeDisabled()
  const text = '第二讲复习：变化量与百分点'
  await body.fill(text)
  await button('添加引用').click()
  const picker = page.getByRole('dialog')
  await picker.getByRole('button', { name: '课段速记', exact: true }).click()
  await picker.getByRole('checkbox').first().check()
  await button('确认引用').click()
  const lookup = filter({ material_id: lecture.id, q: '变化量与百分点' })
  await expect.poll(async () => (await api(lookup)).items[0]?.refs.length).toBe(1)
  const [two] = (await api(lookup)).items
  assert.notEqual(two.id, id)
  assert.equal(two.refs[0].id, fields.refs[0].id)
  assert.equal(two.position, 1)
  assert.equal((await api(filter({ material_id: lecture.id }))).total, 2)
  assert.equal((await api(url)).summary, fields.summary)
  assert.equal((await api(filter({ kind: 'capture', ref_id: fields.refs[0].id }))).total, 2)
  await page.reload()
  await expect(body).toHaveValue(text)
  assert.deepEqual(await api('/reports/week'), before)
  assert.deepEqual(await api('/attempts'), attempts)
  assert.deepEqual((await api('/ai/status')).usage, usage)

  // The editor stays open while a different session removes its bookmark.
  // The remaining links keep working, but the old target must not be exported.
  await page.goto(route)
  await expect(body).toHaveValue(fields.summary)
  const mark = sources.find(s => s.kind === 'bookmark')
  const removed = await page.request.delete('/api' + path + '/bookmarks/' + mark.id)
  assert.equal(removed.status(), 204)
  const afterDeletion = page.waitForEvent('download')
  await button('导出 Markdown').click()
  const updated = await readFile(await (await afterDeletion).path(), 'utf8')
  assert(updated.includes('失效') && updated.includes('example='))
  assert.equal((await api(filter({ kind: 'bookmark', ref_id: mark.id }))).total, 0)
  const old = (await api(url + '/history')).items.at(-1).refs.find(s => s.kind === 'bookmark')
  assert(old.missing && !old.url && old.excerpt.includes('先确定基期'))
  console.log('通过。多节课程笔记、五类来源、反查原页、自动保存、版本恢复、导出及失效引用。')
}
