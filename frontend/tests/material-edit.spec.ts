import { test, expect, type Page } from '@playwright/test'
import { mockApi } from './fixtures'

const button=(page: Page,name: string)=>page.getByRole('button',{name,exact:true})
const dialog=(page: Page)=>page.getByRole('dialog')
const field=(page: Page,name: string)=>dialog(page).getByLabel(name,{exact:true})
const base='/api/materials'
const pdf={id:'book',title:'旧版讲义',filename:'第一课.pdf',module:'未分类',kind:'pdf',url:base+'/book/file',
  position:2,segment_count:3,size:4567,updated_at:'2026-12-16T02:03:04Z',transcript_status:'ready',
  transcript_source:'original',transcript_revision:3,duration_seconds:null,error:null}
const subject={id:'other',module:'数量关系',title:'计算课',filename:'计算.pdf'}
const legacy={...pdf,...subject,metadata_revision:5,tags:['证明'],course:'选修',teacher:'王老师',chapter:'第二章'}

async function setup(page:Page) {
  const api=await mockApi(page)
  const materials=[{...pdf},{...legacy},{...pdf,id:'third',title:'综合',filename:'3.pdf'}]
  const writes: {path:string,data:any}[]=[]
  const control={reject:false}
  const positions:number[]=[]
  await page.route(u=>u.pathname.startsWith(base),route=>{
    const req=route.request()
    const path=new URL(req.url()).pathname
    const book=materials[0]
    if(req.method()==='PATCH'){
      const data=req.postDataJSON()
      writes.push({path,data})
      if(control.reject) return route.fulfill({status:409,json:{code:'stale_metadata',message:'资料信息已在另一窗口更新。'}})
      if(data.items){
        const selected=materials.filter(m=>data.items.some((i:any)=>i.id===m.id))
        selected.forEach(m=>Object.assign(m,{module:data.module||'未分类',metadata_revision:((m as any).metadata_revision??0)+1}))
        return route.fulfill({json:{materials:selected}})
      }
      const {base_revision,...changes}=data
      const item=materials.find(m=>path===base+'/'+m.id)!
      Object.assign(item,changes,{module:changes.module===''?'未分类':changes.module??item.module,metadata_revision:base_revision+1})
      return route.fulfill({json:item})
    }
    if (path===base) return route.fulfill({json:{materials}})
    if (path===base+'/book') return route.fulfill({json:{material:book,segments:[1,2,3].map(position=>({position,text:'内容'+position})),
      bookmarks:[{id:'mark',position:3,note:'原笔记',concept_id:null}]}})
    if(path===pdf.url) return route.fulfill({status:404})
    if(path===base+'/book/position'){
      const pos=req.postDataJSON().position
      positions.push(pos)
      book.position=pos
      return route.fulfill({status:204})
    }
    return route.fallback()
  })
  return {materials,writes,control,positions,api}
}

test('列表编辑旧 PDF 只写实际变化，课程、老师、章节和标签可组合查找且可清空',async({page})=>{
  const {writes,api}=await setup(page)
  await page.goto('/materials')
  await button(page,'编辑资料 旧版讲义').click({timeout:1850})
  await expect(field(page,'资料标题')).toHaveValue('旧版讲义')
  await field(page,'资料标题').fill('  ')
  await expect(button(page,'保存修改')).toBeDisabled()
  await field(page,'资料标题').fill('  资料分析入门  ')
  await field(page,'科目').fill('资料分析')
  await dialog(page).getByText('更多信息',{exact:true}).click()
  await field(page,'课程').fill('初学')
  await field(page,'老师').fill('张老师')
  await field(page,'章节').fill('第三章')
  await field(page,'标签').fill('上册，速算,上册、  ')
  await button(page,'保存修改').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(writes).toEqual([{path:base+'/book',data:{base_revision:0,title:'资料分析入门',module:'资料分析',
    teacher:'张老师',course:'初学',chapter:'第三章',tags:['上册','速算']}}])
  await page.reload()
  await page.getByLabel('筛选科目').selectOption('资料分析')
  await page.getByLabel('搜索资料').fill('初学 张老师 第三章 速算')
  const row=page.getByRole('listitem').filter({hasText:'资料分析入门'})
  await expect(row).toContainText('第 2 页')
  await expect(row).toContainText('第一课.pdf')
  await row.getByRole('button',{name:/编辑资料/}).click()
  await dialog(page).getByText('更多信息',{exact:true}).click()
  await field(page,'老师').clear()
  await field(page,'标签').clear()
  await button(page,'保存修改').click()
  await expect(page.getByText('没有匹配的资料')).toBeVisible()
  expect(writes[1].data).toEqual({base_revision:1,teacher:'',tags:[]})
  expect(api.unexpected).toEqual([])
})

test('阅读器第 3 页改标题保留当前位置、书签、原件与速记出处，手机可操作',async({page})=>{
  const {positions,writes,api}=await setup(page)
  await page.setViewportSize({width:320,height:700})
  await page.goto('/materials/book')
  await button(page,'下一页').click()
  await expect.poll(()=>positions).toEqual([3])
  await button(page,'编辑资料').click({timeout:1600})
  await field(page,'资料标题').fill('新标题')
  await field(page,'科目').fill('判断推理')
  expect(await dialog(page).evaluate(el=>el.scrollWidth<=el.clientWidth)).toBeTruthy()
  await button(page,'保存修改').click()
  await expect(page.getByRole('heading',{level:1})).toHaveText('新标题')
  await expect(page.getByLabel('页码',{exact:true})).toHaveValue('3')
  await expect(page.getByRole('link',{name:'原件'})).toHaveAttribute('href',pdf.url)
  await button(page,'课段速记').click()
  await expect(dialog(page)).toContainText('新标题 · 第 3 页')
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(page.getByLabel('页码',{exact:true})).toHaveValue('3')
  await page.getByRole('button',{name:/书签与疑问/}).click()
  await expect(page.getByText('原笔记',{exact:true})).toBeVisible()
  expect(writes[0].data).toEqual({base_revision:0,title:'新标题',module:'判断推理'})
  expect(positions).toEqual([3])
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy()
  expect(api.pageErrors).toEqual([])
})

test('旧窗口遇 409 先保留手稿，对照最新信息后只提交用户修改的字段',async({page})=>{
  const {control,writes,materials}=await setup(page)
  await page.goto('/materials')
  await button(page,'编辑资料 旧版讲义').click({timeout:1800})
  await field(page,'资料标题').fill('我的修正')
  Object.assign(materials[0],{title:'另一窗口的标题',teacher:'陈老师',metadata_revision:3})
  control.reject=true
  await button(page,'保存修改').click()
  await expect(dialog(page).getByRole('alert')).toContainText('更新')
  await expect(field(page,'资料标题')).toHaveValue('我的修正')
  await expect(button(page,'保存修改')).toBeDisabled()
  await button(page,'读取最新资料').click()
  await expect(dialog(page)).toContainText('另一窗口的标题')
  await expect(dialog(page)).toContainText('陈老师')
  await button(page,'保留我的修改').click()
  control.reject=false
  await button(page,'保存修改').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(writes.map(w=>w.data)).toEqual([{base_revision:0,title:'我的修正'},{base_revision:3,title:'我的修正'}])
  await expect(page.getByRole('listitem').first()).toContainText('陈老师')
})

test('批量改科目只操作当前明确选择，变更筛选清除旧选择，失败重读核对后整批重试',async({page})=>{
  const {writes,materials,control}=await setup(page)
  await page.goto('/materials')
  await button(page,'批量改科目').click({timeout:1800})
  await page.getByRole('checkbox',{name:'选择 计算课',exact:true}).check()
  await page.getByLabel('筛选科目').selectOption('未分类')
  await expect(page.getByText('已选 0 份',{exact:true})).toBeVisible()
  await page.getByRole('checkbox',{name:'全选当前结果'}).check()
  await button(page,'更改科目').click()
  await expect(dialog(page)).not.toContainText('计算课')
  await field(page,'科目').fill('言语理解与表达')
  control.reject=true
  Object.assign(materials[0],{metadata_revision:1,title:'变更后'})
  await button(page,'保存修改').click()
  await expect(button(page,'保存修改')).toBeDisabled()
  await button(page,'读取最新资料').click()
  await expect(dialog(page)).toContainText('变更后')
  await button(page,'保留我的修改').click()
  control.reject=false
  await button(page,'保存修改').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(writes).toEqual([0,1].map(base_revision=>({path:base,data:{module:'言语理解与表达',
    items:[{id:'book',base_revision},{id:'third',base_revision:0}]}})))
  expect(materials[1].module).toBe('数量关系')
  await expect(page.getByText('没有匹配的资料')).toBeVisible()
})

test('阅读器跨窗口冲突保留专注、页码和缩放，采用新版不重开原件',async({page})=>{
  const {control,materials,writes}=await setup(page)
  const opens:string[]=[]
  page.on('request',req=>{
    if (new URL(req.url()).pathname===base+'/book' && req.method()==='GET') opens.push(req.url())
  })
  await page.goto('/materials/book')
  await button(page,'专注模式').click()
  await button(page,'下一页').click()
  await button(page,'放大').click()
  await button(page,'编辑资料').click()
  await field(page,'科目').fill('资料分析')
  control.reject=true
  Object.assign(materials[0],{title:'已更名的原件',metadata_revision:2})
  await button(page,'保存修改').click()
  await button(page,'读取最新资料').click()
  await button(page,'采用新版信息').click()
  await expect(field(page,'资料标题')).toHaveValue('已更名的原件')
  await button(page,'关闭').click()
  await expect(page.getByRole('heading',{level:1})).toHaveText('已更名的原件',{timeout:1600})
  await expect(button(page,'退出专注')).toBeVisible()
  await expect(button(page,'还原缩放')).toHaveText('120%')
  await expect(page.getByLabel('页码',{exact:true})).toHaveValue('3')
  expect(opens).toHaveLength(1)
  expect(writes).toHaveLength(1)
})

test('超长历史标题可单独改科目，清空归入未分类，编辑和核对不改变资料打开顺序',async({page})=>{
  const {materials,writes}=await setup(page)
  materials[1].title='原讲义'.repeat(2500)
  await page.setViewportSize({width:320,height:720})
  let opened=0
  page.on('request',req=>{
    if(req.method()==='GET' && new URL(req.url()).pathname.startsWith(base+'/')) opened++
  })
  await page.goto('/materials')
  await page.getByRole('button',{name:/编辑资料 原讲义/}).click()
  await field(page,'科目').clear()
  await button(page,'保存修改').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.getByRole('listitem').first()).toContainText('旧版讲义')
  await expect(page.getByRole('listitem').nth(1)).toContainText('未分类')
  expect(writes).toEqual([{path:base+'/other',data:{base_revision:5,module:''}}])
  expect(opened).toBe(0)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
})

test('旧转写结果晚到只更新字幕，不能回退资料标题和科目',async({page})=>{
  await mockApi(page)
  const original={...pdf,kind:'audio',position:1,duration_seconds:200,segment_count:0,transcript_status:'empty',metadata_revision:0}
  let release!:()=>void
  const paused=new Promise<void>(resolve=>{release=resolve})
  let reading=false
  let updated={...original}
  await page.route('**/api/materials/book/file',r=>r.abort())
  await page.route('**/api/materials/book',r=>{
    if (r.request().method()==='GET') return r.fulfill({json:{material:updated,segments:[],bookmarks:[]}})
    updated={...original,title:'更正后的音频',module:'新科目',metadata_revision:1}
    return r.fulfill({json:updated})
  })
  await page.route('**/api/materials/book/transcribe',async r=>{
    reading=true
    await paused
    return r.fulfill({json:{...original,transcript_status:'failed',error:'未能转写'}})
  })
  await page.goto('/materials/book')
  await button(page,'本地转写').click()
  await expect.poll(()=>reading).toBeTruthy()
  await button(page,'编辑资料').click()
  await field(page,'资料标题').fill('更正后的音频')
  await field(page,'科目').fill('新科目')
  await button(page,'保存修改').click()
  await expect(dialog(page)).toHaveCount(0)
  release()
  await expect(button(page,'重试转写')).toBeVisible()
  await expect(page.getByRole('heading',{level:1})).toHaveText('更正后的音频')
  await expect(page.locator('.reader-meta')).toContainText('新科目')
})
