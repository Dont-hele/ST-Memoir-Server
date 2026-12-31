import {announce,update} from './update.mjs'
import {Worker} from 'node:worker_threads'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
export const info={id:'st-memoir',name:'拾忆',description:'分聊天记忆、增量表格与事件召回'}
let worker,seq=0
const pending=new Map()
function loadWorker(){
 if(!worker){
  const w=worker=new Worker(new URL('./worker.mjs',import.meta.url))
  w.on('message',({id,result,error})=>{
   const task=pending.get(id);pending.delete(id)
   if(task)error?task.reject(Error(error)):task.resolve(result)
  })
  w.on('error',err=>console.error('[拾忆] 工作线程异常',err.message))
  w.on('exit',()=>{
   if(worker!==w)return
   worker=null
   for(const task of pending.values())task.reject(Error('后台已停止，请检查 Node.js 版本与酒馆终端'))
   pending.clear()
  })
 }
}
function call(root,body,admin,ticket){
 loadWorker()
 const id=++seq
 return new Promise((resolve,reject)=>{
  pending.set(id,{resolve,reject});worker.postMessage({id,root,body,admin,ticket})
 })
}
export async function init(router){
 loadWorker()
 await announce()
 // Use the host's installed router in-process. No second HTTP listener,
 // forwarded cookies, changes to global connection settings or direct LLM fetch.
 router.post('/api/backends/chat-completions/generate',async(req,res,next)=>{
  if(!req.user?.profile?.admin||!req.user.directories?.root)return res.sendStatus(403)
  const ticket=req.get('X-Memoir-Request')
  if(!ticket)return res.sendStatus(400)
  try{
   const host=await import(pathToFileURL(join(process.cwd(),'src/endpoints/backends/chat-completions.js')).href)
   req.body=await call(join(req.user.directories.root,'.st-memoir'),req.body,true,ticket)
   if(req.body.stream)res.set('Content-Type','text/event-stream; charset=utf-8')
   req.url='/generate'
   return host.router(req,res,next)
  }catch{
   if(!res.headersSent)res.status(400).json({error:'酒馆原生生成路由不可用或任务已过期，请检查酒馆版本并重试'})
  }
 })
 router.post('/rpc',async(req,res)=>{
  const root=req.user?.directories?.root
  if(!root)return res.status(403).json({error:'缺少酒馆用户目录'})
  res.set('Cache-Control','no-store')
  if(req.body?.action==='serverUpdate'){
   if(!req.user.profile?.admin)return res.status(403).json({error:'仅限管理员'})
   try{return res.json(await update(req.body.mode,req.body.enabled))}
   catch(e){return res.status(400).json({error:e.message})}
  }
  try{res.json(await call(join(root,'.st-memoir'),req.body,!!req.user.profile?.admin))}
  catch(e){res.status(400).json({error:e.message})}
 })
}
export async function exit(){await worker?.terminate()}
