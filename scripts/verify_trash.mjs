// The caller has already asserted the disposable workspace id and created the lesson.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export async function verifyTrash({page, visit, button, link, api, expect, today}) {
  const { request } = page
  const { materials } = await api('/materials')
  const course = materials.find(row => row.title === '基础班 · 比较基准')
  const lecture = '/materials/' + course.id
  const attempts = await api('/attempts')
  const notes = (await api('/course-notes')).items.filter(row => row.material_id === course.id)
  const example = (await api(lecture + '/questions')).items[0]
  const record = (await api('/learning')).concepts.flatMap(row => row.records)[0]
  const scratch = (await api('/scratch')).items[0]
  const capture = (await api('/learning/captures?status=pending')).items[0]
  assert(notes.length > 1 && example && record && scratch && capture)
  const target = (kind, row) => ({ kind, id:row.id })
  const children = [target('note', notes[0]), target('example', example), target('scratch', scratch),
    target('capture', capture), {...target('record', record), day:record.day, source_id:record.source_id}]
  const post = (path, data) => request.post('/api/trash/' + path, { data })
  const preview = async (action, items) => {
    const res = await post('preview', { action, items })
    assert(res.ok(), await res.text())
    return res.json()
  }
  const apply = async (action, items) => {
    const review = await preview(action, items)
    assert(review.allowed, JSON.stringify(review.items))
    const data = {action, items, token:review.token}
    const result = await post('apply', data)
    assert.equal((await result.json()).count, items.length)
    return data
  }
  const stash = async () => (await api('/trash')).items
  const modal = page.getByRole('dialog', {name:'核对影响'})
  const confirm = async name => {
    await button('确认' + name).click()
    await expect(modal).toHaveCount(0)
  }
  assert.deepEqual(await stash(), [])
  await visit('/materials')
  const row = page.locator('.course-list li').filter({hasText:course.title})
  const move = row.getByRole('button', {name:'移入回收站',exact:true})
  await move.click()
  await expect(modal).toContainText('课程笔记')
  await expect(modal).toContainText('已收录例题')
  await modal.getByRole('button', {name:'取消'}).click()
  assert.deepEqual(await stash(), [])
  await move.click()
  await confirm('移入回收站')
  await expect(row).toHaveCount(0)
  assert.equal((await request.get('/api' + lecture + '/file')).status(), 404)
  assert(!(await api('/course-notes')).items.some(n => n.material_id === course.id))
  const parent = target('material', course)
  assert.equal((await preview('purge', [parent])).allowed, false)
  await visit('/learning')
  await link('回收站').click()
  await expect(page.locator('main')).toContainText(course.title)
  await button('恢复').click()
  await confirm('恢复')
  assert((await request.get('/api' + lecture + '/file')).ok())
  const stale = await apply('trash', children)
  assert.equal((await stash()).length, 5)
  await apply('trash', [parent])
  await apply('restore', [parent])
  assert.equal((await stash()).length, 5)
  assert.equal((await request.get('/api' + lecture + '/notes/' + notes[0].id)).status(), 404)
  await page.reload()
  await page.getByLabel('全选当前列表').check()
  await button('批量恢复').click()
  await confirm('恢复')
  assert.equal((await post('apply', stale)).status(), 409)
  assert.deepEqual(await stash(), [])
  assert.deepEqual((await api('/course-notes')).items.filter(n => n.material_id === course.id), notes)
  assert.deepEqual((await api(lecture + '/questions')).items[0], example)
  assert((await api('/scratch')).items.some(r => r.id === scratch.id))
  assert((await api('/learning/captures?status=pending')).items.some(r => r.id === capture.id))
  // A separate throwaway item checks both confirmations without erasing the reference fixtures.
  const id = randomUUID()
  assert((await request.put('/api/learning/captures/' + id, {
    data:{ day:today, text:'临时速记 · 误录' },
  })).ok())
  const item = [{ kind:'capture', id }]
  await apply('trash', item)
  const purge = await preview('purge', item)
  assert.equal((await post('apply', {action:'purge', items:item, token:purge.token})).status(), 422)
  await page.setViewportSize({ width:320, height:720 })
  await page.reload()
  await page.getByLabel('搜索回收站').fill('误录')
  await button('永久删除').click()
  await button('继续永久删除').click()
  await expect(button('确认永久删除')).toBeDisabled()
  await modal.getByRole('checkbox').check()
  await confirm('永久删除')
  assert.equal((await request.get('/api/learning/captures/' + id)).status(), 404)
  assert.deepEqual(await stash(), [])
  assert.deepEqual(await api('/attempts'), attempts)
  await page.setViewportSize({ width:1366, height:860 })
  console.log('通过。课程关联预览、取消恢复、六类混合回收、父子分离、过期拦截、永久删除双确认及原成绩。')
}
