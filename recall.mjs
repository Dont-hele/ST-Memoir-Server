import {prepareLex} from './lexicon.mjs'
import {yaml} from './protocol.mjs'
export const weights={D:[25,30,25,20],E:[25,20,35,20]}
export function vectorText(row){return [row.tags.map(tag=>tag.join(' ')).join('\n'),row.content]}
const uniq=a=>[...new Set(a)], clean=t=>t.normalize('NFKC').toLowerCase().replace(/[一二三四五六七八九十]+(?=楼)/g, n=>{const x='零一二三四五六七八九';if(!/^([一二三四五六七八九]?十)?[一二三四五六七八九]?$/.test(n))return n;const [a,b]=n.split('十');return String(b==null?x.indexOf(a):(x.indexOf(a)||1)*10+x.indexOf(b))})
function words(t){
 const terms=[]
 for(const [s] of clean(t).matchAll(/[\p{Script=Han}]+|[a-z0-9]+/gu)){
  if(!/^[\u3400-\u9fff]/.test(s)||s.length<2){terms.push(s);continue}
  for(let i=0;i<s.length-1;i++)terms.push(s.slice(i,i+2))
 }
 return terms
}
function cosine(a,b){
 if(!a?.length||a.length!==b?.length)return 0
 let aa=0,bb=0,ab=0
 for(let i=0;i<a.length;i++){aa+=a[i]*a[i];bb+=b[i]*b[i];ab+=a[i]*b[i]}
 return ab/Math.sqrt(aa*bb)||0
}
function engine(texts,tokenize){
 const df=new Map(),docs=texts.map(t=>{
  const tokens=tokenize(t), map=new Map()
  for(const w of tokens)map.set(w,(map.get(w)||0)+1)
  for(const w of map.keys())df.set(w,(df.get(w)||0)+1)
  return {map,n:tokens.length}
 })
 const avg=docs.reduce((s,d)=>s+d.n,0)/docs.length||1
 const idf=w=>Math.log(1+(docs.length-(df.get(w)||0)+.5)/((df.get(w)||0)+.5))
 return (query)=>docs.map(({n,map})=>{
  let sum=0
  for(const [w,f] of query){
   const tf=map.get(w)
   if(tf)sum+=f*idf(w)*tf*2.2/(tf+1.2*(.25+.75*n/avg))
  }
  return sum
 })
}
function numDate(row){
 const str=row.tags.filter(([k])=>['日期','时间'].includes(k)).map(t=>t.at(-1)).join(' ')
 const m=str.match(/(\d{3,4})[年/.-](\d{1,2})[月/.-](\d{1,2})/)
 return m?+m[1]*10000+Number(m[2])*100+Number(m[3]):0
}
const importance={日期:10,事件:10,人物:9,时间节点:9,专有名词:9,地点:8,物品:8,节日与纪念日:8,行为:7,身体状态:7,身体部位:6,心理状态:5,特殊情节:6,感官特征:5,时间:4,天气:3,氛围:3}
function structure(row,q,resolve,weight){
 let hit=0,penalty=0
 const evidence=[]
 for(const [key,...v] of row.tags){
  const subj=key==='人物'?v[0]:v.length>1?v[0]:''
  const values=key==='人物'?[v[0]]:v.at(-1).split(/[,，]/)
  const bound=subj&&q.includes(resolve(subj))
  for(const t of values){
   if(t&&q.includes(resolve(t))){
    const factor=key==='人物'?({'提及':.35,'次要':.6}[v.at(-1)]||1):subj&&!bound?.4:1
    hit+=(importance[key]||4)*factor*weight(resolve(t))
    evidence.push(key+' '+t)
    break
   }
  }
 }
 const dates=uniq(q.match(/\d{4}[-年/]\d{1,2}[-月/]\d{1,2}日?/g)||[])
 if(dates.length===1&&numDate(row)&&numDate({tags:[['日期',dates[0]]]})!==numDate(row))penalty=15
 return {m:Math.min(1,hit/25),penalty,evidence}
}
function unit(v){const mag=Math.sqrt(v.reduce((a,x)=>a+x*x,0))||1;return v.map(x=>x/mag)}
export function recall({rows,query,dict='',vectors={},qv,fv,lex=prepareLex(rows,query,dict),opts={},history={}}){
 const {q,resolve,vocab,people,focus,core}=lex
 const texts=rows.map(r=>vectorText(r).map(resolve))
 const index=new Map(vocab.map(t=>[clean(t.name),t]))
 const weight=t=>index.get(clean(t))?.weight??1
 const starts=new Map()
 for(const term of index.keys()){
  if(!starts.has(term[0]))starts.set(term[0],[])
  starts.get(term[0]).push(term)
 }
 for(const a of starts.values())a.sort((a,b)=>b.length-a.length)
 function tokenize(t){
  const s=clean(t),out=[]
  let last=0
  for(let i=0;i<s.length;i++){
   const hit=starts.get(s[i])?.find(w=>s.startsWith(w,i))
   if(!hit)continue
   out.push(...words(s.slice(last,i)),hit)
   if(index.get(hit).kind!=='人物')out.push(...words(hit).filter(x=>x!==hit))
   last=i+hit.length;i=last-1
  }
  return out.concat(words(s.slice(last)))
 }
 const bm=[0,1].map(k=>engine(texts.map(t=>t[k]),tokenize))
 const specific=!!focus, namesOnly=people.length&&!specific
 const qs=new Map(uniq(tokenize(q)).map(t=>[t,namesOnly?1:weight(t)]))
 const meaningful=uniq(tokenize(focus||q)).filter(w=>w.length>1&&index.get(w)?.kind!=='人物'&&weight(w)>0&&clean(core).includes(w)&&!/^(那件|事情|后来|最后|怎么|什么|愿意|一起|两个|如何|那条|当年|曾经|多年|答应|帮他|当时|发生|那个|还是|为何|究竟|最大)$/.test(w))
 const features=rows.map((r,i)=>{
  const f=structure(r,q,resolve,namesOnly?()=>1:weight)
  const doc=clean(texts[i].join(' '))
  const hits=meaningful.filter(w=>doc.includes(w))
  const semantic=fv?cosine(vectors[r.id]?.[1],fv):0
  const named=people.some(t=>doc.includes(clean(t.name)))
  const weak=specific&&!hits.length&&semantic<Math.max(.58,opts.sim??.35)
  return {...f,hits,named,semantic,weak}
 })
 const channels=[0,1].map(k=>rows.map(r=>vectors[r.id]?.[k]))
 const baseWeights=opts.weights||weights
 const stats={}, rawFields=['Tag 向量','Tag BM25','正文向量','正文 BM25']
 function rank(search,V,first){
  const columns=[]
  for(const k of [0,1])columns.push(channels[k].map(v=>specific&&fv?.length ? .25*cosine(v,V?.[k])+.75*cosine(v,fv) : cosine(v,V?.[k])),bm[k](search))
  const ranks=columns.map((scores,j)=>{
   const index=new Map()
   scores.map((x,i)=>[x,i]).filter(([x])=>x>(j%2?0:opts.sim??.35)).sort((a,b)=>b[0]-a[0]).slice(0,100).forEach(([,i],r)=>index.set(i,r+1))
   return index
  })
  const cal=columns.map((scores,j)=>{
   const n=scores.length||1, mean=scores.reduce((a,b)=>a+b,0)/n
   const sd=Math.sqrt(scores.reduce((s,x)=>s+(x-mean)**2,0)/n)||.01
   const prev=history[j], blend=prev?Math.min(.8,prev.n/30):0
   if(first)stats[j]={n:(prev?.n||0)+1,mean:blend*(prev?.mean||0)+(1-blend)*mean,sd:blend*(prev?.sd||0)+(1-blend)*sd}
   const mu=blend*(prev?.mean||0)+(1-blend)*mean, sigma=Math.max(.03,blend*(prev?.sd||0)+(1-blend)*sd)
   return scores.map(x=>.82*(j%2?x/(x+1.4):x)+.18/(1+Math.exp(1-(x-mu)/sigma)))
  })
  return rows.map((row,i)=>{
   const w=baseWeights[row.id[0]]||weights.E
   let R=0,Q=0,total=0
   const raw={}
   for(let j=0;j<4;j++){
    const pos=ranks[j].get(i)
    if(j%2||V?.[j/2]?.length)total+=w[j]
    if(!pos)continue
    R+=w[j]*21/(20+pos);Q+=w[j]*cal[j][i]
    raw[rawFields[j]]=[+columns[j][i].toFixed(4),pos]
   }
   const {hits,weak,named,m}=features[i]
   const absolute=total?Q/total:0,relative=total?R/total:0
   const base=100*absolute*(.75+.25*relative)
   const matched=hits.length&&(w[1]&&ranks[1].has(i)||w[3]&&ranks[3].has(i))
   const strength=matched?Math.min(.79,.45+.12*(hits.length-1)+.19*hits.length/meaningful.length):0
   const confidence=w[2]>0&&ranks[2].has(i)?Math.max(0,columns[2][i]-.4)*.86:0
   const tag=.32*m,boost=Math.max(confidence,strength,tag,namesOnly&&named?.54:0)
   const direct=weak?0:Math.min(100,base+(100-base)*boost)
   return {i,id:row.id,raw,...features[i],absolute,relative,base,boost,direct,graph:0,prf:0}
  })
 }
 const first=rank(qs,[qv,qv],true)
 const sorted=first.filter(x=>!x.penalty).sort((a,b)=>b.direct-a.direct)
 const byId=new Map(first.map(x=>[x.id,x]))
 const intent=/为什么|起因|为何|怎么会/.test(q)?/起因|前置/:/后来|结果/.test(q)?/结果|延续/:/约定|承诺/.test(q)?/约定|承诺/:/a^/
 const edges=new Map(),concepts=new Map()
 function link(a,b,w){
  if(!byId.has(a)||!byId.has(b)||a===b)return
  if(!edges.has(a))edges.set(a,new Map())
  const targets=edges.get(a);targets.set(b,Math.max(w,targets.get(b)||0))
 }
 for(const r of rows){
  for(const [dest,why] of r.related||[]){
   const w=/起因/.test(why)?.95:/结果|延续|承诺|伏笔/.test(why)?.9:/相似/.test(why)?.6:.75
   link(r.id,dest,Math.min(1,w+(intent.test(why)?.08:0)));link(dest,r.id,.8)
  }
  if(r.parent){link(r.id,r.parent,.9);link(r.parent,r.id,.65)}
  for(const [k,...v] of r.tags){
   if(['人物','时间','氛围','天气'].includes(k))continue
   for(const name of v.at(-1).split(/[,，]/)){
    const key=k+':'+name
    if(!concepts.has(key))concepts.set(key,new Set())
    concepts.get(key).add(r.id)
   }
  }
 }
 for(const ids of concepts.values())if(ids.size<=12)for(const a of ids)for(const b of ids)link(a,b,.55)
 const full=/完整经过|来龙去脉|从头到尾/.test(q)
 if(opts.graph!==false)for(const s of sorted.slice(0,15)){
  if(s.direct<60)break
  function visit(id,score,trail){
   for(const [to,w] of [...(edges.get(id)||[])].sort((a,b)=>b[1]-a[1]).slice(0,10)){
    if(trail.includes(to))continue
    const item=byId.get(to),g=score*(full?Math.min(1,w*1.1):w)*(trail.length>1?.85:1)
    if(item.weak||specific&&!full&&item.direct<15)continue
    if(g>item.graph){item.graph=g;item.path=[...trail,to]}
    if(trail.length===1&&g>=30&&!item.penalty)visit(to,g,[...trail,to])
   }
  }
  visit(s.id,s.direct,[s.id])
 }
 const seen=new Map(),terms=new Map()
 const feedback=sorted.filter(s=>{
  const id=rows[s.i].parent||s.id,n=seen.get(id)||0
  if(n>=2||s.direct<70)return false
  seen.set(id,n+1);return true
 }).slice(0,8)
 const mix=opts.prf===false||!feedback.length?0:qs.size>=10?.15:qs.size<4?.4:.3
 let expanded=[]
 if(mix){
  const w=feedback.map((x,i)=>(x.direct/100)**2/Math.log2(2+i))
  const total=w.reduce((s,v)=>s+v,0)
  feedback.forEach((x,i)=>{
   for(const word of uniq(tokenize(texts[x.i].join(' '))))if(!qs.has(word)&&weight(word)>.4)terms.set(word,(terms.get(word)||0)+w[i]/total)
  })
  expanded=[...terms].sort((a,b)=>b[1]-a[1]).slice(0,12)
  const newQ=new Map([...qs].map(([t])=>[t,(1-mix)*qs.get(t)]))
  for(const [t,v] of expanded)newQ.set(t,mix*v)
  const blend=channels.map(col=>{
   if(!qv)return null
   const out=unit(qv).map(v=>v*(1-mix))
   feedback.forEach((x,i)=>{
    if(col[x.i]?.length===out.length)unit(col[x.i]).forEach((v,j)=>out[j]+=v*mix*w[i]/total)
   })
   return unit(out)
  })
  const trust=.9*feedback.reduce((s,x,i)=>s+w[i]*x.direct/100,0)/total
  for(const p of rank(newQ,blend,false))if(!p.weak&&first[p.i].direct>=15&&!feedback.some(x=>x.id===p.id))first[p.i].prf=p.direct*trust
 }
 const events=new Map()
 for(const s of first){
  const [h,m,l]=[s.direct,s.graph,s.prf].sort((a,b)=>b-a)
  s.score=Math.max(0,h+(100-h)*(.3*m+.15*l)/100-s.penalty)
  if(!s.id.startsWith('E'))continue
  events.set(s.id,{...s,details:[],item:rows[s.i]})
 }
 for(const s of first){
  const r=rows[s.i]
  if(!r.parent||s.weak||s.direct<=0||Math.max(s.direct,s.prf)-s.penalty<(opts.detail??46))continue
  const e=events.get(r.parent)
  if(!e)continue
  if(e.direct>=(opts.min??42)&&e.item.content.includes(r.content)&&!/[“”「」0-9]|承诺|约定|答应/.test(r.content)){s.duplicate=true;continue}
  e.score=Math.max(e.score,Math.max(0,s.score-e.penalty))
  if(!e.details.some(d=>d.content===r.content))e.details.push({...s,content:r.content})
 }
 const pool=[...events.values()],chosen=[],covered=new Set(),skipped=[]
 const min=opts.min??42,limit=Math.min(25,opts.limit??25)
 while(pool.length&&chosen.length<limit){
  for(const c of pool){
   let redundancy=0
   for(const p of chosen){
    // Sharing a batch does not imply a shared scene.
    const batch=c.item.batchSource||p.item.batchSource
    const together=batch?c.item.floors[0]===p.item.floors[0]:c.item.floors.some(f=>p.item.floors.includes(f))
    if(!together)continue
    if(c.item.content.trim()===p.item.content.trim()&&!c.details.length){redundancy=101;break}
    if(batch||full||c.details.length||/\d/.test(c.item.content))continue
    const sim=cosine(vectors[c.id]?.[1],vectors[p.id]?.[1])
    redundancy=Math.max(redundancy,sim>.97?25:sim>.93?15:sim>.87?5:0)
   }
   c.deduction=redundancy;c.final=c.score-redundancy
  }
  pool.sort((a,b)=>b.final-a.final)
  const c=pool.shift()
  if(c.final<=0||c.final<min){pool.unshift(c);break}
  const t=c.item.tags,field=k=>t.filter(a=>a[0]===k).map(a=>a.at(-1)).join('、')
  const out={时间:[field('日期'),field('时间')].filter(Boolean).join(' '),地点:field('地点'),天气:field('天气'),总结:c.item.content}
  for(const k in out)if(!out[k])delete out[k]
  if(c.details.length)out.细节=c.details.map(d=>d.content)
  c.out=out;chosen.push(c);for(const f of c.item.floors)covered.add(f)
 }
 for(const e of pool)e.reason=e.weak&&!e.details.length?'仅匹配人物，缺少事件依据':e.final===0?'无有效匹配':e.deduction===101?'同批重复':e.final<min?(e.deduction?'相似度扣分后低于阈值':'低于事件阈值'):'超过事件上限'
 const order=new Map(rows.map((r,i)=>[r.id,i]))
 const chronological=[...chosen].sort((a,b)=>a.item.floors[0]-b.item.floors[0]||order.get(a.id)-order.get(b.id))
 // Undated memories keep their floor slots. Sort the dated slots by story date and clock.
 const stamp=r=>{
  const time=r.tags.find(t=>t[0]==='时间')?.at(-1).match(/(\d{1,2})[:：](\d{2})/)
  return numDate(r)*10000+(time?Number(time[1])*100+Number(time[2]):0)
 }
 const dated=chronological.filter(e=>numDate(e.item)).sort((a,b)=>stamp(a.item)-stamp(b.item))
 let cursor=0
 chronological.forEach((e,i)=>{if(numDate(e.item))chronological[i]=dated[cursor++]})
 const selected=new Set(chosen.flatMap(c=>[c.id,...c.details.map(d=>d.id)]))
 const candidates=first.filter(s=>s.score>0||s.weak&&s.named).sort((a,b)=>b.score-a.score)
 const scoresByChannel=candidates.slice(0,100).map(s=>{
  const row=rows[s.i],parent=events.get(row.parent||s.id)
  const reason=selected.has(s.id)?'入选':!row.parent?parent?.reason:s.weak?'缺少事件依据':s.duplicate?'事件正文已包含':Math.max(s.direct,s.prf)-s.penalty<(opts.detail??46)?'低于细节阈值':!parent?.out?'所属事件落选':'同事件细节重复'
  return {...s,reason,content:row.content.slice(0,120),parent:row.parent}
 })
 return {query,focus,dual:!!fv,stats,expanded,candidateCount:candidates.length,feedback:feedback.map(f=>f.id),coverage:covered.size,chosen,skipped:[...skipped,...pool].slice(0,100),yaml:chosen.length?yaml(chronological.map(c=>c.out)):'',channels:scoresByChannel}
}
