const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {create,MAX_ITEMS,MAX_REQUESTS}=require('../src/automation.js');

const DAY=86400000,NOW=Date.parse('2026-12-04T08:00:00Z');
const requestID=n=>'request_'+String(n).padStart(16,'0');
const key=n=>'ITEM'+String(n).padStart(4,'0');
const item=(n,extra={})=>({id:n,key:key(n),libraryID:1,deleted:false,isRegularItem:()=>true,...extra});
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
const tick=()=>new Promise(done=>setImmediate(done));
async function until(condition){const end=Date.now()+2500;while(!await condition()){if(Date.now()>end)throw Error('Automation fixture timed out');await tick();}}
const input=(n,itemKeys=[key(1)])=>({requestId:requestID(n),itemKeys,allowAssist:false});
const record=(n,extra={})=>({requestId:requestID(n),libraryID:1,itemKeys:[key(1)],submittedAt:new Date(NOW).toISOString(),finishedSubmittingAt:new Date(NOW).toISOString(),phase:'submitted',summary:null,items:[{itemKey:key(1),itemID:1,taskID:'task-1',outcome:'queued'}],...extra});
const document=records=>JSON.stringify({schemaVersion:1,requests:records});
function environment({initial,at=NOW}={}){
  let content=initial,clock=at,captureHook=null,writeHook=null,itemHook=null,pdfHook=null,readFailure=false;
  const items=new Map([[key(1),item(1)],[key(2),item(2)]]),tasks=new Map(),pdfs=new Map(),calls=[],writes=[],lookups=[];
  const Zotero={DataDirectory:{dir:'/isolated/zotero'},Libraries:{userLibraryID:1,get(){return {editable:true,filesEditable:true};}},Items:{async getByLibraryAndKeyAsync(libraryID,itemKey){lookups.push([libraryID,itemKey]);return itemHook?itemHook(libraryID,itemKey):items.get(itemKey)||null;}}};
  const IOUtils={async exists(){return content!==undefined;},async readUTF8(){if(readFailure)throw Error('/private/read-error');return content;},async makeDirectory(){},async writeUTF8(file,value,options){writes.push({file,value,options});if(writeHook)await writeHook(file,value);content=value;}};
  const makeResult=values=>({selected:values.length,eligible:values.length,queued:values.length,skippedExistingPDF:0,retained:0,ignored:0,duplicates:0,failed:0,unprocessed:0,cancelled:false,
    itemResults:values.map(value=>{const taskID='task-'+value.id;return {libraryID:value.libraryID,itemID:value.id,itemKey:value.key,taskID,outcome:'queued'};})});
  const app={async captureItems(values,options){calls.push({items:[...values],options:{...options}});if(captureHook)return captureHook(values,options);
    const result=makeResult(values);for(const value of values){const taskID='task-'+value.id;if(!tasks.has(taskID))tasks.set(taskID,{id:taskID,libraryID:value.libraryID,itemID:value.id,itemKey:value.key,state:'queued',attachmentID:null,active:false,source:'',discoveryProvider:'',pdfHost:''});}return result;},
    getTaskStatuses(ids){return [...tasks.values()].filter(task=>ids.includes(task.id)).map(task=>({...task}));},
    getSnapshot(){return {tasks:[...tasks.values()],settings:{privateValue:'NEVER_RETURN_CREDENTIAL'},session:{secret:'NEVER_RETURN_SESSION'}};}};
  const options={Zotero,IOUtils,PathUtils:path.posix,app,version:'1.3.0',findExistingPDF:async value=>pdfHook?pdfHook(value):pdfs.get(value.key)||null,now:()=>clock};
  return {make:()=>create(options),Zotero,IOUtils,app,items,tasks,pdfs,calls,writes,lookups,makeResult,
    get content(){return content;},set clock(value){clock=value;},set captureHook(value){captureHook=value;},set writeHook(value){writeHook=value;},set itemHook(value){itemHook=value;},set pdfHook(value){pdfHook=value;},set readFailure(value){readFailure=value;}};
}
async function submitted(env,request=1){await until(()=>env.content&&JSON.parse(env.content).requests.find(value=>value.requestId===requestID(request))?.phase==='submitted');}

test('capture persists its claim before queueing and concurrent identical submissions queue once',async()=>{
  const env=environment(),api=env.make(),gate=deferred();let durableAtCapture=false;
  env.writeHook=async(_file,value)=>{if(JSON.parse(value).requests[0]?.phase==='starting')await gate.promise;};
  env.captureHook=async values=>{durableAtCapture=JSON.parse(env.content).requests[0]?.phase==='starting';return env.makeResult(values);};
  assert.deepEqual(await api.initialize(),{available:true});
  const first=api.capture(1,input(1)),second=api.capture(1,input(1));
  await until(()=>env.writes.length===1);assert.equal(env.calls.length,0);assert.equal(env.content,undefined);
  gate.resolve();const results=await Promise.all([first,second]);await submitted(env);
  assert.equal(env.calls.length,1);assert.equal(durableAtCapture,true);assert.equal(results[0].requestId,results[1].requestId);
  assert.equal(env.writes[0].options.tmpPath,env.writes[0].file+'.tmp');
  await api.stop();
});

test('submission finishing during PDF inspection cannot mix new phase with old pending item outcomes',async()=>{
  const env=environment(),api=env.make(),entered=deferred(),finish=deferred();
  await api.initialize();
  env.pdfHook=async()=>{entered.resolve();await finish.promise;return null;};
  const capture=api.capture(1,input(1));
  await entered.promise;
  await submitted(env);
  finish.resolve();
  const initial=await capture;
  assert.equal(initial.status,'starting');
  assert.equal(initial.settled,false,'the caller must continue polling a submission that began pending');
  assert.equal(initial.items[0].taskID,null);
  assert.equal(initial.items[0].outcome,'pending');
  assert.equal(initial.items[0].status,'pending');
  assert.equal(initial.counts.running,1);
  assert.equal(initial.counts.failed,0);
  env.pdfHook=null;
  const fresh=await api.status(1,{requestId:requestID(1)});
  assert.equal(fresh.status,'running');
  assert.equal(fresh.settled,false);
  assert.equal(fresh.items[0].taskID,'task-1');
  assert.equal(fresh.items[0].outcome,'queued');
  assert.equal(fresh.items[0].status,'running');
  assert.equal(env.calls.length,1);
  await api.stop();
});

test('same request ID with different keys is a conflict and different request IDs always request task reuse',async()=>{
  const env=environment(),api=env.make();await api.initialize();await api.capture(1,input(1));await submitted(env);
  await assert.rejects(api.capture(1,input(1,[key(2)])),error=>error.code==='REQUEST_CONFLICT'&&error.status===409);
  assert.equal(env.calls.length,1);await api.capture(1,input(2));await submitted(env,2);
  assert.equal(env.calls.length,2);
  for(const call of env.calls)assert.deepEqual(call.options,{allowAssist:false,openPreferences:false,reuseExisting:true});
  assert.equal(env.tasks.size,1);await api.stop();
});

test('only the user library and eligible regular items can be claimed; validation is all-or-nothing',async()=>{
  const cases=[
    {library:2,code:'INVALID_REQUEST'},
    {change:env=>env.Zotero.Libraries.get=()=>({editable:false,filesEditable:true}),code:'ITEM_NOT_ELIGIBLE'},
    {change:env=>env.Zotero.Libraries.get=()=>({editable:true,filesEditable:false}),code:'ITEM_NOT_ELIGIBLE'},
    {change:env=>env.items.delete(key(2)),code:'ITEM_NOT_FOUND'},
    {change:env=>env.items.set(key(2),item(2,{deleted:true})),code:'ITEM_NOT_FOUND'},
    {change:env=>env.items.set(key(2),item(2,{isRegularItem:()=>false})),code:'ITEM_NOT_FOUND'},
    {change:env=>env.items.set(key(2),item(2,{libraryID:2})),code:'ITEM_NOT_FOUND'},
    {change:env=>env.items.set(key(2),item(2,{key:key(3)})),code:'ITEM_NOT_FOUND'}
  ];
  for(const scenario of cases){const env=environment(),api=env.make();scenario.change?.(env);await api.initialize();
    await assert.rejects(api.capture(scenario.library||1,input(1,[key(1),key(2)])),error=>error.code===scenario.code);
    assert.equal(env.calls.length,0);assert.equal(env.content,undefined);assert.equal(env.writes.length,0);await api.stop();}
});

test('request validation rejects spending, extra commands, malformed IDs, duplicate keys and oversized batches',async()=>{
  const env=environment(),api=env.make();await api.initialize();
  const invalid=[
    [{...input(1),allowAssist:true},'ASSIST_NOT_ALLOWED'],[{...input(1),allowAssist:'false'},'ASSIST_NOT_ALLOWED'],
    [{...input(1),points:10},'INVALID_REQUEST'],[{...input(1),openPreferences:true},'INVALID_REQUEST'],
    [{...input(1),requestId:'short'},'INVALID_REQUEST_ID'],[{...input(1),requestId:'a'.repeat(81)},'INVALID_REQUEST_ID'],
    [{...input(1),itemKeys:[]},'INVALID_ITEM_KEYS'],[{...input(1),itemKeys:['notakey!']},'INVALID_ITEM_KEYS'],
    [{...input(1),itemKeys:[key(1),key(1)]},'INVALID_ITEM_KEYS'],[input(1,Array.from({length:MAX_ITEMS+1},(_,i)=>key(i+1))),'TOO_MANY_ITEMS']
  ];
  for(const [value,code]of invalid)await assert.rejects(api.capture(1,value),error=>error.code===code);
  assert.equal(env.calls.length,0);assert.equal(env.lookups.length,0);assert.equal(env.writes.length,0);
  await assert.rejects(api.status(1,{requestId:requestID(1),itemKeys:[key(1)]}),error=>error.code==='INVALID_REQUEST');await api.stop();
});

test('available status requires an actual local PDF and never exposes raw metadata, paths or session details',async()=>{
  const env=environment({initial:document([record(1)])}),api=env.make();
  env.tasks.set('task-1',{id:'task-1',libraryID:1,itemID:1,itemKey:key(1),state:'imported',attachmentID:101,source:'publisher',discoveryProvider:'openalex',pdfHost:'pdf.example',
    title:'NEVER_RETURN_TITLE',lastError:'/private/NEVER_RETURN_PATH',requestURL:'https://example/NEVER_RETURN_URL',secret:'NEVER_RETURN_CREDENTIAL'});
  await api.initialize();const absent=await api.status(1,{requestId:requestID(1)});
  assert.equal(absent.items[0].status,'needs_review');assert.equal(absent.items[0].attachmentID,null);assert.equal(absent.counts.available,0);
  env.pdfs.set(key(1),101);const available=await api.status(1,{requestId:requestID(1)});
  assert.equal(available.status,'completed');assert.equal(available.settled,true);assert.equal(available.items[0].attachmentID,101);
  assert.equal(available.items[0].source,'publisher');assert.equal(available.items[0].discoveryProvider,'openalex');assert.equal(available.items[0].pdfHost,'pdf.example');
  assert.equal(/NEVER_RETURN|\/private\//.test(JSON.stringify(available)),false);
  env.pdfs.set(key(1),102);const unrelated=await api.status(1,{requestId:requestID(1)});assert.equal(unrelated.items[0].source,'local');assert.equal(unrelated.items[0].discoveryProvider,'');assert.equal(unrelated.items[0].pdfHost,'');
  assert.equal(env.calls.length,0);assert.equal(env.writes.length,0);await api.stop();
});

test('current task identity, item deletion and PDF inspection errors cannot be mistaken for success',async()=>{
  const env=environment({initial:document([record(1)])}),api=env.make();await api.initialize();
  env.tasks.set('task-1',{id:'task-1',libraryID:2,itemID:1,itemKey:key(1),state:'imported',attachmentID:999});
  assert.equal((await api.status(1,{requestId:requestID(1)})).items[0].status,'interrupted');
  env.items.set(key(1),item(1,{id:999}));assert.equal((await api.status(1,{requestId:requestID(1)})).items[0].status,'missing_item');
  env.items.set(key(1),item(1,{deleted:true}));assert.equal((await api.status(1,{requestId:requestID(1)})).items[0].status,'missing_item');
  env.items.set(key(1),item(1));env.pdfHook=async()=>{throw Error('/private/NEVER_RETURN_PATH');};
  const failed=await api.status(1,{requestId:requestID(1)});assert.equal(failed.items[0].status,'error');assert.equal(failed.counts.failed,1);assert.equal(JSON.stringify(failed).includes('NEVER_RETURN'),false);
  await assert.rejects(api.status(2,{requestId:requestID(1)}),error=>error.code==='REQUEST_NOT_FOUND'&&error.status===404);await api.stop();
});

test('status separates active work from login, review, assistance, paused and unavailable results',async()=>{
  const env=environment({initial:document([record(1)])}),api=env.make();await api.initialize();
  for(const [state,status]of [['queued','running'],['resolving','running'],['downloading','running'],['needs_login','needs_login'],['manual_waiting','needs_login'],['needs_review','needs_review'],['manual_review','needs_review'],['submission_unknown','needs_review'],['waiting','waiting_assistance'],['available','waiting_assistance'],['paused','paused'],['not_found','not_found'],['closed','not_found'],['error','error']]){
    env.tasks.set('task-1',{id:'task-1',libraryID:1,itemID:1,itemKey:key(1),state,active:false});
    const result=await api.status(1,{requestId:requestID(1)});assert.equal(result.items[0].status,status,state);assert.equal(result.settled,status!=='running',state);assert.equal(result.counts.available,0);
  }
  env.tasks.get('task-1').active=true;assert.equal((await api.status(1,{requestId:requestID(1)})).items[0].status,'running');await api.stop();
});

test('a new request never replaces earlier request results and submitted requests survive restart without recapture',async()=>{
  const env=environment(),first=env.make();await first.initialize();await first.capture(1,input(1));await submitted(env);
  await first.capture(1,input(2,[key(2)]));await submitted(env,2);
  const result=await first.status(1,{requestId:requestID(1)});assert.deepEqual(result.items.map(value=>value.itemKey),[key(1)]);
  await first.stop();const restored=env.make();await restored.initialize();const restoredResult=await restored.status(1,{requestId:requestID(1)});
  assert.deepEqual(restoredResult,result);assert.equal(env.calls.length,2);
  await restored.capture(1,input(1));assert.equal(env.calls.length,2);assert.equal(JSON.parse(env.content).requests.length,2);await restored.stop();
});

test('restart marks incomplete submission interrupted, binds only the exact existing task and never requeues',async()=>{
  const pending=record(1,{phase:'starting',finishedSubmittingAt:null,itemKeys:[key(1),key(2)],items:[{itemKey:key(1),itemID:1,taskID:null,outcome:'pending'},{itemKey:key(2),itemID:2,taskID:null,outcome:'pending'}]});
  const env=environment({initial:document([pending])}),api=env.make();
  env.tasks.set('wrong-library',{id:'wrong-library',libraryID:2,itemID:1,itemKey:key(1),state:'imported'});
  env.tasks.set('created-before-crash',{id:'created-before-crash',libraryID:1,itemID:1,itemKey:key(1),state:'needs_login'});
  env.tasks.set('wrong-key',{id:'wrong-key',libraryID:1,itemID:2,itemKey:key(3),state:'queued'});
  assert.deepEqual(await api.initialize(),{available:true});const persisted=JSON.parse(env.content).requests[0];
  assert.equal(persisted.phase,'interrupted');assert.equal(persisted.items[0].taskID,'created-before-crash');assert.equal(persisted.items[1].taskID,null);
  const result=await api.status(1,{requestId:requestID(1)});assert.equal(result.status,'interrupted');assert.deepEqual(result.items.map(value=>value.status),['needs_login','interrupted']);
  await api.capture(1,input(1,[key(1),key(2)]));assert.equal(env.calls.length,0);await api.stop();
});

test('malformed receipts fail only automation initialization and preserve the original bytes',async()=>{
  const badRecord=record(1,{items:[{itemKey:key(2),itemID:1,taskID:null,outcome:'pending'}]});
  for(const initial of ['{broken',JSON.stringify({schemaVersion:2,requests:[]}),document([record(1),record(1)]),document([badRecord]),document([record(1,{phase:'unknown'})])]){
    const env=environment({initial}),api=env.make();assert.deepEqual(await api.initialize(),{available:false,reason:'AUTOMATION_UNAVAILABLE'});
    await assert.rejects(api.capture(1,input(2)),error=>error.code==='AUTOMATION_UNAVAILABLE'&&error.status===503);
    await assert.rejects(api.status(1,{requestId:requestID(1)}),error=>error.code==='AUTOMATION_UNAVAILABLE');await api.stop();
    assert.equal(env.content,initial);assert.equal(env.writes.length,0);assert.equal(env.calls.length,0);
  }
  const env=environment({initial:document([record(1)])}),api=env.make();env.readFailure=true;assert.equal((await api.initialize()).available,false);await api.stop();assert.equal(env.writes.length,0);
});

test('failure to persist the initial claim blocks capture and further automation calls',async()=>{
  const env=environment({initial:document([record(1)])}),api=env.make(),before=env.content;await api.initialize();
  env.writeHook=async()=>{throw Error('disk full /private/NEVER_RETURN_PATH');};
  await assert.rejects(api.capture(1,input(2)),error=>error.code==='AUTOMATION_UNAVAILABLE'&&error.status===503);
  assert.equal(env.calls.length,0);assert.equal(env.content,before);await assert.rejects(api.capture(1,input(3)),error=>error.code==='AUTOMATION_UNAVAILABLE');await api.stop();assert.equal(env.content,before);
});

test('failure to save submission results retains the durable claim and restart never queues the created task twice',async()=>{
  const env=environment(),api=env.make();await api.initialize();
  env.writeHook=async(_file,value)=>{if(JSON.parse(value).requests[0].phase==='submitted')throw Error('fixture final write failed');};
  await api.capture(1,input(1));await until(()=>env.writes.length===2);await api.stop();
  assert.equal(env.calls.length,1);assert.equal(JSON.parse(env.content).requests[0].phase,'starting');
  env.writeHook=null;const restored=env.make();assert.equal((await restored.initialize()).available,true);
  const persisted=JSON.parse(env.content).requests[0];assert.equal(persisted.phase,'interrupted');assert.equal(persisted.items[0].taskID,'task-1');
  await restored.capture(1,input(1));assert.equal(env.calls.length,1);await restored.stop();
});

test('stop waits for a pending claim and prevents it from creating tasks after shutdown',async()=>{
  const env=environment(),api=env.make(),gate=deferred();await api.initialize();env.writeHook=async()=>gate.promise;
  const capture=api.capture(1,input(1)),rejection=assert.rejects(capture,error=>error.code==='AUTOMATION_UNAVAILABLE');await until(()=>env.writes.length===1);
  let finished=false;const stopping=api.stop().then(()=>{finished=true;});await tick();assert.equal(finished,false);assert.equal(env.calls.length,0);
  gate.resolve();await rejection;await stopping;const value=env.content,writes=env.writes.length;await tick();await tick();
  assert.equal(env.calls.length,0);assert.equal(env.writes.length,writes);assert.equal(env.content,value);assert.equal(JSON.parse(value).requests[0].phase,'starting');
});

test('stop waits for an in-flight capture to record interruption and leaves no late writes',async()=>{
  const env=environment(),api=env.make(),gate=deferred();await api.initialize();env.captureHook=async values=>{await gate.promise;return env.makeResult(values);};
  const capture=api.capture(1,input(1));await until(()=>env.calls.length===1);
  let finished=false;const stopping=api.stop().then(()=>{finished=true;});await tick();assert.equal(finished,false);
  gate.resolve();await capture;await stopping;assert.equal(JSON.parse(env.content).requests[0].phase,'interrupted');
  const value=env.content,writes=env.writes.length;await tick();await tick();assert.equal(env.writes.length,writes);assert.equal(env.content,value);
  await assert.rejects(api.status(1,{requestId:requestID(1)}),error=>error.code==='AUTOMATION_UNAVAILABLE');
});

test('capacity is bounded and expired submitted receipts are pruned only when adding a new request',async()=>{
  const full=Array.from({length:MAX_REQUESTS},(_,n)=>record(n+1)),env=environment({initial:document(full)}),api=env.make();await api.initialize();
  await assert.rejects(api.capture(1,input(MAX_REQUESTS+1)),error=>error.code==='REQUEST_LIMIT_REACHED'&&error.status===429);assert.equal(env.calls.length,0);assert.equal(env.writes.length,0);
  env.clock=NOW+31*DAY;await api.capture(1,input(MAX_REQUESTS+1));await submitted(env,MAX_REQUESTS+1);
  assert.equal(JSON.parse(env.content).requests.length,1);assert.equal(env.calls.length,1);
  await assert.rejects(api.status(1,{requestId:requestID(1)}),error=>error.code==='REQUEST_NOT_FOUND');await api.stop();
});

test('an active claim is not expired by a later request even after the retention interval',async()=>{
  const env=environment(),api=env.make(),gate=deferred();await api.initialize();
  env.captureHook=async values=>{if(values[0].id===1)await gate.promise;return env.makeResult(values);};
  await api.capture(1,input(1));await until(()=>env.calls.length===1);env.clock=NOW+31*DAY;
  await api.capture(1,input(2,[key(2)]));await submitted(env,2);assert.equal(JSON.parse(env.content).requests.length,2);
  assert.equal((await api.status(1,{requestId:requestID(1)})).status,'starting');gate.resolve();await submitted(env,1);await api.stop();
});
