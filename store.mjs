import {dictionary,lookup} from './language.mjs'
import {blankMeta,decodeBatch,encodeBatch,applyLex,checkMeta,manualTerms,relatedTerms,prepareLex} from './lexicon.mjs'
import {queryOptions,prepareQuery,sourcePolicies,presetConfig,resolveRules,validateRules,applicable,transform,cleanInputs,cleanOutput} from './rules.mjs'
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {randomBytes,randomUUID,createCipheriv,createDecipheriv,createHash} from 'node:crypto'
import {empty,prompts,parse,change,yaml,plotPath,migratePlots} from './protocol.mjs'
import {builtins,validateSequence,renderPlan,testMessages} from './plans.mjs'
import {recall,vectorText} from './recall.mjs'
import {limits,thinking,nativeTask,releaseTask,embed,sampling,base,listModels,request} from './providers.mjs'
const manualCache=new Map(),locks=new Set(),queued=new Map(),ver='0.1.0-alpha.19.1'
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
function vault(root){
 const file=join(root,'private.key')
 if(!existsSync(file))writeFileSync(file,randomBytes(32),{mode:0o600,flag:'wx'})
 return readFileSync(file)
}
function seal(root,key){
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',vault(root),iv)
 const blob=Buffer.concat([cipher.update(key,'utf8'),cipher.final()])
 return Buffer.concat([iv,cipher.getAuthTag(),blob]).toString('base64')
}
function open(root,box){
 if(!box)return ''
 const buf=Buffer.from(box,'base64')
 const dec=createDecipheriv('aes-256-gcm',vault(root),buf.subarray(0,12))
 dec.setAuthTag(buf.subarray(12,28))
 return Buffer.concat([dec.update(buf.subarray(28)),dec.final()]).toString()
}
function database(path){
 const db=new DatabaseSync(path)
 db.exec(`PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT NOT NULL);`)
 db.get=(k,fallback)=>JSON.parse(db.prepare('SELECT v FROM kv WHERE k=?').get(k)?.v??'null')??fallback
 db.put=(k,v)=>db.prepare('INSERT OR REPLACE INTO kv VALUES (?,?)').run(k,JSON.stringify(v))
 db.tx=fn=>{
  db.exec('BEGIN IMMEDIATE')
  try{const v=fn();db.exec('COMMIT');return v}
  catch(e){db.exec('ROLLBACK');throw e}
 }
 return db
}
function schema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS batches(id INTEGER PRIMARY KEY,kind TEXT,lo INTEGER,hi INTEGER,payload TEXT);
 CREATE TABLE IF NOT EXISTS vectors(k TEXT PRIMARY KEY,v BLOB);
 CREATE TABLE IF NOT EXISTS logs(id TEXT PRIMARY KEY,at INTEGER,entry TEXT);`)
 return db
}
const tasks=['table','small']
const activeFields=fields=>Object.fromEntries(Object.entries(fields||{}).filter(([key])=>key!=='large'))
function currentConfig(cfg){
 if(Array.isArray(cfg.locks))cfg.locks=cfg.locks.map(plotPath)
 for(const k of ['period','delay','assign','overrides','extra'])cfg[k]=activeFields(cfg[k])
 if(cfg.options)delete cfg.options.budget
 for(const p of [...(cfg.profiles||[]),...Object.values(cfg.overrides)])if(p&&typeof p==='object'){
  delete p.timeout
  for(const [old,key] of [['top_p','topP'],['top_k','topK']]){
   if(p[key]==null&&p[old]!=null)p[key]=p[old]
   delete p[old]
  }
 }
 if(cfg.options?.weights)delete cfg.options.weights.T
 return cfg
}
function globalConfig(db){
 const cfg=db.get('config',{profiles:[],assign:{},options:{},period:{table:10,small:20},dict:'',locks:[],extra:{},overrides:{}})
 return currentConfig({...cfg,delay:{table:0,small:0,...cfg.delay}})
}
// Keep one encrypted credential per site. Old profiles are normalized on read and persisted on save.
function siteConfig(cfg,root){
 cfg.sites??=[]
 for(const p of cfg.profiles){
  if(p.kind==='st')continue
  if(!p.siteId){
   const protocol=p.kind==='embed'?'openai':p.kind
   const site=cfg.sites.find(s=>s.url===p.url&&open(root,s.box)===open(root,p.box))
   if(site)p.siteId=site.id
   else{
    p.siteId='site_'+p.id
    cfg.sites.push({id:p.siteId,name:p.name||'原有站点',url:p.url,kind:protocol,box:p.box})
   }
  }
  delete p.box
  const site=cfg.sites.find(s=>s.id===p.siteId)
  if(site)p.url=site.url
 }
 // Stable IDs let an unsaved migration survive multiple reads and preserve scoped assignments.
 for(const site of [...cfg.sites]){
  if(site.purpose)continue
  const refs=cfg.profiles.filter(p=>p.siteId===site.id)
  const vectors=refs.filter(p=>p.kind==='embed')
  site.purpose='llm'
  if(!vectors.length)continue
  let target=site
  if(vectors.length!==refs.length){
   let id=site.id+'_embedding'
   while(cfg.sites.some(s=>s.id===id))id+='_'
   target={...site,id}
   cfg.sites.push(target)
   for(const p of vectors)p.siteId=id
  }
  target.purpose='embedding';target.kind='openai'
 }
 return cfg
}
function savedSite(cfg,p,root){
 const s=cfg.sites.find(s=>s.id===p.siteId)
 const fields={...p}
 if(s){
  fields.url=s.url
  fields.box=s.box
  fields.headers=s.headerBox?JSON.parse(open(root,s.headerBox)):{}
  if(p.followProtocol&&p.kind!=='embed')fields.kind=s.kind
 }
 return fields
}
function siteInput(cfg,item,root){
 const {id,name,url,kind,key,headers}=item
 if(!id||typeof id!=='string'||!['openai','gemini','anthropic'].includes(kind))throw Error('站点配置无效')
 const prev=cfg.sites.find(s=>s.id===id)
 const purpose=item.purpose??prev?.purpose??'llm'
 if(!['embedding','llm'].includes(purpose)||prev?.purpose&&prev.purpose!==purpose)throw Error('不能改变站点用途')
 if(purpose==='embedding'&&kind!=='openai')throw Error('向量站点仅支持 OpenAI 兼容 Embedding')
 const address=typeof url==='string'?url.trim().replace(/\/+$/,''):''
 if(address)base({url:address})
 if(prev&&prev.url?.replace(/\/+$/,'')!==address&&((prev.box&&!key)||(prev.headerBox&&!headers)))throw Error('地址改变后请重新输入密钥及自定义请求头，输入 - 清除')
 const next={id,kind,purpose,url:address,name:String(name||'未命名站点').trim(),box:key==='-'?'':key?seal(root,key):prev?.box,headerBox:prev?.headerBox}
 if(headers){
  if(headers==='-')next.headerBox=''
  else{
   let value
   try{value=JSON.parse(headers)}catch{throw Error('自定义请求头需填 JSON 对象')}
   if(!value||typeof value!=='object'||Array.isArray(value)||Object.entries(value).some(([k,v])=>!/^[-\w]+$/.test(k)||/^(?:host|cookie|content-length|connection|transfer-encoding|proxy-authorization|authorization|x-api-key|x-goog-api-key)$/i.test(k)||typeof v!=='string'||/[\r\n]/.test(v)))throw Error('请求头字段无效，请用密钥栏配置鉴权')
   next.headerBox=seal(root,JSON.stringify(value))
  }
 }
 if(prev?.url===next.url&&prev.kind===kind&&!key&&!headers)next.models=prev.models
 return next
}
function siteSave(cfg,next,root,admin){
 if(!next.sites)next.sites=[]
 if(!Array.isArray(next.sites)||new Set(next.sites.map(s=>s.id)).size!==next.sites.length)throw Error('重复站点')
 if(!admin&&(next.sites.length||cfg.sites.length))throw Error('管理外部站点需要管理员权限')
 next.sites=next.sites.map(s=>siteInput(cfg,s,root))
 next.profiles=next.profiles.map(({key,box,hasKey,headers,headerBox,...p})=>{
  if(!p.id||!['st','openai','gemini','anthropic','embed'].includes(p.kind))throw Error('无效模型预设')
  if(p.kind==='st'){delete p.siteId;delete p.url;return p}
  if(!admin)throw Error('自定义服务器连接仅限酒馆管理员')
  if(!p.siteId){
   const old=cfg.profiles.find(x=>x.id===p.id)
   p.siteId=old?.siteId||'site_'+p.id
   const s=siteInput(cfg,{...p,id:p.siteId,key,purpose:p.kind==='embed'?'embedding':'llm',kind:p.kind==='embed'?'openai':p.kind},root)
   if(!next.sites.some(x=>x.id===s.id))next.sites.push(s)
  }
  const site=next.sites.find(x=>x.id===p.siteId)
  if(!site)throw Error('站点仍有预设关联，或尚未保存')
  if((site.purpose==='embedding')!==(p.kind==='embed'))throw Error('站点与模型预设用途不匹配')
  if(p.url&&p.url.replace(/\/+$/,'')!==site.url)throw Error('站点地址改变后请重新输入密钥，或检查站点绑定')
  if(p.body!=null){
   if(/"(?:__proto__|constructor|prototype|reverse_proxy|proxy_password|custom_url|custom_include_headers|secret_id|chat_completion_source|additional_parameters)"\s*:/i.test(JSON.stringify(p.body)))throw Error('请求体不能修改路由或授权')
   if(/"(?:api[_-]?key|secret|password|access[_-]?token|authorization|cookie)"\s*:/i.test(JSON.stringify(p.body)))throw Error('请将鉴权信息填写在站点设置中')
   if(typeof p.body!=='object'||Array.isArray(p.body)||Object.keys(p.body).some(k=>['stream','contents','messages','model','input','__proto__','constructor'].includes(k)))throw Error('自定义请求体不能覆盖消息、模型或流式设置')
  }
  delete p.url
  return p
 })
}
function publicConfig(cfg){
 return {...cfg,sites:cfg.sites.map(({box,headerBox,...s})=>({...s,hasKey:!!box,hasHeaders:!!headerBox})),profiles:cfg.profiles.map(({box,...p})=>({...p,hasKey:!!cfg.sites.find(x=>x.id===p.siteId)?.box}))}
}
function userScope(g,scope,chat){
 return [scope,chat].map((id,i)=>id?g.get('prefs'+i+':'+hash(id),{}):{})
}
function withPrefs(cfg,scopes){
 const result={...cfg}
 for(const field of ['assign','period','delay','plans'])result[field]=Object.assign({},cfg[field],...scopes.map(s=>s[field]))
 return result
}
function validatePrefs(input,cfg,plans){
 const result={}
 for(const field of ['assign','period','delay','plans']){
  const values={}
  for(const k of field==='assign'?[...tasks,'embedding']:tasks){
   const v=input?.[field]?.[k]
   if(v==null||v==='')continue
   if(field==='assign'&&v!=='off'&&!cfg.profiles.some(p=>p.id===v&&(p.kind==='embed')===(k==='embedding')))throw Error('请选择有效预设')
   if(field==='plans')getPlan({...plans,active:{[k]:v}},k)
   values[k]=v==='off'?null:v
  }
  result[field]=values
 }
 validateSchedule(withPrefs(cfg,[result]))
 return result
}

const limitKey=c=>'maxOutput:'+hash([c.siteId,c.url,c.kind,c.model])
const safeParams=c=>Object.fromEntries(['model','max','requested','stream','temperature','frequencyPenalty','presencePenalty','topP','topK','thinking','retries','retryDelay'].filter(k=>c[k]!=null).map(k=>[k,c[k]]))
function transport(root,c,sequence,id){
 return c.kind==='st'?{profile:c.model,max:c.max,stream:c.stream,sampling:{...sampling(c),...thinking(c)},retries:c.retries,retryDelay:c.retryDelay}:{native:nativeTask(root,c,sequence,id)}
}
function report(job,b){
 if(b.stage)job.stage=String(b.stage).slice(0,64)
 if(Number.isSafeInteger(b.attempt))job.attempt=b.attempt
 if(Number.isInteger(b.http))job.http=b.http
 if(b.reason)job.reason=String(b.reason).replace(/[^\w.-]/g,'').slice(0,64)
 if(b.usage&&typeof b.usage==='object')job.usage=JSON.parse(JSON.stringify(b.usage,(_,v)=>typeof v==='number'||typeof v==='object'?v:undefined))
 job.ms=Date.now()-job.at
}
function cleanError(e){
 return String(e||'模型请求失败').replace(/(?:Bearer\s+|sk-|key=)[^\s"&,]+/gi,'***').replace(/https?:\/\/[^\s]+/g,'[站点]').slice(0,300)
}
function validateParams(p){
 if(p?.thinking!=null){
  const {format,mode,effort,budget}=p.thinking
  if(!['','deepseek','openai','gemini','anthropic','custom'].includes(format)||!['default','enabled','disabled'].includes(mode)||effort&&!['minimal','low','medium','high','xhigh','max'].includes(effort)||budget!=null&&(!Number.isSafeInteger(budget)||budget<0))throw Error('请检查思考模式、强度与预算')
  p.thinking={format,mode,effort,budget}
 }
 if(!p||typeof p!=='object'||Array.isArray(p))throw Error('模型参数无效')
 const specs=[
  ['retryDelay','重试间隔',0,3600,true],['frequencyPenalty','频率惩罚',-2,2,true],['presencePenalty','存在惩罚',-2,2,true],['max','最大输出',1],['retries','重试次数',0,3],['temperature','温度',0,undefined,true],
  ['topP','Top P',0,1,true],['topK','Top K',0],['dimensions','向量维度',1],['batch','每批切片',1,32],
 ]
 for(const [key,label,min,max,decimal] of specs){
  const v=p[key]
  if(v==null||v===''){delete p[key];continue}
  if(!Number.isFinite(v)||v<min||(max!=null&&v>max)||(!decimal&&!Number.isSafeInteger(v)))
   throw Error(label+' 需为 '+min+(max!=null?'–'+max:' 以上的')+(decimal?'数值':'整数'))
 }
 if(p.stream!=null&&typeof p.stream!=='boolean')throw Error('请检查流式开关')
}
function validateSchedule(cfg){
 for(const k of tasks){
  if(!Number.isInteger(cfg.period?.[k])||cfg.period[k]<1||cfg.period[k]>2000)throw Error('周期应为 1 至 2000 的整数')
  if(!Number.isSafeInteger(cfg.delay?.[k])||cfg.delay[k]<0)throw Error('顺延应为非负整数')
 }
}
// The opening message (#0) belongs to the first interval, which ends at #period.
function schedule(cfg,until,len){
 const plan={}
 for(const k of tasks){
  const period=cfg.period[k],delay=cfg.delay[k]
  const start=until[k]+1,end=Math.ceil(Math.max(1,start)/period)*period
  const trigger=end+delay
  const manualEnd=Math.min(end,len)
  const last=Math.floor((len-delay)/period)*period
  const count=cfg.assign[k]?Math.max(0,Math.floor((last-end)/period)+1):0
  const projected=count?last:until[k]
  plan[k]={start,end,trigger,manualEnd,count,projected,ready:count>0}
 }
 return plan
}
function profile(cfg,kind,root){
 const c=cfg.profiles.find(x=>x.id===cfg.assign[kind])
 if(!c)return null
 const {box,...fields}=savedSite(cfg,c,root)
 const o=cfg.overrides?.[kind]||{}
 return {...fields,...Object.fromEntries(Object.entries(o).filter(([k])=>['max','stream','temperature','topP','topK','retries','model'].includes(k))),key:open(root,box)}
}
function snapshot(db,state,kind,start,end){
 if(start>state.until[kind])return null
 const target=db.prepare('SELECT id FROM batches WHERE kind=? AND lo=? AND hi=?').get(kind,start,end)
 if(!target)return null
 const result={id:target.id,until:state.until[kind]}
 if(kind==='table'){
  const later=db.prepare("SELECT kind,count(*) AS n FROM batches WHERE id>? AND kind IN ('table','manual','skip_table') GROUP BY kind").all(target.id)
  result.removed=Object.fromEntries(later.map(x=>[x.kind,x.n]))
 }
 return result
}
function historical(db,state,row){
 const prior=db.prepare("SELECT payload FROM batches WHERE id<? AND kind IN ('manual','table') ORDER BY id DESC LIMIT 1").get(row.id)
 const snap=prior?decodeBatch(JSON.parse(prior.payload)):{tree:empty(),meta:blankMeta()}
 migratePlots(snap.tree)
 return {...state,table:snap.tree,meta:snap.meta}
}
function list(db,history=false){
 const first=db.get('nativeFloors',false)?0:1
 const state={first,rows:[],batches:[],covered:[],table:empty(),until:{small:first-1,table:first-1},dictionary:[],meta:blankMeta(),versions:[]}
 const stories=new Map()
 // Only the newest table snapshot is needed on routine reads.
 const query=history?'SELECT * FROM batches ORDER BY id':"SELECT * FROM batches WHERE kind NOT IN ('table','manual') OR id=(SELECT MAX(id) FROM batches WHERE kind IN ('table','manual')) ORDER BY id"
 if(!history)state.until.table=db.prepare("SELECT MAX(hi) AS hi FROM batches WHERE kind='table'").get().hi??first-1
 for(const row of db.prepare(query).iterate()){
  const data=JSON.parse(row.payload),kind=row.kind
  if(kind==='table'||kind==='manual'){
   const snap=decodeBatch(data)
   if(history){
    state.versions.unshift({at:snap.at||null,kind,hi:row.hi,tree:state.table,meta:state.meta})
    if(state.versions.length>12)state.versions.pop()
   }
   state.table=snap.tree
   state.meta=snap.meta
  }
  else if(kind==='small'){
   state.batches.push({start:row.lo,end:row.hi,events:data.filter(r=>!r.parent).map(r=>r.id),details:data.filter(r=>r.parent).length})
   state.rows.push(...data)
   // Keep actual summary intervals for diagnostics.
   const prev=state.covered.at(-1)
   if(prev&&prev[1]+1===row.lo)prev[1]=row.hi
   else state.covered.push([row.lo,row.hi])
  }
  else if(kind==='large'){
   for(const s of data.items)stories.set(s.id,s)
   state.dictionary.push(...data.dictionary)
  }
  const task=kind.replace(/^skip_/,'')
  if(tasks.includes(task))state.until[task]=Math.max(state.until[task],row.hi)
 }
 // Old plot records remain exportable, outside retrieval and the live table.
 state.legacyStories=[...stories.values()]
 if(!Object.hasOwn(state.table,'剧情追踪'))state.table.剧情追踪={}
 migratePlots(state.table)
 return state
}
// A skip marker advances the cursor without fabricating summary rows.
function canUndo(db,revision,until){
 const last=db.get('adjustment',null)
 return !!last&&last.revision===revision&&tasks.every(k=>last.until[k]===until[k])
}
function changeProgress(db,b,state,len,revision){
 if(b.revision!==revision||b.len!==len||tasks.some(k=>b.until?.[k]!==state.until[k]))throw Error('进度或聊天已变化，请重新打开面板')
 if(current(db).some(x=>x.status==='running'||(x.status==='browser'&&Date.now()-x.at<1200000)))throw Error('有任务正在执行，请等待结束再修改')
 function invalidate(){
  db.put('revision',revision+1)
  db.put('record',null)
 }
 if(b.action==='undoProgress'){
  if(!canUndo(db,revision,state.until))throw Error('记忆已变化，不能撤销这次调整')
  const {removed,added}=db.get('progressBackup')
  db.tx(()=>{
   if(added)db.prepare('DELETE FROM batches WHERE id=?').run(added)
   const restore=db.prepare('INSERT INTO batches(id,kind,lo,hi,payload) VALUES(?,?,?,?,?)')
   for(const row of removed)restore.run(row.id,row.kind,row.lo,row.hi,row.payload)
   db.put('adjustment',null);db.put('progressBackup',null)
   invalidate()
  })
  return {ok:true}
 }
 const k=b.kind,n=b.target
 if(!tasks.includes(k)||!Number.isSafeInteger(n)||n<state.first-1||n>len)throw Error('请填写 '+(state.first-1)+' 到当前末楼之间的整数')
 const from=state.until[k]
 if(n===from)throw Error('进度没有变化')
 const rows=db.prepare('SELECT id,kind,lo,hi FROM batches ORDER BY id').all()
 const marker='skip_'+k
 const belongs=r=>r.kind===k||r.kind===marker
 const removed=rows.filter(r=>belongs(r)&&r.hi>n)
 const crossing=removed.find(r=>r.kind===k&&r.lo<=n)
 const target=crossing?crossing.lo-1:n
 const first=removed.find(r=>r.kind===k)
 if(first&&k==='table'){
  // Later manual snapshots include the invalidated table operations.
  removed.push(...rows.filter(r=>r.kind==='manual'&&r.id>first.id))
 }
 // Keep Alpha 5 dictionary entries consistent on explicit progress rewinds.
 if(k==='small'&&target<from){
  removed.push(...rows.filter(r=>(r.kind==='large'||r.kind==='skip_large')&&r.hi>target))
 }
 const base=rows.reduce((v,r)=>belongs(r)&&r.hi<=target?Math.max(v,r.hi):v,state.first-1)
 const effects={}
 for(const r of removed)effects[r.kind]=(effects[r.kind]||0)+1
 const preview={kind:k,from,target,requested:n,effects,skip:target>base?[base+1,target]:null}
 if(b.action==='previewProgress')return preview
 if(b.confirmed!==target)throw Error('请先确认实际进度')
 db.tx(()=>{
  const read=db.prepare('SELECT * FROM batches WHERE id=?')
  const saved=removed.map(r=>read.get(r.id))
  const drop=db.prepare('DELETE FROM batches WHERE id=?')
  for(const r of removed)drop.run(r.id)
  let added
  if(target>base)added=db.prepare('INSERT INTO batches(kind,lo,hi,payload) VALUES(?,?,?,?)').run(marker,base+1,target,'null').lastInsertRowid
  db.put('progressBackup',{removed:saved,added})
  db.put('adjustment',{kind:k,revision:revision+1,until:list(db).until})
  invalidate()
 })
 return preview
}
const types={a:'ai',u:'user',s:'system',c:'comment',x:'skip'}
function validateNative({hashes,sources,legacyFloors}){
 if(typeof sources!=='string'||sources.length!==hashes.length||/[^auscx]/.test(sources)||
    !Array.isArray(legacyFloors)||legacyFloors.some((n,i)=>!Number.isSafeInteger(n)||n<0||n>=hashes.length||i>0&&n<=legacyFloors[i-1]))
  throw Error('无效的酒馆楼层映射')
}
// v6 counted non-hidden nonempty messages starting at 1. Only map a verified
// common prefix. Never turn a gap before a migrated summary into coverage.
function upgradeFloors(db,{hashes,legacyFloors}){
 const old=db.get('hashes',[])
 const rows=db.prepare('SELECT * FROM batches ORDER BY id').all()
 if(rows.length){
  let n=0
  while(n<old.length&&n<legacyFloors.length&&old[n]===hashes[legacyFloors[n]])n++
  const lost=rows.filter(r=>r.hi>n)
  if(lost.length){
   db.put('archive',{at:Date.now(),common:n,legacy:true,batches:lost.map(r=>({...r,payload:JSON.parse(r.payload)}))})
   db.prepare('DELETE FROM batches WHERE hi>?').run(n)
  }
  const pos=i=>legacyFloors[i-1]
  const update=db.prepare('UPDATE batches SET lo=?,hi=?,payload=? WHERE id=?')
  for(const r of rows){
   if(r.hi>n)continue
   if(r.kind==='small'){
    const data=JSON.parse(r.payload)
    for(const item of data)item.floors=item.floors.map(pos)
    r.payload=JSON.stringify(data)
   }
   update.run(pos(r.lo),pos(r.hi),r.payload,r.id)
  }
 }
 if(old.length||rows.length){
  db.put('revision',db.get('revision',0)+1)
  db.put('record',null)
  db.put('adjustment',null);db.put('lastRedo',null)
 }
 db.put('nativeFloors',true)
 db.put('hashes',hashes)
}
function reconcile(db,hashes,source){
 const old=db.get('hashes',[])
 let n=0
 while(n<Math.min(hashes.length,old.length)&&hashes[n]===old[n])n++
 if(n<old.length){
  const last=n-(db.get('nativeFloors',false)?1:0)
  const lost=db.prepare('SELECT * FROM batches WHERE hi>? ORDER BY id').all(last)
  if(lost.length)db.put('archive',{at:Date.now(),common:n,batches:lost.map(r=>({...r,payload:JSON.parse(r.payload)}))})
  db.prepare('DELETE FROM batches WHERE hi>?').run(last)
  db.put('indexStatus','历史已修改，可重建缺失向量')
  db.put('revision',db.get('revision',0)+1)
  db.put('record',null)
  db.exec('DELETE FROM logs; DELETE FROM vectors')
 }
 if(source||n!==old.length||n!==hashes.length)db.put('hashes',hashes)
}
function fork(db,path,b){
 if(!existsSync(path))return
 const parent=schema(database(path))
 try{
  const native=parent.get('nativeFloors',false)
  if(native&&!b.native)throw Error('请更新拾忆前端')
  const hashes=b.native&&!native?b.legacyFloors.map(i=>b.hashes[i]):b.hashes
  if(native)db.put('nativeFloors',true)
  const old=parent.get('hashes',[])
  let n=0
  while(n<Math.min(hashes.length,old.length)&&hashes[n]===old[n])n++
  for(const r of parent.prepare('SELECT * FROM batches WHERE hi<=? ORDER BY id').iterate(n-(native?1:0)))
   db.prepare('INSERT INTO batches VALUES(?,?,?,?,?)').run(r.id,r.kind,r.lo,r.hi,r.payload)
  db.put('hashes',hashes.slice(0,n))
  db.put('fork',n)
  db.put('localDict',parent.get('localDict',''))
  if(n===old.length){
   for(const row of parent.prepare('SELECT * FROM vectors').iterate())db.prepare('INSERT OR REPLACE INTO vectors VALUES(?,?)').run(row.k,row.v)
   db.put('indexStatus',parent.get('indexStatus','可重建缺失向量'))
  }
 }finally{parent.close()}
}
// Immutable defaults live in code. Only custom plans and selected IDs enter SQLite.
const defaultPlans={table:'classic',small:'natural',test:'classic'}
function readPlans(db){return db.get('promptPlans',{active:{...defaultPlans},custom:[]})}
function getPlan(plans,task){
 const id=plans.active[task]
 const found=[...builtins,...plans.custom].find(p=>p.task===task&&p.id===id)
 if(!found)throw Error('请为各任务选择有效的提示词方案')
 return found
}
function validatePlans(b){
 if(!b.active||!Array.isArray(b.custom)||b.custom.length>100)throw Error('请检查方案分配，最多保存 100 个自定义方案')
 const ids=new Set(builtins.map(p=>p.id)),names=new Set(builtins.map(p=>p.name))
 const custom=b.custom.map(plan=>{
  const {id,task,text}=plan||{},name=typeof plan?.name==='string'?plan.name.trim():''
  if(!Object.hasOwn(defaultPlans,task)||typeof id!=='string'||!/^p[a-z0-9_-]{1,64}$/i.test(id)||ids.has(id))throw Error('不能覆盖内置方案或使用重复编号')
  if(!name||name.length>60||names.has(name))throw Error('请使用不同于已有方案的名称，最长 60 字')
  ids.add(id);names.add(name)
  if(plan.messages!==undefined)return {id,task,name,...validateSequence(plan)}
  if(typeof text!=='string'||!text.trim()||text.length>100000)throw Error('请填写方案正文，最多 10 万字符')
  return {id,task,name,text}
 })
 const plans={active:{},custom}
 for(const task of Object.keys(defaultPlans)){
  plans.active[task]=b.active[task]
  getPlan(plans,task)
 }
 return plans
}
async function promptFor(kind,cfg,state,start,end,messages,rows,plan,rawOpening){
 const prior=state.rows.filter(r=>!r.parent&&r.floors.at(-1)<start)
 const input=await cleanInputs(rows,kind,messages||[],rawOpening)
 messages=input.map(({floor,name,text})=>({floor,name,text}))
 const sequence=renderPlan(plan,{start,end,messages,prior,table:state.table,dictionary:relatedTerms({...state.meta.terms,...manualTerms(state.manual||"")},messages),locked:[...cfg.locks,...state.meta.locks],extra:cfg.extra?.[kind]||''})
 const prompt=plan.messages?sequence.map(m=>'['+m.role+']\n'+m.content).join('\n\n'):sequence[0].content
 return {sequence,prompt,cleaned:messages,after:input.reduce((n,x)=>n+x.text.length,0)}
}
function checkedTable(before,value,locks,manual=false){
 const record=x=>x&&typeof x==='object'&&!Array.isArray(x)
 function walk(node,depth){
  if(depth>12||!record(node))throw Error('请核对表格层级')
  for(const [key,v] of Object.entries(node)){
   if(!key.trim()||key!==key.trim()||/[>\r\n]/.test(key)||key in Object.prototype||key.startsWith('__'))throw Error('表格字段无效')
   if(!depth&&key==='词典')throw Error('词典为保留路径')
   if(!manual&&!depth&&!Object.hasOwn(before,key))throw Error('请保留原表分类')
   if(!depth||typeof v!=='string')walk(v,depth+1)
  }
 }
 walk(value,0)
 if(Object.keys(manual===2?{}:manual?Object.fromEntries(Object.entries(empty()).filter(([k])=>Object.hasOwn(before,k))):before).some(k=>!Object.hasOwn(value,k)))throw Error('请保留原表分类')
 migratePlots(value)
 for(const path of locks){
  const get=obj=>path.split('>').reduce((v,k)=>v&&Object.hasOwn(v,k)?v[k]:undefined,obj)
  if(JSON.stringify(get(before))!==JSON.stringify(get(value)))throw Error('禁止修改锁定字段 '+path)
 }
 return value
}
export function commit(db,job,text,cfg,edited){
 const {kind,start,end,revision}=job
 const parsed=parse(text,kind)
 const live=list(db)
 const previous=job.replace?snapshot(db,live,kind,start,end):null
 if(job.replace&&job.replace.id!==previous?.id)throw Error('原批次已改变，请重新试跑')
 const state=previous&&kind==='table'?historical(db,live,previous):live
 if(revision!==db.get('revision',0))throw Error('分支或进度已改变，未写入旧结果')
 if(job.redo)checkBatch(state,job)
 else if(!job.sandbox&&!previous&&state.until[kind]!==start-1)throw Error('任务进度已改变，未写入旧结果')
 let data,meta
 // Opaque graph keys are independent of floors, order and batch size.
 const known=new Set(state.rows.filter(r=>!r.parent&&r.floors.at(-1)<start).map(r=>r.id))
 const next=k=>k+randomBytes(10).toString('hex')
 if(kind==='table'){
  const locks=[...cfg.locks,...state.meta.locks]
  job.archived=[]
  const {m,rest}=applyLex(state.meta,parsed.items.flat(),locks,job.skipTerms)
  meta=m
  if(!parsed.items.flat().length)throw Error('无操作请返回 NOOP')
  data=edited===undefined?change(state.table,rest.length?rest:[['NOOP']],locks):checkedTable(state.table,edited,locks)
  if(edited===undefined&&Object.hasOwn(data,'词典'))throw Error('词典不能写入常驻表格')
  for(const [action,key] of rest)if(action==='ARCHIVE'&&key){
   const p=plotPath(key).split('>').map(x=>x.trim()),read=t=>p.reduce((o,k)=>o?.[k],t)
   if(read(state.table)!=null&&read(data)==null){job.archived.push(p);meta.archive.push({p,v:read(state.table),locks:[]})}
  }
  if(Object.keys(data).some(k=>!Object.hasOwn(state.table,k)))throw Error('禁止新增顶层分类，需在记忆库手动添加')
 }
 if(kind==='small'){
  data=[]
  // Keep sparse provenance separate from the continuous hiding interval.
  // Older plans may emit Floor. Ignore it even when present.
  const f=job.included??Array.from({length:end-start+1},(_,i)=>start+i)
  if(!f.length||f.some((n,i)=>!Number.isInteger(n)||n<start||n>end||i>0&&n<=f[i-1]))throw Error('批次来源无效，请重新执行')
  for(const {details,...r} of parsed.items){
   const id=next('E')
   if(r.related.some(([target])=>!known.has(target)))throw Error('引用不存在的事件')
   data.push({...r,id,floors:f,batchSource:true})
   for(const d of details)data.push({...d,id:next('D'),parent:id,floors:f,batchSource:true})
  }
 }
 if(job.sandbox){
  job.staged={...(meta?{archived:job.archived,locks:[...cfg.locks,...meta.locks],terms:meta.terms,previousTerms:state.meta.terms,pending:meta.pending}:{}),before:kind==='table'?state.table:null,after:data,replace:previous,writable:!!previous||state.until[kind]===start-1}
  job.status='staged';job.output=text;job.error=''
  saveLog(db,job)
  return
 }
 if(job.redo){
  // Generation only stages a preview. No live batch changes until approval.
  job.review=reviewData(state,job,data)
  job.status='review';job.output=text;job.error=''
  saveLog(db,job)
  return
 }
 if(!data)throw Error('未知任务')
 db.tx(()=>{
  let removed
  if(previous){
   if(kind!=='table')throw Error('请先核对重做的小总结')
   const where="id>=? AND kind IN ('table','manual','skip_table')"
   removed=db.prepare('SELECT * FROM batches WHERE '+where).all(previous.id)
   db.prepare('DELETE FROM batches WHERE '+where).run(previous.id)
  }
  const added=db.prepare('INSERT INTO batches(kind,lo,hi,payload) VALUES(?,?,?,?)').run(kind,start,end,JSON.stringify(meta?encodeBatch(data,meta):data)).lastInsertRowid
  if(previous){
   db.put('progressBackup',{removed,added})
   db.put('adjustment',{kind,revision:revision+1,until:{...live.until,table:end}})
   db.put('record',null);db.put('revision',revision+1)
  }
  job.status='done';job.output=text;job.error=''
  saveLog(db,job)
 })
}
// A redo is pinned to an actual stored batch, never to the current cycle size.
function checkBatch(state,job){
 const found=state.batches.find(b=>b.start===job.start&&b.end===job.end)
 if(job.kind!=='small'||!found||state.until.small!==job.smallUntil)
  throw Error('小总结批次或进度已变化，请重新选择')
 return found
}
function reviewData(state,job,after){
 const batch=checkBatch(state,job)
 const ids=new Set(batch.events)
 const before=state.rows.filter(r=>ids.has(r.parent||r.id))
 const targets=new Map()
 for(const row of state.rows){
  if(ids.has(row.id))continue
  for(const [dest,why] of row.related||[]){
   if(!ids.has(dest))continue
   if(!targets.has(dest))targets.set(dest,[])
   targets.get(dest).push({id:row.id,why,content:row.content})
  }
 }
 // Only an unchanged, unambiguous event can inherit its identifier automatically.
 for(const old of before.filter(r=>!r.parent)){
  const same=r=>!r.parent&&r.content===old.content&&String(r.floors)===String(old.floors)
  const matches=after.filter(same)
  if(matches.length!==1||before.filter(same).length!==1)continue
  const event=matches[0]
  for(const r of after)if(r.parent===event.id)r.parent=old.id
  event.id=old.id
  targets.delete(old.id)
 }
 return {before,after,targets:Object.fromEntries(targets)}
}
function redoInfo(db,state,revision){
 const meta=db.get('lastRedo')
 return meta?.revision===revision&&meta.smallUntil===state.until.small?meta:null
}
function finishRedo(db,b,state,revision){
 const job=db.prepare('SELECT 1 FROM logs WHERE id=?').get(b.id)?oneLog(db,b.id):null
 if(b.action==='discardRedo'){
  if(job?.status!=='review')throw Error('找不到待确认的重做')
  job.status='discarded';delete job.review
  saveLog(db,job)
  return {ok:true}
 }
 if(b.revision!==revision)throw Error('记忆已变化，请重新打开')
 if(current(db).some(j=>j.status==='running'||(j.status==='browser'&&Date.now()-j.at<1200000)))throw Error('请等待当前任务完成')
 const write=db.prepare("UPDATE batches SET payload=? WHERE id=? AND kind='small'")
 function put(payload,id){
  if(write.run(payload,id).changes!==1)throw Error('未找到原批次')
 }
 function refresh(){
  db.put('revision',revision+1)
  db.put('record',null)
 }
 if(b.action==='undoRedo'){
  const meta=redoInfo(db,state,revision)
  if(!meta||meta.id!==b.id)throw Error('小总结已变化，无法撤销')
  db.tx(()=>{
   for(const row of db.get('redoBackup'))put(row.payload,row.id)
   db.put('lastRedo',null);db.put('redoBackup',null)
   if(job){job.status='undone';saveLog(db,job)}
   refresh()
  })
  return {ok:true}
 }
 if(job?.status!=='review'||job.revision!==revision)throw Error('预览已过期，请重新生成')
 checkBatch(state,job)
 const {after,targets}=job.review
 const ids=new Set(after.filter(r=>!r.parent).map(r=>r.id))
 const mapping=new Map()
 for(const id of Object.keys(targets)){
  const to=b.links?.[id]
  if(to!==null&&!ids.has(to))throw Error('请为每条旧引用选择新事件或解除关联')
  mapping.set(id,to)
 }
 db.tx(()=>{
  const backups=[]
  for(const row of db.prepare("SELECT id,payload,lo,hi FROM batches WHERE kind='small' AND lo>=? ORDER BY lo").all(job.start)){
   let data
   if(row.lo===job.start&&row.hi===job.end)data=after
   else{
    if(!mapping.size)continue
    data=JSON.parse(row.payload)
    let changed=false
    for(const event of data){
     if(!event.related?.some(([id])=>mapping.has(id)))continue
     changed=true
     event.related=event.related.flatMap(([id,why])=>{
      const to=mapping.has(id)?mapping.get(id):id
      return to?[[to,why]]:[]
     })
    }
    if(!changed)continue
   }
   backups.push(row)
   put(JSON.stringify(data),row.id)
  }
  if(!backups.some(r=>r.lo===job.start&&r.hi===job.end))throw Error('原批次已不存在')
  db.put('redoBackup',backups)
  db.put('lastRedo',{id:job.id,revision:revision+1,smallUntil:job.smallUntil,start:job.start,end:job.end})
  refresh()
  job.status='done';job.links=Object.fromEntries(mapping);delete job.review
  saveLog(db,job)
 })
 return {ok:true}
}

function oneLog(db,id){
 const entry=db.prepare('SELECT entry FROM logs WHERE id=?').get(id)
 if(!entry)throw Error('找不到这次任务')
 const job=JSON.parse(entry.entry)
 if(job.status==='running'||job.status==='browser'&&Date.now()-job.at>1200000)job.status='interrupted'
 return job
}
function saveLog(db,job){
 if(job.status==='done')job.stage='已完成'
 if(['staged','review'].includes(job.status))job.stage='待确认'
 db.prepare('INSERT OR REPLACE INTO logs VALUES(?,?,?)').run(job.id,job.at,JSON.stringify(job))
 db.exec('DELETE FROM logs WHERE id NOT IN (SELECT id FROM logs ORDER BY at DESC LIMIT 25)')
}
function current(db){
 return db.prepare("SELECT id,at,entry ->> '$.kind' AS kind,entry ->> '$.redo' AS redo,entry ->> '$.sandbox' AS sandbox,entry ->> '$.start' AS start,entry ->> '$.end' AS end,entry ->> '$.status' AS status,entry ->> '$.error' AS error,entry ->> '$.model' AS model,entry ->> '$.ms' AS ms FROM logs ORDER BY at DESC LIMIT 25").all().map(j=>({...j,status:j.status==='running'||j.status==='browser'&&Date.now()-j.at>1200000?'interrupted':j.status}))
}
const ns=c=>hash([c.url,c.model,c.dimensions,c.queryPrefix,c.docPrefix])
const vk=(c,r)=>hash([ns(c),vectorText(r)])
function vectorCache(db,c,rows){
 const read=db.prepare('SELECT v FROM vectors WHERE k=?'),vectors={}
 for(const r of rows){
  const b=read.get(vk(c,r))?.v
  if(!b||!b.byteLength||b.byteLength%8)continue
  const f=b.byteOffset%4===0?new Float32Array(b.buffer,b.byteOffset,b.byteLength/4):new Float32Array(b.slice().buffer)
  vectors[r.id]=[f.subarray(0,f.length/2),f.subarray(f.length/2)]
 }
 return vectors
}
const retries=new Map(),runningKeys=new Map()
const documents=(c,r)=>vectorText(r).map(text=>(c.docPrefix||'')+text)
function vectorInfo(db,path,c,rows){
 if(c?.kind!=='embed')return {bound:false}
 const current=runningKeys.get(path),failed=db.get('vectorFailures',{})
 const present=new Set(db.prepare('SELECT k,length(v) bytes FROM vectors').all().filter(x=>x.bytes>0&&x.bytes%8===0&&(!c.dimensions||x.bytes===8*c.dimensions)).map(x=>x.k))
 const status={}
 for(const r of rows){
  const key=vk(c,r)
  status[r.id]=present.has(key)?{state:'ready'}:current?.has(key)?{state:'running'}:failed[key]?{state:'failed',error:failed[key]}:{state:'pending'}
 }
 return {bound:true,model:c.model,prefix:c.docPrefix||'',busy:locks.has(path),scheduled:retries.has(path),status}
}
// An ordinary update fills new keys. Manual retries select only current failures.
async function build(path,c,mode='pending',attempt=0){
 if(!c||c.kind!=='embed')return
 clearTimeout(retries.get(path));retries.delete(path)
 if(locks.has(path)){queued.set(path,c);return}
 locks.add(path)
 const db=schema(database(path))
 try{
  const entries=new Map(list(db).rows.map(r=>[vk(c,r),r]))
  const present=new Set(),failures=db.get('vectorFailures',{})
  const drop=db.prepare('DELETE FROM vectors WHERE k=?')
  let dim=c.dimensions
  db.tx(()=>{
   for(const {k,bytes} of db.prepare('SELECT k,length(v) bytes FROM vectors').all()){
    if(entries.has(k)&&bytes>0&&bytes%8===0&&(!dim||dim===bytes/8)){present.add(k);dim=bytes/8}
    else drop.run(k)
   }
   for(const k of Object.keys(failures))if(!entries.has(k)||present.has(k))delete failures[k]
   db.put('vectorFailures',failures)
  })
  const keys=[...entries.keys()].filter(k=>!present.has(k)&&(mode==='all'||(mode==='pending'?!failures[k]:failures[k]&&mode.has(k))))
  const active=new Set(keys),again=new Set()
  runningKeys.set(path,active)
  const revision=db.get('revision',0)
  const stale=()=>revision!==db.get('revision',0)||queued.has(path)&&ns(queued.get(path))!==ns(c)
  const insert=db.prepare('INSERT OR REPLACE INTO vectors VALUES(?,?)')
  while(keys.length){
   const batch=keys.splice(0,Math.min(32,Math.max(1,c.batch||8)))
   db.put('indexStatus','向量化中 · '+present.size+' / '+entries.size)
   let V
   try{
    V=await embed({...c,signal:AbortSignal.timeout(120000)},batch.flatMap(k=>documents(c,entries.get(k))),true)
    const sizes=new Set(V.filter(Boolean).map(v=>v.length))
    if(!dim&&sizes.size>1)throw Error('模型返回维度不一致，请核对预设')
   }catch(e){
    if(stale())return
    for(const key of batch){
     failures[key]=e.message.slice(0,200)
     active.delete(key)
     if(e.retry||e.name==='TimeoutError'||e.name==='TypeError')again.add(key)
    }
    db.put('vectorFailures',failures)
    continue
   }
   if(stale()){db.put('indexStatus','内容已变更，待补齐向量');return}
   db.tx(()=>{
    batch.forEach((k,i)=>{
     const a=V[2*i],b=V[2*i+1]
     if(!a||!b||a.length!==b.length||dim&&a.length!==dim){
      failures[k]='缺少标签或正文向量，或返回维度不匹配'
      active.delete(k)
      return
     }
     dim=a.length
     insert.run(k,new Float32Array([...a,...b]))
     delete failures[k];present.add(k);active.delete(k)
    })
    db.put('vectorFailures',failures)
   })
  }
  const n=Object.keys(failures).length
  db.put('indexStatus',n?'向量化失败 '+n+' 条 · 可在记忆库重试':present.size===entries.size?'向量已就绪':'向量待补齐')
  if(again.size&&attempt<2&&!queued.has(path)){
   clearTimeout(retries.get(path))
   const timer=setTimeout(()=>{
    retries.delete(path)
    if(existsSync(path)&&!locks.has(path))void build(path,c,again,attempt+1)
   },[6000,30000][attempt])
   timer.unref();retries.set(path,timer)
  }
 }catch(e){db.put('indexStatus','向量未完成 · '+e.message)}
 finally{
  runningKeys.delete(path);db.close();locks.delete(path)
  if(queued.has(path)){const next=queued.get(path);queued.delete(path);void build(path,next)}
 }
}
function progress(job,text){
 job.output=text
 if(text&&job.first==null)job.first=Date.now()-job.at
 const end=Math.max(text.lastIndexOf('</Thing>'),text.lastIndexOf('</Operations>'))
 if(end>=0&&end!==job.previewEnd){
  job.previewEnd=end
  try{job.preview=parse(text.slice(0,text.lastIndexOf('>')+1),job.kind,true)}catch{}
 }
}
function health(db,state,cfg,rules,hidden,em){
 const notes=[]
 const add=(title,detail,level='提醒',view='library')=>notes.push({title,detail,level,view})
 const rows=state.rows,events=rows.filter(r=>!r.parent),ids=new Set(events.map(r=>r.id))
 const seen=new Map(),covered=new Set()
 for(const [lo,hi] of state.covered)for(let i=lo;i<=hi;i++)covered.add(i)
 let orphan=0,dup=0,refs=0,incomplete=0,bad=0
 for(const r of rows){
  if(r.parent&&!ids.has(r.parent))orphan++
  if(!r.content?.trim()||!r.tags?.length)incomplete++
  if(r.floors?.some(x=>!Number.isInteger(x)||x<state.first||x>state.until.small))bad++
  if(r.related?.some(([id])=>!ids.has(id)))refs++
  if(!r.parent){
   const text=r.content?.replace(/[\p{P}\s]/gu,'')
   if(text&&seen.has(text))dup++
   if(text)seen.set(text,r.id)
  }
 }
 const sources=db.get('sources',''),miss=[],extra=[],policy=sourcePolicies(rules).small
 const last=db.get('hashes',[]).length+state.first-1
 for(let i=state.first;i<=Math.min(last,state.until.small);i++){
  if(!covered.has(i)&&(!sources||policy[types[sources[i]]]))miss.push(i)
 }
 for(const i of hidden||[])if(i>state.until.small||i<state.first)extra.push(i)
 const summary=arr=>arr.length+' 楼 · '+arr.slice(0,10).map(n=>'#'+n).join('、')+(arr.length>10?'…':'')
 if(miss.length)add('总结覆盖有空缺',summary(miss)+'，可能是主动跳过或来源设置曾改变','提醒','overview')
 if(bad||tasks.some(k=>state.until[k]>last))add('进度与实际楼层不一致','请核对任务进度','异常','overview')
 if(extra.length)add('拾忆隐藏范围超出进度',summary(extra),'异常','overview')
 if(orphan||incomplete)add('记忆不完整','孤立细节 '+orphan+' 条，正文或标签缺失 '+incomplete+' 条','异常')
 if(refs)add('关联已失效',refs+' 条引用的事件不存在','异常')
 if(dup)add('疑似重复事件',dup+' 条正文相同（忽略空白和标点），请人工复核')
 if(!Object.values(state.table).some(v=>v&&Object.keys(v).length))add('记忆表格为空','还没有写入有效状态','提醒','jobs')
 if(em){
  const cache=vectorCache(db,em,rows)
  let dims=em.dimensions,missing=0,invalid=0
  for(const r of rows){
   const v=cache[r.id]
   if(!v){missing++;continue}
   dims??=v[0].length
   if(v.some(a=>!a.length||a.length!==dims||!a.every(Number.isFinite)))invalid++
  }
  if(missing||invalid)add('向量索引','缺失 '+missing+' 条，维度或数据异常 '+invalid+' 条',invalid?'异常':'提醒','overview')
 }
 for(const k of [...tasks,'embedding']){
  const p=cfg.profiles.find(p=>p.id===cfg.assign[k])
  if(!p||!p.model||p.kind!=='st'&&!cfg.sites.some(s=>s.id===p.siteId&&s.url))add(({small:'小总结',table:'填表',embedding:'向量化'})[k]+' 未就绪','检查站点、模型预设与任务绑定','提醒','settings')
 }
 try{validateRules(rules.global);validateRules(rules.local);presetConfig(rules);resolveRules(rules)}
 catch(e){add('检查正则',e.message,'异常','rules')}
 return {notes,events:events.length,details:rows.length-events.length,covered:covered.size}
}

function checkOptions(opts){
 if(!opts||typeof opts!=='object'||Array.isArray(opts))throw Error('请填写评分配置对象')
 if(opts.limit!=null&&(!Number.isInteger(opts.limit)||opts.limit>100)||opts.sim>1)throw Error('请检查评分范围与切片上限')
 for(const [k,max] of [['tokenLimit',1000000],['peopleLimit',25]])if(opts[k]!==undefined&&(!Number.isInteger(opts[k])||opts[k]<0||opts[k]>max))throw Error(k+' 需为 0–'+max+' 的整数')
 if(opts.weights&&(typeof opts.weights!=='object'||Array.isArray(opts.weights)))throw Error('评分权重需要对象')
 if(opts.weights&&Object.keys(opts.weights).some(k=>!['E','D'].includes(k)))throw Error('仅支持事件和细节两组权重')
 if(opts.floor!=null&&(!Number.isInteger(opts.floor)||opts.floor<0||opts.floor>25))throw Error('保底需为 0–25 的整数')
 for(const k of ['dual','graph','prf','common'])if(opts[k]!=null&&typeof opts[k]!=='boolean')throw Error('请检查召回开关')
 for(const w of Object.values(opts.weights||{})){
  if(!Array.isArray(w)||w.length!==4||w.some(x=>!Number.isFinite(x)||x<0)||!w.some(x=>x>0))throw Error('每组权重需填 4 个非负数，不能全为零')
 }
 for(const k of ['limit','min','detail','sim']){
  if(opts[k]!=null&&(!Number.isFinite(opts[k])||opts[k]<0))throw Error(k+' 需要非负数')
 }
}
export async function rpc(root,b,admin){
 mkdirSync(root,{recursive:true,mode:0o700})
 const g=database(join(root,'global.sqlite'))
 let db
 try{
  const raw=siteConfig(globalConfig(g),root),action=b.action==='syncNative'?'sync':b.action
  const scopes=userScope(g,b.scope,b.chat)
  const cfg=withPrefs(raw,scopes)
  if(action==='common')return {dictionary,enabled:cfg.options.common!==false,items:lookup(b.term)}
  if(action==='savePrefs'){
   const i=b.level==='card'?0:1,id=i?b.chat:b.scope
   if(!id)throw Error('请打开聊天')
   const prefs=validatePrefs(b.prefs,raw,readPlans(g))
   g.put('prefs'+i+':'+hash(id),prefs)
   return {ok:true}
  }
  if(action==='models'){
   if(!admin)throw Error('仅管理员可管理外部站点')
   const site=siteInput(raw,b.site,root)
   const catalog=new Map()
   const models=await listModels({...savedSite({sites:[site]},{siteId:site.id,kind:site.kind},root),key:open(root,site.box)},catalog)
   g.tx(()=>{for(const [model,n] of catalog)g.put(limitKey({...site,siteId:site.id,model}),n)})
   const existing=raw.sites.find(s=>s.id===site.id)
   if(existing&&!b.site.key&&!b.site.headers&&existing.url===site.url&&existing.kind===site.kind){
    const fresh=siteConfig(globalConfig(g),root),target=fresh.sites.find(s=>s.id===site.id)
    if(target&&target.url===site.url&&target.kind===site.kind&&target.headerBox===site.headerBox&&target.box===site.box){target.models=models;g.put('config',fresh)}
   }
   return {models}
  }
  if(action==='promptPlans'){
   const plans=readPlans(g)
   return {...plans,multiMessage:true,builtins:structuredClone(builtins),version:hash(plans)}
  }
  if(action==='savePromptPlans'){
   const plans=validatePlans(b)
   for(const row of g.prepare("SELECT v FROM kv WHERE k LIKE 'prefs_:%'").iterate()){
    for(const [task,id] of Object.entries(JSON.parse(row.v).plans||{}))getPlan({...plans,active:{[task]:id}},task)
   }
   g.tx(()=>{
    if(hash(readPlans(g))!==b.version)throw Error('方案已在别处修改，请重新打开')
    g.put('promptPlans',plans)
   })
   return {version:hash(plans)}
  }
  const scope=typeof b.scope==='string'?b.scope:''
  const scopedKey='rules:'+hash(scope)
  const cleanStages=rules=>rules.map(r=>({...r,stages:r.stages.filter(k=>k!=='large')})).filter(r=>r.stages.length)
  const readRules=()=>({
   global:cleanStages(g.get('rules',[])),local:scope?cleanStages(g.get(scopedKey,[])):[],
   presets:g.get('presets',[]).map(p=>({...p,rules:cleanStages(p.rules)})),bindings:activeFields(g.get('bindings',{})),
   localBindings:scope?activeFields(g.get('bindings:'+hash(scope),{})):{},
  })
  const groups=readRules(),rulesVersion=hash(groups)
  const runnable=action==='start'||action==='preview'
  const jobRules=runnable&&b.ruleId&&tasks.includes(b.kind)?{...groups,localBindings:{...groups.localBindings,[b.kind]:b.ruleId}}:groups
  const rows=action==='health'?[]:resolveRules(jobRules),policies=sourcePolicies(jobRules)
  const queryOpts=queryOptions(groups)
  if(action==='rules')return {supportsOpening:true,...groups,rulesVersion,supportsSummary:true}
  if(action==='saveRules'){
   if(b.rulesVersion!==rulesVersion)throw Error('规则在别处修改过，请重新打开')
   const global=validateRules(b.global),local=validateRules(b.local)
   const opts=presetConfig({...groups,...b})
   if(!scope&&(local.length||Object.keys(opts.localBindings).length))throw Error('请先选择角色卡或群聊')
   const removed=groups.presets.filter(p=>!opts.presets.some(x=>x.id===p.id))
   if(removed.length){
    for(const row of g.prepare("SELECT k,v FROM kv WHERE k LIKE 'bindings:%'").iterate()){
     if(row.k==='bindings:'+hash(scope))continue
     if(removed.some(p=>Object.values(activeFields(JSON.parse(row.v))).includes(p.id)))throw Error('其他角色卡或群聊仍在使用该预设，请先解除分配')
    }
   }
   g.tx(()=>{
    g.put('rules',global);g.put('presets',opts.presets);g.put('bindings',opts.bindings)
    if(scope){g.put(scopedKey,local);g.put('bindings:'+hash(scope),opts.localBindings)}
   })
   return {rulesVersion:hash(readRules())}
  }
  if(action==='testRules'){
   const config={global:validateRules(b.global),local:validateRules(b.local),...presetConfig(b)}
   const draft=resolveRules(config)
   if(!['user','ai'].includes(b.speaker)||typeof b.text!=='string'||b.text.length>200000)throw Error('请检查测试来源或缩短样本')
   if(sourcePolicies(config)[b.stage]?.[b.speaker]===false)return {excluded:true,text:'',steps:[]}
   const speaker=b.stage==='output'?undefined:b.speaker
   if(b.stage==='query'&&!b.edited){
    const opts=queryOptions(config)
    if(!opts[speaker+'Count'])return {excluded:true,text:'',steps:[]}
    return (await prepareQuery(draft,opts,[{speaker,text:b.text}]))[0]
   }
   return (await transform(draft,b.stage,[{speaker,text:b.text}]))[0]
  }
  if(action==='cleanQuery'){
   if(b.rulesVersion&&b.rulesVersion!==rulesVersion)throw Error('正则已改变，请重试')
   const left={user:queryOpts.userCount,ai:queryOpts.aiCount},items=[]
   for(let i=b.messages.length-1;i>=0;i--){
    const m=b.messages[i],source=m.source||m.speaker,speaker=source==='user'?'user':'ai'
    if(policies.query[source]!==true||!left[speaker]||!m.text.trim())continue
    left[speaker]--
    items.unshift({...m,speaker})
   }
   const cleaned=await prepareQuery(rows,queryOpts,items)
   return {messages:items.map((m,i)=>({...m,text:cleaned[i].text}))}
  }
  if(action==='recall'&&((b.rulesVersion&&b.rulesVersion!==rulesVersion)||(!b.rulesVersion&&applicable(rows,'query').length)))throw Error('正则规则已变化，请重新生成')
  if(action==='demo'){
   const rows=[
    {id:'E1',content:'小林用手帕替同伴包扎伤口。',tags:[['人物','小林','主要'],['地点','车站'],['时间','傍晚']],floors:[1,2]},
    {id:'D1',content:'手帕一角绣着银白莲花。',tags:[['物品','银白莲花']],parent:'E1',floors:[1,2]},
    {id:'D2',content:'站外停着一辆末班车。',tags:[['物品','末班车']],parent:'E1',floors:[1,2]},
    {id:'E2',content:'次日渡船停航。',tags:[['天气','大雾']],floors:[3]}
   ]
   return recall({rows,query:String(b.query||'银白莲花').slice(0,500),opts:{}})
  }
  if(action==='config')return {ver,admin,capabilities:['v16','v15','v14','sites','nativeHide','batch','preview','health','scopes','manualRecall','nativeGeneration'],config:publicConfig(raw),scopes}
  if(action==='saveSchedule'){
   const {kind}=b
   if(kind&&!tasks.includes(kind))throw Error('无效任务')
   const next={...raw}
   for(const field of ['period','delay'])next[field]=kind?{...raw[field],[kind]:b[field]?.[kind]}:b[field]
   validateSchedule(next)
   g.put('config',currentConfig(next))
   return {ok:true}
  }
  if(action==='save'){
   if(!b.section&&!b.config?.sites&&raw.sites.length&&raw.profiles.some(p=>p.siteId))throw Error('请更新前端并刷新后再编辑站点')
   const next=b.section?publicConfig(raw):b.config
   if(b.section){
    for(const p of next.profiles)delete p.url
    if(['sites','profiles'].includes(b.section)){
     const item=b.item
     if(!item?.id)throw Error('缺少编号')
     const list=next[b.section],idx=list.findIndex(x=>x.id===item.id)
     if(b.remove){
      if(idx>=0)list.splice(idx,1)
     }else{
      if(b.section==='profiles'){
       if(!item.name?.trim()||!item.model?.trim())throw Error('请填写模型与预设名称')
       if(item.kind!=='st'&&!raw.sites.some(x=>x.id===item.siteId))throw Error('请先保存关联站点')
       delete item.url
      }
      if(idx>=0)list[idx]=item
      else list.unshift(item)
     }
    }else if(b.module){
     const [section,level,k]=String(b.module).split(':')
     if(section!==b.section)throw Error('设置分组不匹配')
     if(section==='more'&&['dict','options','locks'].includes(level)){
      next[level]=b.config[level]
      delete b.prefs
     }else if(section==='bind'&&['global','card','chat'].includes(level)&&[...tasks,'embedding'].includes(k)){
      const i=['card','chat'].indexOf(level)
      const dest=i<0?next:structuredClone(scopes[i])
      const src=i<0?b.config:b.prefs?.[i]
      if(!src||i>=0&&(!b.chat||!b.scope))throw Error('请选择有效范围')
      for(const field of i<0?['assign','extra','overrides']:['assign','period','delay','plans']){
       dest[field]??={}
       if(Object.hasOwn(src[field]||{},k))dest[field][k]=src[field][k]
       else delete dest[field][k]
      }
      delete b.prefs
      if(i>=0){
       for(const name of Object.keys(dest.assign))if(dest.assign[name]===null)dest.assign[name]='off'
       b.prefs={[i]:dest}
      }
     }else throw Error('未知设置分组')
    }else if(b.section==='bind')Object.assign(next,{assign:b.config.assign,extra:b.config.extra,overrides:b.config.overrides})
    else if(b.section==='more')Object.assign(next,{options:b.config.options,locks:b.config.locks,dict:b.config.dict})
    else throw Error('设置分组不存在')
   }
   if(!Array.isArray(next.profiles)||!Array.isArray(next.locks))throw Error('配置格式错误')
   if(new Set(next.profiles.map(p=>p.id)).size!==next.profiles.length)throw Error('连接编号重复')
   const supplied=next.sites||[]
   siteSave(raw,next,root,admin)
   for(const site of next.sites){
    const input=supplied.find(x=>x.id===site.id)
    if(Array.isArray(input?.models))site.models=input.models.filter(v=>typeof v==='string'&&v.length<=512).slice(0,10000)
    if(Array.isArray(input?.favorites))site.favorites=input.favorites.filter(v=>typeof v==='string'&&v.length<=512)
    if(!site.url&&b.siteMode&&(!b.section||b.section==='sites'&&b.item.id===site.id))throw Error('请填写 API 根地址')
   }
   const updates=new Map()
   if(b.prefs&&b.scope&&b.chat){
    for(const [i,id] of [b.scope,b.chat].entries())if(!b.module||b.prefs[i])updates.set('prefs'+i+':'+hash(id),validatePrefs(b.prefs[i],next,readPlans(g)))
   }
   for(const row of g.prepare("SELECT k,v FROM kv WHERE k LIKE 'prefs_:%'").iterate()){
    if(updates.has(row.k))continue
    for(const [k,id] of Object.entries(JSON.parse(row.v).assign||{}))if(id&&!next.profiles.some(p=>p.id===id&&(p.kind==='embed')===(k==='embedding')))throw Error('角色或聊天仍绑定该预设，请先解除绑定')
   }
   next.period??=raw.period
   next.delay??=raw.delay
   currentConfig(next)
   for(const p of [...next.profiles,...Object.values(next.overrides)])validateParams(p)
   validateSchedule(next)
   for(const [task,id] of Object.entries(next.assign)){
    if(!id)continue
    const entry=next.profiles.find(p=>p.id===id)
    if(!entry||(task==='embedding')!==(entry.kind==='embed'))throw Error('请检查模型与任务绑定')
   }
   checkOptions(next.options)
   g.tx(()=>{
    g.put('config',next)
    for(const [key,val] of updates)g.put(key,val)
   })
   return b.section?{config:publicConfig(next),scopes:userScope(g,b.scope,b.chat)}:{ok:true}
  }
  if(action==='test'){
   if(!admin)throw Error('仅管理员可测试远程接口')
   const p=cfg.profiles.find(x=>x.id===b.profile)
   if(!p||p.kind==='st')throw Error('请在酒馆测试原生连接')
   const ref=savedSite(raw,p,root)
   const c={...ref,key:open(root,ref.box),max:256,retries:0}
   if(c.kind==='embed')return {text:'成功，向量维度 '+(await embed(c,['test']))[0].length}
   return {native:nativeTask(root,c,testMessages(getPlan(readPlans(g),'test')),randomUUID())}
  }
  if(typeof b.chat!=='string'||!b.chat)throw Error('请先打开聊天')
  const path=join(root,hash(b.chat)+'.sqlite')
  db=schema(database(path))
  if(action==='sync'){
   if(b.action==='syncNative'&&!b.native)throw Error('缺少原楼号信息')
   if(!Array.isArray(b.hashes)||b.hashes.some(x=>typeof x!=='string'))throw Error('无效消息列表')
   if(db.get('nativeFloors',false)&&!b.native)throw Error('请更新拾忆前端后刷新页面')
   if(b.native)validateNative(b)
   db.tx(()=>{
    if(!db.get('initialized')){
     const parent=b.parent&&g.get('name:'+hash(b.parent))
     if(parent&&parent!==hash(b.chat))fork(db,join(root,parent+'.sqlite'),b)
     db.put('initialized',true)
    }
    if(b.native){
     if(!db.get('nativeFloors',false))upgradeFloors(db,b)
     if(db.get('sources','')!==b.sources)db.put('sources',b.sources)
    }
    reconcile(db,b.hashes)
   })
   if(b.alias){
    const key='name:'+hash(b.alias),value=hash(b.chat)
    if(g.get(key)!==value)g.put(key,value)
   }
  }
  const revision=db.get('revision',0)
  if(b.revision!=null&&revision!==b.revision)throw Error('聊天已变化，请刷新面板')
  if(action==='archive')return db.get('archive',null)
  if(action==='indexProgress')return {index:db.get('indexStatus','未配置或待构建'),busy:locks.has(path)}
  if(action==='logs')return b.id?[oneLog(db,b.id)].map(({id,status,error,stage})=>({id,status,error,stage})):current(db)
  if(action==='interruptJob'){
   const j=oneLog(db,b.id)
   if(j.status==='browser'){
    releaseTask(root,j.id)
    j.status='interrupted';j.stage='已中断';j.error='酒馆页面已刷新，保留已收到的正文，未自动重发。'
    saveLog(db,j)
   }
   return {ok:true}
  }
  if(action==='clearLogs'){
   db.exec("DELETE FROM logs WHERE json_extract(entry,'$.status') NOT IN ('running','browser')")
   return {ok:true}
  }
  if(action==='log'){
   const j=oneLog(db,b.id)
   if(b.brief&&j.status==='browser')return {id:j.id,at:j.at,kind:j.kind,stage:j.stage,first:j.first,chars:j.output.length,status:j.status,attempt:j.attempt,output:j.output.slice(-1200)}
   return j
  }
  if(action==='retryJob'||action==='limitRetry'){
   const old=oneLog(db,b.id)
   const clamp=action==='limitRetry'
   if(clamp?old.status!=='browser'||old.clamped:!['failed','interrupted'].includes(old.status))throw Error('当前任务不能重试')
   const retryState=list(db)
   if(!old.sequence||old.revision!==revision||old.baseHash!==hash([retryState.until,retryState.table,db.get('hashes')]))throw Error('聊天或进度已变化，请重新预览')
   if(current(db).some(j=>j.id!==old.id&&j.kind===old.kind&&j.status==='browser'&&Date.now()-j.at<1200000))throw Error('同类任务正在运行')
   const k=old.kind,profileId=b.profileId||old.connection
   const c=profile({...cfg,assign:{...cfg.assign,[k]:profileId},overrides:{}},k,root)
   if(!c||c.kind==='embed'||(!admin&&c.kind!=='st'))throw Error('原连接不可用，请重新选择')
   if(!b.profileId){
    if(hash([c.siteId,c.url,c.kind,c.body])!==old.routeHash)throw Error('站点或自定义参数已变化，请重新选择预设')
    for(const key of Object.keys(safeParams(c)))delete c[key]
    Object.assign(c,old.params,{max:old.params.requested})
   }
   if(!clamp)for(const name of ['max','temperature','thinking','topP','topK','stream','retries'])if(b.params?.[name]!=null)c[name]=b.params[name]
   validateParams(c)
   if(clamp){
    if(!Number.isSafeInteger(b.max)||b.max<1||b.max>=old.params.max)throw Error('模型未明确给出更小的输出上限')
    g.put(limitKey(c),b.max)
   }
   limits(c,g.get(limitKey(c)))
   const job={...old,status:'browser',stage:'等待响应',params:safeParams(c),routeHash:hash([c.siteId,c.url,c.kind,c.body]),model:c.model,connection:profileId,clamped:clamp}
   if(!clamp){
    Object.assign(job,{id:randomUUID(),at:Date.now(),previous:old.id,output:'',preview:[],error:''})
    for(const name of ['first','ms','attempt','http','reason','usage','originalOutput','previewEnd'])delete job[name]
   }
   releaseTask(root,old.id)
   const route=transport(root,c,old.sequence,job.id)
   saveLog(db,job)
   return {id:job.id,messages:job.sequence,prompt:job.prompt,...route}
  }
  if(action==='repair'||action==='progress'||action==='fail'){
   const log=oneLog(db,b.id)
   if(b.fromProvider&&log.status!=='browser')throw Error('任务已结束')
   if(action==='repair'&&!b.fromProvider&&log.status!=='browser'&&log.baseHash){
    const latest=list(db)
    if(log.baseHash!==hash([latest.until,latest.table,db.get('hashes')]))throw Error('记忆或进度有变化，请重新试跑')
   }
   report(log,b)
   if(action==='progress'||action==='fail'){
    if(log.status!=='browser')throw Error('任务已结束')
    if(action==='fail'){releaseTask(root,b.id);log.status='failed';log.error=cleanError(b.error);log.stage='失败';if(typeof b.text==='string')log.output=b.text}
    else progress(log,String(b.text))
    saveLog(db,log);return {ok:true}
   }
   if(!tasks.includes(log.kind)||!['failed','browser','interrupted'].includes(log.status))throw Error('不可重复提交')
   try{
    releaseTask(root,b.id)
    log.stage='解析校验'
    log.output=String(b.text)
    if(log.status==='browser'&&b.fromProvider)log.output=await cleanOutput(log,log.output)
    commit(db,log,log.output,cfg)
   }
   catch(e){
    log.stage='解析或校验失败';log.error=cleanError(e.message);log.status='failed'
    saveLog(db,log);throw e
   }
   if(admin&&log.kind==='small'&&!log.redo&&!log.sandbox)void build(path,profile(cfg,'embedding',root))
   return {ok:true}
  }
  const state=list(db,action==='data'||action==='restoreTable'),len=db.get('hashes',[]).length+state.first-1
  // The live table and past events have independent lifecycles. Do not
  // build a query, persist empty scores, or resurrect a stale manual trial.
  const hasMemory=state.rows.length>0
  const tableOnly=()=>Object.values(state.table).some(v=>v&&Object.keys(v).length)?yaml(state.table):''
  if(!hasMemory){
   manualCache.delete(path)
   if(action==='record')return null
   if(['recall','manualRecall','trial'].includes(action))return {
    noMemory:true,yaml:'',table:tableOnly(),until:state.until,covered:state.covered,
    vector:false,dual:false,count:0,events:0,details:0,chosen:[],standalone:[],skipped:[],channels:[]
   }
  }
  state.manual=[db.get('localDict',''),cfg.dict,...state.dictionary].join('\n')
  if(action==='health')return health(db,state,cfg,groups,b.owned,admin?profile(cfg,'embedding',root):null)
  if(['previewProgress','setProgress','undoProgress'].includes(action)){
   const kind=action==='undoProgress'?db.get('adjustment')?.kind:b.kind
   const r=changeProgress(db,b,state,len,revision)
   if(admin&&kind==='small'&&action!=='previewProgress')void build(path,profile(cfg,'embedding',root))
   return r
  }
  if(action==='sync'&&b.resumeIndex&&admin&&state.rows.length)void build(path,profile(cfg,'embedding',root))
  const summary={first:state.first,until:state.until,covered:state.covered,canUndo:canUndo(db,revision,state.until),revision,len,counts:[state.batches.reduce((n,b)=>n+b.events.length,0),state.batches.reduce((n,b)=>n+b.details,0),Object.keys(state.table.剧情追踪||{}).length],index:db.get('indexStatus','未配置或待构建'),fork:db.get('fork',null)}
  if(action==='sync'||action==='status')return {...summary,hasMemory,
   ...(!hasMemory&&action==='sync'&&b.forGeneration===true?{tableOnly:tableOnly()}:{}),
   nativeHide:true,plan:schedule(cfg,state.until,len),policies,rulesVersion,cleanQuery:true,queryWindow:{ai:queryOpts.aiCount,user:queryOpts.userCount}}
  if(action==='applyRedo'||action==='undoRedo'||action==='discardRedo'){
   const result=finishRedo(db,b,state,revision)
   if(admin&&action!=='discardRedo')void build(path,profile(cfg,'embedding',root))
   return result
  }
  if(action==='lexicon'){
   const {vocab}=prepareLex(state.rows,'',state.manual,state.table,state.meta)
   return {dictionary,enabled:cfg.options.common!==false,vocab,manual:manualTerms(state.manual),meta:state.meta,revision,globalLocks:cfg.locks}
  }
  if(action==='vectorStatus'||action==='data'){
   const vectors=vectorInfo(db,path,admin?profile(cfg,'embedding',root):null,state.rows)
   if(action==='vectorStatus')return vectors
   delete state.manual
   return {...state,...summary,globalLocks:cfg.locks,vectors,undoRedo:redoInfo(db,state,revision),localDict:db.get('localDict',''),archived:!!db.prepare("SELECT 1 FROM kv WHERE k='archive'").get()}
  }
  if(action==='edit'){
   const original=state.rows.find(x=>x.id===b.id)
   if(!original||hash(original)!==hash(b.previous))throw Error('该条记忆已改变，请重新打开')
   if(typeof b.content!=='string'||!b.content.trim()||!Array.isArray(b.tags)||!b.tags.length||b.tags.some(t=>!Array.isArray(t)||t.length<2||t.length>3||t.some(v=>typeof v!=='string'||!v.trim())))throw Error('请核对正文和标签')
   for(const row of db.prepare("SELECT id,kind,payload FROM batches WHERE kind='small' ORDER BY id DESC").all()){
    const data=JSON.parse(row.payload),item=data.find(x=>x.id===b.id)
    if(!item)continue
    item.content=b.content.trim();item.tags=b.tags
    db.tx(()=>{
     db.prepare('UPDATE batches SET payload=? WHERE id=?').run(JSON.stringify(data),row.id)
     db.put('revision',revision+1)
    })
    if(admin)void build(path,profile(cfg,'embedding',root))
    return {ok:true}
   }
   throw Error('没有找到记忆')
  }
  if(action==='localDict'){
   if(typeof b.value!=='string'||b.previous!==db.get('localDict',''))throw Error('词典已更改，请刷新')
   db.put('localDict',b.value)
   return {ok:true}
  }
  if(action==='table'||action==='restoreTable'){
   let meta=state.meta
   if(action==='restoreTable'){
    const snap=state.versions[b.index]
    if(!snap||b.revision!==revision)throw Error('快照已变化')
    b.value=snap.tree;meta=snap.meta
   }else if(b.meta){
    if(b.revision!==revision||!b.previousMeta||hash(b.previousMeta)!==hash(state.meta))throw Error('词典或锁定已变化，请重新打开')
    meta=checkMeta(b.meta)
   }
   if(!b.value||typeof b.value!=='object'||Array.isArray(b.value))throw Error('请提供表格对象')
   if(hash(state.table)!==hash(b.previous))throw Error('表格已改变，请重新打开')
   checkedTable(state.table,b.value,[],b.meta?true:2)
   db.tx(()=>{
    db.prepare('INSERT INTO batches(kind,lo,hi,payload) VALUES(?,?,?,?)').run('manual',len,len,JSON.stringify(encodeBatch(b.value,meta)))
    db.put('record',null)
    db.put('revision',revision+1)
   })
   return {ok:true}
  }
  if(action==='acceptTest'||action==='discardTest'){
   const job=oneLog(db,b.id)
   if(!job?.sandbox||job.status!=='staged')throw Error('试跑已失效')
   if(action==='discardTest'){db.prepare('DELETE FROM logs WHERE id=?').run(job.id);return {ok:true}}
   if(job.baseHash!==hash([state.until,state.table,db.get('hashes')]))throw Error('试跑后聊天或进度有变化，请重新试跑')
   if(job.revision!==revision||!job.staged.writable)throw Error('试跑范围未衔接进度或仅部分重叠，请重新选择完整批次')
   if(current(db).some(x=>x.status==='browser'&&Date.now()-x.at<1200000))throw Error('请等待正在执行的任务完成')
   if(job.replace){
    if(b.confirmReplace!==job.replace.id)throw Error('请再次确认覆盖原批次')
    if(job.kind==='small'){job.redo=true;job.smallUntil=state.until.small}
   }
   job.sandbox=false
   job.skipTerms=b.skipTerms===true
   delete job.staged
   if(b.edited!==undefined){
    if(job.kind==='small'&&typeof b.edited!=='string')throw Error('请填写完整小总结')
    if(job.kind==='table')job.acceptedTable=b.edited
    else job.originalOutput??=job.output
    job.edited=true
   }
   commit(db,job,job.kind==='small'?b.edited??job.output:job.output,cfg,b.edited)
   if(admin&&job.kind==='small'&&!job.redo)void build(path,profile(cfg,'embedding',root))
   return {ok:true,review:!!job.redo}
  }
  if(runnable){
   const k=b.kind
   if(!Object.hasOwn(prompts,k))throw Error('任务类型无效')
   const sandbox=b.sandbox===true||action==='preview'
   const chosen=b.profileId?{...cfg,assign:{...cfg.assign,[k]:b.profileId},overrides:{}}:cfg
   const c=profile(chosen,k,root)
   if(!c||c.kind==='embed'||(!admin&&c.kind!=='st'))throw Error('请先绑定相应的生成模型')
   limits(c,g.get(limitKey(c)))
   const redo=b.redo!=null
   const start=(redo||sandbox)&&b.start!=null?b.start:state.until[k]+1,end=b.end
   if(sandbox&&redo)throw Error('试跑与重做不能同时进行')
   if(redo){
    if(b.scheduled||b.revision!==revision||b.redo!==true)throw Error('重做参数无效')
    checkBatch(state,{...b,smallUntil:state.until.small})
    if(state.first&&(!Array.isArray(b.messages)||b.messages.length!==end-start+1||b.messages.some((m,i)=>m.floor!==start+i||typeof m.text!=='string'||!m.text.trim())))throw Error('重做需提供完整的原批次楼层')
   }
   if(!Number.isInteger(start)||start<state.first||!Number.isInteger(end)||end<start||end>len||end-start>=(start===0?2001:2000))throw Error('楼层范围错误，请刷新')
   if(b.start!=null&&b.start!==start)throw Error('任务进度已变化，请刷新面板')
   function checkStart(){
    if(b.scheduled){
     const next=schedule(withPrefs(globalConfig(g),scopes),state.until,db.get('hashes',[]).length+state.first-1)[k]
     if(!next.ready||next.end!==end)throw Error('尚未到触发楼层或周期已变动')
    }
    const busy=current(db).find(x=>x.kind===k&&(x.status==='running'||(x.status==='browser'&&Date.now()-x.at<1200000)))
    if(!busy)return
    if(b.scheduled&&!busy.redo&&!busy.sandbox)return {id:busy.id}
    throw Error('同类任务正在运行')
   }
   const pending=checkStart()
   if(pending)return pending
   let input=b.messages||[],included
   if(!state.first){
    if(b.rulesVersion!==rulesVersion)throw Error('规则已更改，请刷新后重试')
    const sources=db.get('sources',''),expected=[],hiddenUsers=new Set(b.hiddenUsers||[])
    for(let i=k==='table'?Math.max(0,start-5):start;i<=end;i++){
     const source=types[sources[i]]
     if(policies[k][source]&&!(source==='user'&&hiddenUsers.has(i)))expected.push(i)
    }
    if(input.length!==expected.length||input.some((m,i)=>m.floor!==expected[i]||m.speaker!==(sources[m.floor]==='u'?'user':'ai')||typeof m.text!=='string'||!m.text.trim()))throw Error('楼层或来源已变化，请刷新面板')
    included=expected.filter(i=>i>=start)
    if(!included.length){
     if(redo||sandbox)throw Error('本批消息已全部排除，没有可以处理的正文')
     const job={id:randomUUID(),kind:k,start,end,at:Date.now(),status:'done',revision,prompt:'本批已全部排除，未调用模型。',output:'',skipped:true}
     db.tx(()=>{
      db.prepare('INSERT INTO batches(kind,lo,hi,payload) VALUES(?,?,?,?)').run('skip_'+k,start,end,'null')
      saveLog(db,job)
     })
     return {id:job.id}
    }
   }else{
    input=input.filter(m=>m.speaker!=='user'||policies[k].user)
    if(k==='small'&&b.messages?.length){
     included=[...new Set(input.map(m=>m.floor).filter(n=>Number.isInteger(n)&&n>=start&&n<=end))].sort((a,b)=>a-b)
     if(!included.length)throw Error('本批没有可用的原文楼层')
    }
   }
   const plans=readPlans(g)
   const id=b.planId||cfg.plans[k]
   if(id)plans.active[k]=id
   const plan=getPlan(plans,k)
   const replace=sandbox?snapshot(db,state,k,start,end):null
   const before=replace&&k==='table'?historical(db,state,replace):state
   const {sequence,prompt,after,cleaned}=await promptFor(k,cfg,before,start,end,input,rows,plan,jobRules.localBindings.rawOpening??jobRules.bindings.rawOpening??true)
   if(revision!==db.get('revision',0)||list(db).until[k]!==state.until[k]||hash(readRules())!==rulesVersion)throw Error('记忆或规则有变动，请刷新再试')
   if(action==='preview'){
    const body=c.kind==='st'?{messages:sequence,max_tokens:c.max,stream:c.stream!==false,...sampling(c),...thinking(c)}:request(c,sequence).body
    const filtered=JSON.parse(JSON.stringify(body,(key,v)=>/api.?key|token$|secret|auth|password|cookie/i.test(key)?'***':v))
    return {body:filtered,sequence,cleaned,params:safeParams(c),replace,model:c.model,plan:plan.name,prompt,included:included||input.map(x=>x.floor),before:input.reduce((n,x)=>n+x.text.length,0),after}
   }
   const raced=checkStart()
   if(raced)return raced
   const job={...(sandbox?{sandbox:true,replace,options:{profileId:b.profileId,planId:b.planId,ruleId:b.ruleId}}:{}),baseHash:hash([state.until,state.table,db.get('hashes')]),connection:chosen.assign[k],params:safeParams(c),routeHash:hash([c.siteId,c.url,c.kind,c.body]),sequence,stage:'等待响应',planName:plan.name,included,...(redo?{redo:b.redo,smallUntil:state.until.small}:{}),id:randomUUID(),at:Date.now(),kind:k,model:c.model,revision,start,end,output:'',preview:[],status:'browser',prompt,outputRules:applicable(rows,'output')}
   const route=transport(root,c,sequence,job.id)
   saveLog(db,job)
   return {id:job.id,prompt:job.prompt,messages:sequence,...route}
  }
  const em=admin?profile(cfg,'embedding',root):null
  if(action==='build'){
   if(em?.kind!=='embed')throw Error('请先绑定向量模型')
   if(locks.has(path))throw Error('正在构建向量，请稍候')
   let mode='all'
   if(b.retryId!=null||b.failedOnly){
    const failed=db.get('vectorFailures',{})
    mode=new Set(state.rows.filter(r=>b.retryId==null||r.id===b.retryId).map(r=>vk(em,r)).filter(k=>failed[k]))
    if(!mode.size)throw Error('该切片已更新或没有失败的向量，请刷新')
   }
   void build(path,em,mode);return {ok:true}
  }
  const saved=['record','trial'].includes(action)?db.get('record'):null
  if(action==='record')return saved?.result||null
  if(action==='recall'||action==='trial'||action==='manualRecall'){
   const started=Date.now(),manual=action==='manualRecall'
   const trial=action==='trial'||manual&&!!b.replay
   const source=manual?manualCache.get(path):saved
   const query=manual?String(b.query??'').trim():trial?source?.query:b.query
   if(manual&&(!query||query.length>16000))throw Error('请输入 1 至 16000 字的查询')
   if(manual&&trial&&(!source||source.query!==query||started-source.at>1800000))throw Error('请先用当前查询重新测试')
   if(typeof query!=='string')throw Error('暂无召回记录')
   if(!trial&&!query.trim())return {yaml:'',table:yaml(state.table),until:state.until,covered:state.covered}
   const dict=[db.get('localDict',''),cfg.dict,...state.dictionary].join('\n')
   const identity=hash([ver,state.rows,dict,state.meta.terms,state.meta.tuning,state.table,em&&ns(em)])
   if(trial&&identity!==source.identity)throw Error('记忆库、模型或词典已变化，请重新查询')
   let qv=trial?source.qv:null,warning=trial?source.warning||'':''
   let vectors=em?vectorCache(db,em,state.rows):{}
   const count=Object.keys(vectors).length
   const version=manual?hash(Object.keys(vectors)):null
   if(manual&&trial&&source.version!==version)throw Error('向量索引已变化，请重新查询')
   if(manual&&b.opts!=null&&(typeof b.opts!=='object'||Array.isArray(b.opts)))throw Error('请填写评分配置对象')
   const opts=manual||trial?{...cfg.options,...b.opts}:{...cfg.options}
   delete opts.budget
   checkOptions(opts)
   const lex=prepareLex(state.rows,query,dict,state.table,state.meta)
   let fv=trial?source.fv:null
   const embedStart=Date.now()
   if(!trial&&count&&opts.limit!==0&&opts.tokenLimit!==0){
    const inputs=[query]
    if(lex.focus&&opts.dual!==false)inputs.push(lex.vectorFocus)
    const send=items=>embed({...em,signal:AbortSignal.timeout(10000)},items.map(x=>(em.queryPrefix||'')+x))
    try{
     const results=await send(inputs)
     qv=results[0];fv=inputs.length===2?results[1]:null
    }
    catch{
     if(inputs.length>1)try{[qv]=await send([query]);warning='多查询不可用，已回退单查询'}catch{}
     if(!qv)warning='向量服务失败，本轮使用关键词和结构化检索'
    }
   }
   if(trial&&qv&&lex.focus&&opts.dual!==false&&!fv)warning='无事件向量缓存，当前仅复用原始向量，可重新查询'
   if(!trial&&em&&state.rows.length&&!warning&&Object.keys(vectors).length<state.rows.length)warning='向量尚未齐全，可在概览重建缺失向量'
   if(!qv)vectors={}
   if(revision!==db.get('revision',0))throw Error('聊天已改变')
   const statKey='stats:'+(em?ns(em):'off')
   const history=trial?source.history:db.get(statKey,{})
   const embedding=Date.now()-embedStart
   const r=recall({rows:state.rows,query,dict,vectors,qv,fv:opts.dual===false?null:fv,lex,opts,history})
   const bounds=new Map(state.batches.flatMap(b=>b.events.map(id=>[id,[b.start,b.end]])))
   for(const e of [...r.chosen,...r.standalone,...r.skipped])if(e.item.batchSource)e.item.range=bounds.get(e.id)
   r.times.查询向量=embedding
   r.cached=trial;r.vector=!!qv;r.ms=Date.now()-started
   const result={...r,warning,at:Date.now(),table:yaml(state.table),until:state.until,opts}
   if(manual){
    if(!trial){
     manualCache.delete(path)
     if(manualCache.size>=32)manualCache.delete(manualCache.keys().next().value)
     manualCache.set(path,{at:started,query,identity,version,qv,fv,history,warning})
    }
    const details=state.rows.filter(x=>x.parent).length
    return {...r,warning,opts,ms:Date.now()-started,vector:!!qv,count,details,events:state.rows.length-details}
   }
   if(!trial)db.tx(()=>{
    db.put(statKey,r.stats)
    db.put('record',{result,identity,query,qv,fv,history})
   })
   return trial?result:{yaml:r.yaml,table:result.table,warning,until:state.until,covered:state.covered}
  }
  throw Error('未知请求')
 }finally{db?.close();g.close()}
}
