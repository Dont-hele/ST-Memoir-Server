import {question} from './focus.mjs'
import {splitQuery} from './language.mjs'
// Each committed table batch carries its own hidden metadata. Never serialize it into a story macro.
export const blankMeta=()=>({terms:{},pending:{},locks:[],archive:[],tuning:{}})
const valid=s=>typeof s==='string'&&s.length>0&&s.length<=160&&s.trim()===s&&!/[|>\r\n]/.test(s)&&!(s in Object.prototype)&&!s.startsWith('__')
const obj=x=>x&&typeof x==='object'&&!Array.isArray(x)
export function validateTerms(terms){
 if(!obj(terms))throw Error('请提供词典对象')
 for(const [k,v] of Object.entries(terms)){
  const parts=k.split('>')
  if(parts.length!==({ALIAS:2,RELATION:3,SYNONYM:3,ACTION:2,CONCEPT:2})[parts[0]]||!parts.every(valid)||!valid(v))throw Error('请检查词条 '+k)
 }
 return terms
}
export function checkMeta(m){
 validateTerms(m.terms);validateTerms(m.pending)
 if(!Array.isArray(m.locks)||m.locks.some(p=>typeof p!=='string'||!p.split('>').every(valid))||!Array.isArray(m.archive)||!obj(m.tuning))throw Error('无效锁定或归档')
 for(const a of m.archive)if(!Array.isArray(a?.p)||!a.p.length||!a.p.every(valid)||a.v==null||!Array.isArray(a.locks)||a.locks.some(p=>!Array.isArray(p)||!p.every(valid)))throw Error('请检查归档路径')
 for(const [s,n] of Object.entries(m.tuning))if(!valid(s)||!Number.isFinite(n)||n<0||n>3)throw Error('请设置 0–3 的权重')
 return m
}
export function decodeBatch(data){
 return data?.__memoir===14?data:{tree:data,meta:blankMeta()}
}
export function encodeBatch(tree,meta){return {__memoir:14,tree,meta,at:Date.now()}}
export function applyLex(meta,operations,locks,ignore=false){
 const m=structuredClone(meta),used=new Set(),rest=[]
 for(const op of operations){
  const [a,raw,v]=op,p=(raw||'').split('>').map(s=>s.trim()),k=p.slice(1).join('>')
  if(p[0]!=='词典'){rest.push(op);continue}
  if(ignore)continue
  const del=a==='ARCHIVE'
  if(used.has(k)||!['INSERT','UPDATE','ARCHIVE'].includes(a)||op.length!==(del?2:3))throw Error('词典操作冲突或不完整 '+raw)
  validateTerms({[k]:del?'归档':v})
  used.add(k)
  if(locks.some(l=>l==='词典'||('词典>'+k+'>').startsWith(l+'>')))continue
  if(del){delete m.terms[k];delete m.pending[k];continue}
  if(a==='INSERT'&&m.terms[k]&&m.terms[k]!==v){m.pending[k]=v;continue}
  m.terms[k]=v;delete m.pending[k]
 }
 return {m,rest}
}
export function manualTerms(raw){
 const terms={}
 for(const line of raw.split(/\r?\n/)){
  const [op,a,b,c]=line.split('|').map(x=>x.trim())
  if(['ACTION','CONCEPT'].includes(op)&&a&&b)terms[op+'>'+a]??=b
  if(op==='RELATION'&&a&&b&&c)terms['RELATION>'+a+'>'+b]??=c
  if(op==='ALIAS'||op==='SYNONYM'){
   const syn=op==='SYNONYM'
   for(const alias of (syn?c:b)?.split(/[,，]/)||[])if(alias&&(syn?b:a))terms[(syn?'SYNONYM>'+a:'ALIAS')+'>'+alias.trim()]??=syn?b:a
  }
 }
 return terms
}
export function relatedTerms(terms,messages){
 const s=messages.map(x=>x.name+' '+x.text).join('\n')
 const ranked=Object.entries(terms).map(([k,v])=>{
  const a=k.split('>')
  return [k,v,4*Number(s.includes(a.at(-1)))+2*Number(s.includes(v))+Number(a[0]==='RELATION'&&s.includes(a[1]))]
 }).filter(r=>r[2]).sort((a,b)=>b[2]-a[2])
 let size=0
 return Object.fromEntries(ranked.filter(([k,v])=>(size+=k.length+v.length+6)<=2400).slice(0,80))
}
// Longest exact match first, never run replacement text back through another rule.
export function resolver(dict){
 const names=new Map(),roles=[]
 for(const [k,target] of Object.entries(dict)){
  const a=k.split('>'),name=a.at(-1)
  if(['ACTION','CONCEPT'].includes(a[0]))continue
  if(a[0]==='RELATION'){roles.push([a[1],name,target]);continue}
  names.set(name,names.has(name)&&names.get(name)!==target?null:target)
 }
 // Shield canonical names from a shorter overlapping alias.
 for(const v of names.values())if(v&&!names.has(v))names.set(v,v)
 const titles=new Set(roles.map(x=>x[1]))
 const pool=[...new Set([...names.keys(),...titles])].filter(Boolean).sort((a,b)=>b.length-a.length)
 const pattern=pool.length?new RegExp(pool.map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|'),'gu'):null
 // Match a title only in its speaker's line. Reserve ambiguous spans so a
 // shorter alias inside the title cannot silently resolve to another person.
 return (text,project)=>String(text).split('\n').map(line=>{
  if(!pattern)return line
  const prefix=line.match(/^([^\s:：]{1,80})(?:[:：]|\s)/)?.[1]
  const linked=new Map()
  if(prefix)for(const [who,title,name] of roles){
   if((names.get(who)||who)!==(names.get(prefix)||prefix))continue
   const target=names.get(name)||name
   linked.set(title,linked.has(title)&&linked.get(title)!==target?null:target)
  }
  return line.replace(pattern,x=>{
   const canonical=(linked.has(x)?linked.get(x):names.get(x))||x
   return typeof project==='function'?project(x,canonical):canonical
  })
 }).join('\n')
}
export function vocabulary(rows,table={},tuning={},resolve=s=>s,definitions={}){
 const terms=new Map()
 function add(name,kind){
  if(!valid(name)||name.length>60||name.length<2)return
  if(!terms.has(name)||kind==='人物')terms.set(name,{name,kind,count:0})
 }
 for(const [key,value] of Object.entries(definitions)){
  const [type,kind]=key.split('>')
  if(type==='ALIAS'||type==='RELATION')add(value,'人物')
  if(type==='SYNONYM')add(value,kind)
 }
 for(const kind of ['人物','物品','地点','势力','能力'])for(const k of Object.keys(table[kind]||{}))add(k,kind)
 for(const [k,v] of Object.entries(table.世界||{})){
  if(typeof v==='object'&&v)for(const n of Object.keys(v))add(n,'世界')
  else add(k,'世界')
 }
 const events=new Map()
 for(const r of rows){
  const id=r.parent||r.id
  if(!events.has(id))events.set(id,[])
  events.get(id).push(resolve(r.content+' '+r.tags.flat().join(' ')))
  for(const [kind,...parts] of r.tags){
   if(['人物','地点','物品','专有名词','节日与纪念日'].includes(kind))
    for(const t of (kind==='人物'?parts[0]:parts.at(-1)).split(/[，,]/))add(resolve(t.trim()),kind)
  }
 }
 const n=events.size
 const index=new Map()
 for(const item of terms.values()){
  const key=item.name[0];if(!index.has(key))index.set(key,[])
  index.get(key).push(item)
 }
 for(const parts of events.values()){
  const s=parts.join('\n'),seen=new Set()
  for(let i=0;i<s.length;i++)for(const t of index.get(s[i])||[])if(!seen.has(t)&&s.startsWith(t.name,i)){t.count++;seen.add(t)}
 }
 for(const t of terms.values()){
  const ratio=t.count/(n||1),strength=Math.min(1,Math.max(0,(n-2)/4))
  t.ratio=ratio
  t.auto=+(1-strength*(t.kind==='人物'?.85:.55)*ratio**1.5).toFixed(3)
  t.weight=tuning[t.name]??t.auto
 }
 return [...terms.values()].sort((a,b)=>b.count-a.count)
}
export function prepareLex(rows,query,dict='',table={},meta=blankMeta()){
 const manual=manualTerms(dict),explicit=new Set(Object.keys(manual).map(k=>k.split('>').slice(1).join('>')))
 const story=Object.fromEntries(Object.entries(meta.terms).filter(([k])=>!explicit.has(k.split('>').slice(1).join('>'))))
 const definitions={...story,...manual}
 const resolve=resolver(definitions)
 const vocab=vocabulary(rows,table,meta.tuning,resolve,definitions),q=resolve(query)
 const people=vocab.filter(t=>t.kind==='人物'&&q.includes(t.name)).sort((a,b)=>b.name.length-a.name.length)
 let focus=q
 for(const t of people)focus=focus.replaceAll(t.name,' ')
 focus=focus.replace(/^\s*[:：]\s*/gm,'').replace(/ +/g,' ').trim()
 const general=/人物关系|什么关系|经历过什么|发生过什么|所有往事|全部经历|完整经历|两人之间|是谁[？?]?$/u
 const core=focus.replace(/上次|以前|之前|后来|当时|一起|那个|时候|怎么|什么|为什么|究竟|他们|记得|是否|有没有|关于|知道|还记得|[的了是谁在和去与跟呢吗吧呀他她我你它曾又过都\s\p{P}\d]/gu,'')
 const specific=people.length>0&&core.length>=2&&!(general.test(focus)&&core.length<6)
 // Embeddings retain original wording, including object and location aliases.
 const persons=new Set(people.map(t=>t.name))
 let vectorFocus=resolve(query,(raw,canonical)=>persons.has(canonical)?' ':raw)
 for(const t of people)vectorFocus=vectorFocus.replaceAll(t.name,' ')
 vectorFocus=vectorFocus.replace(/^\s*[:：]\s*/gm,'').replace(/ +/g,' ').trim()
 return {q,resolve,vocab,people,table,vectorFocus:specific?vectorFocus:'',focus:specific?focus:'',core,parts:splitQuery(question(focus||q)),layers:[['手写',manual],['故事',story]]}
}
