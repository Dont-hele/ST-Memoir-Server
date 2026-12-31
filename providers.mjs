import {setTimeout as wait} from 'node:timers/promises'
function base(c){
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
 return result
}
export function request(c,prompt){
 const gen=c.kind==='gemini',claude=c.kind==='anthropic',stream=c.stream!==false
 const config={max_tokens:c.max||4096,...sampling(c)}
 const headers={'content-type':'application/json'}
 let path,body
 if(gen){
  headers['x-goog-api-key']=c.key
  path='/models/'+encodeURIComponent(c.model)+(stream?':streamGenerateContent?alt=sse':':generateContent')
  body={contents:[{role:'user',parts:[{text:prompt}]}],generationConfig:{maxOutputTokens:config.max_tokens,...sampling(c,true)}}
 }else{
  if(claude){headers['x-api-key']=c.key;headers['anthropic-version']='2023-06-01';path='/messages'}
  else{if(c.key)headers.Authorization='Bearer '+c.key;path='/chat/completions'}
  body={model:c.model,messages:[{role:'user',content:prompt}],...config,stream}
 }
 return {headers,path,body}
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
   await wait([3000,10000,30000][attempt])
  }
 }
}
export async function embed(c,inputs){
 const body={model:c.model,input:inputs}
 if(c.dimensions)body.dimensions=c.dimensions
 const res=await post(c,{headers:{'content-type':'application/json',...(c.key?{Authorization:'Bearer '+c.key}:{})},path:'/embeddings',body})
 const {data}=await res.json()
 const list=data?.sort((a,b)=>a.index-b.index).map(x=>x.embedding)
 if(list?.length!==inputs.length||list.some(v=>!Array.isArray(v)||!v.length||v.length!==list[0].length||!v.every(Number.isFinite)))throw Error('向量数量或维度不匹配')
 return list
}
