import test from 'node:test';
import assert from 'node:assert/strict';
import {makeNetworkDriver,supportOrder,changeOwner} from '../lib/networkPursuit.ts';
import {makeSuspectRecovery,stepSuspectRecovery,stepMotionPriority} from '../lib/suspectRecovery.ts';
import {RAPIER,physicalWorld,physicsSnapshot} from './helpers/vehicle-world.mjs';
import {readVehicleFrame} from '../lib/vehiclePose.ts';
import {driveVehicleTarget} from '../lib/vehicleDriver.ts';
import {pristineDamage} from '../lib/vehicleDamage.ts';
await RAPIER.init();
const dt=1/60;
test('handover cancels a stale reverse and skips route state and random draws during hold',()=>{
 const d=makeNetworkDriver('owner'),car={speed:0,lateralSpeed:0};
 changeOwner(d,'road',0);d.local.mode='reversing';
 const route=()=>{d.random();d.progress.index++;return {speed:7,arrived:false,yawError:0};};
 const hold=()=>({speed:0,arrived:true,yawError:0});
 for(let i=0;i<60;i++)assert.ok(supportOrder(d,i*dt,car,true,hold,()=>false,route).arrived);
 assert.equal(d.progress.index,0);
 assert.equal(d.random(),makeNetworkDriver('owner').random());
 assert.equal(supportOrder(d,1,car,false,assert.fail,()=>false,route).speed,7);
 assert.equal(d.local.mode,'following');
 d.pendingTurn={};
 assert.equal(supportOrder(d,2,{...car,speed:4},true,assert.fail,assert.fail,assert.fail).speed,0);
 assert.equal(d.pendingTurn,undefined);
});
test('scoring cannot trigger, extend or suppress physical recovery, including repeated loss of support',()=>{
 const a=makeSuspectRecovery(),b=makeSuspectRecovery();
 for(let i=0;i<300;i++){
  const roof=i===120;
  const c={speed:15,lateralSpeed:i===20?4:.3,pose:{headingValid:!roof,upDot:roof?-1:1,angularSpeed:0,groundedWheels:roof?0:4}};
  const active=stepSuspectRecovery(a,0,c,'normal',dt);
  assert.equal(active,stepSuspectRecovery(b,1+Math.floor(i/45),c,'normal',dt));
  assert.deepEqual(a,b);
  if(i===20||roof)assert.ok(active);
  if(i===0||i===110||i===299)assert.ok(!active);
 }
});
test('real tyres recover from an unscored slide and accelerate under normal control',()=>{
 for(const level of ['basic','normal','advanced']){
  const sim=physicalWorld('suspect'),v=sim.vehicle,d=pristineDamage(),r=makeSuspectRecovery();
  try{
   for(let i=0;i<60;i++)sim.step();
   v.body.setLinvel({x:5,y:0,z:-10},true);
   for(let i=0;i<300;i++){
    const car=physicsSnapshot(v),frame=readVehicleFrame(v.body);
    const owner=stepMotionPriority(r,v,car,frame,d,level,1,dt);
    if(!i)assert.equal(owner,'recover');
    if(owner==='drive')driveVehicleTarget(v,{speed:17,yawError:0},1,d,dt,frame);
    sim.world.step();
   }
   assert.ok(!r.active&&physicsSnapshot(v).speed>12);
  }finally{sim.dispose();}
 }
});

import {stepMissionSuspect} from '../components/game/suspectStep.ts';
import {generateNetwork} from '../lib/networkGenerator.ts';
import {locationSegment} from '../lib/roadLocation.ts';
import {makeSuspectDecision} from '../lib/suspectDriving.ts';
import {installNetwork} from './helpers/network-world.mjs';
test('mission scoring flags never influence route draws, pedals or chassis pose',()=>{
 const network=generateNetwork('NET1:PIT-20261213-989F'),seed='score-parity';
 const road={network,segments:network.edges.map(e=>locationSegment(network,{edge:e.id,from:e.a,to:e.b,nearJunction:false}))};
 function run(score){
  const sim=physicalWorld('suspect'),v=sim.vehicle,trace=[];
  const state={road,elapsed:0,suspectRoadIndex:0,suspectRecovery:makeSuspectRecovery(),networkDrivers:[makeNetworkDriver(seed)],
    suspectAi:{mode:'driving',modeElapsed:0,stalledFor:0},suspectDamage:pristineDamage(),decision:makeSuspectDecision(seed)};
  try{
   installNetwork(sim,network);
   v.body.setTranslation({x:-340,y:-.41,z:-55.8},true);
   v.body.setRotation({x:0,y:-Math.SQRT1_2,z:0,w:Math.SQRT1_2},true);
   v.body.setLinvel({x:15,y:0,z:0},true);
   for(let i=0;i<360;i++){
    state.elapsed+=dt;
    state.pitCandidate=score&&i%90<60?{}:null;
    state.successfulContacts=score?Math.floor(i/90):0;
    const self=physicsSnapshot(v);
    const player={...self,model:'patrol',x:self.x-9,z:self.z+2};
    stepMissionSuspect(state,{difficulty:'advanced'},v,self,readVehicleFrame(v.body),player,[player],1,dt,assert.fail);
    trace.push([self.x,self.z,self.yaw,v.pedals,state.decision.random,state.networkDrivers[0].finalControl]);
    sim.world.step();
   }
   assert.ok(physicsSnapshot(v).x>-290);
   return trace;
  }finally{sim.dispose();}
 }
 assert.deepEqual(run(true),run(false));
});

import {turnaroundAreaClear} from '../lib/safeTurnaround.ts';
test('turn reservation distinguishes imminent traffic from a later pass without ignoring stationary obstacles',()=>{
 const network=generateNetwork('BATCH3-highway');
 const start={x:-1028.5,z:-682.3,yaw:-Math.PI/2,speed:0,lateralSpeed:0,model:'patrol'};
 const peer={...start,x:-1102.75,z:-680.94,yaw:-1.31,speed:10.19,model:'suv'};
 assert.equal(turnaroundAreaClear(network,start,[peer]),false);
 assert.equal(turnaroundAreaClear(network,start,[peer],3.5),true);
 assert.equal(turnaroundAreaClear(network,start,[{...peer,x:start.x-25,yaw:start.yaw}],3.5),false);
 assert.equal(turnaroundAreaClear(network,start,[{...peer,x:start.x,z:start.z-4,speed:0}],3.5),false);
});
