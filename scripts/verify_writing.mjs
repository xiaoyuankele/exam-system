// Runs only after verify_workspace.mjs checks its throwaway server and creates
// an ordinary course and an explicitly reviewed scratch sheet.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const { unzipSync, strFromU8 } = createRequire(resolve('frontend/package.json'))('fflate')

function block(kind, text, attachment = {}) {
  return { id: randomUUID(), kind, text, asset_id: null, ref: null, ...attachment }
}
const refOf = ({ kind, id, module, topic }) => ({ kind, id, module, topic })

async function illustration(context, caption) {
  const sample = await context.newPage()
  try {
    await sample.setViewportSize({ width: 540, height: 140 })
    await sample.setContent(`<!doctype html><meta charset="utf-8">
      <style>body{background:#fffaf2;color:#382919;padding:8px 24px;font-size:24px}
      section{border-bottom:2px solid #8a5930;margin:14px 0;padding-bottom:10px}</style>
      <section>${caption}</section>8000　→　10000`)
    return await sample.screenshot()
  } finally {
    await sample.close()
  }
}

async function upload(page, url, photo) {
  const data = { id: randomUUID(), data_base64: photo.toString('base64') }
  const result = await page.request.post('/api' + url + '/images', { data })
  assert(result.ok(), '图像上传失败 ' + result.status())
  const asset = await result.json()
  const again = await page.request.post('/api' + url + '/images', { data })
  assert(again.ok())
  assert.equal((await again.json()).id, asset.id)
  const stored = await page.request.get(asset.url)
  assert.match(stored.headers()['cache-control'], /no-store/)
  assert((await stored.body()).equals(photo))
  return asset
}

export async function verifyWriting({ page, button, api, expect, today }) {
  const before = await api('/reports/week')
  const attempts = await api('/attempts')
  const library = await api('/materials')
  const prior = (await api('/course-notes')).items.find(n => n.refs.some(r => r.kind === 'scratch'))
  const { material_id: mid } = prior
  const refs = prior.refs.filter(r => ['scratch', 'knowledge'].includes(r.kind)).map(refOf)
  assert.equal(refs.length, 2)
  const id = randomUUID()
  const route = '/materials/' + mid
  const url = route + '/notes/' + id
  const noteRoute = route + '?note=' + id
  const first = await illustration(page.context(), '旧图 · 只在历史版保留')
  const second = await illustration(page.context(), '增长量与增长率')
  const image = await upload(page, url, first)
  const replacement = await upload(page, url, second)
  assert.notEqual(image.id, replacement.id)
  assert.equal((await api('/course-notes?q=' + encodeURIComponent('增长率图解'))).total, 0)

  const markdown = '### 比较基准\n\n先圈出**基期量**，再用 $x^2$ 验证。已知 $0<x<1$。'
  const flow = '读题 --> 判断条件\n判断条件 -->|是| 代入\n判断条件 -->|否| 重新列式'
  const formula = String.raw`r=\frac{10000-8000}{8000}=25\%`
  const blocks = [
    block('plain', '原文 * 符号 / 2²'),
    block('markdown', markdown),
    block('formula', formula),
    block('image', '两期示意图', { asset_id: image.id }),
    block('table', '| 时期 | 数量 |\n| --- | --- |\n| 上期 | 8000 |\n| 本期 | 10000 |'),
    block('flow', flow),
    ...refs.map(ref => block('reference', ref.kind === 'scratch' ? '回看试算' : '练习考点', { ref })),
  ]
  const summary = blocks.map(b => b.text).filter(Boolean).join('\n\n')
  const fields = { title: '增长率图解', day: today, position: 2, summary, theory: '',
    techniques: '', pitfalls: '', questions: '', reflection: '', next_step: '', refs }
  const save = async (base_revision, value) => {
    const r = await page.request.put('/api' + url, { data: { ...fields, base_revision, blocks: value } })
    assert(r.ok(), '混排保存失败 ' + r.status())
    return r.json()
  }
  const v1 = await save(0, blocks)
  assert.equal(v1.revision, 1)
  const changed = blocks.map(b => b.kind === 'image' ? { ...b, asset_id: replacement.id } : b)
  const v2 = await save(1, changed)
  assert.equal(v2.revision, 2, '只换图也要保留新版本')
  assert.equal(v2.summary, v1.summary)
  assert.deepEqual(v2.blocks, changed)
  assert.equal((await api(url + '/history')).items[1].blocks[3].asset_id, image.id)
  const find = async q => (await api('/course-notes?' + new URLSearchParams({ q }))).items.some(n => n.id === id)
  assert(await find('重新列式'))
  assert(await find('2²'))
  assert(!await find('22'))
  for (const ref of refs) {
    const query = ref.id ? { kind: ref.kind, ref_id: ref.id } : { kind: ref.kind, module: ref.module, topic: ref.topic }
    const result = await api('/course-notes?' + new URLSearchParams(query))
    assert(result.items.some(n => n.id === id))
  }
  const writer = page.locator('.write-block')
  await page.goto(noteRoute)
  await expect(writer).toHaveCount(changed.length)
  await expect(writer.locator('strong').filter({ hasText: '基期量' }).first()).toBeVisible()
  await expect(writer.locator('.katex').first()).toBeVisible()
  await expect(writer.getByRole('img', { name: '流程图' }).first()).toBeVisible()
  await expect(writer.locator('img')).toHaveCount(2)
  assert.deepEqual(await api('/materials'), library)
  const download = page.waitForEvent('download')
  await button('离线包').click()
  const files = unzipSync(await readFile(await (await download).path()))
  const names = Object.keys(files)
  const media = names.filter(name => name.startsWith('images/') && !name.endsWith('/'))
  const scratch = names.filter(name => name.startsWith('scratch/') && !name.endsWith('/'))
  assert.equal(media.length, 1)
  assert.equal(scratch.length, 1)
  assert(Buffer.from(files[media[0]]).equals(second))
  const sheet = await api('/scratch/' + refs.find(r => r.kind === 'scratch').id)
  const original = await page.request.get(sheet.image_url)
  assert(Buffer.from(files[scratch[0]]).equals(await original.body()))
  const md = strFromU8(files['note.md'])
  const structured = JSON.parse(strFromU8(files['note.json']))
  assert.deepEqual(structured.blocks, changed)
  for (const part of [formula, '$0<x<1$', '判断条件', '8000', media[0], scratch[0]]) assert(md.includes(part), part)
  assert(!md.includes('data:image') && !md.includes(image.id))
  assert(names.every(name => !name.includes('..') && !name.startsWith('/')))
  const plainExport = page.waitForEvent('download')
  await button('导出 Markdown').click()
  const exported = await readFile(await (await plainExport).path(), 'utf8')
  assert(exported.includes('$0<x<1$') && exported.includes(formula))

  await button('版本历史').click()
  await button('查看第 1 版').click()
  const dialog = page.getByRole('dialog', { name: '版本历史' })
  await expect(dialog.locator('img').filter({ visible: true }).first()).toBeVisible()
  await button('恢复此版').click()
  await button('确认恢复').click()
  await expect.poll(async () => (await api(url)).revision).toBe(3)
  assert.deepEqual((await api(url)).blocks, blocks)
  await page.reload()
  await expect(writer.locator('img[src="' + image.url + '"]')).toBeVisible()

  // Exercise the UI, not just API compatibility, on a new plain lesson.
  await page.goto(route + '?note=list')
  await button('新建笔记').click()
  const plain = page.getByLabel('总结正文', { exact: true })
  const literal = '先写分子 3/5，保留 * 原意。'
  await plain.fill(literal)
  await button('插入内容').click()
  await button('独立公式').click()
  await page.getByLabel('LaTeX 公式', { exact: true }).fill('x^2+1')
  await button('插入公式').click()
  await expect(writer).toHaveCount(2)
  if (await button('保存笔记').isEnabled()) await button('保存笔记').click()
  await expect(button('导出 Markdown')).toBeEnabled()
  const newId = new URL(page.url()).searchParams.get('note')
  const added = await api(route + '/notes/' + newId)
  assert.deepEqual(added.blocks.map(b => [b.kind, b.text]), [['plain', literal], ['formula', 'x^2+1']])
  await page.reload()
  await expect(writer.locator('.katex').first()).toBeVisible()
  assert.deepEqual(await api(route + '/notes/' + prior.id), prior)
  assert.deepEqual(await api('/reports/week'), before)
  assert.deepEqual(await api('/attempts'), attempts)

  // The compact editor uses the same formula panel without changing capture storage.
  await page.goto('/learning')
  await button('写速记').click()
  const capture = page.getByLabel('速记原话', { exact: true })
  await capture.fill('基期手算 = ')
  await button('符号与公式').click()
  await button('分数').click()
  await page.getByLabel('分子', { exact: true }).fill('2000')
  await page.getByLabel('分母', { exact: true }).fill('8000')
  await button('插入公式').click()
  const short = String.raw`基期手算 = $\frac{2000}{8000}$`
  await expect(capture).toHaveValue(short)
  await button('保存速记').click()
  await expect(capture).toHaveCount(0)
  const inbox = await api('/learning/captures?q=' + encodeURIComponent('基期手算'))
  assert.equal(inbox.items[0].text, short)
  assert.equal(inbox.items[0].status, 'pending')
  console.log('通过。公式混排、原图、换图版本、表格与流程图、引用回查、离线包和速记公式。')
}
