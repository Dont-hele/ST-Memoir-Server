import {Worker,workerData,parentPort} from 'node:worker_threads'

const stages=['table','small','query','output']
const sources=['user','ai']
export function validateRules(rows){
 if(!Array.isArray(rows)||rows.length>100)throw Error('每组最多 100 条正则')
 return rows.map((r,i)=>{
  const fail=msg=>{throw Error('第 '+(i+1)+' 条规则 · '+msg)}
  if(!r||typeof r.name!=='string'||!r.name.trim()||r.name.length>100)fail('请填写名称')
  if(!['remove','extract','replace'].includes(r.mode)||typeof r.enabled!=='boolean')fail('检查操作和开关')
  if(typeof r.pattern!=='string'||!r.pattern||r.pattern.length>4096||typeof r.flags!=='string'||!/^[gimsu]*$/.test(r.flags))fail('检查表达式与标记 gimsu')
  try{new RegExp(r.pattern,r.flags)}catch(e){fail(e.message)}
  if(typeof r.replacement!=='string'||r.replacement.length>4096)fail('检查替换内容')
  for(const [key,valid] of [['stages',stages],['sources',sources]]){
   if(!Array.isArray(r[key])||r[key].length>valid.length||r[key].some(k=>!valid.includes(k)))fail('适用范围无效')
  }
  if(!r.stages.length)fail('请选择任务')
  if(!r.sources.length&&r.stages.some(k=>['table','small','query'].includes(k)))fail('请选择消息来源')
  const {name,mode,pattern,flags,replacement,enabled}=r
  return {name,mode,pattern,flags,replacement,enabled,whole:r.whole===true,fallback:r.fallback===true,stages:[...new Set(r.stages)],sources:[...new Set(r.sources)]}
 })
}
export const applicable=(rows,stage)=>rows.filter(r=>r.enabled&&r.stages.includes(stage))

// Pattern matching happens in a disposable worker, never on the SQLite or HTTP thread.
function processBatch(rows,entries){
 const compiled=rows.map(r=>({...r,re:new RegExp(r.pattern,r.mode==='extract'?r.flags+'d':r.flags)}))
 let total=0
 return entries.map(({speaker,text})=>{
  const steps=[]
  if(typeof text!=='string'||text.length>2000000)throw Error('单段输入超过正则处理上限')
  const active=compiled.filter(r=>!speaker||r.sources.includes(speaker))
  const keep=active.filter(r=>r.mode==='extract')
  // Collect original offsets first, including overlapping captures from different rules.
  if(keep.length){
   const ranges=[]
   for(const r of keep){
    r.re.lastIndex=0
    const matches=r.re.global?text.matchAll(r.re):[r.re.exec(text)]
    const start=ranges.length
    for(const match of matches){
     if(!match)continue
     const pair=match.indices[r.whole||match.length===1?0:1]
     if(!pair||pair[1]<=pair[0])continue
     if(ranges.length>=50000)throw Error('提取内容过多，请检查 '+r.name)
     ranges.push(pair)
    }
    steps.push({mode:r.mode,name:r.name,count:ranges.length-start})
   }
   ranges.sort((a,b)=>a[0]-b[0]||b[1]-a[1])
   const merged=[]
   for(const [start,end] of ranges){
    const last=merged.at(-1)
    if(last&&start<last[1])last[1]=Math.max(last[1],end)
    else merged.push([start,end])
   }
   const before=text.length
   const fallback=!merged.length&&keep.every(r=>r.fallback)
   if(!fallback)text=merged.map(([a,b])=>text.slice(a,b)).join('\n')
   steps.push({mode:'merge',name:fallback?'全部未命中，沿用本段原文':'合并保留片段',before,after:text.length})
  }
  // Phase order supersedes scope and manual order. A rewrite cannot feed an earlier exclusion.
  for(const mode of ['remove','replace']){
   for(const r of active){
    if(r.mode!==mode)continue
    const before=text.length
    r.re.lastIndex=0
    text=text.replace(r.re,mode==='remove'?'':r.replacement)
    if(text.length>2000000)throw Error('输出过长，请检查 '+r.name)
    steps.push({mode,name:r.name,before,after:text.length})
   }
  }
  total+=text.length
  if(total>8000000)throw Error('正则处理结果过大，请缩小单批楼数')
  return {text,steps}
 })
}
if(workerData?.memoirRegex===true){
 try{parentPort.postMessage({result:processBatch(workerData.rows,workerData.entries)})}
 catch(e){parentPort.postMessage({error:e.message})}
}
export async function transform(rows,stage,entries){
 const selected=applicable(rows,stage)
 if(!selected.length||!entries.length)return entries.map(e=>({text:e.text,steps:[]}))
 return new Promise((resolve,reject)=>{
  const worker=new Worker(new URL('./rules.mjs',import.meta.url),{
   workerData:{memoirRegex:true,rows:selected,entries},
   resourceLimits:{maxOldGenerationSizeMb:96,maxYoungGenerationSizeMb:16},
  })
  const timer=setTimeout(()=>finish({error:'正则执行超时，已停止。请简化表达式或缩小批次'}),2000)
  let done=false
  function finish({error,result}){
   if(done)return
   done=true;clearTimeout(timer);void worker.terminate()
   if(error)reject(Error(error));else resolve(result)
  }
  worker.once('error',e=>finish({error:'正则出错 · '+e.message}))
  worker.once('message',finish)
  worker.once('exit',()=>finish({error:'正则处理提前退出'}))
 })
}
export async function cleanInputs(rows,stage,entries,rawOpening=true){
 const bypass=m=>rawOpening&&m.floor===0&&['table','small'].includes(stage)
 const pending=entries.filter(m=>!bypass(m))
 const results=pending.length?await transform(rows,stage,pending):[]
 let cursor=0
 return entries.map((entry,i)=>{
  const value=bypass(entry)?entry.text:results[cursor++].text
  if(stage!=='query'&&!value.trim()&&entry.text.trim())throw Error('清洗后无正文 · '+(entry.floor!=null?'第 '+entry.floor+' 楼':'第 '+(i+1)+' 段')+'，任务已暂停，请检查提取规则')
  return {...entry,text:value}
 })
}
export async function cleanOutput(job,raw){
 const rows=job.outputRules||[]
 if(!rows.length)return raw
 job.originalOutput=raw
 const [{text}]=await transform(rows,'output',[{text:raw}])
 if(!text.trim())throw Error('模型返回经正则清洗后为空，未写入')
 return text
}

// A named preset is a complete pipeline for the selected task. The legacy
// pipeline keeps its per-rule stages and global/card composition unchanged.
export function presetConfig(value={}){
 const {presets=[],bindings={},localBindings={}}=value
 if(!Array.isArray(presets)||presets.length>50)throw Error('最多保存 50 套预设')
 const ids=new Set(),names=new Set()
 const validated=presets.map(p=>{
  if(typeof p?.id!=='string'||!/^p[0-9a-z_-]{1,60}$/i.test(p?.id)||ids.has(p.id))throw Error('预设编号无效或重复')
  const name=typeof p.name==='string'?p.name.trim():''
  if(!name||name.length>50||names.has(name))throw Error('请使用不重复的预设名，最长 50 字')
  ids.add(p.id);names.add(name)
  if(!Array.isArray(p.rules)||p.rules.some(r=>!r.sources?.length))throw Error('预设规则需要指定消息来源')
  return {id:p.id,name,...(p.userOnly?{userOnly:true}:{}),rules:validateRules(p.rules.map(r=>({...r,stages})))}
 })
 function picks(obj){
  const result={}
  for(const stage of stages){
   const id=obj[stage]
   if(!id)continue
   if(!['off','legacy'].includes(id)&&!ids.has(id))throw Error('请重新选择已删除的预设')
   result[stage]=id
  }
  for(const stage of stages.slice(0,-1)){
   const key='user:'+stage,id=obj[key]
   if(id){
    if(!['off','legacy','follow'].includes(id)&&!ids.has(id))throw Error('用户预设不存在')
    result[key]=id
   }
   for(const flag of ['omit','system','comment']){
    const k=flag+':'+stage
    if(obj[k]==null)continue
    if(typeof obj[k]!=='boolean')throw Error('来源开关无效')
    result[k]=obj[k]
   }
  }
  for(const key of ['userCount','aiCount']){
   if(!(key in obj))continue
   if(!Number.isInteger(obj[key])||obj[key]<0||obj[key]>20)throw Error('召回条数请填 0–20 的整数')
   result[key]=obj[key]
  }
  if('rawOpening' in obj){
   if(typeof obj.rawOpening!=='boolean')throw Error('请检查开场白清洗开关')
   result.rawOpening=obj.rawOpening
  }
  if('bodyFallback' in obj){
   if(typeof obj.bodyFallback!=='boolean')throw Error('检查正文回退开关')
   result.bodyFallback=obj.bodyFallback
  }
  if('summaryRegex' in obj){
   const {pattern,flags}=obj.summaryRegex||{}
   if(typeof pattern!=='string'||pattern.length>4096||typeof flags!=='string'||!/^[gimsu]*$/.test(flags))throw Error('检查摘要正则与标记 gimsu')
   try{new RegExp(pattern,flags)}catch(e){throw Error('摘要正则无效 · '+e.message)}
   result.summaryRegex={pattern,flags}
  }
  return result
 }
 return {presets:validated,bindings:picks(bindings),localBindings:picks(localBindings)}
}
export function sourcePolicies({bindings={},localBindings={}}){
 const flags={...bindings,...localBindings}
 return Object.fromEntries(stages.slice(0,-1).map(stage=>[stage,{
  user:!flags['omit:'+stage],ai:true,system:!!flags['system:'+stage],comment:!!flags['comment:'+stage],
 }]))
}
export function resolveRules({global,local,presets=[],bindings={},localBindings={}}){
 const legacy=[...global,...local],flags={...bindings,...localBindings},result=[]
 function pipeline(id,stage){
  if(id==='off')return []
  if(id==='legacy')return legacy.filter(r=>r.stages.includes(stage))
  const preset=presets.find(p=>p.id===id)
  if(!preset)throw Error('绑定的正则预设已不存在')
  return preset.rules
 }
 for(const stage of stages){
  const base=flags[stage]||'legacy',user=flags['user:'+stage]||'follow'
  const separate=stage!=='output'&&user!=='follow'
  for(const r of pipeline(base,stage)){
   if(separate&&!r.sources.includes('ai'))continue
   result.push({...r,stages:[stage],sources:separate?['ai']:r.sources})
  }
  if(separate)for(const r of pipeline(user,stage)){
   if(r.sources.includes('user'))result.push({...r,stages:[stage],sources:['user']})
  }
 }
 return result
}

// Keep the two quotas independent. Only send the counts to the chat interceptor.
export function queryOptions({bindings,localBindings}){
 const {userCount=1,aiCount=1,bodyFallback=false,summaryRegex}={...bindings,...localBindings}
 return {userCount,aiCount,bodyFallback,summaryRegex}
}

export async function prepareQuery(rows,opts,entries){
 const query=applicable(rows,'query')
 const ai=query.filter(r=>r.sources.includes('ai'))
 const post=ai.filter(r=>r.mode!=='extract')
 const regex=opts.summaryRegex
 const summary=regex?.pattern?[{...regex,name:'AI 摘要',enabled:true,stages:['query'],sources:['ai'],mode:'extract'},...post]:ai
 // Never let a failed extraction or a preset's "use original" send raw AI content.
 const strict=rules=>rules.some(r=>r.mode==='extract')?rules.map(r=>({...r,fallback:false})):null
 const primary=strict(summary)
 const body=opts.bodyFallback&&strict(applicable(rows,'small').filter(r=>r.sources.includes('ai')))
 const results=entries.map(()=>({text:'',steps:[],via:'跳过'}))
 const users=[],replies=[]
 entries.forEach((e,i)=>(e.speaker==='user'?users:replies).push(i))
 async function run(indices,rules,stage,via){
  if(!indices.length||!rules)return
  const parts=await transform(rules,stage,indices.map(i=>entries[i]))
  indices.forEach((i,j)=>{
   const {text,steps}=parts[j]
   const usable=text.trim()&&(via==='用户消息'||steps.some(s=>s.mode==='extract'&&s.count))
   results[i]={text:usable?text:'',steps:results[i].steps.concat(steps),via:usable?via:'跳过'}
  })
 }
 await Promise.all([run(users,query,'query','用户消息'),run(replies,primary,'query','AI 摘要')])
 const misses=replies.filter(i=>!results[i].text.trim())
 if(body&&misses.length){
  // Read the original message again, using the effective card's small-summary pipeline.
  await run(misses,body,'small','小总结正文')
 }
 return results
}
