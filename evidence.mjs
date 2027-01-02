// Shared between lexical ranking and topic selection. Never reinterpret an
// unregistered nickname as a person, even when it overlaps a known title.
const weakWord=/^(?:起来|一下|下来|下去|上去|出来|回去|过来|起来了|大的|有的|有些|想要|这次|如今|倒好|只好|先是|当晚|昨天|昨晚|那时|当初|那句|那件|这样|第一次|头一回|忍不住|一回|可是|似乎|不禁|原话|一直|一共|结果是|[阿小老]?[\p{Script=Han}]{0,3}(?:哥哥|姐姐|妹妹|弟弟)|哥哥|姐姐|弟弟|妹妹|哥|那年|一起|记得|忽然|终于|其实|只是|好像|身上|之前|之后|当时|明明|甚至|分明)$/u
export const weakTerm=w=>weakWord.test(w)||w.length===2&&/^(?:[的了着过把将被]|[你我他她它](?:的|们|在|有|是|想|去|会|不|也))|[的了着]$/.test(w)
const title=/[阿小老][\p{Script=Han}]{1,2}(?:哥|姐|弟|妹){1,2}|[\p{Script=Han}](?:哥哥|姐姐|弟弟|妹妹)/gu
export function titleFragments(s){
 const out=new Set()
 for(const [part] of s.matchAll(title)){
  for(let i=0;i<part.length-1;i++)out.add(part.slice(i,i+2))
  out.add(part)
 }
 return out
}
// Restrict shared roots to attested resultative constructions. Do not
// synthesize single-character search terms or turn "almost" into an outcome.
const actions=[
 [/修(?:好|复|补|理)?(?:了|那把|这把)?[刀剑]|补刀身|续接断刃/,/重铸|续接|淬炼|修好|修复|修补|修刀|修剑/,/刀|剑|刃|兵器/,null,true],
 [/勒(?:死|住|紧|伤|得|断|昏|晕)/,/勒(?:死|住|紧|伤|得|断|昏|晕)/,/绞索|绳索|脖颈|喉咙|脖子|颈部|窒息|吊起|呼吸|咽喉/,/先前|之前|旧伤|曾被/],
 [/(?:掐|扼)(?:死|住|紧|伤|晕)/,/(?:掐|扼)(?:死|住|紧|伤|晕)/,/脖颈|脖子|喉|窒息|呼吸/],
 [/(?:斩|震|劈|砍|折|打|撞|切|摔|扯)断/,/(?:斩|震|劈|砍|折|打|撞|切|摔|扯)断|断裂/,/刀|剑|兵器|利刃|绳|木|棍/],
 [/(?:打|摔|震|敲|击|砸)碎/,/(?:打|摔|震|敲|击|砸)碎|碎裂/,/碎片|四溅|粉碎/],
 [/(?:弄|气|吓|惹|欺负|委屈)哭|哭了|抽噎|啜泣|落泪/,/抽噎|啜泣|哭声|哭泣|落泪|流泪|哭了|泣不成声/,/安抚|安慰|泪|哄|委屈/],
 [/打猎|狩猎|猎[雁鹿兔虎熊狼狐]/,/打猎|狩猎|猎[雁鹿兔虎熊狼狐]/,/邀|约|带|弓|猎物/],
 ...['爬','站','抱','扶','拿','抬','捡','举','拎','躲'].map(x=>{
  const rx=new RegExp(x+'了?起来')
  return [rx,rx]
 })
]
export function actionMatches(text){
 const requested=actions.flatMap(([rx,...rest])=>{
  const m=rx.exec(text)
  if(!m)return []
  const near=/差点|险些|几乎/.test(text.slice(Math.max(0,m.index-8),m.index))
  return [[m[0],near,...rest]]
 })
 return content=>{
  const out=[]
  for(const [from,fromNear,match,context,past,needsObject] of requested){
   const m=match.exec(content)
   if(!m)continue
   const left=content.slice(Math.max(0,m.index-16),m.index)
   const window=needsObject?content.slice(Math.max(0,m.index-80),m.index).split(/[。！？；\n]/).at(-1)+
    content.slice(m.index,m.index+56).split(/[。！？；\n]/)[0]:left+content.slice(m.index,m.index+32)
   const to=m[0]
   const conflict=/(?:没有|未曾|没能|并未|没有被|未|不曾|并非)$/.test(left)
   const confirmedDeath=fromNear&&/死$/.test(to)&&!/差点|险些|几乎/.test(left)
   const secondary=past?.test(left)||conflict||confirmedDeath
   const anchored=context?.test(window)
   if(needsObject&&!anchored)continue
   const exact=from===to
   out.push({from,to,confirmedDeath,secondary:!!secondary,strength:secondary?.36:exact||anchored?.92:.66})
  }
  return out
 }
}

const speechTypes=[
 ['问',/质问|追问|询问|盘问|发问|问道|责问|诘问|泣问|问起|打听/],
 ['劝',/劝告|劝阻|劝诫|规劝|制止|劝说|劝他|劝她|劝道|劝其|劝了|劝退|劝慰/],
 ['歉',/道歉|赔罪|认错|致歉|赔礼/],
 ['诺',/约定|许诺|承诺|答应|应允|保证/]
]
function speech(s,names){
 const clause=s.split(/[。！？；\n]/u).reverse().find(t=>speechTypes.some(([,rx])=>rx.test(t)))||s
 const found=speechTypes.map(([kind,rx])=>[kind,clause.search(rx)]).filter(([,i])=>i>=0).sort((a,b)=>b[1]-a[1])[0]
 const [kind,i]=found||['',clause.search(/开口|说道|说过|说的|低声道|道[：:]|喊道|说[：:]/)]
 const before=i<0?'':clause.slice(0,i).split(/[，,]/).at(-1)
 // An explicit addressee may intervene between a subject and reporting verb.
 const lead=before.split(/[向对给]/)[0]
 const people=names.filter(n=>lead.includes(n))
 const actor=people.length===1&&!/[被由]|转述|复述|代为|替|让|听见|听到/.test(before)?people[0]:''
 return {kind,actor}
}
export function quoteMatcher(q,names,askQuote,askNumber){
 const expected=askQuote?speech(q,names):{}
 return (content,detail)=>{
  if(!detail)return {detailBonus:0}
  const numeric=askNumber&&/[0-9一二三四五六七八九十百千]/.test(content)?12:0
  const start=content.search(/[“「『"]/)
  if(!askQuote||start<0)return {detailBonus:numeric}
  const before=content.slice(0,start)
  const actual=speech(before,names)
  const actor=expected.actor&&actual.actor?(expected.actor===actual.actor?6:-6):0
  const kind=expected.kind&&expected.kind===actual.kind?8:0
  return {detailBonus:4+kind+actor+numeric,quoteMatch:{expected,actual,actor,kind},quoteConflict:actor<0||!!(expected.kind&&actual.kind&&!kind)}
 }
}

// Combine attributes near the requested object. A material on a different
// object (e.g. a blanket after changing clothes) cannot confirm a garment.
const garment=/衣[物衫裳服]|长袍|外袍|衣|袍|裳|裙|裤|靴|披风|大氅/
const weapon=/长刀|佩刀|兵器|刀|剑|弓|枪|长矛|匕首/
const obstacle=/毯|被褥|帕|床|纱帐|椅|窗帘|屏风|桌|杯|手镯|项链|珠串|木盒/
export function attributeMatcher(attrs,all){
 const objects=attrs.includes(all[2])?garment:attrs.includes(all[3])?weapon:null
 const fields=attrs.filter(a=>a===all[0]||a===all[1])
 return (content,doc)=>{
  const plain=attrs.filter(a=>!fields.includes(a)&&a[1].test(doc)).length
  if(!fields.length)return {value:4*plain,local:false}
  const spans=content.split(/[，,。；;！？\n]/).filter(Boolean)
  let strength=0
  for(let i=0;i<spans.length;i++){
   const s=spans[i]
   if(objects&&!objects.test(s))continue
   let total=0
   for(const [,rx] of fields){
    let best=0
    for(const offset of [0,1,-1]){
     const line=spans[i+offset]
     if(!line||!rx.test(line))continue
     const p=line.search(rx)
     if(objects&&(obstacle.test(line.slice(p,p+8))||
       (objects===garment?weapon:garment).test(line.slice(p,p+6))))continue
     const pos=objects?line.search(objects):p
     best=Math.max(best,offset?.6:Math.abs(pos-p)<12?1:.85)
    }
    total+=best
   }
   strength=Math.max(strength,total)
  }
  const local=strength>=.6&&plain+strength>=1.6
  return {value:Math.min(18,4*(plain+strength)+(local?5:0)),local}
 }
}
