const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {webcrypto}=require('node:crypto');
const {valid,performance}=require('./tools.cjs');

// Load only the fixed, DOM-free GymBro modules. No input is evaluated.
const runtime=vm.createContext({structuredClone,crypto:webcrypto,TextEncoder,TextDecoder});
for(const file of ['seed','workout-data','workout-sessions','guided-workouts','performance-context',
  'workout-actions','exercise-identity','operational-diagnostics','workout-concurrency',
  'workout-repository','app-version','workout-lifecycle']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../..',file+'.js'),'utf8'),runtime,{filename:file+'.js'});
}
const {WorkoutLifecycle,WorkoutRepository,WorkoutConcurrency,validDate}=
  vm.runInContext('({WorkoutLifecycle,WorkoutRepository,WorkoutConcurrency,validDate})',runtime);
const pick=(row,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(row,k)).map(k=>[k,row[k]]));
const fields=Object.keys(performance);
const setView=s=>pick(s,['id','sessionId','planSlotId','date','exercise','source',...fields]);
const noteView=n=>pick(n,['sessionId','planSlotId','exercise','text']);
const sessionView=s=>({
  ...pick(s,['id','date','status','templateId','duration','setIds']),
  currentSlotId:s.guided?.currentSlotId??null,
  planned:s.planSnapshot?.slots.map(p=>pick(p,['id','exercise','role']))??[],
  slots:s.guided?.slots.map(p=>pick(p,['planSlotId','actualExercise','status']))??[]
});
const failure=code=>({ok:false,code});
function read(initial,name,args,phase) {
  const {document,revision}=initial;
  const data=WorkoutRepository.presentation(document);
  const catalog=document.catalog.exercises.map(e=>pick(e,['id','displayName','equipment','primary','state']));
  const {sets,sessions,noteScopes,program}=data;
  const active=sessions.find(s=>s.id===data.activeSessionId);
  const common={ok:true,revision,phase};
  if(name==='history') {
    const exercise=catalog.find(e=>e.id===args.exerciseId);
    if(!exercise) return failure('UNKNOWN_EXERCISE');
    const match=r=>r.exercise===exercise.id;
    const rows=sets.filter(match).sort((a,b)=>b.date.localeCompare(a.date));
    const offset=args.offset??0, end=offset+30;
    return {...common,exercise,sets:rows.slice(offset,end).map(setView),total:rows.length,
      nextOffset:end<rows.length?end:null,setup:noteScopes.exercise.filter(match).map(noteView),
      observations:noteScopes.exerciseSession.filter(match).slice(-20).map(noteView)};
  }
  if(!validDate(args.date))return failure('INVALID_DATE');
  const start=new Date(args.date+'T12:00:00Z');
  start.setUTCDate(start.getUTCDate()-6);
  const from=start.toISOString().slice(0,10);
  const recent=row=>row.date>=from && row.date<=args.date;
  const recentSessions=sessions.filter(recent);
  const include=new Set([data.activeSessionId,...recentSessions.map(s=>s.id)]);
  const byId=new Map(sets.map(s=>[s.id,s]));
  const latest=sessions.filter(s=>s.date<=args.date && s.status==='completed').sort((a,b)=>b.date.localeCompare(a.date))[0];
  if(latest)include.add(latest.id);
  return {...common,from,through:args.date,profileAvailable:false,catalog,
    program:{...pick(program,['activeTemplateId','activeDuration']),templates:program.templates.map(t=>({
      ...pick(t,['id','name']),slots:t.slots.map(s=>pick(s,['exercise','role','short']))
    }))},
    active:active?{...sessionView(active),sets:active.setIds.map(id=>setView(byId.get(id)))}:null,
    lastCompleted:latest?sessionView(latest):null,
    recentSessions:recentSessions.map(sessionView),
    recentSets:sets.filter(s=>recent(s)&&(!active||s.sessionId!==active.id)).map(setView),
    sessionNotes:noteScopes.session.filter(n=>include.has(n.sessionId)).map(noteView),
    observations:noteScopes.exerciseSession.filter(n=>include.has(n.sessionId)).map(noteView)};
}
function action(name,input,data) {
  const {sessionId,planSlotId,exerciseId,scope,requestId}=input;
  if(name==='start')return ['startGuidedSession',pick(input,['date','templateId','duration'])];
  const session=data.sessions.find(s=>s.id===sessionId && s.id===data.activeSessionId);
  if(!session)return null;
  const guided=session.guided;
  const slot=guided?.slots.find(p=>p.planSlotId===planSlotId);
  const target={sessionId,expectedRevision:guided?.revision};
  const at={...target,planSlotId};
  switch(name) {
    case 'guide':return ['enableGuidance',sessionId];
    case 'select':return ['selectGuidedSlot',at];
    case 'status':return ['setGuidedSlotStatus',{...at,status:input.status}];
    case 'substitute':return ['substituteGuidedExercise',{...at,exercise:exerciseId}];
    case 'log':
      if(!slot || slot.status!=='pending' || guided.currentSlotId!==planSlotId || slot.actualExercise!==exerciseId)return null;
      return ['logGuidedSet',{...at,exercise:exerciseId,requestId,pain:null,...pick(input,fields)}];
    case 'correct':
      if(!session.setIds.includes(input.setId)||!Object.keys(pick(input,fields)).length)return null;
      return ['editSet',input.setId,pick(input,fields)];
    case 'note': {
      const note=pick(input,['scope','text','expectedText']);
      if(scope==='session' && (exerciseId||planSlotId))return null;
      if(scope==='exercise' && (!exerciseId||planSlotId))return null;
      if(scope==='exerciseSession' && (!slot||slot.actualExercise!==exerciseId))return null;
      if(scope!=='exercise')note.sessionId=sessionId;
      if(scope!=='session')note.exercise=exerciseId;
      if(scope==='exerciseSession')note.planSlotId=planSlotId;
      return ['saveScopedNote',note];
    }
    case 'finish':return guided?['finishGuidedSession',{...target,allowPending:input.allowPending===true}]:
      ['completeSession',sessionId];
  }
}
function receipt(result,controller) {
  const {phase,revision}=controller.getStatus();
  return {ok:result.ok,code:result.code,phase,revision,
    ...pick(result,['operationRevision','setId','sessionId','deleted'])};
}
async function run({client,ownerId,recoveryStorage,beforeSend},name,input) {
  if(!valid(name,input))return failure('INVALID_ARGUMENTS');
  const lifecycle=WorkoutLifecycle.createRepository({client,ownerId});
  const initial=await lifecycle.load();
  if(initial.status!=='healthy')return failure('OPEN_GYMBRO_TO_RECOVER');
  const domain=WorkoutRepository.create({client,ownerId});
  const repository={...domain,load:lifecycle.load,resolve:lifecycle.resolve,
    submit:async packet=>{
      if(beforeSend)await beforeSend();
      return domain.submit(packet);
    }};
  const controller=WorkoutConcurrency.create({initial,repository,recoveryStorage,
    createRequestId:()=>input.requestId,
    prepare:async(base,method,args)=>{
      const change=await WorkoutRepository.prepareAction(base,method,args,{createId:()=>crypto.randomUUID()});
      // The browser's record() defaults to manual. Stamp only this newly created
      // row before the repository validates and projects the entire candidate.
      if(method==='logGuidedSet'&&change.candidate) {
        const row=change.candidate.document.data.sets.find(s=>s.id===change.result.setId);
        row.source='chatgpt';
      }
      return change;
    }});
  const {phase}=controller.getStatus();
  if(name==='context'||name==='history')return read(initial,name,input,phase);
  if(name==='resolve') {
    if(phase!=='OUTCOME_UNKNOWN')return failure(phase==='READY'?'NO_PENDING_REQUEST':phase);
    const pending=controller.getStatus().operation;
    return {...receipt(await controller.resolve(),controller),action:pending[0],requestId:pending.at(-1)};
  }
  if(phase!=='READY')return failure(phase);
  if(initial.revision!==input.revision)return failure('CONFLICT');
  const args=action(name,input,WorkoutRepository.presentation(initial.document));
  if(!args)return failure('CHECK_ACTIVE_TARGET');
  return receipt(await controller.execute(...args),controller);
}
module.exports={run};
