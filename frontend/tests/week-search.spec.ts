import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { mockApi, openTask } from './fixtures'

const today = '2026-12-16'
const button = (p: Page, name: string) => p.getByRole('button',{name,exact:true})
const day = { day:today, seconds:1810, by_activity:{theory:1810}, planned_tasks:3, done_tasks:2, entries:4,
  retellings:3, checks:2, attempts:0, objective_total:0, objective_correct:0, independent_total:0, independent_correct:0, written:0 }
const current = { start:'2026-12-14', end:'2026-12-20', through:today, planned_minutes:90,
  days:['2026-12-14','2026-12-15',today].map(d=> d===today?day:{...day,day:d,seconds:0,by_activity:{},entries:0,
    planned_tasks:0,done_tasks:0,retellings:0,checks:0}) }
const previous = { start:'2026-12-07', end:'2026-12-13', through:'2026-12-09', planned_minutes:null,
  days:[{...day,day:'2026-12-09',seconds:3600,by_activity:{practice:3600},independent_total:2,independent_correct:1,attempts:1}] }

test('首页进入每周回顾，没练习也能核对同期时间和学习产出，导出、切周和日链接', async ({page}) => {
  const api = await mockApi(page)
  const reads: string[] = []
  await page.route('**/api/reports/week*', route=>{
    const key = new URL(route.request().url()).searchParams.get('day')
    reads.push(key || '')
    return route.fulfill({json:{today,current:key?{...previous,through:previous.end}:current,previous}})
  })
  await page.goto('/')
  await page.getByRole('link',{name:/每周回顾/}).click({timeout:1500})
  await expect(page.getByText(/30 分 10 秒/).first()).toBeVisible()
  await expect(page.getByText(/1 小时 30 分/).first()).toBeVisible()
  await expect(page.getByText(/暂无可比数据/).first()).toBeVisible()
  await expect(page.locator('main')).not.toContainText(/0\s*\/\s*0|NaN|Infinity/)
  await expect(page.getByRole('link',{name:'当天笔记'})).toHaveAttribute('href','/learning?day='+today)
  await expect(page.getByRole('link',{name:'当天计划'})).toHaveAttribute('href','/plan?day='+today)
  await expect(page.getByRole('link',{name:'当天作答'})).toHaveAttribute('href','/review?day='+today)
  const download=page.waitForEvent('download')
  await button(page,'导出周回顾').click()
  const md=await readFile(await (await download).path(),'utf8')
  for (const part of ['2026-12-14','2026-12-16','2026-12-09','30 分 10 秒','1 小时 30 分','自检','复述','暂无可比数据','理论学习']) expect(md).toContain(part)
  await button(page,'上一周').click()
  await expect.poll(()=>reads.at(-1)).toBe('2026-12-07')
  await page.setViewportSize({width:320,height:670})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
  await button(page,'回到本周').click()
  await expect.poll(()=>reads.at(-1)).toBe('')
  expect(api.unexpected).toEqual([])
})

test('未交普通和纸卷可以收起并原任务恢复，模考无收起操作', async ({page}) => {
  const api = await mockApi(page)
  const tasks = ['普通','纸卷','模考'].map((title,i)=>({id:'t'+i,title,kind:['practice','paper','mock'][i],
    total:10,answered:1,hidden:false,deadline:null}))
  const writes: unknown[]=[]
  await page.route('**/api/bank/questions', route=>route.fulfill({json:{questions:[]}}))
  await page.route('**/api/tasks/open*', route=>{
    const include = new URL(route.request().url()).searchParams.get('include_hidden')==='true'
    return route.fulfill({json:{tasks:tasks.filter(t=>include||!t.hidden)}})
  })
  await page.route('**/api/tasks/*/visibility', route=>{
    expect(route.request().method()).toBe('PUT')
    const data=route.request().postDataJSON()
    const id=route.request().url().split('/').at(-2)
    const task=tasks.find(t=>t.id===id)!
    task.hidden=data.hidden
    writes.push([id,data])
    return route.fulfill({status:204})
  })
  await page.goto('/bank')
  await button(page,'收起练习 普通').click({timeout:1500})
  await button(page,'收起练习 纸卷').click()
  await expect(button(page,'收起练习 模考')).toHaveCount(0)
  await page.goto('/')
  await expect(page.getByRole('link',{name:/模考.*已答/})).toBeVisible()
  await expect(page.getByRole('link',{name:/纸卷.*已答/})).toHaveCount(0)
  await page.goto('/bank')
  await page.getByText(/已收起.*2 份/).first().click()
  await button(page,'恢复练习 纸卷').click()
  await expect(page.getByRole('link',{name:/纸卷.*已答/})).toHaveAttribute('href','/practice/t1')
  expect(writes).toEqual([['t0',{hidden:true}],['t1',{hidden:true}],['t1',{hidden:false}]])
  expect(api.unexpected).toEqual([])
})

test('全局查找丢弃慢响应，支持清空、重试、键盘、焦点恢复和手机入口', async ({page}) => {
  const api=await mockApi(page)
  let release!:()=>void
  let entered=false, fail=true
  const hold=new Promise<void>(resolve=>{release=resolve})
  await page.route('**/api/search',async route=>{
    const data=route.request().postDataJSON()
    expect(route.request().method()).toBe('POST')
    if(data.query==='慢'){entered=true;await hold}
    if(data.query==='空')return route.fulfill({json:{groups:[]}})
    if(data.query==='错误'&&fail){fail=false;return route.fulfill({status:503,json:{message:'稍后重试'}})}
    return route.fulfill({json:{groups:[{scope:'knowledge',total:3,results:[
      {title:data.query+'一',snippet:'<img>字面内容',url:'/knowledge?concept=one'},
      {title:data.query+'二',snippet:'复述',url:'/knowledge?concept=two&check=h'},
      {title:'非法结果',snippet:'不显示',url:'//example.org'},
    ]}]}})
  })
  await page.goto('/')
  const open=button(page,'查找')
  await open.click({timeout:1500})
  const input=page.getByLabel('查找内容')
  await input.fill('慢')
  await expect.poll(()=>entered).toBe(true)
  await input.fill('快')
  await expect(page.getByText('快一',{exact:true})).toBeVisible()
  release()
  await expect(page.getByText('慢一',{exact:true})).toHaveCount(0)
  await expect(page.getByText('非法结果')).toHaveCount(0)
  await expect(page.getByRole('dialog').locator('img')).toHaveCount(0)
  await button(page,'清空查找').click()
  await expect(input).toHaveValue('')
  await input.fill('空')
  await expect(page.getByText(/没有找到/)).toBeVisible()
  await input.fill('错误')
  await button(page,'重试查找').click()
  await expect(page.getByText('错误一',{exact:true})).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(open).toBeFocused()
  await page.keyboard.press('Control+k')
  await expect(input).toBeFocused()
  await input.fill('检索')
  await expect(page.getByText('检索二',{exact:true})).toBeVisible()
  await input.press('ArrowDown')
  await input.press('Enter')
  await expect(page).toHaveURL(/knowledge\?concept=two&check=h/)
  await page.setViewportSize({width:320,height:640})
  await button(page,'更多').click()
  await open.click()
  await expect(input).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(button(page,'更多')).toBeFocused()
  expect(api.unexpected).toEqual([])
})

test('窄屏快捷筛选独立于查找结果，切换后可直接用方向键继续选题', async ({ page }) => {
  await mockApi(page)
  await page.setViewportSize({width:320,height:680})
  await page.route('**/api/search', route => {
    const {scope} = route.request().postDataJSON()
    const results = [1, 2].map(id => ({title:'比重题 '+id, snippet:'资料分析', url:'/bank?q='+id}))
    return route.fulfill({json:{groups:[{scope:'question',total:2,results:scope==='all' ? results.slice(0,1) : results}]}})
  })
  await page.goto('/')
  await button(page,'更多').click()
  await button(page,'查找').click()
  const input = page.getByLabel('查找内容')
  const list = page.getByRole('listbox',{name:'查找结果'})
  await input.fill('比重')
  const filter = button(page,'仅查题库（2）')
  await expect(filter).toBeInViewport()
  await expect(list.getByRole('button')).toHaveCount(0)
  await filter.press('Enter')
  await expect(input).toBeFocused()
  await expect(page.getByLabel('查找范围')).toHaveValue('question')
  await expect(filter).toHaveCount(0)
  await expect(list.getByRole('option')).toHaveCount(2)
  await input.press('ArrowDown')
  await expect(list.getByRole('option',{selected:true})).toContainText('比重题 2')
  await input.press('Escape')
  await expect(button(page,'更多')).toBeFocused()
})

test('作答和编辑期间全局查找快捷键不夺焦点，历史自检命中可展开定位', async ({page}) => {
  await mockApi(page)
  await openTask(page)
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await button(page,'作答思路').click()
  await page.getByLabel('整题思路').fill('保留我的文字')
  await page.keyboard.press('Meta+k')
  await expect(page.getByLabel('整题思路')).toBeFocused()
  const history=Array.from({length:20},(_,i)=>({id:'check-'+i,answer:'复述 '+i,rating:'hard',day:today,
    reference:'参考',question:'练习',interval_days:1,due_day:today}))
  await page.route('**/api/knowledge',route=>route.fulfill({json:{today,topics:[{
    module:'资料分析',topic:'增长量',category:'增长',builtin:true,concept_ids:['actual'],history,
    reasons:[],material_bookmarks:[],question:'比较什么',reference:'要点',available:0,attempted:0,correct:0,
  }]}}))
  await page.goto('/knowledge?concept=actual&check=check-16')
  await expect(page.getByText('复述 16',{exact:true})).toBeInViewport({timeout:1800})
  await page.getByLabel('我的回答').fill('不丢草稿')
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('查找本页同日计划时，回车和点击都关闭对话框，焦点落在目标任务', async ({ page }) => {
  await mockApi(page)
  const items = Array.from({length:22}, (_,i)=>({
    id:'day-'+i, title:'任务 '+i, day:today, original_day:today, activity:'review', status:'todo',
    criterion:'复述', minutes:10, actual_seconds:0, focus_id:null, concept_id:null,
  }))
  await page.route('**/api/plan?day=*',route=>route.fulfill({json:{today, week_start:'2026-12-14', stages:[],focuses:[],items,carryover:[]}}))
  await page.route('**/api/search',route=>route.fulfill({json:{groups:[{scope:'plan',total:1,results:[{
    title:'任务 21',snippet:'复述',url:'/plan?day='+today+'#item-day-21',
  }]}]}}))
  await page.goto('/plan?day='+today)
  const target=page.locator('#item-day-21')
  await expect(target).toBeAttached()
  for(const method of ['keyboard','click']){
    await page.keyboard.press('Control+k')
    const input=page.getByLabel('查找内容')
    await input.fill('复述')
    const entry=page.getByRole('option',{name:/任务 21/})
    await expect(entry).toBeVisible()
    if(method==='keyboard')await input.press('Enter')
    else await entry.click()
    await expect(page.getByRole('dialog')).toHaveCount(0,{timeout:1300})
    await expect(target).toBeFocused()
    await expect(target).toBeInViewport()
  }
})
