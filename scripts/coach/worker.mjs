// Bundled with the repository's unchanged DOM-free actions by build.cjs.
const response=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
const bad=code=>({ok:false,code});
const encode=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes)));
const decode=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const utf=new TextEncoder();
async function protect(secret,subject,value,open=false) {
  const key=await crypto.subtle.importKey('raw',decode(secret),'AES-GCM',false,['encrypt','decrypt']);
  const iv=open?decode(value.split('.')[0]):crypto.getRandomValues(new Uint8Array(12));
  const options={name:'AES-GCM',iv,additionalData:utf.encode(subject)};
  if(open)return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(options,key,decode(value.split('.')[1]))));
  return encode(iv)+'.'+encode(await crypto.subtle.encrypt(options,key,utf.encode(JSON.stringify(value))));
}
async function linked(env,user,task) {
  const db=env.DB,lease=crypto.randomUUID(),now=Date.now();
  const row=await db.prepare('INSERT INTO links (subject,lease,until_ms) VALUES (?,?,?) ON CONFLICT(subject) DO UPDATE SET lease=excluded.lease,until_ms=excluded.until_ms WHERE links.until_ms<? RETURNING payload')
    .bind(user,lease,now+120000,now).first();
  if(!row)return bad('BUSY');
  try {
    const state=row.payload?await protect(env.SESSION_KEY,user,row.payload,true):{};
    const persist=async()=>{
      const blob=await protect(env.SESSION_KEY,user,state);
      const saved=await db.prepare('UPDATE links SET payload=? WHERE subject=? AND lease=?').bind(blob,user,lease).run();
      if(saved.meta.changes!==1)throw Error('LOST_LEASE');
    };
    return await task(state,persist);
  }finally{
    await db.prepare('UPDATE links SET until_ms=0 WHERE subject=? AND lease=?').bind(user,lease).run();
  }
}
async function perform(env,user,name,args,web=false) {
  return linked(env,user,async(state,persist)=>{
    if(web&&name==='check')return {ok:true,connected:!!state.session,pending:!!state.pending};
    if(web&&name==='forget'){
      if(state.pending)return bad('RESOLVE_FIRST');
      if(state.session) {
        let revoked=false;
        try{
          const account=await connect();
          await account.open(state.session,s=>{state.session=s;});
          await account.logout(state.session);
          revoked=true;
        }catch{ /* Still remove local authorization when the provider is offline. */ }
        delete state.session;
        await persist();
        return {ok:true,connected:false,revoked};
      }
      return {ok:true,connected:false};
    }
    if(web&&(name==='send'||name==='verify')) {
      const email=args.email?.trim();
      if(!email||email.length>254||!email.includes('@'))return bad('CHECK_EMAIL');
      const account=await connect();
      if(name==='send'){
        if(Date.now()-(state.lastSent??0)<60000)return bad('WAIT_ONE_MINUTE');
        state.lastSent=Date.now();
        await persist();
        await account.send(email);
        return {ok:true};
      }
      const s=await account.signIn(email,args.code.trim());
      if(state.session&&s.ownerId!==state.session.ownerId)return bad('DISCONNECT_FIRST');
      state.session=s;
      await persist();
      return {ok:true,connected:true};
    }
    if(web)return bad('INVALID');
    if(!state.session)return bad('SIGN_IN_REQUIRED');
    const account=await connect();
    let renewed=false;
    const access=await account.open(state.session,s=>{state.session=s;renewed=true;});
    if(renewed)await persist();
    const recoveryStorage={getItem:()=>state.pending??null,setItem:(_,v)=>{state.pending=v;},removeItem:()=>{delete state.pending;}};
    const result=await run({...access,recoveryStorage,beforeSend:persist},name,args);
    if(name!=='context'&&name!=='history')await persist();
    return result;
  });
}
async function mcp(request,env,user) {
  const msg=await request.json(), id=msg?.id??null;
  const error=(code,message)=>response({jsonrpc:'2.0',id,error:{code,message}});
  const reply=result=>response({jsonrpc:'2.0',id,result});
  if(msg?.jsonrpc!=='2.0'||typeof msg.method!=='string')return error(-32600,'Invalid request');
  if(!Object.hasOwn(msg,'id'))return new Response(null,{status:202});
  if(typeof id!=='string'&&!Number.isSafeInteger(id))return error(-32600,'Invalid ID');
  if(msg.method==='server/discover')return reply({supportedVersions:['2026-07-28'],capabilities:{tools:{}},
    serverInfo:{name:'GymBro Coach',version:'1.0.0'},instructions:policy});
  if(msg.method==='initialize')return reply({protocolVersion:'2025-11-25',capabilities:{tools:{}},
    serverInfo:{name:'GymBro Coach',version:'1.0.0'},instructions:policy});
  if(msg.method==='ping')return reply({});
  if(msg.method==='tools/list')return reply({tools:[...tools,{
    name:'workout_coach',description:'Read the GymBro coaching instructions once at workout activation, then call context.',
    inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}
  }]});
  if(msg.method!=='tools/call')return error(-32601,'Unknown method');
  if(!user)return error(-32001,'Sign in to this private Site');
  const name=msg.params?.name,args=msg.params?.arguments??{};
  if(name==='workout_coach' && Object.keys(args).length===0)return reply({content:[{type:'text',text:coachInstructions}]});
  if(!valid(name,args))return error(-32602,'Unknown tool or invalid arguments');
  let result;
  try {result=await perform(env,user,name,args);}
  catch(e){result=bad(e.message==='ACCESS_DENIED'?'RECONNECT_GYMBRO':'UNAVAILABLE');}
  if(!result.ok)result.advice='No verified save. Re-read context and resolve pending operations before resubmitting. Never assume missing history.';
  return reply({isError:!result.ok,content:[{type:'text',text:JSON.stringify(result)}]});
}
export default {
  async fetch(request,env) {
    const url=new URL(request.url),user=request.headers.get('oai-authenticated-user-id');
    try {
      if(url.pathname==='/mcp'&&request.method==='POST')return await mcp(request,env,user);
      if(!user)return response(bad('SIGN_IN_REQUIRED'),401);
      if(url.pathname==='/'&&request.method==='GET')return new Response(page,{headers:{
        'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"}});
      if(url.pathname==='/ui.js'&&request.method==='GET')return new Response(ui,{headers:{'Content-Type':'text/javascript','Cache-Control':'no-store'}});
      if(url.pathname==='/account'&&request.method==='POST'&&request.headers.get('origin')===url.origin&&
        request.headers.get('content-type')==='application/json'){
        const args=await request.json();
        return response(await perform(env,user,args.action,args,true));
      }
      return response(bad('NOT_FOUND'),404);
    }catch{return response(bad('CHECK_LINK_OR_CONNECTION'),400);}
  }
};
