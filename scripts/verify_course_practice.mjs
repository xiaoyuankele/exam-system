// Normal browser workflow on synthetic classroom material and a small original question bank.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'

const paper = '2026年合成课堂练习'
const lectureTitle = '数量关系 · 植树与均值'
const secret = '交卷后才显示的课堂推导'
const apiBase = '/course-practice'
const examples = [
  ['阅览室连续四天新增借阅证 6、8、12、14 张，日均新增多少张？', ['8 张','10 张','11 张','12 张'], 'B'],
  ['长 80 米的直路每隔 10 米设置一枚路标，两端都设，共需多少枚？', ['7 枚','8 枚','9 枚','10 枚'], 'C'],
  ['自习室的座位如图所示，每个实心点代表一个座位，合计可以坐多少人？', ['170 人','180 人','190 人','200 人'], 'B'],
]

function candidate([stem, values], number) {
  return {stem, options:values.map((text,i) => ({id:'ABCD'[i], text})),
    source_label:'合成讲义', source_number:String(number), evidence:stem, warnings:[], needs_figure:false}
}

async function ok(response) {
  if (!response.ok()) assert.fail('隔离联调 ' + response.status() + ' ' + response.url() + ' ' + (await response.text()).slice(0,200))
  return response.json()
}

async function seed({page,api}) {
  const {request} = page
  const {questions:before} = await api('/bank/questions')
  let text = '# ' + paper + '\n模块: 数量关系\n'
  for (const [i,[stem,values,key]] of examples.slice(0,2).entries()) {
    text += '\n## 第 ' + (i+1) + ' 题 <sub>qid lesson-' + (i+1) + ' · 数量计算</sub>\n\n' + stem + '\n\n'
    for (const [j,value] of values.entries()) text += '- **' + 'ABCD'[j] + '**. ' + value + '\n'
    text += '\n**答案**：' + key + '\n\n**解析**\n' + secret + String(i) + '\n'
  }
  const preview = await ok(await request.post('/api/bank/imports/preview', {
    headers:{'Content-Type':'text/markdown'}, data:Buffer.from(text)
  }))
  assert.deepEqual(preview.issues, [])
  assert.equal((await ok(await request.post('/api/bank/imports/' + preview.id + '/commit'))).added, 2)
  const {questions} = await api('/bank/questions')
  assert.equal(questions.length, before.length+2)
  const bank = questions.filter(q => q.paper === paper).sort((a,b) => a.number-b.number)
  assert.equal(bank.length,2)
  const lesson = await page.context().newPage()
  let pdf
  try {
    const seats = '<div style="font:10px/12px monospace">' + ('● '.repeat(15) + '<br>').repeat(12) + '</div>'
    await lesson.setContent('<!doctype html><meta charset="utf-8"><style>section{break-after:page}</style>' +
      examples.map(([stem,values],i)=>'<section><h2>练习 '+(i+1)+'</h2><p>'+stem+'</p>' +
        (i===2 ? seats : '') + '<p>'+values.join('　')+'</p></section>').join(''))
    pdf = await lesson.pdf({format:'A4'})
  } finally {
    await lesson.close()
  }
  const course = await ok(await request.post('/api/materials', {
    params:{filename:lectureTitle + '.pdf',module:'数量关系'},
    headers:{'Content-Type':'application/octet-stream'}, data:pdf
  }))
  // A second packet containing one of the same bank questions.
  const extra = await page.context().newPage()
  let comparison
  try {
    await extra.setContent('<!doctype html><meta charset="utf-8"><h1>同题对照</h1><p>' + examples[0][0] + '</p>')
    comparison = await ok(await request.post('/api/materials', {
      params:{filename:'借阅证对照页.pdf',module:'数量关系'},
      headers:{'Content-Type':'application/octet-stream'}, data:await extra.pdf({format:'A4'})
    }))
  } finally {
    await extra.close()
  }
  await ok(await request.post('/api/materials/'+comparison.id+'/questions',{data:{
    page:1, candidate:candidate(examples[0],1), question_id:bank[0].id,
  }}))
  const root = '/materials/'+course.id
  await ok(await request.patch('/api'+root, { data:{
    base_revision:course.metadata_revision,course:'基础计算',teacher:'课堂样例老师',chapter:'第一课 · 计数',
  }}))
  const items=[]
  for (const [i,q] of examples.entries()) {
    const result = await ok(await request.post('/api'+root+'/questions', {data:{
      page:i+1,candidate:{...candidate(q,i+1),needs_figure:i===2},question_id:i===1 ? bank[1].id : null
    }}))
    items.push(result.item)
  }
  const path = item => root + '/questions/' + item.id
  const match = (await api(path(items[0]) + '/matches')).items[0]
  assert.equal(match.question.id,bank[0].id)
  assert.equal(match.year,2026)
  assert.equal(match.relation,'exact')
  assert(!JSON.stringify(match).includes(secret))
  assert(!('answer' in match.question))
  assert.equal((await api(root+'/questions')).items[0].question_id,null)
  const alter = candidate(examples[0],4)
  alter.stem = alter.stem.replace('14 张','18 张')
  const changed = (await ok(await request.post('/api'+root+'/questions', {data:{
    page:3,candidate:alter,question_id:null
  }}))).item
  const similar = (await api(path(changed)+'/matches')).items[0]
  assert.equal(similar.relation,'similar')
  assert.equal(similar.question.id,bank[0].id)
  return { root, course, bank, items, path, changed }
}

const location = item => '/materials/'+item.material_id+'?position='+item.page+'&example='+item.id

async function enrollFromLesson({api,page,visit,button,link,expect}, {items, path, bank, course, changed}) {
  const dialog = name => page.getByRole('dialog',{name,exact:true})
  const input = name => page.getByLabel(name,{exact:true})
  const match = dialog('匹配题库')
  await visit(location(changed))
  await expect(input('题干')).toHaveValue(changed.candidate.stem)
  await button('匹配题库').click()
  await match.getByRole('radio').first().check()
  await expect(match).toContainText('讲义 18 ↔ 候选 14')
  await expect(button('确认关联')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(button('匹配题库')).toBeFocused()
  await button('关闭提题').click()
  await visit(location(items[0]))
  await expect(input('题干')).toHaveValue(items[0].candidate.stem)
  await button('匹配题库').click()
  await expect(match).toContainText(paper)
  await expect(match).not.toContainText(secret)
  await expect(match.getByRole('radio',{checked:true})).toHaveCount(0)
  await match.getByRole('radio').first().check()
  await expect(button('确认关联')).toBeDisabled()
  await match.getByRole('checkbox').check()
  await button('确认关联').click()
  await expect(match).toHaveCount(0)
  const current = async item => (await api('/materials/' + item.material_id + '/questions')).items.find(q=>q.id===item.id)
  await expect.poll(async () => (await current(items[0])).question_id).toBe(bank[0].id)
  await button('关闭提题').click()
  await visit(location(items[2]))
  await expect(input('题干')).toHaveValue(items[2].candidate.stem)
  const desk = dialog('提取例题')
  await expect(desk.getByLabel('PDF 第 3 页',{exact:true})).toBeVisible()
  await desk.getByRole('button',{name:'截取本页',exact:true}).click()
  const region = desk.getByRole('region',{name:/框选截图范围/})
  await expect(region).toBeVisible()
  await region.press('Enter')
  const board = dialog('手绘画板')
  await expect(board.getByLabel('截图保存到')).toHaveValue('example')
  await expect(board.getByLabel('选择同页例题')).toHaveValue(items[2].id)
  await board.getByRole('button',{name:'文字',exact:true}).click()
  await board.getByLabel('画板文字').fill('手绘标记不应出现在正式题面')
  await board.locator('canvas').click()
  await board.getByRole('button',{name:'关联例题',exact:true}).click()
  await expect(board).toHaveCount(0)
  const [figure] = (await api('/artworks?kind=example&id='+items[2].id)).items
  const original = await (await page.request.get(figure.original_url)).body()
  const preview = await (await page.request.get(figure.preview_url)).body()
  assert(!original.equals(preview))
  const publish = dialog('补录入库')
  await button('补录入库').click()
  await publish.getByRole('combobox',{name:/正确选项/}).selectOption('B')
  await input('本人核对的解析').fill(secret)
  for(const [name,value] of [['模块','数量关系'],['分类','基础计算'],['考点','乘法计数']]) {
    await publish.getByLabel(name,{exact:true}).fill(value)
  }
  await expect(button('确认补录入库')).toBeDisabled()
  await publish.getByRole('radio',{name:/原图/}).check()
  await expect(publish.getByRole('img',{name:'本题未批注原图'})).toHaveAttribute('src',figure.original_url)
  await publish.getByRole('checkbox').check()
  const pending = page.waitForRequest(r=>r.url().endsWith(path(items[2])+'/publish') && r.method()==='POST')
  await button('确认补录入库').click()
  const sent = await pending
  await expect(publish).toHaveCount(0)
  const saved = await current(items[2])
  assert(saved.question_id && saved.exposure==='known')
  const repeat = await ok(await page.request.post(sent.url(),{data:sent.postDataJSON()}))
  assert.equal(repeat.question_id,saved.question_id)
  assert(repeat.existing)
  await expect(dialog('提取例题')).not.toContainText(secret)
  await button('关闭提题').click()
  await visit('/bank')
  await link('讲义专项').click()
  await expect(page.getByRole('heading',{name:'讲义专项练习'})).toBeVisible()
  for(const [name,value] of [['课程','基础计算'],['老师','课堂样例老师'],['章节','第一课 · 计数'],['考点','乘法计数']]) {
    await input(name).selectOption({label:value})
  }
  const rows = page.locator('.course-catalog li')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText(examples[2][0])
  await button('全选可练题').click()
  await expect(page.locator('.course-tally')).toContainText('已选 1')
  // Opening a lecture gets a fresh selection. Filters must not change the original page order.
  const hits = []
  const trace = req => { if(new URL(req.url()).pathname==='/api/bank/questions') hits.push(req.method()) }
  page.on('request', trace)
  await visit('/course-practice?material='+encodeURIComponent(course.id))
  await expect(rows).toHaveCount(4)
  for(const [i,state,label] of [[0,'taught','听过讲解'],[1,'unseen','未听讲']]) {
    const row = rows.filter({hasText:examples[i][0]})
    await row.getByRole('button',{name:'标记听讲'}).click()
    await input('听讲状态').selectOption(state)
    await button('保存听讲状态').click()
    await expect(dialog('标记听讲')).toHaveCount(0)
    await expect(row).toContainText(label)
  }
  page.off('request',trace)
  assert.deepEqual(hits,[], '讲义清单无需下载完整题库')
  const waiting = page.waitForRequest(r=>r.url().includes('/api/course-practice/sets/') && r.method()==='PUT')
  await button('本讲义开练').click()
  const submit = await waiting
  await expect(page).toHaveURL(/\/practice\//)
  const selected = submit.postDataJSON()
  assert.deepEqual(selected.items.map(v=>v.example_id),items.map(v=>v.id))
  const answer = await ok(await page.request.put(submit.url(),{data:selected}))
  assert.equal(answer.count,3)
  assert.equal(new URL(page.url()).pathname,'/practice/'+answer.task_id)
  return {taskId:answer.task_id,original}
}

async function answerLesson({api, page, visit, button, role, expect}, {taskId,original}) {
  const info = await api('/tasks/'+taskId)
  const task = info.task
  assert.equal(task.is_course_practice,true)
  assert(!JSON.stringify(info).includes(secret))
  assert.deepEqual(task.questions.map(q=>q.stem.replace('[[image:1]]','').trim()), examples.map(q=>q[0]))
  const imageUrl = task.questions[2].images[0].url
  assert(imageUrl.startsWith('/api/questions/'))
  assert((await (await page.request.get(imageUrl)).body()).equals(original),
    '正式题必须使用本人确认的未批注底图')
  for(const q of task.questions) {
    assert(!q.correct_option_id && !q.explanation && !q.reference_answer)
  }
  await visit('/practice/'+taskId)
  for(const [i,[stem,values,key]] of examples.entries()) {
    await expect(page.locator('main')).toContainText(stem)
    await expect(page.locator('main')).not.toContainText(secret)
    await role('radio',values['ABCD'.indexOf(key)]).check()
    await button('独立作答').click()
    if (i<examples.length-1) await button('下一题').click()
  }
  const afterLock = []
  let sent = false
  const watch = req => {
    if(req.method()!=='PUT') return
    const path = new URL(req.url()).pathname
    if(path.endsWith('/'+taskId+'/submission')) sent = true
    if(sent && path.includes('/'+taskId+'/decisions/')) afterLock.push(path)
  }
  page.on('request',watch)
  await button('正式交卷').click()
  await button('确认交卷').click()
  await expect(role('heading','本次成绩')).toBeVisible()
  const breakdown = page.getByRole('region',{name:'本次接触与成绩'})
  await expect(breakdown.locator('dd')).toHaveCount(3)
  for (const dd of await breakdown.locator('dd').all()) await expect(dd).toContainText('答对 1 / 1 题次')
  page.off('request',watch)
  assert(sent)
  assert.deepEqual(afterLock,[])
  const attempt = (await api('/attempts')).attempts.find(a=>a.task_id === taskId)
  assert.equal(attempt.score,3)
  assert.equal(attempt.max_score,3)
  const detail = await api('/attempts/'+attempt.id)
  assert(JSON.stringify(detail).includes(secret))
  const stats = () => api(apiBase+'/stats?task_id='+taskId)
  const totals = await stats()
  for(const key of ['taught','independent','other']) {
    assert.deepEqual(totals[key],{total:1,correct:1,unanswered:0})
  }
  await page.reload()
  await expect(role('heading','本次成绩')).toBeVisible()
  return {detail,stats,totals}
}

export async function verifyCoursePractice(ctx) {
  const {api,page} = ctx
  const old = await api('/attempts')
  const data = await seed(ctx)
  const task = await enrollFromLesson(ctx,data)
  const {detail,stats,totals} = await answerLesson(ctx,task)
  const source = (await api(data.root+'/questions')).items.find(item=>item.id===data.items[1].id)
  await ok(await page.request.put('/api'+apiBase+'/exposures/'+source.id,
    {data:{base_revision:source.revision,exposure:'taught'}}))
  assert.deepEqual(await stats(),totals,'事后听课不影响原先的独立首答')
  assert.deepEqual(await api('/attempts/'+detail.id),detail)
  assert.deepEqual((await api('/attempts')).attempts.filter(a=>a.id!==detail.id),old.attempts)
  const list = (await api(apiBase+'/examples')).items.filter(e=>e.item.material_id===data.course.id)
  assert.equal(list.length,4)
  assert.equal(list.filter(row=>row.question_type==='single').length,3)
  assert.equal(list.filter(row=>row.paper===paper).length,2)
  assert.equal(list.find(row=>row.item.id===data.changed.id).question_type,null)
  assert(list.every(e=>e.course==='基础计算' && e.teacher==='课堂样例老师' && e.chapter==='第一课 · 计数'))
  assert.equal(list.find(e=>e.item.id===data.changed.id).item.question_id,null)
  await ctx.link('返回讲义专项').click()
  await page.getByLabel('搜索讲义例题').fill(examples[0][0])
  await ctx.expect(page.locator('.course-catalog li')).toHaveCount(2)
  await ctx.button('全选可练题').click()
  const waiting = page.waitForRequest(r=>r.method()==='PUT' && r.url().includes('/api/course-practice/sets/'))
  await ctx.button('开始专项练习').click()
  const submit = await waiting
  await ctx.expect(page).toHaveURL(/\/practice\//)
  const merged = await ok(await page.request.put(submit.url(),{data:submit.postDataJSON()}))
  assert.equal(merged.count,1)
  assert.equal(merged.duplicates,1)
  await ctx.expect(page).toHaveURL(new RegExp('/practice/'+merged.task_id))
  const {task:retry} = await api('/tasks/'+merged.task_id)
  assert.equal(retry.questions.length,1)
  assert.equal(retry.questions[0].id,data.bank[0].id)
  assert.deepEqual(await stats(),totals)
  await ctx.visit('/stats')
  await ctx.link('听讲与独立新题').click()
  const overview = page.getByRole('region',{name:'累计接触与成绩'})
  await ctx.expect(overview).toBeVisible()
  const overall = await api(apiBase+'/stats')
  for(const [key,label] of [['taught','听过讲解'],['independent','独立新题'],['other','其他']]) {
    const row = overview.locator('dl > div').filter({hasText:label})
    await ctx.expect(row).toContainText('答对 '+overall[key].correct+' / '+overall[key].total+' 题次')
  }
  console.log('通过。匹配、改编、补题、讲义筛选、跨讲义同题去重、交卷保密、三种成绩与原答保护。')
}
