import type {DrivingCar} from './drivingObservation.ts';
import {drivingPoint} from './drivingObservation.ts';
import {vehiclePhysicsConfig} from './vehiclePhysicsConfig.ts';
import {vehicleCapability} from './vehicleCapability.ts';
import {pristineDamage} from './vehicleDamage.ts';

type Pose={x:number;z:number;yaw:number};
export function reachableArc(car:DrivingCar,grip:number){
 const kind=car.model??'patrol';
 const a=vehicleCapability(kind,Math.max(3,Math.abs(car.speed)),car.damage??pristineDamage(),grip,
   car.surfaces??['road','road','road','road'],false);
 // Positive yaw is left, positive wheel angle is right. Reserve tracking margin.
 const cap=Math.min(.2,a.braking/18);
 return {rear:vehiclePhysicsConfig(kind).rearZ,min:Math.max(-cap,-a.rightCurvature*.9),
   max:Math.min(cap,-a.leftCurvature*.9),braking:a.braking,enabled:a.enabled&&a.supported>=2};
}
export function advanceArc(p:Pose,ds:number,curvature:number,rear:number):Pose{
 const da=ds*curvature,axle=drivingPoint(p,0,-rear),yaw=Math.atan2(Math.sin(p.yaw+da),Math.cos(p.yaw+da));
 return {x:axle.x-Math.sin(p.yaw+da/2)*ds-Math.sin(yaw)*rear,
   z:axle.z-Math.cos(p.yaw+da/2)*ds-Math.cos(yaw)*rear,yaw};
}
