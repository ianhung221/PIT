import type {CarSnapshot,VehicleDamage} from '../types/game.ts';
import type {SuspectDifficulty} from './gameConfig.ts';
import type {VehicleFrame} from './vehiclePose.ts';
import {stepVehiclePhysics,type VehiclePhysics} from './vehiclePhysics.ts';
import {vehicleCanContinue} from './vehicleDamage.ts';

export interface SuspectRecovery {active:boolean;elapsed:number;stableFor:number;supported:boolean}
export const makeSuspectRecovery=():SuspectRecovery=>({active:false,elapsed:0,stableFor:0,supported:false});
const reaction=(level:SuspectDifficulty)=>level==='basic'?.8:level==='normal'?.5:.3;

// The second argument survives only for existing replay callers. No scoring input
// is stored or consulted by the controller.
export function stepSuspectRecovery(state:SuspectRecovery,_count:number,car:CarSnapshot,difficulty:SuspectDifficulty,dt:number){
 const p=car.pose;
 if(!p)return false;
 if(p.groundedWheels>=2)state.supported=true;
 const slip=Math.abs(car.lateralSpeed),speed=Math.abs(car.speed);
 const lost=!p.headingValid||p.upDot<.62||state.supported&&p.groundedWheels<2||
   p.angularSpeed>1.25||slip>Math.max(2.45,speed*.18);
 if(!state.active&&lost){
  state.active=true;
  state.elapsed=state.stableFor=0;
 }
 if(!state.active)return false;
 state.elapsed+=dt;
 const stable=p.groundedWheels>=3&&p.headingValid&&p.upDot>.75&&p.angularSpeed<.88&&slip<1.5;
 state.stableFor=stable?state.stableFor+dt:0;
 if(state.elapsed>=reaction(difficulty)&&state.stableFor>=(difficulty==='advanced'?.2:.35))state.active=false;
 return state.active;
}

export type MotionOwner='disabled'|'recover'|'drive';
/** When drive is returned the caller owes one normal drive step. Otherwise the
 * step is complete. Never call a route or course planner on those frames. */
export function stepMotionPriority(state:SuspectRecovery,core:VehiclePhysics,car:CarSnapshot,frame:VehicleFrame,
 damage:VehicleDamage,level:SuspectDifficulty,grip:number,dt:number):MotionOwner{
 const disabled=core.disabled||!vehicleCanContinue(damage);
 if(disabled)Object.assign(state,makeSuspectRecovery());
 else if(!stepSuspectRecovery(state,0,car,level,dt))return 'drive';
 const p=car.pose;
 const respond=!disabled&&state.elapsed>=reaction(level)&&p?.headingValid&&p.groundedWheels>=2&&p.upDot>.65;
 const gain=level==='advanced'?1:level==='normal'?.78:.58;
 const gear=frame.bodyForwardSpeed<0?-1:1;
 // Positive yaw turns left, positive lateral speed travels to the right.
 const correction=gear*(frame.angularVelocity.y*.52+Math.atan2(car.lateralSpeed,Math.max(3,Math.abs(car.speed))));
 const steer=respond?Math.max(-1,Math.min(1,gain*correction)):0;
 stepVehiclePhysics(core,{steer,gear,throttle:0,brake:disabled?1:respond&&Math.abs(car.speed)>4?.12:0},grip,damage,dt,frame);
 return disabled?'disabled':'recover';
}
