import { test,expect,type Page } from '@playwright/test'
import { mockApi } from './fixtures'
import type {components} from '../src/api/schema'

type Target=components['schemas']['TrashTarget']
type Request=components['schemas']['TrashRequest']
const bin='/learning?view=trash'
const today='2026-12-26'
const record={id:'rate',module:'资料分析',concept:'增长率',aliases:[],location:'第二课',question:'为什么？',
  explanation:'先看分母。',self_explanation:'',unresolved:'',example:'',next_step:'',question_refs:[],day:today,source:'课程一',source_id:'lesson-one',revision:2}
const a:Target={kind:'material',id:'book'}
const b:Target={kind:'material',id:'other'}
const rec:Target={kind:'record',id:'rate',day:today,source_id:'lesson-one'}
const labels:Record<string,string>={book:'计算讲义',other:'模拟练习',rate:'增长率',note:'第三讲总结',capture:'一条速记',scratch:'演算',example:'课堂例题'}
const btn=(p:Page,name:string)=>p.getByRole('button',{name,exact:true})
const dialog=(p:Page)=>p.getByRole('dialog',{name:'核对影响'})
const key=(t:Target)=>[t.kind,t.id,t.day,t.source_id].join('|')

async function setup(page:Page,initial:Target[]=[]) {
  const api=await mockApi(page)
  const archived=new Map(initial.map(t=>[key(t),t]))
  const previews:Request[]=[],writes:any[]=[]
  const flags={blocked:false,conflict:false,delay:false,malformed:false}
  let release!:()=>void
  const gate=new Promise<void>(resolve=>{release=resolve})
  const item=(target:Target)=>({target,title:labels[target.id]||target.id,
    deleted_at:archived.has(key(target))?today+'T12:00:00Z':null,
    blocked_reason:flags.blocked?'请先处理仍在引用的课程笔记':'',impacts:[{label:'课程总结',count:2},{label:'题库关联',count:1}]})
  await page.route(u=>u.pathname.startsWith('/api/trash'),async r=>{
    const req=r.request()
    if(req.method()==='GET')return r.fulfill({json:{items:Array.from(archived.values(),item)}})
    const body=req.postDataJSON()
    if(req.url().endsWith('/preview')){
      previews.push(body)
      return r.fulfill({json:{items:flags.malformed?[item(b)]:body.items.map(item),allowed:!flags.blocked,token:'tok-'+previews.length}})
    }
    writes.push(body)
    if(flags.delay)await gate
    if(flags.conflict)return r.fulfill({status:409,json:{code:'stale',message:'预览已过期'}})
    for(const t of body.items)if(body.action==='trash')archived.set(key(t),t);else archived.delete(key(t))
    return r.fulfill({json:{count:body.items.length}})
  })
  const materials=[a,b].map(({id})=>({id,kind:'pdf',title:labels[id],module:id==='book'?'数量关系':'资料分析',filename:id+'.pdf',
    url:'/api/materials/'+id+'/file',position:2,segment_count:5,size:1600,transcript_status:'ready'}))
  await page.route('**/api/materials',r=>r.fulfill({json:{materials:materials.filter(m=>!archived.has(key({kind:'material',id:m.id})))}}))
  await page.route('**/api/materials/book',r=>r.fulfill({json:{material:materials[0],segments:[],bookmarks:[]}}))
  await page.route('**/api/materials/book/file',r=>r.fulfill({status:404}))
  await page.route('**/api/materials/book/questions',r=>r.fulfill({json:{items:[{id:'example',material_id:'book',page:2,
    revision:1,question_id:'not-the-target',candidate:{stem:'课堂例题',options:[],evidence:'',warnings:[],needs_figure:false}}]}}))
  await page.route(u=>u.pathname==='/api/course-notes',r=>r.fulfill({json:{total:1,items:[{id:'note',material_id:'book',title:'第三讲总结',
    day:today,revision:3,summary:'核对思路',refs:[],material_title:labels.book}]}}))
  await page.route(u=>u.pathname==='/api/scratch',r=>r.fulfill({json:{items:[{id:'scratch',day:today,topic:'演算',
    tags:[],module:'',reviewed:false,created_at:today+'T12:00:00Z',thumbnail_url:'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>',ocr_status:'pending'}],total:1,reviewed_count:0,topics:[],modules:[]}}))
  await page.route(u=>u.pathname==='/api/learning/captures',r=>r.fulfill({json:{items:[{id:'capture',text:'一条速记',
    day:today,created_at:today+'T12:00:00Z',context:{kind:'manual'},status:'pending',suggestions:[],concept_ids:[]}]}}))
  await page.route('**/api/learning',r=>r.fulfill({json:{today,concepts:[{id:'c',module:record.module,concept:record.concept,
    aliases:[],records:[record],links:[],practices:[],reflection:'',resolved:false,suggestion:{action:'clarify',reason:'核对'}}]}}))
  return {api,previews,flags,writes,archived,release}
}

test('资料可取消预览，确认时慢响应防重入，撤销须重新预览而不沿用原令牌',async({page})=>{
  const {previews,writes,flags,release}=await setup(page)
  await page.goto('/materials')
  const row=page.locator('.course-list li').first()
  const trash=row.getByRole('button',{name:'移入回收站',exact:true})
  await trash.click()
  await expect(dialog(page)).toContainText('计算讲义')
  await expect(dialog(page)).toContainText(/课程总结.*2/)
  expect(writes).toHaveLength(0)
  await page.keyboard.press('Escape')
  await expect(trash).toBeFocused()
  await trash.press('Enter')
  flags.delay=true
  await btn(page,'确认移入回收站').dblclick()
  await expect.poll(()=>writes.length).toBe(1)
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toBeVisible()
  release()
  await expect(page.getByRole('heading',{name:'计算讲义'})).toHaveCount(0)
  await expect(page.getByRole('status').filter({hasText:'已移入回收站'})).toBeFocused()
  expect(previews).toEqual([{action:'trash',items:[a]},{action:'trash',items:[a]}])
  expect(writes[0]).toEqual({...previews[1],token:'tok-2'})
  await btn(page,'撤销本次').click()
  await btn(page,'确认恢复').click()
  await expect(page.getByRole('heading',{name:'计算讲义'})).toBeVisible()
  expect(writes[1]).toEqual({action:'restore',items:[a],token:'tok-3'})
})

test('整批操作冲突不丢选择，必须重新预览，依赖未解除不能提交',async({page})=>{
  const {flags,writes,previews}=await setup(page)
  await page.goto('/materials')
  await btn(page,'批量移入回收站').click()
  await page.getByLabel('全选当前列表').check()
  flags.blocked=true
  await btn(page,'预览影响').click()
  await expect(btn(page,'取消')).toBeFocused()
  await btn(page,'修改选择').click()
  await expect(btn(page,'取消')).toBeFocused()
  await expect(page.getByLabel('全选当前列表')).toBeChecked()
  await btn(page,'预览影响').click()
  await expect(dialog(page)).toContainText('请先处理仍在引用的课程笔记')
  await expect(btn(page,'确认移入回收站')).toBeDisabled()
  flags.blocked=false
  flags.conflict=true
  await btn(page,'重新预览').click()
  await btn(page,'确认移入回收站').click()
  await expect(dialog(page)).toContainText('预览已过期')
  await expect(btn(page,'确认移入回收站')).toBeDisabled()
  flags.conflict=false
  await btn(page,'重新预览').click()
  await btn(page,'确认移入回收站').click()
  await expect(page.getByRole('heading',{name:'从一本讲义或一节课开始'})).toBeVisible()
  await expect(page.getByRole('status').filter({hasText:'已移入回收站'})).toBeFocused()
  expect(previews.map(p=>p.items)).toEqual([[a,b],[a,b],[a,b],[a,b]])
  expect(writes.map(w=>w.token)).toEqual(['tok-3','tok-4'])
})

test('学习中心回收站可按类型和关键词筛选，混合目标二次确认永久删除，隐藏选择不随操作提交',async({page})=>{
  const {writes,previews}=await setup(page,[a,b,rec])
  await page.setViewportSize({width:320,height:700})
  await page.goto('/learning')
  await page.getByRole('link',{name:'回收站',exact:true}).click()
  await page.getByLabel('全选当前列表').check()
  await page.getByLabel('对象类型').selectOption('material')
  await expect(btn(page,'批量恢复')).toBeDisabled()
  await page.getByLabel('搜索回收站').fill('计算')
  await page.getByLabel('全选当前列表').check()
  await btn(page,'批量永久删除').click()
  await expect(dialog(page)).toContainText('计算讲义')
  expect(previews[0].items).toEqual([a])
  await btn(page,'继续永久删除').click()
  await expect(btn(page,'确认永久删除')).toBeDisabled()
  await page.keyboard.press('Escape')
  expect(writes).toHaveLength(0)
  await page.getByLabel('对象类型').selectOption('')
  await page.getByLabel('搜索回收站').clear()
  await page.getByLabel('全选当前列表').check()
  await btn(page,'批量永久删除').click()
  await btn(page,'继续永久删除').click()
  await dialog(page).getByRole('checkbox').check()
  await btn(page,'确认永久删除').click()
  await expect(page.getByText('回收站是空的')).toBeVisible()
  expect(writes).toEqual([{action:'purge',items:[a,b,rec],token:'tok-2',confirm_permanent:true}])
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
})

for (const [route,target] of [
  ['/materials/book?note=list',{kind:'note',id:'note'}],
  ['/materials/book?example=example&position=2',{kind:'example',id:'example'}],
  ['/learning?view=scratch',{kind:'scratch',id:'scratch'}],
  ['/learning?view=captures',{kind:'capture',id:'capture'}],
  ['/learning',rec],
] as const) {
  test('按当前列表批量核对真实标识，不误传关联或题库 ID · '+target.kind,async({page})=>{
    const {previews,writes}=await setup(page)
    await page.goto(route)
    await btn(page,'批量移入回收站').click()
    const pick=page.getByLabel('全选当前列表')
    await pick.check()
    await btn(page,'预览影响').click()
    await expect(btn(page,'确认移入回收站')).toBeEnabled()
    expect(previews[0]).toEqual({action:'trash',items:[target]})
    await btn(page,'确认移入回收站').click()
    await expect(dialog(page)).toHaveCount(0)
    expect(writes).toEqual([{action:'trash',items:[target],token:'tok-1'}])
    await btn(page,'撤销本次').click({timeout:2200})
    await btn(page,'确认恢复').click()
    await expect(dialog(page)).toHaveCount(0)
    expect(writes[1]).toEqual({action:'restore',items:[target],token:'tok-2'})
  })
}

test('同名学习记录按日期和来源区分，批量上限 100，单独恢复不带入其他选择',async({page})=>{
  const second={...rec,source_id:'lesson-two'}
  const items=[rec,second,...Array.from({length:99},(_,i)=>({kind:'scratch' as const,id:'sheet-'+i}))]
  const {previews,writes}=await setup(page,items)
  await page.goto(bin)
  await page.getByLabel('选择前 100 项').check()
  await expect(page.locator('.trash-page li').last().getByRole('checkbox')).toBeDisabled()
  await btn(page,'批量恢复').click()
  await expect(btn(page,'确认恢复')).toBeEnabled()
  expect(previews[0].items).toEqual(items.slice(0,100))
  await page.keyboard.press('Escape')
  await page.locator('.trash-page li').nth(1).getByRole('button',{name:'恢复'}).click()
  await btn(page,'确认恢复').click()
  await expect(page.locator('.trash-page li')).toHaveCount(100)
  await expect(page.getByRole('status').filter({hasText:'已恢复'})).toBeFocused()
  expect(writes[0].items).toEqual([second])
})

test('保留未保存的手稿，预览错配禁止提交，重读后有明确提示',async({page})=>{
  const {flags,writes}=await setup(page)
  flags.malformed=true
  await page.goto('/materials')
  const draft='exam.course-note:book:note'
  await page.evaluate(k=>sessionStorage.setItem(k,'本地修改'),draft)
  await btn(page,'移入回收站').first().click()
  await expect(dialog(page)).toContainText('不一致')
  await expect(btn(page,'确认移入回收站')).toBeDisabled()
  flags.malformed=false
  await btn(page,'重新预览').click()
  await expect(dialog(page)).toContainText('未保存')
  await btn(page,'取消').click()
  expect(writes.length).toBe(0)
  expect(await page.evaluate(k=>sessionStorage.getItem(k),draft)).toBe('本地修改')
})

test('记录来源已失效时保留内容，另一页回收再恢复唯一记录不丢复述',async({page})=>{
  await setup(page)
  const concept={id:'c',concept:record.concept,module:record.module,aliases:[],links:[],practices:[],reflection:'',
    records:[{...record,source_id:'capture:old',source_missing:true}],suggestion:{action:'clarify',reason:'核对'}}
  let shown=true
  await page.route('**/api/learning',r=>r.fulfill({json:{today,concepts:shown?[concept]:[]}}))
  await page.goto('/learning?concept=c')
  await expect(page.getByText('原始出处暂不可用')).toBeVisible()
  await expect(page.getByRole('link',{name:'回看速记原话与出处'})).toHaveCount(0)
  await page.getByLabel('补充复述').fill('改用上期作分母')
  await expect(btn(page,'移入回收站')).toBeDisabled()
  const signal=()=>page.evaluate(({action,target})=>{
    const channel=new BroadcastChannel('study-trash-changed')
    channel.postMessage({action,items:[target]})
    channel.close()
  },{action:shown?'restore':'trash',target:{...rec,source_id:'capture:old'}})
  shown=false
  await signal()
  await expect(page.getByText(/找不到这个概念/)).toBeVisible()
  shown=true
  await signal()
  await expect(page.getByLabel('补充复述')).toHaveValue('改用上期作分母')
})

test('最终确认先聚焦取消，Tab 和反向 Tab 都留在核对窗口，Esc 只取消',async({page})=>{
  const {writes}=await setup(page,[a])
  await page.goto(bin)
  const open=btn(page,'永久删除')
  await open.click()
  await expect(btn(page,'继续永久删除')).toBeEnabled()
  await btn(page,'继续永久删除').press('Enter')
  const cancel=btn(page,'取消')
  const ack=dialog(page).getByRole('checkbox')
  await expect(cancel).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(ack).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(cancel).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Space')
  await page.keyboard.press('Tab')
  await expect(btn(page,'确认永久删除')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(cancel).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(open).toBeFocused()
  expect(writes).toHaveLength(0)
})

for(const width of [320,390]) test('撤销和恢复提示不遮挡回收站行操作 · '+width,async({page})=>{
  await setup(page,[a,b,rec])
  await page.setViewportSize({width,height:width===320?568:844})
  await page.addInitScript(target=>sessionStorage.setItem('exam.trash-receipt',JSON.stringify({
    action:'trash',items:[target],time:Date.now(),
  })),a)
  await page.goto(bin)
  const notice=page.getByRole('status').filter({hasText:/已移入回收站|已恢复/})
  const check=async()=>{
    await expect(notice).toBeVisible()
    await expect(page.locator('.trash-page li').first()).toBeVisible()
    expect(await notice.evaluate(node=>{
      const rect=node.getBoundingClientRect()
      const buttons=[...document.querySelectorAll('.trash-page li button')]
      return buttons.every(el=>el.getBoundingClientRect().top>=rect.bottom)
        && document.documentElement.scrollWidth<=innerWidth
    })).toBe(true)
  }
  await check()
  await btn(page,'撤销本次').click()
  await btn(page,'确认恢复').click()
  await expect(page.locator('.trash-page li')).toHaveCount(2)
  await check()
  await btn(page,'永久删除').first().click()
  await expect(dialog(page)).toContainText('模拟练习')
})
