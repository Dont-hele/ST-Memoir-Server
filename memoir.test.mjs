import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {rpc} from './store.mjs'
import {parse,change,empty} from './protocol.mjs'
import {decode,request,nativeBody,nativeTask} from './providers.mjs'
import {recall} from './recall.mjs'
import {init,exit} from './index.mjs'
const text='<Memory><Thing><Floor>1-2</Floor><Tag>人物|小林|主要\n物品|木盒</Tag><Content>小林把木盒交给姐姐。</Content><Detail><Tag>物品|银白莲花</Tag><Content>盒盖刻着银白莲花和一只鹤。</Content></Detail><Detail><Tag>天气|大雾</Tag><Content>当晚雾很大。</Content></Detail></Thing></Memory>'
const makeState=t=>{
 const root=mkdtempSync(join(tmpdir(),'memoir-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 return Object.assign((action,data={})=>rpc(root,{action,chat:'a',...data},true),{root})
}
async function setup(call){
 const {config}=await call('config')
 config.profiles=[{id:'1',kind:'st',model:'fake'}]
 config.assign={small:'1',table:'1',large:'1'}
 await call('save',{config})
 await call('sync',{hashes:['1','2'],alias:'A'})
 return async(kind,output,end=2,chat='a')=>{
  const {id}=await call('start',{chat,kind,end,messages:[]})
  await call('repair',{chat,id,text:output})
  return id
 }
}
test('XML structure and partial preview',()=>{
 const before=text.slice(0,-9)
 assert.throws(()=>parse(before,'small'))
 assert.equal(parse(before,'small',true).length,1)
 assert.equal(parse(text,'small').items[0].details.length,2)
 assert.throws(()=>parse(text+'extra','small'))
})
test('lock and unsafe path',()=>{
 assert.throws(()=>change(empty(),[['UPDATE','人物>__proto__>x','y']]))
 assert.deepEqual(change(empty(),[['UPDATE','时空>城市','A']],['时空']),empty())
})
test('SQLite flow, independent jobs, trace, detail-only hit and offline replay',async t=>{
 const call=makeState(t),run=await setup(call)
 await run('small',text)
 await run('table','<Operations>UPDATE|时空>时间|傍晚</Operations>')
 const state=await call('data')
 assert.deepEqual(state.counts,[1,2,0])
 assert.equal(state.table.时空.时间,'傍晚')
 const r=await call('recall',{query:'银白莲花'})
 assert.match(r.yaml,/银白莲花/)
 assert.match(r.yaml,/小林把木盒/)
 assert.doesNotMatch(r.yaml,/当晚|童年往事|D1|E1/)
 const orig=await call('record')
 assert.equal(orig.chosen[0].details.length,1)
 const floor=await call('trial',{opts:{min:101}})
 assert.equal(floor.chosen[0].fallback,true)
 const trial=await call('trial',{opts:{min:101,floor:0}})
 assert.equal(trial.chosen.length,0)
 assert.equal(trial.standalone.length,1)
 assert.match(trial.yaml,/银白莲花/)
 assert.doesNotMatch(trial.yaml,/总结|小林把木盒/)
 assert.equal((await call('record')).yaml,r.yaml)
})
test('incomplete summary and invalid repair never advance summary',async t=>{
 const call=makeState(t),run=await setup(call)
 await assert.rejects(run('small',text.replace('</Memory>','')))
 assert.equal((await call('status')).until.small,0)
 const [{id}]=await call('logs')
 await call('repair',{id,text})
 await assert.rejects(call('repair',{id,text}))
 assert.deepEqual((await call('data')).counts,[1,2,0])
})
test('branch copies only common history and remains independent',async t=>{
 const call=makeState(t),run=await setup(call)
 await run('small',text)
 await call('sync',{chat:'b',hashes:['1','2','3'],parent:'A',alias:'B'})
 await call('sync',{chat:'c',hashes:['1','x'],parent:'A'})
 await call('sync',{hashes:['1','edited']})
 assert.deepEqual((await call('status')).counts,[0,0,0])
 assert.deepEqual((await call('status',{chat:'b'})).counts,[1,2,0])
 assert.deepEqual((await call('status',{chat:'c'})).counts,[0,0,0])
})
test('reject stale result after edit',async t=>{
 const call=makeState(t);await setup(call)
 const {id}=await call('start',{kind:'small',end:2})
 await call('sync',{hashes:['1','3']})
 await assert.rejects(call('repair',{id,text}))
})
test('Alpha 18 allows 25 summaries plus 30 details in the first event',()=>{
 const rows=Array.from({length:27},(_,i)=>({id:'E'+(i+1),content:'城堡晚宴 第'+i+'幕',tags:[['事件','城堡晚宴']],floors:[i+1]}))
 for(let n=0;n<30;n++)rows.push({id:'D'+n,content:'城堡晚宴服饰'+n,tags:[['事件','城堡晚宴']],parent:'E1'})
 const r=recall({rows,query:'城堡晚宴',opts:{min:1,detail:1}})
 assert.equal(r.chosen.length,25)
 assert.equal(r.chosen.find(e=>e.id==='E1').details.length,30)
 assert.equal(r.budget.tokens,estimate(r.yaml))
 assert.equal(recall({rows,query:'大海'}).chosen.length,0)
})
test('synonyms, support for real vectors and event traversal',()=>{
 const rows=[{id:'E1',content:'船长启航',tags:[['人物','船长','主要']],floors:[1]},{id:'E2',floors:[2],related:[['E1','起因']],tags:[['事件','海上旅途']],content:'海上旅途'}]
 assert.match(recall({rows,query:'老张',dict:'ALIAS|船长|老张'}).yaml,/船长/)
 assert.match(recall({rows,query:'海上旅途'}).yaml,/船长/)
 assert.match(recall({rows,query:'舵手',qv:[1,0],vectors:{E1:[[1,0],[1,0]]}}).yaml,/船长/)
})
test('SSE arbitrary byte boundaries, incomplete stream rejected',async()=>{
 const s='data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\r\n\r\n'
 function stream(str){const buf=Buffer.from(str);return new Response(new ReadableStream({start(c){for(let i=0;i<buf.length;i+=7)c.enqueue(buf.subarray(i,i+7));c.close()}}),{headers:{'content-type':'text/event-stream'}})}
 assert.equal((await decode(stream(s+'data: [DONE]\n\n'),()=>{})).output,text)
 await assert.rejects(decode(stream(s),()=>{}))
})
test('provider response shapes',async()=>{
 for(const [kind,p] of [['openai',{choices:[{message:{content:text}}]}],['anthropic',{content:[{text}]}],['gemini',{candidates:[{content:{parts:[{text}]}}]}]]){
  assert.equal((await decode(Response.json(p),()=>{})).output,text)
  assert.ok(request({kind,model:'x'},'hello').path)
 }
})
test('API keys are not returned and changing host never reuses secret',async t=>{
 const call=makeState(t)
 const {config}=await call('config')
 config.profiles=[{id:'x',kind:'openai',url:'https://example.org',key:'sample-secret'}]
 await call('save',{config})
 const result=await call('config')
 assert.ok(!JSON.stringify(result).includes('sample-secret'))
 result.config.profiles[0].url='https://example.com'
 await assert.rejects(call('save',{config:result.config}))
})
test('worker bridge and auth-scoped storage',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'memoir-worker-'));t.after(async()=>{await exit();rmSync(dir,{recursive:true,force:true})})
 let post
 await init({post:(route,fn)=>{if(route==='/rpc')post=fn}})
 const req={body:{action:'config'},user:{directories:{root:dir},profile:{admin:true}}}
 let r
 await post(req,{set(){},status(){return this},json(x){r=x}})
 assert.equal(r.ver,'0.1.0-alpha.19.1')
})

import {createServer} from 'node:http'
import {setTimeout as wait} from 'node:timers/promises'
async function until(fn){
 for(let i=0;i<160;i++){if(await fn())return;await wait(10)}
 assert.fail('Timeout waiting for test server')
}
test('local HTTP stream shows a preview before commit, builds multi-vectors and replays offline',async t=>{
 const call=makeState(t),{config}=await call('config')
 const paths=[],inputs=[]
 let reply=text,release
 const server=createServer(async(req,res)=>{
  let body=''
  for await(const chunk of req)body+=chunk
  const b=JSON.parse(body)
  paths.push(req.url)
  if(req.url==='/v1/embeddings'){
   inputs.push(b.input)
   res.setHeader('content-type','application/json')
   res.end(JSON.stringify({data:b.input.map((s,index)=>({index,embedding:s.includes('莲花')?[1,0]:[0,1]}))}))
   return
  }
  res.setHeader('content-type','text/event-stream')
  const frame=content=>'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n'
  res.write(frame(reply.slice(0,-9)))
  release=()=>res.end(frame(reply.slice(-9))+'data: [DONE]\n\n')
 })
 server.listen(0,'127.0.0.1')
 await new Promise(resolve=>server.once('listening',resolve))
 t.after(()=>{server.closeAllConnections();server.close()})
 const url='http://127.0.0.1:'+server.address().port+'/v1'
 config.profiles=[{id:'g',url,kind:'openai',model:'g'},{id:'v',url,kind:'embed',model:'v'}]
 config.assign={small:'g',embedding:'v'}
 await call('save',{config})
 await call('sync',{hashes:['one','two']})
 async function start(input){
  const job=await call('start',input)
  const b=nativeBody(call.root,job.native.ticket,job.native.args)
  const consume=async()=>{
   const res=await fetch(b.custom_url+'/chat/completions',{method:'POST',body:JSON.stringify(b)})
   const data=await decode(res,text=>void call('progress',{id:job.id,text}))
   await call('repair',{id:job.id,text:data.output,fromProvider:true})
  }
  void consume()
  return job
 }
 const {id}=await start({kind:'small',end:2,messages:[]})
 await until(async()=> (await call('log',{id})).preview.length===1)
 assert.equal((await call('status')).until.small,0)
 release()
 await until(async()=> (await call('status')).index==='向量已就绪')
 const r=await call('recall',{query:'银白莲花'})
 assert.match(r.yaml,/银白莲花/)
 assert.equal((await call('trial',{opts:{}})).yaml,r.yaml)
 assert.deepEqual(paths,['/v1/chat/completions','/v1/embeddings','/v1/embeddings'])
 reply=text.replaceAll('银白莲花','黑色枫叶')
 release=null
 const redo=await start(redoArgs(1,2))
 await until(()=>release)
 release()
 await until(async()=> (await call('log',{id:redo.id})).status==='review')
 assert.equal(inputs.length,2)
 await call('applyRedo',{id:redo.id,revision:0})
 await until(async()=> (await call('status')).index==='向量已就绪')
 assert.deepEqual(inputs[2],['物品 黑色枫叶','盒盖刻着黑色枫叶和一只鹤。'])
 assert.match((await call('recall',{query:'黑色枫叶'})).yaml,/黑色枫叶/)
 await call('undoRedo',{id:redo.id,revision:1})
 assert.match((await call('recall',{query:'银白莲花'})).yaml,/银白莲花/)
})
test('offline demo independent of current chat and real record',async t=>{
 const call=makeState(t)
 const demo=await call('demo')
 assert.equal(demo.chosen.length,1)
 assert.equal(demo.chosen[0].details.length,1)
 assert.doesNotMatch(demo.yaml,/末班车|停航/)
 assert.equal(await call('record'),null)
})
test('manual edit, race protection, log clearing and recovery of invalidated records',async t=>{
 const call=makeState(t),run=await setup(call)
 await run('small',text)
 const previous=(await call('data')).rows[0]
 const edit={id:previous.id,previous,tags:previous.tags,content:'改过的内容'}
 await call('edit',edit)
 await assert.rejects(call('edit',edit))
 await call('clearLogs')
 assert.equal((await call('logs')).length,0)
 assert.equal((await call('data')).rows[0].content,edit.content)
 await call('sync',{hashes:['one']})
 assert.equal((await call('archive')).batches[0].payload[0].content,edit.content)
})
test('same source similarity penalty is lifted for complete retelling',()=>{
 const rows=['。','！'].map((x,i)=>({id:'E'+i,tags:[['地点','城堡']],content:'城堡晚宴在露台中央的圆桌旁举行'+x,floors:[1,2]}))
 const vectors={E0:[[1,0],[1,0]],E1:[[1,0],[1,0]]}
 const run=query=>recall({rows,query,vectors,opts:{min:1}})
 assert.equal(run('城堡晚宴').chosen[1].deduction,3)
 assert.equal(run('城堡晚宴的完整经过').chosen[1].deduction,0)
})

import {validateRules,cleanInputs,transform,cleanOutput} from './rules.mjs'
function rule(mode,pattern,options={}){
 return {name:mode,mode,enabled:true,pattern,flags:'g',replacement:'',stages:['small','table','query'],sources:['ai'],...options}
}
const keep=rule('extract','<正文>([\\s\\S]*?)</正文>')
const remove=rule('remove','<status>[\\s\\S]*?</status>')
const example='题外话<正文>前<status>晴</status>后</正文>尾注'
test('global exclusions run AFTER card extraction, regardless of sort order; replace always last',async t=>{
 const call=makeState(t)
 const result=await call('testRules',{global:[
  rule('replace','前后',{replacement:'结果'}),
  rule('remove','题外话|<正文>|</正文>'),remove
 ],local:[keep],text:example,speaker:'ai',stage:'small'})
 assert.equal(result.text,'结果')
 assert.deepEqual(result.steps.map(s=>s.mode),['extract','merge','remove','remove','replace'])
})
test('retention unions overlapping ranges in source order, handles multiple matches and whole-tag opt-in',async()=>{
 const text='外<正文>甲乙丙</正文>尾<旁>丁</旁><正文>甲乙丙</正文>'
 const [a]=await transform([rule('extract','<旁>(.*?)</旁>'),rule('extract','甲乙'),keep,keep],'small',[{text,speaker:'ai'}])
 assert.equal(a.text,'甲乙丙\n丁\n甲乙丙')
 const [b]=await transform([{...keep,whole:true}],'small',[{text,speaker:'ai'}])
 assert.equal(b.text,'<正文>甲乙丙</正文>\n<正文>甲乙丙</正文>')
})
test('no retention hit fails closed, explicitly enabled fallback still runs exclusions',async()=>{
 const msg={floor:8,speaker:'ai',text:'原文<status>尾</status>'}
 await assert.rejects(cleanInputs([keep],'small',[msg]),/第 8 楼/)
 assert.equal((await cleanInputs([{...keep,fallback:true},remove],'small',[msg]))[0].text,'原文')
 assert.equal((await cleanInputs([keep],'query',[msg]))[0].text,'')
 assert.equal((await cleanInputs([keep],'table',[{...msg,speaker:'user'}]))[0].text,msg.text)
 assert.equal((await cleanInputs([remove],'table',[msg]))[0].text,'原文')
 assert.equal((await cleanInputs([{...remove,enabled:false}],'table',[msg]))[0].text,msg.text)
 assert.throws(()=>validateRules([rule('extract','[')]))
})
test('clean prompts before dispatch, isolate per card, snapshot output rules, prevent stale saves',async t=>{
 const call=makeState(t)
 await setup(call)
 const scope='c:A/',rules=await call('rules',{scope})
 const output=rule('extract','<result>([\\s\\S]*?)</result>',{stages:['output']})
 const saved=await call('saveRules',{scope,...rules,global:[remove],local:[keep,output]})
 await assert.rejects(call('saveRules',{scope,...rules}))
 assert.equal((await call('rules',{scope:'c:B/'})).local.length,0)
 const messages=[{floor:1,name:'甲',speaker:'ai',text:example},{floor:2,name:'乙',speaker:'user',text:'用户原文'}]
 const job=await call('start',{scope,kind:'small',end:2,messages})
 assert.match(job.prompt,/前后/)
 assert.match(job.prompt,/用户原文/)
 assert.doesNotMatch(job.prompt,/status|题外话|尾注/)
 assert.equal(messages[0].text,example)
 const query=await call('cleanQuery',{scope,messages})
 assert.equal(query.messages[0].text,'前后')
 await call('saveRules',{scope,...saved,global:[],local:[rule('replace','木盒',{replacement:'测试词',stages:['output']})]})
 await call('repair',{id:job.id,text:'注释<result>'+text+'</result>',fromProvider:true})
 const log=await call('log',{id:job.id})
 assert.equal(log.output,text)
 assert.match(log.originalOutput,/注释/)
 await assert.rejects(call('start',{scope,kind:'large',end:2}),/任务类型/)
 assert.match((await call('data')).rows[0].content,/木盒/)
 await assert.rejects(call('recall',{scope,rulesVersion:saved.rulesVersion,query:'前后'}))
})
test('unmatched retention does not create jobs or advance floors',async t=>{
 const call=makeState(t)
 await setup(call)
 await call('saveRules',{...await call('rules'),global:[keep]})
 await assert.rejects(call('start',{kind:'table',end:2,messages:[{floor:1,text:'只有尾注',speaker:'ai'}]}),/第 1 楼/)
 assert.equal((await call('logs')).length,0)
 assert.equal((await call('status')).until.table,0)
})
test('empty processed output rejected; manual repair never re-runs output rule',async t=>{
 const call=makeState(t)
 await setup(call)
 const outputRules=[{...keep,stages:['output']}]
 await assert.rejects(cleanOutput({outputRules},'bad'))
 await call('saveRules',{...await call('rules'),global:outputRules})
 const {id}=await call('start',{kind:'small',end:2,messages:[]})
 await assert.rejects(call('repair',{id,text,fromProvider:true}))
 assert.equal((await call('status')).until.small,0)
 await call('repair',{id,text})
 assert.equal((await call('status')).until.small,2)
})
const presets=[{id:'p1',name:'只留正文',rules:[remove,keep]},{id:'p2',name:'正文和状态',rules:[keep]}]
test('named presets independently clean table and summary prompts and keep source and legacy rules',async t=>{
 const call=makeState(t)
 await setup(call)
 const scope='c:A/',initial=await call('rules',{scope})
 const global=[rule('replace','前',{replacement:'全局'})]
 await call('saveRules',{scope,...initial,global,presets,bindings:{table:'p2',small:'p1',large:'off'}})
 const messages=[{floor:1,name:'甲',speaker:'ai',text:example},{floor:2,name:'乙',speaker:'user',text:'用户原文'}]
 const table=await call('start',{scope,kind:'table',end:2,messages})
 assert.match(table.prompt,/前<status>晴<\/status>后/)
 assert.doesNotMatch(table.prompt,/题外话|尾注/)
 const small=await call('start',{scope,kind:'small',end:2,messages})
 assert.match(small.prompt,/前后/)
 assert.doesNotMatch(small.prompt,/题外话|status|尾注/)
 assert.match(small.prompt,/用户原文/)
 assert.equal(messages[0].text,example)
 assert.equal((await call('cleanQuery',{scope,messages})).messages[0].text,'') // replacement alone cannot extract an AI summary
 const before=await call('rules',{scope})
 await call('saveRules',{scope,...before,bindings:{...before.bindings,summaryRegex:{pattern:keep.pattern,flags:'g'}}})
 assert.match((await call('cleanQuery',{scope,messages})).messages[0].text,/全局/)
 const draft=await call('rules',{scope})
 for(const [stage,expected] of [['table','前<status>晴</status>后'],['small','前后']]){
  assert.equal((await call('testRules',{...draft,stage,speaker:'ai',text:example})).text,expected)
 }
})
test('card bindings override global, survive rename and protect against dangling references',async t=>{
 const call=makeState(t),scope='c:A/',other='g:B/'
 const read=scope=>call('rules',{scope})
 await call('saveRules',{...await read(scope),scope,presets,bindings:{query:'p1'},localBindings:{query:'p2'}})
 const messages=[{text:example,speaker:'ai'}],query=async scope=>(await call('cleanQuery',{scope,messages})).messages[0].text
 assert.equal(await query(scope),'前<status>晴</status>后')
 assert.equal(await query(other),'前后')
 const draft=await read(other)
 await assert.rejects(call('saveRules',{...draft,scope:other,presets:presets.slice(0,1)}),/其他角色卡/)
 await assert.rejects(call('saveRules',{...draft,scope:other,bindings:{small:'p9'}}),/重新选择/)
 await assert.rejects(call('saveRules',{...draft,scope:other,presets:[presets[0],{...presets[1],name:presets[0].name}]}),/不重复/)
 draft.presets[1].name='改名'
 await call('saveRules',{...draft,scope:other,localBindings:{query:'off'}})
 assert.equal((await read(scope)).presets[1].name,'改名')
 assert.equal(await query(scope),'前<status>晴</status>后')
 assert.equal(await query(other),'') // disabled AI extraction must not forward the raw message
 await call('saveRules',{...await read(scope),scope,presets:presets.slice(0,1),localBindings:{}})
 assert.equal(await query(scope),'前后')
})
const history=n=>({hashes:Array.from({length:n},(_,i)=>String(i+1))})
test('custom offsets shift only triggers; 22, 42 and 62 each cover exactly twenty floors',async t=>{
 const call=makeState(t)
 await setup(call)
 assert.deepEqual((await call('config')).config.delay,{table:0,small:0})
 const period={table:7,small:20},delay={table:3,small:2}
 await call('saveSchedule',{period,delay})
 assert.deepEqual((await call('config')).config.delay,delay)
 for(const end of [20,40,60]){
  const start=end-19
  const before=await call('sync',history(end+1))
  assert.equal(before.plan.small.trigger,end+2)
  assert.equal(before.plan.small.ready,false)
  const batch={kind:'small',start,end,scheduled:true}
  await assert.rejects(call('start',batch),/触发/)
  const at=await call('sync',history(end+2))
  assert.equal(at.plan.small.ready,true)
  assert.equal(at.plan.small.count,1)
  assert.equal(at.plan.small.start,start)
  assert.equal(at.plan.small.end,end)
  assert.equal(at.plan.table.count,Math.floor((end+2-3)/7))
  const job=await call('start',batch)
  const again=await call('start',batch)
  assert.deepEqual(again,{id:job.id})
  await call('repair',{id:job.id,text:text.replace('1-2',start+'-'+end)})
  const after=await call('status')
  assert.equal(after.until.small,end)
  assert.equal(after.plan.small.trigger,end+22)
 }
})
test('no cumulative drift on manual partial batch or period change, offsets are independent',async t=>{
 const call=makeState(t),run=await setup(call)
 await run('small',text)
 const period={small:6,table:4},delay={small:9,table:0}
 await call('saveSchedule',{period,delay})
 const first=await call('sync',history(14))
 assert.equal(first.plan.small.start,3)
 assert.equal(first.plan.small.end,6)
 assert.equal(first.plan.small.ready,false)
 assert.equal(first.plan.table.count,3)
 const next=await call('sync',history(21))
 assert.equal(next.plan.small.count,2)
 for(const bad of [-1,0.5,null,'2'])await assert.rejects(call('saveSchedule',{period,delay:{...delay,table:bad}}),/顺延/)
 await assert.rejects(call('saveSchedule',{period:{...period,table:0},delay}),/周期/)
 const {config}=await call('config')
 delete config.period;delete config.delay
 await call('save',{config})
 assert.deepEqual((await call('config')).config.delay,delay)
 assert.deepEqual((await call('config')).config.period,period)
})
async function progressArgs(call,kind,target){
 const {until,revision,len}=await call('status')
 return {until,revision,len,kind,target}
}
test('rewind whole batches, preserve table and allow one undo',async t=>{
 const call=makeState(t),run=await setup(call)
 await call('sync',history(87))
 for(const end of [20,40,60,80])await run('small',text.replace('1-2',(end-19)+'-'+end),end)
 await run('table','<Operations>UPDATE|时空>时间|傍晚</Operations>',80)
 const before=await call('data')
 const args=await progressArgs(call,'small',70)
 const preview=await call('previewProgress',args)
 assert.equal(preview.target,60)
 assert.deepEqual(preview.effects,{small:1})
 assert.deepEqual((await call('data')).rows,before.rows)
 await assert.rejects(call('setProgress',{...args,confirmed:70}),/确认/)
 await call('setProgress',{...args,confirmed:60})
 const status=await call('status')
 assert.deepEqual(status.until,{small:60,table:80})
 assert.equal(status.plan.small.start,61)
 assert.equal(status.canUndo,true)
 assert.deepEqual(status.covered,[[1,60]])
 assert.deepEqual(status.counts,[3,6,0])
 assert.deepEqual((await call('data')).table,before.table)
 await assert.rejects(call('setProgress',{...args,confirmed:60}))
 await call('undoProgress',await progressArgs(call))
 const restored=await call('data')
 assert.deepEqual(restored.rows,before.rows)
 assert.deepEqual(restored.until,before.until)
 assert.equal(restored.canUndo,false)
})
test('skips are never summary coverage, even after the next batch or a fork',async t=>{
 const call=makeState(t),run=await setup(call)
 await call('sync',{...history(60),alias:'A'})
 await run('small',text.replace('1-2','1-20'),20)
 await call('setProgress',{...await progressArgs(call,'small',40),confirmed:40})
 await run('small',text.replace('1-2','41-60'),60)
 const state=await call('status')
 assert.deepEqual(state.covered,[[1,20],[41,60]])
 assert.equal(state.canUndo,false)
 await assert.rejects(call('undoProgress',await progressArgs(call)))
 await assert.rejects(call('start',{kind:'large',end:60}),/任务类型/)
 const forked=await call('sync',{chat:'b',...history(60),parent:'A'})
 assert.deepEqual(forked.covered,state.covered)
 assert.deepEqual((await call('recall',{query:'木盒'})).covered,state.covered)
 await call('setProgress',{...await progressArgs(call,'small',20),confirmed:20})
 assert.equal((await call('status')).plan.small.start,21)
 assert.equal((await call('status',{chat:'b'})).until.small,60)
})
test('reject concurrent and invalid progress edits, restore table snapshot after undo',async t=>{
 const call=makeState(t)
 await setup(call)
 const args=await progressArgs(call,'table',0)
 for(const n of [-1,3,1.2,null])await assert.rejects(call('previewProgress',{...args,target:n}),/整数/)
 await assert.rejects(call('previewProgress',{...args,kind:'large',target:1}),/整数/)
 const job=await call('start',{kind:'table',end:2})
 await assert.rejects(call('previewProgress',{...args,target:1}),/执行/)
 await call('repair',{id:job.id,text:'<Operations>UPDATE|时空>时间|傍晚</Operations>'})
 await assert.rejects(call('previewProgress',args),/进度/)
 const value={时空:{时间:'清晨'},剧情追踪:{}}
 await call('table',{value,previous:(await call('data')).table})
 const change=await progressArgs(call,'table',0)
 assert.equal((await call('previewProgress',change)).effects.manual,1)
 await call('setProgress',{...change,confirmed:0})
 assert.deepEqual((await call('data')).table,empty())
 await call('undoProgress',await progressArgs(call))
 assert.deepEqual((await call('data')).table,value)
})

const redoArgs=(start,end,revision=0)=>({
 kind:'small',redo:true,start,end,revision,
 messages:Array.from({length:end-start+1},(_,i)=>({floor:start+i,speaker:'ai',text:'素材'+(start+i)}))
})
const thing=(source,content,link)=>'<Thing><Floor>'+source+'</Floor><Tag>事件|旅途</Tag><Content>'+content+'</Content>'+(link?'<Related>'+link+'|起因</Related>':'')+'</Thing>'
const memory=(...items)=>'<Memory>'+items.join('')+'</Memory>'
test('track active plots in table only, remove resolved plots, never schedule a third task',async t=>{
 const call=makeState(t),run=await setup(call)
 const {config}=await call('config')
 assert.deepEqual(Object.keys(config.assign).sort(),['small','table'])
 await call('sync',history(130))
 const job=await call('start',{kind:'table',end:10})
 assert.match(job.prompt,/剧情追踪>线名>字段/)
 await call('repair',{id:job.id,text:'<Operations>INSERT|剧情追踪>寻人>未决事项|松烟失踪</Operations>'})
 const s=await call('status')
 assert.equal(s.counts[2],1)
 assert.deepEqual(Object.keys(s.plan),['table','small'])
 const out=await call('recall',{query:'松烟'})
 assert.match(out.table,/松烟失踪/)
 assert.equal(out.yaml,'')
 await run('table','<Operations>ARCHIVE|剧情追踪>寻人</Operations>',20)
 assert.equal((await call('status')).counts[2],0)
 assert.throws(()=>parse('<Storyline></Storyline>','large'))
})
test('redo middle range, no future leakage, review updates references and one undo restores originals',async t=>{
 const call=makeState(t),run=await setup(call)
 await call('sync',history(107))
 await run('small',memory(thing('1-60','从前')),60)
 await run('small',memory(thing('61-69','旧线索'),thing('70-80','保留的线索')),80)
 const [past,a,b]=(await call('data')).rows
 await run('small',memory(thing('81-90','后文',a.id),thing('91-100','结局',b.id)),100)
 await run('table','<Operations>UPDATE|剧情追踪>寻人>当前进展|已经出发</Operations>',100)
 await call('saveSchedule',{period:{table:9,small:13},delay:{table:0,small:1}})
 const orig=await call('data')
 await call('recall',{query:'旧线索'})
 await assert.rejects(call('start',redoArgs(61,79)),/批次/)
 await assert.rejects(call('start',{...redoArgs(61,80),messages:[]}),/完整/)
 const job=await call('start',redoArgs(61,80))
 assert.match(job.prompt,/从前/)
 assert.doesNotMatch(job.prompt,/旧线索|后文|结局|已经出发/)
 await assert.rejects(call('repair',{id:job.id,text:memory(thing('61-78','不完整')).slice(0,-1)}),/不完整|模块外/)
 await assert.rejects(call('repair',{id:job.id,text:memory(thing('61-80','引用自己',a.id))}),/引用/)
 assert.deepEqual((await call('data')).rows,orig.rows)
 await call('repair',{id:job.id,text:memory(thing('61-69','新线索',past.id),thing('70-80','保留的线索'))})
 const review=await call('log',{id:job.id})
 assert.equal(review.status,'review')
 assert.deepEqual(Object.keys(review.review.targets),[a.id])
 const newId=review.review.after[0].id
 assert.deepEqual((await call('data')).rows,orig.rows)
 const args={id:job.id,revision:0}
 await assert.rejects(call('applyRedo',args),/选择/)
 await assert.rejects(call('applyRedo',{...args,links:{[a.id]:past.id}}),/选择/)
 assert.ok(await call('record'))
 await call('applyRedo',{...args,links:{[a.id]:newId}})
 assert.equal(await call('record'),null)
 await assert.rejects(call('applyRedo',args))
 const next=await call('data')
 assert.deepEqual(next.rows[0],past)
 assert.deepEqual(next.rows[2],b)
 assert.deepEqual(next.rows[3],{...orig.rows[3],related:[[newId,'起因']]})
 assert.deepEqual(next.rows[4],orig.rows[4])
 for(const key of ['table','covered','until','counts'])assert.deepEqual(next[key],orig[key])
 assert.match((await call('recall',{query:'旅途 新线索'})).yaml,/新线索/)
 assert.equal((await call('status')).plan.small.start,101)
 await call('undoRedo',{id:job.id,revision:next.revision})
 assert.deepEqual((await call('data')).rows,orig.rows)
 await assert.rejects(call('undoRedo',{id:job.id,revision:2}))
})
test('redo handles different slice counts, clears removed details and protects stale reviews',async t=>{
 const call=makeState(t),run=await setup(call)
 await run('small',text)
 await call('sync',history(4))
 const [old]=(await call('data')).rows
 await run('small',memory(thing('3-4','后来的事',old.id)),4)
 const output=memory(thing('1','春天'),thing('2','夏天'))
 const make=async()=>{
  const {id}=await call('start',redoArgs(1,2))
  await call('repair',{id,text:output})
  return {id,revision:0,links:{[old.id]:null}}
 }
 const first=await make()
 await call('discardRedo',first)
 await assert.rejects(call('applyRedo',first))
 assert.equal((await call('data')).rows.length,4)
 const stale=await make()
 const ok=await make()
 await call('applyRedo',ok)
 const data=await call('data')
 assert.deepEqual(data.rows.map(r=>r.content),['春天','夏天','后来的事'])
 assert.deepEqual(data.rows[2].related,[])
 await assert.rejects(call('applyRedo',stale))
 await call('sync',history(6))
 const newJob=await call('start',redoArgs(1,2,data.revision))
 await call('repair',{id:newJob.id,text})
 await run('small',memory(thing('5-6','结尾')),6)
 await assert.rejects(call('applyRedo',{id:newJob.id,revision:data.revision}),/进度/)
 assert.equal((await call('data')).undoRedo,null)
})

const native=(sources,hashes=Array.from(sources,(_,i)=>String(i)))=>({
 native:true,sources,hashes,legacyFloors:[...sources].flatMap((x,i)=>'au'.includes(x)?[i]:[]),
})
const rawInputs=(floors,user=[])=>floors.map(floor=>({floor,name:'甲',speaker:user.includes(floor)?'user':'ai',text:'正文'+floor}))
test('native #0 to #666: no compressed numbering, source switches preserve holes and filter before generation',async t=>{
 const call=makeState(t)
 await setup(call)
 const scope='card/'
 const rules=await call('rules',{scope})
 await call('saveRules',{...rules,scope,bindings:{'omit:small':true,'comment:table':true}})
 const payload={...native('auscxa'+'a'.repeat(661)),scope,legacyFloors:Array.from({length:87},(_,i)=>i+580)}
 const s=await call('sync',payload)
 assert.equal(s.len,666)
 assert.equal(s.plan.small.count,33)
 assert.equal(s.plan.small.start,0)
 assert.equal(s.plan.small.end,20)
 assert.deepEqual(s.policies.query,{ai:true,user:true,system:false,comment:false})
 const args={scope,revision:s.revision,rulesVersion:s.rulesVersion,kind:'small',end:5,start:0}
 await assert.rejects(call('start',{...args,messages:rawInputs([0,1,5],[1])}),/来源/)
 const {id,prompt}=await call('start',{...args,messages:rawInputs([0,5])})
 assert.match(prompt,/正文0/)
 assert.doesNotMatch(prompt,/正文1|正文2|正文3/)
 await call('repair',{id,text:memory(thing('0','相关剧情'),thing('99','另一件事').replace('<Floor>99</Floor>',''))})
 const data=await call('data')
 assert.deepEqual(data.covered,[[0,5]])
 assert.deepEqual(data.rows.map(r=>r.floors),[[0,5],[0,5]])
 assert.equal(data.until.small,5)
 const table=await call('start',{...args,kind:'table',messages:rawInputs([0,1,3,5],[1])})
 assert.match(table.prompt,/正文3/)
 assert.match(table.prompt,/正文1/)
 assert.doesNotMatch(table.prompt,/正文2/)
 await call('repair',{id:table.id,text:'<Operations>NOOP</Operations>'})
 const redo=await call('start',{...args,redo:true,messages:rawInputs([0,5])})
 await call('repair',{id:redo.id,text:memory(thing('0,5','更新剧情'))})
 await call('applyRedo',{id:redo.id,revision:s.revision})
 assert.deepEqual((await call('data')).covered,data.covered)
})
test('user-only presets, independent overrides, test preview and query operate on the same sources',async t=>{
 const call=makeState(t),scope='角色/'
 await setup(call)
 const preset={id:'p_user',name:'用户正文',userOnly:true,rules:[rule('extract','<u>(.*?)</u>',{sources:['user']})]}
 const flags={rawOpening:false,small:'p1','user:small':'p_user','omit:query':true,'system:table':true}
 const settings={...await call('rules',{scope}),scope,presets:[...presets,preset],bindings:flags,localBindings:{'omit:query':false,'user:query':'p_user'}}
 await call('saveRules',settings)
 const s=await call('sync',{...native('au'),scope})
 const messages=[{floor:0,speaker:'ai',text:example},{floor:1,speaker:'user',text:'外面<u>里面</u>'}]
 const {prompt}=await call('start',{scope,kind:'small',end:1,messages,rulesVersion:s.rulesVersion})
 assert.match(prompt,/前后/)
 assert.match(prompt,/里面/)
 assert.doesNotMatch(prompt,/外面|题外话/)
 assert.equal((await call('cleanQuery',{scope,messages})).messages[1].text,'里面')
 assert.equal((await call('cleanQuery',{messages})).messages.length,1)
 assert.equal((await call('testRules',{...settings,localBindings:{},stage:'query',...messages[1]})).excluded,true)
 assert.equal((await call('testRules',{...settings,stage:'query',...messages[1]})).text,'里面')
 assert.equal(s.policies.table.system,true)
 assert.equal(s.policies.table.comment,false)
 assert.equal(s.policies.small.system,false)
})
test('excluded-only batch advances without a model, hides nothing and can be rewound to #0',async t=>{
 const call=makeState(t)
 await setup(call)
 const s=await call('sync',native('csx'))
 const job=await call('start',{kind:'small',end:2,messages:[],rulesVersion:s.rulesVersion})
 assert.equal(job.prompt,undefined)
 assert.equal((await call('log',{id:job.id})).skipped,true)
 const after=await call('status')
 assert.deepEqual(after.covered,[])
 assert.equal(after.until.small,2)
 await call('setProgress',{...await progressArgs(call,'small',-1),confirmed:-1})
 assert.equal((await call('status')).plan.small.start,0)
})
test('migrate compressed floors once and preserve source gaps, branch and edit boundaries',async t=>{
 const call=makeState(t),run=await setup(call)
 await run('small',text)
 const raw={...native('aaaaa',['0','1','hidden','2','end']),legacyFloors:[1,3,4],alias:'A'}
 const s=await call('sync',raw)
 assert.deepEqual(s.covered,[[1,3]])
 assert.equal(s.until.small,3)
 assert.deepEqual((await call('data')).rows[0].floors,[1,3])
 const second=await call('sync',{...raw,legacyFloors:[0,1,2,3,4]})
 assert.equal(second.revision,s.revision)
 assert.deepEqual(second.covered,s.covered)
 const branch=await call('sync',{...raw,chat:'branch',alias:'child',parent:'A',hashes:['0','1','hidden','2','edited']})
 assert.deepEqual(branch.covered,s.covered)
 const shorter=await call('sync',{...raw,hashes:['0','1','hidden','edit','end']})
 assert.equal(shorter.until.small,-1)
 assert.equal((await call('data',{chat:'branch'})).rows.length,3)
 await assert.rejects(call('sync',history(5)),/更新/)
})

test('query regex runs on the original AI copy, applies exclusions and falls back per message only',async t=>{
 const call=makeState(t),scope='g:story/'
 await setup(call)
 const global=[rule('remove','<!--[\\s\\S]*?-->',{sources:['user','ai']})]
 const bindings={summaryRegex:{pattern:'【摘】([\\s\\S]*?)【止】',flags:'g'},small:'p2',aiCount:3}
 const draft={...await call('rules',{scope}),scope,presets,global,bindings,localBindings:{small:'p1',bodyFallback:true}}
 await call('saveRules',draft)
 const messages=[
  {speaker:'user',text:'不应出现'},
  {speaker:'ai',text:'旧摘要【摘】过时【止】'},
  {speaker:'ai',text:example+'【摘】夜爬<!--草稿-->【止】\n【摘】十二楼【止】'},
  {speaker:'ai',text:example+'【摘】  <!--注释--> 【止】'},
  {speaker:'ai',text:'禁止泄露原文'},
  {speaker:'user',text:'谁？<!--注释-->'},
 ]
 const query=async scope=>(await call('cleanQuery',{scope,messages})).messages.map(m=>m.text)
 assert.deepEqual(await query(scope),['夜爬\n十二楼','前后','','谁？'])
 assert.deepEqual(await query('c:other/'),['夜爬\n十二楼','','','谁？'])
 const test=i=>call('testRules',{...draft,stage:'query',...messages[i]})
 assert.equal((await test(2)).via,'AI 摘要')
 assert.equal((await test(3)).via,'小总结正文')
 assert.equal((await test(4)).via,'跳过')
 const saved=await call('rules',{scope})
 await call('saveRules',{...saved,scope,localBindings:{query:'p1',bodyFallback:true,aiCount:1,userCount:0}})
 assert.deepEqual(await query(scope),[''])
 const special=[{speaker:'ai',text:example+'【摘】独立匹配【止】'}]
 assert.equal((await call('cleanQuery',{scope,messages:special})).messages[0].text,'独立匹配')
 await assert.rejects(call('cleanQuery',{scope,messages,rulesVersion:saved.rulesVersion}),/改变/)
})
test('query count defaults and validation, disabled or absent extractors and empty queries fail closed',async t=>{
 const call=makeState(t),scope='c:one/'
 await setup(call)
 const state=await call('sync',{scope,...native('au')})
 assert.deepEqual(state.queryWindow,{ai:1,user:1})
 const base=await call('rules',{scope})
 for(const bindings of [{userCount:1.2},{aiCount:21},{userCount:-1},{bodyFallback:1},{summaryRegex:{pattern:'(',flags:'g'}},{summaryRegex:{pattern:'a',flags:'gg'}}]){
  await assert.rejects(call('saveRules',{scope,...base,bindings}))
 }
 const messages=[{speaker:'ai',text:'不准发送'},{speaker:'user',text:'用户'}]
 const get=async()=>(await call('cleanQuery',{scope,messages})).messages.map(m=>m.text)
 assert.deepEqual(await get(),['','用户'])
 await call('saveRules',{...base,scope,bindings:{bodyFallback:true},global:[{...keep,fallback:true}]})
 assert.deepEqual(await get(),['','用户'])
 const result=await call('recall',{scope,query:'',rulesVersion:(await call('rules',{scope})).rulesVersion})
 assert.equal(result.yaml,'')
 assert.equal(typeof result.table,'string')
 assert.equal(await call('record'),null)
})

test('builtins remain read only, independent selectors, stale writes, custom task dispatch and reset',async t=>{
 const call=makeState(t)
 await setup(call)
 const read=()=>call('promptPlans')
 const first=await read()
 const builtin=first.builtins.find(p=>p.id==='natural')
 assert.equal(first.active.small,'natural')
 assert.match(builtin.text,/不预设数量/)
 assert.match(builtin.text,/80 个汉字/)
 const custom={id:'p1',task:'small',name:'个人小总结',text:'只记录事件 {{start}} 至 {{end}}'}
 for(const bad of [{id:'classic'},{name:builtin.name},{task:'invalid'},{text:'  '}]){
  await assert.rejects(call('savePromptPlans',{...first,custom:[{...custom,...bad}]}))
 }
 const draft={...first,builtins:[],active:{...first.active,small:'p1'},custom:[custom]}
 await call('savePromptPlans',draft)
 await assert.rejects(call('savePromptPlans',first),/别处/)
 const after=await read()
 assert.deepEqual(after.builtins,first.builtins)
 await assert.rejects(call('savePromptPlans',{...after,custom:[]}),/有效/)
 await assert.rejects(call('savePromptPlans',{...after,active:{...after.active,table:'p1'}}),/有效/)
 const {config}=await call('config')
 config.extra.small='补充说明'
 await call('save',{config})
 const s=await call('start',{kind:'small',end:2,messages:[]})
 assert.match(s.prompt,/^只记录事件 1 至 2\n补充说明\n\{"prior"/)
 assert.equal((await call('log',{id:s.id})).planName,'个人小总结')
 await call('repair',{id:s.id,text})
 const table=await call('start',{kind:'table',end:2,messages:[]})
 assert.match(table.prompt,/【增量填表】/)
 await call('repair',{id:table.id,text:'<Operations>NOOP</Operations>'})
 await call('savePromptPlans',{...after,active:first.active,custom:[]})
 const redo=await call('start',redoArgs(1,2))
 assert.match(redo.prompt,/自然分片/)
 assert.doesNotMatch(redo.prompt,/\{\{start\}\}/)
})
test('sampling controls retain zero, support aliases and honor task overrides without a timeout or budget',async t=>{
 const call=makeState(t)
 await setup(call)
 const {config}=await call('config')
 Object.assign(config.profiles[0],{temperature:0,top_k:30,top_p:0.9,timeout:22})
 config.overrides={small:{max:9000,topK:0,topP:0.5,timeout:80,stream:false}}
 config.options.budget=1
 await call('save',{config})
 const saved=(await call('config')).config
 assert.equal(saved.profiles[0].timeout,undefined)
 assert.equal(saved.overrides.small.timeout,undefined)
 assert.equal(saved.options.budget,undefined)
 const job=await call('start',{kind:'small',end:2,messages:[]})
 assert.deepEqual(job.sampling,{temperature:0,top_k:0,top_p:0.5})
 assert.equal(job.max,9000)
 assert.equal(job.stream,false)
 const tab=await call('start',{kind:'table',end:2,messages:[]})
 assert.deepEqual(tab.sampling,{temperature:0,top_k:30,top_p:.9})
 for(const bad of [{max:0},{temperature:-1},{topP:1.01},{topK:1.5},{batch:33},{retries:4}]){
  await assert.rejects(call('save',{config:{...saved,profiles:[{...saved.profiles[0],...bad}]}}))
 }
})
test('provider request mapping for blank and explicit sampling fields',()=>{
 for(const kind of ['openai','anthropic','gemini']){
  const gen=kind==='gemini'
  const params=values=>{
   const {body}=request({kind,model:'test',...values},'x')
   return gen?body.generationConfig:body
  }
  const empty=params({})
  for(const key of ['temperature','topP','topK','top_k','top_p'])assert.ok(!(key in empty))
  const options=params({max:8000,temperature:0,topP:.9,topK:40})
  assert.equal(options.temperature,0)
  assert.equal(options[gen?'topP':'top_p'],.9)
  assert.equal(options[gen?'topK':'top_k'],40)
  assert.equal(options[gen?'maxOutputTokens':'max_tokens'],8000)
 }
})
test('unbounded input events, oversized single result skipped',()=>{
 const events=Array.from({length:35},(_,i)=>'<Thing><Floor>0</Floor><Tag>事件|寻找</Tag><Content>寻找第'+i+'件物品</Content></Thing>')
 assert.equal(parse('<Memory>'+events.join('')+'</Memory>','small').items.length,35)
 const rows=[{id:'E1',content:'寻找失物'.repeat(2000),tags:[['事件','寻找失物']],floors:[0]}]
 assert.equal(recall({rows,query:'寻找失物',opts:{min:1,budget:1}}).chosen.length,0)
})

test('independent site and preset writes, scoped binding and encrypted model listing',async t=>{
 const call=makeState(t)
 const requests=[]
 const server=createServer(async(req,res)=>{
  requests.push([req.url,req.headers.authorization,req.headers['x-custom']])
  res.end(JSON.stringify({data:[{id:'z'},{id:'z'},{id:'a'}]}))
 })
 server.listen(0,'127.0.0.1')
 await new Promise(resolve=>server.once('listening',resolve))
 t.after(()=>{server.closeAllConnections();server.close()})
 const site={name:'测试',id:'s',kind:'openai',url:'http://127.0.0.1:'+server.address().port+'/v1'}
 const save=(section,item,remove=false)=>call('save',{section,item,remove,siteMode:true})
 const preset={id:'g',kind:'openai',name:'生成',model:'z',siteId:'s',temperature:0}
 await assert.rejects(save('profiles',preset),/保存关联站点/)
 const r=await save('sites',{...site,key:'testsecret',headers:'{"X-Custom":"testheader"}'})
 assert.equal(r.config.profiles.length,0)
 assert.doesNotMatch(JSON.stringify(r),/testsecret|testheader/)
 assert.deepEqual((await call('models',{site})).models,['a','z'])
 assert.deepEqual(requests,[['/v1/models','Bearer testsecret','testheader']])
 await save('profiles',preset)
 await save('sites',{...site,name:'新名称'})
 const config=(await call('config')).config
 assert.equal(config.profiles[0].temperature,0)
 assert.equal(config.sites[0].hasKey,true)
 assert.deepEqual(config.sites[0].models,['a','z'])
 await assert.rejects(save('sites',{...site,url:'https://example.org/v1'}),/重新输入/)
 await assert.rejects(save('sites',site,true),/关联/)
 const scope='card/'
 await call('save',{section:'bind',scope,config,prefs:[{period:{small:2},assign:{small:'g'}},{delay:{small:1}}]})
 const s=await call('syncNative',{...native('aaaa'),scope})
 assert.equal(s.plan.small.trigger,3)
 assert.equal(s.plan.small.ready,true)
 assert.equal((await call('status',{scope,chat:'other'})).plan.small.trigger,2)
 assert.equal((await call('status',{chat:'unrelated'})).plan.small.trigger,20)
 await assert.rejects(save('profiles',preset,true),/解除绑定/)
 await assert.rejects(call('save',{section:'bind',scope,config,prefs:[{}, {period:{small:0}}]}))
 assert.equal((await call('status',{scope})).plan.small.trigger,3)
})
test('preview and staged test do not write memory, stale acceptance rejected',async t=>{
 const call=makeState(t)
 await setup(call)
 const job={kind:'small',start:1,end:2,messages:rawInputs([1,2]),sandbox:true}
 const view=await call('preview',job)
 assert.equal(view.model,'fake')
 assert.equal(view.after,6)
 assert.equal((await call('logs')).length,0)
 const {id}=await call('start',job)
 await call('repair',{id,text})
 const log=await call('log',{id})
 assert.equal(log.status,'staged')
 assert.equal(log.staged.after.length,3)
 assert.equal((await call('data')).rows.length,0)
 await call('acceptTest',{id})
 assert.equal((await call('data')).rows.length,3)
 await assert.rejects(call('acceptTest',{id}))
 const j=await call('start',{...job,kind:'table'})
 await call('repair',{id:j.id,text:'<Operations>UPDATE|时空>时间|傍晚</Operations>'})
 await call('sync',{hashes:['1','2','3']})
 await assert.rejects(call('acceptTest',{id:j.id}),/变化/)
 await call('discardTest',{id:j.id})
 assert.equal((await call('data')).until.table,0)
})
test('health reports missing model, duplicate event, uncovered hidden floors and empty table locally',async t=>{
 const call=makeState(t),run=await setup(call)
 await run('small',memory(thing('1','送信'),thing('2','送信')))
 const r=await call('health',{owned:[3]})
 assert.equal(r.covered,2)
 assert.equal(r.events,2)
 for(const issue of ['疑似重复事件','拾忆隐藏范围超出进度','向量化 未就绪','记忆表格为空'])assert.ok(r.notes.some(x=>x.title===issue))
 assert.equal((await call('data')).rows.length,2)
})

test('batch ownership ignores model floor claims for events, details and replay',async t=>{
 const call=makeState(t)
 await setup(call)
 const s=await call('syncNative',native('axa'))
 const args={kind:'small',start:0,end:2,rulesVersion:s.rulesVersion,messages:rawInputs([0,2])}
 const a=await call('start',args)
 assert.doesNotMatch(a.prompt,/Floor/)
 await call('repair',{id:a.id,text:text.replace('<Floor>1-2</Floor>','')})
 const first=await call('data')
 assert.equal(first.rows.length,3)
 assert.ok(first.rows.every(x=>x.batchSource))
 for(const r of first.rows)assert.deepEqual(r.floors,[0,2])
 const b=await call('start',{...args,revision:first.revision,redo:true})
 await call('repair',{id:b.id,text:text.replace('1-2','900-1200')})
 const review=await call('log',{id:b.id})
 assert.deepEqual(review.review.after[0].floors,[0,2])
 assert.equal(review.review.after[0].id,first.rows[0].id)
 assert.deepEqual((await call('data')).covered,[[0,2]])
})
test('nearby events in one batch are not assumed to refer to the same scene',()=>{
 const rows=['甲','乙'].map((x,i)=>({id:'E'+i,tags:[['地点','城堡']],content:'城堡晚宴'+x,floors:[1,2],batchSource:true}))
 const vectors={E0:[[1,0],[1,0]],E1:[[1,0],[1,0]]}
 const result=recall({rows,query:'城堡晚宴',vectors,opts:{min:1}})
 assert.equal(result.chosen[1].deduction,0)
})
test('message plans preserve roles, raw text and custom order in preview and Tavern requests',async t=>{
 const call=makeState(t)
 await setup(call)
 const plans=await call('promptPlans')
 const m=(role,content,enabled=true)=>({role,content,enabled})
 const plan={id:'p_seq',task:'small',name:'可编辑',priorCount:1,messages:[
  m('system','第 {{start}}–{{end}} 楼'),m('user','{{prior}}'),m('user','千万不发',false),
  m('assistant','收到'),m('user','BEGIN{{context}}END'),m('user','{{extra}}')
 ]}
 const save=async replacement=>call('savePromptPlans',{...await call('promptPlans'),active:{...plans.active,small:plan.id},custom:[replacement]})
 await assert.rejects(save({...plan,messages:[m('tool','x')]}),/角色/)
 await assert.rejects(save({...plan,priorCount:26}),/前文/)
 await save(plan)
 const cfg=(await call('config')).config
 cfg.extra.small='补充说明'
 await call('save',{config:cfg})
 const s=await call('syncNative',native('aaaa'))
 const first=await call('start',{kind:'small',start:0,end:1,rulesVersion:s.rulesVersion,messages:rawInputs([0,1])})
 await call('repair',{id:first.id,text:memory(thing('0','更早'),thing('1','最近'))})
 const input=rawInputs([2,3])
 input[0].text='素材 {{prior}} $& {{end}}'
 const args={kind:'small',start:2,end:3,rulesVersion:s.rulesVersion,messages:input}
 const preview=await call('preview',args)
 assert.deepEqual(preview.body.messages.map(m=>m.role),['system','user','assistant','user','user'])
 assert.equal(preview.body.messages[0].content,'第 2–3 楼')
 assert.match(preview.body.messages[1].content,/最近/)
 assert.doesNotMatch(preview.prompt,/更早|千万不发/)
 assert.equal(preview.body.messages.at(-1).content,'补充说明')
 assert.ok(preview.body.messages[3].content.includes(input[0].text))
 assert.equal(preview.prompt.split('素材').length,2)
 await save({...plan,messages:[m('user','删掉原文'),m('user','{{messages}}',false)]})
 await assert.rejects(call('start',args),/待处理原文/)
 assert.equal((await call('status')).until.small,1)
 await save({...plan,priorCount:0})
 assert.doesNotMatch((await call('preview',args)).prompt,/最近/)
 await save(plan)
 const next=await call('start',args)
 assert.deepEqual(next.messages,preview.body.messages)
 assert.equal(next.prompt,preview.prompt)
})
test('structured messages map to provider-specific roles and system fields',()=>{
 const msgs=[{role:'system',content:'约束'},{role:'user',content:'请求'},{role:'assistant',content:'示例'},{role:'user',content:'材料'}]
 const body=kind=>request({kind,model:'test'},msgs).body
 assert.deepEqual(body('openai').messages,msgs)
 assert.deepEqual(body('anthropic').messages,msgs.slice(1))
 assert.equal(body('anthropic').system,'约束')
 assert.deepEqual(body('gemini').contents.map(x=>x.role),['user','model','user'])
 assert.equal(body('gemini').systemInstruction.parts[0].text,'约束')
})
test('table macros include table and locked paths, legacy test messages still work',async t=>{
 const call=makeState(t)
 await setup(call)
 const plans=await call('promptPlans')
 const table={id:'pt',task:'table',name:'填表模板',messages:[{role:'user',content:'{{table}} {{locked}} {{messages}}'}]}
 await call('savePromptPlans',{...plans,active:{...plans.active,table:'pt'},custom:[table]})
 const preview=await call('preview',{kind:'table',end:2,messages:rawInputs([1,2])})
 assert.match(preview.prompt,/剧情追踪/)
 assert.match(preview.prompt,/正文2/)
 assert.doesNotMatch(preview.prompt,/\{\{/)
})

test('raw opening respects source policy, scope and exact whitespace in both tasks',async t=>{
 const call=makeState(t),scope='card/'
 await setup(call)
 const original='  未加标签的开场白\n '
 const bindings={small:'p1',table:'p1'}
 const configure=async localBindings=>call('saveRules',{...await call('rules',{scope}),scope,presets,bindings,localBindings})
 const messages=[{floor:0,speaker:'ai',text:original},{floor:2,speaker:'ai',text:example}]
 const args=async()=>({scope,kind:'small',start:0,end:2,messages,hiddenUsers:[1],rulesVersion:(await call('syncNative',{...native('aua'),scope})).rulesVersion})
 await configure({})
 const b=await args()
 for(const kind of ['small','table']){
  const {prompt}=await call('preview',{...b,kind})
  assert.ok(prompt.includes(JSON.stringify(original)))
  assert.match(prompt,/前后/)
  assert.doesNotMatch(prompt,/题外话|尾注/)
 }
 await assert.rejects(call('preview',{...b,messages:[messages[0],{...messages[1],text:'也没有标签'}]}),/第 2 楼/)
 await configure({rawOpening:false})
 await assert.rejects(call('preview',await args()),/第 0 楼/)
 bindings.rawOpening=false
 await configure({rawOpening:true})
 const run=await call('start',await args())
 assert.ok(run.prompt.includes(JSON.stringify(original)))
 await call('repair',{id:run.id,text})
 const state=await call('data')
 assert.deepEqual(state.covered,[[0,2]])
 assert.deepEqual(state.rows[0].floors,[0,2])
 assert.equal((await call('health',{scope,owned:[0,1,2]})).covered,3)
 await assert.rejects(configure({rawOpening:'false'}),/开关/)
})
test('site migration separates mixed use once and keeps encrypted credentials, favorites and scoped IDs',async t=>{
 const {DatabaseSync}=await import('node:sqlite')
 const root=mkdtempSync(join(tmpdir(),'memoir-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const call=(action,data={})=>rpc(root,{action,scope:'card',chat:'a',...data},true)
 const site={id:'s',name:'旧站点',kind:'openai',url:'https://example.org/v1',key:'old-secret',headers:'{"X-Test":"secret-header"}',favorites:['model']}
 await call('save',{section:'sites',item:site})
 const db=new DatabaseSync(join(root,'global.sqlite'))
 const cfg=JSON.parse(db.prepare("SELECT v FROM kv WHERE k='config'").get().v)
 delete cfg.sites[0].purpose
 cfg.profiles=['openai','embed'].map(kind=>({id:kind,kind,model:'model',name:kind,siteId:'s'}))
 cfg.assign={small:'openai',embedding:'embed'}
 db.prepare("UPDATE kv SET v=? WHERE k='config'").run(JSON.stringify(cfg))
 db.close()
 await call('savePrefs',{level:'card',prefs:{assign:cfg.assign}})
 const before=await call('config')
 assert.doesNotMatch(JSON.stringify(before),/old-secret|secret-header|headerBox/)
 assert.deepEqual(before.config.sites.map(s=>s.purpose),['llm','embedding'])
 const [gen,vec]=before.config.profiles
 assert.notEqual(gen.siteId,vec.siteId)
 assert.ok(before.config.sites.every(s=>s.hasKey&&s.hasHeaders&&s.favorites.includes('model')))
 await call('save',{section:'profiles',item:vec})
 const after=await call('config')
 assert.deepEqual(after.config.sites,before.config.sites)
 assert.deepEqual(after.scopes[0].assign,cfg.assign)
 for(const item of [{...gen,siteId:vec.siteId},{...vec,siteId:gen.siteId}])await assert.rejects(call('save',{section:'profiles',item}),/用途/)
 await assert.rejects(call('save',{section:'sites',item:{...after.config.sites[1],kind:'gemini'}}),/向量站点/)
})
test('module saves isolate other levels, disabled bindings and invalid drafts',async t=>{
 const call=makeState(t),scope='card/'
 await setup(call)
 await call('savePrefs',{scope,level:'chat',prefs:{assign:{small:'off'}}})
 const {config}=await call('config')
 const draft={section:'bind',scope,config:{...config,assign:{table:'bad'},extra:{small:'test',table:'ignore'}},prefs:[{period:{table:-1}},{period:{small:-1,table:15}}]}
 await call('save',{...draft,module:'bind:chat:table'})
 await call('save',{...draft,module:'bind:global:small',config:{...draft.config,assign:{small:'1',table:'bad'}}})
 await call('save',{section:'more',module:'more:dict',config:{dict:'local',locks:null}})
 await call('saveSchedule',{kind:'table',period:{table:11},delay:{table:1}})
 const result=await call('config',{scope})
 assert.equal(result.scopes[1].period.table,15)
 assert.equal(result.scopes[1].assign.small,null)
 assert.equal(result.config.period.small,20)
 assert.equal(result.config.period.table,11)
 assert.equal(result.config.assign.table,'1')
 assert.deepEqual(result.config.extra,{small:'test'})
 assert.equal(result.config.dict,'local')
})
test('vector failures survive reload, single and bulk retries send only failed keys and edits replace one pair',async t=>{
 const call=makeState(t),run=await setup(call),requests=[]
 let fail=true
 const server=createServer(async(req,res)=>{
  let buf=''
  for await(const part of req)buf+=part
  const {input}=JSON.parse(buf)
  requests.push(input)
  if(fail&&!input[1].includes('莲花')){res.writeHead(400);res.end();return}
  res.end(JSON.stringify({data:input.map((_,index)=>({index,embedding:[1,2]}))}))
 })
 server.listen(0,'127.0.0.1')
 await new Promise(resolve=>server.once('listening',resolve))
 t.after(()=>{server.closeAllConnections();server.close()})
 const {config}=await call('config')
 config.profiles.push({id:'v',kind:'embed',url:'http://127.0.0.1:'+server.address().port+'/v1',model:'e',docPrefix:'文档 ',batch:1})
 config.assign.embedding='v'
 await call('save',{config})
 const idle=()=>until(async()=>!(await call('vectorStatus')).busy)
 await run('small',text)
 await idle()
 const {rows,vectors,revision}=await call('data')
 const [event,detail,last]=rows
 const states=async()=>Object.values((await call('vectorStatus')).status).map(x=>x.state)
 assert.deepEqual(await states(),['failed','ready','failed'])
 assert.match(vectors.status[event.id].error,/400/)
 assert.deepEqual(requests[0],['文档 人物 小林 主要\n物品 木盒','文档 '+event.content])
 await assert.rejects(call('build',{retryId:detail.id}),/没有失败/)
 fail=false
 await call('build',{retryId:last.id,revision})
 await idle()
 assert.deepEqual(await states(),['failed','ready','ready'])
 assert.equal(requests[3][1],'文档 '+last.content)
 await call('build',{failedOnly:true})
 await idle()
 assert.deepEqual(await states(),['ready','ready','ready'])
 assert.equal(requests[4][1],'文档 '+event.content)
 await call('edit',{id:detail.id,previous:detail,revision,tags:[['物品','红花']],content:'盒盖已更正。'})
 await idle()
 assert.deepEqual(requests[5],['文档 物品 红花','文档 盒盖已更正。'])
 assert.equal(requests.length,6)
 assert.deepEqual(await states(),['ready','ready','ready'])
 await assert.rejects(call('build',{failedOnly:true}),/没有失败/)
})

test('a partial out-of-order embedding response commits intact pairs only',async t=>{
 const call=makeState(t),run=await setup(call),requests=[]
 const server=createServer(async(req,res)=>{
  let body=''
  for await(const chunk of req)body+=chunk
  const {input}=JSON.parse(body)
  requests.push(input)
  const data=input.map((_,index)=>({index,embedding:[1,index]})).reverse()
  res.end(JSON.stringify({data:data.filter(x=>x.index!==3)}))
 })
 server.listen(0,'127.0.0.1')
 await new Promise(resolve=>server.once('listening',resolve))
 t.after(()=>{server.closeAllConnections();server.close()})
 const {config}=await call('config')
 config.profiles.push({id:'v',kind:'embed',url:'http://127.0.0.1:'+server.address().port+'/v1',model:'vectors'})
 config.assign.embedding='v'
 await call('save',{config})
 await run('small',text)
 const idle=()=>until(async()=>!(await call('vectorStatus')).busy)
 await idle()
 assert.deepEqual(Object.values((await call('vectorStatus')).status).map(x=>x.state),['ready','failed','ready'])
 await call('build',{failedOnly:true})
 await idle()
 assert.deepEqual(requests.map(x=>x.length),[6,2])
 assert.deepEqual(requests[1],requests[0].slice(2,4))
 assert.equal((await call('status')).index,'向量已就绪')
})

test('native dispatch isolates users, does not return credentials, limits retries and keeps plugin tools',()=>{
 const config={kind:'openai',url:'https://example.org/v1',model:'model',key:'private-value',headers:{'X-Test':'private-header'},retries:1,temperature:0}
 const task=nativeTask('root',config,[{role:'user',content:'送信'}],'job')
 assert.doesNotMatch(JSON.stringify(task),/private-|example.org/)
 const tools=[{type:'function',function:{name:'submit_story_output'}}]
 assert.throws(()=>nativeBody('other',task.ticket,task.args))
 const request=nativeBody('root',task.ticket,{...task.args,tools,tool_choice:'auto',custom_url:'https://other.test',reverse_proxy:'https://other.test',stream:false})
 assert.equal(request.custom_url,config.url)
 assert.equal(request.reverse_proxy,undefined)
 assert.equal(request.temperature,0)
 assert.equal(request.stream,false)
 assert.deepEqual(request.tools,tools)
 assert.equal(request.tool_choice,'auto')
 assert.equal(JSON.parse(request.custom_include_headers).Authorization,'Bearer private-value')
 nativeBody('root',task.ticket,task.args)
 assert.throws(()=>nativeBody('root',task.ticket,task.args))
})

test('edited stage checks locked paths and original categories before committing only the edited table',async t=>{
 const call=makeState(t)
 await setup(call)
 const {config}=await call('config')
 config.locks=['剧情追踪>送信>未决事项']
 await call('save',{config})
 const old=empty()
 old.剧情追踪.送信={未决事项:'信件去向'}
 await call('table',{previous:empty(),value:old})
 const {id}=await call('start',{kind:'table',sandbox:true,end:2,messages:rawInputs([1,2])})
 await call('repair',{id,text:'<Operations>INSERT|时空>地点|南城\nUPDATE|剧情追踪>送信>未决事项|改动</Operations>'})
 const {staged}=await call('log',{id})
 assert.equal(staged.after.剧情追踪.送信.悬而未决,'信件去向')
 for(const edited of [{...staged.after,剧情追踪:{}},{...staged.after,新分类:{}},{...staged.after,时空:{constructor:'x'}},null]){
  await assert.rejects(call('acceptTest',{id,edited}))
 }
 assert.equal((await call('status')).until.table,0)
 staged.after.时空.地点='北城'
 await call('acceptTest',{id,edited:staged.after})
 const state=await call('data')
 assert.deepEqual(state.table,staged.after)
 assert.equal(state.rows.length,0)
 assert.equal(state.until.table,2)
 assert.match((await call('recall',{query:''})).table,/北城/)
})
test('edited summary validates links, keeps provenance, and manual queries leave real history intact',async t=>{
 const call=makeState(t)
 await setup(call)
 const {id}=await call('start',{kind:'small',sandbox:true,end:2,messages:rawInputs([1,2])})
 await call('repair',{id,text})
 await assert.rejects(call('acceptTest',{id,edited:text.replace('</Thing>','<Related>Eabc|前因</Related></Thing>')}),/引用/)
 assert.equal((await call('data')).rows.length,0)
 await call('acceptTest',{id,edited:text.replaceAll('银白莲花','青铜梅花')})
 const rows=(await call('data')).rows
 assert.deepEqual(rows[1].floors,[1,2])
 assert.equal(rows[1].tags[0][1],'青铜梅花')
 const first=await call('manualRecall',{query:'青铜梅花'})
 assert.match(first.yaml,/青铜梅花/)
 assert.equal(await call('record'),null)
 await call('recall',{query:'小林'})
 const saved=await call('record')
 const second=await call('manualRecall',{replay:true,query:'青铜梅花',opts:{min:100}})
 assert.ok(second.channels.some(x=>x.reason))
 assert.deepEqual(await call('record'),saved)
 await assert.rejects(call('manualRecall',{replay:true,query:'其他'}))
 await assert.rejects(call('manualRecall',{query:' '}))
})

test('full tables never call embeddings and manual reranking reuses a cached vector without changing production stats',async t=>{
 const calls=[]
 const server=createServer(async(req,res)=>{
  let raw=''
  for await(const chunk of req)raw+=chunk
  const {input}=JSON.parse(raw)
  calls.push(input)
  res.end(JSON.stringify({data:input.map((_,index)=>({index,embedding:[1,0]}))}))
 })
 server.listen(0,'127.0.0.1')
 await new Promise(r=>server.once('listening',r))
 t.after(()=>{server.closeAllConnections();server.close()})
 const call=makeState(t),run=await setup(call)
 const {config}=await call('config')
 config.profiles.push({id:'v',kind:'embed',model:'v',url:'http://127.0.0.1:'+server.address().port,queryPrefix:'查 '})
 config.assign.embedding='v'
 await call('save',{config})
 const {id}=await call('start',{kind:'table',sandbox:true,end:2,messages:rawInputs([1,2])})
 await call('repair',{id,text:'<Operations>INSERT|时空>地点|偏殿</Operations>'})
 await call('acceptTest',{id})
 assert.equal((await call('recall',{query:''})).yaml,'')
 assert.equal(calls.length,0)
 await run('small',text)
 await until(async()=>!(await call('vectorStatus')).busy)
 assert.equal(calls.length,1)
 assert.ok(!JSON.stringify(calls).includes('偏殿'))
 const r=await call('manualRecall',{query:'莲花'})
 assert.ok(r.vector)
 assert.deepEqual(calls[1],['查 莲花'])
 await call('manualRecall',{replay:true,query:'莲花',opts:{min:20}})
 assert.equal(calls.length,2)
 const query='小林的莲花在哪里'
 const dual=await call('manualRecall',{query})
 assert.equal(dual.dual,true)
 assert.deepEqual(calls[2],['查 '+query,'查 的莲花在哪里'])
 await call('manualRecall',{query,replay:true,opts:{min:48,dual:false}})
 assert.equal(calls.length,3)
 assert.equal(await call('record'),null)
 await call('recall',{query:'小林'})
 assert.equal((await call('record')).stats[0].n,1)
 const compound='小林最初藏在哪里？后来怎么修好木盒？'
 const result=await call('manualRecall',{query:compound})
 assert.equal(result.parts.length,2)
 assert.equal(calls.at(-1).length,2)
 const n=calls.length
 const again=await call('manualRecall',{query:compound,replay:true,opts:{floor:0}})
 assert.ok(again.cached)
 for(const opts of [{limit:0},{tokenLimit:0}]){
  const off=await call('manualRecall',{query,opts})
  assert.equal(off.yaml,'')
 }
 assert.equal(calls.length,n)
})

test('dictionary follows table commits, conflict, lock, restore and never leaks into YAML',async t=>{
 const call=makeState(t),write=await setup(call)
 await write('table','<Operations>INSERT|人物>沈禾>身份|船长\nINSERT|词典>ALIAS>阿禾|沈禾</Operations>')
 const a=await call('data'),k='ALIAS>阿禾'
 assert.equal(a.meta.terms[k],'沈禾')
 assert.doesNotMatch((await call('recall',{query:''})).table,/阿禾|ALIAS/)
 const meta={...a.meta,locks:['人物>沈禾','词典>'+k]}
 const edit={meta,revision:a.revision,previous:a.table,value:a.table,previousMeta:a.meta}
 await call('table',edit)
 await assert.rejects(call('table',edit),/已变化/)
 await call('sync',{hashes:['1','2','3'],alias:'A'})
 await write('table','<Operations>UPDATE|人物>沈禾>身份|水手\nUPDATE|词典>ALIAS>阿禾|陆青\nINSERT|词典>ALIAS>船老大|沈禾</Operations>',3)
 const b=await call('data')
 assert.equal(b.table.人物.沈禾.身份,'船长')
 assert.equal(b.meta.terms[k],'沈禾')
 assert.equal((await call('lexicon')).meta.terms['ALIAS>船老大'],'沈禾')
 await call('restoreTable',{previous:b.table,index:0,revision:b.revision})
 assert.deepEqual((await call('data')).meta,meta)
})
test('names are useful alone, never sufficient for an unrelated activity, paraphrase retains both events',()=>{
 const tags=[['人物','陆青','主要'],['人物','沈禾','主要']]
 const rows=['霜雪·照海被秋水震断','答应重新淬炼续接霜雪·照海','道歉认错','前往汤泉','登上台阶','准备夜宴'].map((content,i)=>({id:'E'+i,content,tags,floors:[i+1]}))
 rows.push({id:'D1',content:'沈禾承诺“明日以青焰再铸霜雪·照海”',tags,parent:'E1',floors:[2]})
 const vectors=Object.fromEntries(rows.map((r,i)=>[r.id,[[.5,.866],i<2||i===6?[1,0]:[0,1]]]))
 const run=(query,qv,fv)=>recall({rows,query,qv,fv,vectors})
 assert.equal(run('陆青沈禾').chosen.length,2)
 assert.equal(run('陆青和沈禾在湖边比赛钓鱼，谁钓到了最大的鱼？',[.5,.866],[0,-1]).yaml,'')
 const exact=run('霜雪·照海是怎么折断的？沈禾后来答应了什么？')
 assert.equal(exact.chosen.length,2);assert.match(exact.yaml,/青焰/)
 const para=run('他常年带在身边的武器为何损毁，谁愿意替他修复？',[1,0])
 assert.equal(para.chosen.filter(e=>!e.fallback).length,2)
 assert.equal(para.chosen.length,3)
 assert.equal(para.chosen[2].fallback,true)
 assert.equal(recall({rows,query:'沈禾',opts:{limit:0}}).yaml,'')
})

test('staged dictionary can be skipped, unrelated aliases stay out of prompts, archive and terms share a snapshot',async t=>{
 const call=makeState(t),run=await setup(call)
 await run('table','<Operations>INSERT|事项>未了|接船\nINSERT|词典>ALIAS>阿禾|沈禾\nINSERT|词典>ALIAS>无关别名|其他人</Operations>')
 await call('sync',{hashes:['1','2','3'],alias:'A'})
 const req={kind:'table',sandbox:true,end:3,messages:[{floor:3,text:'阿禾提起旧事',speaker:'ai'}]}
 const {prompt}=await call('preview',req)
 assert.match(prompt,/ALIAS>阿禾/)
 assert.doesNotMatch(prompt,/无关别名/)
 const {id}=await call('start',req)
 await call('repair',{id,text:'<Operations>ARCHIVE|事项>未了\nINSERT|词典>ALIAS>阿禾|另一人</Operations>'})
 assert.equal((await call('log',{id})).staged.pending['ALIAS>阿禾'],'另一人')
 assert.equal((await call('data')).table.事项.未了,'接船')
 await call('acceptTest',{id,skipTerms:true})
 const state=await call('data')
 assert.equal(state.meta.archive[0].v,'接船')
 assert.equal(state.meta.terms['ALIAS>阿禾'],'沈禾')
 assert.deepEqual(state.meta.pending,{})
})

test('Alpha 15 covers two separate actions under a hard limit without needing an exact weapon name',()=>{
 const rows=['潜伏房梁骤然发难，以冰绳封锁退路','举起佩刀迎战，长刀震断','心有歉意','沐浴后休息','对坐饮茶','承诺为残断的长刀重新淬炼续接'].map((content,i)=>({id:'E'+i,content,tags:[['人物','陆青','主要'],['人物','沈禾','主要']],floors:[i+1]}))
 const run=query=>recall({rows,query,opts:{limit:2}})
 const r=run('陆青最初藏在哪里，用什么东西偷袭了沈禾？后来沈禾打算用什么办法修好他的佩刀？')
 assert.deepEqual(r.chosen.map(e=>e.id).sort(),['E0','E5'])
 assert.match(r.yaml,/房梁[\s\S]*续接/)
 assert.deepEqual(new Set(run('那件陪伴他征战多年的兵器是怎么毁掉的？后来谁愿意帮他修好？').chosen.map(e=>e.id)),new Set(['E1','E5']))
 assert.equal(run('陆青和沈禾上次一起去海边钓鱼的时候，究竟是谁先钓到了那条最大的鱼？').yaml,'')
 assert.equal(run('作为').yaml,'')
})
test('Alpha 15 redistributes inactive channels, preserves disabled channels and never fills with zero',()=>{
 const rows=['雾起','日落','天亮','下雨'].map((content,i)=>({id:'E'+i,content,tags:[],floors:[i]}))
 const vectors=Object.fromEntries(rows.map((r,i)=>[r.id,[[-1,0],i===3?[0,1]:[.479-i*.03,.88]]]))
 const run=opts=>recall({query:'浮光',rows,qv:[1,0],vectors,opts:{min:95,...opts}})
 assert.deepEqual(run().effective.E,[0,0,100,0])
 assert.equal(run().chosen.length,3)
 assert.ok(run().chosen.every(e=>e.fallback&&e.final>0))
 assert.equal(run({floor:0}).chosen.length,0)
 assert.equal(run({floor:10,limit:1}).chosen.length,1)
 assert.equal(run({weights:{E:[0,50,0,50]}}).chosen.length,0)
})
test('Alpha 15 common lexicon stays local and weak rules respect local priority',async t=>{
 const call=makeState(t)
 const result=await call('common',{term:'偷袭'})
 assert.ok(result.dictionary.synsets>10000)
 assert.ok(result.items.some(x=>x.words.includes('发难')))
 const {prepareLex,blankMeta}=await import('./lexicon.mjs')
 const meta=blankMeta()
 meta.terms={'ACTION>藏在':'隐身','CONCEPT>短笛':'乐器','RELATION>林>师父':'阿白'}
 const rows=[{id:'E0',content:'遁形',tags:[],floors:[0]}]
 const lex=prepareLex(rows,'藏在','ACTION|藏在|遁形',{},meta)
 assert.equal(lex.q,'藏在')
 assert.deepEqual(recall({rows,lex,query:'藏在'}).extra.map(x=>x.to),['遁形'])
 assert.ok(lex.resolve('林：师父').includes('阿白'))
 assert.ok(!lex.resolve('师父').includes('阿白'))
 assert.equal(recall({rows,query:'藏在',opts:{common:false}}).extra.length,0)
})
test('Alpha 15 exact table replacement starts at old snapshot and has transactional undo, overlap is read-only',async t=>{
 const call=makeState(t),run=await setup(call)
 const ops=x=>'<Operations>UPDATE|时空>地点|'+x+'</Operations>'
 await run('table',ops('旧城'))
 await run('small',text)
 await call('sync',{hashes:['1','2','3','4']})
 await run('table',ops('新城'),4)
 const prior=await call('data')
 const task={kind:'table',sandbox:true,start:1,end:2,messages:rawInputs([1,2])}
 assert.doesNotMatch((await call('preview',task)).prompt,/新城/)
 const overlap=await call('start',{...task,end:3,messages:rawInputs([1,2,3])})
 await call('repair',{id:overlap.id,text:ops('中间')})
 await assert.rejects(call('acceptTest',{id:overlap.id}),/部分重叠/)
 const {id}=await call('start',task)
 await call('repair',{id,text:ops('县城')})
 const job=await call('log',{id})
 assert.equal(job.staged.replace.removed.table,1)
 await assert.rejects(call('acceptTest',{id}),/再次确认/)
 assert.deepEqual((await call('data')).table,prior.table)
 await call('acceptTest',{id,confirmReplace:job.replace.id})
 const now=await call('data')
 assert.equal(now.table.时空.地点,'县城')
 assert.equal(now.until.table,2)
 assert.deepEqual(now.rows,prior.rows)
 await call('undoProgress',{until:now.until,len:now.len,revision:now.revision})
 assert.deepEqual((await call('data')).table,prior.table)
 assert.equal((await call('status')).until.table,4)
})
test('Alpha 15 historical summary trial enters link review before changing any event',async t=>{
 const call=makeState(t),run=await setup(call)
 await run('small',text)
 const {id}=await call('start',{kind:'small',start:1,end:2,sandbox:true,messages:rawInputs([1,2])})
 await call('repair',{id,text:text.replace('姐姐','兄长')})
 const {replace,revision}=await call('log',{id})
 await assert.rejects(call('acceptTest',{id}),/再次确认/)
 assert.equal((await call('acceptTest',{id,confirmReplace:replace.id})).review,true)
 assert.match((await call('data')).rows[0].content,/姐姐/)
 await call('applyRedo',{id,revision,links:{}})
 assert.match((await call('data')).rows[0].content,/兄长/)
 await call('undoRedo',{id,revision:revision+1})
 assert.match((await call('data')).rows[0].content,/姐姐/)
})
test('Alpha 15 thinking formats and custom fields survive final Tavern request without credentials',()=>{
 const messages=[{role:'user',content:'试验'}]
 for(const [kind,format] of [['openai','openai'],['openai','deepseek'],['gemini','gemini'],['anthropic','anthropic']]){
  const config={kind,url:'https://example.org/v1',model:'fake',key:'private-value',thinking:{format,mode:'enabled',effort:'high'}}
  const {body}=request(config,messages)
  const job=nativeTask('root',config,messages,'test')
  assert.doesNotMatch(JSON.stringify(job),/private-value/)
  const routed=nativeBody('root',job.ticket,job.args)
  const add=JSON.parse(routed.custom_include_body||routed.additional_parameters.include_body)
  if(format==='openai')assert.equal(add.reasoning_effort,'high')
  if(format==='deepseek')assert.equal(add.thinking.type,'enabled')
  if(format==='gemini')assert.equal(add.generationConfig.thinkingConfig.thinkingLevel,'HIGH')
  if(format==='anthropic')assert.equal(add.thinking.type,'adaptive')
  assert.equal(job.args.max_tokens,65536)
  assert.equal(body.max_tokens??body.generationConfig.maxOutputTokens,65536)
 }
 const body=request({kind:'openai',thinking:{format:'deepseek',mode:'enabled'},body:{thinking:{type:'disabled'}}},messages).body
 assert.equal(body.thinking.type,'disabled')
 assert.ok(!('reasoning_effort' in body))
})
test('Alpha 15 caps once, reuses the model limit, logs no thoughts, allows an isolated temporary retry',async t=>{
 const call=makeState(t)
 await setup(call)
 const task={kind:'small',sandbox:true,end:2,messages:rawInputs([1,2])}
 const job=await call('start',task)
 assert.equal(job.max,65536)
 const {id}=job
 assert.equal((await call('limitRetry',{id,max:8192})).max,8192)
 await assert.rejects(call('limitRetry',{id,max:4096}))
 await call('progress',{id,text:'',stage:'思考中'})
 assert.equal((await call('log',{id,brief:true})).stage,'思考中')
 await call('fail',{id,reason:'length',attempt:2,http:200,text:'片段',usage:{tokens:100,thought:'private'},error:'truncated'})
 const log=await call('log',{id})
 assert.equal(log.output,'片段');assert.equal(log.reason,'length')
 assert.deepEqual(log.usage,{tokens:100})
 assert.equal((await call('preview',task)).body.max_tokens,8192)
 const r=await call('retryJob',{id,params:{max:3000,temperature:0}})
 assert.equal(r.max,3000);assert.equal(r.sampling.temperature,0)
 assert.deepEqual(r.messages,job.messages)
 assert.equal((await call('config')).config.profiles[0].max,undefined)
 await call('repair',{id:r.id,text})
 await call('sync',{hashes:['1','2','3']})
 await assert.rejects(call('retryJob',{id}),/变化/)
})
test('Alpha 15 model catalog clamps explicit output limit only and refresh interrupts without sending',async t=>{
 const server=createServer((req,res)=>res.end(JSON.stringify({data:[{id:'flash',max_output_tokens:4096,context_length:100000},{id:'other',context_length:3000}]})))
 server.listen(0,'127.0.0.1')
 await new Promise(r=>server.once('listening',r))
 t.after(()=>{server.closeAllConnections();server.close()})
 const call=makeState(t)
 await setup(call)
 const site={id:'remote',url:'http://127.0.0.1:'+server.address().port,kind:'openai',name:'mock'}
 const {config}=await call('config')
 config.sites=[site]
 for(const model of ['flash','other'])config.profiles.push({id:model,model,kind:'openai',siteId:site.id})
 await call('save',{config})
 await call('models',{site})
 const task={kind:'small',sandbox:true,end:2,messages:rawInputs([1,2])}
 assert.equal((await call('preview',{...task,profileId:'flash'})).body.max_tokens,4096)
 assert.equal((await call('preview',{...task,profileId:'other'})).body.max_tokens,65536)
 const {id}=await call('start',task)
 await call('interruptJob',{id})
 assert.equal((await call('log',{id})).status,'interrupted')
 await assert.rejects(call('repair',{id,fromProvider:true,text}),/已结束/)
 assert.equal((await call('status')).until.small,0)
})

import {estimate} from './select.mjs'
import {prepareLex} from './lexicon.mjs'
import {question} from './focus.mjs'
const scenes=(...texts)=>texts.map((content,i)=>({id:'E'+i,content,tags:[['人物','陆青','主要'],['人物','沈禾','主要']],floors:[i]}))
test('Alpha 18 budgets use serialized YAML and count the summary once',()=>{
 const rows=scenes('两人检查了船舱。')
 rows.push({id:'D0',parent:'E0',content:'“青色暗格”中有三颗{{珍珠}}。',tags:[],floors:[0]})
 const run=opts=>recall({rows,opts,query:'青色暗格'})
 const normal=run({})
 assert.deepEqual(normal.budget,{limit:25,slices:1,tokenLimit:4000,tokens:estimate(normal.yaml),peopleLimit:2})
 assert.match(normal.yaml,/暗格/)
 assert.equal(run({limit:1}).yaml,normal.yaml)
 const short=run({tokenLimit:normal.budget.tokens-1})
 assert.match(short.yaml,/暗格/)
 assert.doesNotMatch(short.yaml,/总结/)
 assert.equal(short.budget.tokens,estimate(short.yaml))
 assert.equal(run({tokenLimit:normal.budget.tokens}).yaml,normal.yaml)
 assert.equal(run({tokenLimit:0}).yaml,'')
})
test('Alpha 16 skips oversized events, respects 0, extended slice bounds and unrounded UTF-16 costs',()=>{
 const rows=scenes('港口灯塔'.repeat(2000),...Array.from({length:42},(_,i)=>'港口灯塔亮起 '+i+' 🏮'))
 const run=opts=>recall({rows,query:'港口灯塔',opts})
 for(const tokenLimit of [0,10,100,200,3999]){
  const r=run({limit:40,tokenLimit})
  assert.ok(estimate(r.yaml)<=tokenLimit);assert.equal(estimate(r.yaml),r.budget.tokens)
  assert.ok(r.chosen.every(c=>c.id!=='E0'))
 }
 assert.equal(run({limit:40}).chosen.length,40)
})
test('Alpha 16 ranks clothing attributes over a shared scene and separates format instructions',()=>{
 const rows=scenes('在温泉汤池解下外袍。','穿着红衣进城。','从仓库取来蚕丝织就的月白长袍，换上长袍。','用表格回答问题。')
 const query='沈禾从汤池出来以后，穿上了一件什么颜色、什么材质的衣服？'
 assert.equal(recall({rows,query,opts:{limit:1}}).chosen[0].id,'E2')
 assert.equal(question(query+'请用表格回答。').replace(/[。]+$/,''),query)
 assert.equal(recall({rows,query:query+'请用表格回答。',opts:{limit:1}}).chosen[0].id,'E2')
})
test('Alpha 16 person safety net is conditional, capped and suppresses table duplicates',()=>{
 const rows=scenes('陆青答应送信。','二人初遇。','互相道歉。','各自回房。')
 const query='陆青望着沈禾，沉默了许久，忽然轻轻叹了口气。'
 const run=opts=>recall({rows,query,opts})
 assert.deepEqual(run({}).chosen.map(c=>c.id),['E0','E1'])
 assert.equal(run({peopleLimit:0}).yaml,'')
 assert.equal(run({peopleLimit:1}).chosen.length,1)
 const lex=prepareLex(rows,query,'',{事项:{送信:{内容:'陆青答应送信。'}}})
 assert.doesNotMatch(recall({rows,query,lex}).yaml,/答应送信/)
 assert.equal(recall({rows,query:'陆青在湖边钓鱼用的什么鱼竿？'}).yaml,'')
})
test('Alpha 16 graph supplements only after direct hits and never follows a cycle twice',()=>{
 const rows=scenes('灯塔失火','雨停水涨','港口封航','灯塔熄灭')
 rows[0].related=[['E1','起因']];rows[1].related=[['E2','延续'],['E0','结果']]
 const run=opts=>recall({rows,query:'灯塔失火',opts})
 assert.deepEqual(run({limit:2}).chosen.map(x=>x.id),run({limit:2,graph:false}).chosen.map(x=>x.id))
 const r=run({});assert.equal(r.chosen.length,4)
 const [a,b]=r.chosen.slice(-2)
 assert.equal(a.reason,'关联补充');assert.ok(b.graph<a.graph&&a.graph<=6)
 assert.deepEqual(b.path,['E0','E1','E2'])
})
test('Alpha 16 the selected evidence changes the coverage bonus without reserving seats',()=>{
 const rows=scenes('红莲渡口开门','红莲渡口关门','雪原猎雁归来')
 const r=recall({rows,query:'红莲渡口，雪原猎雁。',opts:{min:1,limit:3}})
 const same=r.chosen.filter(e=>e.id!=='E2')
 assert.ok(same[0].coverageBonus>0)
 assert.equal(same[1].coverageBonus,0)
 assert.ok(r.chosen.find(e=>e.id==='E2').coverageBonus>0)
})
test('Alpha 16 distinguish reversed transfer and preserve historical context',()=>{
 const rows=scenes('沈禾把银哨交给陆青。','陆青把银哨交给沈禾。')
 assert.equal(recall({rows,query:'陆青把银哨交给沈禾',opts:{limit:1}}).chosen[0].id,'E1')
 const past=scenes('陆青手持银哨。')
 const run=query=>recall({rows:past,query,lex:prepareLex(past,query,'',{物品:{银哨:{持有人:'沈禾'}}})})
 const cur=run('陆青手持银哨')
 assert.match(cur.yaml,/当前持有人为沈禾/)
 assert.equal(cur.budget.tokens,estimate(cur.yaml))
 assert.doesNotMatch(run('回忆当初陆青手持银哨').yaml,/当前持有人/)
})
test('Alpha 16 literal quotes can ride a relevant parent only if both fit',()=>{
 const rows=scenes('二人约定清晨出发。')
 rows.push({id:'D0',parent:'E0',content:'“天一亮我就来接你。”',tags:[],floors:[0]})
 const run=limit=>recall({rows,query:'清晨出发的约定，原话怎么说？',opts:{limit}})
 assert.match(run(2).yaml,/天一亮/)
 assert.match(run(1).yaml,/天一亮/)
})
test('Alpha 16 preview exposes ordered roles and cleaned messages, no task created; settings round trip',async t=>{
 const call=makeState(t);await setup(call)
 const {config}=await call('config')
 config.options={tokenLimit:2800,peopleLimit:1,limit:36}
 await call('save',{config});assert.deepEqual((await call('config')).config.options,config.options)
 for(const options of [{limit:101},{peopleLimit:-1},{tokenLimit:1.1}]){
  await assert.rejects(call('save',{config:{...config,options}}))
 }
 const result=await call('preview',{kind:'small',end:2,messages:rawInputs([1,2])})
 assert.equal(result.sequence.map(m=>'['+m.role+']\n'+m.content).join('\n\n'),result.prompt)
 assert.deepEqual(result.cleaned.map(x=>x.floor),[1,2])
 assert.equal(result.cleaned.map(m=>m.text).join('').length,result.after)
 assert.equal((await call('status')).until.small,0)
})

test('Alpha 17 scores one canonical person per document, preserves raw wording and speaker scope',()=>{
 const dict='ALIAS|陆青|阿青哥哥,阿青,青哥\nRELATION|沈禾|师兄|陆青\nSYNONYM|地点|南岸|南渡口'
 const rows=scenes('阿青哥哥、阿青、青哥，送信。','陆青，送信。')
 const lex=prepareLex(rows,'沈禾：师兄在南渡口看雨，忽然想起了当年的誓言。',dict)
 assert.equal(lex.q,'沈禾：陆青在南岸看雨，忽然想起了当年的誓言。')
 assert.equal(lex.vectorFocus,'在南渡口看雨，忽然想起了当年的誓言。')
 assert.equal(lex.resolve('师兄\n林舟：师兄'),'师兄\n林舟：师兄')
 const results=query=>recall({rows,dict,query,opts:{graph:false,prf:false,common:false}})
 const a=results('陆青送信'),b=results('阿青哥哥、青哥、阿青送信')
 const raw=e=>e.raw['正文 BM25'][0]
 assert.equal(raw(a.chosen[0]),raw(a.chosen[1]))
 assert.deepEqual(b.chosen.map(raw),a.chosen.map(raw))
 assert.deepEqual(b.chosen[0].hits,a.chosen[0].hits)
 assert.equal(b.chosen[0].evidence.filter(t=>t==='人物 陆青').length,1)
})
test('Alpha 17 ranks the full and stripped lists independently, including disjoint top 100',()=>{
 const rows=scenes(...Array.from({length:204},(_,i)=>'灯影'+i))
 const vectors=Object.fromEntries(rows.map(({id},i)=>[id,[null,i===0?[1,0,0]:i===203?[0,1,0]:i<102?[.9,0,.1]:[0,.9,.1]]]))
 const query='沈禾曾为何离开故乡？'
 const r=recall({rows,query,vectors,qv:[1,0,0],fv:[0,1,0],opts:{limit:2,graph:false,prf:false}})
 assert.deepEqual(new Set(r.chosen.map(e=>e.id)),new Set(['E0','E203']))
 const find=id=>r.chosen.find(e=>e.id===id).traces['正文向量']
 assert.equal(find('E0').fullRank,1)
 assert.equal(find('E203').focusRank,1)
 assert.equal(find('E203').fullRank,undefined)
})
test('Alpha 17 soft threshold retains weak positives and attenuates them, with no zero padding',()=>{
 const rows=scenes('围炉夜话','归舟')
 const vectors={E0:[null,[.30,Math.sqrt(.91)]],E1:[null,[0,1]]}
 const run=sim=>recall({rows,query:'往日',qv:[1,0],vectors,opts:{sim,prf:false}})
 const e=run(.35).chosen[0]
 assert.ok(e.base>0&&e.base<run(.25).chosen[0].base)
 assert.ok(e.traces['正文向量'].attenuation<1)
 assert.equal(run(.35).chosen.length,1)
})
test('Alpha 17 either semantic route can carry a paraphrase alone, disabled channels stay off',()=>{
 const rows=scenes('反身避开要害','登船渡江')
 for(const j of [0,1]){
  const v=[null,null];v[j]=[1,0]
  const vectors={E0:v,E1:[[0,1],[0,1]]}
  const query='手下留情的缘故'
  const run=weights=>recall({rows,query,vectors,qv:[1,0],opts:{common:false,floor:0,weights}})
  const e=run().chosen[0]
  assert.equal(e.id,'E0');assert.ok(e.semanticFloor>59&&e.semanticFloor<=65)
  assert.equal(run({E:[0,50,0,50]}).chosen.length,0)
 }
})
test('Alpha 17 contextual ranking keeps the gesture as secondary evidence',()=>{
 const rows=scenes('他整日把玩寒星剑。','与父亲争吵后便离开了家门。')
 rows[0].tags.push(['物品','寒星剑'])
 const r=recall({rows,query:'沈禾随手摸了摸寒星剑，忽然想起当年与父亲的争执。'})
 assert.equal(r.chosen[0].id,'E1')
 assert.ok(r.chosen[1].final>0)
 for(const e of r.chosen)assert.ok(Math.abs(e.actual.reduce((a,b)=>a+b,0)-100)<1e-8)
 assert.notDeepEqual(r.chosen[0].actual,r.effective.E)
})
test('Alpha 17 the local dictionary helps with indirect threats; attitude alone is insufficient',()=>{
 const rows=scenes('他很轻蔑。随即骤然发难，把来人吓退。','他很轻蔑。','他在岸边垂钓。')
 const query='见面就想给人一个下马威。'
 const r=recall({rows,query})
 assert.equal(r.chosen.length,1);assert.equal(r.chosen[0].id,'E0')
 assert.equal(r.chosen[0].clues.length,1)
 assert.equal(recall({rows,query,opts:{common:false}}).yaml,'')
})
test('Alpha 17 alias and real name keep both parts of a compound query in two slots',()=>{
 const rows=scenes('守军在城门口突然发难。','阿青哥哥赶来扶住了我。','我承诺替他重修塔楼。')
 const run=name=>recall({rows,dict:'ALIAS|陆青|阿青哥哥,阿青,青哥',query:'沈禾想起进城时遇到的伏击，又想起答应过'+name+'要替他做的事。',opts:{limit:2}}).chosen.map(x=>x.id)
 assert.deepEqual(run('陆青'),run('阿青哥哥'))
 assert.deepEqual(run('青哥').sort(),['E0','E2'])
})
test('Alpha 17 strongest detail leads, repeated support does not stack, inherited quotes cannot vote back',()=>{
 const rows=scenes('庭前对坐。')
 const run=()=>recall({rows,query:'约定，信物，口令，接头，暗号',opts:{graph:false,prf:false,detail:1}})
 const add=content=>rows.push({parent:'E0',id:'D'+rows.length,tags:[],floors:[0],content})
 add('苏堤口令')
 const first=run().chosen[0]
 assert.ok(first.proofScore>0)
 add('苏堤口令')
 // IDF changes with corpus size. Compare to the proof in this same run.
 const repeated=run().chosen[0]
 assert.equal(repeated.details.length,1)
 assert.equal(repeated.proofScore,repeated.details[0].score)
 assert.equal(repeated.detailGain,0)
 add('银环信物');add('约定渡河');add('接头暗号')
 const e=run().chosen[0]
 assert.ok(e.combined>=first.combined)
 assert.ok(e.detailGain>0&&e.detailGain<=4)
 assert.ok(e.combined<=Math.max(...e.details.map(x=>x.score))+4.0001)
 const literal=scenes('两人约定清晨出发。')
 literal.push({parent:'E0',id:'D0',content:'“天亮才行。”',tags:[],floors:[0]})
 const result=recall({rows:literal,query:'清晨出发的约定，原话怎么说？'})
 assert.equal(result.chosen[0].detailGain,0)
})
test('Alpha 17 link points take effect before allocation and low scores report threshold even when full',()=>{
 const rows=scenes('青石桥','西门','东门','后山')
 rows[0].related=[['E2','延续']]
 const vectors=Object.fromEntries([1,.61,.60,.20].map((x,i)=>['E'+i,[null,[x,Math.sqrt(1-x*x)]]]))
 const run=graph=>recall({query:'赴约',rows,vectors,qv:[1,0],opts:{limit:2,graph,prf:false}})
 assert.equal(run(false).chosen[1].id,'E1')
 const r=run(true)
 assert.equal(r.chosen[1].id,'E2')
 assert.equal(r.skipped.find(e=>e.id==='E3').reason,'低于事件阈值')
 for(const e of r.chosen)assert.equal(e.final,Math.min(100,e.combined-e.deduction+e.coverageBonus))
})
test('Alpha 17 exact duplicates across batches collapse without removing new facts or editing input',()=>{
 const rows=scenes('约定重铸长刀。','约定重铸长刀。','次日终于重铸长刀。')
 const before=structuredClone(rows)
 const result=recall({rows,query:'重铸长刀'})
 assert.equal(result.chosen.length,2)
 assert.equal(result.skipped[0].reason,'内容重复')
 assert.match(result.yaml,/次日终于/)
 assert.deepEqual(rows,before)
})

test('Alpha 18 groups standalone details by source, respects chronology and exact shared budget',()=>{
 const rows=scenes('看守灯塔。','留宿山中。','抵达城门。')
 for(let i=0;i<3;i++){
  rows[i].tags.push(['时间','午后'],['地点','驿站'+i])
  for(let j=0;j<4;j++)rows.push({id:'D'+i+j,parent:'E'+i,content:'青色暗格的信笺 '+i+j+' {{x}} 🏮',tags:[],floors:[i]})
 }
 const copy=structuredClone(rows)
 const run=(tokenLimit,limit=1)=>recall({rows,query:'青色暗格',opts:{limit,tokenLimit}})
 const r=run(4000)
 assert.equal(r.budget.slices,1)
 assert.equal(r.chosen.length,1)
 assert.equal(r.standalone.length,2)
 assert.equal(r.coverage,3)
 assert.equal(r.yaml.match(/"总结"/g).length,1)
 assert.equal(r.yaml.match(/"细节"/g).length,3)
 assert.equal(r.yaml.match(/信笺/g).length,12)
 assert.match(r.yaml,/驿站0[\s\S]*驿站1[\s\S]*驿站2/)
 assert.equal(r.channels.filter(x=>x.reason==='独立入选').length,8)
 for(const e of r.standalone){
  assert.equal(e.out.总结,undefined)
  assert.equal(e.out.时间,'午后')
  assert.equal(e.details.length,4)
  assert.ok(r.skipped.some(x=>x.id===e.id&&!x.out))
 }
 for(const n of [0,1,40,80,105,200,r.budget.tokens-1,r.budget.tokens]){
  const v=run(n)
  assert.equal(v.budget.tokens,estimate(v.yaml))
  assert.ok(v.budget.tokens<=n)
 }
 assert.equal(run(r.budget.tokens).yaml,r.yaml)
 assert.equal(run(4000,0).yaml,'')
 assert.deepEqual(rows,copy)
})
test('Alpha 18 inherited quotes stay with their parent when the summary limit is full',()=>{
 const rows=scenes('清晨出发的约定，城门汇合。','约定清晨出发，码头汇合。')
 for(let i=0;i<2;i++)rows.push({id:'D'+i,parent:'E'+i,content:'“天亮了就来吧，等我。”',tags:[],floors:[i]})
 const r=recall({rows,query:'清晨出发的约定，原话怎么说？',opts:{limit:1}})
 assert.equal(r.standalone.length,0)
 assert.equal(r.chosen[0].details.length,1)
 assert.equal(r.yaml.match(/等我/g).length,1)
 assert.equal(r.channels.filter(e=>e.reason==='需要所属正文').length,1)
})
test('Alpha 18 weak fragments never win alone, complete actions and registered aliases still work',()=>{
 const rows=scenes('孩子爬起来了。','他笑了起来，想要更大的鱼。','他拿起车票。')
 for(const query of ['陆青起来','陆青想要大的','阿青哥哥']){
  const r=recall({rows,query})
  assert.equal(r.yaml,'')
  assert.ok(r.skipped.every(e=>!e.coverageBonus))
  if(query==='阿青哥哥')assert.deepEqual(r.people,[])
 }
 assert.equal(recall({rows,query:'爬起来'}).chosen[0].id,'E0')
 const r=recall({rows,query:'阿青哥哥爬起来了',dict:'ALIAS|陆青|阿青哥哥'})
 assert.deepEqual(r.people,['陆青'])
 assert.equal(r.chosen[0].id,'E0')
})
test('Alpha 18 repair, near misses and incidental injuries keep distinct meanings',()=>{
 const rows=scenes('被人勒索财物。','用绳索勒住脖颈，被及时救下。','医治先前被勒伤的手。','拔出刀，随即震断。','看着断刃，答应明日重新淬炼续接。','工匠修好木门。')
 const r=recall({rows,query:'陆青差点被勒死'})
 assert.equal(r.chosen[0].id,'E1')
 assert.doesNotMatch(r.yaml,/勒索/)
 assert.equal(r.chosen[0].acts[0].to,'勒住')
 assert.ok([...r.chosen,...r.skipped].find(x=>x.id==='E2').acts[0].secondary)
 assert.deepEqual(recall({rows,query:'修刀'}).chosen.map(e=>e.id),['E4'])
})
test('Alpha 18 quotation evidence distinguishes a speaker, an addressee and unknown attribution',()=>{
 const rows=scenes('河边闲谈。','山上闲谈。','门口闲谈。')
 const lines=['沈禾向陆青认错：“我迟到了。”','陆青向沈禾认错：“我迟到了。”','低声认错：“我迟到了。”']
 lines.forEach((content,i)=>rows.push({...rows[i],content,parent:'E'+i,id:'D'+i}))
 const r=recall({rows,query:'陆青向沈禾道歉的原话是什么？',opts:{limit:1}})
 const match=i=>r.channels.find(e=>e.id==='D'+i).quoteMatch
 assert.equal(match(0).actor,-6);assert.equal(match(1).actor,6);assert.equal(match(2).actor,0)
 assert.equal(match(1).kind,8)
 assert.equal(r.chosen[0].id,'E1')
})
test('Alpha 18 physical hiding has one expansion vote, metaphorical hiding has none',()=>{
 const rows=scenes('潜伏在屋顶，藏身在烟囱后，躲藏至深夜。','一行人出城。')
 const run=query=>recall({rows,query,opts:{prf:false,graph:false}})
 const top=run('藏在哪里').chosen[0]
 assert.equal(top.related.length,1)
 assert.ok(top.expansionGain<=4)
 assert.ok(!run('藏在心里').extra.some(x=>x.to==='潜伏'))
 assert.ok(run('藏在房梁上').extra.some(x=>x.to==='潜伏'))
})
test('Alpha 18 garment attributes prefer a local match over unrelated objects',()=>{
 const rows=scenes('穿上外袍，拿起白色丝帕。','穿上月白蚕丝长袍。')
 const r=recall({rows,query:'陆青穿了什么颜色和材质的衣服？'})
 assert.equal(r.chosen[0].id,'E1')
 assert.ok(r.chosen[0].attributePoints>r.chosen[1].attributePoints)
})
test('Alpha 18 suppresses an embedded detail only when its summary actually fits',()=>{
 const rows=scenes('渡口暗格藏着银票。','渡口暗格藏着密信。')
 for(let i=0;i<2;i++)rows.push({...rows[i],parent:'E'+i,id:'D'+i})
 const r=recall({rows,query:'渡口暗格',opts:{limit:1}})
 assert.equal(r.chosen[0].details.length,0)
 assert.equal(r.standalone.length,1)
 assert.equal(r.yaml.match(/渡口暗格/g).length,2)
 assert.equal(r.channels.filter(x=>x.reason==='事件正文已包含').length,1)
})

test('Alpha 19 ignores unsupported comparisons but preserves the subject and exact wording',()=>{
 const rows=scenes('二人在街头发生争执。','那天他们忙着包装货物。')
 rows.push({id:'Dx',parent:'E0',content:'他的劝说激起了更大的怒火。',tags:[],floors:[0]})
 for(const q of ['哪只箱子更大','哪面镜子大一些，哪只杯子更小']){
  assert.equal(recall({rows,query:q}).yaml,'')
 }
 assert.match(recall({rows,query:'什么激起了更大的怒火？'}).yaml,/劝说/)
 assert.match(recall({rows,query:'哪句劝说让他更愤怒？'}).yaml,/劝说/)
})
test('Alpha 19 infers a hostile attempt from local evidence without naming an actor',()=>{
 const rows=scenes('沈禾听罢低头笑了。','陆青掏出匕首，猛然扑向对方，刀尖直指咽喉。','陆青低声告诫对方不要冒险。','风雪中，沈禾取出旧琴，约定明天修好琴弦。')
 for(const query of ['初见时，陆青竟然想要沈禾的命。','这人还打算取我性命。','当年他竟想置她于死地。']){
  const r=recall({rows,query,opts:{limit:1}})
  assert.equal(r.chosen[0]?.id,'E1')
  assert.ok(r.chosen[0].clues.length)
 }
 const mixed=recall({rows,query:'初见时这人竟想取我的性命，如今还约定明天修好琴弦。',opts:{limit:2}})
 assert.deepEqual(new Set(mixed.chosen.map(x=>x.id)),new Set(['E1','E3']))
 for(const query of ['这天气热得要命','他并不想要我的命','她想保住自己的性命','她还想要他的命令']){
  assert.ok(!recall({rows,query}).channels.some(x=>x.id==='E1'&&x.clues.length))
 }
 assert.ok(!recall({rows,query:'想取我的性命',opts:{common:false}}).channels.some(x=>x.id==='E1'&&x.clues.length))
})
test('Alpha 19 separates the requested consequence from a useful precursor',()=>{
 const rows=scenes('绳索勒住陆青的脖颈，他拼命挣脱。','同伴帮他换药时误碰了旧伤，鲜血随即涌出。','陆青说自己先前受了伤。')
 const query='他先前被勒伤了。后来为什么又流血了？'
 const r=recall({rows,query,opts:{limit:2}})
 assert.deepEqual(r.chosen.map(x=>x.id),['E1','E0'])
 assert.equal(recall({rows,query:'最初，他是被什么东西勒伤的？',opts:{limit:1}}).chosen[0].id,'E0')
 assert.equal(recall({rows,query:'他后来为何流了血？',opts:{limit:1}}).chosen[0].id,'E1')
})
test('Alpha 19 fallback does not fill unrelated slots from weak similarities',()=>{
 const rows=scenes('屋檐下挂着纸灯。','清晨推窗。')
 const vectors=Object.fromEntries(rows.map(x=>[x.id,[[.22,.98],[.21,.98]]]))
 const r=recall({rows,query:'山顶露营',vectors,qv:[1,0]})
 assert.equal(r.yaml,'')
 assert.ok(r.skipped.some(x=>x.backupBlocked))
 assert.equal(recall({rows,query:'纸灯',opts:{min:100,floor:1}}).chosen[0]?.id,'E0')
})
test('Alpha 19 discounts unsupported details but keeps strong semantic paraphrases',()=>{
 const rows=scenes('沈禾在老宅看见白鹭。','雨夜的回忆。')
 rows.push({id:'Dx',parent:'E1',content:'他听见树叶沙沙作响。',tags:[],floors:[1]})
 const run=v=>recall({rows,query:'白鹭',vectors:{Dx:[null,[v,Math.sqrt(1-v*v)]]},qv:[1,0],opts:{limit:1}})
 assert.ok(run(.59).channels.find(x=>x.id==='Dx').detailDiscount>0)
 assert.equal(run(.59).standalone.length,0)
 assert.equal(run(.95).standalone[0].details[0].id,'Dx')
})
test('Alpha 19 independent scene evidence also works for rescue and escape, and requires corroboration',()=>{
 const rows=scenes('船夫抛出一根长绳，拉住落水的少年。','少年割断绳索，翻墙而去。','船夫抛出一张渔网。')
 for(const [query,id] of [['他如何捡回一条命？','E0'],['他如何脱困？','E1']]){
  const r=recall({rows,query,opts:{limit:1}})
  assert.equal(r.chosen[0]?.id,id)
  assert.ok(!r.channels.find(x=>x.id==='E2')?.clues.length)
 }
})
test('Alpha 19 tool questions prefer direct use and do not join unrelated clauses',()=>{
 const rows=scenes('他受伤后才发现门被打开。','他用旧铁片撬开门锁。','他用毛巾擦了擦脸，窗子已经打开。')
 const query='他用什么工具打开门锁？'
 const r=recall({rows,query,opts:{limit:1}})
 assert.equal(r.chosen[0].id,'E1')
 assert.ok(r.chosen[0].clues.some(x=>x.includes('使用工具')))
 assert.ok(!r.channels.some(x=>x.id==='E2'&&x.clues.length))
})

test('Empty memory skips every retrieval path until the first summary, even after table updates',async t=>{
 const call=makeState(t),run=await setup(call)
 const sync=()=>call('sync',{hashes:['1','2'],forGeneration:true})
 const first=await sync()
 assert.equal(first.hasMemory,false)
 assert.equal(first.tableOnly,'')
 for(const action of ['recall','manualRecall','trial']){
  const r=await call(action,{query:'今夜有约吗？'})
  assert.equal(r.noMemory,true)
  assert.equal(r.yaml,'')
  assert.equal(r.vector,false)
  assert.equal(r.query,undefined)
  assert.equal(await call('record'),null)
 }
 await run('table','<Operations>INSERT|时空>地点|东门</Operations>')
 const only=await sync()
 assert.equal(only.hasMemory,false)
 assert.match(only.tableOnly,/东门/)
 assert.equal((await call('status')).tableOnly,undefined)
 const skipped=await call('recall',{query:'东门'})
 assert.equal(skipped.table,only.tableOnly)
 assert.equal(await call('record'),null)
 await run('small',text)
 const ready=await sync()
 assert.equal(ready.hasMemory,true)
 assert.equal(ready.tableOnly,undefined)
 const r=await call('recall',{query:'木盒'})
 assert.match(r.yaml,/木盒/)
 assert.equal((await call('record')).query,'木盒')
 await call('sync',{hashes:['changed','2']})
 assert.equal((await call('status')).hasMemory,false)
 assert.equal(await call('record'),null)
 assert.equal((await call('recall',{query:'木盒'})).noMemory,true)
})
