// Keep instrumentation out of React snapshots. Session ownership follows the
// driving state; nothing keeps a restarted mission alive.
export interface DriveSample {
  start:number; frameMs:number; steps:number; fixedMs:number;
  steering:number; wheel:number; yaw:number; cameraYaw?:number;
  inputAt?:number; physicsAt?:number;
}
type Trace={frames:DriveSample[];next:number;inputAt?:number;physicsAt?:number};
const traces=new WeakMap<object,Trace>();
function getTrace(owner:object) {
  let trace=traces.get(owner);
  if(!trace){trace={frames:[],next:0};traces.set(owner,trace);}
  return trace;
}
export function markInput(owner:object){
  const trace=getTrace(owner);
  trace.inputAt=performance.now();
  trace.physicsAt=undefined;
}
export function consumeInput(owner:object){
  const trace=traces.get(owner);
  if(trace?.inputAt!==undefined&&trace.physicsAt===undefined)trace.physicsAt=performance.now();
}
export function recordFrame(owner:object,sample:DriveSample){
  const t=getTrace(owner);
  if(t.physicsAt!==undefined){
    sample.inputAt=t.inputAt; sample.physicsAt=t.physicsAt;
    t.physicsAt=t.inputAt=undefined;
  }
  t.frames[t.next]=sample;
  t.next=(t.next+1)%240;
}
export function recordCamera(owner:object,yaw:number){
  const t=traces.get(owner);
  if(t?.frames.length)t.frames[(t.next+239)%240].cameraYaw=yaw;
}
export function clearTrace(owner:object){
  const t=traces.get(owner);
  if(t)t.inputAt=t.physicsAt=undefined;
}
export function recentFrames(owner:object){
  const t=traces.get(owner);
  return t?[...t.frames.slice(t.next),...t.frames.slice(0,t.next)]:[];
}
