import {parentPort} from 'node:worker_threads'
import {rpc} from './store.mjs'
parentPort.on('message',async({id,root,body,admin})=>{
 try{parentPort.postMessage({id,result:await rpc(root,body,admin)})}
 catch(e){parentPort.postMessage({id,error:e.message})}
})
