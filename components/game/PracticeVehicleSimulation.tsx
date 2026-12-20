"use client";
/* eslint-disable react/no-unknown-property -- R3F properties. */
/* eslint-disable react-hooks/immutability -- Fixed-step Rapier runtime. */
import { useRef, type MutableRefObject } from 'react';
import { useBeforePhysicsStep, useAfterPhysicsStep, type RapierRigidBody } from '@react-three/rapier';
import {VehiclePhysicsBody} from './VehiclePhysicsBody';
import {getVehiclePhysics,physicsSnapshot,sampleVehiclePhysics} from '@/lib/vehiclePhysics';
import {readVehicleFrame,vehicleSnapshot} from '@/lib/vehiclePose';
import {stepPracticeSuspect} from './suspectStep';
import { VehicleModel } from './VehicleModel';
import type { PracticeRuntime } from './practiceRuntime';
import { PRACTICE, outsidePractice, practiceSpeed, type PracticeConfig } from '@/lib/practiceConfig';
import { SUSPECT, WEATHER } from '@/lib/gameConfig';
import { applyPlayerForces } from '@/lib/playerVehicleForces';
import {observePitStep} from '@/lib/pitObservation';
import { physicalContactSample } from '@/lib/physicalContactSample';
import { sampleCollisionDamage } from '@/lib/vehicleCollisionDamage';
import { cancelCruise, resetPlayerDriving } from '@/lib/playerDriving';

function frame(body:RapierRigidBody) {return readVehicleFrame(body,getVehiclePhysics(body)?.lastYaw??0);}
function snapshot(body:RapierRigidBody) {const core=getVehiclePhysics(body);return core?physicsSnapshot(core):vehicleSnapshot(body);}
export function PracticeVehicleSimulation({runtime,keys,config,zones,onUpdate}:{runtime:MutableRefObject<PracticeRuntime>;keys:MutableRefObject<Set<string>>;config:PracticeConfig;zones:boolean;onUpdate:()=>void}) {
  const playerRef=useRef<RapierRigidBody>(null),suspectRef=useRef<RapierRigidBody>(null);
  const previous=useRef<{player:ReturnType<typeof frame>;suspect:ReturnType<typeof frame>}|null>(null);
  const lastUi=useRef(0);
  useBeforePhysicsStep(world=>{
    const state=runtime.current,p=playerRef.current,s=suspectRef.current;
    if(!p||!s||state.phase!=='playing') return;
    const dt=world.timestep,pf=frame(p),sf=frame(s);
    previous.current={player:pf,suspect:sf};
    state.elapsed+=dt;
    const grip=WEATHER[config.weather ?? 'clear'].grip;
    applyPlayerForces(p,pf,state.driving,state.playerDamage,keys.current,config.vehicle,grip,dt,pf);
    const core=getVehiclePhysics(s);if(!core)return;

    const pp=p.translation(),sp=s.translation();
    stepPracticeSuspect(state,config,core,snapshot(s),sf,pp,sp,grip,dt);
  });
  useAfterPhysicsStep(world=>{
    const state=runtime.current,p=playerRef.current,s=suspectRef.current;
    if(!p||!s||state.phase!=='playing') return;
    for(const body of [p,s]){const core=getVehiclePhysics(body);if(core)sampleVehiclePhysics(core,world.timestep);}
    const pf=frame(p),sf=frame(s),pp=p.translation(),sp=s.translation(),pre=previous.current??{player:pf,suspect:sf};
    const damages=sampleCollisionDamage(world,[{body:p,kind:config.vehicle,damage:state.playerDamage,before:pre.player},{body:s,kind:'suspect',damage:state.suspectDamage,before:pre.suspect}],state.damageEpisodes,state.elapsed);
    state.playerDamage=damages[0];state.suspectDamage=damages[1];
    state.player=snapshot(p);
    state.suspect=snapshot(s);
    const contact=physicalContactSample(world,p,s,pf,sf,pre,config.vehicle,true);
    const observation=observePitStep(state,state.candidate,contact,pre.suspect,sf,world.timestep);
    state.candidate=observation.candidate;
    if(observation.success&&!state.successPresented){state.successPresented=true;state.phase='qualified';}
    let solidContact=false;
    for(let i=0;i<p.numColliders();i++)world.contactPairsWith(p.collider(i),other=>{
      world.contactPair(p.collider(i),other,m=>{if(m.numSolverContacts())solidContact=true;});
    });
    state.driving.touching=solidContact;
    if(solidContact)cancelCruise(state.driving,'碰撞／接觸障礙');
    if(outsidePractice(pp,sp)) state.phase='outside';
    lastUi.current+=world.timestep;
    if(state.phase!=='playing') {keys.current.clear();resetPlayerDriving(state.driving,'練習暫停');}
    if(lastUi.current>=.1||state.phase!=='playing'){lastUi.current=0;onUpdate();}
  });
  return <>
    <VehiclePhysicsBody bodyRef={playerRef} kind={config.vehicle} name="practice-player" x={PRACTICE.playerX} z={PRACTICE.playerZ} groundY={-.49} velocity={[0,0,-practiceSpeed(config)]}>
      <VehicleModel police model={config.vehicle} unit="01"/>
    </VehiclePhysicsBody>
    <VehiclePhysicsBody bodyRef={suspectRef} kind="suspect" name="practice-target" groundY={-.49} velocity={[0,0,-practiceSpeed(config)]}>
      <VehicleModel/>
      {zones&&[-1,1].map(side=><mesh key={side} position={[side*(SUSPECT.width/2+.02),.6,SUSPECT.length*.375]}><boxGeometry args={[.035,.45,SUSPECT.length*.25]}/><meshBasicMaterial color="#38f0c0" transparent opacity={.7}/></mesh>)}
    </VehiclePhysicsBody>
  </>;
}
