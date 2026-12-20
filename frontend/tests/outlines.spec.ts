import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './fixtures'

const root = '/api/learning/outlines'
const url = '/learning?view=outlines'
const file = { name: '比较与增长 #1.mm', mimeType: 'application/x-freemind', buffer: Buffer.from(
  '<map version="1.0.1"><node ID="n1" TEXT="速算"><node ID="n2" TEXT="比较"><node ID="n3" TEXT="增长率">'
  + '<richcontent TYPE="NOTE"><html><body><p>先找分母 &amp;lt;b&amp;gt;原文&amp;lt;/b&amp;gt;</p></body></html></richcontent>'
  + '</node></node></node></map>') }
const doc = { id: 'book', title: '速算', version: 2, node_count: 3, updated_at: '2026-12-20T01:00:00Z' }
const nodes = [
  { id: 'n1', depth: 0, title: '速算', path: '速算', note: '', concept_id: 'c' },
  { id: 'n2', parent_id: 'n1', depth: 1, title: '比较', path: '速算 / 比较', note: '' },
  { id: 'n3', parent_id: 'n2', depth: 2, title: '增长率', path: '速算 / 比较 / 增长率', note: '先找分母 <b>原文</b>' },
]
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const upload = (page: Page) => page.getByLabel('选择大纲文件')
const dialog = (page: Page) => page.getByRole('dialog')
async function setup(page: Page) {
  const api = await mockApi(page)
  const state = { status: 'new', previews: [] as (string|null)[], links: [] as unknown[], commits: 0, stale: false, linked: '' }
  await page.route('**/api/learning', r => r.fulfill({ json: { today: '2026-12-20', concepts: [
    {id:'c',module:'资料分析',concept:'比较基准',records:[],aliases:[],practices:[],links:[],reflection:'',suggestion:{action:'link',reason:'关联真题'}},
  ] } }))
  await page.route(u => u.pathname.startsWith(root), r => {
    const req = r.request()
    const {pathname,searchParams} = new URL(req.url())
    const path = pathname.slice(root.length)
    if (!path) return r.fulfill({json:{items:state.status==='new' && !state.commits?[]:[doc]}})
    if (path === '/preview') {
      expect(req.method()).toBe('POST')
      expect(searchParams.get('filename')).toBe(file.name)
      expect(req.postDataBuffer()).toEqual(file.buffer)
      const target = searchParams.get('document_id')
      state.previews.push(target)
      const status = target==='new'?'new':target==='book'?'update':state.status
      return r.fulfill({json:{id:'tmp', title: doc.title, status, document_id: status==='new'?null:'book',
        base_version:status==='new'?0:2,candidates:[doc],issues:status==='choose'?['请核对目标文档']:[],
        changes:status==='new'?nodes.map(n=>({...n,node_id:n.id,kind:'added'})):[
          {node_id:'n2',kind:'modified',title:'比较',path:'速算 / 比较',old_title:'旧标题',old_path:'速算 / 旧标题',old_note:'原有批注',note:'新批注'},
          {node_id:'n3',kind:'moved',title:'增长率',path:'速算 / 比较 / 增长率',old_path:'速算 / 增长率'},
          {node_id:'n4',kind:'deleted',title:'移除的例子',path:'旧路径'}, {node_id:'n1',kind:'unchanged',title:'速算',path:'速算'},
        ]}})
    }
    if (path === '/previews/tmp/commit') {
      state.commits++
      expect(req.method()).toBe('POST')
      expect(req.postData()).toBeNull()
      return state.stale?r.fulfill({status:409,json:{code:'stale',message:'文档已更新'}}):r.fulfill({json:doc})
    }
    if (path === '/book') {
      const version=Number(searchParams.get('version')||2)
      return r.fulfill({json:{document:{...doc,version},versions:[2,1],nodes:nodes.map(n=>n.id==='n3'?
        {...n,title:version===1?'原增长率':n.title,concept_id:state.linked || null}:n)}})
    }
    if (path === '/book/nodes/n3/concept') {
      const data=req.postDataJSON()
      expect(req.method()).toBe('PUT')
      state.links.push(data)
      if (state.stale) return r.fulfill({status:409,json:{code:'stale',message:'关联版本已变化'}})
      if (data.expected_concept_id !== (state.linked || null)) return r.fulfill({
        status:409,json:{code:'stale_outline_link',message:'其他窗口已经更改关联，请刷新后核对。'},
      })
      state.linked=data.concept_id || (data.concept?'created':'')
      return r.fulfill({json:{...nodes[2],concept_id:state.linked || null}})
    }
    return r.fallback()
  })
  return {api,state}
}

test('从学习中心选择大纲，按原始字节预览，可取消后再确认并逐层阅读检索', async ({page})=>{
  const {api,state}=await setup(page)
  await page.goto('/learning')
  await page.getByRole('link',{name:'幕布大纲'}).click({timeout:2200})
  await expect(upload(page)).toHaveAttribute('accept',/^\.mm,.*\.opml,.*\.md/)
  await expect(page.getByText(/^FreeMind（\.mm）/)).toBeVisible()
  await upload(page).setInputFiles(file)
  await expect(page.getByText(/新增 3/).first()).toBeVisible()
  await button(page,'取消预览').click()
  expect(state.commits).toBe(0)
  await upload(page).setInputFiles(file)
  await button(page,'确认导入').click()
  await expect(page.getByText('先找分母 <b>原文</b>',{exact:true})).toBeVisible()
  await button(page,'收起 比较').click()
  await expect(page.getByText('增长率',{exact:true})).toHaveCount(0)
  await page.getByLabel('搜索大纲').fill('分母')
  await expect(page.getByText('增长率',{exact:true})).toBeVisible()
  await page.getByLabel('搜索大纲').clear()
  await page.getByLabel('展开层级').selectOption('1')
  await expect(page.getByText('比较',{exact:true})).toHaveCount(0)
  await page.getByLabel('展开层级').selectOption('all')
  await expect(page.getByText('增长率',{exact:true})).toBeVisible()
  expect(state.commits).toBe(1)
  expect(state.previews).toEqual([null,null])
  expect(api.unexpected).toEqual([])
})

test('歧义需手选，核对移动与修改内容，陈旧预览不可覆盖，保留文件可重试或另建',async({page})=>{
  const {state}=await setup(page)
  state.status='choose'
  await page.goto(url)
  await upload(page).setInputFiles(file)
  await expect(page.getByText('请核对目标文档')).toBeVisible()
  await expect(button(page,'确认更新')).toHaveCount(0)
  await page.getByLabel('导入目标').selectOption('book')
  await expect(page.getByText(/原有批注/)).toBeVisible()
  await expect(page.getByText(/新批注/)).toBeVisible()
  await expect(page.getByText('速算 / 增长率',{exact:true})).toBeVisible()
  await expect(page.getByText('移除的例子',{exact:true})).toBeVisible()
  state.stale=true
  await button(page,'确认更新').click()
  await expect(page.getByRole('alert')).toContainText('文档已更新')
  await expect(button(page,'确认更新')).toBeDisabled()
  state.stale=false
  await button(page,'重新预览').click()
  await expect(button(page,'确认更新')).toBeEnabled()
  await page.getByLabel('导入目标').selectOption('new')
  await expect(button(page,'确认导入')).toBeEnabled()
  expect(state.previews).toEqual([null,'book','book','new'])
  expect(state.commits).toBe(1)
})

test('同版、已知历史版和异常文件不误提交，手机可查历史原文且只读',async({page})=>{
  const {state}=await setup(page)
  state.status='duplicate'
  await page.setViewportSize({width:320,height:640})
  await page.goto(url)
  await upload(page).setInputFiles({...file,buffer:Buffer.alloc(5*1024*1024+1)})
  await expect(page.getByRole('alert')).toContainText('5 MiB')
  await upload(page).setInputFiles(file)
  await expect(page.getByText(/相同版本/)).toBeVisible()
  await expect(page.getByRole('button',{name:/确认更新|确认导入/})).toHaveCount(0)
  await button(page,'取消预览').click()
  state.status='historical'
  await upload(page).setInputFiles(file)
  await expect(page.getByText(/不会覆盖/)).toBeVisible()
  await expect(page.getByRole('button',{name:/确认更新|确认导入/})).toHaveCount(0)
  await button(page,'取消预览').click()
  await page.goto(url+'&document=book&version=1&node=n3')
  await expect(page.getByText('原增长率',{exact:true})).toBeVisible()
  await expect(page.getByText(/历史版本.*只读/)).toBeVisible()
  await expect(page.getByRole('button',{name:/关联概念/})).toHaveCount(0)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
  expect(state.commits).toBe(0)
  expect(state.previews).toEqual([null,null])
})

test('大纲节点明确创建、解除或复用已有概念，版本冲突保护当前输入',async({page})=>{
  const {state}=await setup(page)
  state.status='duplicate'
  await page.goto(url+'&document=book')
  await button(page,'关联概念 增长率').click()
  await dialog(page).getByLabel('模块',{exact:true}).fill('资料分析')
  await dialog(page).getByLabel('概念名称').fill('增长率公式')
  state.stale=true
  await button(page,'确认关联').click()
  await expect(dialog(page).getByRole('alert')).toContainText('版本已变化')
  await expect(dialog(page).getByLabel('概念名称')).toHaveValue('增长率公式')
  await expect(button(page,'确认关联')).toBeDisabled()
  await button(page,'关闭').click()
  state.stale=false
  await button(page,'关联概念 增长率').click()
  await dialog(page).getByLabel('模块',{exact:true}).fill('资料分析')
  await dialog(page).getByLabel('概念名称').fill('增长率公式')
  await button(page,'确认关联').click()
  await expect(page.locator('a[href="/learning?concept=created"]')).toBeVisible()
  await button(page,'更改关联 增长率').click()
  await button(page,'解除关联').click()
  await button(page,'关联概念 增长率').click()
  await dialog(page).getByLabel('已有概念').selectOption('c')
  await button(page,'确认关联').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(state.links).toEqual([{version:2,expected_concept_id:null,module:'资料分析',concept:'增长率公式'},
    {version:2,expected_concept_id:null,module:'资料分析',concept:'增长率公式'},
    {version:2,expected_concept_id:'created'},{version:2,expected_concept_id:null,concept_id:'c'}])
})

test('同版节点首次关联后，另一窗口的旧输入不得覆盖，重新核对后可修改', async ({page})=>{
  const {state}=await setup(page)
  state.status='duplicate'
  await page.goto(url+'&document=book')
  await button(page,'关联概念 增长率').click()
  await dialog(page).getByLabel('模块',{exact:true}).fill('资料分析')
  await dialog(page).getByLabel('概念名称').fill('本页输入')
  state.linked='c'
  await button(page,'确认关联').click()
  await expect(dialog(page).getByRole('alert')).toContainText('其他窗口')
  expect(state.links[0]).toMatchObject({version:2,expected_concept_id:null})
  await expect(button(page,'确认关联')).toBeDisabled()
  await expect(dialog(page).getByLabel('概念名称')).toHaveValue('本页输入')
  await button(page,'刷新核对').click()
  await expect(dialog(page).getByLabel('已有概念')).toHaveValue('c')
  await dialog(page).getByLabel('已有概念').selectOption('')
  await expect(dialog(page).getByLabel('概念名称')).toHaveValue('本页输入')
  await button(page,'确认关联').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(state.links[1]).toEqual({version:2,expected_concept_id:'c',module:'资料分析',concept:'本页输入'})
})

test('同一分钟保存的同名同版文档可以从列表与导入目标区分，歧义不默认选中',async({page})=>{
  const {state}=await setup(page)
  state.status='choose'
  const copy={...doc,id:'book2'}
  await page.route('**/api/learning/outlines',r=>r.fulfill({json:{items:[doc,copy]}}))
  await page.goto(url)
  await expect(page.locator('.outline-library a')).toHaveCount(2)
  expect(new Set(await page.locator('.outline-library a').allTextContents()).size).toBe(2)
  await upload(page).setInputFiles(file)
  const target=page.getByLabel('导入目标')
  await expect(target).toHaveValue('')
  await expect(page.getByText('请核对目标文档')).toBeVisible()
  const options=await target.locator('option[value^=book]').allTextContents()
  expect(new Set(options).size).toBe(2)
  expect(state.commits).toBe(0)
})
