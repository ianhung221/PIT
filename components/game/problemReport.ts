import {recentFrames} from '../../lib/driveTrace.ts';
import type {MissionConfig} from '../../lib/gameConfig';
import type {V2Runtime} from './v2Runtime';

// Keep transitions, not every simulation tick. Distances are centre-to-centre.
export function recordSupportControl(runtime:V2Runtime,unit:number,distance:number){
  const control=runtime.supportControl[unit];
  if(!control)return;
  const history=runtime.supportHistory[unit],last=history.at(-1);
  if(last&&last.target===control.target&&last.source===control.source&&
    Math.sign(last.speed)===Math.sign(control.speed)&&(control.speed!==0||last.reason===control.reason)){
    last.minCenterDistance=Math.min(last.minCenterDistance,distance);
    last.until=control.at;
    return;
  }
  history.push({...control,minCenterDistance:distance,until:control.at});
  if(history.length>16)history.shift();
}

export function createProblemReport(runtime:V2Runtime,config:MissionConfig,version:string){
  const [suspectDriver,...supportDrivers]=runtime.networkDrivers.map(driver=>({
    road:driver.location??null,
    blocked:driver.blocked,
    routePoints:driver.points?.length??null,
    routeGoal:driver.goalKey??driver.goal??null,
    routeDeviation:Number.isFinite(driver.routeDeviation)?driver.routeDeviation:null,
    routeControlAt:driver.routeControlAt??null,
    routeStopReason:driver.routeStopReason??null,
    finalControl:driver.finalControl??null,
    rejoin:driver.rejoin,clearance:driver.local.scan?.clearance,lead:driver.local.scan?.leadCar?.id,
    pendingTurn:driver.pendingTurn,turning:!!(driver.narrowTurn||driver.turnaround),
    localMode:driver.local.mode,
    localReason:driver.local.reason||null,
    turnaroundReason:driver.turnaroundReason??null,
  }));
  const blockade=runtime.blockade;
  return JSON.stringify({
    format:'PIT problem report 1',
    telemetry:{version:1,frames:recentFrames(runtime.driving),units:runtime.unitTrace},
    version,
    map:runtime.road.code,
    settings:config,
    elapsed:runtime.elapsed,
    vehicles:{
      player:{state:runtime.player,damage:runtime.playerDamage,driving:runtime.driving},
      suspect:{state:runtime.suspect,damage:runtime.suspectDamage,driver:suspectDriver},
      supports:runtime.supports.map((state,index)=>({state,damage:runtime.supportDamage[index],control:runtime.supportControl[index],history:runtime.supportHistory?.[index],driver:supportDrivers[index]})),
    },
    command:runtime.command,
    tacticalCommand:runtime.tacticalCommand,
    radio:runtime.radioFeedback,
    pit:{unsafeContacts:runtime.unsafeContacts,latest:runtime.diagnostics?.latest,lastSuccess:runtime.diagnostics?.lastSuccess,qualified:runtime.pitQualified,candidate:runtime.pitCandidate,attempts:runtime.attempts,contacts:runtime.successfulContacts},
    assessment:runtime.control,
    resolution:{version:2,confirmer:runtime.confirmer,responder:runtime.responder,practical:runtime.practical,heldFor:runtime.heldFor,disabledFor:runtime.disabledFor,result:runtime.result,outcome:runtime.outcome},
    blockade:{
      review:blockade.review,stagnantFor:blockade.stagnantFor,adjustingFor:blockade.adjustingFor,
      approachProgress:blockade.approachProgress,controlCheckedAt:runtime.controlCheckedAt,exit:runtime.control?.exit,tracking:runtime.networkSupport?.tracking,
      phase:blockade.phase,reason:blockade.reason,anchor:blockade.anchor,frontUnit:blockade.frontUnit,
      stages:blockade.stages,settled:blockade.settled,blockedFor:blockade.blockedFor,
      available:blockade.available,playerCovered:blockade.playerCovered,assigned:blockade.assigned,
      occupiedAt:blockade.occupiedAt,failedGoals:blockade.failedParkingGoals,
      nearby:blockade.nearby,parkingGoal:blockade.parkingGoal,planning:blockade.planning,
      maneuverAttempts:blockade.maneuverAttempts,planningSpent:blockade.planningSpent,
    },
    events:runtime.eventLog,
  },null,2);
}
