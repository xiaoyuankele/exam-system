import {expect,test,type Page} from '@playwright/test'
import {mockApi} from './fixtures'

const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true})
const dialog=(page:Page)=>page.getByRole('dialog')
const files=(page:Page)=>dialog(page).locator('input[type=file]')
const file=(name:string,contents=name)=>({name,mimeType:'application/pdf',buffer:Buffer.from(contents)})
const row=(page:Page,name:string)=>dialog(page).getByRole('listitem').filter({hasText:name})

async function setup(page:Page) {
  const api=await mockApi(page)
  const items: Record<string,any>[]=[]
  const calls:{title:string|null,module:string|null,filename:string|null,content:string}[]=[]
  const control={bad:true,active:0,max:0}
  let release!:()=>void
  const paused=new Promise<void>(resolve=>{release=resolve})
  await page.route(u=>u.pathname==='/api/materials',async r=>{
    const req=r.request()
    if(req.method()==='GET') return r.fulfill({json:{materials:items}})
    const query=new URL(req.url()).searchParams
    expect(req.method()).toBe('POST')
    expect(req.headers()['content-type']).toBe('application/octet-stream')
    const content=req.postDataBuffer()?.toString('utf8') ?? ''
    const name=query.get('filename')
    const module=query.get('module')
    const title=query.get('title')
    calls.push({filename:name,title,module,content})
    control.active++
    control.max=Math.max(control.active,control.max)
    if(content==='hold') await paused
    control.active--
    if(control.bad && content==='bad') return r.fulfill({status:422,json:{code:'bad',message:'无法读取 PDF'}})
    const old=items.find(m=>m.id===content)
    const item=old || {id:content,title,module:module||'未分类',filename:name,position:1,kind:'pdf',
      segment_count:content==='long'?5:2,size:content==='long'?5242880:2048,metadata_revision:0}
    if(!old) items.push(item)
    return r.fulfill({json:{...item,import_status:old?'existing':'created'}})
  })
  await page.goto('/materials')
  return {api,items,calls,control,release}
}

test('批量选择按文件名预填，逐份调整和撤销科目建议，主动统一设置，移除后再确认',async({page})=>{
  const {calls}=await setup(page)
  await button(page,'导入资料').click()
  await expect(files(page)).toHaveAttribute('multiple','',{timeout:1600})
  await files(page).setInputFiles([file('资料分析·第一讲.pdf'),file('数量关系-入门.pdf'),file('资料分析和申论合订.pdf'),file('其他.pdf')])
  const first=row(page,'资料分析·第一讲.pdf')
  await expect(first.getByLabel('资料标题')).toHaveValue('资料分析·第一讲')
  await expect(first.getByLabel('科目',{exact:true})).toHaveValue('资料分析')
  await expect(row(page,'资料分析和申论合订.pdf').getByLabel('科目',{exact:true})).toHaveValue('')
  await first.getByRole('button',{name:'改为未分类'}).click()
  await row(page,'数量关系-入门.pdf').getByLabel('科目',{exact:true}).fill('行测')
  await row(page,'其他.pdf').getByRole('button',{name:'移除'}).click()
  await dialog(page).getByLabel('统一科目').fill('综合')
  await expect(row(page,'资料分析和申论合订.pdf').getByLabel('科目',{exact:true})).toHaveValue('')
  await button(page,'应用科目').click()
  await expect(first.getByLabel('科目',{exact:true})).toHaveValue('')
  await first.getByLabel('资料标题').fill('第一讲')
  expect(calls).toHaveLength(0)
  await button(page,'确认导入').click()
  await expect(dialog(page)).toContainText('已完成 3 / 3')
  expect(calls.map(c=>[c.title,c.module])).toEqual([['第一讲',null],['数量关系-入门','行测'],['资料分析和申论合订','综合']])
})

test('同内容按清单顺序归属，处理进度和错误逐项可查，失败不阻塞后续且只重试失败行',async({page})=>{
  const {calls,items,control,release,api}=await setup(page)
  await button(page,'导入资料').click()
  await files(page).setInputFiles([file('第一份.pdf','hold'),file('损坏.pdf','bad'),file('改名副本.pdf','hold'),file('第一份.pdf','new')])
  await button(page,'确认导入').click()
  await expect(dialog(page).getByText('处理中',{exact:true})).toBeVisible()
  await expect(dialog(page).getByText('等待',{exact:true})).toHaveCount(3)
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toBeVisible()
  release()
  await expect(dialog(page)).toContainText('已完成 4 / 4')
  await expect(row(page,'改名副本.pdf')).toContainText('已有')
  await expect(row(page,'改名副本.pdf')).toContainText('第一份')
  await expect(row(page,'损坏.pdf')).toContainText('无法读取 PDF')
  expect(calls.map(c=>c.content)).toEqual(['hold','bad','hold','new'])
  expect(control.max).toBe(1)
  expect(items).toHaveLength(2)
  control.bad=false
  await row(page,'损坏.pdf').getByRole('button',{name:'重试',exact:true}).click()
  await expect(dialog(page)).toContainText('新增 3')
  expect(calls.map(c=>c.content)).toEqual(['hold','bad','hold','new','bad'])
  await button(page,'关闭').click()
  await expect(page.getByRole('listitem')).toHaveCount(3)
  expect(api.unexpected).toEqual([])
})

test('资料库拖放进入核对清单，窄屏长标题不溢出，批量重试不涉及成功项',async({page})=>{
  const {calls,control}=await setup(page)
  await page.setViewportSize({width:320,height:650})
  const names=['法律'.repeat(70)+'.pdf','课件一.pdf','课件二.pdf']
  await page.locator('.library').evaluate((el,names)=>{
    const data=new DataTransfer()
    names.forEach((name,i)=>data.items.add(new File([i?'bad':'long'],name,{type:'application/pdf'})))
    el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data}))
  },names)
  await expect(dialog(page)).toBeVisible({timeout:1800})
  await expect(dialog(page).getByRole('listitem')).toHaveCount(3)
  expect(calls).toHaveLength(0)
  expect(await dialog(page).evaluate(el=>el.scrollWidth<=el.clientWidth)).toBeTruthy()
  await button(page,'确认导入').click()
  await expect(dialog(page)).toContainText('失败 2')
  control.bad=false
  await button(page,'只重试失败项').click()
  await expect(button(page,'完成')).toBeEnabled()
  await expect(dialog(page)).toContainText('已完成 3 / 3')
  await expect(dialog(page)).toContainText('失败 0')
  expect(calls.map(c=>c.filename)).toEqual([...names,...names.slice(1)])
  await button(page,'关闭').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy()
})

test('已有资料以服务端原子状态和现标题为准，单文件维持确认后关窗',async({page})=>{
  const {items,calls}=await setup(page)
  await button(page,'导入资料').click()
  items.push({id:'old',kind:'pdf',title:'已修改的显示标题',module:'资料分析',filename:'原文件.pdf',position:3,segment_count:5})
  await files(page).setInputFiles(file('重命名.pdf','old'))
  await button(page,'确认导入').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.getByRole('status')).toContainText('已在资料库')
  await expect(page.getByRole('status')).toContainText('已修改的显示标题')
  await expect(page.getByRole('listitem')).toContainText('第 3 页')
  expect(calls).toHaveLength(1)
})

test('同名同科目不同 PDF 在导入结果、列表、单份和批量编辑时均可按页数和大小区分',async({page})=>{
  await setup(page)
  await page.setViewportSize({width:320,height:660})
  await button(page,'导入资料').click()
  await files(page).setInputFiles([file('判断推理.pdf','short'),file('判断推理.pdf','long')])
  await button(page,'确认导入').click()
  await expect(button(page,'完成')).toBeEnabled()
  async function verify(rows: ReturnType<Page['locator']>) {
    await expect(rows).toHaveCount(2)
    await expect(rows.first()).toContainText(/2 页.*2 KiB/,{timeout:1600})
    await expect(rows.last()).toContainText(/5 页.*5 MiB/)
  }
  await verify(dialog(page).getByRole('listitem'))
  await button(page,'完成').click()
  await verify(page.locator('.course-list li'))
  await page.getByRole('button',{name:'编辑资料 判断推理',exact:true}).last().click()
  await expect(dialog(page)).toContainText('5 页 · 5 MiB')
  await button(page,'关闭').click()
  await button(page,'批量改科目').click()
  await page.getByLabel('全选当前结果').check()
  await button(page,'更改科目').click()
  await verify(dialog(page).getByRole('listitem'))
  expect(await dialog(page).evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
})
