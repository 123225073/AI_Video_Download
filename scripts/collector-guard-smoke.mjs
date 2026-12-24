// Read-only recovery fixture: no certificate is installed and no proxy is changed.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {Store} from '../electron/store.js';import {CollectorConnection} from '../electron/collector-connection.js';
// The simulated owner must be the real parent of the guard. A sibling guard
// would survive even when the actual Windows job kills all child processes.
if(process.argv[2]==='--test-owner'&&process.send){
 const file=process.argv[3],id=path.basename(file,'.json').slice(6);
 const cx=new CollectorConnection({get(){}},path.resolve('bin'),path.dirname(file),()=>{});
 const {proxy,ownerStarted}=await cx.system('inspect');
 fs.writeFileSync(file,JSON.stringify({schema:1,id,owner:process.pid,ownerStarted,before:proxy,proxyAddress:'127.0.0.1:2023',certificateName:'Fengsha-WeChat-test',certificateAdded:false,phase:'prepared'}),{flag:'wx'});
 await cx.startGuard(file);
 process.send('ready');
 await new Promise(()=>setInterval(()=>{},1000));
}
const output=path.resolve('output',`collector-guard-${Date.now()}`),store=await Store.open(output,{}),connection=new CollectorConnection(store,path.resolve('bin'),output,()=>{});const result={output,changedSystemSettings:false,ok:false};
let owner;
try {
 const before=await connection.system('inspect'),id=randomUUID(),file=path.join(output,`lease-${id}.json`);
 owner=spawn(process.execPath,[process.argv[1],'--test-owner',file],{windowsHide:true,stdio:['ignore','ignore','inherit','ipc']});
 await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('guard not ready')),20000);
   owner.once('message',value=>{clearTimeout(timer);if(value==='ready')resolve();else reject(Error('unexpected guard status'));});
   owner.once('exit',()=>{clearTimeout(timer);reject(Error('owner exited before readiness'));});
   owner.once('error',error=>{clearTimeout(timer);reject(error);});
 });
 assert.equal(JSON.parse(fs.readFileSync(file)).phase,'prepared');owner.kill();
 for(let i=0;i<30;i++){if(JSON.parse(fs.readFileSync(file)).phase==='restored')break;await new Promise(r=>setTimeout(r,250));}
 assert.equal(JSON.parse(fs.readFileSync(file)).phase,'restored');const after=await connection.system('inspect');assert.deepEqual(after.proxy,before.proxy);result.nativeGuardStarted=true;result.deadOwnerDetected=true;result.proxyUnchanged=true;result.ok=true;
}catch(error){result.error=String(error.stack || error);process.exitCode=1;}
finally{owner?.kill();store.close();fs.writeFileSync(path.join(output,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));}
