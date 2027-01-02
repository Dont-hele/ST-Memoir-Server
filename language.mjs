import {weakTerm} from './evidence.mjs'
// One hop only. Expanded words vote for a match but never replace saved text.
import {gunzipSync} from 'node:zlib'
import {compressed,synsets} from './cow.mjs'
export const dictionary={name:'Chinese Open WordNet',version:'OMW 406bf83',synsets}
const extra=[
 'v 隐藏 藏身 躲藏 潜伏 埋伏 藏匿 藏在 伏在 隐匿',
 'v 偷袭 突袭 发难 暗袭 袭击 伏击',
 'v 修好 修理 修复 修补 重铸 再铸 续接 淬炼 接好 修缮',
 'v 折断 震断 断裂 砍断 斩断 断刀 残断 损毁 毁掉 毁坏 崩断 碎裂',
 'v 承诺 答应 应允 保证 许诺 约定',
 'v 道歉 致歉 赔罪 认错 歉意',
 'v 安慰 安抚 抚慰 哄劝',
 'n 兵器 武器 佩刀 长刀 刀刃 刀剑 利刃',
 'v 穿上 换上 穿着 披上 更衣 穿戴',
 'n 衣服 衣物 衣裳 长袍 袍服 衣袍 外袍 衣衫',
 'n 房梁 屋梁 梁上 横梁',
 'n 汤池 浴池 温泉 热泉 汤泉',
 'n 腰侧 腰间 腰际 腰部 腰肢 侧腰',
 'v 争执 争吵 口角 争辩 争论 吵架',
 'v 保全 护住 保护 守护 庇护',
 'v 威慑 震慑 示威 恫吓 下马威',
 'v 医治 疗伤 治愈 治疗 愈合 包扎'
].map(s=>s.split(' '))
let lex
function universal(){
 if(lex)return lex
 lex=new Map()
 const groups=JSON.parse(gunzipSync(Buffer.from(compressed,'base64')).toString())
 for(const group of [...extra,...groups])for(const name of group.slice(1)){
  if(!lex.has(name))lex.set(name,[])
  lex.get(name).push(group)
 }
 return lex
}
export function lookup(term){
 const s=String(term||'').trim().slice(0,80)
 if(!s)return []
 return (universal().get(s)||[]).map(([pos,...words])=>({type:pos==='v'?'ACTION':'CONCEPT',words}))
}
export function expansions(q,layers,enabled){
 const out=[],seen=new Set(),blocked=new Set()
 function add(from,to,type,source,factor){
  if(out.length>=32||!to||to===from||seen.has(to)||q.includes(to))return
  if(weakTerm(from)||weakTerm(to)||to.length<2||/^(人家|那年|那些|哪天|那里|的时候)$/.test(from))return
  // A metaphorical use does not establish a physical location.
  if(/^(隐藏|藏在|藏身|潜伏|埋伏|隐匿)$/.test(from)&&
     q.split(from).slice(1).every(t=>/^(?:了|在|于|我|你|他|她|自己|的|内)*(?:内心|心里|心底|心头|心间|脑海|记忆|梦里|眼底|话里)/.test(t)))return
  seen.add(to);out.push({from,to,type,source,factor})
 }
 for(const [source,defs] of layers){
  const local=new Set()
  for(const [key,value] of Object.entries(defs)){
   const parts=key.split('>'),name=parts.at(-1),type=parts[0]
   const soft=type==='ACTION'||type==='CONCEPT'
   const from=q.includes(name)?name:soft&&q.includes(value)?value:null
   if(!from||blocked.has(from))continue
   local.add(from)
   if(soft)add(from,from===name?value:name,type,source,type==='ACTION'?.6:.4)
  }
  for(const name of local)blocked.add(name)
 }
 if(enabled&&q){
  const lib=universal(),pairs=[]
  for(let i=0;i<q.length&&out.length<32;i++){
   for(let n=Math.min(8,q.length-i);n>=2;n--){
    const word=q.slice(i,i+n)
    if(blocked.has(word)||/^(?:办法|东西|打算|最初|作为|上次|今天|上面|后来|一起|什么|他们|怎么|是谁|那个|这里|时候|以前|是否|如何|愿意|为什么)$/.test(word)){i+=n-1;break}
    const groups=lib.get(word)
    if(!groups)continue
    if(groups.length<=3||extra.includes(groups[0])){
     const context=q.slice(Math.max(0,i-32),i+n+32)
     const preferred=groups.filter(g=>g.slice(1).some(t=>t!==word&&t.length>=2&&context.includes(t)))
     // Ambiguous senses get a single, local vote only when nearby words support them.
     const selected=extra.includes(groups[0])?[groups[0]]:groups.length===1?groups:preferred
     for(const [pos,...terms] of selected)for(const [rank,t] of terms.slice(0,12).entries())
      pairs.push({word,t,pos,rank,priority:extra.includes(groups[0])?2:pos==='v'?1:0,senses:selected.length})
    }
    i+=n-1;break
   }
  }
  for(const {word,t,pos,senses} of pairs.sort((a,b)=>b.priority-a.priority||a.rank-b.rank))
   add(word,t,pos==='v'?'ACTION':'CONCEPT','通用',(pos==='v'?.6:.4)/Math.sqrt(senses))
 }
 return out
}
export function splitQuery(text){
 const parts=text.split(/(?:[?？!！;；。\n]+|(?:[，,]\s*)?(?:之后又|然后|接下来|再后来|后来|随后|与此同时|接着|接下来|以及|另外|同时)|[，,]\s*(?=(?:谁|什么|又|如何|为什么|用什么|怎么|在哪)))/u)
 const kept=[...new Set(parts.map(x=>x.trim()).filter(x=>x.replace(/[\s\p{P}的么什是谁呢吗他她又了]/gu,'').length>=2))]
 return kept.length>1?kept.slice(0,4):[]
}
