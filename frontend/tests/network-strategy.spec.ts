import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './fixtures'
import type { LearningNetwork, StrategyItem } from '../src/api'

const url = '/learning?view=network'
const btn = (page: Page,name: string) => page.getByRole('button',{name,exact:true})
const link = (page: Page,name: string) => page.getByRole('link',{name,exact:true})
const day = '2026-12-17'
const first = {id:'a',module:'资料分析',concept:'增长率'}
const other = {id:'b',module:'资料分析',concept:'基期量'}
const third = {id:'c',module:'数量关系',concept:'倍数'}
const manual = '先统一两个比值的比较对象'
const data = (): LearningNetwork => ({
  nodes:[first,other,third],
  edges:[{id:'parent',from_id:'b',to_id:'a',kind:'outline',reason:'来自同一大纲的上下级'}],
  sources:[{concept_id:'a',document_id:'book',node_id:'x',version:2,title:'速算',path:'速算 / 增长率',archived:true}],
})

test('概念进入知识网络，键盘查看关系依据、历史来源、关联练习与筛选',async({page})=>{
  const api=await mockApi(page)
  const network=data()
  network.edges.push({id:'e',from_id:'c',to_id:'a',kind:'evidence',reason:'同一速记拆分的两个概念'})
  await page.route('**/api/learning/network',r=>r.fulfill({json:network}))
  await page.route('**/api/learning',r=>r.fulfill({json:{today:day,concepts:[{...first,records:[],aliases:[],
    links:[],practices:[],defer_until:null,reflection:'',suggestion:{action:'link',reason:'补题'}}]}}))
  await page.goto('/learning?concept=a')
  await link(page,'知识网络与大纲出处').click({timeout:1900})
  await expect(page.getByText('同一速记拆分的两个概念')).toBeVisible()
  await expect(page.getByText('来自同一大纲的上下级')).toBeVisible()
  await expect(page.getByRole('link',{name:/历史.*速算/})).toHaveAttribute('href','/learning?view=outlines&document=book&version=2&node=x')
  await expect(link(page,'关联练习')).toHaveAttribute('href','/learning?concept=a#practices')
  await expect(page.getByRole('button',{name:/删除关系/})).toHaveCount(0)
  await btn(page,'切换到 资料分析 · 基期量').press('Enter')
  await expect(link(page,'概念详情')).toHaveAttribute('href','/learning?concept=b')
  await page.reload()
  await expect(link(page,'概念详情')).toHaveAttribute('href','/learning?concept=b')
  await page.getByLabel('筛选模块').selectOption('数量关系')
  await expect(link(page,'概念详情')).toHaveAttribute('href','/learning?concept=c')
  await page.getByLabel('搜索网络').fill('不匹配')
  await expect(page.getByText(/没有匹配的概念/)).toBeVisible()
  await btn(page,'清空筛选').click()
  await expect(link(page,'概念详情')).toBeVisible()
  expect(api.unexpected).toEqual([])
})

test('只允许新增和删除手工关系，失败保留理由，204 后重读，窄屏图与列表均可用',async({page})=>{
  await mockApi(page)
  const network=data()
  let writes=0
  await page.route('**/api/learning/network',r=>r.fulfill({json:network}))
  await page.route('**/api/learning/network/links',r=>{
    const body=r.request().postDataJSON()
    expect(body).toEqual({from_id:'a',to_id:'c',reason:manual})
    if (!writes++) return r.fulfill({status:409,json:{code:'conflict',message:'关系已更新'}})
    const edge={...body,id:'link',kind:'manual'}
    network.edges.push(edge)
    return r.fulfill({json:edge})
  })
  await page.route('**/api/learning/network/links/link',r=>{
    expect(r.request().method()).toBe('DELETE')
    network.edges.pop()
    return r.fulfill({status:204})
  })
  await page.setViewportSize({width:320,height:660})
  await page.goto(url)
  await btn(page,'添加关系').click()
  const dialog=page.getByRole('dialog')
  await expect(dialog.locator('option[value=a]')).toHaveCount(0)
  await dialog.getByLabel('关联目标').selectOption('c')
  await dialog.getByLabel('关联理由').fill(manual)
  await btn(page,'保存关系').click()
  await expect(dialog.getByRole('alert')).toContainText('已更新')
  await expect(dialog.getByLabel('关联理由')).toHaveValue(manual)
  await btn(page,'保存关系').click()
  await expect(page.getByText(manual,{exact:true})).toBeVisible()
  await expect(page.getByRole('group',{name:'相邻概念关系图'}).getByRole('button')).toHaveCount(2)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
  await btn(page,'删除关系 倍数').click()
  await btn(page,'确认删除').click()
  await expect(page.getByText(manual,{exact:true})).toHaveCount(0)
  await expect(page.getByText('来自同一大纲的上下级')).toBeVisible()
  expect(network.edges).toHaveLength(1)
})

test('无学习证据不生成关系与策略，零预算不写任务，保留原明日建议',async({page})=>{
  const api=await mockApi(page)
  await page.route('**/api/learning/network',r=>r.fulfill({json:{nodes:[],sources:[],edges:[]}}))
  await page.route(u=>u.pathname==='/api/learning/strategy',r=>{
    const budget=Number(new URL(r.request().url()).searchParams.get('minutes'))
    return r.fulfill({json:{day,budget,used:0,items:[]}})
  })
  await page.goto('/learning')
  await link(page,'知识网络').click()
  await expect(page.getByText(/还没有可连接的概念/)).toBeVisible()
  await link(page,'个性化建议').click()
  await expect(page.getByText(/暂无合适的建议/)).toBeVisible()
  await page.getByLabel('明日还可安排的时间').fill('0')
  await btn(page,'重新计算').click()
  await expect(page.getByText(/明日暂不安排/)).toBeVisible()
  await page.getByLabel('明日还可安排的时间').fill('1441')
  await expect(btn(page,'重新计算')).toBeDisabled()
  expect(api.unexpected).toEqual([])
})

test('策略按预算重算，分母仅独立新题，采纳前可取消，失败可重试并定位实际计划',async({page})=>{
  const api=await mockApi(page)
  const item: StrategyItem={concept_id:'a',module:'资料分析',concept:'增长率',action:'retest',
    reason:'独立新题答错，先换题验证',minutes:10,correct:0,total:1,plan_item_id:null}
  const reads: number[]=[]
  const writes: unknown[]=[]
  await page.route(u=>u.pathname==='/api/learning/strategy',async r=>{
    const budget=Number(new URL(r.request().url()).searchParams.get('minutes'))
    reads.push(budget)
    const planned={...item,concept:'基期量',concept_id:'b',action:'link',minutes:35,plan_item_id:'prior',correct:0,total:0}
    return r.fulfill({json:{day,budget,used:10,items:budget===15?[item,planned]:[item]}})
  })
  await page.route('**/api/knowledge/schedule',r=>{
    writes.push(r.request().postDataJSON())
    if (writes.length===1) return r.abort()
    return r.fulfill({json:{id:'found'}})
  })
  await page.route(u=>u.pathname==='/api/plan',r=>r.fulfill({json:{today:day,week_start:'2026-12-14',stages:[],focuses:[],carryover:[],
    items:[{id:'found',day,original_day:day,concept_id:'a',title:'原有计划标题',minutes:17,status:'todo',activity:'review'}]}}))
  await page.goto('/learning?view=strategy')
  await expect(page.getByText('独立新题答对 0 / 1')).toBeVisible()
  await expect(page.getByText('暂无独立新题记录')).toBeVisible()
  await expect(link(page,'查看已有安排')).toHaveAttribute('href','/plan?day='+day+'#item-prior')
  await expect(page.getByRole('status')).toContainText('建议新增 10 分钟')
  await expect(page.getByText(/已有待办 · 35 分钟/)).toBeVisible()
  await page.getByLabel('明日还可安排的时间').fill('10')
  await btn(page,'重新计算').click()
  await expect(link(page,'查看已有安排')).toHaveCount(0)
  await btn(page,'采纳到计划').click()
  await expect(page.getByRole('dialog')).toContainText('换题复测')
  await page.keyboard.press('Escape')
  expect(writes).toEqual([])
  await btn(page,'采纳到计划').click()
  await btn(page,'确认采纳').click()
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible()
  await btn(page,'确认采纳').click()
  await expect(page.locator('#item-found')).toBeFocused()
  expect(writes[0]).toEqual({module:'资料分析',topic:'增长率',concept_id:'a',day,action:'retest',minutes:10})
  expect(writes[1]).toEqual(writes[0])
  expect(reads).toContain(15)
  expect(reads).toContain(10)
  expect(api.pageErrors).toEqual([])
})

test('只有题库错题且无笔记时按模块和考点定位，过期建议需重算，采纳不传空概念',async({page})=>{
  const api=await mockApi(page)
  const writes: unknown[]=[]
  let reads=0
  const concept='增长率的比较基准'
  const item={concept_id:null,module:'资料分析',concept,action:'retest',reason:'上次独立作答错误',
    minutes:10,correct:0,total:1,plan_item_id:null}
  await page.route(u=>u.pathname==='/api/learning/strategy',r=>{
    reads++
    return r.fulfill({json:{day,budget:15,used:10,items:[item]}})
  })
  await page.route('**/api/knowledge/schedule',r=>{
    writes.push(r.request().postDataJSON())
    if (writes.length===1) return r.fulfill({status:409,json:{code:'stale_strategy',message:'学习状态已变化'}})
    return r.fulfill({json:{id:'target'}})
  })
  await page.goto('/learning?view=strategy')
  const url='/knowledge?'+new URLSearchParams({module:item.module,topic:concept})
  await expect(link(page,concept)).toHaveAttribute('href',url,{timeout:1700})
  await expect(link(page,'查看关系')).toHaveCount(0)
  await expect(page.getByText('独立新题答对 0 / 1')).toBeVisible()
  expect(writes).toHaveLength(0)
  await btn(page,'采纳到计划').click()
  await btn(page,'确认采纳').click()
  await expect(page.getByRole('alert')).toContainText('已变化')
  await btn(page,'重新核对建议').click()
  await expect.poll(()=>reads).toBe(2)
  await btn(page,'采纳到计划').click()
  await btn(page,'确认采纳').click()
  await expect(page).toHaveURL('/plan?day='+day+'#item-target')
  expect(writes[1]).toEqual({module:'资料分析',topic:concept,day,action:'retest',minutes:10})
  expect(api.unexpected).toEqual([])
})

test('一分钟只计新增，35 分钟已有待办置后，完成后重算移出列表，零预算清空',async({page})=>{
  await mockApi(page)
  let done=false
  const pending={concept_id:'c',module:'数量关系',concept:'倍数',action:'clarify',reason:'未解疑问',minutes:35,correct:0,total:0,plan_item_id:'prior'}
  await page.route(u=>u.pathname==='/api/learning/strategy',r=>{
    const budget=Number(new URL(r.request().url()).searchParams.get('minutes'))
    const item={...pending,concept:'比值',concept_id:'a',minutes:Math.min(5,budget),plan_item_id:null}
    return r.fulfill({json:{day,budget,used:item.minutes,items:!budget?[]:done?[item]:[item,pending]}})
  })
  await page.goto('/learning?view=strategy')
  await page.getByLabel('明日还可安排的时间').fill('1')
  await btn(page,'重新计算').click()
  await expect(page.getByRole('status')).toContainText('建议新增 1 分钟')
  const rows=page.locator('.strategy-items li')
  await expect(rows.first()).toContainText('建议 1 分钟')
  await expect(rows.last()).toContainText('已有待办 · 35 分钟')
  await expect(rows.last().getByRole('button')).toHaveCount(0)
  done=true
  await btn(page,'重新计算').click()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('比值')
  await page.getByLabel('明日还可安排的时间').fill('0')
  await btn(page,'重新计算').click()
  await expect(page.getByText('明日暂不安排')).toBeVisible()
  await expect(rows).toHaveCount(0)
})
