const origin=require('../../cloud-authority.js');
const {projectRef}=require('../../supabase/environments.json').production;
const url='https://'+projectRef+'.supabase.co';
const calls=new Set(['gymbro_lifecycle_snapshot','gymbro_lifecycle_resolve','gymbro_workout_mutate']);
function check(ok) { if(!ok)throw Error('ACCESS_DENIED'); }
async function connect(http=fetch) {
  const config=await http(origin+'/api/workout-config',{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
  check(config.ok);
  const cfg=await config.json();
  check(cfg.enabled===true && cfg.configured===true && cfg.environment==='production' &&
    cfg.url===url && cfg.projectRef===projectRef && Array.isArray(cfg.allowedOwners) &&
    /^sb_publishable_[A-Za-z0-9_-]{16,}$/.test(cfg.publishableKey));
  async function request(path,body,token) {
    const headers={apikey:cfg.publishableKey,'Content-Type':'application/json'};
    if(token)headers.Authorization='Bearer '+token;
    return http(url+path,{method:body===undefined?'GET':'POST',headers,body:JSON.stringify(body),
      redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)});
  }
  async function auth(path,body,token) {
    const response=await request('/auth/v1/'+path,body,token);
    check(response.ok);
    return response.json();
  }
  async function verify(session,expectedOwner,email) {
    check(typeof session.access_token==='string' && !!session.access_token &&
      typeof session.refresh_token==='string' && !!session.refresh_token && Number.isFinite(session.expires_at));
    const user=await auth('user',undefined,session.access_token);
    check(user.is_anonymous===false && !!user.email && !!user.email_confirmed_at &&
      cfg.allowedOwners.includes(user.id) && (!expectedOwner||expectedOwner===user.id) &&
      (!email||user.email.toLowerCase()===email.toLowerCase()));
    return {ownerId:user.id,access_token:session.access_token,refresh_token:session.refresh_token,expires_at:session.expires_at};
  }
  return {
    send:email=>auth('otp?redirect_to='+encodeURIComponent(origin+'/'),{email,create_user:false}),
    async signIn(email,code) {
      let body={email,token:code,type:'email'};
      if(!/^[0-9]{6,10}$/.test(code)) {
        const link=new URL(code);
        check(link.origin===url && link.pathname==='/auth/v1/verify' &&
          ['magiclink','email'].includes(link.searchParams.get('type')) && !!link.searchParams.get('token'));
        body={token_hash:link.searchParams.get('token'),type:'email'};
      }
      return verify(await auth('verify',body),null,email);
    },
    async open(saved,save) {
      check(saved?.ownerId && cfg.allowedOwners.includes(saved.ownerId));
      const renew=saved.expires_at*1000<=Date.now()+90000;
      const session=await verify(renew?await auth('token?grant_type=refresh_token',
        {refresh_token:saved.refresh_token}):saved,saved.ownerId);
      if(renew)save(session);
      const client={async rpc(name,body) {
        check(calls.has(name));
        const res=await request('/rest/v1/rpc/'+name,body??{},session.access_token);
        if(!res.ok)return {status:res.status,error:{code:(await res.json()).code}};
        return {data:await res.json()};
      }};
      return {ownerId:session.ownerId,client};
    },
    async logout(saved) {
      const res=await request('/auth/v1/logout?scope=local',{},saved.access_token);
      check(res.ok);
    }
  };
}
module.exports={connect};
