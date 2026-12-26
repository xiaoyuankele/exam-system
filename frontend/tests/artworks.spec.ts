import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { strFromU8, unzipSync } from 'fflate'
import { mockApi } from './fixtures'

const mid='m',id='a757b17b-4228-43a6-aa66-657ad8eb1956'
const base='/materials/'+mid
const url=base+'?note='+id
const day='2026-12-26'
const info={id:mid,title:'合成课件',kind:'pdf',module:'资料分析',url:'/api'+base+'/file',position:1,segment_count:2}
const note={id,material_id:mid,material_title:info.title,day,title:'画图推导',position:1,revision:1,summary:'课堂原话',theory:'',
  techniques:'',pitfalls:'',questions:'',reflection:'',next_step:'',blocks:[] as any[],refs:[]}
const btn=(page:Page,name:string)=>page.getByRole('button',{name,exact:true})
const board=(page:Page)=>page.getByRole('dialog',{name:'手绘画板'})
const draw=async(page:Page,name:string)=>{
  await board(page).getByRole('button',{name,exact:true}).click()
  const canvas=board(page).locator('canvas')
  await canvas.scrollIntoViewIfNeeded()
  const box=(await canvas.boundingBox())!
  await page.mouse.move(box.x+box.width*.12,box.y+box.height*.1)
  await page.mouse.down()
  await page.mouse.move(box.x+box.width*.6,box.y+box.height*.4,{steps:5})
  await page.mouse.up()
}

async function setup(page:Page){
  const api=await mockApi(page)
  const drawings=new Map<string,any>()
  const writes:any[]=[],deletions:string[]=[],captures:any[]=[]
  const state={note:{...note},fail:false,stale:false,lost:false}
  await page.route(u=>u.pathname.startsWith('/api/artworks'),async route=>{
    const req=route.request(),u=new URL(req.url()),[, , ,key,part]=u.pathname.split('/')
    const row=drawings.get(key)
    if(req.method()==='DELETE'){
      deletions.push(u.search)
      drawings.delete(key)
      return route.fulfill({status:204})
    }
    if(req.method()==='PUT'){
      const v=req.postDataJSON()
      writes.push({key,...v})
      if(state.fail) return route.abort()
      if(state.stale) return route.fulfill({status:409,json:{message:'同一画稿已变化'}})
      const saved={...row,...v,id:key,revision:v.base_revision+1,preview_url:u.pathname+'/preview',
        original_url:v.original_base64?u.pathname+'/original':row?.original_url??null,
        source_url:v.source?base+'?position='+v.source.page:null}
      drawings.set(key,saved)
      if(state.lost){state.lost=false;return route.abort()}
      return route.fulfill({json:saved})
    }
    if(!key)return route.fulfill({json:{items:[...drawings.values()].filter(d=>d.owner.kind===u.searchParams.get('kind') && d.owner.id===u.searchParams.get('id'))}})
    if(!row)return route.fulfill({status:404})
    if(part)return route.fulfill({contentType:'image/png',body:Buffer.from(row[part+'_base64'],'base64')})
    return route.fulfill({json:row})
  })
  await page.route('**/api/materials',r=>r.fulfill({json:{materials:[info]}}))
  await page.route('**/api/materials/m',r=>r.fulfill({json:{material:info,segments:[],bookmarks:[]}}))
  await page.route('**/api/materials/m/position',r=>r.fulfill({status:204}))
  await page.route('**/api/materials/m/notes/'+id,r=>{
    if(r.request().method()==='PUT') state.note={...state.note,...r.request().postDataJSON(),revision:state.note.revision+1}
    return r.fulfill({json:state.note})
  })
  await page.route(u=>u.pathname.startsWith('/api/learning/captures'),r=>{
    if(r.request().method()==='PUT') {
      const input=r.request().postDataJSON()
      captures.push(input)
      return r.fulfill({json:{...input,id:new URL(r.request().url()).pathname.split('/').pop()}})
    }
    const item={id:'c',context:{kind:'manual'},day,created_at:day+'T00:00:00Z',status:'pending',text:'保留的原话',suggestions:[]}
    return r.fulfill({json:new URL(r.request().url()).pathname.endsWith('/c')?item:{items:[item]}})
  })
  return {api,drawings,writes,stated:state,deletions,captures}
}

test('课程笔记画稿可回编，撤销与重做，重试不换标识，旧版不被覆盖，离线包保留笔迹与预览',async({page})=>{
  const {writes,stated,api}=await setup(page)
  await page.goto(url)
  await btn(page,'插入内容').click()
  await btn(page,'手绘画板').click()
  for (const name of ['画笔','橡皮','直线','箭头','矩形','椭圆','荧光'])await draw(page,name)
  await btn(page,'文字').click()
  await page.getByLabel('画板文字').fill('基期')
  await board(page).locator('canvas').click()
  await btn(page,'撤销').click()
  await btn(page,'重做').click()
  stated.fail=true
  await btn(page,'保存画稿').click()
  await expect(board(page).getByRole('alert')).toBeVisible()
  stated.fail=false
  await btn(page,'保存画稿').click()
  await expect(board(page)).toHaveCount(0)
  expect(writes[0]).toEqual(writes[1])
  const row=writes[0]
  expect(row.owner).toEqual({kind:'note',id,material_id:mid})
  expect(row.scene.strokes.map((s:any)=>s.tool)).toEqual(['pen','eraser','line','arrow','rect','ellipse','highlight','text'])
  expect(row.scene.strokes.slice(2,6).map((s:any)=>s.points.length)).toEqual([4,4,4,4])
  expect(row.scene.strokes.at(-1)).toMatchObject({text:'基期',points:[expect.any(Number),expect.any(Number)]})
  await btn(page,'保存笔记').click()
  await expect(btn(page,'离线包')).toBeEnabled()
  expect(stated.note.blocks.map(b=>b.kind)).toEqual(['plain','drawing'])
  await page.reload()
  await btn(page,'编辑画稿').click()
  await draw(page,'画笔')
  await btn(page,'保存画稿').click()
  await btn(page,'保存笔记').click()
  await expect(btn(page,'离线包')).toBeEnabled()
  expect(writes[2].key).not.toBe(row.key)
  expect(writes[2].base_revision).toBe(0)
  expect(writes[2].scene.strokes).toHaveLength(9)
  const download=page.waitForEvent('download')
  await btn(page,'离线包').click()
  const zip=unzipSync(await readFile(await (await download).path()))
  const data=JSON.parse(strFromU8(zip['note.json']))
  expect(data.drawings[0].scene.strokes).toHaveLength(9)
  expect(strFromU8(zip['note.md'])).toContain('drawings/'+writes[2].key)
  expect(Object.keys(zip).join()).not.toContain(row.key)
  expect(api.pageErrors).toEqual([])
})

test('速记画稿按版本更新，冲突保留草稿，可另存，移除前必须确认',async({page})=>{
  const {writes,stated,deletions}=await setup(page)
  await page.goto('/learning?view=captures&capture=c')
  await btn(page,'新建画稿').click()
  await draw(page,'直线')
  await btn(page,'保存画稿').click()
  await btn(page,'编辑画稿').click()
  await draw(page,'箭头')
  stated.stale=true
  await btn(page,'保存画稿').click()
  await expect(board(page)).toContainText('同一画稿已变化')
  expect(writes[1]).toMatchObject({base_revision:1,key:writes[0].key,owner:{kind:'capture',id:'c'}})
  stated.stale=false
  await btn(page,'另存为新画稿').click()
  await expect(btn(page,'编辑画稿')).toHaveCount(2)
  expect(writes[2].key).not.toBe(writes[0].key)
  await btn(page,'移除画稿').first().click()
  expect(deletions).toHaveLength(0)
  await btn(page,'确认移除画稿').click()
  await expect(btn(page,'编辑画稿')).toHaveCount(1)
  expect(deletions).toEqual(['?base_revision=1'])
})

test('回到原页只采用本机服务的有效回链，来源收回不隐藏速记画稿，跨宿主返回拒绝呈现',async({page})=>{
  const {drawings}=await setup(page)
  const owner={kind:'capture',id:'c'}
  const entry={owner,id,revision:1,source:{page:2,material_id:mid,x:0,y:0,width:.25,height:.25},
    source_url:base+'?position=2' as string|null,original_url:null,preview_url:'/api/artworks/'+id+'/preview',
    preview_base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}
  drawings.set(id,entry)
  await page.goto('/learning?view=captures&capture=c')
  const src=page.getByRole('link',{name:'回到第 2 页'})
  await expect(src).toHaveAttribute('href',base+'?position=2')
  entry.source_url=null
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await expect(src).toHaveCount(0)
  await expect(btn(page,'编辑画稿')).toBeVisible()
  entry.source_url='https://example.invalid/third-party'
  await page.reload()
  await expect(page.getByText(/请核对画稿的原页来源/)).toBeVisible()
  entry.source_url=null
  await page.route('**/api/artworks?*',r=>r.fulfill({json:{items:[{...entry,owner:{kind:'capture',id:'other'}}]}}))
  await page.reload()
  await expect(page.getByText(/画稿归属或图片地址不符/)).toBeVisible()
  await expect(btn(page,'编辑画稿')).toHaveCount(0)
})

// Two generated PDF pages. The second has a red right half and a white left half.
function pdf() {
  const content='1 0 0 rg 150 0 150 500 re f\n'
  const parts=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 500] /Resources << >> >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 500] /Resources << >> /Contents 5 0 R >>',
    '<< /Length '+content.length+' >>\nstream\n'+content+'endstream']
  let body='%PDF-1.4\n',xref='xref\n0 6\n0000000000 65535 f \n'
  parts.forEach((s,i)=>{
    xref+=String(body.length).padStart(10,'0')+' 00000 n \n'
    body+=(i+1)+' 0 obj\n'+s+'\nendobj\n'
  })
  return Buffer.from(body+xref+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+body.length+'\n%%EOF\n')
}

test('PDF 物理第二页滚动放大后反向框选，标注不改原色，速记回链用原页坐标',async({page})=>{
  const {writes,captures}=await setup(page)
  await page.route('**/api/materials/m/file',r=>r.fulfill({contentType:'application/pdf',body:pdf()}))
  await page.goto(base)
  await btn(page,'下一页').click()
  await btn(page,'放大').click()
  await expect(page.getByLabel('PDF 第 2 页')).toBeVisible()
  await btn(page,'截取本页').click()
  const rect=await page.locator('.pdf-scroll').evaluate(el=>{
    el.scrollIntoView({block:'center'})
    el.scrollLeft=el.scrollWidth
    el.scrollTop=el.scrollHeight*.32
    const canvas=el.querySelector('canvas')!
    const {left,top,width,height}=canvas.getBoundingClientRect()
    return {left,top,width,height,x:canvas.width,y:canvas.height}
  })
  await page.mouse.move(rect.left+rect.width*.75,rect.top+rect.height*.49)
  await page.mouse.down()
  await page.mouse.move(rect.left+rect.width*.32,rect.top+rect.height*.35,{steps:6})
  await page.mouse.up()
  await draw(page,'箭头')
  await page.getByLabel('截图保存到').selectOption('capture')
  await page.getByLabel('速记原话').fill('分子是红色范围')
  await page.keyboard.press('Escape')
  await btn(page,'继续绘制').click()
  await expect(page.getByLabel('速记原话')).toHaveValue('分子是红色范围')
  await btn(page,'保存到速记').click()
  await expect(board(page)).toHaveCount(0)
  expect(captures[0]).toMatchObject({text:'分子是红色范围',context:{kind:'material',material_id:mid,position:2}})
  const {scene,original_base64,preview_base64,source}=writes[0]
  expect(source).toMatchObject({page:2,material_id:mid})
  expect(source.x).toBeCloseTo(.32,2)
  expect(source.y).toBeCloseTo(.35,2)
  expect(source.width).toBeCloseTo(.43,2)
  expect(source.height).toBeCloseTo(.14,2)
  expect(scene.width).toBe(Math.round(source.width*rect.x))
  expect(scene.height).toBe(Math.round(source.height*rect.y))
  expect(preview_base64).not.toBe(original_base64)
  const pixels=await page.evaluate(async data=>{
    const b=await createImageBitmap(new Blob([Uint8Array.from(atob(data),s=>s.charCodeAt(0))]))
    const ctx=document.createElement('canvas').getContext('2d')!
    ctx.canvas.width=b.width
    ctx.drawImage(b,0,0)
    return [1,b.width-2].map(x=>[...ctx.getImageData(x,1,1,1).data])
  },original_base64)
  expect(pixels).toEqual([[255,255,255,255],[255,0,0,255]])
})

test('在原有笔记图片上标注，保留原图及图题，二次回编不叠用已合成的预览',async({page})=>{
  const {stated,writes}=await setup(page)
  stated.note.blocks=[{id:'first',kind:'image',text:'本人图题',asset_id:'p1',ref:null}]
  const png=await page.evaluate(()=>{
    const el=document.createElement('canvas')
    el.width=300;el.height=185
    el.getContext('2d')!.fillRect(0,0,40,40)
    return el.toDataURL().split(',')[1]
  })
  await page.route('**/images/p1',r=>r.fulfill({contentType:'image/png',body:Buffer.from(png,'base64')}))
  await page.goto(url)
  await btn(page,'标注图片').click()
  await draw(page,'椭圆')
  await btn(page,'保存画稿').click()
  await btn(page,'保存笔记').click()
  await expect(btn(page,'离线包')).toBeEnabled()
  expect(stated.note.blocks[0]).toMatchObject({kind:'drawing',text:'本人图题'})
  expect(writes[0].original_base64).toBe(png)
  expect(writes[0].preview_base64).not.toBe(png)
  await btn(page,'编辑画稿').click()
  await btn(page,'撤销').click()
  await draw(page,'直线')
  await btn(page,'保存画稿').click()
  await expect(board(page)).toHaveCount(0)
  expect(writes[1].original_base64).toBe(png)
  expect(writes[1].scene.strokes.map((s:any)=>s.tool)).toEqual(['line'])
})

test('画板从空白导入图片可标注、下载 PNG，触碰外部链接或上传 SVG 不会取图',async({page})=>{
  const {writes}=await setup(page)
  await page.setViewportSize({width:320,height:650})
  await page.goto(url)
  await btn(page,'插入内容').click()
  await btn(page,'手绘画板').click()
  const file=page.getByLabel('导入底图',{exact:true})
  const external:string[]=[]
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/,r=>{external.push(r.request().url());return r.abort()})
  await file.setInputFiles({name:'image.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg><image href="https://example.invalid/x"/></svg>')})
  await expect(board(page).getByRole('alert')).toContainText('PNG')
  await draw(page,'画笔')
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{write:async([item]:ClipboardItem[])=>{
      const blob=await item.getType('image/png')
      if(blob.size<1)throw new Error('复制的图片是空的')
    }}})
  })
  await btn(page,'复制图片').click()
  await expect(board(page).getByRole('status')).toContainText('已复制图片')
  const download=page.waitForEvent('download')
  await btn(page,'下载 PNG').click()
  const out=await readFile(await (await download).path())
  expect([...out.subarray(0,4)]).toEqual([137,80,78,71])
  await btn(page,'撤销').click()
  await file.setInputFiles({name:'image.png',mimeType:'image/png',buffer:out})
  await expect(file).toHaveCount(0)
  await draw(page,'箭头')
  expect(await board(page).evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
  await btn(page,'保存画稿').click()
  await expect(board(page)).toHaveCount(0)
  expect(writes[0].original_base64).toBe(out.toString('base64'))
  expect(external).toEqual([])
})

for (const action of ['修改原图','删除原块','回收笔记','上传期间改图']) test('画板保留笔迹，不覆盖另一页'+action,async({page})=>{
  const {drawings,writes,stated}=await setup(page)
  const initial='64564620-4b83-41a4-8745-8b3ee5fa622e'
  const next='44564620-4b83-41a4-8745-8b3ee5fa622e'
  for(const key of [initial,next])drawings.set(key,{id:key,owner:{kind:'note',id,material_id:mid},revision:1,source:null,source_url:null,
    scene:{version:1,width:500,height:300,strokes:[]},preview_url:'/api/artworks/'+key+'/preview',original_url:null,
    preview_base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='})
  const block={id:'fixed',kind:'drawing',text:'第一版',asset_id:initial,ref:null}
  stated.note.blocks=[block]
  stated.note.summary='第一版'
  await page.goto(url)
  await btn(page,'编辑画稿').click()
  await draw(page,'直线')
  const replace=()=>{
    stated.note={...stated.note,revision:2,summary:'另一窗口的修改',blocks:action==='删除原块'?
      [{id:'remote',kind:'plain',asset_id:null,ref:null,text:'另一窗口的修改'}]:[{...block,asset_id:next,text:'另一窗口的修改'}]}
  }
  if(action==='回收笔记'){
    const signal=(action:string)=>page.evaluate(({action,id})=>{
      const ch=new BroadcastChannel('study-trash-changed')
      ch.postMessage({action,items:[{kind:'note',id}]});ch.close()
    },{action,id})
    await signal('trash')
    await expect(board(page)).toContainText('暂不可用')
    const d=page.waitForEvent('download')
    await btn(page,'下载 PNG').click()
    expect((await d).suggestedFilename()).toContain('.png')
    await signal('restore')
    await expect(btn(page,'保存画稿')).toBeEnabled()
  }else{
    if(action==='上传期间改图') {
      await page.route('**/api/artworks/*',r=>{if(r.request().method()==='PUT')replace();return r.fallback()})
    }else{
      replace()
      const read=page.waitForResponse(r=>r.url().endsWith('/notes/'+id))
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
      await read
    }
    await btn(page,'保存画稿').click()
    await expect(btn(page,'另插为新块')).toBeVisible({timeout:2300})
    expect(stated.note.revision).toBe(2)
    expect(writes.length).toBe(action==='上传期间改图'?1:0)
    await btn(page,'另插为新块').click()
  }
  if(action==='回收笔记')await btn(page,'保存画稿').click()
  await expect(board(page)).toHaveCount(0)
  await btn(page,'保存笔记').click()
  await expect(btn(page,'离线包')).toBeEnabled()
  expect(writes.at(-1).scene.strokes).toHaveLength(1)
  expect(stated.note.blocks.at(-1).asset_id).toBe(writes.at(-1).key)
  if(action!=='回收笔记'){
    expect(stated.note.revision).toBe(3)
    expect(stated.note.blocks).toHaveLength(2)
    expect(stated.note.blocks[0].text).toBe('另一窗口的修改')
    if(action!=='删除原块')expect(stated.note.blocks[0].asset_id).toBe(next)
  }
})

test('速记详情重读失败时保留手稿，可下载且不再误发保存请求',async({page})=>{
  const {writes}=await setup(page)
  await page.goto('/learning?view=captures&capture=c')
  await btn(page,'新建画稿').click()
  await draw(page,'矩形')
  await page.route('**/api/learning/captures/c',r=>r.abort())
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await expect(board(page)).toContainText('暂不可用')
  await expect(btn(page,'保存画稿')).toBeDisabled()
  const download=page.waitForEvent('download')
  await btn(page,'下载 PNG').click()
  expect((await download).suggestedFilename()).toContain('.png')
  await page.keyboard.press('Escape')
  await btn(page,'放弃画稿').click()
  await expect(board(page)).toHaveCount(0)
  expect(writes.length).toBe(0)
})

async function cropVisible(page:Page) {
  await page.route('**/api/materials/m/file',r=>r.fulfill({contentType:'application/pdf',body:pdf()}))
  await page.goto(base)
  await btn(page,'下一页').click()
  await btn(page,'放大').click()
  await btn(page,'截取本页').click()
  await page.locator('.art-overlay').press('Enter')
  await expect(board(page).locator('canvas')).toBeVisible()
}

for(const mode of ['new','note','capture'])test('截图保存中断后补画改用新画稿编号，原目标只保留一条 · '+mode,async({page})=>{
  const {writes,captures}=await setup(page)
  let calls=0
  const sent:any[]=[]
  let current:any=mode==='new'?null:note
  await page.route(u=>u.pathname==='/api/course-notes',r=>r.fulfill({json:{items:[note],total:1}}))
  await page.route('**/api/materials/m/notes/*',r=>{
    const req=r.request()
    if(req.method()==='GET')return current?r.fulfill({json:current}):r.fulfill({status:404})
    const input=req.postDataJSON()
    const nid=req.url().split('/').at(-1)
    sent.push({nid,...input})
    if(mode==='new' && calls++===0)return r.abort()
    if(input.base_revision!==(current?.revision??0))return r.fulfill({status:409})
    current={...input,id:nid,material_id:mid,revision:input.base_revision+1}
    if(mode==='note' && sent.length===1)return r.abort()
    return r.fulfill({json:current})
  })
  if(mode==='capture')await page.route('**/api/artworks/*',r=>{
    if(r.request().method()==='PUT' && calls++===0){
      writes.push({key:r.request().url().split('/').at(-1),...r.request().postDataJSON()})
      return r.abort()
    }
    return r.fallback()
  })
  await cropVisible(page)
  await page.getByLabel('截图保存到').selectOption(mode)
  if(mode==='note')await page.getByLabel('选择课程笔记').selectOption(id)
  const save=btn(page,mode==='capture'?'保存到速记':'插入课程笔记')
  await save.click()
  await expect(board(page).getByRole('alert')).toBeVisible()
  await draw(page,'矩形')
  await save.click()
  await expect(board(page)).toHaveCount(0)
  expect(writes).toHaveLength(2)
  expect(writes[1].key).not.toBe(writes[0].key)
  expect(writes[1].owner).toEqual(writes[0].owner)
  if(mode==='capture')expect(captures).toHaveLength(1)
  else {
    expect(current.blocks.filter((b:any)=>b.kind==='drawing')).toHaveLength(1)
    expect(current.blocks.at(-1).asset_id).toBe(writes[1].key)
    expect(sent[0].nid).toBe(sent[1].nid)
  }
})

test('手机冷启动截取后在画布核对底图像素，笔画与文字随显示尺寸，保存操作不被裁切',async({page})=>{
  await setup(page)
  await page.setViewportSize({width:320,height:640})
  for(let i=0;i<3;i++){
    await cropVisible(page)
    const pixel=()=>board(page).locator('canvas').evaluate((el:HTMLCanvasElement)=>
      [...el.getContext('2d')!.getImageData(el.width-3,3,1,1).data])
    expect(await pixel()).toEqual([255,0,0,255])
    await draw(page,'画笔')
    expect(await pixel()).toEqual([255,0,0,255])
    await btn(page,'撤销').click()
    expect(await pixel()).toEqual([255,0,0,255])
    await expect(btn(page,'插入课程笔记')).toBeInViewport({ratio:1})
    for(const mode of ['capture','new']){
      const select=page.getByLabel('截图保存到')
      await select.selectOption(mode)
      expect(await select.evaluate(el=>el.clientWidth)).toBeGreaterThanOrEqual(88)
      const action=btn(page,mode==='new'?'插入课程笔记':'保存到速记')
      await expect(action).toBeInViewport({ratio:1})
      expect(await action.evaluate(el=>el.clientHeight)).toBeLessThanOrEqual(50)
    }
    await page.keyboard.press('Escape')
    await btn(page,'放弃画稿').click()
  }
})

test('讲义回收仍能从当前截图下载，不能向已隐藏讲义挂接',async({page})=>{
  const {writes}=await setup(page)
  await cropVisible(page)
  await draw(page,'矩形')
  await page.route('**/api/materials/m',r=>r.fulfill({status:404}))
  await page.evaluate(()=>{
    const ch=new BroadcastChannel('study-trash-changed')
    ch.postMessage({action:'trash',items:[{kind:'material',id:'m'}]});ch.close()
  })
  await expect(board(page)).toContainText('原记录暂不可用')
  await expect(btn(page,'插入课程笔记')).toBeDisabled()
  const download=page.waitForEvent('download')
  await btn(page,'下载 PNG').click()
  expect((await download).suggestedFilename()).toMatch(/png$/)
  expect(writes).toHaveLength(0)
})

for(const width of [320,390])test('窄屏空白画板放置文字默认可读，粗细按可见宽度换算 · '+width,async({page})=>{
  const {writes}=await setup(page)
  await page.setViewportSize({width,height:650})
  await page.goto('/learning?view=captures&capture=c')
  await btn(page,'新建画稿').click()
  await btn(page,'文字').click()
  await page.getByLabel('画板文字').fill('手写核对')
  const canvas=board(page).locator('canvas')
  await canvas.click()
  await expect(btn(page,'保存画稿')).toBeInViewport({ratio:1})
  const ratio=await canvas.evaluate((el:HTMLCanvasElement)=>el.getBoundingClientRect().width/el.width)
  await btn(page,'保存画稿').click()
  await expect(board(page)).toHaveCount(0)
  expect(writes[0].scene.strokes[0].size*ratio).toBeGreaterThanOrEqual(16)
})

for(const mode of ['capture','example','stale'])test('非笔记截图已入库但响应丢失，补画不重复挂图，其他窗口已修改必须另存 · '+mode,async({page})=>{
  const {drawings,writes,stated,captures}=await setup(page)
  await page.route('**/api/materials/m/questions',r=>r.fulfill({json:{items:[
    {id:'ex',page:2,material_id:mid,candidate:{stem:'勾股定理'}},
    {id:'wrong',page:1,material_id:mid,candidate:{stem:'不在本页'}},
  ]}}))
  await cropVisible(page)
  const example=mode==='example'
  await page.getByLabel('截图保存到').selectOption(example?'example':'capture')
  if(example){
    await page.getByLabel('选择同页例题').selectOption('ex')
    await expect(page.getByLabel('选择同页例题').locator('option')).toHaveCount(2)
  }
  stated.lost=true
  const save=btn(page,example?'关联例题':'保存到速记')
  await save.click()
  await expect(board(page).getByRole('alert')).toBeVisible()
  const key=writes[0].key
  if(mode==='stale')drawings.get(key).revision++
  await draw(page,'箭头')
  await save.click()
  if(mode==='stale'){
    await expect(btn(page,'另存为新画稿')).toBeVisible({timeout:1600})
    expect(writes).toHaveLength(1)
    await btn(page,'另存为新画稿').click()
  }
  await expect(board(page)).toHaveCount(0)
  expect(writes).toHaveLength(2)
  expect(writes[1].scene.strokes).toHaveLength(1)
  expect(captures).toHaveLength(example?0:1)
  if(mode==='stale'){
    expect(drawings.size).toBe(2)
    expect(writes[1].key).not.toBe(key)
    expect(writes[1].base_revision).toBe(0)
  }else{
    expect(drawings.size).toBe(1)
    expect(writes[1]).toMatchObject({key,base_revision:1,owner:writes[0].owner})
  }
})

test('截图速记的原话已写但响应丢失，重试核对第一次原话，再挂一张最终图',async({page})=>{
  const {writes}=await setup(page)
  const saved:any[]=[]
  await page.route('**/api/learning/captures/*',route=>{
    const req=route.request(),id=req.url().split('/').at(-1)
    if(req.method()==='GET')return route.fulfill({json:saved[0]})
    const input={id,...req.postDataJSON()}
    if(saved.length===0){saved.push(input);return route.abort()}
    expect(input).toEqual(saved[0])
    return route.fulfill({json:input})
  })
  await cropVisible(page)
  await page.getByLabel('截图保存到').selectOption('capture')
  const field=page.getByLabel('速记原话')
  await field.fill('先看分母')
  await btn(page,'保存到速记').click()
  await expect(board(page).getByRole('alert')).toBeVisible()
  await expect(field).toBeDisabled({timeout:1300})
  expect(writes).toHaveLength(0)
  await draw(page,'箭头')
  await btn(page,'保存到速记').click()
  await expect(board(page)).toHaveCount(0)
  expect(saved).toHaveLength(1)
  expect(saved[0].text).toBe('先看分母')
  expect(writes).toHaveLength(1)
  expect(writes[0].owner.id).toBe(saved[0].id)
  expect(writes[0].scene.strokes).toHaveLength(1)
})
