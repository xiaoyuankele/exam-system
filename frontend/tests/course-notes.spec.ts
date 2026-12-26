import {test,expect,type Page} from '@playwright/test'
import {readFile} from 'node:fs/promises'
import {mockApi} from './fixtures'

const path='/materials/guide'
const material={id:'guide',title:'数量关系讲义',filename:'课堂讲义.pdf',kind:'pdf',module:'数量关系',position:2,
  url:'/api'+path+'/file',segment_count:5,transcript_status:'ready',metadata_revision:0}
const fields={day:'2026-12-26',position:3,title:'第三讲 · 比较基准',summary:'先明确分母',theory:'',techniques:'',
  pitfalls:'',questions:'',reflection:'',next_step:''}
const make=(id:string,revision=1)=>({...fields,id,revision,material_id:material.id,material_title:material.title,
  created_at:fields.day+'T09:00:00Z',updated_at:fields.day+'T09:00:00Z',refs:[] as any[]})
const names=['课段速记','书签','已收录例题','演草纸','知识地图']
const sources=[
  ['capture','cap','课堂速记','/learning?view=captures&capture=cap'],
  ['bookmark','mark','书签原页',path+'?position=3'],
  ['example','ex2','应用题第二题',path+'?example=ex2&position=3'],
  ['scratch','sheet','课堂演算','/learning?view=scratch&sheet=sheet'],
  ['knowledge','','工程问题','/knowledge?module=数量关系&topic=工程问题'],
].map(([kind,id,label,url])=>({kind,id,module:id?'':'数量关系',topic:id?'':'工程问题',label,url,
  position:kind==='knowledge'||kind==='scratch'?null:3,missing:false,excerpt:'来源节选 '+kind}))
const btn=(page:Page,name:string)=>page.getByRole('button',{name,exact:true})
const link=(page:Page,name:string)=>page.getByRole('link',{name,exact:true})
const body=(page:Page)=>page.getByLabel('总结正文',{exact:true})
const save=(page:Page)=>btn(page,'保存笔记').click()

async function setup(page:Page,start=[make('n')]){
  const api=await mockApi(page)
  const items=[...start], versions=[...start]
  const writes:any[]=[], opens:string[]=[], searches:URLSearchParams[]=[], refs:URLSearchParams[]=[]
  const controls={delay:false,lost:false,conflict:false,offline:false}
  let release!:()=>void
  const pending=new Promise<void>(resolve=>{release=resolve})
  const info={...material}
  await page.route(u=>u.pathname.startsWith('/api/materials')||u.pathname==='/api/course-notes',async r=>{
    const req=r.request()
    const {pathname:p,searchParams:q}=new URL(req.url())
    const json=(data:unknown,status=200)=>r.fulfill({json:data,status})
    if(p==='/api/materials')return json({materials:[info]})
    if(p==='/api'+path+'/file')return r.fulfill({status:404})
    if(p==='/api'+path){
      opens.push(p)
      return json({material:info,segments:[],bookmarks:[{id:'mark',position:3,note:'核对年限',concept_id:null}]})
    }
    if(p.endsWith('/position'))return r.fulfill({status:204})
    if(p.endsWith('/questions'))return json({items:['ex1','ex2'].map(id=>({id,page:3,material_id:'guide',material_title:info.title,
      revision:1,question_id:'bank-'+id,candidate:{stem:id==='ex1'?'先出现的题':'要核对的题',options:[],source_label:'',
        source_number:'',evidence:'',warnings:[],needs_figure:false}}))})
    if(p==='/api/course-notes'){
      searches.push(q)
      const found=items.filter(n=>(!q.get('material_id')||q.get('material_id')===n.material_id)&&
        JSON.stringify(n).includes(q.get('q')||'')&&(!q.get('kind')||n.refs.some(s=>s.kind===q.get('kind')&&
          (s.id?s.id===q.get('ref_id'):s.module===q.get('module')&&s.topic===q.get('topic')))))
      return json({items:found.map(n=>({...n,material_title:info.title})),total:found.length})
    }
    if(p==='/api'+path+'/note-sources'){
      refs.push(q)
      const rows=sources.filter(s=>s.kind===q.get('kind') && s.label.includes(q.get('q')||''))
      return json({items:rows,total:rows.length})
    }
    if(!p.startsWith('/api'+path+'/notes/'))return r.fallback()
    const [,id,history]=p.split('/notes/').join('/@').split(/\/@|\/(?=history$)/)
    const current=items.find(n=>n.id===id)
    if(history)return json({items:versions.filter(n=>n.id===id)})
    if(req.method()==='GET')return current?json({...current,material_title:info.title}):json({code:'missing',message:'笔记不存在'},404)
    expect(req.method()).toBe('PUT')
    const input=req.postDataJSON()
    writes.push({id,...input})
    if(controls.offline)return r.abort()
    const {base_revision,...entry}=input
    const next={...make(id,(current?.revision??0)+1),...entry,refs:entry.refs.map((s:any)=>sources.find(row=>row.kind===s.kind))}
    const same=current && Object.keys(entry).every(k=>JSON.stringify((current as any)[k])===JSON.stringify(next[k]))
    if(same)return json(current)
    if(controls.conflict || base_revision!==(current?.revision??0))return json({code:'stale_note',message:'另一窗口更新了笔记'},409)
    if(current)items.splice(items.indexOf(current),1)
    items.unshift(next)
    versions.unshift(next)
    if(controls.delay)await pending
    if(controls.lost){controls.lost=false;return r.abort()}
    return json(next)
  })
  return {api,items,versions,controls,writes,release,opens,refs,searches,info}
}

test('资料库写多篇课程笔记，空标题预填不提交，按正文筛选，不打开资料或改动进度',async({page})=>{
  const {items,writes,opens,searches,api}=await setup(page,[])
  await page.goto('/materials')
  await page.getByRole('link',{name:/课程笔记/}).click({timeout:1800})
  await btn(page,'新建笔记').click()
  await expect(body(page)).toBeVisible()
  await expect(page.getByLabel('记录位置')).toHaveValue('2')
  await expect(btn(page,'保存笔记')).toBeDisabled()
  expect(writes).toHaveLength(0)
  await body(page).fill('以每份工作量为单位。')
  await save(page)
  await expect.poll(()=>items.length).toBe(1)
  const first=items[0].id
  expect(writes[0]).toMatchObject({base_revision:0,position:2,summary:'以每份工作量为单位。',refs:[]})
  await link(page,'笔记列表').click()
  await btn(page,'新建笔记').click()
  await body(page).fill('第二讲的总结')
  await save(page)
  await expect.poll(()=>items.length).toBe(2)
  expect(items[0].id).not.toBe(first)
  await link(page,'笔记列表').click()
  await page.getByLabel('搜索课程笔记').fill('工作量')
  await expect.poll(()=>searches.at(-1)?.get('q')).toBe('工作量')
  expect(searches.at(-1)?.get('material_id')).toBe('guide')
  await expect(page.locator('a[href*="note='+first+'"]')).toBeVisible()
  expect(opens).toEqual([])
  expect(api.unexpected).toEqual([])
})

test('阅读器在当前页新建，串行合并慢保存期间的输入并保留最新稿',async({page})=>{
  const {writes,controls,release,opens}=await setup(page,[])
  await page.goto(path)
  await btn(page,'下一页').click()
  await link(page,'课程笔记').click({timeout:1900})
  await btn(page,'新建笔记').click()
  await expect(page.getByLabel('记录位置')).toHaveValue('3')
  controls.delay=true
  await body(page).fill('第一稿')
  await expect.poll(()=>writes.length).toBe(1)
  await body(page).fill('慢保存后的新内容')
  await page.getByText('展开总结模板',{exact:true}).click()
  await page.getByLabel('易错点',{exact:true}).fill('注意单位')
  await save(page)
  expect(writes).toHaveLength(1)
  release()
  await expect.poll(()=>writes.length).toBe(2)
  expect(writes[1]).toMatchObject({id:writes[0].id,base_revision:1,position:3,summary:'慢保存后的新内容',pitfalls:'注意单位'})
  await page.reload()
  await expect(body(page)).toHaveValue('慢保存后的新内容')
  expect(opens).toHaveLength(1)
})

test('断网与确认回包丢失，同标签页刷新后保留手稿和原编号，未覆盖更新后的正文',async({page})=>{
  const {writes,controls}=await setup(page)
  await page.goto(path+'?note=n')
  controls.offline=true
  await body(page).fill('离线手稿')
  await save(page)
  await expect(page.getByRole('alert')).toContainText('保留')
  await page.reload()
  await expect(body(page)).toHaveValue('离线手稿')
  controls.offline=false
  controls.lost=true
  await save(page)
  await expect(page.getByRole('alert')).toContainText('保留')
  await body(page).fill('又改了一次')
  await page.reload()
  await expect(body(page)).toHaveValue('又改了一次')
  await save(page)
  await expect.poll(()=>writes.at(-1)?.summary).toBe('又改了一次')
  expect(writes.at(-1)?.base_revision).toBe(2)
  expect(writes.map(i=>i.id).every(id=>id==='n')).toBe(true)
})

test('跨窗口 409 必须核对新版，保留修改只合并本人动过的字段',async({page})=>{
  const {items,writes}=await setup(page)
  await page.goto(path+'?note=n')
  await expect(body(page)).toHaveValue('先明确分母')
  items[0]={...items[0],revision:2,techniques:'另一窗口的技巧'}
  await body(page).fill('我改的总结')
  await save(page)
  await expect(page.getByText('另一窗口的技巧',{exact:true})).toBeVisible()
  await expect(body(page)).toHaveValue('我改的总结')
  await expect(btn(page,'保存笔记')).toBeDisabled()
  await btn(page,'保留我的修改').click()
  expect(writes).toHaveLength(1)
  await save(page)
  await expect.poll(()=>writes.length).toBe(2)
  expect(writes[1]).toMatchObject({base_revision:2,techniques:'另一窗口的技巧',summary:'我改的总结'})
})

test('五类来源通过真实选择器添加，只写标识，笔记和导出均只包含本人选中的出处',async({page})=>{
  const {writes,refs}=await setup(page,[])
  await page.goto(path+'?note=list')
  await btn(page,'新建笔记').click()
  await btn(page,'添加引用').click()
  const dlg=page.getByRole('dialog')
  for(const [i,name] of names.entries()){
    await dlg.getByRole('button',{name,exact:true}).click()
    await dlg.getByRole('checkbox',{name:new RegExp(sources[i].label)}).check()
  }
  await btn(page,'确认引用').click()
  await save(page)
  await expect.poll(()=>writes.length).toBe(1)
  expect(writes[0].refs).toEqual(sources.map(({id,kind,module,topic})=>({id,kind,module,topic})))
  expect(new Set(refs.map(q=>q.get('kind'))).size).toBe(5)
  await expect(page.getByRole('link',{name:/应用题第二题/})).toHaveAttribute('href',sources[2].url)
  const download=page.waitForEvent('download')
  await btn(page,'导出 Markdown').click()
  const content=await readFile(await (await download).path(),'utf8')
  for(const s of sources) expect(content).toContain(s.label)
  expect(content).toContain('example=ex2')
  expect(content).not.toContain('data:image')
  expect(content).not.toContain('来源节选')
})

test('版本恢复需要本人确认，按当前版本另存，缺失引用保留提示而不生成错误链接',async({page})=>{
  const latest=make('n',3)
  const {versions,writes}=await setup(page,[latest])
  versions.push({...make('n',1),summary:'旧版正文',refs:[{...sources[1],missing:true,url:''}]})
  await page.goto(path+'?note=n')
  await btn(page,'版本历史').click()
  await btn(page,'查看第 1 版').click()
  const dlg=page.getByRole('dialog')
  await expect(dlg).toContainText('旧版正文')
  await expect(dlg).toContainText('来源已失效')
  await expect(dlg.getByRole('link',{name:/书签原页/})).toHaveCount(0)
  await btn(page,'恢复此版').click()
  expect(writes).toHaveLength(0)
  await btn(page,'确认恢复').click()
  await expect.poll(()=>writes.length).toBe(1)
  expect(writes[0]).toMatchObject({id:'n',base_revision:3,summary:'旧版正文'})
  expect(versions[0].revision).toBe(4)
})

test('讲义链接直达同页第二道已收录例题，反查用例题 ID，失效深链不可错指首题',async({page})=>{
  const note={...make('n'),refs:[sources[2]]}
  const {searches}=await setup(page,[note])
  await page.goto(sources[2].url)
  await expect(page.getByLabel('题干',{exact:true})).toHaveValue('要核对的题')
  await btn(page,'相关课程笔记').click()
  await expect.poll(()=>searches.at(-1)?.get('ref_id')).toBe('ex2')
  expect(searches.at(-1)?.get('kind')).toBe('example')
  await expect(page.getByRole('link',{name:/第三讲 · 比较基准/})).toHaveAttribute('href',path+'?note=n')
  await page.goto(path+'?example=missing&position=3')
  await expect(page.getByText(/找不到这道已收录例题/)).toBeVisible()
  await expect(page.getByLabel('题干',{exact:true})).toHaveCount(0)
})

test('另一窗口回收笔记时暂停自动保存，恢复后保留本地手稿且不抢先写入',async({page})=>{
  const {items,writes}=await setup(page)
  await page.goto(path+'?note=n')
  await body(page).fill('未确认的分母推导')
  await expect(btn(page,'移入回收站')).toBeDisabled()
  const change=(action:string)=>page.evaluate(action=>{
    const channel=new BroadcastChannel('study-trash-changed')
    channel.postMessage({action,items:[{kind:'note',id:'n'}]})
    channel.close()
  },action)
  const saved=items.pop()!
  await change('trash')
  await expect(page.getByText(/这篇笔记或所属资料暂不可用/)).toBeVisible()
  await expect(btn(page,'导出 Markdown')).not.toBeVisible()
  await page.waitForTimeout(1700)
  expect(writes).toHaveLength(0)
  items.push(saved)
  await change('restore')
  await expect(body(page)).toHaveValue('未确认的分母推导')
  await save(page)
  await expect(btn(page,'移入回收站')).toBeEnabled()
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({base_revision:1,summary:'未确认的分母推导'})
})

test('聚焦和导出前重新核对来源，保留手稿和引用移除，不把已删除来源导出为链接',async({page})=>{
  const note={...make('n'),refs:[sources[1],sources[3]]}
  const {items,writes,info}=await setup(page,[note])
  await page.goto(path+'?note=n')
  await expect(page.getByRole('link',{name:'书签原页'})).toBeVisible()
  await body(page).fill('我正在写')
  await btn(page,'移除引用 课堂演算').click()
  items[0]={...note,refs:[{...sources[1],missing:true,url:''},sources[3]]}
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await expect(page.getByText(/来源已失效/)).toBeVisible({timeout:1100})
  await expect(body(page)).toHaveValue('我正在写')
  await expect(page.getByRole('link',{name:'课堂演算'})).toHaveCount(0)
  await save(page)
  await expect(btn(page,'导出 Markdown')).toBeEnabled()
  expect(writes[0].refs).toEqual([{kind:'bookmark',id:'mark',module:'',topic:''}])
  info.title='修订后的讲义'
  items[0]={...items[0],refs:[{...sources[1],missing:true,url:''}],material_title:info.title}
  const download=page.waitForEvent('download')
  await btn(page,'导出 Markdown').click()
  const md=await readFile(await (await download).path(),'utf8')
  expect(md).toContain('来源已失效')
  expect(md).toContain('修订后的讲义')
  expect(md).not.toContain('[书签原页]')
  expect(md).not.toContain('课堂演算')
})

test('刚输入就关闭标签页，在新的标签页可找回未保存手稿，确认保存后清理',async({page,context})=>{
  const {writes,items}=await setup(page)
  await page.goto(path+'?note=n')
  await body(page).fill('关闭前最后一行')
  await page.close()
  expect(writes).toHaveLength(0)
  const next=await context.newPage()
  await setup(next,items)
  await next.goto(path+'?note=list')
  await next.getByRole('link',{name:/找回.*手稿/}).click({timeout:1600})
  await expect(body(next)).toHaveValue('关闭前最后一行')
  await save(next)
  await expect(btn(next,'导出 Markdown')).toBeEnabled()
  await link(next,'笔记列表').click()
  await expect(next.getByRole('link',{name:/找回.*手稿/})).toHaveCount(0)
})

test('320 与 390 像素的标题和正文按行展开，版本和引用数不拆行',async({page})=>{
  const note={...make('n'),title:'第二讲 · 增长率的比较基准',summary:'长段落'.repeat(50)}
  await setup(page,[note])
  for(const width of [320,390]){
    await page.setViewportSize({width,height:750})
    await page.goto(path+'?note=n')
    const title=page.getByLabel('笔记标题')
    await expect(title).toHaveValue(note.title)
    expect(await title.evaluate((e:HTMLTextAreaElement)=>e.scrollWidth<=e.clientWidth+1 && e.scrollHeight<=e.clientHeight+1)).toBeTruthy()
    expect(await body(page).evaluate(el=>{
      const style=getComputedStyle(el)
      return (el.clientHeight-parseFloat(style.paddingTop)-parseFloat(style.paddingBottom))%parseFloat(style.lineHeight)
    })).toBe(0)
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
    await link(page,'笔记列表').click()
    await expect(page.getByText('0 条引用',{exact:true})).toBeVisible()
    expect(await page.getByText('0 条引用',{exact:true}).evaluate(e=>e.getClientRects().length)).toBe(1)
  }
})

for (const [kind,position] of [['text',4],['audio',65.25],['video',21.75]] as const) {
  test('阅读器保留当前段落或精确秒数 · '+kind,async({page})=>{
    const {info,writes,opens}=await setup(page,[])
    Object.assign(info,{kind,position,duration_seconds:120})
    await page.goto(path)
    await link(page,'课程笔记').click()
    await btn(page,'新建笔记').click()
    await expect(page.getByLabel('记录位置')).toHaveValue(String(position))
    await body(page).fill('按当前位置总结')
    await save(page)
    await expect(btn(page,'导出 Markdown')).toBeEnabled()
    expect(writes[0].position).toBe(position)
    expect(opens).toHaveLength(1)
    await expect(page.getByRole('link',{name:/回到/})).toHaveAttribute('href',path+'?position='+position)
  })
}

test('新建后立刻返回列表再关闭，未提交的文本可找回，另一份资料不混入',async({page,context})=>{
  const {items,writes}=await setup(page,[])
  await page.goto(path+'?note=list')
  await btn(page,'新建笔记').click()
  await body(page).fill('刚写完就返回')
  await page.goBack()
  await expect(page.getByRole('link',{name:/本标签页未保存/})).toBeVisible()
  await page.close()
  expect(writes).toHaveLength(0)
  const next=await context.newPage()
  await setup(next,items)
  await next.route('**/api/materials',r=>r.fulfill({json:{materials:[material,{...material,id:'other',title:'同名资料副本'}]}}))
  await next.goto('/materials/other?note=list')
  await expect(next.getByText('同名资料副本')).toBeVisible()
  await expect(next.getByRole('link',{name:/刚写完就返回/})).toHaveCount(0)
  await next.goto(path+'?note=list')
  await next.getByRole('link',{name:/找回.*手稿/}).click({timeout:1700})
  await expect(body(next)).toHaveValue('刚写完就返回')
})

test('导出时若另一窗口已提交新版，不混合导出，重新核对后才下载当前版',async({page})=>{
  const {items}=await setup(page)
  await page.goto(path+'?note=n')
  await expect(body(page)).toHaveValue(fields.summary)
  items[0]={...items[0],revision:2,summary:'另一窗口提交的内容',refs:[sources[4]]}
  let exports=0
  page.on('download',()=>{exports++})
  await btn(page,'导出 Markdown').click()
  await expect(page.getByText(/请核对后再次导出/)).toBeVisible()
  expect(exports).toBe(0)
  await expect(body(page)).toHaveValue('另一窗口提交的内容')
  const download=page.waitForEvent('download')
  await btn(page,'导出 Markdown').click()
  const text=await readFile(await (await download).path(),'utf8')
  expect(text).toContain('另一窗口提交的内容')
  expect(text).not.toContain(fields.summary)
  expect(text).toContain('工程问题')
})
