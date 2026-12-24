import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {CollectorConnection} from '../electron/collector-connection.js';

test('page adapter is delivered inline even when every external asset request fails',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'fengsha-inline-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const bin=path.join(directory,'bin'),config=path.join(directory,'component.yaml');
  fs.mkdirSync(path.join(bin,'collector'),{recursive:true});
  fs.writeFileSync(path.join(bin,'collector','collector-content.js'),'window.adapterRan=true;');
  fs.writeFileSync(config,'inject:\n  globalScript: fengsha-content-old.js\n');
  const connection=new CollectorConnection({get:()=>null},bin,directory,()=>{});
  connection.listenerReleased=async()=>false; // Exercise the service-state fallback without real sockets.
  let values={'inject.globalScript':path.join(directory,'fengsha-content-old.js'),'inject.contentScript':''};
  let stopped=false;
  connection.api=async(route,body)=>{
    if(route==='/api/channels/status')return {available:true};
    if(route==='/api/config'&&!body)return {config_file:config,fields:Object.entries(values).map(([key,effective_value])=>({key,effective_value}))};
    if(route==='/api/proxy/config'){assert.equal(body.values['proxy.enabled'],false);assert.equal(body.restart,false);return {};}
    if(route==='/api/service/stop'){assert.deepEqual(body,{name:'interceptor'});return {};}
    if(route==='/api/proxy/status'){stopped=true;return {service:{status:'stopped',listening:false}};}
    if(route==='/api/config'){assert.equal(stopped,true,'old proxy must stop before application restart');values={...values,...body.values};return {restart_token:'one'};}
    if(route.startsWith('/api/restart/status'))return {restart_completed:true,config_applied:true};
    throw Error('stop-before-certificate');
  };
  await assert.rejects(connection.prepareComponent(),/stop-before-certificate/);
  // v260907 AppendScripts requires an external request, while contentScript is
  // read from disk and placed directly in the intercepted HTML response.
  const page={window:{}};
  if(values['inject.contentScript'])vm.runInNewContext(fs.readFileSync(values['inject.contentScript'],'utf8'),page);
  assert.equal(page.window.adapterRan,true,'the bridge must survive blocked /__assets/user requests');
  assert.equal(fs.existsSync(values['inject.globalScript']),false,'v260907 skips external injection for an absent script');
  assert.equal(page.window.__fengshaContentHash,connection.adapterFingerprint);
});

test('停止命令已成功且固定端口连续两次释放时，不再触发 Windows 证书库全量查询',async()=>{
  const c=Object.create(CollectorConnection.prototype),events=[];
  c.api=async route=>{events.push(route);return {};};
  c.listenerReleased=async port=>{events.push(port);return true;};
  await c.stopProxy();
  assert.deepEqual(events,['/api/proxy/config','/api/service/stop',2023,2023]);
});

test('Windows 综合查询超时后必须确认端口连续两次拒绝连接，单次断开不能视为已恢复',async()=>{
  const c=Object.create(CollectorConnection.prototype),events=[],released=[false,true,false,true,true];
  c.api=async route=>{
    events.push(route);
    if(route==='/api/proxy/status')throw new DOMException('timeout','TimeoutError');
    return {};
  };
  c.listenerReleased=async port=>{assert.equal(port,2023);return released.shift();};
  await c.stopProxy();
  assert.equal(released.length,0);
  assert.deepEqual(events,['/api/proxy/config','/api/service/stop','/api/proxy/status','/api/proxy/status']);
});

test('恢复期间服务已退出时必须双重确认服务和代理全部关闭，不能忽略其他错误',async()=>{
  const c=Object.create(CollectorConnection.prototype),ports=[];
  c.api=async()=>{throw new TypeError('fetch failed',{cause:{code:'ECONNREFUSED'}});};
  c.listenerReleased=async port=>{ports.push(port);return true;};
  await c.stopProxy();
  assert.deepEqual(ports,[2022,2023,2022,2023]);
  c.listenerReleased=async port=>port===2022;
  await assert.rejects(c.stopProxy(),/fetch failed/);
  c.api=async()=>{throw new Error('unexpected');};
  await assert.rejects(c.stopProxy(),/unexpected/);
});

test('stopping the proxy uses the service endpoint and waits for actual listener release',async()=>{
  const connection=Object.create(CollectorConnection.prototype),calls=[];let polls=0;
  connection.listenerReleased=async()=>false;
  connection.api=async(route,body)=>{
    calls.push(route);
    if(route==='/api/proxy/config'){assert.equal(body.restart,false);assert.equal(body.values['proxy.enabled'],false);return {};}
    if(route==='/api/service/stop'){assert.deepEqual(body,{name:'interceptor'});return {};}
    assert.equal(route,'/api/proxy/status');polls++;
    return {service:polls===1?{status:'stopped',listening:true}:{status:'stopped',listening:false}};
  };
  await connection.stopProxy();
  assert.deepEqual(calls,['/api/proxy/config','/api/service/stop','/api/proxy/status','/api/proxy/status']);
});

test('network restoration precedes proxy shutdown, with failure retained for retry',async()=>{
  const events=[],connection=Object.create(CollectorConnection.prototype);
  Object.assign(connection,{leaseFile:'owned-lease',leaseMode:'routed',system:async(action)=>events.push(action),stopProxy:async()=>{events.push('stop');throw Error('listener still active');},update(phase){this.state={phase};}});
  await assert.rejects(connection.finish(),/listener still active/);
  assert.deepEqual(events,['restore','stop']);assert.equal(connection.state.phase,'error');assert.equal(connection.leaseFile,'owned-lease');
  connection.members=new Set();connection.recover=async()=>events.push('recover');connection.status=()=>connection.state;
  await assert.rejects(connection.restore(),/listener still active/);assert.equal(connection.leaseFile,'owned-lease');
  connection.stopProxy=async()=>events.push('stopped');await connection.restore();assert.equal(connection.leaseFile,null);assert.equal(connection.state.phase,'idle');
});
