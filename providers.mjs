import {setTimeout as wait} from 'node:timers/promises'
export function base(c){
 const u=new URL(c.url)
 if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw Error('请填写有效 API 根地址，不带参数或密钥')
 if(u.protocol==='http:'&&!['localhost','127.0.0.1','[::1]'].includes(u.hostname))throw Error('远程服务需使用 HTTPS')
 return u.href.replace(/\/+$/,'')
}
export function sampling(c,gemini=false){
 const result={}
 for(const [name,key] of [['temperature','temperature'],['topP','top_p'],['topK','top_k']]){
  if(Number.isFinite(c[name]))result[gemini?name:key]=c[name]
 }
 if(c.kind==='st'||gemini)for(const [k,v] of Object.entries({frequencyPenalty:c.frequencyPenalty,presencePenalty:c.presencePenalty}))if(Number.isFinite(v))result[gemini?k:k.replace('Penalty','_penalty')]=v
 return result
}
export function request(c,prompt){
 const gen=c.kind==='gemini',claude=c.kind==='anthropic',stream=c.stream!==false
 const config={max_tokens:c.max||4096,...sampling(c)}
 const headers={'content-type':'application/json',...c.headers}
 const sequence=Array.isArray(prompt)?prompt:[{role:'user',content:prompt}]
 // Native Gemini and Anthropic keep instructions separate from dialogue.
 const system=gen||claude?sequence.filter(m=>m.role==='system').map(m=>m.content):[]
 const messages=gen||claude?sequence.filter(m=>m.role!=='system'):sequence
 if(!messages.length)throw Error('当前原生协议需要至少一条非系统消息')
 let path,body
 if(gen){
  headers['x-goog-api-key']=c.key
  path='/models/'+encodeURIComponent(c.model)+(stream?':streamGenerateContent?alt=sse':':generateContent')
  body={contents:messages.map(m=>({role:m.role==='assistant'?'model':'user',parts:[{text:m.content}]})),generationConfig:{maxOutputTokens:config.max_tokens,...sampling(c,true)}}
  if(system.length)body.systemInstruction={parts:system.map(text=>({text}))}
 }else{
  if(claude){headers['x-api-key']=c.key;headers['anthropic-version']='2023-06-01';path='/messages'}
  else{if(c.key)headers.Authorization='Bearer '+c.key;path='/chat/completions'}
  body={model:c.model,messages,...config,stream}
  if(system.length)body.system=system.join('\n\n')
 }
 if(!gen)for(const [k,v] of Object.entries({frequency_penalty:c.frequencyPenalty,presence_penalty:c.presencePenalty}))if(Number.isFinite(v))body[k]=v
 if((gen&&('systemInstruction' in (c.body||{})||'system_instruction' in (c.body||{}))||claude&&'system' in (c.body||{}))&&system.length)throw Error('自定义请求体与方案重复设置了系统消息，请只保留一处')
 return {headers,path,body:{...body,...c.body}}
}
async function post(c,{headers,path,body}){
 const res=await fetch(base(c)+path,{method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal:c.signal})
 if(!res.ok)throw Object.assign(Error('模型请求 HTTP '+res.status),{retry:res.status===429||res.status>=500})
 return res
}
export async function decode(res,progress){
 let output='',closed=false,truncated=false,usage
 const add=p=>{
  if(p.error||p.type==='error')throw Error('模型报告错误')
  const a=p.choices?.[0],g=p.candidates?.[0]
  const reason=a?.finish_reason||g?.finishReason||p.delta?.stop_reason||p.stop_reason
  if(['length','MAX_TOKENS','max_tokens','content_filter','SAFETY','refusal'].includes(reason))truncated=true
  if(reason||p.type==='message_stop')closed=true
  usage=p.usage||p.usageMetadata||usage
  let token=a?.delta?.content??a?.message?.content??p.delta?.text??p.content??g?.content?.parts??''
  if(Array.isArray(token))token=token.filter(x=>!x.thought).map(x=>x.text||'').join('')
  if(typeof token==='string'&&token){output+=token;if(output.length>1500000)throw Error('响应超出上限');progress(output)}
 }
 if(res.headers.get('content-type')?.includes('event-stream')){
  const decoder=new TextDecoder()
  let buf=''
  const read=block=>{
   const data=block.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trim()).join('\n')
   if(data==='[DONE]')closed=true
   else if(data)add(JSON.parse(data))
  }
  for await(const chunk of res.body){
   buf+=decoder.decode(chunk,{stream:true})
   const frames=buf.split(/\r?\n\r?\n/)
   buf=frames.pop()
   for(const f of frames)read(f)
  }
  if(buf.trim())read(buf)
 }else{add(await res.json());closed=true}
 if(truncated||!closed)throw Object.assign(Error('响应截断，保留预览，未写入记忆'),{retry:false})
 if(!output.trim())throw Error('模型返回空响应')
 return {output,usage}
}
export async function generate(c,prompt,progress){
 for(let attempt=0;;attempt++){
  try{return await decode(await post(c,request(c,prompt)),s=>progress(s,attempt))}
  catch(e){
   if(e.retry===false||attempt>=Math.min(3,c.retries??0))throw e
   await wait(c.retryDelay==null?[3000,10000,30000][attempt]:c.retryDelay*1000)
  }
 }
}
export async function embed(c,inputs,allowPartial=false){
 const body={model:c.model,input:inputs}
 if(c.dimensions)body.dimensions=c.dimensions
 const res=await post(c,{headers:{'content-type':'application/json',...c.headers,...(c.key?{Authorization:'Bearer '+c.key}:{})},path:'/embeddings',body})
 const {data}=await res.json()
 // Only explicit indices can safely associate a partial response with inputs.
 const mismatch=()=>Error('向量数量或维度不匹配')
 if(!Array.isArray(data)||data.length>inputs.length)throw mismatch()
 const positional=data.length===inputs.length&&data.every(x=>x?.index==null)
 const list=Array(inputs.length).fill(null),seen=new Set()
 for(const [pos,x] of data.entries()){
  const i=positional?pos:x?.index
  if(!Number.isInteger(i)||i<0||i>=inputs.length||seen.has(i))throw mismatch()
  seen.add(i)
  const v=x?.embedding
  if(Array.isArray(v)&&v.length&&v.every(n=>Number.isFinite(n)&&Number.isFinite(Math.fround(n))))list[i]=v
 }
 if(!allowPartial&&list.some(v=>!v||v.length!==list[0]?.length))throw mismatch()
 return list
}

export async function listModels(c){
 const result=new Set(),seen=new Set()
 let cursor=''
 do{
  const u=new URL(base(c)+'/models')
  const gen=c.kind==='gemini',claude=c.kind==='anthropic'
  if(cursor)u.searchParams.set(gen?'pageToken':'after_id',cursor)
  const headers={...c.headers}
  if(claude)headers['anthropic-version']='2023-06-01'
  if(c.key){
   if(gen)headers['x-goog-api-key']=c.key
   else if(claude)headers['x-api-key']=c.key
   else headers.Authorization='Bearer '+c.key
  }
  const r=await fetch(u,{headers,redirect:'error',signal:AbortSignal.timeout(20000)})
  if(!r.ok)throw Error('模型列表 HTTP '+r.status)
  const payload=await r.json().catch(()=>null)
  const rows=Array.isArray(payload)?payload:payload?.data?.data??payload?.data??payload?.models
  if(!Array.isArray(rows))throw Error('接口未提供模型列表，可手填 ID')
  for(const row of rows){
   let id=typeof row==='string'?row:row?.id??row?.name
   if(typeof id!=='string')continue
   id=id.trim()
   if(gen)id=id.replace(/^models\//,'')
   if(id&&id.length<512&&!/[\x00-\x1f]/.test(id)&&(!c.key||id!==c.key))result.add(id)
  }
  cursor=gen?payload.nextPageToken:claude&&payload.has_more?payload.last_id:''
  if(!cursor||typeof cursor!=='string'||seen.has(cursor)||seen.size>=49)break
  seen.add(cursor)
 }while(true)
 if(!result.size)throw Error('没有可用模型，可手填 ID')
 return [...result].sort()
}
