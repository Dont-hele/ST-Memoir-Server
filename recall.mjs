import {fusion} from './fusion.mjs'
import {stop,analyse,question} from './focus.mjs'
import {select} from './select.mjs'
import {expansions} from './language.mjs'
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
function engine(texts,tokenize,index,origins){
 const df=new Map(),docs=texts.map(t=>{
  const tokens=tokenize(t), map=new Map()
  for(const w of tokens){
   const cap=index.get(w)?.kind==='人物'?1:index.has(w)?2:Infinity
   map.set(w,Math.min(cap,(map.get(w)||0)+1))
  }
  for(const w of map.keys())df.set(w,(df.get(w)||0)+1)
  return {map,n:[...map.values()].reduce((a,b)=>a+b,0)}
 })
 const avg=docs.reduce((s,d)=>s+d.n,0)/docs.length||1
 const idf=w=>Math.log(1+(docs.length-(df.get(w)||0)+.5)/((df.get(w)||0)+.5))
 return (query)=>docs.map(({n,map})=>{
  const votes=new Map()
  for(const [w,f] of query){
   const tf=map.get(w)
   if(!tf)continue
   const key=origins.get(w)||w
   const value=f*idf(w)*tf*2.2/(tf+1.2*(.25+.75*n/avg))
   votes.set(key,Math.max(votes.get(key)||0,value))
  }
  return [...votes.values()].reduce((a,b)=>a+b,0)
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
 const evidence=[],seen=new Set()
 for(const [key,...v] of row.tags){
  const subj=key==='人物'?v[0]:v.length>1?v[0]:''
  const values=key==='人物'?[v[0]]:v.at(-1).split(/[,，]/)
  const bound=subj&&q.includes(clean(resolve(subj)))
  for(const t of values){
   const value=resolve(t)
   if(t&&q.includes(clean(value))&&!seen.has(value)){
    seen.add(value)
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
 const {q,resolve,vocab,people,focus}=lex
 const began=performance.now()
 const texts=rows.map(r=>vectorText(r).map(resolve))
 const index=new Map(vocab.map(t=>[clean(t.name),t]))
 const weight=t=>index.get(clean(t))?.weight??1
 const starts=new Map()
 for(const term of index.keys()){
  if(!starts.has(term[0]))starts.set(term[0],[])
  starts.get(term[0]).push(term)
 }
 for(const a of starts.values())a.sort((a,b)=>b.length-a.length)
 function tokenize(t,partial=false){
  const s=clean(t),out=[]
  let last=0
  for(let i=0;i<s.length;i++){
   const hit=starts.get(s[i])?.find(w=>s.startsWith(w,i))
   if(!hit)continue
   out.push(...words(s.slice(last,i)),hit)
   // Only the document index needs fragments for partial object searches.
   // The query votes once for the longest known entity.
   if(partial&&index.get(hit).kind!=='人物')out.push(...words(hit).filter(x=>x!==hit))
   last=i+hit.length;i=last-1
  }
  return out.concat(words(s.slice(last)))
 }
 const origins=new Map()
 const specific=!!focus, namesOnly=people.length&&!specific
 const lookupText=clean(question(q))
 const parts=lex.parts||[], extra=namesOnly?[]:expansions(question(focus||q),lex.layers||[],opts.common!==false).filter(x=>!stop.test(x.from)&&!stop.test(x.to))
 const {sparse,terms,quality,weak:weakTerm,topics,inspect,intent:queryIntent,importance:context,independent,overlaps}=analyse(lex,tokenize,index,clean,weight,extra,opts.common!==false)
 const uniqueTerms=independent(terms.filter(w=>!weakTerm(w)))
 const qs=new Map()
 // Each source can cast one BM25 vote per channel, including overlapping
 // segments, spelling variants and all one-hop expansions.
 const source=w=>uniqueTerms.find(t=>overlaps(w,t))||w
 for(const w of uniq([...tokenize(lookupText),...terms]).filter(w=>!stop.test(w)).sort((a,b)=>quality(b)-quality(a)).slice(0,384)){
  const key=index.has(w)?w:source(w)
  origins.set(w,key)
  qs.set(w,namesOnly?1:weight(w)*(weakTerm(w)?.05:quality(w)))
 }
 const variants=extra.filter(x=>!weakTerm(x.from)&&!weakTerm(x.to)&&index.get(x.to)?.kind!=='人物').map(x=>({...x,origin:source(x.from)}))
 for(const x of variants)for(const w of [x.to,...tokenize(x.to)])if(!qs.has(w)&&!weakTerm(w)){
  origins.set(w,x.origin)
  qs.set(w,x.factor*weight(w)*context(x.from)*(w===x.to?1:.25))
 }
 const long=[...qs.keys()].filter(w=>w.length>2&&!index.has(w)&&/[\u3400-\u9fff]/.test(w))
 const bm=[0,1].map(k=>engine(texts.map(t=>t[k]),t=>{
  const tokens=tokenize(t,true)
  if(long.length){
   const doc=clean(t)
   for(const w of long)if(doc.includes(w)&&!tokens.includes(w))tokens.push(w)
  }
  return tokens
 },index,origins))
 const features=rows.map((r,i)=>{
  const f=structure(r,lookupText,resolve,namesOnly?()=>1:t=>weight(t)*context(clean(t)))
  const doc=clean(texts[i].join(' '))
  const matched=terms.filter(w=>doc.includes(w))
  const weakHits=matched.filter(weakTerm)
  const hits=independent(matched.filter(w=>!weakTerm(w)))
  const grouped=new Map()
  for(const x of variants){
   if(!weight(x.to)||!doc.includes(clean(x.to))||hits.some(w=>origins.get(w)===x.origin))continue
   const factor=x.factor*context(x.from)
   if(!grouped.has(x.origin)||grouped.get(x.origin).factor<factor)grouped.set(x.origin,{...x,factor})
  }
  const related=[...grouped.values()]
  const v=vectors[r.id]?.[1],semantic=fv?cosine(v,fv):null
  const named=people.some(t=>doc.includes(clean(t.name)))
  const body=clean(texts[i][1])
  const tagOnly=hits.length>0&&hits.every(w=>!body.includes(w)&&!index.has(w))
  const local=inspect(texts[i][1],doc,hits,related,!!r.parent)
  const anchored=local.target||local.clues.length||local.actStrength||local.quoteMatch?.kind||
   hits.some(w=>quality(w)>.45)||f.evidence.some(x=>!x.startsWith('人物 ')&&!weakTerm(x.slice(x.indexOf(' ')+1)))
  const personOnly=!anchored&&!related.length&&!namesOnly
  return {...f,...local,hits,weakHits,tagOnly,related:related.map(x=>x.to),expansion:Math.max(0,...related.map(x=>x.factor)),named,semantic,personOnly}
 })
 // If another scene has concrete evidence, a detail supported only by
 // diffuse semantic similarity must stand on its own. Keep high-confidence
 // paraphrases and queries with no lexical anchors fully eligible.
 const anchoredScene=features.some(f=>!f.personOnly)
 const indexed=performance.now()
 const channels=[0,1].map(k=>rows.map(r=>vectors[r.id]?.[k]))
 const focusScores=channels.map((col,k)=>specific&&fv?col.map((v,i)=>k?features[i].semantic:cosine(v,fv)):null)
 const basis={...weights,...opts.weights}
 let stats,effective
 function rank(search,V,first){
  const columns=[]
  for(const k of [0,1])columns.push([channels[k].map(v=>cosine(v,V?.[k])),focusScores[k]],[bm[k](search)])
  const model=fusion(columns,opts.sim??.35,history,basis,queryIntent)
  if(first)({stats,effective}=model)
  return rows.map((row,i)=>{
   const f=features[i],{hits,named,m,personOnly}=f
   const strongHits=hits.filter(t=>quality(t)>.45)
   const qualityHit=strongHits.reduce((n,t)=>Math.max(n,quality(t)),0)
   const support=strongHits.reduce((n,t)=>n+Math.min(1,quality(t)),0)
   const coverage=Math.min(1,support/Math.max(1,uniqueTerms.length))
   const result=model.score(i,row.parent?'D':'E',coverage)
   const {base,actual:w,consensus,lexical,strong}=result
   const configured=basis[row.parent?'D':'E']
   const keyword=!!(configured[1]||configured[3])
   const linguistic=keyword||strong>.12
   const expLimit=strong>=.56?20:strongHits.length?16:f.related.length>1?10:4
   const expansionGain=lexical?Math.min(expLimit,(100-base)*f.expansion*.72):0
   const exact=lexical?Math.min(.75,(.38+.06*Math.max(0,support-1)+.17*coverage)*Math.min(1,qualityHit)*(f.tagOnly?.48:1)):0
   const contextual=linguistic?Math.max(f.clues.length?.36:0,f.actStrength*.60,f.quoteMatch?.kind?.39:0):0
   const tag=lexical&&!personOnly?.30*m:0
   const gain=Math.max((100-base)*Math.max(exact,contextual,tag,namesOnly&&named&&w.some(Boolean)?.54:0),expansionGain)
   const signal=!!(lexical||gain||result.semanticPeak>.015||f.target&&keyword)
   // Semantic evidence can qualify independently. Compress the top end
   // without making dual routes count as two independent observations.
   const semanticFloor=65*Math.tanh(Math.max(0,strong-.18)*2.05)
   const weak=personOnly&&strong<=.015
   const grounded=!personOnly||namesOnly
   const trusted=grounded?base:65*Math.tanh(base/65)*Math.min(1,strong/.42)
   const localGain=f.adjustment+(row.parent?f.detailBonus:0)+(f.target?10:0)
   const detailDiscount=row.parent&&personOnly&&anchoredScene&&keyword
    ?Math.min(16,Math.max(0,(.82-strong)*100)):0
   const adjusted=Math.max(semanticFloor,trusted+gain)+consensus+localGain-detailDiscount
   const direct=weak||sparse||!signal?0:Math.min(100,Math.max(0,adjusted))
   return {i,id:row.id,...f,...result,detailDiscount,weak,gain,trusted,expansionGain,semanticFloor,consensus,direct,graph:0,prf:0}
  })
 }
 const first=rank(qs,[qv,qv],true),ranked=performance.now()
 const sorted=first.filter(x=>!x.penalty).sort((a,b)=>b.direct-a.direct)
 const byId=new Map(first.map(x=>[x.id,x]))
 const intent=/为什么|起因|为何|怎么会/.test(q)?/起因|前置/:/后来|结果/.test(q)?/结果|延续/:/约定|承诺/.test(q)?/约定|承诺/:/a^/
 const edges=new Map(),concepts=new Map(),explicit=new Set()
 function link(a,b,w){
  if(!byId.has(a)||!byId.has(b)||a===b)return
  if(!edges.has(a))edges.set(a,new Map())
  const targets=edges.get(a);targets.set(b,Math.max(w,targets.get(b)||0))
 }
 for(const r of rows){
  for(const [dest,why] of r.related||[]){
   const w=/起因/.test(why)?.95:/结果|延续|承诺|伏笔/.test(why)?.9:/相似/.test(why)?.6:.75
   explicit.add(r.id+'|'+dest);explicit.add(dest+'|'+r.id)
   link(r.id,dest,Math.min(1,w+(intent.test(why)?.08:0)));link(dest,r.id,.8)
  }
  // Parent support is scored once by selection. Do not also feed the
  // same child through the graph, or return a parent's score via a child.
  if(r.parent)link(r.parent,r.id,.65)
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
 const browse=/^(?:回顾|回忆|想起|回想|追忆)?(?:往日|往事|过去|从前|曾经|以往|过去的事|以前的事|共同经历|旧事|全部经历|所有往事)[。！？?]*$/.test(question(focus||q).trim())
 const full=/完整经过|来龙去脉|从头到尾/.test(q)
 if(opts.graph!==false)for(const s of sorted.slice(0,15)){
  if(s.direct<60)break
  function visit(id,score,trail){
   for(const [to,w] of [...(edges.get(id)||[])].sort((a,b)=>b[1]-a[1]).slice(0,10)){
    if(trail.includes(to))continue
    if(rows[s.i].parent===to||rows[byId.get(id).i].parent===to)continue
    const item=byId.get(to),g=score*(full?Math.min(1,w*1.1):w)*(trail.length>1?.85:1)
    if(item.penalty||item.direct===0&&!explicit.has(id+'|'+to))continue
    const bonus=Math.min(6,g*.06)*(trail.length===1?1:.55)
    if(bonus>item.graph){item.graph=bonus;item.path=[...trail,to]}
    if(trail.length===1&&g>=30&&!item.penalty)visit(to,g,[...trail,to])
   }
  }
  visit(s.id,s.direct,[s.id])
 }
 const seen=new Map(),feedbackTerms=new Map()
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
   for(const word of uniq(tokenize(texts[x.i].join(' '))))if(!stop.test(word)&&!weakTerm(word)&&!qs.has(word)&&weight(word)>.4)feedbackTerms.set(word,(feedbackTerms.get(word)||0)+w[i]/total)
  })
  expanded=[...feedbackTerms].sort((a,b)=>b[1]-a[1]).slice(0,12)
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
  s.feedbackBonus=Math.min(5,.05*s.prf)
  s.score=Math.max(0,Math.min(100,s.direct+s.feedbackBonus+(s.direct?s.graph:0))-s.penalty)
  s.combined=s.score
  if(!s.id.startsWith('E'))continue
  const phase=sparse&&s.named&&effective.E.some(Boolean)&&!s.represented&&!s.penalty?'person':!s.direct&&s.graph&&!s.penalty?'graph':'direct'
  const own=phase==='person'?s.priority:phase==='graph'?s.graph:s.score
  events.set(s.id,{...s,phase,own,browse,score:own,details:[],item:rows[s.i]})
 }
 for(const s of first){
  const r=rows[s.i],e=events.get(r.parent)
  if(!e||sparse)continue
  // Context-only quotes need an admitted parent. Store the independent
  // score separately so an inherited vote can never enter standalone.
  s.independentScore=s.direct>0?s.score:0
  if(s.detailBonus>0&&!s.quoteConflict&&e.direct>=(opts.min??42)&&!s.penalty&&effective.D.some(Boolean)){
   const inherited=Math.min(58,e.direct*.62+s.detailBonus)
   if(inherited>s.score){s.inherited=true;s.score=inherited;s.combined=inherited}
  }
  if(s.score<=0||s.score<(opts.detail??46))continue
  s.standalone=s.independentScore>0&&s.independentScore>=(opts.detail??46)
  if(e.direct>=(opts.min??42)&&e.item.content.includes(r.content)&&!/[“”「」0-9]|承诺|约定|答应/.test(r.content)){
   // Suppress repetition only when the actual summary is in the macro.
   s.duplicate=true
   if(s.standalone){
    e.embedded??=[]
    if(!e.embedded.some(d=>d.content===r.content))e.embedded.push(Object.assign(s,{content:r.content}))
   }
   continue
  }
  e.phase='direct';e.own=e.direct?e.own:0
  if(!e.details.some(d=>d.content===r.content))e.details.push(Object.assign(s,{content:r.content}))
 }

 const {chosen,standalone,covered,floor,pool,exclusions,budget}=select(events,opts,full,cosine,vectors,sparse)
 const order=new Map(rows.map((r,i)=>[r.id,i]))
 const chronological=[...chosen,...standalone].sort((a,b)=>a.item.floors[0]-b.item.floors[0]||order.get(a.id)-order.get(b.id))
 // Undated memories keep their floor slots. Sort the dated slots by story date and clock.
 const stamp=r=>{
  const time=r.tags.find(t=>t[0]==='时间')?.at(-1).match(/(\d{1,2})[:：](\d{2})/)
  return numDate(r)*10000+(time?Number(time[1])*100+Number(time[2]):0)
 }
 const dated=chronological.filter(e=>numDate(e.item)).sort((a,b)=>stamp(a.item)-stamp(b.item))
 let cursor=0
 chronological.forEach((e,i)=>{if(numDate(e.item))chronological[i]=dated[cursor++]})
 const selected=new Set(chosen.flatMap(c=>[c.id,...c.details.map(d=>d.id)]))
 const independentIds=new Set(standalone.flatMap(c=>c.details.map(d=>d.id)))
 const candidateScore=s=>events.get(s.id)?.final??s.final??s.score
 const candidates=first.filter(s=>s.score>0||s.graph||s.named||selected.has(s.id)).sort((a,b)=>candidateScore(b)-candidateScore(a))
 const scoresByChannel=candidates.slice(0,100).map(s=>{
  const row=rows[s.i],parent=events.get(row.parent||s.id)
  const reason=independentIds.has(s.id)?'独立入选':selected.has(s.id)?'入选':!row.parent?parent?.reason:exclusions.get(s.id)||(s.duplicate&&parent?.out?'事件正文已包含':s.weak&&!s.inherited?'缺少事件依据':s.score<(opts.detail??46)?'低于细节阈值':!parent?.out?'所属事件落选':'同事件细节重复')
  const item=row.parent?s:parent
  return {...s,combined:item.combined,final:item.final??s.score,proofScore:item.proofScore,detailGain:item.detailGain,coverageBonus:item.coverageBonus,deduction:item.deduction,reason,content:row.content.slice(0,120),parent:row.parent}
 })
 const paths=Object.fromEntries(uniq([...chosen,...pool.slice(0,100),...scoresByChannel].flatMap(x=>x.path||[])).map(id=>[id,rows[order.get(id)]?.content.slice(0,32)]))
 const times={分词与索引:indexed-began,四路检索:ranked-indexed,扩散与筛选:performance.now()-ranked}
 return {query,focus:lex.vectorFocus??focus,parts,topics,budget,people:people.map(x=>x.name),extra,paths,effective,times,floor,dual:!!fv,stats,expanded,candidateCount:candidates.length,feedback:feedback.map(f=>f.id),coverage:covered.size,chosen,standalone,skipped:pool.slice(0,100),yaml:chronological.length?yaml(chronological.map(c=>c.out)):'',channels:scoresByChannel}
}
