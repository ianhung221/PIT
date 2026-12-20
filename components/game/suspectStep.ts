import type {V2Runtime} from './v2Runtime.ts';
import type {PracticeRuntime} from './practiceRuntime.ts';
import type {MissionConfig} from '../../lib/gameConfig.ts';
import type {VehicleFrame} from '../../lib/vehiclePose.ts';
import type {VehiclePhysics} from '../../lib/vehiclePhysics.ts';
import type {DrivingCar} from '../../lib/drivingObservation.ts';
import {stepMotionPriority} from '../../lib/suspectRecovery.ts';
import {driveVehicleTarget} from '../../lib/vehicleDriver.ts';
import {stepSuspectDecision} from '../../lib/suspectDriving.ts';
import {vehicleCanContinue} from '../../lib/vehicleDamage.ts';
import {escapeRoute,changeOwner} from '../../lib/networkPursuit.ts';
import {locateRoad,locationSegment} from '../../lib/roadLocation.ts';
import {closestRoadSegment,roadTarget} from '../../lib/proceduralMap.ts';
import {suspectRoadCruise} from '../../lib/pitPolicy.ts';
import {PRACTICE,practiceSpeed,type PracticeConfig} from '../../lib/practiceConfig.ts';
import {isSuspectRecoveryNeeded,nextSuspectRecoveryMode,normalizeAngle,SUSPECT_RECOVERY,
 suspectForwardSpeedScale,suspectReverseEscapeYaw} from '../../lib/gameRules.ts';

const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,v));
function desiredYawTo(fromX: number, fromZ: number, targetX: number, targetZ: number) {
  return Math.atan2(-(targetX - fromX), -(targetZ - fromZ));
}

// Explicit control inputs exclude scoring state, including the candidate and PIT count.
export function stepMissionSuspect(
 state:Pick<V2Runtime,'elapsed'|'road'|'suspectRoadIndex'|'suspectRecovery'|'networkDrivers'|'suspectAi'|'suspectDamage'|'decision'>,
 config:MissionConfig,targetCore:VehiclePhysics|undefined,suspectSnapshot:DrivingCar,
 suspectFrame:VehicleFrame,playerFrame:VehicleFrame,neighbors:DrivingCar[],grip:number,dt:number,log:(message:string)=>void){
    const suspectPosition=suspectSnapshot;
    const owner=targetCore?stepMotionPriority(state.suspectRecovery,targetCore,suspectSnapshot,suspectFrame,state.suspectDamage,config.difficulty??'normal',grip,dt):'disabled';
    const recovering=owner==='recover';
    const driving=owner==='drive';
    const suspectDriver=state.networkDrivers[0];
    changeOwner(suspectDriver,driving?'road':owner,state.elapsed);
    if(!driving){
      Object.assign(state.suspectAi,{mode:'driving',modeElapsed:0,stalledFor:0});
      Object.assign(state.decision,{duration:0,speedScale:1,offset:0});
    }
    state.suspectRoadIndex = closestRoadSegment(state.road, suspectPosition.x, suspectPosition.z, state.suspectRoadIndex);
    const network=state.road.network;
    if(network)suspectDriver.conservativeTurns=state.suspectDamage.steering<.55;
    const networkControl=network&&driving?escapeRoute(network,state.networkDrivers[0],{...suspectSnapshot,damage:state.suspectDamage,surfaces:targetCore?.surfaces},state.elapsed,grip,0,
      neighbors,config.difficulty??'normal',state.decision.duration>0?state.decision.offset:undefined):null;
    const segment = network?locationSegment(network,suspectDriver.location??locateRoad(network,suspectSnapshot)):state.road.segments[state.suspectRoadIndex];
    const targetSegment = network?segment:roadTarget(state.road, state.suspectRoadIndex, 2);
    const roadHalfWidth = segment.width / 2 - 1.25;
    const segmentRightX = Math.cos(segment.yaw);
    const segmentRightZ = -Math.sin(segment.yaw);
    const localRoadX = (suspectPosition.x - segment.x) * segmentRightX + (suspectPosition.z - segment.z) * segmentRightZ;
    const distanceToPlayer = Math.hypot(suspectPosition.x - playerFrame.x, suspectPosition.z - playerFrame.z);
    const observedThreat=network?state.networkDrivers[0].observation?.cars.reduce<(typeof playerFrame)|{x:number;z:number}|undefined>((nearest,car)=>!nearest||Math.hypot(car.x-suspectPosition.x,car.z-suspectPosition.z)<Math.hypot(nearest.x-suspectPosition.x,nearest.z-suspectPosition.z)?car:nearest,undefined):playerFrame;
    const observedDistance=observedThreat?Math.hypot(observedThreat.x-suspectPosition.x,observedThreat.z-suspectPosition.z):Infinity;
    const previousReactions=state.decision.reactions;
    const decision = driving && !suspectDriver.rejoin && ['following','passing'].includes(suspectDriver.local.mode) && state.suspectAi.mode === 'driving'
      ? stepSuspectDecision(state.decision,config.difficulty==='basic'?'normal':'advanced',dt,observedDistance,localRoadX,roadHalfWidth,observedThreat?(observedThreat.x-suspectPosition.x)*segmentRightX+(observedThreat.z-suspectPosition.z)*segmentRightZ:0)
      : state.decision;
    if(config.difficulty==='advanced'&&decision.reactions>previousReactions&&observedThreat){
      const dx=observedThreat.x-suspectPosition.x;
      const dz=observedThreat.z-suspectPosition.z;
      const behind=dx*Math.sin(suspectFrame.yaw)+dz*Math.cos(suspectFrame.yaw);
      const side=Math.abs(dx*Math.cos(suspectFrame.yaw)-dz*Math.sin(suspectFrame.yaw));
      if(behind>1&&behind<9&&side>1&&side<5&&suspectFrame.forwardSpeed>10){
        decision.speedScale=.72;
      }
    }
    const laneWave = decision.offset;
    const boundaryPressure = Math.abs(localRoadX) > roadHalfWidth * .72
      ? clamp(-localRoadX / roadHalfWidth, -1, 1) * Math.min(3.2, roadHalfWidth * .42)
      : 0;
    const laneTarget = clamp(laneWave + boundaryPressure, -roadHalfWidth * .7, roadHalfWidth * .7);
    const targetX = targetSegment.x + Math.cos(targetSegment.yaw) * laneTarget;
    const targetZ = targetSegment.z - Math.sin(targetSegment.yaw) * laneTarget;
    const desiredYaw = networkControl?suspectFrame.yaw+networkControl.yawError:desiredYawTo(suspectPosition.x, suspectPosition.z, targetX, targetZ);
    const yawError = normalizeAngle(desiredYaw - suspectFrame.yaw);
    const planarSuspectSpeed = Math.hypot(suspectFrame.velocityX, suspectFrame.velocityZ);
    const boundaryRatio = Math.abs(localRoadX) / Math.max(.1, roadHalfWidth);
    const ai = state.suspectAi;
    const looksStuck = planarSuspectSpeed < SUSPECT_RECOVERY.stuckSpeed
      && (boundaryRatio >= .72 || Math.abs(yawError) >= Math.PI * 48 / 180 || suspectFrame.forwardSpeed < -.5);
    if(!network&&driving)ai.stalledFor = looksStuck ? ai.stalledFor + dt : Math.max(0, ai.stalledFor - dt * 2);
    if (!network && driving && ai.mode === "driving" && isSuspectRecoveryNeeded({
      planarSpeed: planarSuspectSpeed,
      forwardSpeed: suspectFrame.forwardSpeed,
      yawError,
      boundaryRatio,
      stalledFor: ai.stalledFor,
      pitActive: false,
    })) {
      ai.mode = "braking";
      ai.modeElapsed = 0;
      ai.stalledFor = 0;
      log("嫌犯受阻：AI 開始煞停、倒車與轉正");
    }
    if (!network && driving && ai.mode !== "driving") {
      ai.modeElapsed += dt;
      const nextMode = nextSuspectRecoveryMode(ai.mode, ai.modeElapsed, yawError, suspectFrame.forwardSpeed);
      if (nextMode !== ai.mode) {
        ai.mode = nextMode;
        ai.modeElapsed = 0;
        if (nextMode === "driving") ai.stalledFor = 0;
      }
    }
    const suspectCanDrive = vehicleCanContinue(state.suspectDamage)&&!targetCore?.disabled;
    const effectiveMode = !driving ? "driving" : ai.mode;
    const steeringYaw = effectiveMode === "reversing" ? suspectReverseEscapeYaw(localRoadX) : desiredYaw;
    const steeringYawError = normalizeAngle(steeringYaw - suspectFrame.yaw);
    const pursuitBoost = distanceToPlayer < 17 ? 3 : 0;
    const alongSegment=(suspectFrame.x-segment.x)*-Math.sin(segment.yaw)+(suspectFrame.z-segment.z)*-Math.cos(segment.yaw);
    const distanceToAhead=Math.max(0,segment.length/2-alongSegment);
    const baseCruise = suspectRoadCruise(segment, roadTarget(state.road, state.suspectRoadIndex, 1), grip, pursuitBoost, distanceToAhead);
    let suspectTargetSpeed = (networkControl?networkControl.speed:baseCruise * suspectForwardSpeedScale(yawError)) * (suspectDriver.rejoin||suspectDriver.local.mode!=='following'?1:decision.speedScale);
    if (!suspectCanDrive) suspectTargetSpeed = 0;
    if (effectiveMode === "braking") suspectTargetSpeed = 0;
    if (effectiveMode === "reversing") suspectTargetSpeed = -6 * grip;
    // Tyres need motion to turn; recovery uses a slow manoeuvre instead of a stationary yaw motor.
    if (effectiveMode === "realigning" && suspectCanDrive) suspectTargetSpeed = Math.min(3 * grip, Math.max(1.5 * grip, suspectTargetSpeed));
    if(targetCore){
      suspectDriver.finalControl={at:state.elapsed,source:recovering?'姿態恢復':!suspectCanDrive?'車況限制':suspectDriver.rejoin?'離路恢復':network?'路網駕駛':effectiveMode,speed:driving?suspectTargetSpeed:null};
      if(driving)driveVehicleTarget(targetCore,{speed:suspectTargetSpeed,yawError:steeringYawError},grip,state.suspectDamage,dt,suspectFrame);
    }

    return {network,planarSuspectSpeed,suspectCanDrive,recovering};
}

export function stepPracticeSuspect(
 state:Pick<PracticeRuntime,'elapsed'|'decision'|'recovery'|'course'|'suspectDamage'>,
 config:PracticeConfig,core:VehiclePhysics,snapshot:DrivingCar,sf:VehicleFrame,
 pp:{x:number;z:number},sp:{x:number;z:number},grip:number,dt:number){
    const level=config.difficulty??'normal';
    if(stepMotionPriority(state.recovery,core,snapshot,sf,state.suspectDamage,level,grip,dt)!=='drive'){
      state.course.nextTurn+=dt;
      return;
    }
    const course=state.course;
    const side=(pp.x-sp.x)*Math.cos(sf.yaw)-(pp.z-sp.z)*Math.sin(sf.yaw);
    const decision=stepSuspectDecision(state.decision,level==='normal'?'normal':'advanced',dt,
      Math.hypot(pp.x-sp.x,pp.z-sp.z),level==='basic'?sp.x:0,8,side);
    const margin=PRACTICE.halfSize-Math.max(Math.abs(sp.x),Math.abs(sp.z));
    const reserve=35+sf.forwardSpeed**2/(4*grip);
    if(level==='advanced'&&margin<reserve)course.returning=true;
    if(course.returning){
      course.yaw=Math.atan2(sp.x,sp.z);
      course.nextTurn=state.elapsed+4;
      if(margin>180)course.returning=false;
    }else if(level!=='basic'&&state.elapsed>=course.nextTurn){
      course.yaw+=(course.random()<.5?-1:1)*(.45+course.random()*.85);
      course.nextTurn=state.elapsed+4+course.random()*5;
    }
    const avoidance=level==='advanced'?.28:.15;
    const targetYaw=level==='basic'?Math.atan2(sp.x-decision.offset,35):
      course.yaw-(course.returning?0:decision.offset*avoidance);
    const error=Math.abs(normalizeAngle(targetYaw-sf.yaw));
    const pace=Math.min(practiceSpeed(config),Math.max(5,16*Math.sqrt(grip)/(error+.35)));
    const desired=vehicleCanContinue(state.suspectDamage)&&!core.disabled?pace*decision.speedScale:0;
    driveVehicleTarget(core,{speed:desired,yawError:normalizeAngle(targetYaw-sf.yaw)},grip,state.suspectDamage,dt,sf);
}
