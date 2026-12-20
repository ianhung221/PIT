"use client";
/* eslint-disable react-hooks/immutability -- Rapier state is intentionally updated inside the fixed physics loop. */

import {pristineDamage} from '@/lib/vehicleDamage';

import {makeNetworkDriver} from '@/lib/networkPursuit';
import {makeSupportAI} from '@/lib/supportUnitAI';
import {captureRoster,type UnitBinding} from '@/lib/stepRoster';
import {
  useBeforePhysicsStep,
  useAfterPhysicsStep,
  type RapierRigidBody,
} from "@react-three/rapier";
import { useRef, useState, type MutableRefObject } from "react";
import {stepMissionSuspect} from './suspectStep';
import { VehicleModel } from "@/components/game/VehicleModel";
import { VehiclePhysicsBody } from './VehiclePhysicsBody';
import { getVehiclePhysics,physicsSnapshot,physicsSnapshotFromFrame,sampleVehiclePhysics } from '@/lib/vehiclePhysics';
import { readVehicleFrame,vehicleSnapshot,type VehicleFrame } from '@/lib/vehiclePose';
import { resetPlayerDriving, cancelCruise, type PlayerDriving } from "@/lib/playerDriving";
import { applyPlayerForces } from "@/lib/playerVehicleForces";
import {recordMissionContact} from './missionContact';
import {resolveScene} from '@/lib/missionControl';
import { physicalContactSample } from '@/lib/physicalContactSample';
import type { V2Runtime, V2Result } from "@/components/game/v2Runtime";
import { logRuntimeEvent, updateRadioFeedback, refreshPitAuthorization } from "@/components/game/v2Runtime";
import {
  VEHICLES,
  WEATHER,
  type CameraMode,
  type MissionConfig,
} from "@/lib/gameConfig";

import { closestRoadSegment } from "@/lib/proceduralMap";
import { type ContactFeedback } from "@/lib/pitContact";
import { coordinatePursuit, tacticalFeedback, COMMAND_LABELS, RADIO_PHASE_LABELS, type PursuitAssignments } from "@/lib/pursuitCoordinator";
import { stepSupportAI, supportSlot } from "@/lib/supportUnitAI";
import { driveSupport } from "@/lib/supportDriving";
import { stepBlockade, blockadeControl, blockadeFeedback, missBlockade,makeBlockade,waitForBlockadeRetry } from "@/lib/supportContainment";
import { roadSections } from "@/lib/roadGeometry";
import {recordSupportControl} from "./problemReport";
import { controlRoadGeometry, isDisabledVehicleSettled, type ControlAssessment } from "@/lib/vehicleControlAssessment";
import { vehicleCanContinue, vehicleCanPerformDriving, vehicleDriveability, vehicleFaultSummary } from "@/lib/vehicleDamage";
import { sampleCollisionDamage } from "@/lib/vehicleCollisionDamage";
import type { MissionOutcome, RadioFeedback, RadioCommand } from "@/types/game";
import type { PitAuthorization } from "@/types/game";
import {chaseRoute,changeOwner,supportOrder} from '@/lib/networkPursuit';
import {locateRoad} from '@/lib/roadLocation';
import {networkControlGeometry} from '@/lib/networkGeometry';
import {stepNetworkSupport} from '@/lib/networkSupport';
import {stepPursuitEvents} from '@/lib/pursuitEvents';
import {stepMotionPriority,makeSuspectRecovery} from '@/lib/suspectRecovery';

type BodyFrame=VehicleFrame;
type TimingSink={samples:{name:string;ms:number;phase:string}[];phase:()=>string};
function timed<T>(name:string,action:()=>T):T{
  const sink=(globalThis as typeof globalThis & {__pitDetailTiming?:TimingSink}).__pitDetailTiming;
  if(!sink)return action();
  const start=performance.now();try{return action();}finally{sink.samples.push({name,ms:performance.now()-start,phase:sink.phase()});}
}
function bodySnapshot(body:RapierRigidBody){
  const core=getVehiclePhysics(body);return core?physicsSnapshot(core):vehicleSnapshot(body);
}

export interface V2HudData {
  driving: PlayerDriving;
  speed: number;
  distance: number;
  targetBearing: number;
  pit: number;
  suspectDriveability: number;
  suspectStatus:string;
  supportStatus:[string,string];
  disabledFor:number;
  playerDriveability: number;
  biome: MissionConfig["scene"];
  roadIndex: number;
  authorization: PitAuthorization;
  authorizationReason: string;
  assignments: PursuitAssignments;
  radioFeedback: RadioFeedback | null;
  tacticalCommand: RadioCommand | null;
  contactFeedback: ContactFeedback | null;
  authorizationExpires: number;
  missionStage: MissionOutcome;
  control: ControlAssessment;
  practicalFor: number;
  heldFor: number;
}

interface FinishData {
  result: Exclude<V2Result, "playing" | "paused">;
  outcome: MissionOutcome;
}

interface SimulationProps {
  config: MissionConfig;
  cameraMode: CameraMode;
  runtime: MutableRefObject<V2Runtime>;
  keys: MutableRefObject<Set<string>>;
  onUpdate: (data: V2HudData) => void;
  onFinish: (data: FinishData) => void;
}



export function V2VehicleSimulation({ config, cameraMode, runtime, keys, onUpdate, onFinish }: SimulationProps) {
  const [spawn]=useState(()=>({player:runtime.current.player,suspect:runtime.current.suspect,supports:runtime.current.supports.map(c=>({...c}))}));
  const controlGeometryRef = useRef<ReturnType<typeof controlRoadGeometry> | null>(null);
  const playerRef = useRef<RapierRigidBody>(null);
  const suspectRef = useRef<RapierRigidBody>(null);
  const support2Ref = useRef<RapierRigidBody>(null);
  const support3Ref = useRef<RapierRigidBody>(null);
  const roles=useRef<PursuitAssignments|null>(null);
  const lastUi = useRef(0);
  const preImpact = useRef<{player: BodyFrame; suspect: BodyFrame} | null>(null);
  const roster=useRef<ReturnType<typeof captureRoster>>([]);
  const bodyFrame=(body:RapierRigidBody)=>readVehicleFrame(body,getVehiclePhysics(body)?.lastYaw??0);

  const finish = (result: FinishData["result"], outcome: MissionOutcome) => {
    const state = runtime.current;
    if (state.result !== "playing") return;
    state.result = result;
    resetPlayerDriving(state.driving, "任務結束");
    keys.current.clear();
    state.outcome = outcome;
    onFinish({ result, outcome });
  };

  // Fixed-step pair sampling shares the same segment semantics with practice.
  useAfterPhysicsStep(world => {
    const player=playerRef.current,suspect=suspectRef.current,state=runtime.current;
    if(!player||!suspect||state.result!=="playing")return;
    const pf=bodyFrame(player),sf=bodyFrame(suspect),pre=preImpact.current??{player:pf,suspect:sf};
    const bodiesAfter=[player,suspect,support2Ref.current,support3Ref.current];
    const framesAfter=bodiesAfter.map((body,i)=>!body?null:i===0?pf:i===1?sf:bodyFrame(body));
    for(let i=0;i<bodiesAfter.length;i++) {
      const body=bodiesAfter[i];
      if(!body)continue;
      const core=getVehiclePhysics(body);if(!core)continue;
      const wasDisabled=core.disabled;
      sampleVehiclePhysics(core,world.timestep,framesAfter[i]??undefined);
      if(wasDisabled!==core.disabled) {
        const label=body===player?'01 自車':body===suspect?'嫌犯車':body===support2Ref.current?'02 後援':'03 後援';
        logRuntimeEvent(state,`${label}：${core.disabled?'穩定翻覆，動力不可用':'已恢復輪胎支撐，可重新駕駛'}`);
      }
    }
    const actors=roster.current;
    if(!actors.some(a=>a.body===player)||!actors.some(a=>a.body===suspect))return;
    const dt=world.timestep;
    const contact=physicalContactSample(world,player,suspect,pf,sf,pre,config.vehicle,false);
    // Recheck against the pre-impact unit positions and capabilities before
    // committing any post-impact damage or publishing the solved snapshots.
    if(contact){
      refreshPitAuthorization(state,config,{...state.suspect,x:pre.suspect.x,z:pre.suspect.z,speed:pre.suspect.forwardSpeed,lateralSpeed:pre.suspect.lateralSpeed},true);
      contact.authorized=state.authorization==='authorized'&&state.authorizationExpires>=state.elapsed;
    }
    const damage=sampleCollisionDamage(world,actors,state.damageEpisodes,state.elapsed);
    const cars=actors.map(({id,body,kind,commit},i)=>{
      commit(damage[i]);
      const frame=framesAfter[bodiesAfter.indexOf(body)]!,core=getVehiclePhysics(body);
      const snap=core?physicsSnapshotFromFrame(core,frame):bodySnapshot(body);
      if(body===player)state.player=snap;
      else if(body===suspect)state.suspect=snap;
      else{
        const slot=bodiesAfter.indexOf(body)-2;
        state.supports[slot]={...state.supports[slot],...snap};
        state.supportRoadIndices[slot]=closestRoadSegment(state.road,snap.x,snap.z,state.supportRoadIndices[slot]);
      }
      return {...snap,id,autonomous:body!==player,model:kind,angularSpeed:frame.angularSpeed,vertical:frame.velocityY,
        available:!!core&&!core.disabled&&vehicleCanPerformDriving(damage[i])};
    });
    let solidContact=false;
    for(let i=0;i<player.numColliders();i++)world.contactPairsWith(player.collider(i),other=>{
      world.contactPair(player.collider(i),other,m=>{if(m.numSolverContacts())solidContact=true;});
    });
    state.driving.touching=solidContact;
    if(solidContact)cancelCruise(state.driving,'碰撞／接觸障礙');
    const core=getVehiclePhysics(suspect),driveable=vehicleCanContinue(state.suspectDamage)&&!core?.disabled;
    recordMissionContact(state,contact,pre.suspect,sf,dt,driveable,logRuntimeEvent);
    const subject=cars.find(c=>c.id==='suspect')!;
    const police=cars.filter(c=>c!==subject);
    const rotation=suspect.rotation();
    const validPose=[rotation.x,rotation.y,rotation.z,rotation.w].every(Number.isFinite)&&Math.hypot(rotation.x,rotation.y,rotation.z,rotation.w)>1e-9;
    const settled=isDisabledVehicleSettled({...sf,validPose,groundedWheels:core?.groundedWheels??0,rolloverDisabled:core?.disabled??false,groundContact:core?.groundContact??false});
    const geometry=()=>timed('controlGeometry',()=>state.road.network?networkControlGeometry(state.road.network,subject):
      (controlGeometryRef.current??=controlRoadGeometry(roadSections(state.road))).slice(Math.max(0,state.suspectRoadIndex-1),state.suspectRoadIndex+2));
    const resolution=timed('assessment',()=>resolveScene(state,subject,police,driveable,settled,geometry,dt));
    if(resolution){
      logRuntimeEvent(state,resolution==='practical'?'攔停確認：警方持續限制前後機動':resolution==='contained'?'攔停確認：實體出口封閉並穩定維持':'失能確認：嫌犯已停穩，警方完成到場確認');
      finish('success',resolution);
      return;
    }
    if(!state.road.network&&state.elapsed>=90){finish('failed','failed');return;}
    const assignments=roles.current;
    if(!assignments)return;
    const unitStatus=(body:RapierRigidBody|null,i:number)=>{
      if(!body)return '缺席';
      const fault=vehicleFaultSummary(state.supportDamage[i],!!getVehiclePhysics(body)?.disabled);
      if(fault!=='動力及轉向可用')return fault;
      const driver=state.networkDrivers[i+1];
      if(driver.rejoin)return driver.routeStopReason??'離路恢復';
      return driver.blocked?driver.routeStopReason??'通道受阻':state.supportControl[i]?.source??fault;
    };
    const finalPlayerFrame=pf,playerPosition=pf,suspectPosition=sf;
    const playerDriveability=vehicleDriveability(state.playerDamage);
    lastUi.current += dt;
    if (lastUi.current >= .1) {
      lastUi.current = 0;
      onUpdate({
        driving: {...state.driving, commands:[]},
        speed: Math.max(0, finalPlayerFrame.forwardSpeed),
        distance: Math.hypot(suspectPosition.x - playerPosition.x, suspectPosition.z - playerPosition.z),
        targetBearing: Math.atan2(
          (suspectPosition.x - playerPosition.x) * finalPlayerFrame.rightX + (suspectPosition.z - playerPosition.z) * finalPlayerFrame.rightZ,
          (suspectPosition.x - playerPosition.x) * finalPlayerFrame.forwardX + (suspectPosition.z - playerPosition.z) * finalPlayerFrame.forwardZ,
        ),
        pit: state.pit,
        suspectDriveability: vehicleDriveability(state.suspectDamage),
        suspectStatus:vehicleFaultSummary(state.suspectDamage,!!getVehiclePhysics(suspect)?.disabled),
        supportStatus:[unitStatus(support2Ref.current,0),unitStatus(support3Ref.current,1)],
        disabledFor:state.disabledFor,
        playerDriveability,
        biome: state.road.segments[state.playerRoadIndex].biome,
        roadIndex: state.playerRoadIndex,
        authorization: state.authorization,
        authorizationReason: state.authorizationReason,
        assignments,
        radioFeedback: state.radioFeedback,
        tacticalCommand: state.tacticalCommand,
        contactFeedback: state.contactFeedback,
        authorizationExpires: state.authorizationExpires,
        missionStage: state.outcome,
        control: state.control,
        heldFor: state.heldFor,
        practicalFor: state.practical?.seconds??0,
      });
    }
  });

  useBeforePhysicsStep((world) => {
    const player = playerRef.current;
    const suspect = suspectRef.current;
    const support2 = support2Ref.current;
    const support3 = support3Ref.current;
    const state = runtime.current;
    if (!player || !suspect || state.result !== "playing") return;
    // Observe the previous solved physics step, before controllers write their
    // desired velocities. A blocked steering command is not actual rotation.
    const backups=[support2,support3];
    const present=backups.map(Boolean);
    if(state.present?.some((was,i)=>was!==present[i])){
      state.blockade=makeBlockade();
      // Preserve command and other identities. Formation revalidates availability this step.
      state.checkedCars=undefined;
      state.controlCheckedAt=-Infinity;


      state.radioFeedback=null;
      present.forEach((active,i)=>{
        if(state.present?.[i]===active)return;
        for(const pair of Object.keys(state.damageEpisodes)){
          if(JSON.parse(pair).includes(state.supports[i].id))delete state.damageEpisodes[pair];
        }
        state.supportControl[i]=null;
        state.supportHistory[i]=[];
        state.supportArrivedFor[i]=0;
        state.supportRecovery[i]=makeSuspectRecovery();
        state.networkDrivers[i+1]=makeNetworkDriver(state.road.seed+'-support-'+i);
        state.supportAi[i]=makeSupportAI(state.supports[i].x,state.supports[i].z);
        if(active)state.supportDamage[i]=pristineDamage();
      });
    }
    state.present=present;
    roster.current=captureRoster([
      {id:'player',body:player,kind:config.vehicle,damage:state.playerDamage,commit:d=>state.playerDamage=d},
      {id:'suspect',body:suspect,kind:'suspect',damage:state.suspectDamage,commit:d=>state.suspectDamage=d},
      ...backups.map((body,i):UnitBinding=>({id:state.supports[i].id,body,kind:state.supports[i].model,
        damage:state.supportDamage[i],commit:d=>state.supportDamage[i]=d}))
    ],bodyFrame);
    const frameOf=(body:RapierRigidBody)=>roster.current.find(a=>a.body===body)!.before;
    const dt = world.timestep;
    state.elapsed += dt;
    const grip = WEATHER[config.weather].grip;
    const playerFrame = frameOf(player);
    preImpact.current = { player: playerFrame, suspect: frameOf(suspect) };
    const playerDriveability = vehicleDriveability(state.playerDamage);
    // Raycast vehicle updates can change velocity before world.step(). All observers
    // must see the same solved world, regardless of controller order.
    const playerSnapshot=bodySnapshot(player);
    applyPlayerForces(player,playerFrame,state.driving,state.playerDamage,keys.current,config.vehicle,grip,dt,playerFrame);

    const suspectPosition = suspect.translation();
    const suspectFrame = preImpact.current.suspect;
    const suspectSnapshot=bodySnapshot(suspect);
    // Both support bodies are unchanged until their own controllers run below.
    // Reuse these observations for suspect awareness and formation planning.
    const supportSnapshots=backups.map((body,i)=>body?bodySnapshot(body):state.supports[i]);
    const targetCore=getVehiclePhysics(suspect);
    const {network,planarSuspectSpeed,suspectCanDrive,recovering}=stepMissionSuspect(
      state,config,targetCore,suspectSnapshot,suspectFrame,playerFrame,
      [{...playerSnapshot,model:config.vehicle},...supportSnapshots.flatMap((snap,i)=>present[i]?[{...snap,model:state.supports[i].model}]:[])],
      grip,dt,message=>logRuntimeEvent(state,message));
    refreshPitAuthorization(state,config,{...state.suspect,speed:suspectFrame.forwardSpeed,lateralSpeed:suspectFrame.lateralSpeed});

    if (state.pitQualified) state.containmentElapsed += dt;

    const suspectSlow = planarSuspectSpeed < 4.2;
    const playerPosition = player.translation();
    const currentPlayer = { ...state.player, model:config.vehicle,x: playerPosition.x, z: playerPosition.z, yaw: playerFrame.yaw, speed: playerFrame.forwardSpeed, lateralSpeed: playerFrame.lateralSpeed };
    const currentSuspect = { ...state.suspect, x: suspectPosition.x, z: suspectPosition.z, yaw: suspectFrame.yaw, speed: suspectFrame.forwardSpeed, lateralSpeed: suspectFrame.lateralSpeed };
    const pursuitEvent=stepPursuitEvents(state.pursuitEvents,{pitCount:state.successfulContacts,pitQualified:state.pitQualified,command:state.tacticalCommand,commandAt:state.commandAt,running:state.result==='playing'});
    const automaticBlockade = pursuitEvent.automatic;
    const activeBlockade = pursuitEvent.active&&suspectCanDrive;
    if(pursuitEvent.started){missBlockade(state.blockade,'新事件清理原補位');state.blockade=makeBlockade();logRuntimeEvent(state,'新有效 PIT：後援等待車速與通道允許後協助封鎖');}
    const motion=backups.map((body,i)=>{
      const core=body&&getVehiclePhysics(body);
      if(!core||!body)return 'absent';
      const motionOwner=stepMotionPriority(state.supportRecovery[i],core,supportSnapshots[i],
        frameOf(body),state.supportDamage[i],'normal',grip,dt);
      if(motionOwner!=='drive')changeOwner(state.networkDrivers[i+1],motionOwner,state.elapsed);
      return motionOwner;
    });
    const supportAvailable=motion.map((m,i)=>{
      const d=state.networkDrivers[i+1];
      return m==='drive'&&vehicleCanPerformDriving(state.supportDamage[i])&&!d.rejoin&&
        !(d.local.mode==='blocked'&&d.local.elapsed>1.5);
    }) as [boolean,boolean];
    const playerAvailable=!getVehiclePhysics(player)?.disabled&&vehicleCanPerformDriving(state.playerDamage);
    const currentSupports=state.supports.map((s,i)=>({...s,...supportSnapshots[i],damage:state.supportDamage[i]}));
    const previousLeader=state.networkSupport.leader;
    const formation=network?stepNetworkSupport(state.networkSupport,{network,player:currentPlayer,suspect:currentSuspect,supports:currentSupports,available:supportAvailable,playerAvailable,command:state.tacticalCommand,commandAt:state.commandAt,grip,dt,pitPreparing:state.tacticalCommand==='prepare-pit'}):null;
    if(formation&&formation.leader!==null&&formation.leader!==previousLeader){
      const message=`0${formation.leader+2} 已沿路接替主追；PIT 仍由玩家執行`;
      logRuntimeEvent(state,message);
      if(!state.tacticalCommand)updateRadioFeedback(state,{command:'take-primary',phase:'completed',message});
    }
    if (activeBlockade) {
      const assessment=suspectCanDrive&&!recovering&&state.elapsed-state.controlCheckedAt<.2?state.control:undefined;
      timed('stepBlockade',()=>stepBlockade(state.blockade, { road: state.road, index: state.suspectRoadIndex, suspect: {...currentSuspect,pose:suspectSnapshot.pose}, supports: currentSupports, player: {...currentPlayer,model:config.vehicle} as typeof currentPlayer, dt,available:supportAvailable,assessment }));
    }
    const assignments = coordinatePursuit({
      command: automaticBlockade ? "block-front" : state.tacticalCommand,
      unit2Available:supportAvailable[0],
      unit3Available:supportAvailable[1],
      pitQualified: state.pitQualified,
      suspectStopped: state.tacticalCommand === "block-front" ? Math.hypot(suspectFrame.forwardSpeed, suspectFrame.lateralSpeed) < 4.2 : suspectSlow,
      suspectDriveable: suspectCanDrive,
      playerDriveability,
      blockadePhase: state.blockade.phase,
    });
    if(formation&&assignments.phase!=='containment'){
      assignments.player=formation.playerRole;assignments.unit2=formation.slots[0].role;assignments.unit3=formation.slots[1].role;
    }
    if(activeBlockade&&assignments.phase==='containment'){
      assignments.unit2=supportAvailable[0]?(state.blockade.frontUnit===0?'containment-front':'containment-rear'):'unavailable';
      assignments.unit3=supportAvailable[1]?(state.blockade.frontUnit===1?'containment-front':'containment-rear'):'unavailable';
    }
    state.supports[0].role = assignments.unit2;
    state.supports[1].role = assignments.unit3;
    state.playerRoadIndex = closestRoadSegment(state.road, playerPosition.x, playerPosition.z, state.playerRoadIndex);
    // A formation can assign both units the very same snapshot. Locate that
    // immutable target once per step; never carry a position into another step.
    const targetLocations=new Map<object,ReturnType<typeof locateRoad>>();
    backups.forEach((body, unit) => {
      if(!body)return;
      const frame = frameOf(body), position = body.translation();
      if(motion[unit]!=='drive'){
        const reason=motion[unit]==='recover'?'姿態恢復':'車況限制';
        state.supportControl[unit]={at:state.elapsed,source:reason,target:'無',speed:0,yawError:0,reason};
        state.supportArrivedFor[unit]=0;return;
      }
      if(!vehicleCanPerformDriving(state.supportDamage[unit])){
        changeOwner(state.networkDrivers[unit+1],'disabled',state.elapsed);
        state.supportControl[unit]={at:state.elapsed,source:'車況限制',target:'無',speed:0,yawError:0,reason:getVehiclePhysics(body)?.disabled?'穩定翻覆':'車輛無法執行駕駛'};
        driveSupport(body,0,0,VEHICLES[state.supports[unit].model].maxSpeed,dt,grip,frame,state.supportDamage[unit]);
        state.supportArrivedFor[unit]=0;return;
      }
      const car = { pose:currentSupports[unit].pose,model:state.supports[unit].model,damage:state.supportDamage[unit],surfaces:getVehiclePhysics(body)?.surfaces,x: position.x, z: position.z, yaw: frame.yaw, speed: frame.forwardSpeed, lateralSpeed: frame.lateralSpeed };
      if(network&&formation){
        const slot=formation.slots[unit],driver=state.networkDrivers[unit+1],previousMode=driver.local.mode,previousTurnNotice=driver.turnaroundReason;
        const neighbors=[{...currentPlayer,model:config.vehicle,id:'player'},{...currentSuspect,model:'suspect' as const,id:'suspect'},...currentSupports.filter((_,i)=>i!==unit&&present[i])];
        const responding=!suspectCanDrive&&state.responder===currentSupports[unit].id;
        const target=responding||activeBlockade?currentSuspect:slot.target;
        let targetLocation=targetLocations.get(target);
        if(!targetLocation){targetLocation=locateRoad(network,target);targetLocations.set(target,targetLocation);}
        const commandChanged=driver.turnCommandAt!==undefined&&driver.turnCommandAt!==state.commandAt;
        const targetId=target===currentPlayer?'player':target===currentSuspect?'suspect':slot.target.id??'support';
        driver.conservativeTurns = state.supportDamage[unit].steering < .55;
        const touchingTarget=()=>{
          let touching=false;
          for(let i=0;i<body.numColliders()&&!touching;i++)for(let j=0;j<suspect.numColliders()&&!touching;j++)
            world.contactPair(body.collider(i),suspect.collider(j),m=>{if(m.numSolverContacts()>0)touching=true;});
          return touching;
        };
        const arrivedOnScene=responding&&!!state.onScene;
        const near=arrivedOnScene||supportAvailable[unit]&&!!activeBlockade&&!!state.blockade.nearby?.[unit]&&!!state.blockade.anchor;
        const control=supportOrder(driver,state.elapsed,car,near,
          ()=>arrivedOnScene?{speed:0,yawError:0,arrived:state.confirmer===state.responder}:timed('blockadeControl',()=>blockadeControl(state.blockade,unit as 0|1,car,currentSuspect,neighbors,state.road,dt,grip,touchingTarget,vehicleDriveability(state.supportDamage[unit]))),
          ()=>supportAvailable[unit]&&!!activeBlockade&&waitForBlockadeRetry(state.blockade,car,currentSuspect),
          ()=>chaseRoute(network,driver,car,target,state.elapsed,grip,responding?8:activeBlockade?16+unit*6:slot.gap,neighbors,!responding&&slot.allowOvertake,!near&&!commandChanged,targetLocation,targetId,responding));
        driver.turnCommandAt=state.commandAt;
        if(driver.turnaroundReason&&driver.turnaroundReason!==previousTurnNotice)logRuntimeEvent(state,`0${unit+2} 後援：${driver.turnaroundReason}`);
        const source=responding?'失能到場':driver.rejoin?'離路恢復':driver.turnaroundStopping?'換向煞停':driver.owner==='near'?'封鎖控制':driver.owner==='wait'?'等待封鎖重試':'道路追蹤';
        const reason=responding?(arrivedOnScene?'現場煞停確認':driver.routeStopReason??'接近失能車'):driver.rejoin?driver.routeStopReason:driver.turnaroundStopping?driver.turnaroundReason:source!=='道路追蹤'?
          control.arrived?'已守位':state.blockade.planning?.[unit]?'搜尋補位路線':
          state.blockade.occupiedAt?.[unit]?'目前沒有可用進場路線，等待周圍車輛讓出':
          state.blockade.review||state.blockade.reason||state.blockade.phase:
          driver.routeStopReason|| (driver.pendingTurn?'準備掉頭':state.networkSupport.tracking!==undefined?'維持追蹤':'沿路跟車');
        state.supportControl[unit]={at:state.elapsed,source,target:targetId,distance:Math.hypot(car.x-target.x,car.z-target.z),speed:control.speed,yawError:control.yawError,reason:reason||source};
        driveSupport(body,control.yawError,control.speed,VEHICLES[state.supports[unit].model].maxSpeed,dt,grip,frame,state.supportDamage[unit]);
        state.supportArrivedFor[unit]=control.arrived&&!commandChanged?state.supportArrivedFor[unit]+dt:0;
        if(previousMode!==driver.local.mode&&['blocked','reversing','following'].includes(driver.local.mode))logRuntimeEvent(state,`0${unit+2} 後援：${driver.local.reason}`);
        return;
      }
      const index = closestRoadSegment(state.road, position.x, position.z, state.supportRoadIndices[unit]);
      const slot = supportSlot({ road: state.road, player: currentPlayer, suspect: currentSuspect, playerIndex: state.playerRoadIndex, suspectIndex: state.suspectRoadIndex, unit, role: unit === 0 ? assignments.unit2 : assignments.unit3, command: automaticBlockade ? "block-front" : state.tacticalCommand });
      const neighbors = [currentPlayer, currentSuspect, ...currentSupports.filter((_,i)=>i!==unit&&present[i])];
      const maneuver = activeBlockade && state.supportAi[unit].mode === "driving"
        ? blockadeControl(state.blockade, unit as 0 | 1, car, currentSuspect, neighbors, state.road, dt, grip) : null;
      const control = maneuver ?? stepSupportAI(state.supportAi[unit], { car, road: state.road, index, slot, dt, grip, maxSpeed: VEHICLES[car.model].maxSpeed, neighbors });
      state.supportControl[unit]={at:state.elapsed,source:maneuver?'封鎖控制':'後援駕駛',target:'隊形目標',speed:control.speed,yawError:control.yawError,reason:'未記錄具體煞車原因'};
      if (maneuver) { state.supportAi[unit].lastX = car.x; state.supportAi[unit].lastZ = car.z; state.supportAi[unit].stalledFor = 0; }
      driveSupport(body, control.yawError, control.speed, VEHICLES[car.model].maxSpeed, dt, grip, frame,state.supportDamage[unit]);
      state.supportArrivedFor[unit] = control.arrived ? state.supportArrivedFor[unit] + dt : 0;
      if (control.modeChanged) logRuntimeEvent(state, `0${unit + 2} 後援：${{ driving: "已脫困，重新加入追逐", braking: "受阻煞停", reversing: "倒車離障", realigning: "轉回道路" }[state.supportAi[unit].mode]}`);
    });
    currentSupports.forEach((car,i)=>{
      if(!present[i])return;
      recordSupportControl(state,i,Math.min(...currentSupports.flatMap((peer,j)=>j!==i&&present[j]?[Math.hypot(car.x-peer.x,car.z-peer.z)]:[]),
        Math.hypot(car.x-currentPlayer.x,car.z-currentPlayer.z),Math.hypot(car.x-currentSuspect.x,car.z-currentSuspect.z)));
    });
    const respondingUnit=currentSupports.findIndex(c=>c.id===state.responder);
    if(!suspectCanDrive&&respondingUnit>=0){
      updateRadioFeedback(state,{command:'block-front',phase:'executing',message:'0'+(respondingUnit+2)+(state.onScene?' 已抵達，停穩確認中':' 前往確認失能車')});
    }
    const feedbackCommand=!suspectCanDrive?null:activeBlockade?'block-front':state.tacticalCommand;
    if (feedbackCommand && feedbackCommand !== "terminate" && state.elapsed - state.commandAt > .7 && !(state.radioFeedback?.command === "request-pit" && state.elapsed - state.radioFeedback.at < 3)) {
      const command = feedbackCommand;
      const selected=formation?.leader??formation?.candidate??formation?.preferred??0;
      const required=formation&&(command==='move-up'||command==='take-primary')?[selected]:supportAvailable.flatMap((ok,i)=>ok?[i]:[]);
      const arrived = formation?required.length>0&&required.every(i=>state.supportArrivedFor[i]>.6)&&(command!=='take-primary'||formation.leader!==null):state.supportArrivedFor[0] > .6 && (command === "prepare-pit" || command === "block-front" ? state.supportArrivedFor[1] > .6 : true);
      const reasons=backups.map((body,i)=>!body?"後援缺席":getVehiclePhysics(body)?.disabled?`0${i+2} 穩定翻覆`:!vehicleCanContinue(state.supportDamage[i])?`0${i+2} 動力失能`:!vehicleCanPerformDriving(state.supportDamage[i])?`0${i+2} 轉向受損`:network&&state.networkDrivers[i+1].blocked?`0${i+2} 路線受阻`:null).filter(Boolean);
      let feedback = reasons.length?{phase:'unable' as const,message:`${reasons.join('、')}，無法完成目前協同指令`}:command === "block-front" ? blockadeFeedback(state.blockade) : tacticalFeedback(command, Math.hypot(suspectFrame.forwardSpeed, suspectFrame.lateralSpeed) < 4.2, arrived, state.supportAi.some(ai => ai.mode !== "driving"));
      if(command==='block-front'&&supportAvailable.some(Boolean)&&state.blockade.anchor){
        feedback=blockadeFeedback(state.blockade);
      }
      if(formation&&command!=='block-front'){
        const unavailable=required.length===0||required.some(i=>!supportAvailable[i]);
        const blocked=required.some(i=>state.networkDrivers[i+1].blocked);
        const recovering=required.some(i=>['braking','reversing','recovering'].includes(state.networkDrivers[i+1].local.mode));
        feedback=unavailable?{phase:'unable',message:'沒有可用後援能執行此指令'}:command==='prepare-pit'&&!playerAvailable?{phase:'unable',message:'玩家車輛目前無法安全領追，後援維持追蹤'}:blocked?{phase:'unable',message:'通道受阻，等待空間後繼續執行'}:tacticalFeedback(command,suspectSlow,arrived,recovering);
        if(command==='take-primary'&&!unavailable)feedback.message=arrived?`0${selected+2} 已實際接替領追，PIT 仍由玩家執行；Q2 交回主追`:`0${selected+2} ${blocked?'通道受阻，等待安全通路':'正在沿路會合／超前，尚未完成接替'}`;
        if(supportAvailable.filter(Boolean).length===1)feedback.message=`僅 0${supportAvailable.findIndex(Boolean)+2} 可配合，${feedback.message}`;
      }
      if(formation&&command==='block-front'){
        feedback=supportAvailable.some(Boolean)?blockadeFeedback(state.blockade):{phase:'unable',message:'沒有可用後援；仍可由玩家依實際空間控制嫌犯'};
        if(supportAvailable.filter(Boolean).length===1)feedback.message=`僅 0${supportAvailable.findIndex(Boolean)+2} 可配合，${feedback.message}`;
      }
      updateRadioFeedback(state, { command, phase: feedback.phase, message: `${COMMAND_LABELS[command]}・${RADIO_PHASE_LABELS[feedback.phase]}：${feedback.message}` });
    }

    const supportDistances=backups.map((body,i)=>body?Math.hypot(currentSupports[i].x-suspectPosition.x,currentSupports[i].z-suspectPosition.z):Infinity);
    if (state.pitQualified && suspectCanDrive && state.containmentElapsed > 8 && Math.abs(suspectFrame.forwardSpeed) > 8 && Math.min(...supportDistances) > 9) {
      state.pitQualified = false;
      state.pit = 0;
      state.outcome = "escaped-containment";
      refreshPitAuthorization(state, config, currentSuspect, true);
      missBlockade(state.blockade, "嫌犯重新逃逸");
      logRuntimeEvent(state, "包圍失敗：嫌犯仍可駕駛並再次逃逸");
    }

    state.unitTrace=roster.current.map(({id,body,before})=>{
      const core=getVehiclePhysics(body);
      return {id,speed:before.forwardSpeed,pedals:core?.pedals,surfaces:core?.surfaces,braking:core?.ability?.braking};
    });

    roles.current=assignments;
  });

  return <>
    <VehiclePhysicsBody bodyRef={playerRef} kind={config.vehicle} name="police-primary" x={spawn.player.x} z={spawn.player.z} yaw={spawn.player.yaw}>
      <VehicleModel police model={config.vehicle} unit="01" hideExterior={cameraMode === "driver"} />
    </VehiclePhysicsBody>
    <VehiclePhysicsBody bodyRef={suspectRef} kind="suspect" name="suspect" x={spawn.suspect.x} z={spawn.suspect.z} yaw={spawn.suspect.yaw} velocity={[-Math.sin(spawn.suspect.yaw)*spawn.suspect.speed,0,-Math.cos(spawn.suspect.yaw)*spawn.suspect.speed]}>
      <VehicleModel />
    </VehiclePhysicsBody>
    <VehiclePhysicsBody bodyRef={support2Ref} kind="patrol" name="police-support-2" x={spawn.supports[0].x} z={spawn.supports[0].z} yaw={spawn.supports[0].yaw} velocity={[-Math.sin(spawn.supports[0].yaw)*spawn.supports[0].speed,0,-Math.cos(spawn.supports[0].yaw)*spawn.supports[0].speed]}>
      <VehicleModel police model="patrol" unit="02" />
    </VehiclePhysicsBody>
    <VehiclePhysicsBody bodyRef={support3Ref} kind="suv" name="police-support-3" x={spawn.supports[1].x} z={spawn.supports[1].z} yaw={spawn.supports[1].yaw} velocity={[-Math.sin(spawn.supports[1].yaw)*spawn.supports[1].speed,0,-Math.cos(spawn.supports[1].yaw)*spawn.supports[1].speed]}>
      <VehicleModel police model="suv" unit="03" />
    </VehiclePhysicsBody>
  </>;
}
