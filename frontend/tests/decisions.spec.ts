import { expect, test } from '@playwright/test'
import { confirmSubmission, mockApi } from './fixtures'

for(const fail of [false,true])test('交卷中切换可见性不追加计时请求，'+(fail?'失败后继续计时':'成功后保持定稿'),async({page})=>{
  const api=await mockApi(page)
  await page.clock.install()
  let finish!:()=>void
  const wait=new Promise<void>(resolve=>{finish=resolve})
  const late:number[]=[]
  let sending=false
  await page.route('**/api/tasks/practice/decisions/q1',route=>{
    if(!sending)return route.fallback()
    late.push(route.request().postDataJSON().seconds)
    return route.fulfill({status:409,json:{code:'decisions_locked',message:'作答已定稿'}})
  })
  api.onSubmit=async(route,answers)=>{
    sending=true
    await wait
    if(fail){
      sending=false
      return route.fulfill({status:503,json:{message:'交卷未完成'}})
    }
    api.savedAnswers=answers
    return route.fulfill({json:{attempt_id:'result'}})
  }
  await page.goto('/today')
  await page.getByRole('radio',{name:'圆形'}).check()
  await page.clock.fastForward(920)
  await confirmSubmission(page)
  await expect.poll(()=>sending).toBe(true)
  const seconds=api.decisions.get('practice/q1')!.seconds!
  const toggle=(hidden:boolean)=>page.evaluate(value=>{
    Object.defineProperty(document,'hidden',{configurable:true,value})
    document.dispatchEvent(new Event('visibilitychange'))
  },hidden)
  await toggle(true)
  await toggle(false)
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')))
  await page.clock.fastForward(2200)
  await toggle(true)
  await toggle(false)
  finish()
  if(fail){
    await expect(page.getByText(/交卷未完成/)).toBeVisible()
    await page.clock.fastForward(2400)
    await toggle(true)
    await expect.poll(()=>api.decisions.get('practice/q1')!.seconds).toBeGreaterThanOrEqual(seconds+2)
  }else await expect(page.getByRole('heading',{name:'本次成绩'})).toBeVisible()
  expect(late).toEqual([])
})

test('逐题记录选择、标记、思路与可见秒数，输入时不翻题，交卷后只读回看', async ({ page }) => {
  const api = await mockApi(page)
  await page.clock.install()
  await page.goto('/today')
  await page.getByRole('button', { name: '排除 A' }).click({ timeout: 2500 })
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0)
  await page.getByRole('button', { name: '待定 A' }).click()
  await expect(page.getByRole('button', { name: '排除 A' })).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('radio', { name: '正方形' }).check()
  await page.getByRole('radio', { name: '圆形' }).check()
  await page.getByRole('button', { name: '作答思路' }).click()
  const note = page.getByLabel('整题思路')
  await note.fill('看边界是否平滑')
  await note.press('ArrowRight')
  await expect(note).toBeVisible()
  await page.getByRole('button', { name: '猜答', exact: true }).click()
  await page.clock.fastForward(4100)
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.clock.fastForward(12000)
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('#question-stem')).toHaveText('下列哪个数是偶数？')
  const saved = api.decisions.get('practice/q1')
  expect(saved).toMatchObject({ selected: 'circle', choices: ['square', 'circle'], confidence: 'guess', uncertain: ['square'], note: '看边界是否平滑' })
  expect(saved!.seconds).toBeGreaterThanOrEqual(4)
  expect(saved!.seconds).toBeLessThan(10)
  await page.getByRole('radio', { name: '二' }).check()
  await confirmSubmission(page)
  await expect(page.getByText('看边界是否平滑')).toBeVisible()
  await expect(page.getByText(/A → B/)).toBeVisible()
  await expect(page.getByRole('button', { name: '排除 A' })).toHaveCount(0)
  expect(api.submissions).toEqual([{ answers: { q1: 'circle', q2: 'two' } }])
  expect(api.unexpected).toEqual([])
})

test('草稿版本冲突保留本地文字，明确载入其他窗口的新版本后才允许写入', async ({ page }) => {
  const api = await mockApi(page)
  const writes: number[] = []
  await page.route('**/api/tasks/practice/decisions/q1', route => {
    const body = route.request().postDataJSON()
    writes.push(body.version)
    if (writes.length === 1) {
      api.decisions.set('practice/q1', { ...body, note: '另一窗口的新内容', selected: 'square',
        choices: ['square'], version: 2, question_id: 'q1' })
      return route.fulfill({ status: 409, json: { code: 'stale_decision', message: '另一窗口修改了这道题' } })
    }
    return route.fallback()
  })
  await page.goto('/today')
  await page.getByRole('button', { name: '作答思路' }).click({ timeout: 2500 })
  await page.getByLabel('整题思路').fill('本地草稿')
  await page.getByRole('button', { name: '下一题' }).click()
  await expect(page.getByRole('alert')).toContainText('另一窗口')
  await expect(page.getByLabel('整题思路')).toHaveValue('本地草稿')
  await expect(page.getByRole('button', { name: '正式交卷' })).toBeDisabled()
  expect(writes).toEqual([0])
  await page.getByRole('button', { name: '载入最新记录' }).click()
  await expect(page.getByRole('radio', { name: '正方形' })).toBeChecked()
  await expect(page.getByLabel('整题思路')).toHaveValue('另一窗口的新内容')
  await page.getByRole('radio', { name: '圆形' }).check()
  await page.getByRole('button', { name: '下一题' }).click()
  await expect(page.locator('#question-stem')).toHaveText('下列哪个数是偶数？')
  expect(writes.at(-1)).toBe(2)
  expect(api.decisions.get('practice/q1')?.choices).toEqual(['square', 'circle'])
  expect(api.submissions).toHaveLength(0)
})

test('作答思路保存失败时阻止交卷，刷新保留草稿并重试同一题', async ({ page }) => {
  const api = await mockApi(page)
  await page.route('**/api/tasks/practice/decisions/q1', route =>
    route.fulfill({ status: 503, json: { message: '决策服务离线' } }), { times: 1 })
  await page.goto('/today')
  await page.getByRole('button', { name: '作答思路' }).click({ timeout: 2500 })
  await page.getByLabel('整题思路').fill('区分圆和方形')
  await confirmSubmission(page)
  await expect(page.getByRole('alert')).toContainText('决策服务离线')
  expect(api.submissions).toHaveLength(0)
  await page.reload()
  await expect(page.getByLabel('整题思路')).toHaveValue('区分圆和方形')
  await confirmSubmission(page)
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  expect(api.decisions.get('practice/q1')?.note).toBe('区分圆和方形')
})

test('作答中另一标签页已交卷，决策锁定时只读取正式结果', async ({ page }) => {
  const api = await mockApi(page)
  await page.route('**/api/tasks/practice/decisions/q1', route => {
    api.savedAnswers = { q1: 'circle' }
    return route.fulfill({ status: 409, json: { code: 'decisions_locked', message: '作答思路已定稿' } })
  })
  await page.goto('/today')
  await page.getByRole('radio', { name: '正方形' }).check()
  await page.getByRole('button', { name: '下一题' }).click()
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  await expect(page.getByRole('radio', { name: '圆形' })).toBeChecked()
  await expect(page.getByRole('radio', { name: '圆形' })).toBeDisabled()
  await expect(page.getByRole('button', { name: '正式交卷' })).toHaveCount(0)
  expect(api.submissions).toHaveLength(0)
  expect(api.unexpected).toEqual([])
})

test('旧窗口交卷前发现其他题的新版本，确认同步后再交卷', async ({ page }) => {
  const api = await mockApi(page)
  await page.goto('/today')
  await page.getByRole('radio', { name: '圆形' }).check()
  api.decisions.set('practice/q2', { question_id: 'q2', version: 1, selected: 'two', choices: ['two'],
    excluded: [], uncertain: [], seconds: 12, confidence: 'unknown', note: '从另一窗口选择' })
  await confirmSubmission(page)
  await expect(page.getByRole('alert')).toContainText('第 2 题')
  expect(api.submissions).toEqual([])
  await page.getByRole('button', { name: '载入最新记录' }).click()
  await page.getByRole('button', { name: '下一题' }).click()
  await expect(page.getByRole('radio', { name: '二' })).toBeChecked()
  await confirmSubmission(page)
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  expect(api.submissions).toEqual([{ answers: { q1: 'circle', q2: 'two' } }])
})

test('交卷核对 GET 后另一窗口新增记录，携带完整版本并在事务冲突后重新核对', async ({ page }) => {
  const api = await mockApi(page)
  const submissions: { answers: Record<string,string>, decision_versions: Record<string,number> }[] = []
  await page.route('**/api/tasks/practice/submission', route => {
    submissions.push(route.request().postDataJSON())
    if (submissions.length > 1) return route.fallback()
    api.decisions.set('practice/q2', { question_id: 'q2', selected: 'two', choices: ['two'], excluded: [], uncertain: [],
      seconds: 5, note: '另一页选二', version: 4, confidence: 'independent' })
    return route.fulfill({ status: 409, json: { code: 'stale_decision', message: '交卷时记录发生变化' } })
  })
  await page.goto('/today')
  await page.getByRole('radio', { name: '圆形' }).check()
  await confirmSubmission(page)
  await expect(page.getByRole('alert')).toContainText('第 2 题', { timeout: 2500 })
  expect(submissions[0].decision_versions).toEqual({ q1: api.decisions.get('practice/q1')!.version })
  await expect(page.getByRole('radio', { name: '圆形' })).toBeChecked()
  await expect(page.getByRole('button', { name: '正式交卷' })).toBeDisabled()
  await page.getByRole('button', { name: '载入最新记录' }).click()
  await confirmSubmission(page)
  await expect(page.getByRole('heading', { name: '本次成绩' })).toBeVisible()
  expect(submissions[1].decision_versions).toEqual({ q1: api.decisions.get('practice/q1')!.version, q2: 4 })
  expect(submissions[1].answers).toEqual({ q1: 'circle', q2: 'two' })
})

test('首次写入成功但响应丢失，先重放原快照，再用已确认版本保存改选和思路', async ({ page }) => {
  const api = await mockApi(page)
  const bodies: Record<string, unknown>[] = []
  await page.clock.install()
  await page.route('**/api/tasks/practice/decisions/q1', route => {
    const body = route.request().postDataJSON()
    bodies.push(body)
    if (bodies.length === 1) {
      api.decisions.set('practice/q1', { ...body, version: 1, question_id: 'q1' })
      return route.abort('connectionreset')
    }
    if (JSON.stringify(body) === JSON.stringify(bodies[0])) {
      return route.fulfill({ json: api.decisions.get('practice/q1') })
    }
    if (body.version !== 1) return route.fulfill({ status: 409, json: { code: 'stale_decision', message: '版本冲突' } })
    return route.fallback()
  })
  await page.goto('/today')
  await page.getByRole('radio', { name: '正方形' }).check()
  await page.clock.fastForward(650)
  const retry = page.getByRole('button', { name: '重试保存思路' })
  await expect(retry).toBeVisible()
  await page.clock.fastForward(650)
  await page.getByRole('radio', { name: '圆形' }).check()
  await page.getByRole('button', { name: '作答思路' }).click()
  await page.getByLabel('整题思路').fill('看清楚是圆形了')
  await page.clock.fastForward(1800)
  await retry.click()
  await expect.poll(() => bodies.length, { timeout: 2500 }).toBe(3)
  expect(bodies[1]).toEqual(bodies[0])
  expect(bodies[2]).toMatchObject({ version: 1, selected: 'circle', choices: ['square','circle'], note: '看清楚是圆形了' })
  expect(Number(bodies[2].seconds)).toBeGreaterThanOrEqual(3)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.reload()
  await expect(page.getByLabel('整题思路')).toHaveValue('看清楚是圆形了')
  await expect(page.getByRole('radio', { name: '圆形' })).toBeChecked()
})
