// Integration only. The workspace launcher owns a disposable DB and a known two-page PDF.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'

const {unzipSync, strFromU8} = createRequire(resolve('frontend/package.json'))('fflate')

async function drag(page, box) {
  await page.mouse.move(box.left + box.width * .13, box.top + box.height * .18)
  await page.mouse.down()
  await page.mouse.move(box.left + box.width * .73, box.top + box.height * .58, { steps: 8 })
  await page.mouse.up()
}

async function visibleBox(surface) {
  return surface.evaluate(el => {
    const r = el.getBoundingClientRect()
    const clip = el.closest('.pdf-scroll')?.getBoundingClientRect() ?? r
    const left = Math.max(0, r.left, clip.left), top = Math.max(0, r.top, clip.top)
    const width = Math.min(innerWidth,r.right,clip.right) - left
    const height = Math.min(innerHeight,r.bottom,clip.bottom) - top
    if (width < 30 || height < 20) throw new Error('框选位置超出可见范围')
    return {left,top,width,height}
  })
}

export async function verifyArtworks({page, visit, button, link, api, expect, attempt}) {
  const before = await api('/attempts/' + attempt.id)
  const library = await api('/materials')
  const course = library.materials.find(m => m.title === '增长率入门课')
  const base = '/materials/' + course.id
  const [example] = (await api(base + '/questions')).items
  const pdfURL = base + '?position=2'
  const board = page.getByRole('dialog', { name: '手绘画板' })
  const tool = name => board.getByRole('button', { name, exact:true })
  const draw = async name => {
    await tool(name).click()
    const canvas = board.locator('canvas')
    await canvas.scrollIntoViewIfNeeded()
    await drag(page, await visibleBox(canvas))
  }
  const download = async control => {
    const waiting = page.waitForEvent('download')
    await control.click()
    return readFile(await (await waiting).path())
  }
  const bytes = async url => {
    const res = await page.request.get(url)
    assert(res.ok() && res.headers()['cache-control'].includes('no-store'), url)
    return res.body()
  }
  const source = page.getByLabel('PDF 第 2 页', {exact:true})
  const attached = async owner => (await api('/artworks?' + new URLSearchParams(owner))).items
  async function cut() {
    await expect(source).toBeVisible()
    await button('截取本页').click()
    const overlay = page.getByRole('region',{ name:/框选截图范围/ })
    await expect(overlay).toBeVisible()
    await page.getByLabel('PDF 原页阅读区').evaluate(el => {
      el.scrollIntoView({block:'center'})
      el.scrollLeft = 13
      el.scrollTop = 12
    })
    await drag(page, await visibleBox(overlay))
    await expect(board).toContainText('讲义截图 · 第 2 页')
    await expect(board.locator('canvas')).toBeVisible()
  }
  async function finishCrop(label) {
    await tool(label).click()
    await expect(board).toHaveCount(0)
    const url = await link(/查看已保存的截图/).getAttribute('href')
    assert(url.startsWith('/'))
    return url
  }
  await visit(pdfURL)
  await button('放大').click()
  await cut()
  await draw('箭头')
  await draw('荧光')
  await board.getByLabel('截图说明').fill('推导 · 圈出变化量')
  const exported = await download(tool('下载 PNG'))
  const noteURL = await finishCrop('插入课程笔记')
  const id = new URL(noteURL, page.url()).searchParams.get('note')
  assert(id)
  const path = base + '/notes/' + id
  const latest = () => api(path)
  const [block] = (await latest()).blocks
  assert.equal(block.kind, 'drawing')
  const art = await api('/artworks/' + block.asset_id)
  assert.equal(art.source.page, 2)
  assert.equal(art.source.material_id, course.id)
  assert.deepEqual(art.scene.strokes.map(s => s.tool), ['arrow', 'highlight'])
  const background = await bytes(art.original_url)
  const annotated = await bytes(art.preview_url)
  assert(!annotated.equals(background) && annotated.equals(exported))
  // Check the actual source rectangle, not only its stored page number.
  const expected = await source.evaluate((canvas, rect) => {
    const img = document.createElement('canvas')
    img.width = Math.round(rect.width * canvas.width)
    img.height = Math.round(rect.height * canvas.height)
    img.getContext('2d').drawImage(canvas, Math.round(rect.x * canvas.width),
      Math.round(rect.y * canvas.height), img.width, img.height, 0, 0, img.width, img.height)
    return img.toDataURL('image/png').split(',')[1]
  }, art.source)
  assert(background.equals(Buffer.from(expected,'base64')), '原图与所选 PDF 像素不匹配')
  await visit(noteURL)
  const originalPage = page.locator('figure.art-preview').getByRole('link',{name:'回到第 2 页'})
  await expect(originalPage).toBeVisible()
  const [returned] = await Promise.all([page.waitForEvent('popup'), originalPage.click()])
  await expect(returned.getByLabel('页码', {exact:true})).toHaveValue('2')
  assert.equal(new URL(returned.url()).pathname, base)
  await returned.close()
  await button('编辑画稿').click()
  await draw('矩形')
  await tool('撤销').click()
  await tool('重做').click()
  await tool('保存画稿').click()
  await expect(board).toHaveCount(0)
  await button('保存笔记').click()
  await expect.poll(async () => (await latest()).blocks[0].asset_id).not.toBe(block.asset_id)
  const changed = await api('/artworks/' + (await latest()).blocks[0].asset_id)
  assert.deepEqual(changed.scene.strokes.map(s => s.tool), ['arrow','highlight','rect'])
  assert.deepEqual(changed.source, art.source)
  assert((await bytes(changed.original_url)).equals(background))
  assert((await bytes(art.preview_url)).equals(annotated))
  assert((await api(path + '/history')).items.some(n => n.blocks[0].asset_id === block.asset_id))
  const bundle = unzipSync(await download(button('离线包')))
  const copy = JSON.parse(strFromU8(bundle['note.json']))
  assert.deepEqual(copy.drawings[0].scene, changed.scene)
  assert(Buffer.from(bundle[copy.assets[changed.original_url]]).equals(background))
  assert(Buffer.from(bundle[copy.assets[changed.preview_url]]).equals(await bytes(changed.preview_url)))
  await visit(pdfURL)
  await cut()
  await board.getByLabel('截图保存到').selectOption('note')
  await board.getByLabel('选择课程笔记').selectOption(id)
  await board.getByLabel('截图说明').fill('再看一次比较基准')
  await tool('关闭画板').click()
  await tool('继续绘制').click()
  await expect(board.getByLabel('选择课程笔记')).toHaveValue(id)
  await expect(board.getByLabel('截图说明')).toHaveValue('再看一次比较基准')
  await finishCrop('插入课程笔记')
  const appended = (await latest()).blocks
  assert.equal(appended.length,2)
  assert.equal(appended[0].asset_id,changed.id)
  assert.equal(appended[1].text,'再看一次比较基准')
  await visit(pdfURL)
  await cut()
  await board.getByLabel('截图保存到').selectOption('capture')
  await board.getByLabel('速记原话').fill('速记课堂截图 · 先比较基期')
  const captureURL = await finishCrop('保存到速记')
  const captureId = new URL(captureURL, page.url()).searchParams.get('capture')
  const row = await api('/learning/captures/' + captureId)
  assert.equal(row.context.position, 2)
  assert.equal(row.context.material_id, course.id)
  await visit(captureURL)
  await expect(page.locator('figure.art-preview').getByRole('link',{name:'回到第 2 页'}).first()).toBeVisible()
  await visit(pdfURL)
  await cut()
  await board.getByLabel('截图保存到').selectOption('example')
  await board.getByLabel('选择同页例题').selectOption(example.id)
  const exampleURL = await finishCrop('关联例题')
  await visit(exampleURL)
  const [figure] = await attached({kind:'example',id:example.id})
  assert.equal(figure.source.page, 2)
  await expect(page.locator('figure.art-preview').getByRole('link',{name:'回到第 2 页'}).first()).toBeVisible()
  await visit('/practice/' + attempt.task_id)
  const review = page.getByRole('region', { name:'本题复盘' })
  const gallery = review.getByRole('region', { name:'画稿与标注' })
  await gallery.getByRole('button', {name:'新建画稿'}).click()
  await draw('画笔')
  await draw('椭圆')
  await tool('文字').click()
  await board.getByLabel('画板文字').fill('我当时的思路')
  await board.locator('canvas').click()
  await tool('保存画稿').click()
  await expect(gallery.getByRole('img')).toBeVisible()
  await page.reload()
  await expect(gallery.getByRole('img')).toBeVisible()
  const after = await api('/attempts/' + attempt.id)
  assert.deepEqual(after, before)
  // Only the independent capture retains access while the source is in the bin.
  const cycle = async action => {
    const data = { action, items:[{kind:'material',id:course.id}] }
    const check = await page.request.post('/api/trash/preview', { data })
    const {allowed,token} = await check.json()
    assert(allowed)
    assert((await page.request.post('/api/trash/apply', { data:{...data,token} })).ok())
  }
  const getCapture = async () => (await attached({kind:'capture',id:captureId}))[0]
  await cycle('trash')
  assert.equal((await getCapture()).source_url, null)
  assert((await bytes((await getCapture()).original_url)).length)
  for (const item of [art, changed, figure]) {
    assert.equal((await page.request.get(item.preview_url)).status(),404)
  }
  await cycle('restore')
  assert((await getCapture()).source_url)
  assert.deepEqual(await api('/artworks/' + changed.id), changed)
  console.log('通过。讲义框选原像素、下载、笔记回编、回页、离线包、速记、例题、复盘及回收恢复。')
}
