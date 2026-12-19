const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setup}=require('./lifecycle-fixture.cjs');
const {storage}=require('./protocol-fixture.cjs');
const {run}=require('../scripts/coach/adapter.cjs');
const {bundle}=require('../scripts/coach/build.cjs');
const date='2026-10-28';
async function fixture(){
  const f=await setup(),receipts=new Map();
  let saved=f.handle,lost=false;
  const client={rpc:async(name,args={})=>{
    if(name==='gymbro_lifecycle_snapshot')return {data:saved};
    const p=args.packet,operation=p?.operation??args.operation,key=JSON.stringify(operation);
    let result;
    if(receipts.has(key))result={...receipts.get(key),code:'REPLAY'};
    else if(name==='gymbro_lifecycle_resolve')result={code:'CANCELLED'};
    else if(p.expectedRevision!==saved.revision)result={code:'CONFLICT'};
    else {
      assert.equal(name,'gymbro_workout_mutate');
      assert.equal(p.ownerId,f.owner);
      saved={...saved,revision:String(Number(saved.revision)+1),rows:structuredClone(p.next)};
      result={code:'OK',result:p.result,operationRevision:saved.revision};
      receipts.set(key,result);
      if(lost){lost=false;throw Error('lost acknowledgement');}
    }
    return {data:{...result,snapshot:saved,operation}};
  }};
  const config={ownerId:f.owner,client,recoveryStorage:storage()};
  const call=(name,args)=>run(config,name,args);
  const context=()=>call('context',{date});
  const sessionId=f.sessionId,planSlotId='slot-1',exerciseId=(await context()).active.slots[0].actualExercise;
  const log={sessionId,planSlotId,exerciseId,performed:true,weight:80,unit:'lb',reps:8,requestId:'test-log-01',revision:'12'};
  return {f,call,context,config,log,client,lose:()=>{lost=true;},receipts};
}
test('coach only publishes projected facts and records performed sets with canonical identity',async()=>{
  const {call,context,log,receipts}=await fixture();
  const first=await context();
  assert.equal(first.active.id,log.sessionId);
  assert(!JSON.stringify(first).includes('signature'));
  assert.equal((await call('history',{exerciseId:log.exerciseId})).setup[0].text,'  setup\n');
  for(const extra of [{performed:false},{ownerId:'another'},{source:'manual'},{weight:-1},{planSlotId:'slot-2'},{exerciseId:'wrong'}])
    assert.equal((await call('log',{...log,...extra})).ok,false);
  assert.equal(receipts.size,0);
  const result=await call('log',log);
  assert.equal(result.code,'OK');
  const row=(await context()).active.sets.at(-1);
  assert.equal(row.id,result.setId);
  assert.equal(row.pain,null);
  assert.equal(row.source,'chatgpt');
  assert.equal((await call('log',log)).code,'CONFLICT');
  assert.equal((await call('log',{...log,revision:'13'})).code,'REPLAY');
  assert.equal((await call('log',{...log,revision:'13',reps:9})).code,'REQUEST_CONFLICT');
  assert.equal(receipts.size,1);
  assert.equal((await call('correct',{revision:'13',sessionId:log.sessionId,requestId:'fix-this-1',confirmed:true,setId:row.id,reps:10})).code,'OK');
  assert.equal((await context()).active.sets.at(-1).reps,10);
});
test('lost confirmation survives a fresh controller, blocks changes and resolves without duplication',async()=>{
  const {call,context,log,lose,receipts}=await fixture();
  lose();
  assert.equal((await call('log',log)).code,'OUTCOME_UNKNOWN');
  assert.equal((await context()).phase,'OUTCOME_UNKNOWN');
  assert.equal((await call('log',{...log,requestId:'test-log-02',revision:'13'})).ok,false);
  assert.equal((await call('resolve',{})).code,'REPLAY');
  assert.equal((await context()).phase,'READY');
  assert.equal(receipts.size,1);
});
test('session-local changes, notes, explicit finish, fresh start and owner isolation',async()=>{
  const {call,context,log,config}=await fixture();
  const {sessionId,planSlotId}=log;
  let n=0;
  async function act(name,params){
    return call(name,{revision:(await context()).revision,requestId:'test-action-'+(++n),...params});
  }
  const exerciseId=(await context()).active.planned[0].exercise;
  assert.equal((await act('substitute',{sessionId,planSlotId,exerciseId})).code,'OK');
  assert.equal((await act('note',{sessionId,planSlotId,exerciseId,scope:'exerciseSession',text:'seat 3',expectedText:'',confirmed:true})).code,'OK');
  assert.equal((await context()).observations.at(-1).text,'seat 3');
  assert.equal((await act('status',{sessionId,planSlotId,status:'skipped'})).code,'OK');
  assert.equal((await act('select',{sessionId,planSlotId:'slot-2'})).code,'OK');
  assert.equal((await act('finish',{sessionId,confirmed:true})).code,'CONFIRM_UNFINISHED');
  assert.equal((await act('finish',{sessionId,confirmed:true,allowPending:true})).code,'OK');
  assert.equal((await context()).active,null);
  assert.equal((await act('start',{date,templateId:'push',duration:60})).code,'OK');
  assert.notEqual((await context()).active.id,sessionId);
  await assert.rejects(run({...config,ownerId:'99999999-9999-4999-8999-999999999999'},'context',{date}));
});
test('hosted MCP discovery, private account linking, encrypted recovery and isolation',async t=>{
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(':memory:');
  db.exec(require('node:fs').readFileSync(require.resolve('../scripts/coach/0000_links.sql'),'utf8'));
  t.after(()=>db.close());
  const env={SESSION_KEY:Buffer.alloc(32,7).toString('base64'),DB:{prepare:sql=>({bind:(...args)=>({
    first:()=>db.prepare(sql).get(...args),run:()=>({meta:db.prepare(sql).run(...args)})
  })})}};
  const {f,client,log,lose}=await fixture();
  const worker=(await import('data:text/javascript;base64,'+Buffer.from(bundle()).toString('base64'))).default;
  const ref=require('../supabase/environments.json').production.projectRef;
  const base='https://'+ref+'.supabase.co',email='synthetic@example.invalid';
  let offline=false;
  t.mock.method(globalThis,'fetch',async(url,o)=>{
    if(offline)throw Error('private error');
    if(url===require('../cloud-authority.js')+'/api/workout-config')return Response.json({
      enabled:true,configured:true,environment:'production',url:base,projectRef:ref,
      publishableKey:'sb_publishable_synthetic_testing_only',allowedOwners:[f.owner]});
    assert.equal(new URL(url).origin,base);
    if(url.endsWith('/verify'))return Response.json({access_token:'test-secret',refresh_token:'test-refresh',expires_at:Date.now()/1000+3600});
    assert.equal(o.headers.Authorization,'Bearer test-secret');
    if(url.endsWith('/user'))return Response.json({email,id:f.owner,email_confirmed_at:'verified',is_anonymous:false});
    return Response.json((await client.rpc(url.split('/').at(-1),JSON.parse(o.body))).data);
  });
  const origin='https://private.example';
  const post=async(path,body,user='A',from=origin)=>(await worker.fetch(new Request(origin+path,{method:'POST',
    headers:{origin:from,'content-type':'application/json','oai-authenticated-user-id':user},body:JSON.stringify(body)}),env)).json();
  const rpc=(method,params,user)=>post('/mcp',{jsonrpc:'2.0',id:1,method,params},user);
  const invoke=async(name,args,user)=>JSON.parse((await rpc('tools/call',{name,arguments:args},user)).result.content[0].text);
  assert((await rpc('server/discover')).result.supportedVersions.includes('2026-07-28'));
  assert((await rpc('tools/list')).result.tools.some(t=>t.name==='log'));
  assert.equal((await invoke('context',{date})).code,'SIGN_IN_REQUIRED');
  const auth={action:'verify',email,code:'123456'};
  assert.equal((await post('/account',auth,'A','https://other.example')).ok,false);
  assert.equal((await post('/account',{...auth,code:'https://other.example/auth/v1/verify?token=123&type=magiclink'})).ok,false);
  assert.equal((await post('/account',auth)).connected,true);
  assert(!db.prepare('SELECT payload FROM links').get().payload.includes('test-secret'));
  assert.equal((await invoke('context',{date},'B')).code,'SIGN_IN_REQUIRED');
  assert.equal((await invoke('context',{date})).active.id,log.sessionId);
  lose();
  assert.equal((await invoke('log',log)).code,'OUTCOME_UNKNOWN');
  assert.equal((await invoke('resolve',{})).code,'REPLAY');
  assert.equal((await invoke('context',{date})).active.sets.at(-1).weight,80);
  offline=true;
  assert.equal((await invoke('context',{date})).code,'UNAVAILABLE');
});
