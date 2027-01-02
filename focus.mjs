import {modifier,narrative,weakTerm,titleFragments,actionMatches,quoteMatcher,attributeMatcher} from './evidence.mjs'
// Local query evidence. Keep named entities intact and let overlapping bigrams
// back up the segmenter for fictional terms unknown to ICU.
const segmenter=new Intl.Segmenter('zh',{granularity:'word'})
export const stop=/^(作为|那件|事情|后来|最后|怎么|什么|愿意|一起|两个|如何|那条|当年|曾经|多年|帮他|当时|发生|那个|还是|为何|究竟|最大|他们|这个|然后|时候|他的|她的|其中|当初|之前|之后|以前|以后|出来|给他|自己|谁先|到底|是否|了他|我们|你们|这里|那里|一点|只是|这样|那么|已经|记得|想起|告诉|请问|的话|一件|那个时候|一下|上次|没有|突然|忽然|几乎|轻轻|缓缓|默默|同时|原来|需要|哪些|非常|一个|曾在|曾有|看着|望着|抬头|叹气|片刻|许久|沉默|一声|什么样|什么样的|回答|问题|请用|请按|请以|格式|字数)$/
const fillerWords=/(?:[的了是在和与把将他她你我就为对有从于吗呢很又这那要还到一只个地得过曾]|什么|怎么|如何|之后|以后|以前|当时|请问|一个|一件|记得|出来|时候|已经|没有|当初|轻轻|忽然|突然|沉默|片刻|许久|缓缓|看着|望着|叹息|一口气|叹|口气|抬头|笑|[\s\p{P}])/gu
const empty=s=>!s.replace(fillerWords,'')
const cues=/回忆|想起|记起|记挂|回想|追忆|争执|争吵|答应|约定|承诺|当初|曾经|想起|那年|上次|还记得|原话|为何|哪里|什么|[？?]/
const quote=/原话|原句|一字不差|怎么说|如何说|说过什么|台词|说的什么|逐字/
const number=/多少|几[个年月日时点次天人岁斤两]|数[量字值]|价钱|尺寸|年龄|日期/
const style=/(?:请|只要|仅需|务必|尽量|必须|不要|无需|记得|用|以|按|只|仅|回答|输出|回复|列出|写出|给出|提供|控制在|不超过|分点|简要|详细|简洁|直接|一句话|简短|中文|英文|原文|原话|使用|包含|解释|说明|分条|格式|字以内|字内|字|表格|列表|条|段|句|和|的|[\d一二三四五六七八九十百千\s]|markdown|json|yaml)/gi
export function question(text){
 const filtered=text.split(/([，,。！？?!；;\n])/).map((s,i)=>i%2||s.replace(style,'').trim()?s:'').join('').replace(/^[，,。；;\s]+|[，,；;\s]+$/g,'')
 return /[\p{L}\p{N}]/u.test(filtered)?filtered.trim():text
}
export function segments(text){
 return [...new Set(Array.from(segmenter.segment(text),v=>v.isWordLike?v.segment:'').filter(w=>w.length>=2&&!stop.test(w)&&!empty(w)))]
}
const attributes=[
 [/颜色|何色|什么色|哪种色/,/月白|雪白|颜色|[朱赤红蓝白青黄黑绿紫金银灰玄粉橙棕褐翠绯碧墨靛]色|[红白黑青紫蓝绿玄][衣袍衫裙裳]/],
 [/材质|料子|质地|什么做的|材料|面料/,/材质|制成|制的|铸成|织就|打制|[丝绸缎棉麻铁铜钢木玉石革绒纱锦瓷皮]/],
 [/衣服|衣物|衣裳|服饰|穿着|穿了|穿上|换上|更衣|袍服/,/衣[物衫裳服袍]|[衣袍裳衫裙裤靴氅]|更衣/],
 [/武器|兵器/,/剑|刀|弓|枪|长矛|匕首/],
 [/伤势|伤口|伤情/,/创口|血痕|受伤|伤口|伤势|伤痕/]
]
const stages=[
 [/穿上|披上|换上|换了|穿了|更衣|出浴|出水后|穿的/,/穿[上好戴着了]|换[上好装衣]|披[上着]|更衣|出浴|取来.{0,30}[衣袍]/,/褪下|褪去|解下|脱[去下衣]|入[水池]|踏入.{0,5}泉/],
 [/愈合|痊愈|康复/,/痊愈|愈合|恢复|完好如初/,/撕裂|受伤|流血/],
 [/修好|重铸|修复|续接/,/修好|重铸|修复|淬炼|续接|再铸/,/斩断|折断|震断|崩断/],
 [/折断|震断|断裂|损毁|毁掉/,/斩断|折断|震断|断裂|崩断|损毁/,/修复|修好|续接/]
]
const complete=/已经|已然|终于|成功|完毕|完成|修好了|重铸好/
const future=/约定|答应|承诺|打算|准备|明日|将要|计划/
const give=/送给|赠给|赠予|交给|递给|还给|借给|传给/
function direction(q,names){
 if(names.length<2||!give.test(q))return null
 const pair=(s)=>{
  const m=s.match(give)
  if(!m)return
  const left=s.slice(0,m.index),right=s.slice(m.index+m[0].length)
  const a=names.filter(n=>left.includes(n)).sort((x,y)=>left.lastIndexOf(y)-left.lastIndexOf(x))[0]
  const b=names.find(n=>right.startsWith(n))
  if(a&&b&&a!==b&&!/[被由]/.test(left))return [a,b]
 }
 const p=pair(q)
 return p?s=>{const v=pair(s);return v?.[0]===p[1]&&v[1]===p[0]?-16:v?.[0]===p[0]&&v[1]===p[1]?6:0}:null
}
// Indirect intent needs at least two distinct supporting cues in one scene.
// Keep these weaker than a literal match and out of the saved dictionary.
const indirect=[
 [/下马威|立威|威慑|震慑|恫吓/,/威风|轻蔑|屈服|求饶|惧怕|臣服|吓唬|胆寒/,/出手|动手|发难|伏击|突袭|威胁|亮出|拔出|喝令|拔刀|拍案/],
 [/手下留情|保全|饶命|放过|留手/,/反噬|性命|心脉|要害|致命|脏腑/,/压制|护住|收敛|收回|避开|偏转|收手/],
 [/误伤|伤及无辜|失手/,/不料|无意|失手|意外|没想到/,/创口|流血|伤口|鲜血|受伤/]
]
export function analyse(lex,tokenize,index,clean,weight,extra,common=true){
 const {people,q,focus,table={}}=lex
 const text=question(focus||q),names=people.map(p=>p.name)
 let plain=question(q)
 for(const n of names)plain=plain.replaceAll(n,' ')
 const sparse=names.length>0&&(!plain.trim()||empty(plain)||!focus&&!/经历|关系|往事|是谁/.test(plain))
 const core=clean(text),seg=new Set(segments(core))
 const valid=w=>w.length>1&&!stop.test(w)&&!empty(w)&&index.get(w)?.kind!=='人物'&&weight(w)>0&&!names.some(n=>n.includes(w))
 const items=[...new Set([...tokenize(text),...seg])].filter(valid)
 const bg=core.match(/(?:从|在)?([^，。？！；\n]{2,32}?)(?:之后|以后|出来后|离开后|结束后|之时)/u)?.[1]
 const titles=titleFragments(core)
 const weak=w=>index.get(w)?.kind!=='人物'&&(weakTerm(w)||titles.has(w)||!index.has(w)&&modifier.test(w))
 const actions=new Set(extra.filter(x=>x.type==='ACTION').map(x=>clean(x.from)))
 // Only discount an incidental clause when another clause has a clear cue.
 // Repeated mentions can restore the neutral weight, even across dialogue.
 const lines=core.split(/[，,。！？?!；;\n]+/).map(t=>t.trim()).filter(Boolean)
 const casual=/随手|顺手|无意间|下意识|摸了摸|抚摸|摩挲|把玩|窗外|窗边|端着|捧着|望着|天色|纷纷扬扬/
 const foreground=lines.some(t=>cues.test(t))
 const context=new Map()
 for(const t of lines){
  const level=cues.test(t)?1.12:foreground&&casual.test(t)?.48:1
  for(const w of new Set([...tokenize(t),...segments(t)])){
   const prev=context.get(w)
   context.set(w,prev==null?level:Math.max(1,level,prev))
  }
 }
 const importance=w=>{
  const background=bg?.includes(w)&&!lines.some(x=>x.includes(w)&&!x.includes(bg))
  return Math.min(context.get(w)??1,background?.48:1.12)
 }
 const quality=w=>{
  if(!valid(w))return index.get(w)?.kind==='人物'?1:.12
  if(weak(w))return .05
  const v=index.has(w)?1.28:actions.has(w)?1:seg.has(w)?1:.4
  return v*importance(w)
 }
 const terms=items.sort((a,b)=>quality(b)-quality(a)).slice(0,96)
 // Never count overlapping pieces of the same mention twice.
 const positions=new Map(terms.map(w=>[w,core.indexOf(w)]))
 const overlaps=(w,t)=>{
  const i=positions.get(w)??core.indexOf(w),j=positions.get(t)??core.indexOf(t)
  return i>=0&&j>=0&&i<j+t.length&&j<i+w.length
 }
 const independent=hits=>{
  const taken=[]
  for(const w of hits){
   if(!taken.some(k=>overlaps(w,k)))taken.push(w)
  }
  return taken
 }
 const action=actionMatches(text)
 const askQuote=quote.test(q),askNumber=number.test(q)
 const clauses=[...new Set(text.split(/[，,。！？?!；;\n]+/).map(t=>t.trim()).filter(Boolean))]
 const story=narrative(text,common)
 const topics=clauses.slice(0,80).map(t=>{
  const phrase=clean(t.trim()),keys=independent(terms.filter(w=>phrase.includes(w)&&quality(w)>.48&&importance(w)>.6))
  // A short Chinese phrase can contain unknown verbs split into single glyphs.
  // Give it an additional vote only on an actual verbatim match.
  const exact=keys.length>0&&phrase.length>=4&&phrase.length<=16
  const signal=story.isTopic(t)||action(t).length>0||cues.test(t)||stages.some(([rx])=>rx.test(t))||keys.some(k=>index.has(k)||actions.has(k))
  if(!story.isTopic(t)&&(casual.test(t)||/^(?:忍不住)?笑|^如今倒好|^还记得.*见面/.test(t))&&!action(t).length)return {priority:0}
  return {t,keys,phrase:exact?phrase:'',priority:(signal?3:0)+Math.min(3,keys.length)+Number(exact)}
 }).filter(x=>x.priority>=2&&(x.keys.length||story.isTopic(x.t)||action(x.t).length)).sort((a,b)=>b.priority-a.priority).slice(0,8)
 const attrs=attributes.filter(([rx])=>rx.test(text))
 const phases=stages.filter(([rx])=>rx.test(text))
 const intents=common?indirect.filter(([rx])=>rx.test(text)):[]
 const transfer=direction(q,names)
 const historical=/回忆|想起|过去|从前|以前|曾经|当年|当时|当初|上次|那时|历史|原来|最初|之前|来龙去脉|往事|那年|昨夜|当晚|回想|当日/.test(q)
 const objects=Object.entries(table.物品||{}).filter(([name])=>q.includes(name))
 const known=new Set()
 const matchQuote=quoteMatcher(q,[...new Set([...names,...lex.vocab.filter(x=>x.kind==='人物').map(x=>x.name)])],askQuote,askNumber)
 const matchAttributes=attributeMatcher(attrs,attributes)
 const norm=s=>s.replace(/[\s\p{P}]/gu,'')
 if(sparse)for(const v of [...Object.values(table.事项||{}),...names.map(n=>table.人物?.[n]?.人际关系)])for(const line of Object.values(v||{}))if(typeof line==='string')known.add(norm(line))
 function inspect(content,doc,hits,links,detail){
  const inferred=story.inspect(content)
  const acts=action(content)
  for(const a of acts)if(clauses.filter(t=>t.includes(a.from)).every(story.background)){
   a.secondary=true;a.strength=Math.min(a.strength,.44)
  }
  const actStrength=Math.max(0,...acts.map(a=>a.strength))
  const speech=matchQuote(content,detail)
  const support=topics.map(({keys,t,phrase})=>{
   const background=story.background(t)
   if(phrase&&doc.includes(phrase))return background?.36:1
   if(inferred.some(m=>m.terms.includes(t)))return background?.36:.90
   const matches=keys.filter(k=>hits.includes(k)).length
   const origins=new Set(links.filter(x=>t.includes(x.from)&&!hits.includes(x.from)).map(x=>x.from))
   const alias=origins.size>1?.64:origins.size?.34:0
   const local=acts.filter(a=>t.includes(a.from)).reduce((best,a)=>Math.max(best,a.strength),0)
   const stage=phases.filter(([rx])=>rx.test(t))
   const aligned=stage.some(([,ok])=>ok.test(content))
   const mismatch=!aligned&&stage.some(([,ok,bad])=>bad.test(content))
   return (background?.35:mismatch?.4:1)*Math.min(1,Math.max(aligned?.88:0,local,alias,matches?.32+.68*matches/(keys.length+Number(!!phrase)):0))
  })
  const clues=inferred.map(x=>x.clue)
  for(const [cue,a,b] of intents){
   const lines=content.split(/[。！？\n]/)
   const scene=lines.map((s,i)=>s.slice(-100)+(lines[i+1]||'').slice(0,100)).find(s=>a.test(s)&&b.test(s))
   if(scene)clues.push(text.match(cue)[0]+' · '+scene.match(a)[0]+'、'+scene.match(b)[0])
  }
  const {value:evidence,local}=matchAttributes(content,doc)
  const stage=phases.reduce((s,[,ok,bad])=>s+(ok.test(content)?1:bad.test(content)?-1:0),0)
  const target=local||stage>0&&evidence>0
  let adjustment=evidence+Math.max(-5,Math.min(10,stage*9))+(transfer?.(content)||0)
  if(acts.some(a=>a.confirmedDeath))adjustment-=10
  if(complete.test(q)&&future.test(content)&&!complete.test(content)&&!future.test(q))adjustment-=10
  let note=''
  if(!historical)for(const [name,value] of objects){
   if(!doc.includes(clean(name)))continue
   const holder=value?.持有人||value?.当前持有人
   const state=value?.当前状态
   const old=names.find(n=>n!==holder&&content.includes(n)&&/佩戴|佩着|持有|腰佩|腰悬|握着|手持/.test(content))
   if(typeof holder==='string'&&holder&&old&&!holder.includes(old)&&!content.includes(holder))note=name+' · 当前持有人为'+holder
   else if(typeof state==='string'&&/已修复|已重铸|已重新铸|修复完毕|重铸完成/.test(state)&&!/未修|尚未|计划/.test(state)&&/断裂|折断|震断|损毁/.test(content)&&!complete.test(content))note=name+' · 当前状态为'+state
   if(note)break
  }
  if(note)adjustment-=16
  const resultMatch=story.consequence&&inferred.some(m=>m.terms.some(t=>!story.background(t)))
  if(resultMatch)adjustment+=6
  const incidental=hits.length>0&&hits.every(w=>importance(w)<.65)&&!stage&&!evidence
  const background=!!bg&&hits.length>0&&hits.every(w=>bg.includes(w))&&!stage&&!evidence
  if(background||incidental)adjustment-=9
  const priority=(/约定|承诺|答应|救命|背叛|和解|相认|决裂|结盟|结识|初遇|托付|恩情|认错/.test(doc)?8:0)+names.filter(n=>doc.includes(clean(n))).length*3
  return {support,clues,resultMatch,adjustment,...speech,acts,actStrength,note,priority,represented:sparse&&known.size>0&&[...known].some(s=>s.includes(norm(content))),target,stage,attributePoints:evidence}
 }
 const exact=askQuote||askNumber||/[“「『"][^”」』"\n]{4,}[”」』"]/.test(text)
 const entities=terms.filter(t=>index.has(t)&&importance(t)>.6)
 const intent=exact?[.94,1,1,1.20]:entities.length?[.98,1.18,.96,1.1]:
  /回忆|心中|后悔|依稀|隐约|模糊|觉得|难过|懊悔|过意不去|想起/.test(text)?[1.06,.92,1.16,.91]:[1,1,1,1]
 return {text,sparse,terms,quality,weak,importance,independent,overlaps,intent,topics:topics.map(x=>x.t),inspect}
}
