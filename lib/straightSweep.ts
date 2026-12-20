import {boxesOverlap,drivingPoint,type DrivingBox,type DrivingCar} from './drivingObservation.ts';
import {vehicleColliderStrips} from './gameConfig.ts';

// A stopped car beside us or against a rear corner may already overlap the planner's
// clearance buffer. For a slow straight departure only, sweep every actual
// strip over the full translation. Turns retain the normal traffic margins.
export function clearDeparture(car:DrivingCar,peer:DrivingCar,length:number){
 if(!peer.model||Math.hypot(peer.speed,peer.lateralSpeed)>.1||
    Math.abs(peer.pose?.angularSpeed??0)>.1)return false;
 const obstacle=vehicleColliderStrips(peer.model).map(s=>({
  ...drivingPoint(peer,0,-s.z),yaw:peer.yaw,halfX:s.halfWidth,halfZ:s.halfLength
 }));
 return clearStraightSweep(car,length,obstacle);
}
export function clearStraightSweep(car:DrivingCar,length:number,obstacle:DrivingBox[]){
 if(!car.model||Math.abs(car.speed)>2.5||Math.abs(car.pose?.angularSpeed??0)>.1)return false;
 return vehicleColliderStrips(car.model).every(s=>{
  const sweep={...drivingPoint(car,0,length/2-s.z),yaw:car.yaw,halfX:s.halfWidth,halfZ:s.halfLength+Math.abs(length)/2};
  return !obstacle.some(b=>boxesOverlap(sweep,b));
 });
}
