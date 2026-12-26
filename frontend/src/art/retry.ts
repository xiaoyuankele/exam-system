import { ApiError, requestResponse } from '../api'
import { getDrawing, type Drawing, type Input, type Scene, type Source } from '../api/artworks'
import { binary } from './paint'

export type Receipt={id:string,body:Input,prior?:Drawing}
export const uncertain=(error:unknown)=>!(error instanceof ApiError) || error.status<400 || error.status>=500

function signature(s:Scene) {
  return JSON.stringify([s.version,s.width,s.height,s.strokes.map(t=>[t.tool,t.color,t.size,t.points,t.text??null])])
}
function origin(s?:Source|null) {
  return s?[s.material_id,s.page,s.x,s.y,s.width,s.height].join('|'):''
}
async function matches(url:string,bytes:string) {
  const res=await requestResponse(url,{redirect:'error'})
  return (await binary(await res.blob()))===bytes
}

// A lost response is not proof that the server discarded the write. In
// particular, changing the scene does not imply that this is a new figure.
export async function recover({id,body,prior}:Receipt) {
  const found=await getDrawing(id,body.owner).catch(e=>{
    if(!prior && e instanceof ApiError && e.status===404)return undefined
    throw e
  })
  if(!found)return undefined
  if(prior && found.revision===prior.revision && signature(found.scene)===signature(prior.scene))return prior
  const source=prior?.source ?? body.source
  if(found.revision!==body.base_revision+1 || signature(found.scene)!==signature(body.scene) ||
    origin(found.source)!==origin(source) || !await matches(found.preview_url,body.preview_base64) ||
    (body.original_base64 && (!found.original_url || !await matches(found.original_url,body.original_base64))))
    throw new ApiError(409,'画稿与上次提交的内容不一致，请另存或先下载 PNG。')
  return found
}
