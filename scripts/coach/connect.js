const el=id=>document.getElementById(id);
async function account(action){
  const message=el('message');
  message.textContent='Checking connection…';
  for(const button of document.querySelectorAll('button'))button.disabled=true;
  try {
    const body={action};
    if(['send','verify'].includes(action))body.email=el('email').value;
    if(action==='verify'){body.code=el('code').value;el('code').value='';}
    const res=await fetch('/account',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data=await res.json();
    if(!data.ok){
      message.textContent=({BUSY:'Another request is running. Try again shortly.',WAIT_ONE_MINUTE:'Please wait a minute before requesting another email.',
        RESOLVE_FIRST:'Ask the coach to check your pending save first.'})[data.code]||
        'Could not verify your connection. Check the email and use a fresh, unopened link. Reload this page to start again.';
      return;
    }
    message.textContent='';
    if(action==='send'){
      el('verify').hidden=false;el('code').required=true;el('email').readOnly=true;
      el('submit').textContent='Connect GymBro';el('code').focus();
      return;
    }
    el('link').hidden=data.connected;
    el('ready').hidden=!data.connected;
    el('title').textContent=data.connected?'GymBro is linked':'Connect GymBro';
    el('intro').hidden=data.connected;
    if(action==='forget'){
      el('email').readOnly=false;el('verify').hidden=true;el('code').required=false;
      el('submit').textContent='Send sign-in email';
      message.textContent=data.revoked===false?'Disconnected here. Remote sign-out could not be confirmed.':'Disconnected.';
    }
  }catch{message.textContent='Connection unavailable. Reload to try again.';}
  finally{for(const button of document.querySelectorAll('button'))button.disabled=false;}
}
el('link').onsubmit=e=>{e.preventDefault();account(el('verify').hidden?'send':'verify');};
el('unlink').onclick=()=>account('forget');
account('check');
