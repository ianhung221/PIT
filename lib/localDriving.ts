import {clearDeparture} from './straightSweep.ts';
import {vehicleColliderStrips} from './gameConfig.ts';
import {locateRoad} from './roadLocation.ts';
import type {RoadNetwork} from './roadNetwork.ts';
import {boxesOverlap,carBox,drivingFootprintOnRoad,drivingPoint,localIncidentFootprintClear,relativePosition,type DrivingCar,type DrivingObservation} from './drivingObservation.ts';
import {vehicleCapability} from './vehicleCapability.ts';

export interface LocalDrivingState {
 mode:'following'|'waiting'|'passing'|'braking'|'reversing'|'recovering'|'blocked';
 elapsed:number;stalled:number;attempts:number;offset:number;passSide:number;clearFor:number;
 lastX:number;lastZ:number;progress:number;reason:string;
 straightExit?:{x:number;z:number};
 retreat?:{x:number;z:number;distance:number};
 passPoint?:{x:number;z:number};
 passVehicleId?:string;passSpeed?:number;
 overtaking?:boolean;
 scan?:{age:number;x:number;z:number;yaw:number;turn:number;observation:DrivingObservation;clearance:number;leadSpeed:number;leadCar?:DrivingCar;reach:number};
}
export const makeLocalDriving=():LocalDrivingState=>({mode:'following',elapsed:0,stalled:0,attempts:0,offset:0,passSide:0,clearFor:0,lastX:NaN,lastZ:NaN,progress:0,reason:''});
const clamp=(x:number,a:number,b:number)=>Math.max(a,Math.min(b,x));
export interface LocalDrivingInput {network:RoadNetwork;car:DrivingCar;observation:DrivingObservation;dt:number;grip:number;speed:number;yawError:number;allowPass?:boolean;allowOvertake?:boolean;responding?:boolean;nearJunction?:boolean;roadYaw?:number;roadOffset?:number}

// A side-by-side scrape can leave the padded navigation boxes overlapping.
// Among police, only the trailing unit yields. An escaping suspect may also
// drive past a stationary flank. Verify every real strip pair
// has a separating axis that cannot close anywhere along the retreat.
function separatesStraight(car:DrivingCar,peer:DrivingCar,forwardExit=false){
 if(car.model==='suspect'&&!forwardExit&&peer.model!=='suspect')return clearDeparture(car,peer,-8);
 if(!car.model||!peer.model||peer.model==='suspect'||(forwardExit&&car.model!=='suspect')||
    Math.abs(peer.speed)>.15||Math.abs(peer.pose?.angularSpeed??0)>.1||Math.abs(car.pose?.angularSpeed??0)>.1||Math.abs(peer.lateralSpeed)>.15||Math.abs(car.speed)>2.5||
    (!forwardExit&&(car.model==='suspect'||Math.cos(car.yaw-peer.yaw)<.98)))return false;
 if(!forwardExit){
   // Project onto the shared heading. Swapping the cars reverses the
   // ordering, including when both bonnets are almost level.
   const lead=relativePosition(car,peer).forward-relativePosition(peer,car).forward;
   if(lead<0||lead===0&&(!car.id||!peer.id||car.id>=peer.id))return false;
 }
 if(forwardExit)return clearDeparture(car,peer,9);
 const strips=(c:DrivingCar)=>vehicleColliderStrips(c.model!).map(s=>({
   ...drivingPoint(c,0,-s.z),yaw:c.yaw,halfX:s.halfWidth,halfZ:s.halfLength}));
 const others=strips(peer);
 // Side clearance in the moving chassis frame is constant. Trailing
 // clearance grows monotonically. Include the rotated peer's whole strip.
 const cosine=Math.abs(Math.cos(car.yaw-peer.yaw)),sine=Math.abs(Math.sin(car.yaw-peer.yaw));
 return strips(car).every(a=>others.every(b=>{
   const {side,forward}=relativePosition(a,b);
   return Math.abs(side)>a.halfX+b.halfX*cosine+b.halfZ*sine ||
     (forwardExit?-forward:forward)>a.halfZ+b.halfZ*cosine+b.halfX*sine;
 }));
}

/** Validate the whole lateral transition, not just the proposed endpoint. */
export function localCorridorClear(input:LocalDrivingInput,side:number,distance:number,reverse=false,forwardExit=false){
 const {car,network,observation}=input,steps=Math.ceil(distance/.75);
 const body=carBox(car,.2),others=observation.cars.map(c=>carBox(c,.35));
 // Beyond the shoulder the dedicated rejoin planner owns all manoeuvres.
 const separating=(reverse||forwardExit)&&side===0?observation.cars.map(other=>separatesStraight(car,other,forwardExit)):undefined;
 const shoulder=(reverse||forwardExit)&&network.bounds&&locateRoad(network,car).deviation<=12;

 for(let i=1;i<=steps;i++){
  const d=distance*i/steps,t=Math.min(1,d/Math.max(10,Math.abs(car.speed)*1.2)),smooth=t*t*(3-2*t);
  const p=drivingPoint(car,side*smooth,d*(reverse?-1:1));
  const derivative=t<1?side*6*t*(1-t)/Math.max(10,Math.abs(car.speed)*1.2):0;
  const footprint={...body,...p,yaw:car.yaw-Math.atan(derivative)*(reverse?-1:1)};
  const onRoad=drivingFootprintOnRoad(network,footprint);
  // Paving is required for a pass. A short checked retreat may use the grass.
  const safeShoulder=shoulder&&distance<=(forwardExit?9:8)&&localIncidentFootprintClear(network,footprint,car);
  if(!onRoad&&!safeShoulder||observation.objects.some(o=>boxesOverlap(footprint,o)))return false;
  const horizon=Math.min(2,d/Math.max(4,Math.abs(car.speed)));
  if(observation.cars.some((c,index)=>{
   if(separating?.[index])return false;
   const predicted=drivingPoint(c,c.lateralSpeed*horizon,c.speed*horizon);
   return boxesOverlap(footprint,{...others[index],...predicted})||boxesOverlap(footprint,others[index]);
  }))return false;
 }
 return true;
}

/** Behaviour changes target pedals through the existing driver; never moves a body. */
export function stepLocalDriving(state:LocalDrivingState,input:LocalDrivingInput){
 const {car,observation,dt,grip}=input;state.elapsed+=dt;
 const moved=Number.isFinite(state.lastX)?Math.hypot(car.x-state.lastX,car.z-state.lastZ):0;state.lastX=car.x;state.lastZ=car.z;
 if(moved<2)state.progress+=moved;
 if(state.progress>12){state.attempts=0;state.progress=0;}
 const switchTo=(mode:LocalDrivingState['mode'],reason:string)=>{if(state.mode!==mode){state.mode=mode;state.elapsed=0;}state.reason=reason;};
 const forward=Math.max(0,car.speed);
 const ability=car.damage&&vehicleCapability(car.model??'patrol',forward,car.damage,grip,car.surfaces??['road','road','road','road'],false);
 const decel=Math.min(4*Math.max(.25,grip),ability?Math.max(.6,ability.braking*.58):Infinity);
 const braking=forward*forward/(2*decel);
 let clearance=Infinity,leadSpeed=0,leadCar:DrivingCar|undefined;
 // Sample along the desired heading arc. Static/dynamic geometry uses actual footprints.
 const reach=Math.min(75,Math.max(12,braking+forward*.8+8));
 if(state.scan)state.scan.age+=dt;
 const scan=state.scan;
 const reusable=scan&&scan.age<.05&&scan.observation===observation&&Math.abs(scan.yaw-car.yaw)<.03&&Math.abs(scan.turn-input.yawError)<.03&&reach<=scan.reach+1;
 if(reusable){
  const travelled=relativePosition({x:scan.x,z:scan.z,yaw:scan.yaw},car).forward;
  clearance=scan.clearance===Infinity?Infinity:Math.max(0,scan.clearance-travelled);
  leadSpeed=scan.leadSpeed;leadCar=scan.leadCar;
 }else{
 const body=carBox(car,.2),others=observation.cars.map(c=>carBox(c,.2));
 // Conservatively discard footprints that cannot intersect any sampled arc.
 // The arc's centre can deviate sideways by at most sin(.55 / 2) * reach;
 // the summed half-extents cover both rotated boxes and safety padding.
 const candidates=<T extends {x:number;z:number;halfX:number;halfZ:number}>(items:T[])=>items.filter(box=>{
  const p=relativePosition(car,box),margin=body.halfX+body.halfZ+box.halfX+box.halfZ;
  return p.forward>=-margin&&p.forward<=reach+margin&&Math.abs(p.side)<=reach*Math.sin(.275)+margin;
 });
 const possibleObjects=candidates(observation.objects);
 const possibleCars=candidates(others.map((box,index)=>({...box,index})));
 if(possibleCars.length||possibleObjects.length)for(let d=1;d<=reach;d+=1){
  const turn=clamp(input.yawError,-.55,.55)*Math.min(1,d/Math.max(8,forward));
  const angle=car.yaw+turn*.5,box={...body,x:car.x-Math.sin(angle)*d,z:car.z-Math.cos(angle)*d,yaw:car.yaw+turn};
  let hit:DrivingCar|undefined,objectHit=false;
  for(const other of possibleCars)if(boxesOverlap(box,other)){hit=observation.cars[other.index];break;}
  if(!hit)for(const object of possibleObjects)if(boxesOverlap(box,object)){objectHit=true;break;}
  if(hit||objectHit){clearance=d;leadCar=hit;leadSpeed=hit?Math.max(0,hit.speed*Math.cos(hit.yaw-car.yaw)):0;break;}
 }
 state.scan={age:0,x:car.x,z:car.z,yaw:car.yaw,turn:input.yawError,observation,clearance,leadSpeed,leadCar,reach};
 }
 let speed=input.speed,yawError=input.yawError;
 if(clearance<Infinity){
  const closing=Math.max(0,forward-leadSpeed);
  const room=clearance-2-closing*.25;
  // Speed matching alone leaves no buffer once a moving lead begins to brake.
  // Leave reaction room even when the lead is already turning across our arc.
  if(leadCar&&leadSpeed>1&&car.model!=='suspect'&&!input.allowOvertake){
   const reserve=room-.32*forward/Math.sqrt(Math.max(.25,grip));
   speed=Math.min(speed,Math.max(0,leadSpeed+.65*reserve));
  }
  speed=Math.min(speed,Math.max(0,leadSpeed+Math.sqrt(Math.max(0,room)*1.5*decel)));
 }
 const obstructed=clearance<Math.max(18,braking+forward*.8+12)&&leadSpeed<Math.max(2,input.speed*(input.allowOvertake?.98:.7));
 const wantsMove=input.speed>1;
 state.stalled=wantsMove&&Math.abs(car.speed)<.8&&moved<dt*.7?state.stalled+dt:Math.max(0,state.stalled-dt*2);
 // A responder approaching a stationary queue needs the full lane-change
 // distance. Waiting for bumper clearance can leave no room to steer out.
 if((input.responding||input.allowOvertake&&input.allowPass!==false)&&
   (state.mode==='following'||input.allowOvertake&&state.mode==='waiting')&&wantsMove&&!input.nearJunction&&
   forward<12&&Math.abs(yawError)<.12&&leadCar&&leadCar.model!=='suspect'&&Math.abs(leadCar.speed)<.45&&clearance>6){
  const side=[-4.2,4.2].find(s=>localCorridorClear(input,s,Math.max(26,clearance+12)));
  if(side!==undefined){
   state.passSide=side;state.passVehicleId=leadCar.id;state.passSpeed=0;
   state.passPoint=leadCar;state.overtaking=!!input.allowOvertake;state.clearFor=0;
   switchTo('passing','前往現場，提早繞過停車');
  }
 }
 if(state.mode==='following'&&obstructed)switchTo('waiting','前方受阻，減速觀察');
 if(state.mode==='waiting'){
  state.clearFor=obstructed?0:state.clearFor+dt;
  if(state.clearFor>.6)switchTo('following','通道已清空');
  else if(wantsMove&&state.elapsed>.65&&(leadSpeed<2||input.allowOvertake&&leadCar?.id)&&Math.abs(input.yawError)<.12&&input.allowPass!==false&&!input.nearJunction&&Math.abs(car.speed)<(input.allowOvertake?22:15)){
   // Route points already include the normal lane offset; this is a relative shift.
   const side=[-4.2,4.2].find(s=>localCorridorClear(input,s,Math.max(26,clearance+12)));
   if(side!==undefined){state.passSide=side;state.passVehicleId=leadCar?.id;state.passSpeed=leadSpeed;state.overtaking=!!input.allowOvertake;state.passPoint=drivingPoint(car,0,clearance+3);state.clearFor=0;switchTo('passing','通道可用，繞過前車');}
  }
 }
 if(state.mode==='passing'){
  const moving=state.passVehicleId?observation.cars.find(c=>c.id===state.passVehicleId):undefined;
  if(moving){state.passPoint={x:moving.x,z:moving.z};state.passSpeed=Math.max(0,moving.speed);}
  // A stopped vehicle may have joined traffic while we were passing it.
  // Once it pulls away, return to the lane when the corridor is clear.
  if(moving&&!state.overtaking&&moving.speed>Math.abs(car.speed)+2&&relativePosition(car,moving).forward>12){
   state.passPoint=undefined;
   state.passVehicleId=undefined;
  }
  if(state.overtaking&&!input.allowOvertake&&localCorridorClear(input,-state.offset,16)){
   state.overtaking=false;state.passVehicleId=undefined;state.passPoint=undefined;state.clearFor=2;state.reason='接替完成或收到新指令，安全回到隊形';
  }
  const blockedAhead=state.passPoint&&relativePosition(car,state.passPoint).forward>-6;
  state.clearFor=blockedAhead?0:state.clearFor+dt;
  if(state.clearFor>.4&&localCorridorClear(input,-state.offset,16)){state.passSide=0;if(Math.abs(state.offset)<.1)switchTo('following','回到追蹤路線');}
  // Leave time for the lateral offset to build before reaching a parked unit.
  // The collision scan still limits speed independently of the lane request.
  if(input.allowOvertake&&moving&&moving.model!=='suspect'&&Math.abs(moving.speed)<.45&&leadCar===moving){
   const shiftTime=Math.abs(state.passSide-state.offset)/1.5+.6;
   speed=Math.min(speed,Math.max(0,clearance-2)/shiftTime);
  }
  if(input.responding&&state.passPoint&&relativePosition(car,state.passPoint).forward>5)
   speed=Math.min(speed,4*Math.sqrt(grip));
  speed=Math.min(speed,input.allowOvertake?Math.max(7*Math.sqrt(grip),(state.passSpeed??0)+4*Math.sqrt(grip)):7*Math.sqrt(grip));
 }
 const wanted=state.mode==='passing'?state.passSide:0;
 state.offset+=clamp(wanted-state.offset,-dt*1.5,dt*1.5);
 if(state.stalled>2.2&&state.attempts<2&&['following','waiting','passing'].includes(state.mode))switchTo('braking','受阻，確認倒車空間');
 if(state.stalled>2.2&&state.attempts>=2&&['following','waiting','passing'].includes(state.mode))switchTo('blocked','多次嘗試仍受阻，等待或重新找路');
 if(state.mode==='braking'){
  speed=0;
  if(state.elapsed>.4&&Math.abs(car.speed)<.5){
   if(car.model==='suspect'&&wantsMove&&Math.abs(input.yawError)<.5&&observation.cars.some(c=>Math.hypot(c.x-car.x,c.z-car.z)<4&&separatesStraight(car,c,true))&&localCorridorClear(input,0,9,false,true)){
    state.straightExit={x:car.x,z:car.z};state.stalled=0;switchTo('recovering','低速直行離開側方障礙');
   }else if(localCorridorClear(input,0,4,true)){state.attempts++;state.stalled=0;switchTo('reversing','低速倒車離障');}
   else switchTo('blocked','後方無安全空間，等待通道');
  }
 }
 if(state.mode==='reversing'){
  // Commit to clearing the obstruction instead of retracing the same short
  // line. Only use a longer retreat if its entire initial sweep is free.
  state.retreat??={x:car.x,z:car.z,distance:(car.model==='suspect'||observation.cars.some(c=>separatesStraight(car,c)))&&localCorridorClear(input,0,8,true)?7:2.6};
  const backed=Math.hypot(car.x-state.retreat.x,car.z-state.retreat.z);
  speed=localCorridorClear(input,0,2,true)?-2*Math.sqrt(grip):0;
  yawError=0;
  if(backed>=state.retreat.distance||state.elapsed>state.retreat.distance/Math.sqrt(grip)+1||speed===0){
   state.retreat=undefined;speed=0;switchTo('recovering','重新對準可用路線');
  }
 }
 if(state.mode==='recovering'){
  if(state.straightExit){
   const remaining=6-Math.hypot(car.x-state.straightExit.x,car.z-state.straightExit.z);
   if(remaining>0&&state.elapsed<7&&wantsMove&&localCorridorClear(input,0,remaining+2,false,true)){
    return {speed:2*Math.sqrt(grip),yawError:0,laneOffset:0,blocked:false,mode:state.mode,clearance,reason:state.reason};
   }
   state.straightExit=undefined;
   switchTo('waiting','重新評估前方通道');
   return {speed:0,yawError:0,laneOffset:0,blocked:false,mode:state.mode,clearance,reason:state.reason};
  }
  speed=Math.min(speed,3*Math.sqrt(grip));
  if(state.elapsed>.5&&Math.abs(input.yawError)<.5&&car.speed>1)switchTo('following','重新跟隨路線');
  else if(state.elapsed>3)switchTo(state.attempts>=2?'blocked':'waiting','重新評估通道');
 }
 if(state.mode==='blocked'){
  speed=0;state.offset=0;
  // The forward scan follows the newly requested turn, so a clear alternate
  // route can release a wait even while the old straight-ahead route is blocked.
  const shortExit=car.model==='suspect'&&input.speed>1&&clearance>4&&
    Math.abs(input.yawError)<.45&&localCorridorClear(input,0,3);
  if(shortExit){
   switchTo('recovering','前方短通道開放，低速駛離');
   state.stalled=0;speed=Math.min(2*grip,input.speed);
  }else if(!obstructed&&clearance>10){state.clearFor+=dt;if(state.clearFor>1){state.stalled=0;switchTo('recovering','通道恢復，低速重新對準路線');}}
  else {
   state.clearFor=0;
   const shortRetreat=car.model==='suspect'&&state.elapsed>1&&state.attempts===0&&
    observation.cars.every(other=>Math.abs(other.speed)<.35)&&localCorridorClear(input,0,3,true);
   if(state.attempts<2&&state.elapsed>.5&&Math.abs(car.speed)<.5&&(shortRetreat||localCorridorClear(input,0,4,true))){
    state.attempts++;state.stalled=0;switchTo('reversing','後方通道恢復，低速倒車離障');
   }
  }
 }
 return {speed,yawError,laneOffset:state.offset,blocked:state.mode==='blocked',mode:state.mode,clearance,reason:state.reason};
}
