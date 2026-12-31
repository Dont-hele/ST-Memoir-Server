export const labels=['日期','时间','节日与纪念日','天气','地点','时间节点','人物','身体部位','身体状态','心理状态','氛围','行为','事件','物品','感官特征','专有名词','特殊情节']
export const empty=()=>({时空:{},人物:{},物品:{},事项:{},世界:{}})
export const prompts={
 table:`根据指定楼层增量更新表格。仅输出以下结构，不输出示例或解释。每条占一行，字段以 | 分隔，路径以 > 分隔。路径首层为时空、人物、物品、事项、世界或已有自定义分类。人物>姓名>基础信息/性格/当前状态/人际关系>字段。保留原有事实，更新已变化的值。动作 INSERT 新增或 UPDATE 修改，ARCHIVE 归档整项只填路径。无变更只填 NOOP。
<Operations>
UPDATE|人物>姓名>当前状态>所在地点|新地点
</Operations>`,
 small:`按叙事场景和事件归纳指定正文，一次输出完整 Memory，内含一个或多个 Thing，每个附零或多个 Detail。Floor 填来源数字，可用逗号或区间，仅用本批楼号，所有 Thing 合计必须覆盖本批每一楼，允许重叠。Tag 每行 分类|值,值 或 分类|归属人物|值,值。人物|姓名|主要/次要/提及。取有区分度的分类，按需填写：`+labels.join('、')+`。保留原因、结果、专名、约定和数字。每个细节保留独立背景。Related 可选，每行已有事件ID|关系，例如直接起因、事件延续、约定、伏笔、相似经历。示例仅为格式：
<Memory>
<Thing>
<Floor>1-3</Floor>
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
</Memory>`,
 large:`根据事件摘要按因果维护故事线，勿编造动机。输出一个或多个 Storyline。每条 Events 必须填真实已有的事件编号，以逗号分隔。Action 用 CREATE 或 UPDATE|已有故事线编号。Status 为 Active、Dormant 或 Completed。Pending 可选。最后可用一对 Dictionary 标签维护词典，格式为 ALIAS|姓名|别名 或 SYNONYM|分类|标准词|同义词 或 RELATION|称呼者|称呼|对象，每条一行，无变化就省略。
<Storyline>
<Action>CREATE</Action>
<Title>标题</Title>
<Status>Active</Status>
<Events>E1,E2</Events>
<Tag>事件|关键词</Tag>
<Content>说明因果与变化，区分已知事实与未解疑问。</Content>
</Storyline>`}
const allowed={Root:'Memory Operations Storyline Dictionary',Memory:'Thing',Thing:'Floor Tag Content Detail Related',Detail:'Tag Content',Storyline:'Action Title Status Events Tag Content Pending Related'}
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
    if(['Thing','Storyline','Operations'].includes(node.name)) done.push(node)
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
 const expect={table:['Operations'],small:['Memory'],large:['Storyline','Dictionary']}[kind]
 if(!expect||root.children.some(n=>!expect.includes(n.name))||kind!=='large'&&root.children.length!==1)throw Error('任务格式错误')
 return {items:done.map(n=>{
  if(n.name==='Operations')return lines(n.text).map(split)
  const summary=node=>{
   const tags=lines(field(node,'Tag')).map(split)
   if(!tags.length||tags.some(row=>row.length<2||row.length>3||row.some(v=>!v)))throw Error('Tag 需要 分类|值 或 分类|人物|值')
   return {tags,content:field(node,'Content')}
  }
  const related=lines(field(n,'Related',false)).map(split)
  if(related.some(r=>r.length!==2||!/^E\d+$/.test(r[0])))throw Error('Related 格式错误')
  if(n.name==='Thing')return {...summary(n),related,source:field(n,'Floor'),details:list(n,'Detail').map(summary)}
  return {...summary(n),related,action:split(field(n,'Action')),title:field(n,'Title'),status:field(n,'Status'),pending:field(n,'Pending',false),events:field(n,'Events').split(/[,，\s]+/)}
 }),dictionary:lines(field(root,'Dictionary',false))}
}
export function lines(s){return s.trim().split(/\r?\n/).map(l=>l.trim()).filter(Boolean)}
export function split(s){return s.replace(/\\\|/g,'\u0001').split(/[|｜]/).map(v=>v.replaceAll('\u0001','|').trim())}
export function floors(s,start,end){
 const ids=new Set()
 for(const v of s.split(/[,，、]/)){
  const m=v.trim().match(/^(\d+)(?:\s*[-~至]\s*(\d+))?$/)
  if(!m)throw Error('来源楼层格式错误 '+v)
  const a=+m[1],b=+(m[2]||m[1])
  if(a<start||b>end||b<a||b-a>2000)throw Error('来源楼层越界 '+v)
  for(let i=a;i<=b;i++)ids.add(i)
 }
 return [...ids].sort((a,b)=>a-b)
}
export function change(table,operations,locked=[]){
 const next=structuredClone(table)
 if(!operations.length)throw Error('无操作请返回 NOOP')
 for(const [action,path,value,...extra] of operations){
  if(action==='NOOP'&&!path) continue
  const parts=(path||'').split('>').map(x=>x.trim())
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
