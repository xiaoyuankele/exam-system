import { expect, test, type Page } from '@playwright/test'
import { mockApi, confirmSubmission } from './fixtures'
import type { Capture, CaptureInput, CaptureResolveItem } from '../src/api'

const day = '2026-12-16'
const base = '/api/learning/captures'
const sentence = '为什么这里要除以上一期？'
const context = { kind: 'manual' as const }
const suggestion = { module: '资料分析', concept: '比较基准', kind: 'question' as const,
  content: sentence, reason: '同模块名称匹配', origin: 'rule' as const }
const make = (id: string, text = sentence): Capture => ({
  id, day, text, context, status: 'pending', version: 1, created_at: day + 'T01:05:00Z',
  attachment_kind: null, extracted_text: '', suggestions: [{ ...suggestion, content: text }],
  duplicate_of: null, concept_ids: [], notice: '',
})
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const input = (page: Page) => page.getByRole('textbox', { name: '速记原话' })
const dialog = (page: Page) => page.getByRole('dialog')
const inbox = (page: Page) => page.getByRole('link', { name: '速记收件箱', exact: true })

async function setup(page: Page, items: Capture[] = []) {
  const api = await mockApi(page)
  const puts: { id: string, body: CaptureInput }[] = []
  const batches: CaptureResolveItem[][] = []
  const reads: URLSearchParams[] = []
  const controls = { failPut: false, conflict: false }
  await page.route(url => url.pathname.startsWith(base), route => {
    const req = route.request()
    const { pathname, searchParams } = new URL(req.url())
    const id = pathname.slice(base.length + 1)
    if (req.method() === 'PUT') {
      const body: CaptureInput = req.postDataJSON()
      puts.push({ id, body })
      if (controls.failPut) return route.abort()
      const item = { ...make(id, body.text), day: body.day, context: body.context ?? context, attachment_kind: body.attachment?.kind ?? null }
      items.unshift(item)
      return route.fulfill({ json: item })
    }
    if (req.method() === 'POST' && id === 'resolve') {
      const actions: CaptureResolveItem[] = req.postDataJSON().items
      batches.push(actions)
      if (controls.conflict) return route.fulfill({ status: 409, json: { code: 'stale_capture', message: '速记已更新。' } })
      const changed = actions.map(action => {
        const item = items.find(row => row.id === action.id)!
        expect(action.version).toBe(item.version)
        item.version++
        item.status = action.action === 'file' ? 'filed' : action.action === 'restore' ? 'pending' : 'skipped'
        item.concept_ids = item.status === 'filed' ? ['c1'] : []
        item.filed_entries = action.entries ?? []
        return item
      })
      return route.fulfill({ json: { items: changed } })
    }
    if (req.method() === 'GET' && !id) {
      reads.push(searchParams)
      const matches = items.filter(item => (!searchParams.has('status') || searchParams.get('status') === item.status) &&
        (!searchParams.has('day') || searchParams.get('day') === item.day) &&
        (item.text + item.extracted_text).includes(searchParams.get('q') ?? ''))
      return route.fulfill({ json: { items: matches } })
    }
    if (req.method() === 'GET' && items.some(row => row.id === id)) return route.fulfill({ json: items.find(row => row.id === id) })
    return route.fallback()
  })
  return { api, items, puts, batches, reads, controls }
}

test('一句原话失败后关窗和刷新仍能用同一编号保存，按日期与原话找到原件', async ({ page }) => {
  const { api, puts, controls, reads } = await setup(page)
  await page.goto('/learning')
  await button(page, '写速记').click()
  await expect(input(page)).toBeFocused({ timeout: 1600 })
  await input(page).fill(sentence)
  controls.failPut = true
  await input(page).press('Control+Enter')
  await expect(dialog(page).getByRole('alert')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.reload()
  await button(page, '写速记').click()
  await expect(input(page)).toHaveValue(sentence)
  controls.failPut = false
  await button(page, '保存速记').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(puts).toHaveLength(2)
  expect(puts[0]).toEqual(puts[1])
  expect(puts[1].id).toMatch(/^[0-9a-f-]{36}$/)
  expect(puts[1].body).toEqual({ day, context, text: sentence })
  await inbox(page).click()
  await page.reload()
  await page.getByLabel('速记日期').fill(day)
  await page.getByLabel('搜索速记').fill('上一期')
  await expect.poll(() => reads.at(-1)?.get('q')).toBe('上一期')
  expect(reads.at(-1)?.get('day')).toBe(day)
  await expect(page.getByText(sentence, { exact: true }).first()).toBeVisible()
  expect(api.unexpected).toEqual([])
})

test('练习和交卷回看原地记题号与选文，编辑时快捷键不改选，原思路保留', async ({ page }) => {
  const { api, puts } = await setup(page)
  await page.goto('/today')
  await button(page, '下一题').click()
  await page.getByRole('radio', { name: '二' }).check()
  await button(page, '作答思路').click()
  await page.getByLabel('整题思路').fill('先辨认奇偶')
  await page.locator('#question-stem').evaluate(el => {
    const range = document.createRange()
    range.selectNodeContents(el)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)
  })
  await button(page, '本题速记').click({timeout:1600})
  await expect(dialog(page)).toContainText('第 2 题')
  await input(page).pressSequentially('abc')
  await input(page).press('ArrowLeft')
  await button(page, '保存速记').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.getByRole('radio', { name: '二' })).toBeChecked()
  await expect(page.getByLabel('整题思路')).toHaveValue('先辨认奇偶')
  expect(puts[0].body.context).toMatchObject({ kind:'practice', task_id:'practice', question_id:'q2', quote:'下列哪个数是偶数？' })
  expect(JSON.stringify(puts[0])).not.toContain('先辨认奇偶')
  await confirmSubmission(page)
  await page.getByRole('heading', { name: '本次成绩' }).waitFor()
  await button(page, '本题速记').click()
  await input(page).fill('回看原题')
  await button(page, '保存速记').click()
  await expect.poll(()=>puts[1]?.body.context?.kind).toBe('review')
  expect(api.submissions).toHaveLength(1)
  expect(api.pageErrors).toEqual([])
})

test('课段速记自动带入当前原件、精确秒数，原页回链可用', async ({ page }) => {
  const { puts } = await setup(page)
  const material = { id:'m1', kind:'audio', title:'课程一', position:65.25, module:'资料分析', duration_seconds:100,
    url:'/test.mp3', filename:'原件.mp3', transcript_status:'empty', segment_count:0 }
  await page.route('**/api/materials/m1', route=>route.fulfill({json:{material,segments:[],bookmarks:[]}}))
  await page.route('**/test.mp3', route=>route.abort())
  await page.goto('/materials/m1')
  await button(page,'课段速记').click()
  await expect(input(page)).toBeVisible({timeout:1400})
  await input(page).fill('课上的新疑问')
  await button(page,'保存速记').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(puts[0].body.context).toMatchObject({kind:'material',material_id:'m1',position:65.25,module:'资料分析'})
  await page.goto('/learning?view=captures')
  await expect(page.getByRole('link',{name:/课程一/})).toHaveAttribute('href','/materials/m1?position=65.25')
  await page.route('**/api/materials',route=>route.fulfill({json:{materials:[{...material,title:'更新后的课程',module:'数量关系'}]}}))
  await page.reload()
  await expect(page.getByRole('link',{name:/更新后的课程/})).toHaveAttribute('href','/materials/m1?position=65.25')
  await expect(page.getByText(/记录时.*资料分析.*课程一/)).toBeVisible()
  expect(puts).toHaveLength(1)
})

test('今日任务、知识考点与手机全局入口保存对应来源',async({page})=>{
  const { puts } = await setup(page)
  const planItem = { id:'item', day, original_day:day, title:'重新核对比例', minutes:10, status:'todo', activity:'review' }
  await page.route('**/api/plan',route=>route.fulfill({json:{today:day,week_start:'2026-12-14',items:[planItem],stages:[],focuses:[],carryover:[]}}))
  await page.goto('/')
  await button(page,'速记 重新核对比例').click({timeout:1600})
  await input(page).fill('先看分母')
  await button(page,'保存速记').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(puts[0].body.context).toMatchObject({kind:'plan',plan_item_id:'item'})
  await page.setViewportSize({width:320,height:710})
  const topic = { module:'资料分析',topic:'增长量',category:'增长',question:'想想看',history:[],concept_ids:['c'],
    reasons:[],material_bookmarks:[],wrong:0,assisted:0,guess:0,unanswered:0,available:0,correct:0,attempted:0 }
  await page.route('**/api/knowledge',route=>route.fulfill({json:{today:day,topics:[topic]}}))
  await page.goto('/knowledge')
  await page.getByLabel('搜索考点').fill('增长量')
  await button(page,'增长量').click()
  await page.getByRole('heading',{name:'增长量'}).waitFor()
  await button(page,'更多').click()
  await button(page,'随手记').click()
  await input(page).fill('这一步容易混淆')
  await button(page,'保存速记').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(puts[1].body.context).toMatchObject({kind:'knowledge',module:'资料分析',concept:'增长量',concept_id:'c'})
  await expect(button(page,'更多')).toBeFocused()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy()
})

test('跨日补记按原话日期检索，回链跟随任务当前日期和改期后的锚点', async ({page}) => {
  const row = { ...make('note'), day: '2026-12-08', source_plan_day: '2026-12-20',
    context: { kind: 'plan' as const, plan_item_id: 'task', title: '重新核对比例' } }
  const { reads } = await setup(page, [row])
  await page.goto('/learning?view=captures')
  await page.getByLabel('速记日期').fill(row.day)
  await expect.poll(() => reads.at(-1)?.get('day')).toBe(row.day)
  const link = page.getByRole('link', { name: '回到重新核对比例' })
  await expect(link).toHaveAttribute('href', '/plan?day=2026-12-20#item-task', {timeout: 1800})
  row.source_plan_day = '2027-01-05'
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(link).toHaveAttribute('href', '/plan?day=2027-01-05#item-task')
  expect(reads.at(-1)?.get('day')).toBe(row.day)
  await page.goto('/learning?view=captures&capture=note')
  await expect(page.getByRole('article')).toContainText(row.day)
  await expect(link).toHaveAttribute('href', '/plan?day=2027-01-05#item-task')
})

test('从待整理核对规则依据和重复提示，修正拆分并批量确认，已整理只读可回概念',async({page})=>{
  const notes=[make('first'),{...make('again','再试一题'),duplicate_of:'first',suggestions:[{...suggestion,kind:'tip' as const,content:'再试一题'}]}]
  const { batches } = await setup(page,notes)
  await page.route('**/api/learning',r=>r.fulfill({json:{today:day,
    concepts:batches.length?[{id:'c1',concept:'基期量',module:'资料分析',aliases:[]}]:[]}}))
  await page.goto('/learning?view=captures')
  await expect(page.getByText(/可能重复/).first()).toBeVisible({timeout:1600})
  await page.getByRole('checkbox',{name:/选择速记/}).first().check()
  await page.getByRole('checkbox',{name:/选择速记/}).last().check()
  await page.getByRole('button',{name:/批量整理/}).click()
  await expect(dialog(page)).toContainText('同模块名称匹配')
  await dialog(page).getByLabel('概念',{exact:true}).first().fill('基期量')
  await dialog(page).getByRole('button',{name:'拆分一项'}).first().click()
  await dialog(page).getByLabel('内容',{exact:true}).nth(1).fill('先找分母')
  await dialog(page).getByLabel('类型',{exact:true}).nth(1).selectOption('tip')
  await dialog(page).getByLabel('类型',{exact:true}).last().selectOption('reflection')
  expect(batches).toHaveLength(0)
  await button(page,'确认整理').click()
  await expect.poll(()=>batches.length).toBe(1)
  expect(batches[0][0]).toEqual({id:'first',version:1,action:'file',entries:[
    {module:'资料分析',concept:'基期量',kind:'question',content:sentence},
    {module:'资料分析',concept:'基期量',kind:'tip',content:'先找分母'},
  ]})
  expect(batches[0][1].entries?.[0].content).toBe('再试一题')
  await button(page,'已整理').click()
  await expect(page.getByRole('link',{name:/查看概念/}).first()).toHaveAttribute('href',/learning\?concept=c1/)
  await expect(button(page,'整理')).toHaveCount(0)
  await page.reload()
  await button(page,'已整理').click()
  await expect(page.locator('.filed-entries').first()).toContainText(/基期量.*疑问.*技巧.*先找分母/)
  await expect(page.locator('.filed-entries').last()).toContainText('反思')
  await expect(page.locator('.filed-entries').last()).not.toContainText('技巧')
})

test('单独回收学习记录，不给未解析的概念或原件提供跳转，恢复后可回查',async({page})=>{
  const item:Capture={...make('filed'),status:'filed',concept_ids:['c1','gone'],source_missing:true,
    context:{kind:'material',title:'比较讲义',material_id:'gone',position:2}}
  await setup(page,[item])
  let visible=false
  await page.route('**/api/learning',r=>r.fulfill({json:{today:day,
    concepts:visible?[{id:'c1',concept:'基期量',module:'资料分析',aliases:[]}]:[]}}))
  await page.goto('/learning?view=captures&capture=filed')
  const card=page.getByRole('article')
  await expect(card).toContainText('原资料暂不可用')
  await expect(card.getByRole('link')).toHaveCount(0)
  visible=true
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await expect(card.getByRole('link')).toHaveAttribute('href','/learning?concept=c1&day='+day)
  visible=false
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await expect(card.getByRole('link')).toHaveCount(0)
  await expect(card).toContainText(sentence)
  item.context={kind:'knowledge',module:'资料分析',concept:'原考点'}
  item.concept_ids=[]
  await page.reload()
  await expect(card).toContainText('原考点')
  await expect(card.getByRole('link')).toHaveCount(0)
})

test('跳过与恢复独立于学习日志，冲突保留本人改稿，重读核对后按最新版本提交',async({page})=>{
  const note=make('one')
  const { batches, controls } = await setup(page,[note])
  await page.goto('/learning?view=captures')
  await button(page,'跳过').click({timeout:1600})
  await button(page,'已跳过').click()
  await button(page,'恢复').click()
  await button(page,'待整理').click()
  await button(page,'整理').click()
  const field=dialog(page).getByLabel('概念',{exact:true})
  await field.fill('纠正后的考点')
  controls.conflict=true
  note.version=4
  await button(page,'确认整理').click()
  await expect(dialog(page).getByRole('alert')).toContainText('更新')
  await expect(field).toHaveValue('纠正后的考点')
  await expect(button(page,'确认整理')).toBeDisabled()
  controls.conflict=false
  await button(page,'读取最新版本').click()
  await button(page,'保留修改并核对新版').click()
  await expect(field).toHaveValue('纠正后的考点')
  await button(page,'确认整理').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(batches.map(b=>[b[0].action,b[0].version])).toEqual([['skip',1],['restore',2],['file',3],['file',4]])
})

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
test('截图可粘贴、单独保存，失败后刷新保留附件与编号，识别失败仍可手工整理和重试',async({page})=>{
  const { puts,items,controls }=await setup(page)
  await page.route('**/api/learning/captures/*/attachment',route=>route.fulfill({contentType:'image/png',body:png}))
  let analyzed=0
  await page.route('**/api/learning/captures/*/analyze',route=>{
    const item=items[0]
    expect(route.request().postDataJSON()).toEqual({version:item.version})
    item.version++
    analyzed++
    item.extracted_text='辨认题目条件'
    item.suggestions=analyzed===1?[]:[{...suggestion,content:'辨认题目条件',origin:'model'}]
    item.notice=analyzed===1?'模型未就绪，已保留识别文字。':''
    return route.fulfill({json:item})
  })
  await page.goto('/learning')
  await button(page,'写速记').click()
  await input(page).evaluate((el,bytes)=>{
    const transfer=new DataTransfer()
    transfer.items.add(new File([new Uint8Array(bytes)],'pasted.png',{type:'image/png'}))
    el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,clipboardData:transfer,cancelable:true}))
  },[...png])
  await expect(dialog(page).getByRole('img')).toBeVisible({timeout:1300})
  controls.failPut=true
  await button(page,'保存速记').click()
  await expect(dialog(page).getByRole('alert')).toBeVisible()
  await page.reload()
  await button(page,'写速记').click()
  await expect(dialog(page).getByRole('img')).toBeVisible()
  controls.failPut=false
  await button(page,'保存速记').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(puts[0]).toEqual(puts[1])
  expect(puts[1].body.attachment).toEqual({kind:'image',mime:'image/png',data_base64:png.toString('base64')})
  expect(analyzed).toBe(0)
  await inbox(page).click()
  await button(page,'本机分析').click()
  await expect(page.getByText(/模型未就绪/).first()).toBeVisible()
  await button(page,'整理').click()
  await expect(dialog(page).getByLabel('内容')).toHaveValue('辨认题目条件')
  await page.keyboard.press('Escape')
  await button(page,'重试分析').click()
  await expect(page.getByText(/本机建议/)).toBeVisible()
  expect(analyzed).toBe(2)
})

test('只有主动录音才申请麦克风，拒绝后可选音频，超限保留文字',async({page})=>{
  const { puts }=await setup(page)
  await page.addInitScript(()=>{
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{
      sessionStorage.setItem('requested','yes')
      throw new DOMException('Denied','NotAllowedError')
    }})
  })
  await page.goto('/learning')
  await page.keyboard.press('Control+Shift+s')
  await input(page).fill('我听到的原话')
  expect(await page.evaluate(()=>sessionStorage.getItem('requested'))).toBeNull()
  await button(page,'开始录音').click({timeout:1200})
  await expect(dialog(page).getByRole('alert')).toContainText('麦克风')
  await page.getByLabel('选择截图').setInputFiles({name:'large.png',mimeType:'image/png',buffer:Buffer.alloc(10*1024*1024+1)})
  await expect(dialog(page).getByRole('alert')).toContainText('10 MiB')
  await expect(input(page)).toHaveValue('我听到的原话')
  const audio=Buffer.from('wav-fixture')
  await page.getByLabel('选择音频').setInputFiles({name:'on-device.wav',mimeType:'audio/wav',buffer:audio})
  await expect(dialog(page).locator('audio')).toBeVisible()
  await button(page,'保存速记').click()
  await expect.poll(()=>puts[0]?.body.attachment).toEqual({kind:'audio',mime:'audio/wav',data_base64:audio.toString('base64')})
  expect(puts[0].body.text).toBe('我听到的原话')
})

test('录音完成释放麦克风，保存后没有草稿残留，窄屏可操作',async({page})=>{
  const {puts}=await setup(page)
  await page.addInitScript(()=>{
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{
      const audio = new AudioContext()
      const source = audio.createOscillator()
      const out = audio.createMediaStreamDestination()
      source.connect(out)
      source.start()
      Object.assign(window,{testStream:out.stream})
      return out.stream
    }})
  })
  await page.setViewportSize({width:320,height:680})
  await page.goto('/learning')
  await button(page,'写速记').click()
  await button(page,'开始录音').click({timeout:1300})
  await expect(button(page,'保存速记')).toBeDisabled()
  await expect(page.getByText(/录音中 · [1-9]/)).toBeVisible()
  await button(page,'停止录音').click()
  await expect(dialog(page).locator('audio')).toBeVisible()
  expect(await page.evaluate(()=>(window as any).testStream.active)).toBe(false)
  expect(await dialog(page).evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
  await button(page,'保存速记').click()
  await expect.poll(()=>puts[0]?.body.attachment?.kind).toBe('audio')
  await button(page,'写速记').click()
  await expect(dialog(page).locator('audio')).toHaveCount(0)
})

test('浏览器不能安全暂存附件时提示刷新风险，关闭弹窗仍可在当前页面重试', async ({page}) => {
  const { puts } = await setup(page)
  await page.addInitScript(() => Object.defineProperty(navigator, 'locks', {value: undefined}))
  await page.goto('/learning')
  await button(page, '写速记').click()
  await page.getByLabel('选择截图').setInputFiles({ name: '图.png', mimeType: 'image/png', buffer: png })
  await input(page).fill('这里的比例怎么算？')
  await expect(dialog(page)).toContainText('刷新前请先保存', {timeout: 1800})
  await expect(dialog(page)).not.toContainText('刷新后恢复')
  await page.keyboard.press('Escape')
  await button(page, '写速记').click()
  await expect(dialog(page)).toContainText('刷新前请先保存')
  await button(page, '保存速记').click()
  await expect.poll(() => puts[0]?.body.attachment?.data_base64).toBe(png.toString('base64'))
})

test('清理过期附件只处理失联副本，另一活动标签页保存与放弃后释放原件',async({page,context:browser})=>{
  await setup(page)
  await page.goto('/learning')
  await button(page,'写速记').click()
  const loadKeys = () => page.evaluate(async () => {
    return new Promise<string[]>((resolve,reject)=>{
      const r=indexedDB.open('study-note-drafts',1)
      r.onupgradeneeded=()=>r.result.createObjectStore('media')
      r.onerror=()=>reject(r.error)
      r.onsuccess=()=>{
        const db=r.result
        const tx=db.transaction('media','readonly')
        const get=tx.objectStore('media').getAllKeys()
        tx.oncomplete=()=>{db.close();resolve(get.result.map(String))}
      }
    })
  })
  await page.getByLabel('选择截图').setInputFiles({name:'图.png',mimeType:'image/png',buffer:png})
  await expect(dialog(page).getByRole('img')).toBeVisible()
  await expect(button(page,'保存速记')).toBeEnabled()
  const keys=await loadKeys()
  expect(keys).toHaveLength(1)
  await page.keyboard.press('Escape')
  await page.evaluate(()=>new Promise<void>((resolve,reject)=>{
    const r=indexedDB.open('study-note-drafts',1)
    r.onerror=()=>reject(r.error)
    r.onsuccess=()=>{
      const db=r.result
      const tx=db.transaction('media','readwrite')
      tx.objectStore('media').put(new Blob(['expired']),'1000-old')
      tx.oncomplete=()=>{db.close();resolve()}
    }
  }))
  const other=await browser.newPage()
  await setup(other)
  await other.addInitScript(()=>{const original=Date.now;Date.now=()=>original()+48*3600*1000})
  await other.goto('/learning')
  await button(other,'写速记').click()
  await expect.poll(loadKeys,{timeout:1800}).toEqual(keys)
  await other.close()
  await page.reload()
  await button(page,'写速记').click()
  await expect(dialog(page).getByRole('img')).toBeVisible()
  await button(page,'放弃草稿').click()
  await expect.poll(loadKeys).toEqual([])
})
