// The same closed schemas drive discovery and validation. No generic RPC tool.
const id = {type:'string', minLength:1, maxLength:160};
const date = {type:'string', pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'};
const text = {type:'string', maxLength:4000};
const yes = {type:'boolean', const:true};
const number = {type:'number'};
const performance = {
  weight:number, reps:{type:'integer'}, unit:{type:'string',enum:['lb','lb/side','assist lb','bodyweight']},
  rpe:number, rir:{type:'integer'}, pain:number, painArea:text, notes:text, complete:{type:'boolean'}
};
const write = {
  revision:{type:'string',pattern:'^(0|[1-9][0-9]{0,18})$'},
  requestId:{...id,pattern:'^[a-zA-Z0-9_-]{8,96}$',description:'Unique per intended change. Keep identical on retries.'}
};
const active = {...write,sessionId:id};
const slot = {...active,planSlotId:id};
function tool(name,description,properties,required=Object.keys(properties),readOnly=false) {
  return {name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},
    annotations:{readOnlyHint:readOnly,destructiveHint:!readOnly,idempotentHint:true,openWorldHint:false}};
}
const tools = [
  tool('context','Start here when the athlete arrives or resumes. Load workout_coach once, then read active workout, program and recent training by local date. Resume by reading, never by starting again.',
    {date},['date'],true),
  tool('history','Read exact exercise ID history and setup before each prescription. Offset pages older sets.',
    {exerciseId:id,offset:{type:'integer',minimum:0}},['exerciseId'],true),
  tool('resolve','Check the pending operation after lost confirmation. May cancel an uncommitted request. Read context again.',{}),
  tool('start','Start the chosen guided plan once on the local workout date.',
    {...write,date,templateId:id,duration:{type:'integer',enum:[30,60]}}),
  tool('guide','Explicitly enable guidance on an existing planned session.',active),
  tool('select','Navigate to one snapshot slot. Does not mark it done.',slot),
  tool('status','Explicitly mark one slot done or skipped.',{...slot,status:{type:'string',enum:['completed','skipped']}}),
  tool('substitute','Change only this session slot to an existing canonical exercise.',{...slot,exerciseId:id}),
  tool('log','Record a user-reported performed set only. Require verified current slot, exercise, load, unit and reps. Omit unreported optional fields.',
    {...slot,exerciseId:id,performed:yes,...performance},[...Object.keys(slot),'exerciseId','performed','weight','unit','reps']),
  tool('correct','Correct only supplied fields on a confirmed set in the active session.',
    {...active,setId:id,confirmed:yes,...performance},[...Object.keys(active),'setId','confirmed']),
  tool('note','Save confirmed text with exact prior text, empty if new. Include exerciseId for exercise scopes and planSlotId for exerciseSession.',
    {...active,scope:{type:'string',enum:['session','exercise','exerciseSession']},exerciseId:id,planSlotId:id,
      text:{...text,minLength:1},expectedText:text,confirmed:yes},[...Object.keys(active),'scope','text','expectedText','confirmed']),
  tool('finish','Only on clear end intent. Explicitly confirm pending work before allowing it to stay unfinished.',
    {...active,confirmed:yes,allowPending:{type:'boolean'}},[...Object.keys(active),'confirmed'])
];
function valid(name,args) {
  const schema=tools.find(t=>t.name===name)?.inputSchema;
  if (!schema || !args || typeof args!=='object' || Array.isArray(args) ||
      !schema.required.every(k=>Object.hasOwn(args,k))) return false;
  return Object.entries(args).every(([k,v])=>{
    if (!Object.hasOwn(schema.properties,k)) return false;
    const p=schema.properties[k];
    if (p.type==='integer' ? !Number.isSafeInteger(v) : typeof v!==p.type) return false;
    if (typeof v==='number' && (!Number.isFinite(v)||v<p.minimum)) return false;
    if (typeof v==='string' && (v.length<p.minLength || v.length>p.maxLength || (p.pattern&&!new RegExp(p.pattern).test(v)))) return false;
    return (!p.enum||p.enum.includes(v)) && (p.const===undefined||p.const===v);
  });
}
module.exports={tools,valid,performance};
