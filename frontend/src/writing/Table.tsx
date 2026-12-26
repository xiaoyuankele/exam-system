import { useState } from 'react'
import { Scroll } from './Scroll'

export const blankTable='| 项目 | 数值 |\n| --- | --- |\n|  |  |'

function read(text:string) {
  const rows=text.trim().split(/\r?\n/).map(line=>{
    const cells=['']
    const s=line.trim().replace(/^\|/,'').replace(/\|$/,'')
    for(let i=0;i<s.length;i++) {
      if(s[i]==='|') cells.push('')
      else {
        if(s[i]==='\\' && ['\\','|'].includes(s[i+1])) i++
        cells[cells.length-1]+=s[i]
      }
    }
    return cells.map(c=>c.replace(/^ | $/g,''))
  })
  if(rows.length<2 || !rows[1].every(c=>/^:?-{3,}:?$/.test(c.trim())) ||
    rows.some(r=>r.length!==rows[0].length) || rows.length*rows[0].length>2000) return null
  rows.splice(1,1)
  return rows
}
const write=(rows:string[][])=>[rows[0],rows[0].map(()=>'---'),...rows.slice(1)]
  .map(row=>'| '+row.map(cell=>cell.replace(/[\\|]/g,'\\$&')).join(' | ')+' |').join('\n')

export default function Table({text,change}:{text:string,change?:(s:string)=>void}) {
  const [source,setSource]=useState(false)
  const [spot,setSpot]=useState([0,0])
  const rows=read(text)
  const col=rows?Math.min(rows[0].length-1,spot[1]):0
  const line=rows?Math.min(rows.length-1,spot[0]):0
  const grid=change && rows && !source
  return <>
    {change && <div className="write-actions">
      {grid && <>
        <button type="button" onClick={()=>change(write([...rows,rows[0].map(()=>'')]))}>添加行</button>
        <button type="button" onClick={()=>change(write(rows.map(r=>[...r,''])))}>添加列</button>
        <button type="button" disabled={line===0} onClick={()=>change(write(rows.filter((_,i)=>i!==line)))}>删除第 {line+1} 行</button>
        <button type="button" disabled={rows[0].length<2} onClick={()=>change(write(rows.map(row=>row.filter((_,i)=>i!==col))))}>删除第 {col+1} 列</button>
      </>}
      {rows && <button type="button" onClick={()=>setSource(!source)}>{source?'返回表格':'表格源码'}</button>}
    </div>}
    {(!rows || source) && (change ? <textarea aria-label="表格源码" rows={4} value={text} onChange={e=>change(e.target.value)}/> : <pre>{text}</pre>)}
    {!rows ? <small className="write-warning">无法显示表格。请检查列数、分隔行和表格大小，源码已保留。</small>
      : <Scroll label="表格">
        <table><tbody>{rows.map((r,i)=><tr key={i}>{r.map((s,j)=>{
          const Cell=i?'td':'th'
          return <Cell key={j}>{grid ? <textarea rows={1} aria-label={'第 '+(i+1)+' 行第 '+(j+1)+' 列'} value={s}
            onFocus={()=>setSpot([i,j])} onChange={e=>{r[j]=e.target.value.replace(/[\r\n]+/g,' ');change(write(rows))}}/>:s}</Cell>
        })}</tr>)}</tbody></table>
      </Scroll>}
  </>
}
