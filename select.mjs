import {yaml} from './protocol.mjs'
// Quarter units avoid rounding each event; the newline between two YAML items costs one unit.
const units=s=>3*(s.match(/[\u3000-\u9fff]/g)||[]).length+s.length
export const estimate=s=>Math.ceil(units(s)/4)
function output(c){
 const field=k=>c.item.tags.filter(a=>a[0]===k).map(a=>a.at(-1)).join('、')
 const out={时间:[field('日期'),field('时间')].filter(Boolean).join(' '),地点:field('地点'),天气:field('天气'),总结:c.item.content}
 for(const k in out)if(!out[k])delete out[k]
 if(c.note)out.当前状态提示=c.note
 return out
}
export function select(events,opts,full,cosine,vectors,sparse){
 const min=opts.min??42,limit=Math.min(100,opts.limit??25),tokenLimit=opts.tokenLimit??4000
 const floor=Math.min(limit,opts.floor??3),peopleLimit=Math.min(limit,opts.peopleLimit??2)
 const chosen=[],covered=new Set(),seen=[],pending=[],costs=new Map(),exclusions=new Map()
 let slices=0,spent=0
 const pool=[...events.values()]
 for(const e of pool){
  e.final=e.score;e.deduction=0
  costs.set(e,e.details.splice(0).sort((a,b)=>b.score-a.score))
 }
 function reward(s){
  const values=s.support.map((x,j)=>Math.max(0,x-(seen[j]||0))).filter(x=>x>=.38)
  return Math.min(12,values.reduce((a,b)=>a+b*8,0))
 }
 function cover(s){s.support.forEach((x,j)=>seen[j]=Math.max(seen[j]||0,x))}
 function penalize(c,p){
  const batch=c.item.batchSource||p.item.batchSource
  const together=batch?c.item.floors[0]===p.item.floors[0]:c.item.floors.some(f=>p.item.floors.includes(f))
  if(!together)return
  if(c.item.content.trim()===p.item.content.trim()&&!costs.get(c).length){c.deduction=101;return}
  if(batch||full||costs.get(c).length||/\d/.test(c.item.content))return
  const sim=cosine(vectors[c.id]?.[1],vectors[p.id]?.[1])
  c.deduction=Math.max(c.deduction||0,sim>.97?25:sim>.93?15:sim>.87?5:0)
 }
 // Only an admitted event can offer its optional details. For a detail-only hit
 // its parent and the supporting detail are one atomic, two-slice candidate.
 function take(c,d,more){
  const out=more?{...c.out}:output(c)
  if(d)out.细节=[...(out.细节||[]),d.content]
  const next=units(yaml([out])),delta=next-(more?c.cost:0)+Number(!more&&chosen.length>0)
  if(spent+delta>tokenLimit*4)return false
  spent+=delta;c.cost=next;c.out=out
  if(!more){
   chosen.push(c);slices++;cover(c)
   for(const f of c.item.floors)covered.add(f)
   for(const x of costs.get(c))if(x!==d)pending.push([c,x])
   for(const p of pool)if(!p.out&&!p.reason)penalize(p,c)
  }
  if(d){c.details.push(d);slices++;cover(d)}
  return true
 }
 for(const phase of ['direct','graph','person']){
  if(phase==='person'&&(!sparse||chosen.length))break
  while(slices<limit){
   if(phase==='person'&&chosen.length>=peopleLimit)break
   const candidates=[]
   for(const c of pool){
    if(c.out||c.reason||c.phase!==phase)continue
    const proof=costs.get(c)[0]
    const required=proof&&(c.own===0||c.own<min)&&proof.score>c.own
    const d=required?proof:null
    const value=(d?Math.max(c.own,d.score-c.penalty):c.own)-(c.deduction||0)
    c.coverageBonus=phase==='direct'?Math.max(reward(c),d?reward(d):0):0
    const merit=value+c.coverageBonus
    c.final=value>0?Math.min(100,merit):value
    if(value<=0)continue
    if(phase==='direct'&&value<min){
     if(chosen.length<floor)candidates.push({c,d,backup:true,score:c.final})
     continue
    }
    candidates.push({c,d,backup:false,score:merit})
   }
   for(const [c,d] of pending){
    if(d.done)continue
    const score=d.score+reward(d)
    candidates.push({c,d,more:true,backup:false,score})
   }
   if(!candidates.length)break
   // Recompute coverage only when the selection changes or a second proof
   // must compete. A series of oversized items can be skipped in one pass.
   candidates.sort((a,b)=>a.backup-b.backup||b.score-a.score)
   for(const {c,d,more,backup} of candidates){
    if(more)d.done=true
    const tooMany=d&&!more&&slices+2>limit
    if(!tooMany&&take(c,d,more)){
     if(!more){
      if(backup||phase==='person')c.fallback=true
      c.reason=phase==='person'?'人物保底':phase==='graph'?'关联补充':backup?'保底入选':'入选'
     }
     break
    }
    const reason=tooMany?'父事件与细节超出切片上限':'超过 Token 预算'
    if(d)exclusions.set(d.id,reason)
    if(more)continue
    if(d){
     costs.get(c).shift()
     if(costs.get(c).length||c.own>0&&!c.weak)break
    }
    c.reason=reason
   }
  }
 }
 const skipped=pool.filter(e=>!e.out)
 for(const e of pool){
  delete e.cost
  if(e.out)continue
  e.reason??=e.represented?'常驻表格已有':e.deduction===101?'同批重复':e.phase==='person'||e.weak&&e.phase!=='graph'&&!costs.get(e).length?'仅匹配人物，缺少事件依据':e.final<=0?'无有效匹配':slices>=limit?'超过切片上限':e.phase==='graph'?'关联未入选':e.deduction?'相似度扣分后低于阈值':'低于事件阈值'
 }
 // Apply bounded graph points only after direct seats are fixed.
 for(const c of chosen)if(c.phase==='direct'&&c.graph)c.final=Math.min(100,c.final+c.graph)
 for(const [c,d] of pending)if(!c.details.includes(d)&&!exclusions.has(d.id))exclusions.set(d.id,'超过切片上限')
 skipped.sort((a,b)=>b.final-a.final)
 return {chosen,covered,floor,pool:skipped,exclusions,budget:{limit,tokenLimit,slices,tokens:Math.ceil(spent/4),peopleLimit}}
}
