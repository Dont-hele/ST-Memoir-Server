import {nativeBody} from './providers.mjs'
import {parentPort} from 'node:worker_threads'
import {rpc} from './store.mjs'
parentPort.on('message',async({id,root,body,admin,ticket})=>{
 try{parentPort.postMessage({id,result:ticket?nativeBody(root,ticket,body):await rpc(root,body,admin)})}
 catch(e){parentPort.postMessage({id,error:e.message})}
})
