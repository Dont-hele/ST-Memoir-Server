import {randomUUID} from 'node:crypto'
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
export function thinking(c){
 const {format,mode,effort,budget}=c.thinking||{}
 if(!format||format==='custom'||mode==='default'||!mode)return {}
 const off=mode==='disabled'
 if(format==='openai')return off||effort?{reasoning_effort:off?'none':effort}:{}
 if(format==='deepseek')return {thinking:{type:mode},...(!off&&effort?{reasoning_effort:effort}:{})}
 if(format==='anthropic'){
  if(off)return {thinking:{type:'disabled'}}
  if(!budget)return {thinking:{type:'adaptive'},...(effort?{output_config:{effort}}:{})}
  if(budget<1024||budget>=c.max)throw Error('Claude 思考预算需至少 1024 且低于有效输出上限')
  return {thinking:{type:'enabled',budget_tokens:budget}}
 }
 if(format==='gemini')return {generationConfig:{thinkingConfig:off?{thinkingBudget:0}:effort?{thinkingLevel:effort.toUpperCase()}:{thinkingBudget:budget??-1}}}
 return {}
}
export function limits(c,known){
 const user=c.body?.generationConfig?.maxOutputTokens??c.body?.max_completion_tokens??c.body?.max_tokens??c.max??65536
 if(!Number.isSafeInteger(user)||user<=0)throw Error('最大输出需为正整数')
 c.requested=user;c.max=known>0?Math.min(user,known):user
 return c
}
function additions(c){
 const visual=thinking(c),custom=c.body||{}
 const out={...visual,...custom}
 if(visual.generationConfig&&custom.generationConfig)out.generationConfig={...visual.generationConfig,...custom.generationConfig}
 if(out.generationConfig?.maxOutputTokens!=null)out.generationConfig={...out.generationConfig,maxOutputTokens:c.max}
 for(const k of ['max_tokens','max_completion_tokens'])if(out[k]!=null)out[k]=c.max
 return out
}
export function request(c,prompt){
 if(!c.requested)c=limits({...c})
 const gen=c.kind==='gemini',claude=c.kind==='anthropic',stream=c.stream!==false
 const config={max_tokens:c.max||65536,...sampling(c)}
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
 const plus=additions(c)
 if(gen&&plus.generationConfig)plus.generationConfig={...body.generationConfig,...plus.generationConfig}
 if(plus.max_completion_tokens!=null)delete body.max_tokens
 return {headers,path,body:{...body,...plus}}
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

export async function listModels(c,outputLimits=new Map()){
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
   if(id&&id.length<512&&!/[\x00-\x1f]/.test(id)&&(!c.key||id!==c.key)){
    result.add(id)
    const max=row?.outputTokenLimit??row?.max_output_tokens??row?.maxOutputTokens??row?.output_token_limit??row?.top_provider?.max_completion_tokens
    if(Number.isSafeInteger(max)&&max>0)outputLimits.set(id,max)
   }
  }
  cursor=gen?payload.nextPageToken:claude&&payload.has_more?payload.last_id:''
  if(!cursor||typeof cursor!=='string'||seen.has(cursor)||seen.size>=49)break
  seen.add(cursor)
 }while(true)
 if(!result.size)throw Error('没有可用模型，可手填 ID')
 return [...result].sort()
}

// Only the worker holds these short-lived, per-user credentials. The RPC response
// contains the chat payload and a handle, never a key or private header.
const routes=new Map()
export function nativeTask(root,c,messages,id){
 if(!c.requested)c=limits({...c})
 const source={openai:'custom',gemini:'makersuite',anthropic:'claude'}[c.kind]
 if(!source)throw Error('不支持的生成协议')
 const url=base(c),ticket=randomUUID(),retries=c.retries??0
 const {body}=request(c,messages)
 const args={chat_completion_source:source,type:'quiet',model:c.model,messages,stream:c.stream!==false,max_tokens:c.max||65536,...sampling({...c,kind:'st'}),use_sysprompt:true}
 if(c.kind==='openai')Object.assign(args,body)
 const timer=setTimeout(()=>routes.delete(ticket),1200000)
 timer.unref()
 routes.set(ticket,{root,id,c,url,source,left:1+retries,timer})
 return {ticket,args,retries,retryDelay:c.retryDelay}
}
export function releaseTask(root,id){
 for(const [key,r] of routes)if(r.root===root&&r.id===id){clearTimeout(r.timer);routes.delete(key)}
}
// Called only by the internal worker channel, never via /rpc. Routing fields
// supplied by a browser cannot select another destination or another ST key.
export function nativeBody(root,ticket,payload){
 const r=routes.get(ticket)
 if(!r||r.root!==root)throw Error('本次生成请求已失效')
 if(!--r.left){clearTimeout(r.timer);routes.delete(ticket)}
 const {c,url,source}=r
 if(!Array.isArray(payload?.messages)||!payload.messages.length)throw Error('缺少请求消息')
 const b={chat_completion_source:source,model:c.model,stream:typeof payload.stream==='boolean'?payload.stream:c.stream!==false,use_sysprompt:true}
 for(const k of ['messages','temperature','top_p','top_k','frequency_penalty','presence_penalty','max_tokens','max_completion_tokens','tools','tool_choice','stop','seed','reasoning_effort','include_reasoning','json_schema','logit_bias','verbosity']){
  if(Object.hasOwn(payload,k))b[k]=payload[k]
 }
 const extras=additions(c)
 if(c.kind==='gemini'&&extras.generationConfig?.thinkingConfig){
  const field=extras.generationConfig.thinkingConfig.thinkingLevel?'thinkingBudget':'thinkingLevel'
  b.additional_parameters={exclude_body:JSON.stringify(['generationConfig.thinkingConfig.'+field])}
 }
 if(extras.max_completion_tokens!=null)b.custom_exclude_body='["max_tokens"]'
 if(c.kind==='openai'){
  for(const k of ['tools','tool_choice','messages','model','stream'])delete extras[k]
  for(const k of ['parallel_tool_calls','response_format','stream_options'])if(Object.hasOwn(payload,k))extras[k]=payload[k]
  b.custom_url=url
  // Explicitly keyless ST binding, with Memoir headers supplied only here.
  b.custom_auth={version:1,auth:{mode:'bearer',required:false},credential:{mode:'legacy-custom',id:null}}
  b.secret_id=ticket
  b.custom_include_headers=JSON.stringify({...c.headers,...(c.key?{Authorization:'Bearer '+c.key}:{})})
  b.custom_include_body=JSON.stringify(extras)
 }else{
  b.reverse_proxy=c.kind==='gemini'?url.replace(/\/v1(?:beta)?$/,''):url
  b.proxy_password=c.kind==='gemini'?encodeURIComponent(c.key):c.key
  b.additional_parameters={...b.additional_parameters,include_headers:JSON.stringify(c.headers||{}),include_body:JSON.stringify(extras)}
 }
 return b
}
