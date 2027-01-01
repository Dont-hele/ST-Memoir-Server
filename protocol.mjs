export const labels=['日期','时间','节日与纪念日','天气','地点','时间节点','人物','身体部位','身体状态','心理状态','氛围','行为','事件','物品','感官特征','专有名词','特殊情节']
export const empty=()=>({时空:{},人物:{},物品:{},事项:{},世界:{},剧情追踪:{}})
export const prompts={
 table:`【增量填表】

通读原文，对照已有表格，提取新增、变化及失效的信息，使表格准确反映本批结束时的故事状态。

一、更新原则

只处理第 {{start}} 至 {{end}} 楼，此前楼层仅供衔接。首次填表时建立必要档案，后续沿用已有分类、名称及字段，统一指代，避免重复建档。

同一信息多次变化时保留最终有效状态。更新旧值时保留其中仍然有效的事实，未再次提及不代表失效。及时清理已经结束的临时状态。

区分客观事实、个人认知、传闻、谎言、猜测与计划，保留必要的信息来源、知情范围及不确定性。回忆、梦境、假设和未来计划不得改变现实状态。

二、分类规范

【时空】
记录当前日期、时间、地点、天气及重要环境状态，沿用原文历法与时间精度。多人分处不同地点时，以主要叙事场景为准。

【人物】
路径为 人物>姓名>分类>字段。统一姓名，保留重要别名与称谓，按需建立以下分类及其下级字段。

基础信息：身份、年龄、生辰、种族、血脉、外貌、体格、职业、能力等相对稳定的信息，保留重要数值、单位、条件及限制。

性格：原文明示或反复体现的性格、价值观、习惯、喜好及禁忌，不将临时情绪或单次反应固化为性格。

当前状态：结合正文与状态栏更新所在地点、衣着、发型、装备、身体状况、持续情绪、行动及目标。保留服饰特征、穿戴方式、伤势位置与恢复程度等影响连续性的细节。

人际关系：以对方姓名为字段，记录身份关系、实际称呼、当前态度、彼此认知及仍有影响的矛盾与羁绊。分别维护双方视角，允许认知不对称，重要变化简述原因。

【物品】
按名称记录具有持续价值的物品，按需填写归属、持有人、位置、外观、来历、用途、能力、限制、数量及当前状态。区分所有权与暂时持有，及时更新损坏、修复、遗失、转移及消耗情况。

【事项】
记录仍有效的约定、承诺、任务、交易、债务、禁令等具体事项。按需保留相关人物、内容、期限、地点、条件、代价、数量及履行状态，重要承诺可保留原话。属于某条剧情线时，可通过“关联剧情”填写对应线名。

区分提出、同意、拒绝、延期、部分履行与完成。事项完成、取消或失效后及时归档，长期影响转入对应档案。事项可以独立存在，不必强行归入剧情线。

【世界】
记录地理、势力、组织、制度、历法、风俗、种族、力量体系及其他世界设定。区分普遍规律与个体特例，不根据个人经历擅自补全世界观。

【剧情追踪】
追踪具有持续发展价值的主线、支线、冲突、调查及谜团。沿用已有线名，仅在重要转折时更新。路径为 剧情追踪>线名>字段。

当前进展：关键起因、阶段性结果及当前局面。
悬而未决：原文明确存在且尚未解决的冲突、疑问与核心目标。
核心人物：直接影响该剧情线发展的主要人物。

每项尽量一句话写清。具体待办与履行条件归入事项，不重复记录。不将日常约定单独扩展为剧情线，不预设未来发展。问题解决后及时更新，整条剧情线结束后归档，仍有效的关联事项继续保留。

【自定义分类】
遵循已有用途、层级及命名方式，根据实际内容更新，不擅自改变结构。

三、语义词典

仅增量维护原文明示、对检索有用的名称映射，标准名与表格一致。已提供的词典仅为相关部分，未提供的旧词条保持不变。
ALIAS 记录人物别名、化名和专属称号。RELATION 记录特定使用者的相对称谓。SYNONYM 记录物品、地点、势力或能力的简称和异名。
每项仅一个对应关系。称谓有歧义须限定使用者，指向不明不记录。不收录普通词、临时修辞、相关但含义不同的词。保留仍有检索价值的旧称，修正或归档错误映射。无需计算词频或权重。
词典独立于记忆表格，使用相同操作格式及保留路径：
词典>ALIAS>别名|标准姓名
词典>RELATION>使用者>称谓|指向人物
词典>SYNONYM>类别>异名|标准名称
仅当剧情有专属说法时，补充下列弱关联，检索时只作扩展，禁止混同实体、泛化人名或罗列常识：
词典>ACTION>故事特有动作|常用动词
词典>CONCEPT>故事特有概念|上位概念

四、常驻信息维护

使用简洁、具体的事实描述，省略文学修饰、事件流水账及失去作用的过程性信息。历史经过由小总结保存。

同一事实优先归入最合适的字段，其他位置仅保留必要联系。不同性质的信息分字段记录，按需填写，不建立空字段或使用占位内容。避免重复累积旧状态，保持表格紧凑、清晰、准确。

五、输出规则

仅输出实际变更，每个路径只操作一次。禁止修改锁定路径及其上下级，禁止覆盖分类节点或新增顶层分类。

INSERT 新增字段。
UPDATE 修改已有字段，填写修改后的完整值。
ARCHIVE 归档失效字段或整项档案，仅填写路径。
NOOP 表格与词典均无变更时单独使用。

只输出一个完整的 Operations。每条操作独占一行，以半角 | 分隔操作、路径和值，以半角 > 分隔路径层级。值为单行纯文本，避免使用竖线及额外标签。不得附加解释、分析、编号或代码围栏。

以下仅示范格式，不得代入本批。

<Operations>
INSERT|人物>沈禾>基础信息>职业|渡口船医
UPDATE|人物>沈禾>当前状态>所在地点|南岸渡口
UPDATE|物品>银哨>存放位置|缝在沈禾左袖内侧
INSERT|事项>赴约取证>内容|陆青答应将失踪船只的航行记录交给沈禾。
INSERT|事项>赴约取证>期限|明日酉时
INSERT|事项>赴约取证>关联剧情|渡船失踪案
UPDATE|剧情追踪>渡船失踪案>悬而未决|船长临时更换的原因及失踪船只的下落尚未查明。
ARCHIVE|剧情追踪>寻找失物
INSERT|词典>ALIAS>阿禾|沈禾
INSERT|词典>RELATION>沈禾>师父|陆青
INSERT|词典>SYNONYM>地点>南渡口|南岸渡口
ARCHIVE|词典>ALIAS>青山客
</Operations>

无有效变更时：

<Operations>
NOOP
</Operations>`,
 small:`按叙事场景和事件归纳指定正文，一次输出完整 Memory，内含一个或多个 Thing，每个附零或多个 Detail。Tag 每行 分类|值,值 或 分类|归属人物|值,值。人物|姓名|主要/次要/提及。取有区分度的分类，按需填写：`+labels.join('、')+`。保留原因、结果、专名、约定和数字。影响后续剧情的起因、转折和承诺写进事件正文。每个细节保留独立背景。Related 可选，仅引用 prior 中的事件，每行原样复制该事件的内部键|关系，例如直接起因、事件延续、约定、伏笔、相似经历。示例仅为格式：
<Memory>
<Thing>
<Tag>
人物|甲|主要
事件|赠礼
</Tag>
<Content>完整事件经过</Content>
<Detail>
<Tag>物品|信物</Tag>
<Content>信物的独立细节</Content>
</Detail>
</Thing>
</Memory>`}
const allowed={Root:'Memory Operations',Memory:'Thing',Thing:'Floor Tag Content Detail Related',Detail:'Tag Content'}
export function parse(text,kind,preview=false){
 const root={name:'Root',children:[],text:''}, stack=[root], done=[]
 let raw=text.trim().replace(/^\x60{3}(?:xml)?\s*/i,'').replace(/\s*\x60{3}$/,'')
 for(const tok of raw.split(/(<\/?[A-Za-z]+>)/g)){
  const node=stack.at(-1)
  if(/^<\/?[A-Za-z]+>$/.test(tok)){
   if(tok[1]==='/'){
    if(stack.length===1||node.name!==tok.slice(2,-1))throw Error('标签不匹配 '+tok)
    if(allowed[node.name]&&node.text.trim())throw Error('模块外出现文本 '+node.name)
    stack.pop()
    if(['Thing','Operations'].includes(node.name)) done.push(node)
   }else{
    const name=tok.slice(1,-1)
    if(!allowed[node.name]?.split(' ').includes(name))throw Error('未知结构 '+tok)
    const next={name,text:'',children:[]}
    node.children.push(next);stack.push(next)
   }
  }else node.text+=tok
 }
 const list=(n,k)=>n.children.filter(o=>o.name===k)
 function field(n,k,required=true){
  const a=list(n,k),v=a[0]?.text.trim()||''
  if(a.length>1||(!v&&required))throw Error('字段缺失或重复 '+k)
  return v
 }
 if(preview)return done.map(n=>({type:n.name,text:(n.text.trim()||field(n,'Content',false)).slice(0,500)}))
 if(stack.length!==1||root.text.trim()||!done.length)throw Error('响应不完整或含额外文字，未提交')
 const expect={table:['Operations'],small:['Memory']}[kind]
 if(!expect||root.children.some(n=>!expect.includes(n.name))||root.children.length!==1)throw Error('任务格式错误')
 return {items:done.map(n=>{
  if(n.name==='Operations')return lines(n.text).map(split)
  const summary=node=>{
   const tags=lines(field(node,'Tag')).map(split)
   if(!tags.length||tags.some(row=>row.length<2||row.length>3||row.some(v=>!v)))throw Error('Tag 需要 分类|值 或 分类|人物|值')
   return {tags,content:field(node,'Content')}
  }
  const related=lines(field(n,'Related',false)).map(split)
  if(related.some(r=>r.length!==2||!/^E[0-9a-f]+$/.test(r[0])||!r[1]))throw Error('Related 格式错误')
  return {...summary(n),related,details:list(n,'Detail').map(summary)}
 })}
}
export function lines(s){return s.trim().split(/\r?\n/).map(l=>l.trim()).filter(Boolean)}
export function split(s){return s.replace(/\\\|/g,'\u0001').split(/[|｜]/).map(v=>v.replaceAll('\u0001','|').trim())}
export function plotPath(path){
 return String(path).replace(/^(剧情追踪>[^>]+>)未决事项$/,'$1悬而未决')
}
export function migratePlots(table){
 for(const line of Object.values(table.剧情追踪||{})){
  if(!line||typeof line!=='object'||typeof line.未决事项!=='string')continue
  if(line.悬而未决!=null&&typeof line.悬而未决!=='string')continue
  line.悬而未决=[...new Set([line.悬而未决,line.未决事项].filter(Boolean))].join('。')
  delete line.未决事项
 }
 return table
}
export function change(table,operations,locked=[]){
 locked=locked.map(plotPath)
 const next=structuredClone(table)
 if(!operations.length)throw Error('无操作请返回 NOOP')
 for(const [action,path,value,...extra] of operations){
  if(action==='NOOP'&&!path) continue
  const parts=plotPath((path||'').split('>').map(x=>x.trim()).join('>')).split('>')
  if(extra.length||!['INSERT','UPDATE','ARCHIVE'].includes(action)||parts.length<2||parts.length>12||parts.some(k=>!k||k in Object.prototype||k.startsWith('__')))throw Error('无效操作或路径 '+path)
  const canonical=parts.join('>')
  if(locked.some(k=>canonical===k||canonical.startsWith(k+'>')||k.startsWith(canonical+'>')))continue
  let node=next
  for(const k of parts.slice(0,-1)){
   if(!Object.hasOwn(node,k))node[k]={}
   node=node[k]
   if(!node||typeof node!=='object'||Array.isArray(node))throw Error('无法写入 '+path)
  }
  const key=parts.at(-1)
  if(action==='ARCHIVE'){delete node[key];continue}
  if(value==null||typeof node[key]==='object'||(action==='INSERT'&&Object.hasOwn(node,key)&&node[key]!==value))throw Error('请检查字段 '+path)
  node[key]=value
 }
 return next
}
export function yaml(obj,indent=''){
 const quote=v=>JSON.stringify(String(v)).replaceAll('{{','\\u007b\\u007b')
 if(!obj||typeof obj!=='object')return quote(obj??'')
 const rows=Object.entries(obj)
 if(!rows.length)return Array.isArray(obj)?'[]':'{}'
 return rows.map(([k,v])=>{
  const left=indent+(Array.isArray(obj)?'-':quote(k)+':')
  return left+(v&&typeof v==='object'&&Object.keys(v).length?'\n':' ')+yaml(v,indent+'  ')
 }).join('\n')
}
