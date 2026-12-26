import { test, expect, type Page } from '@playwright/test'
import { mockApi } from './fixtures'
import type { components } from '../src/api/schema'

type Types = components['schemas']
const url = '/materials/guide'
const base = '/api'+url+'/questions'
const info = {id:'guide',title:'计算讲义',kind:'pdf',module:'资料分析',filename:'示例.pdf',url:'/api'+url+'/file',
  position:2,segment_count:6,transcript_status:'ready',metadata_revision:0,tags:[]}
const status = {provider:'百炼',model:'qwen3.7-plus',available:false,configured:false,local_engine:'文字层',
  notice:'未配置密钥',usage:{calls:2,input_tokens:100,output_tokens:20,cost_cny:0.021,limit_cny:3}}
const question = {id:'bank-2',paper:'模拟卷乙',number:5,stem:'原题题干',qid:'sample-5',question_type:'single'}
const candidate = (stem:string):Types['Candidate']=>({stem,options:[{id:'A',text:'甲'},{id:'C',text:'丙'}],
  source_label:'模拟卷乙',source_number:'5',evidence:'[模拟卷乙 第5题] 先核对单位',warnings:['分式需核对'],needs_figure:true})
const btn = (p:Page,name:string)=>p.getByRole('button',{name,exact:true})
const desk = (p:Page)=>p.getByRole('dialog',{name:'提取例题',exact:true})
const field = (p:Page,name:string)=>desk(p).getByLabel(name,{exact:true})
const extract = (p:Page)=>btn(p,'本机提取').click()
const signed = (p:Page)=>p.getByRole('dialog',{name:'确认云端提取'})
const rows = (p:Page)=>desk(p).getByRole('region',{name:'逐页结果'})

async function setup(page:Page,cloud=false) {
  const api=await mockApi(page)
  const writes: {path:string,body:any}[]=[]
  const calls:Types['ExtractionInput'][]=[]
  const saved:Types['SavedQuestion'][]=[]
  const positions:number[]=[]
  const fail=new Set<number>()
  const flags={wrongPage:false,stale:false,configured:cloud,duplicate:false,offline:false}
  const bank = {...question,sources:[] as Types['QuestionSource'][]}
  await page.route('**/api/bank/questions',r=>r.fulfill({json:{questions:[bank]}}))
  await page.route('**/api/ai/status',r=>r.fulfill({json:flags.configured?{...status,available:true,configured:true,notice:''}:status}))
  await page.route('**/api/materials/guide',r=>r.fulfill({json:{material:info,segments:[],bookmarks:[]}}))
  await page.route('**/api/materials/guide/file',r=>r.fulfill({status:404}))
  await page.route('**/api/materials/guide/position',r=>{
    positions.push(r.request().postDataJSON().position)
    return r.fulfill({status:204})
  })
  await page.route(u=>u.pathname.startsWith(base),r=>{
    const req=r.request()
    const path=new URL(req.url()).pathname.slice(base.length)
    if(req.method()==='GET') return r.fulfill({json:{items:saved}})
    const body=req.postDataJSON()
    if(path==='/extract'){
      calls.push(body)
      if(fail.has(body.page)) return r.abort()
      const stem='第'+body.page+'页 · '+(body.mode==='cloud'?'云端':'本机')
      const candidates=body.page===1?[]:body.page===2?[candidate(stem),candidate('第二小题')]:[candidate(stem)]
      return r.fulfill({json:{page:flags.wrongPage?body.page+1:body.page,engine:body.mode==='cloud'?'百炼':'本机文本',
        notice:body.page===1?'本页只有讲解':'',candidates}})
    }
    writes.push({path,body})
    if(flags.offline) return r.abort()
    if(flags.stale) return r.fulfill({status:409,json:{message:'另一窗口已修改，请重新核对。',code:'stale_source'}})
    if (!path) {
      expect(req.method()).toBe('POST')
      if(flags.duplicate) return r.fulfill({json:{existing:true,item:saved[0]}})
      const item={id:'saved-'+(saved.length+1),material_id:info.id,material_title:info.title,revision:1,...body}
      saved.push(item)
      return r.fulfill({json:{existing:false,item}})
    }
    expect(req.method()).toBe('PATCH')
    const item=saved.find(s=>s.id===path.slice(1))!
    expect(item.revision).toBe(body.base_revision)
    item.revision++
    Object.assign(item,{candidate:body.candidate,question_id:body.question_id})
    return r.fulfill({json:item})
  })
  await page.goto(url)
  return {api,flags,calls,saved,writes,fail,positions,bank}
}

async function open(page:Page) {
  await btn(page,'提取例题').click({timeout:2200})
  await expect(desk(page)).toBeVisible()
}

test('未配置时当前页本机提题，空选项不移位，先核对后确认，阅读进度不变',async({page})=>{
  const {calls,writes,saved,positions}=await setup(page)
  await open(page)
  await expect(field(page,'提取页码')).toHaveValue('2')
  await expect(btn(page,'云端提取')).toBeDisabled()
  expect(calls).toHaveLength(0)
  await extract(page)
  await expect(field(page,'题干')).toHaveValue('第2页 · 本机')
  expect(calls[0]).toEqual({page:2,mode:'local',consent:false,request_id:expect.stringMatching(/^[a-f0-9-]{36}$/)})
  await expect(desk(page)).toContainText('分式需核对')
  await expect(field(page,'选项 B')).toHaveValue('')
  await expect(field(page,'选项 C')).toHaveValue('丙')
  await expect(field(page,'原文依据')).toHaveValue('[模拟卷乙 第5题] 先核对单位')
  await expect(field(page,'需要对照图表')).toBeChecked()
  await expect(desk(page).getByRole('link',{name:'查看原页'})).toHaveAttribute('href',info.url+'#page=2')
  await field(page,'题干').fill('已核对题干')
  await field(page,'选项 B').fill('乙')
  await field(page,'印刷题号').fill('12')
  expect(writes).toHaveLength(0)
  await btn(page,'确认收录').click()
  await expect.poll(()=>saved.length).toBe(1)
  expect(writes[0].body).toEqual({page:2,question_id:null,candidate:{...candidate('已核对题干'),source_number:'12',
    options:[{id:'A',text:'甲'},{id:'B',text:'乙'},{id:'C',text:'丙'}]}})
  await expect(desk(page)).toContainText('待关联')
  await btn(page,'关闭提题').click()
  await expect(page.getByLabel('页码',{exact:true})).toHaveValue('2')
  expect(positions).toEqual([])
})

test('范围去重逐页处理，失败单页重试使用同一编号，理论页和错页不产生错绑',async({page})=>{
  const {calls,fail,flags,positions}=await setup(page)
  await open(page)
  const pages=field(page,'提取页码')
  for(const value of ['0','3-2','1,7','3.2','1-99999999','2,x']) {
    await pages.fill(value)
    await expect(btn(page,'本机提取')).toBeDisabled()
  }
  fail.add(3)
  await pages.fill('1，2-4, 2')
  await extract(page)
  await expect(rows(page)).toContainText('本页只有讲解')
  await expect(rows(page)).toContainText('已完成 4 / 4')
  expect(calls.map(c=>c.page)).toEqual([1,2,3,4])
  fail.clear()
  await btn(page,'重试第 3 页').click()
  await expect.poll(()=>calls.length).toBe(5)
  expect(calls.at(-1)).toEqual(calls[2])
  await expect(btn(page,'重试第 3 页')).toHaveCount(0)
  flags.wrongPage=true
  await pages.fill('6')
  await extract(page)
  await expect(rows(page)).toContainText('页码不符')
  await expect(desk(page)).not.toContainText('第6页 · 本机')
  expect(positions).toEqual([])
})

test('多页多题切换及刷新均保留逐题修改，原页跟随，收录不串题',async({page})=>{
  const {writes,positions}=await setup(page)
  await open(page)
  await field(page,'提取页码').fill('2-3')
  await extract(page)
  await expect(rows(page)).toContainText('已完成 2 / 2')
  await field(page,'题干').fill('我改过的第一题')
  await desk(page).getByRole('button',{name:/第二小题/}).click()
  await field(page,'题干').fill('我改过的第二题')
  await desk(page).getByRole('button',{name:/第3页 · 本机/}).click()
  await expect(desk(page).getByRole('link',{name:'查看原页'})).toHaveAttribute('href',info.url+'#page=3')
  await field(page,'题源卷别').fill('手工核对的卷名')
  await page.reload()
  await open(page)
  for (const value of ['我改过的第一题','我改过的第二题','第3页 · 本机']) {
    await desk(page).getByRole('button',{name:new RegExp(value)}).click()
    await expect(field(page,'题干')).toHaveValue(value)
  }
  await expect(field(page,'题源卷别')).toHaveValue('手工核对的卷名')
  await btn(page,'确认收录').click()
  await expect.poll(()=>writes.length).toBe(1)
  expect(writes[0].body.page).toBe(3)
  expect(writes[0].body.candidate.source_label).toBe('手工核对的卷名')
  await btn(page,'关闭提题').click()
  expect(positions).toEqual([])
})

test('云端仅发送明确确认的一批，取消无请求，失败重试再次授权，保留本机草稿',async({page})=>{
  const {calls,fail}=await setup(page,true)
  await open(page)
  await extract(page)
  await field(page,'题干').fill('本机原稿需保留')
  await field(page,'提取页码').fill('3,5-6')
  await btn(page,'云端提取').click()
  for(const part of ['qwen3.7-plus','单页图像','识别文字','费用','3、5、6','0.021']) await expect(signed(page)).toContainText(part)
  await expect(btn(page,'确认发送')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(signed(page)).toHaveCount(0)
  expect(calls).toHaveLength(1)
  await btn(page,'云端提取').click()
  await signed(page).getByRole('checkbox').check()
  fail.add(5)
  await btn(page,'确认发送').click()
  await expect(rows(page)).toContainText('已完成 3 / 3')
  expect(calls.slice(1).map(c=>c.page)).toEqual([3,5,6])
  for(const call of calls.slice(1)) expect(call).toEqual({page:expect.any(Number),mode:'cloud',consent:true,request_id:expect.any(String)})
  await btn(page,'重试第 5 页').click()
  await expect(signed(page).getByRole('checkbox')).not.toBeChecked()
  expect(calls).toHaveLength(4)
  fail.clear()
  await signed(page).getByRole('checkbox').check()
  await btn(page,'确认发送').click()
  await expect.poll(()=>calls.length).toBe(5)
  expect(calls.at(-1)).toEqual(calls[2])
  await desk(page).getByRole('button',{name:/本机原稿需保留/}).click()
  await expect(field(page,'题干')).toHaveValue('本机原稿需保留')
})

test('手动收录后可关联既有题，409 不覆盖别人的修改，允许解除关联',async({page})=>{
  const {flags,writes,saved,calls}=await setup(page)
  await open(page)
  await btn(page,'手动录题').click()
  await field(page,'题干').fill('核对统计图')
  await field(page,'原文依据').fill('图表旁的题干')
  await btn(page,'确认收录').click()
  await expect.poll(()=>saved.length).toBe(1)
  await page.reload()
  await open(page)
  await desk(page).getByRole('button',{name:/核对统计图/}).click()
  await btn(page,'关联题库').click()
  await field(page,'查找题库题目').fill('模拟卷乙')
  await desk(page).getByRole('button',{name:/模拟卷乙.*第 5 题/}).click()
  await btn(page,'保存修改').click()
  await expect.poll(()=>saved[0].question_id).toBe(question.id)
  await field(page,'题干').fill('未提交的手稿')
  saved[0].revision++
  saved[0].candidate.source_number='18'
  flags.stale=true
  await btn(page,'保存修改').click()
  await expect(desk(page)).toContainText('另一窗口已修改')
  await expect(field(page,'题干')).toHaveValue('未提交的手稿')
  await expect(btn(page,'保存修改')).toBeDisabled()
  await btn(page,'读取最新版').click()
  await btn(page,'保留我的修改').click()
  await expect(field(page,'印刷题号')).toHaveValue('18')
  flags.stale=false
  await btn(page,'解除关联').click()
  await btn(page,'保存修改').click()
  await expect.poll(()=>saved[0].question_id).toBeNull()
  expect(writes.at(-1)?.body).toMatchObject({base_revision:3,question_id:null,candidate:{stem:'未提交的手稿',source_number:'18'}})
  expect(calls).toEqual([])
})

test('题库同题各处引用按讲义和物理页回跳，独立于选题操作',async({page})=>{
  const {bank}=await setup(page)
  bank.sources=[{id:'a',material_id:'guide',material_title:'计算讲义',page:2},{id:'b',material_id:'guide',material_title:'计算讲义',page:4},
    {id:'c',material_id:'book',material_title:'复习册',page:1}]
  await page.goto('/bank?question=bank-2')
  for(const src of bank.sources) await expect(page.getByRole('link',{name:src.material_title+' · 第 '+src.page+' 页'}))
    .toHaveAttribute('href','/materials/'+src.material_id+'?position='+src.page)
  await expect(page.getByRole('checkbox',{name:/sample-5/})).not.toBeChecked()
  await page.getByRole('link',{name:'计算讲义 · 第 4 页'}).click()
  await expect(page.getByLabel('页码',{exact:true})).toHaveValue('4')
})

test('先核对再写入，同页重复不重复收录，不同出处信息保留本人手稿',async({page})=>{
  const {flags,saved,writes}=await setup(page)
  await open(page)
  await extract(page)
  await expect(field(page,'题干')).toHaveValue('第2页 · 本机')
  flags.offline=true
  await btn(page,'确认收录').click()
  await expect(desk(page)).toContainText('手稿已保留')
  await btn(page,'关闭提题').click()
  await open(page)
  await expect(field(page,'题干')).toHaveValue('第2页 · 本机')
  flags.offline=false
  await btn(page,'确认收录').click()
  await expect(desk(page)).toContainText('已确认 · 1')
  expect(writes[0].body).toEqual(writes[1].body)
  flags.duplicate=true
  await extract(page)
  await desk(page).getByRole('button',{name:/待核对.*第2页 · 本机/}).click()
  await btn(page,'确认收录').click()
  await expect(desk(page)).toContainText('未重复保存')
  await expect(desk(page)).toContainText('若同页两题依赖的图或材料不同，请在新题题干补充可辨认的材料条件后重新收录')
  await expect(btn(page,'确认收录')).toBeVisible()
  await extract(page)
  await desk(page).getByRole('button',{name:/待核对.*第2页 · 本机/}).click()
  await field(page,'印刷题号').fill('9')
  await btn(page,'确认收录').click()
  await expect(desk(page)).toContainText('原收录信息未更改')
  await expect(field(page,'印刷题号')).toHaveValue('9')
  expect(saved).toHaveLength(1)
  expect(saved[0].candidate.source_number).toBe('5')
})

test('手机选中当前页再追加其他页，云端确认时配置已变化不得发送',async({page})=>{
  const {flags,calls}=await setup(page,true)
  await page.setViewportSize({width:320,height:680})
  await open(page)
  await btn(page,'选中第 2 页').click()
  await btn(page,'下一对照页').click()
  await btn(page,'追加第 3 页').click()
  await expect(field(page,'提取页码')).toHaveValue('2-3')
  await btn(page,'云端提取').click()
  await expect(signed(page)).toContainText('2、3')
  flags.configured=false
  await signed(page).getByRole('checkbox').check()
  await btn(page,'确认发送').click()
  await expect(desk(page)).toContainText('云端配置已变化')
  expect(calls).toHaveLength(0)
  await expect(btn(page,'云端提取')).toBeDisabled()
  await extract(page)
  await expect(rows(page)).toContainText('已完成 2 / 2')
  await desk(page).getByRole('button',{name:/第二小题/}).click()
  await field(page,'题干').fill('很长的题干'.repeat(45))
  await btn(page,'关联题库').click()
  await expect(field(page,'查找题库题目')).toBeVisible()
  expect(calls.map(c=>c.consent)).toEqual([false,false])
  expect(await desk(page).evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
})

test('云端断开后重开要再次授权且复用未确认请求，切回本机不沿用任何同意',async({page})=>{
  const {calls,fail}=await setup(page,true)
  fail.add(2)
  await open(page)
  await btn(page,'云端提取').click()
  await signed(page).getByRole('checkbox').check()
  await btn(page,'确认发送').click()
  await expect(btn(page,'重试第 2 页')).toBeEnabled()
  await page.reload()
  await open(page)
  expect(calls).toHaveLength(1)
  await btn(page,'云端提取').click()
  await expect(signed(page).getByRole('checkbox')).not.toBeChecked()
  await signed(page).getByRole('checkbox').check()
  fail.clear()
  await btn(page,'确认发送').click()
  await expect(rows(page)).toContainText('已完成 1 / 1')
  expect(calls[1]).toEqual(calls[0])
  await extract(page)
  await expect.poll(()=>calls.length).toBe(3)
  expect(calls[2]).toMatchObject({mode:'local',consent:false,page:2})
  expect(calls[2].request_id).not.toBe(calls[0].request_id)
})

test('同页第二题编辑后顺序稳定，对照页码未改变时 Tab 或回车均保留该题',async({page})=>{
  const {writes}=await setup(page)
  await open(page)
  await extract(page)
  await desk(page).getByRole('button',{name:/第二小题/}).click()
  await field(page,'题干').fill('第二题核对稿')
  const select=field(page,'对照页码')
  for(const key of ['Tab','Enter']) {
    await select.focus()
    await select.press(key)
    await expect(field(page,'题干')).toHaveValue('第二题核对稿',{timeout:1100})
  }
  await btn(page,'第 2 页').click()
  await expect(field(page,'题干')).toHaveValue('第二题核对稿')
  await desk(page).getByRole('button',{name:/第2页 · 本机/}).click()
  await field(page,'题干').fill('第一题核对稿')
  await expect(desk(page).getByRole('button',{name:/待核对.*核对稿/}).first()).toContainText('第一题核对稿')
  await desk(page).getByRole('button',{name:/第二题核对稿/}).click()
  await btn(page,'下一对照页').click()
  await btn(page,'上一对照页').click()
  await expect(field(page,'题干')).toHaveValue('第二题核对稿')
  await btn(page,'确认收录').click()
  await expect.poll(()=>writes[0]?.body.candidate.stem).toBe('第二题核对稿')
})

test('题库已选状态跨标签刷新讲义出处，更名或解除均同步',async({page,context})=>{
  const {bank}=await setup(page)
  await page.goto('/bank')
  const checked=page.getByRole('checkbox',{name:/sample-5/})
  await checked.check()
  const other=await context.newPage()
  await setup(other)
  await open(other)
  await btn(other,'手动录题').click()
  await field(other,'题干').fill('本课补充练习')
  await btn(other,'关联题库').click()
  await desk(other).getByRole('button',{name:/模拟卷乙.*第 5 题/}).click()
  const source={id:'saved-1',material_id:info.id,material_title:info.title,page:2}
  bank.sources=[source]
  await btn(other,'确认收录').click()
  await expect(page.getByRole('link',{name:'计算讲义 · 第 2 页'})).toBeVisible({timeout:1500})
  source.material_title='课程勘误版'
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await expect(page.getByRole('link',{name:'课程勘误版 · 第 2 页'})).toBeVisible()
  await expect(checked).toBeChecked()
  await btn(other,'解除关联').click()
  bank.sources=[]
  await btn(other,'保存修改').click()
  await expect(page.getByText('讲义出处')).toHaveCount(0)
  await expect(checked).toBeChecked()
  await other.close()
})

test('同页已收录例题修改不改变原有次序，关闭重开仍定位该题，原页、清单和核对键盘可达',async({page})=>{
  const {saved}=await setup(page)
  for(const id of ['第一道','第二道']) saved.push({id,revision:1,page:2,candidate:candidate(id),
    material_id:info.id,material_title:info.title,question_id:null})
  await page.setViewportSize({width:320,height:600})
  await open(page)
  await desk(page).getByRole('button',{name:/第二道/}).click()
  await field(page,'题干').fill('第二道待核对')
  await expect(desk(page).getByRole('button',{name:/第 2 页.*第.道/}).first()).toContainText('第一道',{timeout:1200})
  await btn(page,'关闭提题').click()
  await expect(btn(page,'提取例题')).toBeFocused()
  await open(page)
  await expect(field(page,'题干')).toHaveValue('第二道待核对')
  await btn(page,'前往原页').press('Enter')
  await expect(field(page,'对照页码')).toBeInViewport()
  await btn(page,'前往核对').press('Enter')
  await expect(desk(page).getByRole('heading',{name:/核对例题/})).toBeInViewport()
  await btn(page,'前往清单').press('Enter')
  await expect(desk(page).getByRole('heading',{name:'例题清单'})).toBeInViewport()
})
