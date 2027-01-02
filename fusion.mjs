// A threshold is an attenuation knee. Keep the original cosine for diagnosis.
const clamp=x=>Math.max(0,Math.min(1,x))
const normalize=a=>{
 const sum=a.reduce((x,y)=>x+y,0)
 return a.map(x=>sum?100*x/sum:0)
}
function top(scores){
 const ranks=new Map()
 scores.map((x,i)=>[i,x]).filter(([,x])=>x>0).sort((a,b)=>b[1]-a[1]).slice(0,100)
  .forEach(([i],j)=>ranks.set(i,j+1))
 return ranks
}
function channel(full,focus,lexical,knee,prior){
 const a=top(full),b=focus?top(focus):new Map()
 // Independent shortlists. A strong result on one side needs no second vote.
 const indices=new Set([...a.keys(),...b.keys()])
 const scores=full.map((x,i)=>Math.max(a.has(i)?x:0,b.has(i)?focus[i]:0))
 const damp=x=>lexical||x>=knee?1:(x/knee)**2
 const n=full.length||1,mean=scores.reduce((v,x)=>v+x,0)/n
 const sd=Math.sqrt(scores.reduce((v,x)=>v+(x-mean)**2,0)/n)
 const blend=prior?Math.min(.8,prior.n/30):0
 const stats={n:(prior?.n||0)+1,mean:blend*(prior?.mean||0)+(1-blend)*mean,sd:blend*(prior?.sd||0)+(1-blend)*sd}
 const z=x=>(x-stats.mean)/Math.max(.03,stats.sd)
 const abs=x=>lexical?x/(1.4+x):clamp(x)
 const sample=Array.from(indices,i=>scores[i]).sort((x,y)=>y-x)
 const peak=sample[0]||0,spread=peak-(sample[Math.floor(sample.length*.8)]||0)
 const reliability=peak?(.66+.18*clamp(spread/(lexical?.8:.2))+.16*clamp(z(peak)/2))*
  (.48+.52*clamp(abs(peak)/.55))*Math.max(.2,damp(peak)):0
 function at(i){
  const score=scores[i],rank=Math.min(a.get(i)||Infinity,b.get(i)||Infinity)
  if(!Number.isFinite(rank))return null
  const agree=a.has(i)&&b.has(i)?Math.min(full[i],focus[i])*damp(Math.min(full[i],focus[i])):0
  const attenuation=damp(score)
  return {score,rank,relative:21/(20+rank)*attenuation,
   value:clamp(.82*abs(score)+.18/(1+Math.exp(1-z(score)))+.035*agree)*attenuation,
   semantic:lexical?0:score*attenuation,
   separation:clamp(spread/.15)*clamp(1-(peak-score)/.16),
   trace:lexical?null:{full:full[i],fullRank:a.get(i),focus:focus?.[i],focusRank:b.get(i),attenuation}}
 }
 return {stats,reliability,at}
}
const fields=['Tag 向量','Tag BM25','正文向量','正文 BM25']
export function fusion(columns,knee,history,basis,intent){
 const routes=columns.map(([x,y],j)=>channel(x,y,j%2===1,knee,history[j]))
 const stats={},effective={}
 routes.forEach((r,j)=>stats[j]=r.stats)
 for(const kind of ['E','D']){
  effective[kind]=normalize(basis[kind].map((w,j)=>w*routes[j].reliability*intent[j]))
 }
 function score(i,kind,coverage){
  const signals=routes.map(r=>r.at(i))
  // Candidate evidence can move active weights a little. A missing vote
  // cannot reclaim its share, and disabled channels always stay disabled.
  const actual=normalize(effective[kind].map((n,j)=>{
   const s=signals[j]
   return s?n*(1+.15*s.value*(j%2?coverage:1)):n
  }))
  const raw={},traces={}
  let absolute=0,relative=0,agreement=0,semantic=0,strong=0
  for(const [j,s] of signals.entries()){
   if(!s)continue
   const name=fields[j]
   raw[name]=[+s.score.toFixed(4),s.rank]
   if(s.trace)traces[name]=s.trace
   if(!actual[j])continue
   absolute+=actual[j]*s.value/100
   relative+=actual[j]*s.relative/100
   if(s.rank<=3&&s.value>.22&&(j%2===0||coverage>0))agreement++
   if(j%2===0){
    semantic=Math.max(semantic,s.semantic)
    // Smoothly discount name-heavy full queries. The independent focus
    // list still carries a scene even if its full rank fell outside top 100.
    const {focus,focusRank,full}=s.trace
    const trust=focus==null?1:Math.max(
     clamp((focus-.12)/.35)*(.85+.15*s.separation),
     clamp((full-.75)/.2)*clamp((focus+.1)*10))
    s.trace.trust=trust
    if(focusRank)strong=Math.max(strong,focus*(focus>=knee?1:(focus/knee)**2))
    strong=Math.max(strong,s.semantic*trust)
   }
  }
  const base=100*absolute*(.75+.25*relative)
  const lexical=!!(actual[1]&&signals[1]||actual[3]&&signals[3])
  return {raw,traces,actual,base,absolute,relative,semanticPeak:semantic,strong,lexical,consensus:Math.max(0,agreement-1)*1.5}
 }
 return {score,stats,effective}
}
