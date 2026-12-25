import { expect,test,type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { mockApi } from './fixtures'
import type { components } from '../src/api/schema'

type Sheet=components['schemas']['Sheet']
const path='/learning?view=scratch'
const base='/api/scratch'
const day='2026-12-25'
const old='2026-12-08'
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
const file=(name:string)=>({name,mimeType:'image/png',buffer:png})
const sheet=(id:string,topic='增长率'):Sheet=>({
  id,topic,day,module:'资料分析',tags:['复习'],note:'',next_step:'',ocr_text:'',corrected_text:'',
  created_at:day+'T09:00:00Z',updated_at:day+'T09:00:00Z',reviewed:false,revision:1,
  image_url:base+'/'+id+'/image',thumbnail_url:base+'/'+id+'/thumbnail',
  ocr_status:'pending',ocr_notice:'',question_id:null,concept_id:null,
})
const btn=(page:Page,name:string)=>page.getByRole('button',{name,exact:true})
const dialog=(page:Page)=>page.getByRole('dialog',{name:'演草纸复盘'})
const field=(page:Page,name:string)=>dialog(page).getByLabel(name,{exact:true})
const list=(page:Page)=>page.getByRole('region',{name:'演草纸列表'})
const open=(page:Page)=>list(page).getByRole('button').first().click()
async function setup(page:Page,items:Sheet[]=[]) {
  await page.clock.setFixedTime(new Date('2026-12-25T10:00:00Z'))
  const api=await mockApi(page)
  const uploads:any[]=[],patches:any[]=[],extracts:any[]=[],transfers:any[]=[],deleted:string[]=[],queries:URLSearchParams[]=[]
  const flags={failOnce:false,duplicate:false,conflict:false,failOCR:false,delay:false,noLan:false}
  let resume!:()=>void
  const wait=new Promise<void>(r=>{resume=r})
  await page.route('**/api/learning',r=>r.fulfill({json:{today:day,concepts:[]}}))
  await page.route(u=>u.pathname.startsWith(base),async r=>{
    const req=r.request(),url=new URL(req.url())
    const [,id,action]=url.pathname.slice(base.length).split('/')
    const body=req.postData()?req.postDataJSON():null
    const json=(data:unknown,status=200)=>r.fulfill({json:data,status})
    if(action==='image'||action==='thumbnail'||id==='qr')return r.fulfill({contentType:'image/png',body:png})
    if(id==='transfer'){
      if(req.method()==='DELETE'){deleted.push(action);return r.fulfill({status:204})}
      transfers.push(body)
      if(flags.noLan)return json({code:'lan',message:'未连接局域网'},503)
      return json({id:'session-'+transfers.length,qr_url:base+'/qr',url:'http://127.0.0.1/upload/not-exported',
        expires_at:'2026-12-25T10:05:00Z'})
    }
    if(!id && req.method()==='POST'){
      uploads.push(body)
      if(flags.failOnce && uploads.length===2)return r.abort()
      if(flags.duplicate)return json({item:items[0],existing:true})
      const {data_base64,...fields}=body
      const item={...sheet(body.id),...fields}
      items.push(item)
      return json({item,existing:false})
    }
    if(!id || id==='export'){
      const p=url.searchParams
      queries.push(p)
      const rows=items.filter(i=>(!p.get('start')||p.get('start')!<=i.day)&&(!p.get('end')||p.get('end')!>=i.day)&&
        (!p.get('topic')||p.get('topic')===i.topic)&&(!p.get('module')||p.get('module')===i.module)&&
        (!p.has('reviewed')||String(i.reviewed)===p.get('reviewed')) && JSON.stringify(i).includes(p.get('q')??''))
      if(id==='export') return json({schema_version:1,total:rows.length,items:rows})
      const offset=Number(p.get('offset')||0),limit=Number(p.get('limit')||30)
      return json({items:rows.slice(offset,offset+limit),total:rows.length,reviewed_count:rows.filter(i=>i.reviewed).length,
        topics:[...new Set(items.map(i=>i.topic).filter(Boolean))],modules:['资料分析']})
    }
    const item=items.find(i=>i.id===id)
    if(!item)return json({code:'missing',message:'找不到这张演草纸'},404)
    if(req.method()==='GET')return json(item)
    if(action==='extract'){
      extracts.push({id,...body})
      if(flags.delay)await wait
      if(body.base_revision!==item.revision)return json({code:'stale',message:'纸张版本已变化'},409)
      item.revision++
      if(flags.failOCR&&id==='a')Object.assign(item,{ocr_status:'failed',ocr_notice:'本机识别暂不可用'})
      else Object.assign(item,{ocr_status:'ready',ocr_text:'识别原稿 '+id,ocr_notice:''})
      return json(item)
    }
    expect(req.method()).toBe('PATCH')
    patches.push(body)
    if(flags.conflict||body.base_revision!==item.revision)return json({code:'stale',message:'纸张版本已变化'},409)
    const {base_revision,...fields}=body
    Object.assign(item,fields,{revision:item.revision+1})
    return json(item)
  })
  return {api,items,uploads,patches,flags,extracts,resume,transfers,deleted,queries}
}

test('从学习中心选择多张，默认今天可留空，逐张反馈、失败沿用原编号，同日已有不覆写',async({page})=>{
  const {uploads,flags,items,extracts}=await setup(page)
  flags.failOnce=true
  await page.goto('/learning')
  await page.getByRole('link',{name:'演草纸',exact:true}).click({timeout:2100})
  await expect(page.getByLabel('学习日期',{exact:true})).toHaveValue(day)
  const choose=page.locator('input[type=file]')
  await choose.setInputFiles([file('第一张.png'),file('第二张.png'),file('第三张.png')])
  await btn(page,'确认收录').click()
  await expect(btn(page,'重试第 2 张')).toBeEnabled()
  expect(uploads).toHaveLength(3)
  expect(uploads[0]).toEqual({id:expect.stringMatching(/^[0-9a-f-]{36}$/),day,topic:'',module:'',tags:[],data_base64:png.toString('base64')})
  await btn(page,'重试第 2 张').click()
  await expect.poll(()=>uploads.length).toBe(4)
  expect(uploads[3]).toEqual(uploads[1])
  expect(extracts).toEqual([])
  await expect(list(page).getByRole('button')).toHaveCount(3)
  await btn(page,'完成收录').click()
  flags.duplicate=true
  items[0].note='原复盘'
  await choose.setInputFiles(file('已收录.png'))
  await btn(page,'确认收录').click()
  await expect(page.getByText('已有',{exact:true})).toBeVisible()
  expect(items).toHaveLength(3)
  expect(items[0].note).toBe('原复盘')
})

test('手机宽度拖入并补录，标签去重，连续提取会跳过重复纸张，不自动标复盘',async({page})=>{
  const {uploads,extracts,items}=await setup(page)
  await page.setViewportSize({width:320,height:640})
  await page.goto(path)
  await page.getByLabel('学习日期',{exact:true}).fill(old)
  await page.getByLabel('主题',{exact:true}).fill('比较基准')
  await page.getByText('科目和标签',{exact:true}).click()
  await page.getByLabel('科目',{exact:true}).fill('资料分析')
  await page.getByLabel('标签',{exact:true}).fill('比率，单位、比率')
  await page.locator('.scratch').evaluate((el,bytes)=>{
    const data=new DataTransfer()
    for(const name of ['长文件名'.repeat(30)+'.png','计算.png'])data.items.add(new File([new Uint8Array(bytes)],name,{type:'image/png'}))
    el.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}))
  },[...png])
  await btn(page,'确认收录').click()
  await btn(page,'连续提取本批').click()
  await expect.poll(()=>extracts.length).toBe(2)
  expect(uploads[0]).toMatchObject({day:old,topic:'比较基准',module:'资料分析',tags:['比率','单位']})
  expect(extracts).toEqual(items.map(i=>({id:i.id,base_revision:1})))
  expect(items.every(i=>!i.reviewed)).toBe(true)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
})

test('直达旧纸张，识别中写下手稿不丢，人工校对和复盘分开保存可刷新',async({page})=>{
  const item={...sheet('a'),day:old}
  const {patches,flags,resume}=await setup(page,[item])
  flags.delay=true
  await page.goto(path+'&sheet=a')
  await expect(dialog(page).getByRole('link',{name:'打开原图'})).toHaveAttribute('href',item.image_url)
  await btn(page,'本机提取').click()
  await field(page,'卡点').fill('漏看分母')
  await field(page,'校对文字').fill('我写了两行')
  resume()
  await expect(dialog(page)).toContainText('识别原稿 a')
  await expect(field(page,'校对文字')).toHaveValue('我写了两行')
  await field(page,'下一步').fill('先写单位')
  await field(page,'已复盘').check()
  await btn(page,'保存修改').click()
  await expect.poll(()=>patches.length).toBe(1)
  expect(patches[0]).toEqual({base_revision:2,note:'漏看分母',next_step:'先写单位',corrected_text:'我写了两行',reviewed:true})
  await page.reload()
  await expect(field(page,'卡点')).toHaveValue('漏看分母')
  await expect(field(page,'已复盘')).toBeChecked()
  await expect(dialog(page)).toContainText('识别原稿 a')
})

test('409 保留草稿，刷新后核对新版，仅重放本人变动字段，日期主题可更正',async({page})=>{
  const item=sheet('a')
  const {flags,patches}=await setup(page,[item])
  await page.goto(path+'&sheet=a')
  await field(page,'卡点').fill('自己的修改')
  item.next_step='另一窗口新写的'
  item.revision++
  flags.conflict=true
  await btn(page,'保存修改').click()
  await expect(dialog(page).getByRole('alert')).toContainText('版本')
  await expect(field(page,'卡点')).toHaveValue('自己的修改')
  await page.reload()
  await expect(field(page,'卡点')).toHaveValue('自己的修改')
  await expect(btn(page,'保存修改')).toBeDisabled()
  await btn(page,'保留我的修改').click()
  await expect(field(page,'下一步')).toHaveValue('另一窗口新写的')
  await field(page,'学习日期').fill(old)
  await field(page,'主题').fill('补录纠正')
  flags.conflict=false
  await btn(page,'保存修改').click()
  await expect.poll(()=>patches.length).toBe(2)
  expect(patches[1]).toEqual({base_revision:2,day:old,topic:'补录纠正',note:'自己的修改'})
})

test('题目概念均为可选，保存才出现已关联链接，安排明日复习按本机明天，解除显式传 null',async({page})=>{
  const {patches,api}=await setup(page,[{...sheet('a'),day:old}])
  await page.route('**/api/learning',r=>r.fulfill({json:{today:day,concepts:[{id:'c',module:'资料分析',concept:'基期量'}]}}))
  await page.route('**/api/bank/questions',r=>r.fulfill({json:{questions:[{id:'q',number:12,qid:'q12',paper:'模拟卷',stem:'两期比率'}]}}))
  await page.goto(path+'&sheet=a')
  await btn(page,'关联题目').click()
  await field(page,'查找题目').fill('比率')
  await btn(page,'模拟卷 · 第 12 题 两期比率').click()
  await btn(page,'关联概念').click()
  await btn(page,'资料分析 · 基期量').click()
  await expect(page.getByRole('link',{name:'安排明日复习'})).toHaveCount(0)
  await btn(page,'保存修改').click()
  await expect(dialog(page).getByRole('link',{name:'安排明日复习'})).toHaveAttribute('href','/plan?day=2026-12-26&concept=c')
  await expect(dialog(page).getByRole('link',{name:'查看题目'})).toHaveAttribute('href','/bank?question=q')
  await expect(dialog(page).getByRole('link',{name:'查看概念'})).toHaveAttribute('href','/learning?concept=c')
  await btn(page,'解除题目').click()
  await btn(page,'解除概念').click()
  await btn(page,'保存修改').click()
  await expect.poll(()=>patches.length).toBe(2)
  expect(patches[1]).toEqual({base_revision:2,question_id:null,concept_id:null})
  expect(api.unexpected).toEqual([])
})

test('筛选与统计不受分页影响，导出全部命中且不带分页参数',async({page})=>{
  const items=Array.from({length:38},(_,i)=>({...sheet(String(i)),reviewed:i>=33}))
  const {queries}=await setup(page,items)
  await page.goto(path)
  await expect(list(page)).toContainText('共 38 张')
  await expect(list(page)).toContainText('已复盘 5 张')
  await page.getByLabel('筛选主题').selectOption('增长率')
  await page.getByLabel('筛选科目').selectOption('资料分析')
  await page.getByLabel('复盘状态').selectOption('false')
  await page.getByLabel('关键词').fill('增长')
  await expect.poll(()=>queries.at(-1)?.get('q')).toBe('增长')
  await btn(page,'下一页').click()
  await expect(list(page).getByRole('button')).toHaveCount(3)
  const dl=page.waitForEvent('download')
  await btn(page,'导出 JSON').click()
  const data=JSON.parse(await readFile(await (await dl).path(),'utf8'))
  expect(data.total).toBe(33)
  expect(data.items).toHaveLength(33)
  expect(data.schema_version).toBe(1)
  expect(Object.fromEntries(queries.at(-1)!)).toEqual({start:day,end:day,module:'资料分析',topic:'增长率',q:'增长',reviewed:'false'})
})

test('扫码按选择日期开启，轮询收到的照片不覆盖复盘修改，替换后按会话编号关闭',async({page})=>{
  const {items,transfers,deleted}=await setup(page,[sheet('a')])
  await page.goto(path)
  await btn(page,'扫码传图').click()
  await expect(page.getByRole('img',{name:'演草纸传图二维码'})).toBeVisible()
  expect(transfers[0]).toEqual({day,topic:'',module:'',tags:[]})
  await open(page)
  await field(page,'卡点').fill('正在编辑')
  items.push(sheet('b','新收到的纸'))
  await expect(list(page).getByRole('button')).toHaveCount(2,{timeout:4800})
  await expect(field(page,'卡点')).toHaveValue('正在编辑')
  await btn(page,'关闭').click()
  await btn(page,'更换二维码').click()
  await expect.poll(()=>transfers.length).toBe(2)
  await btn(page,'关闭传图').click()
  await expect.poll(()=>deleted.at(-1)).toBe('session-2')
  await expect(page.getByRole('img',{name:'演草纸传图二维码'})).toHaveCount(0)
})

test('首批提交后浏览别的日期，失败重试沿用首次日期、主题、标签和图片编号',async({page})=>{
  const {flags,uploads}=await setup(page)
  flags.failOnce=true
  await page.goto(path)
  await page.getByLabel('学习日期',{exact:true}).fill(old)
  await page.getByLabel('主题',{exact:true}).fill('原主题')
  await page.getByText('科目和标签',{exact:true}).click()
  await page.getByLabel('标签',{exact:true}).fill('比率')
  await page.locator('input[type=file]').setInputFiles([file('1.png'),file('2.png')])
  await btn(page,'确认收录').click()
  await expect(btn(page,'重试第 2 张')).toBeEnabled()
  await btn(page,'前一天').click()
  await btn(page,'今天').click()
  await expect(page.getByLabel('学习日期',{exact:true})).toHaveValue(old,{timeout:1200})
  await btn(page,'重试第 2 张').click()
  await expect.poll(()=>uploads.length).toBe(3)
  expect(uploads[2]).toEqual(uploads[1])
  expect(uploads[2]).toMatchObject({day:old,topic:'原主题',tags:['比率']})
})

test('提取失败保留上次成功稿、本人校对与卡点，成功后仅留中性核对提醒',async({page})=>{
  const item={...sheet('a'),ocr_status:'ready' as const,ocr_text:'10 - 2',corrected_text:'10 ÷ 2',note:'已核实',ocr_notice:'手写、公式和图形可能漏识，请对照原图校对。'}
  const {flags,patches}=await setup(page,[item])
  await page.goto(path+'&sheet=a')
  await expect(dialog(page)).toContainText('分数线')
  await expect(dialog(page)).not.toContainText('手写、公式和图形可能漏识',{timeout:1200})
  flags.failOCR=true
  await btn(page,'重新提取').click()
  await expect(dialog(page)).toContainText('本机识别暂不可用')
  await expect(dialog(page)).toContainText('10 - 2')
  await expect(field(page,'校对文字')).toHaveValue('10 ÷ 2')
  await expect(field(page,'卡点')).toHaveValue('已核实')
  flags.failOCR=false
  await btn(page,'重试提取').click()
  await expect(dialog(page)).toContainText('识别原稿 a')
  await expect(field(page,'校对文字')).toHaveValue('10 ÷ 2')
  await expect(field(page,'已复盘')).not.toBeChecked()
  expect(patches).toEqual([])
})

test('无局域网不影响电脑收录，超限和格式错误不外发',async({page})=>{
  const {flags,uploads}=await setup(page)
  flags.noLan=true
  await page.goto(path)
  await btn(page,'扫码传图').click()
  await expect(page.getByRole('alert')).toContainText('未连接局域网')
  await page.locator('input[type=file]').setInputFiles([file('正常.png'),
    {...file('超限.png'),buffer:Buffer.alloc(15*1024*1024+1)}, {...file('不支持.gif'),mimeType:'image/gif'}])
  await btn(page,'确认收录').click()
  await expect(btn(page,'重试第 3 张')).toBeEnabled()
  await expect(list(page).getByRole('button')).toHaveCount(1)
  expect(uploads).toHaveLength(1)
})
