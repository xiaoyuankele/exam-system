import {test,expect,type Page} from '@playwright/test'
import {readFile} from 'node:fs/promises'
import {unzipSync,strFromU8} from 'fflate'
import {mockApi} from './fixtures'

const mid='guide', id='aa1ff60b-b4b2-40a3-9677-a2631958f1ad'
const path='/materials/'+mid
const apiPath='/api'+path+'/notes/'+id
const url=path+'?note='+id
const note={id,material_id:mid,material_title:'讲义原名',title:'增长率',position:2,day:'2026-12-26',summary:'',
  theory:'',techniques:'',pitfalls:'',questions:'',reflection:'',next_step:'',revision:1,refs:[] as any[],blocks:[] as any[]}
const source={kind:'scratch',id:'sheet-a',module:'',topic:'',position:null,url:'/learning?view=scratch&sheet=sheet-a',
  missing:false,label:'比率手算',excerpt:'这一句不应自动变成正文'}
const topic={...source,kind:'knowledge',id:'',module:'资料分析',topic:'增长率',url:'/knowledge?module=资料分析&topic=增长率',label:'资料分析 · 增长率'}
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
const btn=(page:Page,name:string)=>page.getByRole('button',{name,exact:true})
const field=(page:Page,name:string)=>page.getByLabel(name,{exact:true})
const block=(page:Page)=>page.locator('.write-block')
async function insert(page:Page,name:string) {
  await btn(page,'插入内容').click({timeout:1950})
  await btn(page,name).click()
}
async function save(page:Page) {
  if(await btn(page,'保存笔记').isEnabled())await btn(page,'保存笔记').click()
  await expect(btn(page,'导出 Markdown')).toBeEnabled()
}
async function setup(page:Page,summary='') {
  const api=await mockApi(page)
  const state={current:{...note,summary},fail:false,delay:false,stale:false}
  const versions=[state.current],uploads:any[]=[],writes:any[]=[],external:string[]=[]
  let resume!:()=>void
  const wait=new Promise<void>(resolve=>{resume=resolve})
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/,r=>{external.push(r.request().url());return r.abort()})
  await page.route(u=>u.pathname.startsWith('/api/materials')||u.pathname.startsWith('/api/scratch/'),async r=>{
    const req=r.request(),u=new URL(req.url())
    const json=(data:unknown,status=200)=>r.fulfill({json:data,status})
    if(u.pathname==='/api/materials')return json({materials:[{id:mid,title:note.material_title,kind:'pdf',position:2,segment_count:5}]})
    if(u.pathname.endsWith('/images') && req.method()==='POST'){
      const data=req.postDataJSON()
      uploads.push(data)
      if(state.fail) return r.abort()
      return json({id:'img-1',url:apiPath+'/images/img-1',mime:'image/png',width:1,height:1,size:png.length,existing:uploads.length>1})
    }
    if(u.pathname===apiPath+'/images/img-1'||u.pathname==='/api/scratch/sheet-a/image')return r.fulfill({contentType:'image/png',body:png})
    if(u.pathname.endsWith('/note-sources'))return json({items:[u.searchParams.get('kind')==='knowledge'?topic:source],total:1})
    if(u.pathname.endsWith('/history'))return json({items:versions})
    if(u.pathname===apiPath && req.method()==='GET')return json(state.current)
    if(u.pathname===apiPath && req.method()==='PUT'){
      const input=req.postDataJSON()
      writes.push(input)
      if(state.stale || input.base_revision!==state.current.revision)return json({code:'stale_note',message:'版本冲突'},409)
      state.current={...state.current,...input,revision:state.current.revision+1,
        refs:input.refs.map((s:any)=>s.kind==='knowledge'?topic:source)}
      versions.unshift(state.current)
      if(state.delay)await wait
      return json(state.current)
    }
    return r.fallback()
  })
  await page.goto(url)
  return {api,state,uploads,writes,versions,external,resume}
}
test('旧纯文本中 Markdown、斜杠和上下标保持原样，显式混排后导出并可恢复旧版',async({page})=>{
  const plain='**原稿**  a_b^2  12/4'
  const {state}=await setup(page,plain)
  await expect(field(page,'总结正文')).toHaveValue(plain)
  await field(page,'总结正文').evaluate((el:HTMLTextAreaElement)=>{el.focus();el.setSelectionRange(el.value.length,el.value.length)})
  await page.keyboard.type('/5')
  await expect(field(page,'总结正文')).toHaveValue(plain+'/5')
  await save(page)
  expect(state.current.blocks).toEqual([])
  await insert(page,'独立公式')
  await field(page,'LaTeX 公式').fill('\\frac{a}{b}')
  await btn(page,'插入公式').click()
  await expect(block(page)).toHaveCount(2)
  await save(page)
  expect(state.current.blocks.map(b=>b.kind)).toEqual(['plain','formula'])
  expect(state.current.summary).toBe(plain+'/5\n\n\\frac{a}{b}')
  await btn(page,'版本历史').click()
  await btn(page,'查看第 1 版').click()
  await btn(page,'恢复此版').click()
  await btn(page,'确认恢复').click()
  await expect(field(page,'总结正文')).toHaveValue(plain)
  await expect.poll(()=>state.current.blocks).toEqual([])
})
test('空行斜杠插入 Markdown，安全预览行内公式，不解析恶意 HTML、远端图片或脚本',async({page})=>{
  const {external,state}=await setup(page)
  await field(page,'总结正文').press('/')
  await btn(page,'Markdown').click({timeout:1900})
  const raw='# 标题\n\n**分母** $a^2$\n\n![图片](https://foreign.invalid/a.png) <img src=x onerror=alert(1)>'
  await field(page,'Markdown 源码').fill(raw)
  await expect(block(page).locator('strong').filter({hasText:'分母'})).toBeVisible()
  await expect(block(page).locator('.katex')).toHaveCount(1)
  await expect(block(page).locator('img,script,iframe')).toHaveCount(0)
  await save(page)
  expect(state.current.summary).toBe(raw)
  expect(external).toEqual([])
})
test('图片粘贴失败重试同一编号，重开与历史保留原件，不把图片字节写入正文',async({page})=>{
  const {uploads,state,writes}=await setup(page)
  state.fail=true
  await field(page,'总结正文').evaluate((el,a)=>{
    const dt=new DataTransfer()
    dt.items.add(new File([new Uint8Array(a)],'test.png',{type:'image/png'}))
    el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))
  },[...png])
  await expect(btn(page,'重试上传')).toBeVisible({timeout:1800})
  state.fail=false
  await btn(page,'重试上传').click()
  await expect(block(page).locator('img')).toBeVisible()
  await save(page)
  expect(uploads[0]).toEqual(uploads[1])
  expect(uploads[0].data_base64).toBe(png.toString('base64'))
  expect(state.current.blocks[0].asset_id).toBe('img-1')
  expect(writes.at(-1).summary).toBe('')
  expect(JSON.stringify(writes)).not.toContain('data_base64')
  await page.reload()
  await expect(block(page).locator('img')).toHaveAttribute('src',apiPath+'/images/img-1')
})
test('表格编辑、分支流程图、内容复制重排删除均保留唯一标识和源码',async({page})=>{
  const {state}=await setup(page)
  await insert(page,'表格')
  await field(page,'第 2 行第 1 列').fill('示例|一')
  await btn(page,'添加行').click()
  await btn(page,'添加列').click()
  await field(page,'第 3 行第 3 列').fill('120')
  await insert(page,'流程图')
  await field(page,'流程图源码').fill('读题 --> 核对\n核对 -->|是| 代入\n核对 -->|否| 重算')
  await expect(block(page).getByRole('img',{name:'流程图'})).toBeVisible()
  await block(page).last().getByRole('button',{name:'上移'}).click()
  await block(page).first().getByRole('button',{name:'复制块'}).click()
  await save(page)
  expect(state.current.blocks.map(b=>b.kind)).toEqual(['flow','flow','table'])
  expect(new Set(state.current.blocks.map(b=>b.id)).size).toBe(3)
  await btn(page,'编辑第 1 块').click()
  await block(page).first().getByRole('button',{name:'删除块'}).click()
  await btn(page,'确认删除').click()
  await save(page)
  expect(state.current.blocks.map(b=>b.kind)).toEqual(['flow','table'])
  expect(state.current.summary).toContain('示例\\|一')
  await page.reload()
  await expect(block(page).locator('textarea')).toHaveCount(0)
  await btn(page,'编辑第 2 块').press('Enter')
  await expect(field(page,'第 3 行第 3 列')).toHaveValue('120')
})
test('嵌入演草纸与知识考点自动保留顶层引用，离线包只带所选图片和结构数据',async({page})=>{
  const {state}=await setup(page)
  for (const [name,label] of [['演草纸','比率手算'],['知识考点','资料分析 · 增长率']]) {
    await insert(page,name)
    await page.getByRole('checkbox',{name:new RegExp(label)}).check()
    await btn(page,'确认引用').click()
  }
  await expect(block(page).locator('img')).toHaveAttribute('src','/api/scratch/sheet-a/image')
  await expect(page.getByRole('button',{name:/移除引用 比率手算/})).toBeDisabled()
  await save(page)
  expect(state.current.refs).toHaveLength(2)
  expect(state.current.blocks.map(b=>b.ref.kind)).toEqual(['scratch','knowledge'])
  const dl=page.waitForEvent('download')
  await btn(page,'离线包').click()
  const zip=unzipSync(new Uint8Array(await readFile(await (await dl).path())))
  expect(strFromU8(zip['note.md'])).toContain('scratch/sheet-a.png')
  expect(JSON.parse(strFromU8(zip['note.json'])).blocks).toHaveLength(2)
  expect(Buffer.from(zip['scratch/sheet-a.png'])).toEqual(png)
})

test('空行命令等待和公式模板停留均不写斜杠，反向选区加前缀不删字',async({page})=>{
  const {writes}=await setup(page)
  const input=field(page,'总结正文')
  await input.press('/')
  await expect(btn(page,'Markdown')).toBeVisible()
  await page.waitForTimeout(1650)
  expect(writes).toHaveLength(0)
  await btn(page,'Markdown').click()
  const src=field(page,'Markdown 源码')
  await src.fill('比较增长率')
  await src.evaluate((el:HTMLTextAreaElement)=>{el.focus();el.setSelectionRange(2,5,'backward')})
  await btn(page,'标题').click()
  await expect(src).toHaveValue('比较## 增长率')
  await save(page)
  expect(writes.at(-1).summary).toBe('比较## 增长率')
})

test('比较符、行内公式与代码在 Markdown 和离线包中保持原义，图片语法及 HTML 不执行',async({page})=>{
  const {external}=await setup(page)
  await insert(page,'Markdown')
  const md='条件 $0<x<1$，比较 2<3，代码 `a<b`。\n<img src="https://not-local.invalid/pic">\n![test](https://not-local.invalid/img)'
  await field(page,'Markdown 源码').fill(md)
  await save(page)
  for (const label of ['导出 Markdown','离线包']) {
    const d=page.waitForEvent('download')
    await btn(page,label).click()
    const bytes=await readFile(await (await d).path())
    const text=label==='离线包'?strFromU8(unzipSync(new Uint8Array(bytes))['note.md']):bytes.toString()
    expect(text).toContain('条件 $0<x<1$，比较 2<3，代码 `a<b`。')
    expect(text).not.toContain('<img src=')
    expect(text).not.toMatch(/(^|[^\\])!\[test\]\(/)
  }
  expect(external).toEqual([])
})
test('原纯文本被两窗口同时转块，各自公式保留，原文只出现一次',async({page})=>{
  const {state}=await setup(page,'课堂原话')
  await insert(page,'独立公式')
  await field(page,'LaTeX 公式').fill('x+y')
  await btn(page,'插入公式').click()
  state.current={...state.current,revision:2,summary:'课堂原话\n\na+b',blocks:[
    {id:'remote-text',kind:'plain',text:'课堂原话',ref:null,asset_id:null},
    {id:'remote-formula',kind:'formula',text:'a+b',ref:null,asset_id:null}]}
  await btn(page,'保存笔记').click()
  await btn(page,'保留我的修改').click()
  await save(page)
  expect(state.current.blocks.filter(b=>b.text==='课堂原话')).toHaveLength(1)
  expect(state.current.blocks.map(b=>b.text)).toEqual(expect.arrayContaining(['a+b','x+y']))
})

test('首图失败且新笔记没有正文，刷新后可重放原请求并保存，跨笔记不读取图片',async({page})=>{
  await setup(page)
  let created:any
  const calls:any[]=[]
  await page.route(u=>u.pathname.startsWith('/api'+path+'/notes/'),r=>{
    const req=r.request()
    const url=new URL(req.url())
    const noteId=url.pathname.split('/')[5]
    if(req.method()==='POST'){
      calls.push(req.postDataJSON())
      if(calls.length===1)return r.abort()
      return r.fulfill({json:{id:'safe',url:url.pathname+'/safe',width:1,height:1,size:png.length,mime:'image/png'}})
    }
    if(url.pathname.endsWith('/images/safe'))return r.fulfill({contentType:'image/png',body:png})
    if(req.method()==='PUT')created={...note,...req.postDataJSON(),id:noteId}
    return created?r.fulfill({json:created}):r.fulfill({status:404,json:{code:'note_missing',message:'尚未写入'}})
  })
  await page.goto(path+'?note=list')
  await btn(page,'新建笔记').click()
  await field(page,'选择笔记图片').setInputFiles({name:'第一张.png',mimeType:'image/png',buffer:png})
  await expect(btn(page,'重试上传')).toBeVisible()
  await page.reload()
  await btn(page,'重试上传').click({timeout:2500})
  await expect(block(page).locator('img')).toBeVisible()
  await save(page)
  expect(calls[0]).toEqual(calls[1])
  expect(created.blocks[0].asset_id).toBe('safe')
  expect(created.summary).toBe('')
  await page.goto(path+'?note=list')
  await btn(page,'新建笔记').click()
  await expect(field(page,'总结正文')).toHaveValue('')
  await expect(block(page)).toHaveCount(0)
})
test('轻量符号与公式写回速记并保留草稿，输入法和普通斜线不呼出命令',async({page})=>{
  await setup(page)
  const source=field(page,'总结正文')
  await source.fill('3/5')
  await source.evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'/',isComposing:true,bubbles:true})))
  await expect(btn(page,'表格')).toHaveCount(0)
  await page.goto('/learning')
  await btn(page,'写速记').click()
  const raw=field(page,'速记原话')
  await raw.fill('3/5')
  await btn(page,'符号与公式').click()
  await btn(page,'÷').click()
  await expect(raw).toHaveValue('3/5÷')
  await btn(page,'符号与公式').click()
  await btn(page,'分数').click()
  await field(page,'分子').fill('1')
  await field(page,'分母').fill('2')
  await btn(page,'插入公式').click()
  await expect(raw).toHaveValue('3/5÷$\\frac{1}{2}$')
  await page.keyboard.press('Escape')
  await btn(page,'写速记').click()
  await expect(raw).toHaveValue('3/5÷$\\frac{1}{2}$')
})

for (const [localPos,otherPos,expected] of [
  [3,3,['分母为','c+d','a+b','基期量。']],
  [7,0,['a+b','分母为基期量。','c+d']],
  [2,4,['分母','c+d','为基','a+b','期量。']],
] as const) {
  test('原文切点合并：本页 '+localPos+'，另一页 '+otherPos,async({page,context})=>{
    const text='分母为基期量。'
    const {state}=await setup(page,text)
    const peer=await context.newPage()
    const remote=await setup(peer,text)
    async function append(p:Page,pos:number,math:string) {
      await field(p,'总结正文').evaluate((el:HTMLTextAreaElement,n)=>{
        el.focus()
        el.setSelectionRange(n,n)
      },pos)
      await insert(p,'独立公式')
      await field(p,'LaTeX 公式').fill(math)
      await btn(p,'插入公式').click()
    }
    await append(peer,otherPos,'a+b')
    await save(peer)
    await append(page,localPos,'c+d')
    state.current=remote.state.current
    await btn(page,'保存笔记').click()
    await btn(page,'保留我的修改').click()
    await save(page)
    expect(state.current.blocks.map(b=>b.text)).toEqual(expected)
    expect(new Set(state.current.blocks.map(b=>b.id)).size).toBe(expected.length)
    await peer.close()
  })
}

test('慢保存期间拖入图片和继续输入，图片使用真实返回编号且按最终顺序保存',async({page})=>{
  const {writes,state,resume}=await setup(page)
  state.delay=true
  await field(page,'总结正文').fill('先读题')
  await btn(page,'保存笔记').click()
  await expect.poll(()=>writes.length).toBe(1)
  await page.locator('.composer').evaluate((el,bytes)=>{
    const dt=new DataTransfer()
    dt.items.add(new File([new Uint8Array(bytes)],'课堂插图.png',{type:'image/png'}))
    el.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}))
  },[...png])
  await field(page,'图片说明').fill('当堂草图')
  await page.locator('.block-grip').dragTo(block(page).first())
  await expect(block(page).first().locator('img')).toBeVisible()
  expect(writes).toHaveLength(1)
  resume()
  await expect.poll(()=>writes.length).toBe(2)
  expect(writes[1].blocks.map((b:any)=>b.kind)).toEqual(['image','plain'])
  expect(writes[1].summary).toBe('当堂草图\n\n先读题')
  await page.reload()
  await expect(block(page).first().locator('img')).toBeVisible()
  await btn(page,'编辑第 1 块').click()
  await field(page,'图片说明').press('Alt+ArrowDown')
  await save(page)
  expect(state.current.blocks[1].asset_id).toBe('img-1')
})

test('速写公式工具不触发作答、翻题和提交，关闭后焦点回到思路',async({page})=>{
  const api=await mockApi(page)
  await page.goto('/today')
  await btn(page,'作答思路').click()
  const note=field(page,'整题思路')
  await note.fill('比例')
  await btn(page,'符号与公式').click()
  await btn(page,'根号').click()
  await field(page,'被开方数').fill('abc')
  await field(page,'被开方数').press('ArrowRight')
  await field(page,'被开方数').press('b')
  await btn(page,'插入公式').click()
  await expect(note).toBeFocused()
  await expect(note).toHaveValue('比例$\\sqrt{abcb}$')
  await expect(page.getByRole('radio',{checked:true})).toHaveCount(0)
  expect(api.savedAnswers).toBeNull()
  expect(api.pageErrors).toEqual([])
})

test('超宽内容可局部滚动，禁止危险公式和图表指令，错误时保留源码',async({page})=>{
  const {external}=await setup(page)
  await page.setViewportSize({width:320,height:720})
  await insert(page,'独立公式')
  await field(page,'LaTeX 公式').fill('\\includegraphics{https://foreign.invalid/m.png}')
  await btn(page,'插入公式').click()
  await expect(block(page).getByText(/公式暂无法排版/)).toBeVisible()
  await field(page,'LaTeX 原稿').fill('x+'.repeat(65)+'1')
  await expect(page.getByText(/左右滑动/).first()).toBeVisible()
  await insert(page,'流程图')
  await field(page,'流程图源码').fill('确定 --> 判断\nclick A "javascript:alert(1)"')
  await expect(block(page).last()).toContainText('不支持脚本')
  await save(page)
  await page.reload()
  await expect(block(page).last()).toContainText('javascript:alert(1)')
  expect(external).toEqual([])
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
})
