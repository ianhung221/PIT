import {pitMissionResolution} from './pitContact.ts';
import {CONTROL,PRACTICAL_HOLD,advanceControlTimers,assessVehicleControl,stepPracticalControl,
  sameControlGround,type ControlCar,type ControlAssessment,type PracticalControl,type ControlGeometry} from './vehicleControlAssessment.ts';

export type Unit=ControlCar & {id:string;available:boolean;autonomous?:boolean};
export interface SceneControl {
  elapsed:number;
  control:ControlAssessment;
  controlCheckedAt:number;
  checkedCars?:Unit[];
  practical?:PracticalControl;
  heldFor:number;
  disabledFor:number;
  confirmer?:string;
  responder?:string;
  onScene?:boolean;
}
const distance=(a:ControlCar,b:ControlCar)=>Math.hypot(a.x-b.x,a.z-b.z);
function valid(c:Unit){
  const p=c.pose;
  return !!c.id&&p&&[c.x,c.z,c.yaw,c.speed,c.lateralSpeed,c.angularSpeed,c.vertical,p.tilt,p.upDot,p.y,p.groundedWheels,
    p.quaternion.x,p.quaternion.y,p.quaternion.z,p.quaternion.w].every(Number.isFinite)&&
    Math.abs(Math.hypot(p.quaternion.x,p.quaternion.y,p.quaternion.z,p.quaternion.w)-1)<.001;
}
function ready(c:Unit){
  return c.available&&valid(c)&&c.pose!.headingValid&&!c.pose!.rolloverDisabled&&c.pose!.groundedWheels>=3;
}
function unchanged(list:Unit[]|undefined,now:Unit[]){
  return list?.length===now.length&&now.every(c=>{
    const old=list.find(o=>o.id===c.id);
    // A moving bystander outside bumper reach cannot certify either
    // enclosure or direct control. Recheck on approach, stop and every 0.1s.
    if(old&&c!==now[0]&&distance(c,now[0])>6&&distance(old,list[0])>6&&
      Math.hypot(c.speed,c.lateralSpeed)>=CONTROL.blockerSpeed&&
      Math.hypot(old.speed,old.lateralSpeed)>=CONTROL.blockerSpeed)return true;
    return old&&old.available===c.available&&distance(old,c)<.002&&Math.abs(old.yaw-c.yaw)<.001&&
      Math.abs(old.pose!.tilt-c.pose!.tilt)<.001&&Math.abs(old.pose!.y-c.pose!.y)<.002&&
      (Math.abs(old.vertical!)<CONTROL.disabledVerticalSpeed)===(Math.abs(c.vertical!)<CONTROL.disabledVerticalSpeed)&&
      old.pose!.groundedWheels===c.pose!.groundedWheels&&old.pose!.headingValid===c.pose!.headingValid&&
      old.pose!.rolloverDisabled===c.pose!.rolloverDisabled&&
      (Math.hypot(old.speed,old.lateralSpeed)<CONTROL.blockerSpeed)===(Math.hypot(c.speed,c.lateralSpeed)<CONTROL.blockerSpeed)&&
      (Math.abs(old.angularSpeed)<CONTROL.angularSpeed)===(Math.abs(c.angularSpeed)<CONTROL.angularSpeed);
  });
}

// Called exactly once per solved, unpaused mission step. Only the live world
// supplies observations. No AI planner or PIT score is an input to resolution.
export function resolveScene(state:SceneControl,target:Unit,police:Unit[],mobile:boolean,settled:boolean,
  geometry:()=>ControlGeometry,dt:number) {
  const speed=Math.hypot(target.speed,target.lateralSpeed);
  const clear=(reason:string,status:ControlAssessment['status']='uncertain')=>{
    state.control={reason,status,nodes:0};
    state.checkedCars=undefined;
    state.heldFor=0;
    state.practical=undefined;
    state.controlCheckedAt=state.elapsed;
  };
  const invalid=!valid(target)||new Set([target,...police].map(c=>c.id)).size!==police.length+1;
  if(!mobile&&!invalid){
    clear('嫌犯已失能，等待接地並停穩');
    const units=police.filter(ready).sort((a,b)=>distance(a,target)-distance(b,target)||a.id.localeCompare(b.id));
    const nearby=units.filter(c=>distance(target,c)<=12);
    const ground=nearby.length?geometry():[];
    const reachable=nearby.filter(c=>sameControlGround(target,c,ground));
    const stopped=reachable.filter(c=>Math.hypot(c.speed,c.lateralSpeed)<CONTROL.blockerSpeed&&
      Math.abs(c.vertical!)<CONTROL.disabledVerticalSpeed&&Math.abs(c.angularSpeed)<CONTROL.angularSpeed);
    const stable=settled&&speed<CONTROL.disabledSpeed&&Math.abs(target.vertical!)<CONTROL.disabledVerticalSpeed&&
      Math.abs(target.angularSpeed)<CONTROL.angularSpeed;
    const officer=stable?(stopped.find(c=>c.id===state.confirmer)??stopped[0]):undefined;
    const responder=officer??reachable.find(c=>c.autonomous)??units.find(c=>c.autonomous&&!nearby.includes(c));
    state.responder=responder?.id;
    state.onScene=!!responder&&reachable.includes(responder);
    if(officer?.id!==state.confirmer)state.disabledFor=0;
    else if(officer)state.disabledFor=advanceControlTimers(state,state.control,false,speed,dt,false,officer.id).disabledFor;
    state.confirmer=officer?.id;
    if(!officer)state.disabledFor=0;
    if(stable)state.control.reason=officer?'失能車已停穩，警方到場確認中':
      !units.length?'嫌犯失能，無可用警車，等待支援或重開':
      reachable.length?'嫌犯失能，請在現場停穩':nearby.length?'現場有阻隔，須到同側確認':'嫌犯失能，等待警車抵達 12 公尺內';
    return pitMissionResolution(false,speed,state.disabledFor,0);
  }
  state.disabledFor=0;
  state.onScene=false;
  state.confirmer=state.responder=undefined;
  if(invalid||police.some(c=>!valid(c))){
    clear('車輛資料或身分不完整，無法確認');
    return null;
  }
  if(speed>=CONTROL.speed||Math.abs(target.angularSpeed)>=CONTROL.angularSpeed||
    Math.abs(target.vertical!)>=CONTROL.disabledVerticalSpeed||!target.pose!.headingValid||target.pose!.groundedWheels<2){
    clear('嫌犯仍在移動、旋轉或尚未穩定接地','moving');
    return null;
  }
  const relevant=police.filter(c=>distance(c,target)<13);
  const cars=[target,...relevant];
  const due=state.elapsed-state.controlCheckedAt>=CONTROL.interval-1e-7||
    state.heldFor+dt>=CONTROL.hold||(state.practical?.seconds??0)+dt>=PRACTICAL_HOLD||
    !unchanged(state.checkedCars,cars);
  if(due){
    state.control=assessVehicleControl(target,relevant,geometry());
    state.checkedCars=cars;
    state.controlCheckedAt=state.elapsed;
  }
  state.practical=settled?stepPracticalControl(state.practical,state.control,target,relevant,dt,due):undefined;
  state.heldFor=advanceControlTimers(state,state.control,true,speed,dt).heldFor;
  if(!due)return null;
  return pitMissionResolution(true,speed,0,state.heldFor,state.practical?.seconds);
}
