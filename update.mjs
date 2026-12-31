import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {join,resolve} from 'node:path'
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
const dir=fileURLToPath(new URL('./',import.meta.url))
const statePath=join(dir,'.git','memoir-start.json')
const installed=JSON.parse(readFileSync(join(dir,'package.json'),'utf8')).version
const git=async(...args)=>(await promisify(execFile)('git',args,{cwd:dir,timeout:18000,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}})).stdout.trim()
const version=async ref=>JSON.parse(await git('show',ref+':package.json')).version
let info={installed,auto:false},busy=false
function persist(){
 writeFileSync(statePath,JSON.stringify({last:installed,auto:info.auto}))
}
async function verify(){
 if(resolve(await git('rev-parse','--show-toplevel'))!==resolve(dir)||!/^https:\/\/github\.com\/Dont-hele\/ST-Memoir-Server(?:\.git)?\/?$/i.test(await git('remote','get-url','origin')))throw Error('仅支持官方 HTTPS 仓库')
 if(await git('branch','--show-current')!=='main'||await git('status','--porcelain'))throw Error('请保留 main 分支及干净的工作区，本地修改不会被覆盖')
}
export async function update(mode,value){
 if(mode==='status')return info
 if(busy)throw Error('正在检查更新')
 busy=true
 try{
  if(mode==='auto'){
   if(value)await verify()
   info.auto=!!value;persist()
   return info
  }
  if(!['check','download'].includes(mode))throw Error('无效请求')
  await verify()
  await git('fetch','--no-tags','origin','main')
  const head=await git('rev-parse','HEAD'),next=await git('rev-parse','FETCH_HEAD')
  if(head===next){info.message=info.pending?'已下载，重启酒馆后生效':'已是最新版本';return info}
  await git('merge-base','--is-ancestor',head,next)
  const nextVer=await version(next)
  if(!/^\d+\.\d+\.\d+[-.a-z0-9]*$/i.test(nextVer))throw Error('上游版本格式无效')
  info.message='有新版本 '+nextVer
  if(mode==='download'){
   await verify()
   await git('merge','--ff-only',next)
   info.pending=nextVer;info.message='已下载 '+nextVer+'，下次启动生效'
   console.log('[拾忆更新已下载，将于下次启动时生效]')
  }
  return info
 }catch(e){
  info.message=/^[\u4e00-\u9fff]/.test(e.message)?e.message:'更新检查失败，请检查 Git 和网络连接'
  throw Error(info.message)
 }finally{busy=false}
}
export async function announce(){
 let prev={}
 try{
  if(existsSync(statePath))prev=JSON.parse(readFileSync(statePath,'utf8'))
  else if(existsSync(join(dir,'.git'))){
   const entry=await git('reflog','-1','--format=%gs')
   if(/^(pull|merge|fast-forward)/i.test(entry))prev.last=await version('HEAD@{1}')
  }
  info.auto=!!prev.auto
  if(prev.last&&prev.last!==installed)console.log('[拾忆已更新 '+prev.last+'→'+installed+']')
  if(existsSync(join(dir,'.git')))persist()
 }catch{}
 console.log('[拾忆已启动，嘟嘟嘟~]')
 if(info.auto)void update('download').catch(()=>console.warn('[拾忆检查更新失败，已继续使用当前版本]'))
}
