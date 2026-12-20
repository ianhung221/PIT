import {advanceArc,reachableArc} from './maneuverArc.ts';
import {carBox,boxesOverlap,drivingPoint,relativePosition,nearbyDrivingObjects,drivingFootprintOnRoad,type DrivingCar} from './drivingObservation.ts';
import {locationSegment} from './roadLocation.ts';
import {networkIndex,type RoadNetwork} from './roadNetwork.ts';
import type {NetworkDriver} from './networkPursuit.ts';
import {clearDeparture,clearStraightSweep} from './straightSweep.ts';
import {makeLocalDriving} from './localDriving.ts';

type Point={x:number;z:number};
export interface Rejoin {
 best:number;idle:number;origin:Point;phase:'choose'|'reverse'|'forward';
 triedStraight?:boolean;waiting?:Point[];goal?:Point;bypass?:Point;attempt:number;check:number;ability:number;
}
const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.z-b.z);
const angle=(n:number)=>Math.atan2(Math.sin(n),Math.cos(n));
function resetPath(driver:NetworkDriver){
 driver.local=makeLocalDriving();driver.points=[];driver.route=[];driver.nextPlan=0;
 driver.goalKey=undefined;driver.laneOffset=0;driver.progress.index=0;driver.feint=undefined;
 driver.narrowTurn?.search.return(null);
 driver.pendingTurn=driver.narrowTurn=driver.turnaround=undefined;
}

/** Track one reachable paved exit at a time. Long rays only rank goals.
 * Actual travel is guarded by a fresh short rear-axle sweep on every step. */
export function rejoinRoad(n:RoadNetwork,d:NetworkDriver,car:DrivingCar,others:DrivingCar[],time:number,dt:number,grip:number){
 const l=d.location!;
 if(!n.bounds)return;
 const edge=networkIndex(n).edges.get(l.edge)!;
 if(!d.rejoin&&(d.local.mode==='reversing'||l.deviation<edge.width/2+1||Math.abs(car.speed)>6||drivingFootprintOnRoad(n,carBox(car))))return;
 if(d.rejoin&&!d.rejoin.bypass&&l.deviation<edge.width/2-1.3&&drivingFootprintOnRoad(n,carBox(car))){
  d.rejoin=undefined;resetPath(d);d.blocked=false;d.routeStopReason=undefined;
  return;
 }
 const arc=reachableArc(car,grip);
 const response=(speed:number,yawError:number,reason:string)=>{
  d.routeControlAt=time;d.routeDeviation=l.deviation;d.blocked=!speed;d.routeStopReason=reason;
  return {speed,yawError,arrived:false,remaining:l.deviation,deviation:l.deviation};
 };
 if(!d.rejoin){
  resetPath(d);
  d.rejoin={phase:'choose',origin:car,best:l.deviation,idle:0,attempt:0,check:0,ability:arc.max-arc.min};
 }
 const r=d.rejoin;
 if(!arc.enabled)return response(0,0,'等待車輪恢復支撐');
 if(r.waiting){
  if(Math.abs(arc.max-arc.min-r.ability)<.05&&dist(car,r.origin)<1&&others.length===r.waiting.length&&
    others.every((c,i)=>Math.min(dist(c,car),dist(r.waiting![i],car))>18||dist(c,r.waiting![i])<1))
    return response(0,0,'回路受限，等待通道或車況改變');
  d.rejoin=undefined;return response(0,0,'環境改變，重新選路');
 }
 const deviation=r.bypass?dist(car,r.bypass):l.deviation;
 if(deviation<r.best-.4){r.idle=0;r.best=deviation;}
 else r.idle+=dt;
 if(r.idle>5){
  if(r.phase==='choose'||++r.attempt>=3){
   r.waiting=others.map(({x,z})=>({x,z}));r.origin=car;r.ability=arc.max-arc.min;
   return response(0,0,'回路受限，等待通道或車況改變');
  }
  r.phase='choose';r.bypass=r.goal=undefined;r.check=0;r.idle=0;r.best=l.deviation;
 }
 const body=carBox(car,.36),b=n.bounds;
 const objects=nearbyDrivingObjects(n,car,14);
 const traffic=others.filter(o=>dist(car,o)<25).flatMap(o=>[0,.45,.9].map(t=>({peer:o,...carBox(o,.28),...drivingPoint(o,o.lateralSpeed*t,o.speed*t)})));
 const clear=(length:number,k:number,slowDeparture=false)=>{
  // At rest beside a wall the same buffer can obstruct both directions.
  // Only a clear, straight sweep moving parallel to or away from the face
  // can leave this margin. A wall ahead still blocks the whole segment.
  const staticBoxes=slowDeparture&&k===0&&length>0?objects.filter(o=>{
   if(!boxesOverlap(body,o))return true;
   const dx=car.x-o.x,dz=car.z-o.z;
   const separating=(Math.abs(dx)>o.halfX&&dx*Math.sin(car.yaw)<=0)||
     (Math.abs(dz)>o.halfZ&&dz*Math.cos(car.yaw)<=0);
   return !separating||!clearStraightSweep(car,length,[o]);
  }):objects;
  const departing=slowDeparture&&k===0&&length>0&&traffic.some(o=>boxesOverlap(body,o));
  const obstacles=departing?traffic.filter(o=>!boxesOverlap(body,o)||!clearDeparture(car,o.peer,length)):traffic;
  let p={x:car.x,z:car.z,yaw:car.yaw};
  const steps=Math.ceil(Math.abs(length)*4);
  for(let j=0;j<steps;j++){
   p=advanceArc(p,length/steps,k,arc.rear);
   const box={...body,...p};
   if(p.x<b.minX+3||p.x>b.maxX-3||p.z<b.minZ+3||p.z>b.maxZ-3||
    staticBoxes.some(o=>boxesOverlap(box,o))||obstacles.some(o=>boxesOverlap(box,o)))return false;
  }
  return true;
 };
 if(r.bypass&&dist(car,r.bypass)<3){r.bypass=undefined;r.goal=undefined;r.check=0;r.best=l.deviation;}
 if(!r.goal&&time>=r.check){
  r.check=time+.2;
  const road=locationSegment(n,l),longitudinal=l.distance-edge.length/2;
  const walls=nearbyDrivingObjects(n,car,Math.min(110,l.deviation+42));
  // Only join a connected edge with space left to continue. Try progressively
  // wider longitudinal offsets, at most two new candidates per planning tick.
  const offsets=[12,5,16,-5,19,-16];
  for(let i=0;i<2;i++){
   const shift=offsets[(r.attempt*2+i)%offsets.length];
   const along=Math.max(-edge.length/2+6,Math.min(edge.length/2-6,longitudinal+shift));
   const goal=drivingPoint(road,Math.sign(l.offset)*1.2,along);
   const range=dist(car,goal);
   if(range<.01)continue;
   // For a remote road validate the next corridor, not an unbounded map query.
   const visible=Math.min(96,range);
   const ray={...body,x:car.x+(goal.x-car.x)*visible/(2*range),z:car.z+(goal.z-car.z)*visible/(2*range),halfZ:visible/2,yaw:Math.atan2(car.x-goal.x,car.z-goal.z)};
   if(traffic.some(o=>boxesOverlap(ray,o))){
    // A blocked merge after backing away: keep the shoulder until beyond
    // the parked car. The same short sweeps still check each physical step.
    const beyond=Math.min(edge.length/2-8,longitudinal+23);
    const via=drivingPoint(road,l.offset+Math.sign(l.offset)*1.8,beyond);
    const lane=drivingPoint(road,0,beyond);
    if(beyond>longitudinal+12&&!walls.some(o=>boxesOverlap({...ray,...via,halfZ:3},o))&&
       drivingFootprintOnRoad(n,{...body,...lane,yaw:road.yaw})){
     r.bypass=r.goal=via;r.best=dist(car,via);break;
    }
    continue;
   }
   if(!walls.some(o=>boxesOverlap(ray,o))&&drivingFootprintOnRoad(n,{...body,...goal,yaw:road.yaw})){
    r.goal=goal;break;
   }
  }
  // A vehicle beside us can obstruct every diagonal merge ray while a
  // straight departure along the shoulder is clear. After trying all six
  // offsets, allow one short leg. Normal per-step sweeps still apply.
  if(!r.goal&&r.attempt===2&&!r.triedStraight&&Math.abs(Math.cos(car.yaw-road.yaw))>.94&&
     traffic.some(o=>dist(o,car)<6)&&clear(7,0,true)){
   r.triedStraight=true;
   r.bypass=r.goal=drivingPoint(car,0,7);
   r.best=7;r.idle=0;
  }
  if(!r.goal)r.attempt=(r.attempt+1)%3;
 }
 if(!r.goal)return response(0,0,'檢查其他回路入口');
 if(r.phase==='choose'){
  if(!clear(4,0,true)){
   if(!clear(-4,0))return response(0,0,'前後掃掠空間不足');
   r.phase='reverse';r.origin=car;
  }else r.phase='forward';
 }
 if(r.phase==='reverse'){
  if(dist(car,r.origin)<3.3&&clear(-1.6,0))return response(-1.7*Math.sqrt(grip),0,'短倒讓出轉向空間');
  r.phase='forward';
 }
 const rel=relativePosition(car,r.goal);
 const yaw=angle(Math.atan2(-rel.side,rel.forward));
 const speed=Math.min(4.8,2.9+l.deviation*.09)*Math.sqrt(grip);
 const span=Math.max(3,Math.min(9,car.speed*car.speed/(2*Math.max(1,arc.braking))+.45*Math.abs(car.speed)+2));
 const curve=Math.min(arc.max,Math.max(arc.min,yaw*1.8/Math.max(2,Math.abs(car.speed))));
 if(clear(span,curve))return response(speed,yaw,'低速回到道路');
 if(clear(span,0,true))return response(1.8*Math.sqrt(grip),0,'避障後重新對準');
 if(Math.abs(car.speed)<.3&&r.attempt<2&&clear(-4,0)){
  r.phase='reverse';r.origin=car;r.attempt++;r.bypass=r.goal=undefined;
 }
 return response(0,0,'回路受阻，煞停檢查');
}
