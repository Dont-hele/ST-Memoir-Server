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
const compact=s=>s.normalize('NFKC').replace(/\s+/gu,' ').trim()
// Keep names, negation, numbers and punctuation in exact comparisons. A
// similar embedding alone cannot establish that two accounts are duplicates.
function grams(text){
 const words=new Set()
 for(let j=1;j<text.length;j++)words.add(text.slice(j-1,j+1))
 return words
}
function similarity(a,b){
 let n=0
 for(const k of a)if(b.has(k))n++
 return 2*n/(a.size+b.size||1)
}
function support(details){
 const sources=[]
 for(const d of details){
  if(d.inherited||d.penalty||d.direct<=0)continue
  const text=compact(d.content),tokens=grams(text)
  if(sources.some(s=>s.text.includes(text)||text.includes(s.text)||similarity(tokens,s.tokens)>.78))continue
  sources.push({text,tokens,score:Math.min(d.direct,d.score)})
  if(sources.length===3)break
 }
 const [a=0,b=0,c=0]=sources.map(s=>s.score)
 return {best:a,extra:.03*b+.01*c}
}
export function select(events,opts,full,cosine,vectors,sparse){
 const min=opts.min??42,limit=Math.min(100,opts.limit??25),tokenLimit=opts.tokenLimit??4000
 const floor=Math.min(limit,opts.floor??3),peopleLimit=Math.min(limit,opts.peopleLimit??2)
 const chosen=[],covered=new Set(),seen=[],pending=[],costs=new Map(),exclusions=new Map()
 let slices=0,spent=0
 const pool=[...events.values()],facts=new Map()
 const describe=e=>{
  if(!facts.has(e)){
   const text=compact(e.item.content)
   facts.set(e,{text,tags:new Set(e.item.tags.map(t=>JSON.stringify(t))),grams:grams(text)})
  }
  return facts.get(e)
 }
 function evaluate(c){
  const details=costs.get(c),proof=details[0]
  const required=proof&&(c.own===0||c.own<min)&&proof.score>c.own
  const d=required?proof:null
  const {best,extra}=c.backing
  // A parent below threshold must bring its evidence. If the proof cannot
  // fit, discard its contribution before trying the next one.
  const backed=d?Math.max(c.own,d.score-c.penalty):c.own
  const gain=c.phase==='direct'&&best?Math.min(16,(d?0:.12*best)+extra):0
  c.combined=Math.min(100,backed+gain)
  c.proofScore=d?backed:undefined
  c.detailGain=c.combined-backed
  const value=c.combined-c.deduction
  c.coverageBonus=c.phase==='direct'&&value>0?Math.max(reward(c),d?reward(d):0):0
  c.final=Math.max(0,Math.min(100,value+c.coverageBonus))
  return d
 }

 for(const e of pool){
  e.final=e.score;e.deduction=0
  costs.set(e,e.details.splice(0).sort((a,b)=>b.score-a.score))
  e.backing=support(costs.get(e))
 }
 function reward(s){
  const values=s.support.map((x,j)=>Math.max(0,x-(seen[j]||0))).filter(x=>x>=.38)
  return Math.min(12,values.reduce((a,b)=>a+b*8,0))
 }
 function cover(s){s.support.forEach((x,j)=>seen[j]=Math.max(seen[j]||0,x))}
 function penalize(c,p){
  const batch=c.item.batchSource||p.item.batchSource
  const together=batch?c.item.floors[0]===p.item.floors[0]:c.item.floors.some(f=>p.item.floors.includes(f))
  if(c.phase!=='direct'||!c.own&&!costs.get(c).length)return
  if(!together&&c.item.content.trim()!==p.item.content.trim())return
  const a=describe(c),b=describe(p)
  if(a.text===b.text&&[...a.tags].every(t=>b.tags.has(t))&&
     costs.get(c).every(d=>costs.get(p).some(x=>compact(x.content)===compact(d.content)))){
   c.duplicate=true
   return
  }
  if(!together||batch||full||costs.get(c).length||a.text.length<12||
     /[0-9]|终于|完成|曾经|承诺|答应|随后|次日|后来|再次|已经|不再|尚未|改为|改口/.test(a.text))return
  if(similarity(a.grams,b.grams)<.85)return
  const sim=cosine(vectors[c.id]?.[1],vectors[p.id]?.[1])
  // Never turn a qualifying near-match into a rejection by this penalty.
  if(sim>.92)c.deduction=Math.max(c.deduction,Math.min(3,Math.max(0,c.own-min)))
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
 // On ties, prefer an identical account carrying more matched detail.
 for(const phase of ['direct','graph','person']){
  if(phase==='person'&&(!sparse||chosen.length))break
  while(slices<limit){
   if(phase==='person'&&chosen.length>=peopleLimit)break
   const candidates=[]
   for(const c of pool){
    if(c.out||c.reason||c.phase!==phase)continue
    if(c.duplicate)continue
    const d=evaluate(c)
    if(c.final<=0)continue
    const backup=phase==='direct'&&c.final<min
    if(!backup||chosen.length<floor)candidates.push({c,d,backup,score:c.final})
   }
   for(const [c,d] of pending){
    if(d.done)continue
    d.coverageBonus=reward(d)
    const score=d.final=Math.min(100,d.score+d.coverageBonus)
    candidates.push({c,d,more:true,backup:false,score})
   }
   if(!candidates.length)break
   // Recompute coverage only when the selection changes or a second proof
   // must compete. A series of oversized items can be skipped in one pass.
   candidates.sort((a,b)=>a.backup-b.backup||b.score-a.score||
    (b.d?.score??b.c.combined)-(a.d?.score??a.c.combined)||
    costs.get(b.c).length-costs.get(a.c).length)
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
     costs.get(c).shift();c.backing=support(costs.get(c))
     if(costs.get(c).length||c.own>0&&!c.weak)break
    }
    c.reason=reason
   }
  }
 }
 const skipped=pool.filter(e=>!e.out)
 for(const e of pool){
  delete e.cost
  if(!e.out&&!e.reason)evaluate(e)
  delete e.backing
  if(e.out)continue
  if(e.duplicate){e.final=0;e.reason='内容重复';continue}
  e.reason??=e.represented?'常驻表格已有':e.phase==='person'?'人物保底未入选':
   e.weak&&e.phase!=='graph'&&!costs.get(e).length?'仅匹配人物，缺少事件依据':
   e.final<=0?'无有效匹配':e.phase==='direct'&&e.final<min?'低于事件阈值':
   slices>=limit?'超过切片上限':e.phase==='graph'?'关联未入选':'未入选'
 }
 for(const [c,d] of pending)if(!c.details.includes(d)&&!exclusions.has(d.id))exclusions.set(d.id,'超过切片上限')
 skipped.sort((a,b)=>b.final-a.final)
 return {chosen,covered,floor,pool:skipped,exclusions,budget:{limit,tokenLimit,slices,tokens:Math.ceil(spent/4),peopleLimit}}
}
