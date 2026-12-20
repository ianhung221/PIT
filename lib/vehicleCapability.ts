import type {VehicleDamage} from '../types/game.ts';
import {vehicleCanContinue} from './vehicleDamage.ts';
import {vehiclePhysicsConfig,type PhysicsVehicleKind} from './vehiclePhysicsConfig.ts';

export type Surface='road'|'grass'|'air'|'unknown';
export function maximumWheelSteering(kind:PhysicsVehicleKind,speed:number) {
  return vehiclePhysicsConfig(kind).maxSteer/(1+(Math.abs(speed)/14)**1.5);
}
export function vehicleDragAcceleration(speed:number) {return .04*Math.abs(speed)+.004*speed*speed;}

// Read the last completed suspension sample, never infer material from car centre.
// Estimated braking is a planning envelope, not a substitute for solver forces.
export function vehicleCapability(kind:PhysicsVehicleKind,speed:number,damage:VehicleDamage,
  weather:number,surfaces:readonly Surface[],overturned:boolean) {
  const spec=vehiclePhysicsConfig(kind);
  const enabled=!overturned&&vehicleCanContinue(damage);
  const tyre=[damage.frontLeftGrip,damage.frontRightGrip,damage.rearLeftGrip,damage.rearRightGrip];
  let rolling=0,gripSum=0,supported=0;
  const friction=tyre.map((health,i)=>{
    const grass=surfaces[i]==='grass';
    const grip=spec.frictionSlip*weather*(grass ? .80 : 1)*(.35+.65*health);
    if(surfaces[i]!=='air'){
      supported++;
      gripSum+=grip;
      rolling+=((grass ? .72 : 0)+.32*(1-damage.alignment)+.12*(1-health))/4;
    }
    return grip;
  });
  const limit=maximumWheelSteering(kind,speed);
  const authority=limit*damage.steering;
  const pull=limit*.09*(damage.pull??0);
  const left=Math.max(-limit,pull-authority),right=Math.min(limit,pull+authority);
  const accel=enabled?spec.acceleration*(.42+.58*damage.engine):0;
  const speedFactor=.52+.48*damage.engine;
  const braking=Math.min(12*supported/4,9.81*gripSum/4);
  return {enabled,accel,forwardLimit:spec.maxSpeed*speedFactor,reverseLimit:8*speedFactor,
    authority,pull,left,right,leftCurvature:Math.tan(left)/spec.wheelbase,rightCurvature:Math.tan(right)/spec.wheelbase,
    friction,sideStiffness:spec.sideStiffness*(.7+.3*damage.alignment),rolling,
    supported,overturned,known:!surfaces.includes('unknown')&&supported>=2,
    braking,stopDistance:braking>0?speed*speed/(2*braking):Infinity};
}
