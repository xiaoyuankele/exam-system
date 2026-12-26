import { requestResponse, ApiError } from '../api'
import type { Scene, Stroke, Source, Drawing } from '../api/artworks'
import { encodeMedia } from '../capture/media'

export type Picture={blob:Blob,image:ImageBitmap}
export type Cut={blob:Blob,source:Source}
export type Seed={scene:Scene,original?:Picture,source?:Source|null,prior?:Drawing}

export const empty=():Scene=>({version:1,width:1440,height:900,strokes:[]})
export function point(el:HTMLCanvasElement,x:number,y:number) {
  const rect=el.getBoundingClientRect()
  return [Math.round(Math.min(1,Math.max(0,(x-rect.left)/rect.width))*el.width),
    Math.round(Math.min(1,Math.max(0,(y-rect.top)/rect.height))*el.height)]
}

export function stroke(ctx:CanvasRenderingContext2D,s:Stroke) {
  const {tool,size,color,points:p}=s
  const [x,y,a,b]=p
  ctx.save()
  ctx.lineCap=ctx.lineJoin='round'
  ctx.lineWidth=size
  ctx.strokeStyle=ctx.fillStyle=color
  if(tool==='highlight')ctx.globalAlpha=.33
  if(tool==='eraser')ctx.globalCompositeOperation='destination-out'
  ctx.beginPath()
  if(tool==='text') {
    ctx.font=size+'px "PingFang SC","Microsoft YaHei",sans-serif'
    ctx.textBaseline='top'
    s.text?.split('\n').forEach((line,i)=>ctx.fillText(line,x,y+i*size*1.25))
  } else if(tool==='rect')ctx.rect(x,y,a-x,b-y)
  else if(tool==='ellipse')ctx.ellipse((x+a)/2,(y+b)/2,Math.abs(a-x)/2,Math.abs(b-y)/2,0,0,Math.PI*2)
  else if(p.length===2) {
    ctx.arc(x,y,size/2,0,2*Math.PI)
    ctx.fill()
  } else {
    ctx.moveTo(x,y)
    for(let i=2;i<p.length;i+=2) ctx.lineTo(p[i],p[i+1])
    if(tool==='arrow') {
      const angle=Math.atan2(b-y,a-x)
      const length=Math.min(Math.hypot(b-y,a-x)*.45,Math.max(size*4,12))
      for(const d of [-.49,.49]) {
        ctx.moveTo(a,b)
        ctx.lineTo(a-length*Math.cos(angle+d),b-length*Math.sin(angle+d))
      }
    }
  }
  ctx.stroke()
  ctx.restore()
}
export function paint(canvas:HTMLCanvasElement,scene:Scene,original?:Picture) {
  const ctx=canvas.getContext('2d')!
  ctx.clearRect(0,0,canvas.width,canvas.height)
  for(const s of scene.strokes) stroke(ctx,s)
  // Composite behind the ink synchronously for both display and export.
  // Erasing a stroke can never remove pixels from the decoded original.
  ctx.save()
  ctx.globalCompositeOperation='destination-over'
  if(original)ctx.drawImage(original.image,0,0,scene.width,scene.height)
  else {ctx.fillStyle='white';ctx.fillRect(0,0,scene.width,scene.height)}
  ctx.restore()
}
export function png(canvas:HTMLCanvasElement) {
  return new Promise<Blob>((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('画面无法导出，请缩小范围。')),'image/png'))
}
export function raster({scene,original}:Seed) {
  const canvas=document.createElement('canvas')
  canvas.width=scene.width
  canvas.height=scene.height
  paint(canvas,scene,original)
  return png(canvas)
}

function checkSize(blob:Blob) {
  if(blob.size>15*1024*1024) throw new Error('图片超过 15 MiB，请缩小范围或换一张图。')
}
export async function binary(blob:Blob) {
  checkSize(blob)
  return (await encodeMedia(blob)).data_base64
}
export async function picture(input:Blob|string) {
  if(typeof input==='string' && !/^\/api\/(materials|scratch|artworks|learning)\//.test(input))
    throw new ApiError(400,'只能从本机载入原图。')
  const file=typeof input==='string'?await (await requestResponse(input,{redirect:'error'})).blob():input
  checkSize(file)
  const bytes=new Uint8Array(await file.slice(0,12).arrayBuffer())
  if(!(['image/png','image/jpeg','image/webp'].includes(file.type) &&
    (bytes[0]===137 && bytes[1]===80 || bytes[0]===255 && bytes[1]===216 || String.fromCharCode(...bytes.slice(8))==='WEBP')))
    throw new Error('请选择静态 PNG、JPEG 或 WebP 图片。')
  const image=await createImageBitmap(file)
  if(Math.max(image.width,image.height)>8192 || image.width*image.height>16_000_000) {
    image.close()
    throw new Error('图片尺寸过大。单边最多 8192 像素，总计不超过 1600 万像素。')
  }
  return {blob:file,image}
}
export const message=(e:unknown)=>e instanceof Error?e.message:'操作未完成，请重试。'
export const sceneFor=({image}:Picture):Scene=>({...empty(),width:image.width,height:image.height})
export function validate(scene:Scene) {
  if(scene.strokes.length>2000 || scene.strokes.reduce((sum,s)=>sum+s.points.length,0)>200000 ||
    new Blob([JSON.stringify(scene)]).size>2*1024*1024)
    throw new Error('画稿超过 2000 笔、10 万点或 2 MiB，请撤销部分笔画后再试。')
}
export function download(blob:Blob,name:string) {
  const link=document.createElement('a')
  const url=URL.createObjectURL(blob)
  link.href=url
  link.download=name
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}
