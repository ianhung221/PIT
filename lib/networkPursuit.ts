import {networkIndex,otherEnd,type RoadNetwork} from './roadNetwork.ts';
import {locateRoad,locationSegment,type RoadLocation} from './roadLocation.ts';
import {routePoints,approachRoad,type DirectedRoad,type RoutePoint} from './roadRouting.ts';
import {followNetworkRoute} from './networkDriving.ts';
import {createSeededRandom} from './seededRandom.ts';
import type {CarSnapshot} from '../types/game.ts';
import {observeDriving,relativePosition,carBox,drivingFootprintOnRoad,type DrivingObservation,type DrivingCar} from './drivingObservation.ts';
import {makeLocalDriving,stepLocalDriving,type LocalDrivingState} from './localDriving.ts';
import {localCorridorClear} from './localDriving.ts';
import {chooseObservedExit,observedExitRisk} from './suspectEscapeChoice.ts';
import type {SuspectDifficulty} from './gameConfig.ts';
import {turnaroundAreaClear} from './safeTurnaround.ts';
import {createIncidentSearch,advanceIncidentSearch,driveIncidentManeuver,type IncidentManeuver} from './incidentManeuver.ts';
import {drivingPoint} from './drivingObservation.ts';
import {rejoinRoad,type Rejoin} from './roadRejoin.ts';

export interface NetworkDriver {
 owner?:'road'|'near'|'recover'|'disabled'|'wait';
 handoffAt?:number;
 rejoin?:Rejoin;
 routeDeviation?:number;routeControlAt?:number;routeStopReason?:string;
 finalControl?:{at:number;source:string;speed:number|null};
 location?:RoadLocation;route:DirectedRoad[];points:RoutePoint[];progress:{index:number};nextPlan:number;
 random:()=>number;goal:string;goalKey?:string;blocked:boolean;laneOffset:number;lastTime:number;
 local:LocalDrivingState;observation?:DrivingObservation;
 threatFor?:number;escapeNode?:string;
 conservativeTurns?:boolean;
 feint?:{until:number;side:number};
 blockedRoads?:Record<string,number>;
 turnaround?:{lastAngle?:number;checkedAt?:number;start:DrivingCar;elapsed:number;checkIn:number;clear:boolean};
 narrowTurn?:{origin:DrivingCar;search:ReturnType<typeof createIncidentSearch>;plan?:IncidentManeuver};
 pendingTurn?:{edge:string;from:string;targetId:string;expires:number};
 turnCommandAt?:number;
 pursuitTarget?:string;
 turnaroundCooldown?:number;turnaroundReason?:string;turnaroundStopping?:boolean;
}
export const makeNetworkDriver=(seed:string):NetworkDriver=>({route:[],points:[],progress:{index:0},nextPlan:0,random:createSeededRandom(seed),goal:'',blocked:false,laneOffset:0,lastTime:0,local:makeLocalDriving()});

// Cancel only execution memory. The seeded stream and road exclusions survive.
export function changeOwner(driver:NetworkDriver,owner:NetworkDriver['owner'],time:number){
 if(driver.owner===owner)return;
 driver.owner=owner;driver.handoffAt=time;
 driver.narrowTurn?.search.return(null);
 Object.assign(driver,{local:makeLocalDriving(),location:undefined,points:[],route:[],progress:{index:0},
  rejoin:undefined,turnaround:undefined,narrowTurn:undefined,pendingTurn:undefined,turnaroundStopping:false,
  turnaroundReason:undefined,observation:undefined,blocked:false,routeStopReason:undefined,
  routeControlAt:undefined,routeDeviation:undefined,
  pursuitTarget:undefined,goalKey:undefined,nextPlan:time,lastTime:time,laneOffset:0,feint:undefined,threatFor:0,escapeNode:undefined});
}

type DriveOrder={speed:number;yawError:number;arrived:boolean};
export function supportOrder(driver:NetworkDriver,time:number,car:DrivingCar,near:boolean,
 maneuver:()=>DriveOrder|null,wait:()=>boolean,route:()=>DriveOrder){
 // Finish a committed stop before switching to close quarters.
 if(driver.turnaroundStopping&&driver.owner==='road'){
  // chaseRoute services only its committed stop in this state. Keep its outcome
  // visible until the next turn instead of replacing it with a waiting label.
  return route();
 }
 if(driver.turnaroundStopping||near&&(driver.narrowTurn||driver.turnaround||driver.pendingTurn||car.speed<-.4&&driver.owner==='road')){
  changeOwner(driver,'wait',time);
  driver.turnaroundStopping=Math.hypot(car.speed,car.lateralSpeed)>.35;
  driver.turnaroundReason='換向前安全煞停';
  return {speed:0,yawError:0,arrived:false};
 }
 const order=near?maneuver():null;
 if(order){changeOwner(driver,'near',time);return order;}
 if(wait()){changeOwner(driver,'wait',time);return {speed:0,yawError:0,arrived:false};}
 changeOwner(driver,'road',time);
 return route();
}

function cornerAllowance(car:DrivingCar,yawError:number){
 const d=car.damage;
 if(!d)return 1;
 const adhesion=Math.min(d.frontLeftGrip,d.frontRightGrip,d.rearLeftGrip,d.rearRightGrip);
 const ability=Math.sqrt(Math.min(d.steering,.35+.65*adhesion));
 return 1-(1-ability)*Math.min(1,Math.abs(yawError)*3);
}

export function localNetworkControl(network:RoadNetwork,state:NetworkDriver,car:DrivingCar,neighbors:DrivingCar[],time:number,grip:number,control:{speed:number;yawError:number},dt:number,allowOvertake=false,responding=false){
 if(!state.observation||time-state.observation.at>=.15||time<state.observation.at)state.observation=observeDriving(network,car,neighbors,time);
 return stepLocalDriving(state.local,{network,car,observation:state.observation,dt,grip,...control,nearJunction:state.location?.nearJunction,roadOffset:state.location?.offset,allowOvertake,responding});
}
function installRoute(network:RoadNetwork,state:NetworkDriver,route:DirectedRoad[],car:CarSnapshot){
 state.route=route;state.points=routePoints(network,route);state.progress.index=0;
 // The initial location belongs to the first road, even if the future route loops.
 const end=networkIndex(network).nodes.get(route[0].to)!;
 let best=Infinity;for(let i=0;i<state.points.length-1;i++){
  const p=state.points[i],d=Math.hypot(p.x-car.x,p.z-car.z);if(d<best){best=d;state.progress.index=i;}
  if(Math.hypot(p.x-end.x,p.z-end.z)<end.radius+1)break;
 }
 state.blocked=false;
}
export function escapeRoute(network:RoadNetwork,state:NetworkDriver,car:DrivingCar,time:number,grip:number,laneOffset=0,neighbors?:DrivingCar[],difficulty:SuspectDifficulty='basic',laneTarget?:number){
 const dt=Math.max(0,Math.min(.1,time-state.lastTime));state.lastTime=time;

 state.location=locateRoad(network,car,state.location);
 if(neighbors&&(!state.observation||time-state.observation.at>=.15||time<state.observation.at))state.observation=observeDriving(network,{...car,model:'suspect'},neighbors,time);
 const recovery=neighbors&&rejoinRoad(network,state,{...car,model:'suspect'},neighbors,time,dt,grip);
 if(recovery)return recovery;
 const closeThreat=neighbors&&state.observation?.cars.some(other=>Math.hypot(other.x-car.x,other.z-car.z)<18);
 state.threatFor=closeThreat?(state.threatFor??0)+dt:0;
 const currentEdge=networkIndex(network).edges.get(state.location.edge)!;
 const p=state.points[state.progress.index],q=state.points[state.progress.index+1];
 const wrongDirection=p&&q&&((q.x-p.x)*-Math.sin(car.yaw)+(q.z-p.z)*-Math.cos(car.yaw))<-.5*Math.hypot(q.x-p.x,q.z-p.z)&&Math.abs(car.speed)<5&&time>=state.nextPlan;
 const distanceToNode=currentEdge.length-state.location.distance;
 const canChoose=(state.threatFor??0)>=(difficulty==='basic'?1.4:.8)&&distanceToNode<75&&distanceToNode>28&&state.escapeNode!==state.location.to&&time>=state.nextPlan;
 if(!state.points.length||state.progress.index>state.points.length-35||time>=state.nextPlan&&state.blocked||canChoose||wrongDirection){
  const index=networkIndex(network),location=state.location;
  const route:DirectedRoad[]=[{edge:location.edge,from:location.from,to:location.to}];
  let last=route[0];
  for(let i=0;i<14;i++){
   const choices=index.exits.get(last.to)!.filter(e=>e.id!==last.edge);
   if(!choices.length)break;
   const weighted=choices.flatMap(e=>e.biome==='city'?[e]:[e,e]);
   let edge;
   if(i===0&&canChoose&&state.observation){
    const observed=state.observation;
    const nearest=observed.cars.slice().sort((a,b)=>Math.hypot(a.x-car.x,a.z-car.z)-Math.hypot(b.x-car.x,b.z-car.z))[0];
    const pressure=nearest?relativePosition(car,nearest).side:0;
    const node=index.nodes.get(last.to)!;
    const direction=(exit:typeof currentEdge)=>{
     const end=index.nodes.get(otherEnd(exit,last.to))!;
     return relativePosition({...car,x:node.x,z:node.z},end).side/exit.length;
    };
    const clear=choices.filter(exit=>observedExitRisk(network,last.to,exit,observed)===0);
    const away=clear.find(exit=>Math.abs(pressure)>1&&direction(exit)*Math.sign(pressure)<-.7);
    const straight=clear.find(exit=>Math.abs(direction(exit))<.2);
    edge=chooseObservedExit(network,last.to,choices,observed,difficulty==='basic'?'normal':'advanced',state.random)!;
    if(away&&state.random()<.75)edge=away;
    if(difficulty==='advanced'&&straight&&away&&distanceToNode>45&&state.random()<.25){
     state.feint={until:time+1.2,side:Math.sign(direction(away))};
     edge=straight;
    }
   }else edge=weighted[Math.floor(state.random()*weighted.length)];
   last={edge:edge.id,from:last.to,to:otherEnd(edge,last.to)};route.push(last);
  }
  installRoute(network,state,route,car);state.nextPlan=time+2;
  if(canChoose)state.escapeNode=location.to;
 }
 const normalLane=Math.min(2.7,currentEdge.width/4),limit=currentEdge.width/2-2;
 let wanted=Math.max(-limit-normalLane,Math.min(limit-normalLane,laneTarget===undefined?laneOffset:laneTarget-normalLane));
 const feint=state.feint&&time<state.feint.until&&distanceToNode>22;
 if(feint&&state.feint)wanted=Math.max(-limit-normalLane,Math.min(limit-normalLane,state.feint.side*1.1));
 if(state.observation&&wanted&&!localCorridorClear({network,car:{...car,model:'suspect'},observation:state.observation,dt,grip,speed:car.speed,yawError:0},wanted+normalLane-state.location.offset,Math.max(15,Math.abs(car.speed))))wanted=0;
 if(state.local.mode==='passing')wanted=state.local.offset;
 state.laneOffset+=Math.max(-dt*.8,Math.min(dt*.8,wanted-state.laneOffset));
 const cornerMode=state.conservativeTurns||state.local.mode!=='following'?'basic':difficulty;
 const control=followNetworkRoute(car,state.points,state.progress,grip,state.laneOffset,difficulty==='advanced'?1.5:0,cornerMode);
 control.speed*=cornerAllowance(car,control.yawError);
 if(feint)control.speed*=.85;
 state.routeDeviation=control.deviation;state.routeControlAt=time;
 if(neighbors){const local=localNetworkControl(network,state,{...car,model:'suspect'},neighbors,time,grip,control,dt);control.speed=local.speed;control.yawError=local.yawError;}
 state.blocked=control.deviation>20||state.local.mode==='blocked';
 state.routeStopReason=control.deviation>20?'車輛偏離規劃路徑':control.speed===0||state.blocked?state.local.reason:undefined;
 if(state.blocked)control.speed=0;
 return control;
}

/** Follow a reachable road corridor; missing routes brake rather than cross scenery. */
export function chaseRoute(network:RoadNetwork,state:NetworkDriver,car:DrivingCar,target:CarSnapshot,time:number,grip:number,gap=15,neighbors:DrivingCar[]=[],allowOvertake=false,allowTurnaround=false,targetLocation?:RoadLocation,targetId="target",responding=false){
 state.location=locateRoad(network,car,state.location);const goal=targetLocation??locateRoad(network,target),location=state.location;
 const dt=Math.max(0,Math.min(.1,time-state.lastTime));state.lastTime=time;
 if(state.pursuitTarget!==undefined&&state.pursuitTarget!==targetId){
  state.nextPlan=time;state.goalKey=undefined;
  if(state.rejoin?.waiting)state.rejoin=undefined;
  if(!state.rejoin){
   state.local=makeLocalDriving();
   state.observation=undefined;
  }
  if(state.narrowTurn||state.turnaround)allowTurnaround=false;
 }
 state.pursuitTarget=targetId;
 state.routeControlAt=time;
 const stopTurn={speed:0,yawError:0,remaining:0,deviation:0,arrived:false};
 const width=networkIndex(network).edges.get(location.edge)!.width;
 if(!state.turnaroundStopping){
  const recovery=rejoinRoad(network,state,car,neighbors,time,dt,grip);
  if(recovery)return recovery;
 }
 const narrow=width>=12&&width<20;
 const targetBehind=relativePosition(car,target).forward < (narrow?-12:-8);
 const eligible=location.deviation<12&&allowTurnaround&&!state.turnaroundStopping&&location.edge===goal.edge&&location.from!==goal.from&&!location.nearJunction&&targetBehind;
 const pending=state.pendingTurn;
 if(pending&&(!eligible||pending.edge!==location.edge||pending.from!==location.from||pending.targetId!==targetId||time>=pending.expires)){
  state.pendingTurn=undefined;
  state.turnaroundCooldown=time+1;
 }
 const distance=Math.hypot(car.x-target.x,car.z-target.z);
 // After missing a close pass, a long connector can otherwise force a
 // kilometre-long loop. Keep the same physical clearance and braking gates.
 const longExit=width>=12&&networkIndex(network).edges.get(location.edge)!.length-location.distance>250;
 const considerTurn=eligible&&time>=(state.turnaroundCooldown??0)&&(distance<80||longExit||!!state.pendingTurn);
 function brakeForTurn(){
  state.pendingTurn??={edge:location.edge,from:location.from,targetId,expires:time+Math.min(8,2+Math.abs(car.speed)/(5*Math.max(.4,grip)))};
  return stopTurn;
 }
 if(!state.narrowTurn&&considerTurn&&narrow){
  if(Math.hypot(car.speed,car.lateralSpeed)>.3)return brakeForTurn();
  state.pendingTurn=undefined;
  const origin={...car},end={...drivingPoint(car,-location.offset-2.7,0),yaw:car.yaw+Math.PI};
  state.narrowTurn={origin,search:createIncidentSearch(network,origin,end,origin,neighbors,20000,box=>drivingFootprintOnRoad(network,box),2.5)};
 }
 if(state.narrowTurn){
  const turn=state.narrowTurn;
  if(allowTurnaround&&drivingFootprintOnRoad(network,carBox(car,.1))){
   if(!turn.plan){
    const result=advanceIncidentSearch(turn.search,.35,12);
    if(!result.done)return stopTurn;
    turn.plan=result.plan??undefined;
   }
   if(turn.plan){
    const control=driveIncidentManeuver(turn.plan,network,car,turn.origin,neighbors,dt,grip,box=>drivingFootprintOnRoad(network,box));
    if(control.status==='driving')return {...stopTurn,speed:control.speed,yawError:control.yawError};
    state.turnaroundReason=control.status==='done'?'已完成迴轉，重新追蹤':'迴轉受阻，重新規劃';
   }else state.turnaroundReason='無可用調頭路徑，重新規劃';
  }else state.turnaroundReason='取消迴轉，先安全停下';
  turn.search.return(null);state.narrowTurn=undefined;state.turnaroundStopping=true;state.turnaroundCooldown=time+10;
  return stopTurn;
 }
 if(state.turnaround&&!allowTurnaround){state.turnaround=undefined;state.turnaroundCooldown=time+10;state.turnaroundReason='取消迴轉，先安全停下';state.turnaroundStopping=true;}
 if(state.turnaroundStopping){
  if(Math.hypot(car.speed,car.lateralSpeed)<.4){state.turnaroundStopping=false;state.location=undefined;state.points=[];state.goalKey='';state.nextPlan=time;}
  return {speed:0,yawError:0,remaining:0,deviation:0,arrived:false};
 }
 // Slow down before checking the existing wide-road turn. Without this step,
 // a moving unit continues around the road network and never meets the
 // stopped-speed requirement for starting the maneuver.
 if(!state.turnaround&&considerTurn&&width>=20&&location.offset>=2&&location.offset<=3.5
   &&Math.abs(car.speed)>=1.2&&turnaroundAreaClear(network,car,neighbors)){
  return brakeForTurn();
 }
 if(!state.turnaround&&considerTurn&&Math.abs(car.speed)<1.2&&Math.abs(car.lateralSpeed)<.5){
  const edge=networkIndex(network).edges.get(location.edge)!,line=locationSegment(network,location).yaw;
  const heading=Math.atan2(Math.sin(car.yaw-line),Math.cos(car.yaw-line));
  if(edge.width>=20&&location.offset>=2&&location.offset<=3.5&&Math.abs(heading)<.15){
   if(turnaroundAreaClear(network,car,neighbors)){
    state.turnaround={start:{...car},elapsed:0,checkIn:0,clear:true};state.turnaroundReason='通道安全，低速迴轉重新追趕';
   }else state.turnaroundCooldown=time+1;
  }
 }
 if(width>=20)state.pendingTurn=undefined;
 if(state.turnaround){
  const turn=state.turnaround;turn.elapsed+=dt;turn.checkIn-=dt;
  const rotation=Math.atan2(Math.sin(car.yaw-turn.start.yaw),Math.cos(car.yaw-turn.start.yaw));
  if(turn.checkIn<=0){
   const rate=(rotation-(turn.lastAngle??0))/Math.max(.001,turn.elapsed-(turn.checkedAt??0));
   // Allow for slowing on the final arc. A stall restores the full horizon.
   const remaining=rate>.05?1.5+Math.max(0,Math.PI-rotation)/(.75*rate):8;
   turn.clear=turnaroundAreaClear(network,turn.start,neighbors,remaining);
   turn.checkIn=.1;turn.checkedAt=turn.elapsed;turn.lastAngle=rotation;
  }
  if(!turn.clear||turn.elapsed>30||!drivingFootprintOnRoad(network,carBox(car,.1))){
   state.turnaround=undefined;state.turnaroundCooldown=time+10;state.turnaroundReason='迴轉空間受阻，停下並重新規劃';state.turnaroundStopping=true;state.blocked=true;
   return {speed:0,yawError:0,remaining:0,deviation:0,arrived:false};
  }
  if(rotation>=2.8){
   state.turnaround=undefined;state.turnaroundCooldown=time+10;state.turnaroundReason='已完成迴轉，重新追蹤';state.turnaroundStopping=true;state.location=undefined;state.points=[];state.goalKey='';state.nextPlan=time;
   return {speed:0,yawError:0,remaining:0,deviation:0,arrived:false};
  }
  return {speed:1.5*Math.sqrt(grip),yawError:Math.atan2(Math.sin(turn.start.yaw+Math.PI-car.yaw),Math.cos(turn.start.yaw+Math.PI-car.yaw)),remaining:0,deviation:0,arrived:false};
 }
 const sameDirection=location.edge===goal.edge&&location.from===goal.from;
 // A small overshoot calls for braking; require a larger gap to start a loop
 // than to retain one, so noisy positioning does not repeatedly swap routes.
 const alreadyBehind=state.goalKey===`${goal.edge}:${goal.from}:behind`;
 const behind=sameDirection&&goal.distance<location.distance-(alreadyBehind?5:12);
 // Direction and which side of the unit the goal is on both affect the route.
 // Keep the edge-only goal for diagnostics and compatibility.
 const goalKey=`${goal.edge}:${goal.from}:${behind?'behind':'ahead'}`;
 if(time>=state.nextPlan&&(!state.points.length||goalKey!==state.goalKey||state.progress.index>state.points.length-25||state.blocked)){
  const first={edge:location.edge,from:location.from,to:location.to},last={edge:goal.edge,from:goal.from,to:goal.to};
  let route:DirectedRoad[]|null;
  if(first.edge===last.edge&&first.from===last.from&&!behind)route=[first];
  else{
   const excluded=new Set([first.edge,last.edge,...Object.entries(state.blockedRoads??{}).filter(([,until])=>until>time).map(([edge])=>edge)]);
   route=approachRoad(network,first,last,goal.distance,excluded);
  }
  if(route){
   try{installRoute(network,state,route,car);state.goal=goal.edge;state.goalKey=goalKey;}
   catch(error){
    // A graph connection may still contain a junction U-turn that our lane
    // geometry cannot drive. Brake and report blocked rather than crash or
    // silently generate an impossible curve.
    if(!(error instanceof Error)||!error.message.includes('U-turn requires a separate maneuver'))throw error;
    state.points=[];state.blocked=true;
   }
  }else{state.points=[];state.blocked=true;}
  state.nextPlan=time+.75;
 }
 state.laneOffset=state.local.offset;
 const separation=Math.hypot(target.x-car.x,target.z-car.z);
 const boost=separation>gap+25?9:4;
 const cornerMode=state.conservativeTurns||state.local.mode!=='following'?'basic':'normal';
 const control=followNetworkRoute(car,state.points,state.progress,grip,state.laneOffset,boost,cornerMode);
 state.routeDeviation=control.deviation;state.routeControlAt=time;
 control.speed*=cornerAllowance(car,control.yawError);
 const same=location.edge===goal.edge&&location.from===goal.from;
 // Gap following applies only while directly following on this road. When a
 // target is behind, a loop must first leave the road; braking against the
 // negative direct separation would otherwise prevent the loop from starting.
 if(same&&state.route.length===1){
  const roadGap=goal.distance-location.distance;
  control.speed=Math.min(control.speed,Math.max(0,target.speed+(roadGap-gap)*.6));
 }
 const wasLocallyBlocked=state.local.mode==='blocked';
 const local=localNetworkControl(network,state,car,neighbors,time,grip,control,dt,allowOvertake,responding);
 if(local.blocked&&!wasLocallyBlocked&&networkIndex(network).edges.get(location.edge)!.length-location.distance<28){
  const next=state.route[state.route.findIndex(step=>step.edge===location.edge)+1];
  if(next&&next.edge!==goal.edge){state.blockedRoads??={};state.blockedRoads[next.edge]=time+15;state.nextPlan=time;}
 }
 control.speed=local.speed;control.yawError=local.yawError;
 // A formation target beyond the suspect must never pull a support through it.
 // Use closing speed and a reaction allowance before the wheel driver brakes.
 if(control.speed>0){
  for(const other of neighbors){
   if(other.model!=='suspect'||Math.cos(other.yaw-car.yaw)<.5)continue;
   const relative=relativePosition(car,other);
   const inArc=state.local.scan?.leadCar?.model==='suspect';
   if(relative.forward<=0||relative.forward>75||(!inArc&&Math.abs(relative.side)>2.4))continue;
   const lead=Math.max(0,other.speed*Math.cos(other.yaw-car.yaw));
   const closing=Math.max(0,car.speed-lead);
   const room=relative.forward-6.5-.35*Math.max(car.speed,0)-closing*.2;
   const limit=room<=0?Math.max(0,lead+room):lead+Math.min(room*.55,Math.sqrt(6*grip*room));
   control.speed=Math.min(control.speed,limit);
  }
 }
 state.blocked=state.points.length===0||control.deviation>20||local.blocked;
 state.routeStopReason=!state.points.length?'沒有可用路點':control.deviation>20?'車輛偏離規劃路徑':local.blocked?local.reason:undefined;
 if(state.blocked)control.speed=0;
 return {...control,arrived:!state.blocked&&same&&state.route.length===1&&Math.abs(goal.distance-location.distance-gap)<5&&Math.abs(car.speed-target.speed)<3};
}
