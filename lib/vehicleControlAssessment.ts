import {advanceArc} from './maneuverArc.ts';
import { SUSPECT, vehicleColliderStrips, type VehicleId } from "./gameConfig.ts";
import {drivingPoint,relativePosition} from "./drivingObservation.ts";
import { chassisShapes,vehiclePhysicsConfig } from './vehiclePhysicsConfig.ts';
import { normalizedVehicleQuaternion, snapshotQuaternion } from './vehiclePose.ts';
import type { CarSnapshot } from "../types/game.ts";
import type { RoadPoint, RoadSection } from "./roadGeometry.ts";

type Point = RoadPoint;
type Polygon = Point[];
export interface ControlCar extends CarSnapshot { id?:string; available?:boolean; vertical?:number; model: VehicleId | "suspect"; angularSpeed: number }
export interface ControlAssessment {
  exit?:Point;
  status: "moving" | "open" | "blocked" | "uncertain";
  reason: string;
  nodes: number;
  noFirstStep?: boolean;
}
export const CONTROL = { speed: .65, disabledSpeed:.2, disabledVerticalSpeed:.15, blockerSpeed: .45, angularSpeed: .12, hold: 1.2, disabledHold: 1.2, interval: .1, maxNodes: 180, step: .75, escapeDistance: 6 } as const;
export function isDisabledVehicleSettled(input:{x:number;y:number;z:number;velocityX:number;velocityY:number;velocityZ:number;angularSpeed:number;groundedWheels:number;rolloverDisabled:boolean;groundContact:boolean;validPose:boolean;headingValid:boolean}):boolean {
  return input.validPose
    && [input.x,input.y,input.z,input.velocityX,input.velocityY,input.velocityZ,input.angularSpeed,input.groundedWheels].every(Number.isFinite)
    && Math.hypot(input.velocityX,input.velocityZ)<CONTROL.disabledSpeed
    && Math.abs(input.velocityY)<CONTROL.disabledVerticalSpeed
    && Math.abs(input.angularSpeed)<CONTROL.angularSpeed
    && (input.rolloverDisabled
      ?input.groundContact&&input.groundedWheels<2
      :input.headingValid&&input.groundedWheels>=2);
}
export const initialControl = (): ControlAssessment => ({ status: "uncertain", reason: "等待車輛與道路資料", nodes: 0 });
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const cross = (a: Point, b: Point, c: Point) => (b.x-a.x)*(c.z-a.z)-(b.z-a.z)*(c.x-a.x);
const center = (p: Polygon): Point => ({ x:p.reduce((s,v)=>s+v.x,0)/p.length, z:p.reduce((s,v)=>s+v.z,0)/p.length });

function hull(points: Point[]): Polygon {
  const sorted = [...points].sort((a,b)=>a.x-b.x || a.z-b.z);
  const half = (list: Point[]) => {
    const out: Point[] = [];
    for (const p of list) { while(out.length>1 && cross(out.at(-2)!,out.at(-1)!,p)<=0) out.pop(); out.push(p); }
    return out.slice(0,-1);
  };
  return [...half(sorted),...half([...sorted].reverse())];
}
function inside(p: Point, polygon: Polygon) {
  return polygon.every((a,i)=>cross(a,polygon[(i+1)%polygon.length],p)>=-1e-8);
}
type Bounds={minX:number;maxX:number;minZ:number;maxZ:number};
function bounds(polygon:Polygon):Bounds {
  const b={minX:Infinity,maxX:-Infinity,minZ:Infinity,maxZ:-Infinity};
  for(const p of polygon){b.minX=Math.min(b.minX,p.x);b.maxX=Math.max(b.maxX,p.x);b.minZ=Math.min(b.minZ,p.z);b.maxZ=Math.max(b.maxZ,p.z);}
  return b;
}
// Only reject clearly separated polygons; close cases use the original exact test.
const boundsOverlap=(a:Bounds,b:Bounds)=>a.maxX>=b.minX-1e-5&&b.maxX>=a.minX-1e-5&&a.maxZ>=b.minZ-1e-5&&b.maxZ>=a.minZ-1e-5;
function separatedByEdge(hull:Polygon,other:Polygon):boolean {
  for(let i=0;i<hull.length;i++){
    const start=hull[i],end=hull[(i+1)%hull.length];
    if(other.every(point=>cross(start,end,point)<-1e-8))return true;
  }
  return false;
}
function intersection(a: Polygon,b: Polygon,ab=bounds(a),bb=bounds(b)): Point | null {
  if(!boundsOverlap(ab,bb))return null;
  // Convex hulls are counterclockwise. An edge with all opposing
  // vertices strictly outside separates even rotated, nearly touching hulls.
  if(separatedByEdge(a,b)||separatedByEdge(b,a))return null;
  for (const p of a) if(inside(p,b)) return p;
  for (const p of b) if(inside(p,a)) return p;
  for(let i=0;i<a.length;i++) for(let j=0;j<b.length;j++) {
    const p=a[i],q=a[(i+1)%a.length],r=b[j],s=b[(j+1)%b.length];
    const denominator=(q.x-p.x)*(s.z-r.z)-(q.z-p.z)*(s.x-r.x);
    if(Math.abs(denominator)<1e-9) continue;
    const t=((r.x-p.x)*(s.z-r.z)-(r.z-p.z)*(s.x-r.x))/denominator;
    const u=((r.x-p.x)*(q.z-p.z)-(r.z-p.z)*(q.x-p.x))/denominator;
    if(t>=0&&t<=1&&u>=0&&u<=1) return {x:p.x+t*(q.x-p.x),z:p.z+t*(q.z-p.z)};
  }
  return null;
}
function rectangle(p: Point,yaw: number,halfWidth: number,halfLength: number): Polygon {
  const c=Math.cos(yaw),s=Math.sin(yaw);
  return hull([-1,1].flatMap(x=>[-1,1].map(z=>({x:p.x+c*x*halfWidth+s*z*halfLength,z:p.z-s*x*halfWidth+c*z*halfLength}))));
}
/** Exact compound-strip outlines shared with Rapier, not decorative meshes. */
export function controlFootprint(car: ControlCar, padding=0): Polygon[] {
  if(car.pose){
    // Match vehicleWorldPoint's rotation, sharing its normalization for all corners.
    const q=normalizedVehicleQuaternion(snapshotQuaternion(car));
    return chassisShapes(car.model).map(shape=>{
      const corners:Point[]=[];
      for(let sx=-1;sx<=1;sx+=2)for(let sy=-1;sy<=1;sy+=2)for(let sz=-1;sz<=1;sz+=2){
        const x=shape.position[0]+sx*(shape.halfExtents[0]+padding);
        const y=shape.position[1]+sy*shape.halfExtents[1];
        const z=shape.position[2]+sz*(shape.halfExtents[2]+padding);
        const tx=2*(q.y*z-q.z*y),ty=2*(q.z*x-q.x*z),tz=2*(q.x*y-q.y*x);
        corners.push({x:car.x+(x+q.w*tx+q.y*tz-q.z*ty),z:car.z+(z+q.w*tz+q.x*ty-q.y*tx)});
      }
      return hull(corners);
    });
  }
  return vehicleColliderStrips(car.model).map(strip=>rectangle({x:car.x+Math.sin(car.yaw)*strip.z,z:car.z+Math.cos(car.yaw)*strip.z},car.yaw,strip.halfWidth+padding,strip.halfLength+padding));
}
export function controlRoadGeometry(sections: readonly RoadSection[]) {
  return sections.map(section=>({
    surface:hull([section.startLeft,section.startRight,section.endLeft,section.endRight]),
    walls: [[section.startLeft,section.endLeft],[section.startRight,section.endRight]].map(([a,b])=>rectangle({x:(a.x+b.x)/2,z:(a.z+b.z)/2},Math.atan2(b.x-a.x,b.z-a.z),.16,distance(a,b)/2)),
  }));
}
function advancePose(car:ControlCar,ds:number,da:number):ControlCar {
  return {...car,...advanceArc(car,ds,da/ds,vehiclePhysicsConfig(car.model).rearZ)};
}
export type ControlGeometry=ReturnType<typeof controlRoadGeometry>;
type Geometry=ControlGeometry;

export function sameControlGround(target:ControlCar,car:ControlCar,geometry:Geometry){
  if(!target.pose||!car.pose||Math.abs(target.pose.y-car.pose.y)>(target.pose.rolloverDisabled?1.5:.35))return false;
  // Flat connected network floor (including grass), or legacy road sections.
  const length=distance(target,car);
  if(length<.01)return false;
  const middle={x:(target.x+car.x)/2,z:(target.z+car.z)/2};
  const line=rectangle(middle,Math.atan2(target.x-car.x,target.z-car.z),.01,length/2);
  if(geometry.some(g=>g.walls.some(w=>intersection(line,w))))return false;
  for(let i=0;i<=24;i++){
    const p={x:target.x+(car.x-target.x)*i/24,z:target.z+(car.z-target.z)*i/24};
    if(!geometry.some(g=>inside(p,g.surface)))return false;
  }
  return true;
}
const supported=(c:ControlCar)=>!c.pose||c.pose.groundedWheels>=2||c.pose.rolloverDisabled;
const stationary = (c: ControlCar) => supported(c)&&Math.abs(c.vertical??0)<CONTROL.disabledVerticalSpeed&&Math.hypot(c.speed,c.lateralSpeed)<CONTROL.blockerSpeed && Math.abs(c.angularSpeed)<CONTROL.angularSpeed;

/** A sufficient (not necessary) enclosure certificate. Every vehicle contains
 * this orientation-independent disk. Inflate real obstacles by an INSCRIBED
 * polygon, so we cannot invent a closed gap by overestimating its radius.
 * An obstacle-chain cycle with nonzero winding traps the disk's center even
 * after unlimited reversing/turning. Search failure alone is never a certificate.
 * Connecting edges run THROUGH an actual shared point of the two convex shapes;
 * simply connecting their centers would not in general stay inside the union. */
const enclosureRadius=SUSPECT.width/2-.06;
const enclosureDisk=Array.from({length:12},(_,i)=>({x:enclosureRadius*Math.cos(i*Math.PI/6),z:enclosureRadius*Math.sin(i*Math.PI/6)}));
export function hasControlEnclosure(origin: Point, obstacles: Polygon[]): boolean {
  const inflated=obstacles.map(p=>hull(p.flatMap(v=>enclosureDisk.map(d=>({x:v.x+d.x,z:v.z+d.z})))));
  if(inflated.some(p=>inside(origin,p))) return false;
  const centers=inflated.map(center), extents=inflated.map(bounds), links=inflated.map(()=>[] as {to:number;angle:number}[]);
  const turn=(a:Point,b:Point)=>Math.atan2((a.x-origin.x)*(b.z-origin.z)-(a.z-origin.z)*(b.x-origin.x),(a.x-origin.x)*(b.x-origin.x)+(a.z-origin.z)*(b.z-origin.z));
  for(let i=0;i<inflated.length;i++) for(let j=i+1;j<inflated.length;j++) {
    const shared=intersection(inflated[i],inflated[j],extents[i],extents[j]); if(!shared) continue;
    const angle=turn(centers[i],shared)+turn(shared,centers[j]);
    links[i].push({to:j,angle}); links[j].push({to:i,angle:-angle});
  }
  const angles=new Map<number,number>();
  for(let root=0;root<links.length;root++) {
    if(angles.has(root)) continue;
    angles.set(root,0); const queue=[root];
    for(let head=0;head<queue.length;head++) for(const edge of links[queue[head]]) {
      const next=angles.get(queue[head])!+edge.angle;
      if(angles.has(edge.to)) { if(Math.abs(angles.get(edge.to)!-next)>Math.PI) return true; }
      else {angles.set(edge.to,next);queue.push(edge.to);}
    }
  }
  return false;
}

export function assessVehicleControl(suspect: ControlCar, blockers: readonly ControlCar[], geometry: Geometry, maxNodes:number=CONTROL.maxNodes, previous?:ControlAssessment): ControlAssessment {
  const answer=(status:ControlAssessment["status"],reason:string,nodes=0):ControlAssessment=>({status,reason,nodes});
  if(![suspect,...blockers].every(c=>[c.x,c.z,c.yaw,c.speed,c.lateralSpeed,c.angularSpeed].every(Number.isFinite))) return answer("uncertain","車輛資料不足，仍在評估");
  if(!supported(suspect))return answer('moving','嫌犯尚未穩定接地，不能確認攔停');
  if(Math.hypot(suspect.speed,suspect.lateralSpeed)>=CONTROL.speed || Math.abs(suspect.angularSpeed)>=CONTROL.angularSpeed) return answer("moving","嫌犯仍在移動或旋轉");
  if(suspect.pose&&!suspect.pose.headingValid)return answer('uncertain','翻覆車身不使用平面出口推算；等待物理失能確認');
  const local=geometry.filter(g=>g.surface.some(p=>distance(p,suspect)<100));
  if(!local.some(g=>inside(suspect,g.surface))) return answer("uncertain","道路邊界資料不足，仍在評估");
  const walls=local.flatMap(g=>g.walls);
  const nearby=blockers.filter(c=>supported(c)&&distance(c,suspect)<18);
  const blockerShapes=nearby.map(car=>controlFootprint(car));
  const obstacles=[...walls,...blockerShapes.flat()];
  const obstacleBounds=obstacles.map(bounds);
  // Only obstacles within the search horizon can intersect a sampled chassis.
  // Keep the full obstacle set for the independent enclosure certificate.
  // An orientation-independent sphere encloses every physical chassis corner,
  // including tilt and the largest search padding. If its square projection is
  // clear, the more costly exact footprint cannot intersect an obstacle.
  const reach=suspect.pose
    ? Math.max(...chassisShapes(suspect.model).map(s=>Math.hypot(Math.abs(s.position[0])+s.halfExtents[0]+.085,Math.abs(s.position[1])+s.halfExtents[1],Math.abs(s.position[2])+s.halfExtents[2]+.085)))
    : Math.max(...vehicleColliderStrips(suspect.model).map(s=>Math.hypot(s.halfWidth+.085,Math.abs(s.z)+s.halfLength+.085)));
  // The search changes yaw and position only. Translate the original projected
  // hulls after rotating them about the vertical axis; retain the measured tilt.
  const templates=new Map<number,Polygon[]>();
  const footprintAt=(car:ControlCar,padding:number)=>{
    let polygons=templates.get(padding);
    if(!polygons){
      polygons=controlFootprint({...suspect,x:0,z:0},padding);
      templates.set(padding,polygons);
    }
    const angle=car.yaw-suspect.yaw,c=Math.cos(angle),s=Math.sin(angle);
    return polygons.map(p=>p.map(v=>({x:car.x+c*v.x+s*v.z,z:car.z-s*v.x+c*v.z})));
  };
  const horizon=CONTROL.escapeDistance+CONTROL.step+reach;
  const searchArea={minX:suspect.x-horizon,maxX:suspect.x+horizon,minZ:suspect.z-horizon,maxZ:suspect.z+horizon};
  const nearbyBounds=obstacleBounds.map((extent,index)=>({extent,polygon:obstacles[index]}))
    .filter(({extent})=>boundsOverlap(searchArea,extent));
  const valid=(car:ControlCar,padding=0)=>{
    if(!local.some(g=>inside(car,g.surface)))return false;
    const envelope={minX:car.x-reach,maxX:car.x+reach,minZ:car.z-reach,maxZ:car.z+reach};
    const candidates=nearbyBounds.filter(({extent})=>boundsOverlap(envelope,extent));
    if(!candidates.length)return true;
    return !footprintAt(car,padding).some(p=>{
      const extent=bounds(p);
      return candidates.some(candidate=>intersection(p,candidate.polygon,extent,candidate.extent));
    });
  };
  if(!valid(suspect,-.025)) return answer("uncertain","車身接觸／交疊尚在解析，仍在評估");
  const stable=[...walls,...blockerShapes.flatMap((shapes,index)=>{
    const car=nearby[index];
    // A projected shape on another level cannot contribute a wall.
    return stationary(car)&&(!suspect.pose||!car.pose||Math.abs(car.pose.y-suspect.pose.y)<.35)?shapes:[];
  })];
  if(hasControlEnclosure(suspect,stable)) return answer("blocked","玩家／警車與實體護欄已封閉出口，穩定控制中");
  // Deterministic bounded hybrid search; each primitive sweeps the entire body.
  // Between searches reuse an exit only after checking this frame's evidence.
  if(maxNodes===0 && previous?.status==='open') return previous;
  if(maxNodes===0 && previous?.status==='uncertain' && previous.nodes>0)return previous;
  // Padding bounds motion between samples, including the outer turning corner.
  const spec=vehiclePhysicsConfig(suspect.model);
  const curvature=Math.tan(spec.maxSteer)/spec.wheelbase;
  const queue=[{car:suspect,first:0,depth:0,priority:0}], seen=new Set<string>(); let nodes=0;
  while(queue.length && nodes<maxNodes) {
    const state=queue.shift()!;nodes++;
    for(const direction of [1,-1]) for(const curve of [0,-1,1]) {
      let car={...state.car}; let clear=true;
      for(let i=0;i<10;i++) {
        const ds=direction*CONTROL.step/10, da=ds*curve*curvature;
        const start=car;
        car=advancePose(start,ds,da);
        if(!valid(car,.085)) {
          // Near a bumper, check eight shorter swept intervals. Each midpoint
          // covers half its interval plus rotation of the furthest corner.
          if(!valid(car,0)){clear=false;break;}
          const margin=(Math.abs(ds)+(reach+spec.rearZ)*Math.abs(da))/16+.001;
          for(let j=0;j<8;j++){
            const fraction=(j+.5)/8;
            if(!valid(advancePose(start,ds*fraction,da*fraction),margin)){clear=false;break;}
          }
          if(!clear)break;
        }
      }
      if(!clear) continue;
      const first=state.first || direction;
      if(distance(car,suspect)>=CONTROL.escapeDistance) return {...answer("open",first<0?"後方仍可倒車轉出，尚未控制":"前方或側方仍有可行出口，尚未控制",nodes),exit:{x:car.x,z:car.z}};
      const key=`${Math.round(car.x/.4)},${Math.round(car.z/.4)},${Math.round(car.yaw/.15)}`;
      if(!seen.has(key)&&state.depth<18) {
        seen.add(key);
        const depth=state.depth+1,priority=distance(car,suspect)-depth*.05;
        // Insert after equal priorities to preserve the stable search order.
        let low=0,high=queue.length;
        while(low<high){
          const middle=(low+high)>>>1;
          if(queue[middle].priority>=priority)low=middle+1;else high=middle;
        }
        queue.splice(low,0,{car,first,depth,priority});
      }
    }
  }
  const noFirstStep=nodes===1&&queue.length===0;
  return {...answer("uncertain",nearby.some(c=>!stationary(c))?"封鎖車仍在移動，不能視為穩定障礙":nodes===1&&queue.length===0?"前後皆無足夠空間完成一步轉向，仍待確認能否小幅挪出":"暫時受阻，尚無完整封鎖證據；仍在評估",nodes),noFirstStep};
}


// Short-range evidence applies only to two different stationary police vehicles.
// A failed search, an empty route or a stopped driver never starts this timer.
export const PRACTICAL_HOLD = 4;
export interface PracticalControl {
  seconds:number;
  front:string;
  rear:string;
  anchors:Pick<ControlCar,'x'|'z'|'yaw'>[];
  travel:number;
  last:Point;
}
function stableGuard(car:ControlCar) {
  const pose=car.pose;
  return pose && pose.headingValid && !pose.rolloverDisabled && pose.groundedWheels>=3 &&
    pose.tilt<.12 && Math.abs(car.vertical??0)<CONTROL.disabledVerticalSpeed &&
    Math.hypot(car.speed,car.lateralSpeed)<.2 && Math.abs(car.angularSpeed)<CONTROL.angularSpeed;
}

// A barrier at a signed rear-axle displacement cuts every continuous path
// reaching it, not just a few constant steering commands. path >= displacement
// also bounds yaw and lateral drift during a short counter-move. Use the whole
// healthy steering envelope even on a damaged chassis.
function limitsTravel(car:ControlCar,guard:ControlCar,direction:number) {
  const {rearZ,wheelbase,maxSteer}=vehiclePhysicsConfig(car.model);
  const axle=drivingPoint(car,0,-rearZ);
  const barrier=controlFootprint(guard);
  const boundsByStrip=barrier.map(bounds);
  // Try bumper faces first. The other strips still participate when angled.
  const bumper=relativePosition(guard,car).forward>0?0:2;
  const order=[bumper,1,2-bumper,3];
  return (travel:number,path=travel)=>{
    const yawLimit=path*Math.tan(maxSteer)/wheelbase;
    const end=drivingPoint({...axle,yaw:car.yaw},0,travel*direction);
    // Integral of heading error <= path²*k/2. Every chassis corner is
    // within 4m of the axle. Erode for a half-bin and solver tolerance.
    const strips=controlFootprint(car,-(path*yawLimit/2+4*yawLimit/48+.006));
    if(direction<0)strips.reverse();
    for(let bin=0;bin<=48;bin++){
      const angle=(bin%2?1:-1)*(24-Math.floor(bin/2))*yawLimit/24;
      const c=Math.cos(angle),s=Math.sin(angle);
      const hits=strips.some(strip=>{
        const rotated=strip.map(p=>({
          x:end.x+c*(p.x-axle.x)+s*(p.z-axle.z),
          z:end.z-s*(p.x-axle.x)+c*(p.z-axle.z),
        }));
        const extent=bounds(rotated);
        // SAT alone suffices here. Only the winding proof needs a witness point.
        for(const i of order){
          if(barrier[i]&&boundsOverlap(extent,boundsByStrip[i])&&
            !separatedByEdge(rotated,barrier[i])&&!separatedByEdge(barrier[i],rotated))return true;
        }
        return false;
      });
      if(!hits)return false;
    }
    return true;
  };
}

function restrictsReversal(first:ReturnType<typeof limitsTravel>,opposite:ReturnType<typeof limitsTravel>){
  // Establish an upper bound on free play in the first direction, then
  // challenge the opposite barrier after taking up ALL that slack.
  const stride=.19;
  let lo=0,hi=stride;
  if(!first(hi))return false;
  for(let i=0;i<6;i++){
    const mid=(lo+hi)/2;
    if(first(mid))hi=mid;else lo=mid;
  }
  return opposite(stride-hi,stride+hi);
}

export function stepPracticalControl(previous:PracticalControl|undefined,assessment:ControlAssessment,
  suspect:ControlCar,police:readonly ControlCar[],dt:number,due:boolean):PracticalControl|undefined {
  if(assessment.status!=='uncertain'||!assessment.noFirstStep||!stableGuard(suspect))return;
  const eligible=police.filter(car=>car.id&&car.available!==false&&car.model!=='suspect'&&stableGuard(car)&&
    distance(car,suspect)<6&&Math.abs(car.pose!.y-suspect.pose!.y)<.3);
  const continuing=previous&&{...previous,seconds:Math.abs(previous.seconds+dt-PRACTICAL_HOLD)<1e-12?PRACTICAL_HOLD:previous.seconds+dt,
    travel:previous.travel+distance(previous.last,suspect),last:{x:suspect.x,z:suspect.z}};
  if(continuing){
    const actors=[suspect,...[continuing.front,continuing.rear].map(id=>eligible.find(c=>c.id===id))];
    if(continuing.travel>.12||actors.some((car,i)=>{
      const anchor=continuing.anchors[i];
      return !car||distance(car,anchor)>.06||Math.abs(Math.sin((car.yaw-anchor.yaw)/2))>.012;
    }))return;
  }
  if(!due)return continuing;
  const guards=(direction:number,id?:string)=>eligible.filter(g=>(!id||id===g.id)&&
    direction*relativePosition(suspect,g).forward>0).sort((a,b)=>a.id!.localeCompare(b.id!));
  for(const front of guards(1,previous?.front))for(const rear of guards(-1,previous?.rear)){
    if(front.id===rear.id)continue;
    const forward=limitsTravel(suspect,front,1),reverse=limitsTravel(suspect,rear,-1);
    if(!restrictsReversal(forward,reverse)||!restrictsReversal(reverse,forward))continue;
    return continuing??{front:front.id!,rear:rear.id!,seconds:0,travel:0,last:{x:suspect.x,z:suspect.z},
      anchors:[suspect,front,rear].map(({x,z,yaw})=>({x,z,yaw}))};
  }
}
export function advanceControlTimers(previous:{heldFor:number;disabledFor:number}, assessment:ControlAssessment, driveable:boolean, speed:number, dt:number, paused=false, confirmedBy?:string) {
  if(paused) return {...previous};
  return {heldFor:driveable&&assessment.status==="blocked"?previous.heldFor+dt:0,disabledFor:!driveable&&confirmedBy&&Number.isFinite(speed)&&speed<CONTROL.disabledSpeed?previous.disabledFor+dt:0};
}
