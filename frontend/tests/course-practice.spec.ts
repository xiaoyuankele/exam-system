import { test,expect,type Page } from '@playwright/test'
import { mockApi } from './fixtures'
import type {components} from '../src/api/schema'

type S=components['schemas']
const btn=(p:Page,name:string)=>p.getByRole('button',{name,exact:true})
const link=(p:Page,name:string)=>p.getByRole('link',{name,exact:true})
const field=(p:Page,name:string)=>p.getByLabel(name,{exact:true})
const mid='guide',example='saved',path='/materials/'+mid,base='/api'+path+'/questions'
const paper='2024 年合成练习'
const options=Array.from('ABCD',(id,i)=>({id,text:String(10+i)}))
const q={id:'original',paper,number:26,qid:'calc-26',stem:'基期为 100，增长 10%，增长量是多少？',question_type:'single' as const,
  module:'资料分析',category:'增长',topic:'增长量'}
const candidate={stem:q.stem,options,evidence:'本人旧稿',source_number:'',source_label:'',warnings:[],needs_figure:false}
const material={id:mid,kind:'pdf',title:'计算讲义',module:q.module,position:2,url:'/api'+path+'/file',segment_count:3,transcript_status:'ready'}
const first:S['SavedQuestion']={id:example,material_id:mid,material_title:material.title,page:2,candidate,revision:1,question_id:null,
  exposure:'unknown',exposure_label:'unknown'}
const row=(item:S['SavedQuestion'],course='基础课'):S['CourseExample']=>({item,course,teacher:'李老师',chapter:'第二讲',module:q.module,
  question_type:!item.question_id?null:item.question_id==='written'?'written':'single',paper:item.question_id?paper:null,
  category:q.category,topic:q.topic,number:item.question_id?q.number:null,exposure:item.exposure})
const known={...first,exposure:'known' as const,revision:2,question_id:'personal'}
const eligible={...first,question_id:q.id}
const original='9613a997-08d3-4c99-810d-b9841a32a03c'
const counts={taught:{total:3,correct:2,unanswered:1},independent:{total:2,correct:1,unanswered:0},other:{total:4,correct:1,unanswered:1}}
const url=path+'?position=2&example='+example
const course='/course-practice'
const testEntry=async(page:Page)=>{
  await page.goto(url)
  await expect(page.getByLabel('题干',{exact:true})).toHaveValue(q.stem)
}
async function setup(page:Page,start=first,rows=[row(eligible)]) {
  const api=await mockApi(page)
  const state={item:{...start},matchRevision:1,rows,setFailure:0,publishFailure:0,exposureFail:false,empty:false}
  const sets:any[]=[],publishes:any[]=[],patches:any[]=[],labels:any[]=[],stats:string[]=[]
  const questions=[q,{...q,id:'adapted',stem:'基期为 110，增长 10%，增长量是多少？',number:33},
    {...q,id:'personal',number:19},{...q,id:'written',question_type:'written'}]
  await page.route('**/api/materials',r=>r.fulfill({json:{materials:[material]}}))
  await page.route('**/api'+path,r=>r.fulfill({json:{material,segments:[],bookmarks:[]}}))
  await page.route('**/api'+path+'/file',r=>r.fulfill({status:404}))
  await page.route('**/api/ai/status',r=>r.fulfill({json:{available:false,usage:{calls:0}}}))
  await page.route('**/api/bank/questions',r=>r.fulfill({json:{questions}}))
  await page.route('**'+base,r=>r.fulfill({json:{items:[state.item]}}))
  await page.route('**'+base+'/'+example+'/matches',r=>r.fulfill({json:{revision:state.matchRevision,items:state.empty?[]:[
    {score:100,question:q,options,year:2024,reasons:['题干一致','选项内容与顺序一致'],relation:'exact'},
    {score:97,question:questions[1],options:[...options].reverse(),year:null,relation:'similar',
      reasons:['数值、符号或限定条件有变化','选项次序不同，需重新核对','材料或图示需对照原件']},
  ]}}))
  await page.route('**'+base+'/'+example,r=>{
    const body=r.request().postDataJSON()
    patches.push(body)
    state.item={...state.item,revision:body.base_revision+1,question_id:body.question_id}
    return r.fulfill({json:state.item})
  })
  await page.route('**'+base+'/'+example+'/publish',r=>{
    publishes.push(r.request().postDataJSON())
    if(state.publishFailure===409)return r.fulfill({status:409,json:{message:'已有相同题目，请核对。',code:'duplicate_question'}})
    if(state.publishFailure)return r.abort()
    state.item=known
    return r.fulfill({json:{item:known,question_id:known.question_id,existing:false}})
  })
  await page.route(u=>u.pathname==='/api/artworks',r=>r.fulfill({json:{items:[
    {owner:{kind:'example',id:example},id:original,revision:1,original_url:'/api/artworks/'+original+'/original',
      preview_url:'/api/artworks/'+original+'/preview',source:{material_id:mid,page:2},source_url:path+'?position=2'},
    {owner:{kind:'example',id:example},id:'drawing',revision:1,original_url:null,preview_url:'/api/artworks/drawing/preview'},
  ]}}))
  await page.route(u=>u.pathname.startsWith('/api/artworks/'),r=>r.fulfill({contentType:'image/png',
    body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')}))
  await page.route('**/api/course-practice/examples',r=>r.fulfill({json:{items:state.rows}}))
  await page.route('**/api/course-practice/exposures/*',r=>{
    const body=r.request().postDataJSON()
    labels.push(body)
    if(state.exposureFail)return r.fulfill({status:409,json:{code:'stale',message:'版本已变化'}})
    state.item={...state.item,revision:body.base_revision+1,exposure_label:body.exposure,exposure:'taught'}
    state.rows=state.rows.map(v=>v.item.id===example?row(state.item):v)
    return r.fulfill({json:state.item})
  })
  await page.route('**/api/course-practice/sets/*',r=>{
    sets.push({id:r.request().url().split('/').at(-1),...r.request().postDataJSON()})
    if(state.setFailure===409)return r.fulfill({status:409,json:{code:'stale',message:'请重新核对版本'}})
    if(state.setFailure)return r.abort()
    const count=new Set(sets.at(-1).items.map((e:any)=>e.question_id)).size
    return r.fulfill({json:{task_id:'lesson-task',count,duplicates:sets.at(-1).items.length-count}})
  })
  await page.route('**/api/tasks/lesson-task',r=>r.fulfill({json:{task:{
    id:'lesson-task',title:'讲义专项练习',kind:'practice',questions:[{id:q.id,stem:q.stem,options,images:[]}],is_course_practice:true,
  }}}))
  await page.route('**/api/tasks/lesson-task/annotations',r=>r.fulfill({json:{annotations:[]}}))
  await page.route(u=>u.pathname==='/api/course-practice/stats',r=>{
    stats.push(r.request().url())
    return r.fulfill({json:counts})
  })
  return {api,patches,publishes,sets,state,labels,stats}
}

test('候选先对照再确认，改编和图示警示，不接受旧版结果，解除关联仍需保存',async({page})=>{
  const {patches,state}=await setup(page)
  await testEntry(page)
  state.matchRevision=2
  await btn(page,'匹配题库').click()
  const dialog=page.getByRole('dialog',{name:'匹配题库'})
  await expect(dialog).toContainText('版本')
  await expect(dialog.getByRole('radio')).toHaveCount(0)
  state.matchRevision=1
  await btn(page,'重新匹配').click()
  await expect(dialog).toContainText('第 26 题')
  await expect(dialog).toContainText('数值、符号或限定条件有变化')
  await expect(dialog).toContainText('材料或图示需对照原件')
  await expect(dialog).not.toContainText('null')
  await expect(dialog.locator('input:checked')).toHaveCount(0)
  await dialog.getByRole('radio').first().check()
  await expect(btn(page,'确认关联')).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('radio').last().check()
  await expect(dialog.locator('.match-delta')).toContainText('数值、符号或限定条件有变化')
  await expect(dialog.locator('.match-delta')).toContainText('讲义 100 ↔ 候选 110')
  await expect(dialog.getByRole('checkbox')).toHaveAccessibleName(/识别或排版/)
  await expect(dialog.locator('.match-delta')).toContainText('仅识别或排版差异才确认同题')
  await expect(btn(page,'确认关联')).toBeDisabled()
  expect(patches).toEqual([])
  await dialog.getByRole('radio').first().check()
  await expect(dialog.locator('.match-delta')).toHaveCount(0)
  await dialog.getByRole('checkbox').check()
  await btn(page,'确认关联').click()
  await expect(btn(page,'解除关联')).toBeVisible()
  await expect(page.locator('#example-updated')).toBeFocused()
  expect(patches).toEqual([{base_revision:1,candidate,question_id:q.id}])
  await btn(page,'解除关联').click()
  await btn(page,'保存修改').click()
  await expect.poll(()=>patches.length).toBe(2)
  expect(patches[1].question_id).toBeNull()
})

test('仅本人选择同题原图方可发布，错误重试保留解析，不传标注预览，补录算已知',async({page})=>{
  const {publishes,state}=await setup(page,{...first,candidate:{...candidate,needs_figure:true}})
  await page.setViewportSize({width:320,height:680})
  await testEntry(page)
  await btn(page,'补录入库').click()
  const dialog=page.getByRole('dialog',{name:'补录入库'})
  await field(page,'正确选项').selectOption('A')
  await field(page,'本人核对的解析').fill('只在核对时显示')
  await field(page,'材料文字').fill('附表提供计算基数。')
  await dialog.getByLabel('模块',{exact:true}).fill(q.module)
  await dialog.getByLabel('分类',{exact:true}).fill(q.category)
  await dialog.getByLabel('考点',{exact:true}).fill(q.topic)
  await expect(btn(page,'确认补录入库')).toBeDisabled()
  await dialog.getByRole('radio',{name:/原图/}).first().check()
  await expect(dialog.locator('img')).toHaveCount(1)
  await expect(dialog.locator('img')).toHaveAttribute('src','/api/artworks/'+original+'/original')
  await dialog.getByRole('checkbox').check()
  state.publishFailure=409
  await btn(page,'确认补录入库').click()
  await expect(dialog).toContainText('已有相同题目')
  await expect(field(page,'本人核对的解析')).toHaveValue('只在核对时显示')
  state.publishFailure=0
  await btn(page,'确认补录入库').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('#example-updated')).toBeFocused()
  await expect(page.getByRole('dialog',{name:'提取例题'})).toContainText('已知')
  expect(publishes[0]).toEqual({base_revision:1,answer:'A',explanation:'只在核对时显示',module:q.module,category:q.category,topic:q.topic,
    confirmed:true,passage:'附表提供计算基数。',figure_id:original})
  expect(publishes[1]).toEqual(publishes[0])
  await expect(page.getByRole('dialog',{name:'提取例题'})).not.toContainText('只在核对时显示')
})

test('讲义专项跨课检索、同题去重，未关联和主观题不组卷，断线同号重试，原顺序不变',async({page})=>{
  const rows=[row(eligible),row({...eligible,id:'two',question_id:'personal',material_id:'other'},'提高课'),
    row({...eligible,id:'again'}),row({...first,id:'loose'}),row({...first,id:'essay',question_id:'written'})]
  const {sets,state}=await setup(page,first,rows)
  await page.goto('/bank')
  await link(page,'讲义专项').click()
  await expect(page.getByRole('heading',{name:'讲义专项练习'})).toBeVisible()
  await expect(page.locator('.course-tally')).toContainText(/可练 2.*未关联 1.*重复 1/)
  await field(page,'课程').selectOption('提高课')
  await field(page,'老师').selectOption('李老师')
  await field(page,'章节').selectOption('第二讲')
  await field(page,'考点').selectOption('增长量')
  await expect(page.locator('.course-tally')).toContainText('可练 1')
  await btn(page,'全选可练题').click()
  await btn(page,'清空筛选').click()
  await btn(page,'全选可练题').click()
  state.setFailure=1
  await btn(page,'开始专项练习').click()
  await expect(page.getByRole('alert')).toContainText('无法连接')
  state.setFailure=0
  await btn(page,'开始专项练习').click()
  await expect(page).toHaveURL(/practice\/lesson-task/)
  expect(sets[0]).toEqual(sets[1])
  expect(sets[0].items.map((s:any)=>s.example_id)).toEqual([example,'two','again'])
})

test('听讲标签和实际接触不同，标为未听仍显示已听，版本冲突保留选择，可查看累计统计',async({page})=>{
  const {state,labels,sets}=await setup(page,eligible)
  await page.goto(course+'?material=guide')
  await btn(page,'标记听讲').click()
  await field(page,'听讲状态').selectOption('unseen')
  await btn(page,'保存听讲状态').click()
  await expect(page.locator('.course-catalog')).toContainText('听过讲解')
  expect(labels).toEqual([{base_revision:1,exposure:'unseen'}])
  await btn(page,'全选可练题').click()
  state.setFailure=409
  await btn(page,'开始专项练习').click()
  await expect(page.getByRole('alert')).toContainText('请重新核对版本')
  expect(sets[0].items[0]).toEqual({example_id:example,revision:2,question_id:q.id})
  await expect(page.locator('.course-tally')).toContainText('已选 1')
  await expect(page.getByText(/未听讲.*独立新题/).first()).toBeVisible()
  await expect(page.locator('.course-stats')).toContainText('其他')
})

test('320 像素长清单按实际课程分页，跨页选题，筛选后本讲义开练不截断也不读全库',async({page})=>{
  const items=Array.from({length:134},(_,i)=>row({...eligible,id:'entry-'+i,material_id:i===133?'other':mid,
    question_id:'question-'+i,material_title:'第二课'.repeat(16),candidate:{...candidate,stem:'原题第 '+i+' 道，'+q.stem.repeat(10)}}))
  const {sets,api}=await setup(page,eligible,items)
  const bankCalls:string[]=[]
  page.on('request',request=>{if(request.url().endsWith('/api/bank/questions'))bankCalls.push(request.url())})
  await page.setViewportSize({width:320,height:640})
  await page.goto(path)
  await link(page,'讲义专项').click()
  await expect(page.getByRole('heading',{name:'讲义专项练习'})).toBeVisible()
  await expect(page.locator('.course-tally')).toContainText('可练 133 题')
  await btn(page,'筛选条件').click()
  await expect(field(page,'章节')).toBeVisible()
  await btn(page,'收起筛选').click()
  await expect(field(page,'章节')).not.toBeVisible()
  expect(await page.locator('.course-catalog li').count()).toBeLessThanOrEqual(60)
  await page.locator('.course-catalog input').first().check()
  await field(page,'前往例题页').selectOption('2')
  await page.locator('.course-catalog input').last().check()
  await expect(page.locator('.course-tally')).toContainText('已选 2')
  await field(page,'搜索讲义例题').fill('原题第 15 道')
  await expect(page.locator('.course-tally')).toContainText('可练 1 题')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
  await expect(btn(page,'按已选开练（2 题）')).toBeEnabled()
  await btn(page,'本讲义开练（全部 133 题）').click()
  await expect(page).toHaveURL(/practice\/lesson-task/)
  await expect(page.getByText(q.stem)).toBeVisible()
  expect(sets[0].items.map((s:S['CourseSelection'])=>s.example_id)).toEqual(items.slice(0,133).map(r=>r.item.id))
  expect(bankCalls).toHaveLength(0)
  expect(api.pageErrors).toEqual([])
})

test('仅本次专项交卷后显示来源统计，同名旧练习不误判，作答前不取候选和成绩',async({page})=>{
  const {stats}=await setup(page)
  const seen:string[]=[]
  page.on('request',r=>{if(r.url().includes('matches')||r.url().includes('publish')||r.url().includes('course-practice/examples'))seen.push(r.url())})
  const task={id:'lesson-task',title:'讲义专项练习',kind:'practice',questions:[{id:q.id,stem:q.stem,options,images:[]}],
    is_course_practice:true as boolean|undefined,attempt_id:null as string|null}
  await page.route('**/api/tasks/lesson-task',r=>r.fulfill({json:{task}}))
  await page.route('**/api/attempts/score',r=>r.fulfill({json:{
    id:'score',task_id:task.id,kind:'practice',answers:{original:'B'},score:0,max_score:1,annotations:[],review:null,review_status:'not_started',
    results:[{question_id:q.id,correct_option_id:'A',outcome:'wrong',explanation:'交卷后讲解',explanation_images:[]}],
  }}))
  await page.goto('/practice/lesson-task')
  await expect(page.getByText(q.stem)).toBeVisible()
  await expect(page.locator('body')).not.toContainText('交卷后讲解')
  expect(stats).toHaveLength(0)
  task.attempt_id='score'
  await page.reload()
  await expect(page.getByText('交卷后讲解')).toBeVisible()
  await expect(page.locator('.course-stats')).toContainText('本次接触与成绩')
  expect(stats[0]).toContain('task_id=lesson-task')
  task.is_course_practice=undefined
  await page.reload()
  await expect(page.getByText('交卷后讲解')).toBeVisible()
  await expect(page.locator('.course-stats')).toHaveCount(0)
  await expect(link(page,'返回讲义专项')).toHaveCount(0)
  expect(stats).toHaveLength(1)
  expect(seen).toHaveLength(0)
})
test('匹配无候选不绑定；原题修改必须先保存，补录手稿重新打开要再次确认',async({page})=>{
  const {state,patches,publishes}=await setup(page)
  state.empty=true
  await testEntry(page)
  await btn(page,'匹配题库').click()
  await expect(page.getByText(/没有可信候选/)).toBeVisible()
  await page.keyboard.press('Escape')
  await field(page,'题干').fill('手稿题干')
  await expect(btn(page,'匹配题库')).toBeDisabled()
  await expect(btn(page,'补录入库')).toBeDisabled()
  await btn(page,'撤销修改').click()
  await btn(page,'确认放弃').click()
  await btn(page,'补录入库').click()
  await field(page,'正确选项').selectOption('B')
  await field(page,'本人核对的解析').fill('本人没写完的讲解')
  await page.getByRole('dialog',{name:'补录入库'}).getByRole('checkbox').check()
  await page.keyboard.press('Escape')
  await page.reload()
  await btn(page,'补录入库').click()
  await expect(field(page,'本人核对的解析')).toHaveValue('本人没写完的讲解')
  await expect(btn(page,'确认补录入库')).toBeDisabled()
  expect(patches).toHaveLength(0)
  expect(publishes).toHaveLength(0)
})

for(const target of ['匹配题库','补录入库'])test(target+'打开期间另一窗口刷新同题版本，保留手稿但重新选择和核实',async({page})=>{
  const {state,publishes,patches}=await setup(page)
  await testEntry(page)
  await btn(page,target).click()
  const dialog=page.getByRole('dialog',{name:target})
  const match=target==='匹配题库'
  const submit=btn(page,match?'确认关联':'确认补录入库')
  if(match)await dialog.getByRole('radio').first().check()
  else{
    await field(page,'正确选项').selectOption('A')
    await field(page,'本人核对的解析').fill('旧版推导手稿')
  }
  await dialog.getByRole('checkbox').check()
  await expect(submit).toBeEnabled()
  state.item={...state.item,revision:2,candidate:{...candidate,stem:'基期为 130，增长 10%，增长量是多少？'}}
  state.matchRevision=2
  const read=page.waitForResponse(r=>r.url().endsWith(base))
  await page.evaluate(()=>{
    const channel=new BroadcastChannel('study-trash-changed')
    channel.postMessage({action:'trash',items:[{kind:'example',id:'other'}]})
    channel.close()
  })
  await read
  await expect(dialog).toContainText('基期为 130')
  await expect(dialog.getByRole('checkbox')).not.toBeChecked({timeout:1400})
  await expect(submit).toBeDisabled()
  if(match){
    await expect(dialog.getByRole('radio')).toHaveCount(2)
    await expect(dialog.locator('input:checked')).toHaveCount(0)
  }else{
    await expect(field(page,'本人核对的解析')).toHaveValue('旧版推导手稿')
    await expect(field(page,'正确选项')).toHaveValue('')
    await expect(dialog).toContainText('重新核对')
  }
  expect(publishes).toHaveLength(0)
  expect(patches).toHaveLength(0)
})

test('组卷响应丢失后刷新，完全相同的选择复用原编号，已确定成功再建则使用新编号',async({page})=>{
  const {sets,state}=await setup(page,eligible)
  const here=course+'?material=guide'
  state.setFailure=1
  await page.goto(here)
  await btn(page,'本讲义开练').click()
  await expect(page.getByRole('alert')).toContainText('无法连接')
  state.setFailure=0
  await page.reload()
  await btn(page,'全选可练题').click()
  await btn(page,'开始专项练习').click()
  await expect(page).toHaveURL(/practice\/lesson-task/)
  expect(sets[1]).toEqual(sets[0])
  await page.goto(here)
  await btn(page,'本讲义开练').click()
  await expect(page).toHaveURL(/practice\/lesson-task/)
  expect(sets[2].id).not.toEqual(sets[0].id)
})

test('成功、明确放弃和确定冲突不遗留旧组卷编号',async({page})=>{
  const {sets,state}=await setup(page,eligible)
  const here=course+'?material=guide'
  await page.goto(here)
  await btn(page,'本讲义开练').click()
  await expect(page).toHaveURL(/practice\/lesson-task/)
  await page.goto(here)
  state.setFailure=409
  await btn(page,'本讲义开练').click()
  await expect(page.getByRole('alert')).toContainText('请重新核对版本')
  await page.reload()
  state.setFailure=1
  await btn(page,'本讲义开练').click()
  await expect(page.getByRole('alert')).toContainText('无法连接')
  await btn(page,'放弃本次重试').click({timeout:1800})
  await page.reload()
  state.setFailure=0
  await btn(page,'本讲义开练').click()
  await expect(page).toHaveURL(/practice\/lesson-task/)
  expect(new Set(sets.map(s=>s.id)).size).toBe(4)
})

test('窄屏听讲统计直达，慢清单首次到齐后只定位一次，后台刷新不抢后续检索焦点',async({page})=>{
  const rows=Array.from({length:60},(_,i)=>row({...eligible,id:'entry-'+i}))
  await setup(page,eligible,rows)
  await page.setViewportSize({width:320,height:640})
  let reads=0
  await page.route('**/api/course-practice/examples',async r=>{
    reads++
    if(reads===1)await new Promise(done=>setTimeout(done,500))
    await r.fulfill({json:{items:rows}})
  })
  await page.goto('/stats?view=course')
  await expect(page.locator('#results')).toBeInViewport()
  expect(reads).toBe(0)
  await page.goto(course+'#results')
  await expect(page.locator('.course-catalog')).toBeAttached()
  await expect(page.locator('#results')).toBeInViewport()
  await expect(page.locator('#results')).toBeFocused()
  const search=field(page,'搜索讲义例题')
  await search.click()
  const response=page.waitForResponse(r=>r.url().endsWith('/course-practice/examples'))
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await response
  await expect(search).toBeFocused()
  await expect(search).toBeInViewport()
})

for(const width of [320,390,1366])test('关闭匹配和补录后焦点退回原按钮，近似数值逐项定位 · '+width,async({page})=>{
  const stem='昨天寄出 18 份，今天寄出 12 份，共计多少份？'
  await setup(page,{...first,candidate:{...candidate,stem}})
  await page.route('**/matches',r=>r.fulfill({json:{revision:1,items:[
    {relation:'similar',score:97.6,options,year:null,reasons:['数字存在变化'],question:{...q,stem:stem.replace('18','14')}},
    {relation:'similar',score:94,options,year:null,reasons:['文字需核对'],question:{...q,id:'qn',stem:stem.replace('昨天','前天')}},
  ]}}))
  await page.setViewportSize({width,height:680})
  await page.goto(url)
  await expect(field(page,'题干')).toHaveValue(stem)
  const trigger=btn(page,'匹配题库')
  await trigger.press('Enter')
  const popup=page.getByRole('dialog',{name:'匹配题库'})
  await expect(popup).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused({timeout:1200})
  await trigger.press('Enter')
  await popup.getByRole('radio').first().check()
  await expect(popup.locator('.match-delta')).toContainText('讲义 18 ↔ 候选 14')
  await expect(popup.locator('.match-delta')).not.toContainText('讲义 12')
  await popup.getByRole('checkbox').check()
  await expect(btn(page,'确认关联')).toBeEnabled()
  await popup.getByRole('radio').last().check()
  await expect(popup.locator('.match-delta')).not.toContainText('↔')
  await expect(popup.getByRole('checkbox')).not.toBeChecked()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Tab')
  const publish=btn(page,'补录入库')
  await expect(publish).toBeFocused()
  await publish.press('Enter')
  await expect(field(page,'本人核对的解析')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(publish).toBeFocused()
})
