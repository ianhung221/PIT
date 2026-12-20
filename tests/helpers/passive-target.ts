import type { RapierRigidBody } from '@react-three/rapier';
import type { VehicleDamage } from '../../types/game.ts';
import type { DrivingFrame } from '../../lib/playerVehicleForces.ts';
import {getVehiclePhysics,stepVehiclePhysics} from '../../lib/vehiclePhysics.ts';
// Historical passive comparison only. Grading never actuates the live target.
export function applyPitTargetControl(body:RapierRigidBody,_frame:DrivingFrame,damage:VehicleDamage,grip:number,dt:number) {
  const core=getVehiclePhysics(body);if(!core)return;
  stepVehiclePhysics(core,{throttle:0,brake:0,steer:0,gear:1},grip,damage,dt);
}
