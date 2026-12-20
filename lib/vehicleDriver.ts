import type { VehicleDamage } from '../types/game.ts';
import { pristineDamage } from './vehicleDamage.ts';
import { readVehicleFrame, type VehicleFrame } from './vehiclePose.ts';
import {vehicleCapability} from './vehicleCapability.ts';
import {stepVehiclePhysics,vehicleDragAcceleration,type VehiclePedals,type VehiclePhysics } from './vehiclePhysics.ts';

export interface VehicleTarget {speed:number;yawError:number;maxSpeed?:number}
const clamp=(n:number,lo:number,hi:number)=>Math.max(lo,Math.min(hi,n));
/** Convert a driver's desired heading/speed into pedals. Never writes chassis
 * velocity or orientation; forward and reverse use the same tyre geometry. */
export function vehicleTargetPedals(vehicle:VehiclePhysics,target:VehicleTarget,observed?:VehicleFrame,capability?:ReturnType<typeof vehicleCapability>):VehiclePedals {
  const frame=observed??readVehicleFrame(vehicle.body,vehicle.lastYaw),p=vehicle.config;
  const speed=frame.bodyForwardSpeed;
  const ability=capability??vehicleCapability(p.kind,speed,pristineDamage(),1,vehicle.surfaces,vehicle.disabled);
  const wanted=ability.enabled?clamp(target.speed,-Math.min(6,ability.reverseLimit),Math.min(target.maxSpeed??p.maxSpeed,ability.forwardLimit)):0;
  const gear:1|-1=wanted<-.05?-1:wanted>.05?1:speed<0?-1:1;
  const signedSpeed=(Math.abs(speed)>.6?Math.sign(speed):gear)*Math.max(2,Math.abs(speed));
  const desiredRate=clamp(target.yawError*1.8-frame.angularVelocity.y*.25,-.8,.8);
  const wheelAngle=-Math.atan(p.wheelbase*desiredRate/signedSpeed);
  const steer=ability.authority>0?clamp((wheelAngle-ability.pull)/ability.authority,-1,1):0;
  if(Math.abs(wanted)<.05)return {throttle:0,brake:clamp(Math.abs(speed)*2/12,.25,1),steer,gear};
  if(speed*gear<-.2)return {throttle:0,brake:clamp(Math.abs(speed)*2/12,.35,1),steer,gear};
  const acceleration=(Math.abs(wanted)-speed*gear)*2+vehicleDragAcceleration(Math.abs(speed))+ability.rolling*Math.min(1,Math.abs(speed)/.8);
  return {throttle:clamp(acceleration/Math.max(.1,ability.accel),0,1),brake:clamp(-acceleration/12,0,1),steer,gear};
}
export function driveVehicleTarget(vehicle:VehiclePhysics,target:VehicleTarget,grip=1,damage:VehicleDamage=pristineDamage(),dt=1/60,observed?:VehicleFrame) {
  const frame=observed??readVehicleFrame(vehicle.body,vehicle.lastYaw);
  const ability=vehicleCapability(vehicle.config.kind,frame.bodyForwardSpeed,damage,grip,vehicle.surfaces,vehicle.disabled);
  const pedals=vehicleTargetPedals(vehicle,target,frame,ability);
  stepVehiclePhysics(vehicle,pedals,grip,damage,dt,frame,ability);
  return pedals;
}
