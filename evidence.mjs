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

// An adjective denotes a comparison, not its subject. Preserve a user-defined
// entity and any independent object, action or phrase match around it.
export const modifier=/^(?:(?:更|较|最|更加|比较|格外|稍微|越发|愈发)(?:大|小|多|少|长|短|快|慢|高|低|轻|重|好|坏|强|弱|远|近|早|晚|深|浅|冷|热|美|漂亮|厉害|严重|强烈|明显)(?:些|了|的|一些)?|更加|更为|先前|最初|低声|究竟是|到底是|哪一个)$/

// Query frames describe a goal, an action and a local corroborating signal.
// A gap can be left by a registered person. Never attach a pronoun to a name.
const frames=[
 ['致命威胁',/(?:要|取|夺|索)(?:走|了|掉)?(?:\s+|(?:自己|对方|那人|[他她你我]|此人|本人|其)\s*)的?(?:性命|小命|命)(?!令|运|名|题)|置.{0,8}于死地|谋害|刺杀|暗杀|杀死|杀害|灭口|痛下杀手|致命一击|下死手/,
  /伏击|发难|突袭|偷袭|暗算|挥砍|刺向|刺入|砍向|猛扑|扑向|杀招|杀局|下手|行刺|勒住|扼住|扣动扳机|开枪|射向|开火|下毒|投毒|劈出/,
  /杀机|杀意|杀局|杀招|致命|要害|咽喉|脖颈|颈部|心口|心脏|窒息|夺命|死死|剧毒|毙命|性命/],
 ['施救',/救(?:下|出|回|活)|救.{0,6}一命|脱离险境|死里逃生|捡回.{0,3}命/,
  /拉住|拽住|护住|抛出|挡住|救出|救起|按压|止血|抢救|拖上|拉上|挡下/,
  /落水|溺水|沉入|坠落|坠崖|失足|致命|性命|危急|失血|昏迷|呼吸/],
 ['脱身',/逃走|逃脱|逃出|脱身|挣脱|脱困|摆脱束缚/,
  /挣断|震断|解开|挣开|挣脱|冲出|逃出|翻越|跳出|撬开|割断|斩断|剪断/,
  /绳|索|锁|铁链|镣铐|束缚|困住|囚|包围|围堵|牢房|牢笼|追兵/],
 ['出血',/流(?:了|出|着|过|起了?)?血|出血|见血|渗血|血流|伤口.{0,4}裂开/,
  /流了?血|出血|见血|血流|血.{0,6}(?:涌|渗|流|滴|染|喷|淌)|(?:涌|渗|流|滴|喷|淌)出.{0,4}血/,
  /受伤|伤口|旧伤|创口|伤处|裂开|创面|碰到|按住|击中|打中|划破|刺破|割破|伤势|伤痕|伤疤/]
]
// A "what did they use" question asks for the tool in the action clause.
// A later mention of the outcome is still eligible through normal ranking.
const instrumentQuestion=/(?:用|拿|靠|凭)(?:了|的|的是)?(?:什么|哪种|哪件|哪把|哪样|何种)(?:东西|工具|器具|武器|兵器|物件)?/
const toolActions=[
 [/受伤|伤到|弄伤|打伤|勒伤|刺伤|划伤|砍伤|击伤|砸伤|伤了/,/勒住|刺入|刺穿|刺伤|砸中|划破|划伤|击中|击伤|打伤|砍伤|割伤|割破|射中|砸伤|捅伤/],
 [/打开|开锁|撬开|解锁/,/撬开|打开|开锁|解锁|拧开/],
 [/切开|切断|剪断|割断|砍断|斩断/,/切开|切断|剪断|割断|砍断|斩断/]
]
const denied=/(?:没有|并未|并非|从没|从不|从未|未曾|不想|不曾|无意|不要|不会|不打算|不愿|没想|并不|未能|没能|没有想)(?:再|真的|想|想过|过|去|要|打算|试图|准备|让|他|她|我|自己|还|\s){0,5}$/
const positive=(s,rx)=>{
 const m=rx.exec(s)
 return m&&!denied.test(s.slice(Math.max(0,m.index-16),m.index))?m:null
}
export function narrative(text,common){
 const pieces=text.split(/[，,。！？?!；;\n]+/).map(s=>s.trim()).filter(Boolean).slice(0,80)
 const later=pieces.findIndex(s=>/后来|随后|之后|结果|然后|接着|为何又|怎么又|再次/.test(s))
 const backward=later>=0&&pieces.slice(later).some(s=>/最初|起因|源头|怎么受的伤|最早|原先为何/.test(s))
 const consequence=later>=0&&!backward&&pieces.slice(later).some(s=>/怎么|什么|为何|哪|为什么|如何|谁|怎会|何故/.test(s))
 const background=t=>consequence&&pieces.indexOf(t)>=0&&pieces.lastIndexOf(t)<later&&
  !/怎么|什么|谁|如何|哪|为何/.test(t)
 const active=[]
 if(common)for(const [name,rx,act,context] of frames){
  const requested=pieces.filter(s=>positive(s,rx))
  if(requested.length)active.push({name,requested,act,context})
 }
 if(common)for(const [goal,act] of toolActions){
  const requested=pieces.filter(s=>instrumentQuestion.test(s)&&goal.test(s))
  if(requested.length)active.push({name:'使用工具',requested,act,tool:true})
 }
 const isTopic=t=>active.some(f=>f.requested.includes(t))
 const inspect=content=>{
  if(!active.length)return []
  const matches=[]
  for(const f of active){
   // Keep evidence close to the action. An isolated word in another scene
   // or a denial cannot corroborate the requested event.
   for(const sentence of content.split(f.tool?/[，,。！？；\n]/:/[。！？；\n]/)){
    const a=positive(sentence,f.act)
    if(!a)continue
    const region=sentence.slice(Math.max(0,a.index-56),a.index)+' '+sentence.slice(a.index+a[0].length,a.index+a[0].length+56)
    const b=f.tool?positive(sentence.slice(0,a.index),/(?:用|拿起|拿着|凭借|借助)(?!来|于|尽|力|完|不|着|什么|了?几)[^，。！？；\s]{1,32}$/):positive(region,f.context)
    if(!b)continue
    matches.push({name:f.name,terms:f.requested,clue:f.name+' · '+a[0]+'、'+b[0]})
    break
   }
  }
  return matches
 }
 return {background,consequence,isTopic,inspect}
}
