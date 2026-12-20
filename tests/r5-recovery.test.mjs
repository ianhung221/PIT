import test from 'node:test';
import assert from 'node:assert/strict';
import reports from './helpers/r5-989f.json' with {type:'json'};
import {RAPIER,physicalWorld,physicsSnapshot} from './helpers/vehicle-world.mjs';
import {installNetwork} from './helpers/network-world.mjs';
import {generateNetwork} from '../lib/networkGenerator.ts';
import {networkControlGeometry} from '../lib/networkGeometry.ts';
import {CONTROL,assessVehicleControl,stepPracticalControl} from '../lib/vehicleControlAssessment.ts';
import {pitMissionResolution} from '../lib/pitContact.ts';
import {makeNetworkDriver,escapeRoute,chaseRoute} from '../lib/networkPursuit.ts';
import {driveVehicleTarget} from '../lib/vehicleDriver.ts';
import {drivingPoint} from '../lib/drivingObservation.ts';
import {makeNetworkSupport,stepNetworkSupport} from '../lib/networkSupport.ts';
import {makeBlockade,stepBlockade,blockadeControl} from '../lib/supportContainment.ts';

const network=generateNetwork(reports[0].map);
const road={network,segments:[],code:network.code,seed:network.seed};
const dt=1/60;
await RAPIER.init();

function place(sim,cars){
 installNetwork(sim,network);
 return cars.map((c,i)=>{
  const v=i?sim.add(c.model):sim.vehicle;
  v.wheelSteering=c.pose.wheelSteering;
  v.body.setTranslation({x:c.x,z:c.z,y:c.pose.y},true);
  v.body.setRotation(c.pose.quaternion,true);
  return v;
 });
}
function snapshot(v){
 const state=physicsSnapshot(v);
 return {...state,angularSpeed:state.pose.angularSpeed};
}
function assess(s,others){
 return assessVehicleControl(s,others,networkControlGeometry(network,s));
}

test('9DFC: both ends require physical evidence and four uninterrupted seconds',()=>{
 const [s,p,u,v]=reports[0].cars.map((c,i)=>({...c,id:String(i)}));
 const a=assess(s,[p,u,v]);
 assert.equal(a.status,'uncertain');
 const start=stepPracticalControl(undefined,a,s,[p,u,v],dt,true);
 assert.ok(start);
 assert.equal(stepPracticalControl(undefined,{...a,noFirstStep:false},s,[p,u,v],dt,true),undefined);
 assert.equal(pitMissionResolution(true,0,0,0,3.99),null);
 for(const gap of [.25,.5,1]){
  const front={...p,...drivingPoint({...p,yaw:s.yaw},0,gap)};
  const rear={...u,...drivingPoint({...u,yaw:s.yaw},0,-gap)};
  for(const cars of [[front,u,v],[p,rear,v],[front,rear,v]]){
   assert.equal(stepPracticalControl(start,a,s,cars,dt,false),undefined);
   assert.equal(stepPracticalControl(undefined,assess(s,cars),s,cars,dt,true),undefined);
  }
 }
 for(const subject of [{...s,x:s.x+.07},{...s,speed:.25},{...s,pose:{...s.pose,groundedWheels:0}}])
  assert.equal(stepPracticalControl(start,a,subject,[p,u,v],dt,false),undefined);
 assert.equal(stepPracticalControl(start,{...a,status:'open'},s,[p,u,v],dt,true),undefined);
});

test('9DFC: dynamic guards and suspect under wheel control reach practical control',()=>{
 const {cars,seed}=reports[0],sim=physicalWorld('suspect');
 try{
  const vehicles=place(sim,cars),drivers=cars.map((_,i)=>makeNetworkDriver(seed+i));
  const b=makeBlockade();
  let timer,result,assessment;
  for(let f=0;f<420;f++){
   const [s,p,...units]=vehicles.map((v,i)=>({...snapshot(v),model:cars[i].model,id:String(i)}));
   assessment=assessVehicleControl(s,[p,...units],networkControlGeometry(network,s),f%6===0?CONTROL.maxNodes:0,assessment);
   timer=stepPracticalControl(timer,assessment,s,[p,...units],dt,f%6===0);
   result=pitMissionResolution(true,Math.abs(s.speed),0,0,f%6===0?timer?.seconds:0);
   if(result)break;
   stepBlockade(b,{road,index:25,suspect:s,player:p,supports:units,dt,assessment});
   driveVehicleTarget(vehicles[0],escapeRoute(network,drivers[0],s,f*dt,1,0,[p,...units],'advanced'),1,cars[0].damage);
   driveVehicleTarget(vehicles[1],{speed:0,yawError:0},1,cars[1].damage);
   units.forEach((unit,i)=>{
    const neighbors=[p,s,units[1-i]];
    const route=chaseRoute(network,drivers[i+2],unit,s,f*dt,1,16+i*6,neighbors);
    const touching=()=>{
     let hit=false;
     const self=vehicles[i+2].body,target=vehicles[0].body;
     for(let a=0;a<self.numColliders();a++)for(let j=0;j<target.numColliders();j++)
      sim.world.contactPair(self.collider(a),target.collider(j),m=>{if(m.numSolverContacts())hit=true;});
     return hit;
    };
    const local=blockadeControl(b,i,unit,s,neighbors,road,dt,1,touching);
    driveVehicleTarget(vehicles[i+2],local??route,1,cars[i+2].damage);
   });
   sim.world.step();
  }
  assert.equal(result,'practical');
 }finally{sim.dispose();}
});

test('989F: 03 and suspect rejoin from the reported grass positions',()=>{
 for(const mode of ['support','player','empty']){
  const support=mode==='support';
  const {cars:[s,p,u,v],seed}=reports[support?0:1];
  const car=support?v:s,sim=physicalWorld(car.model),driver=makeNetworkDriver(seed);
  try{
   const [vehicle,player]=place(sim,mode==='player'?[car,p]:[car]);
   if(player)player.body.setBodyType(RAPIER.RigidBodyType.Fixed,true);
   for(let f=0;f<720;f++){
    const self={...snapshot(vehicle),model:car.model};
    const target=support?chaseRoute(network,driver,self,s,f*dt,1,22,[s,p,u]):
     escapeRoute(network,driver,self,f*dt,1,0,player?[{...p,speed:0},u,v]:[u,v],'advanced');
    driveVehicleTarget(vehicle,target,1,car.damage);
    sim.world.step();
    if(player)for(let i=0;i<vehicle.body.numColliders();i++)
     sim.world.contactPairsWith(vehicle.body.collider(i),other=>assert.notEqual(other.parent()?.handle,player.body.handle));
   }
   assert.ok(driver.routeDeviation<3&&snapshot(vehicle).speed>3,mode+' '+driver.routeDeviation);
  }finally{sim.dispose();}
 }
});

test('D11D: do not reverse into a parked vehicle, retry when it leaves',()=>{
 const {cars:[s,p,u,v],seed}=reports[1];
 const driver=makeNetworkDriver(seed);
 const obstacle={...u,...drivingPoint(s,0,-6),yaw:s.yaw,speed:0};
 const nearby=[{...p,speed:0},v,obstacle];
 const self={...s,speed:0,lateralSpeed:0};
 const step=f=>escapeRoute(network,driver,self,f*dt,1,0,nearby,'advanced');
 for(let f=0;f<360;f++)assert.equal(step(f).speed,0);
 assert.ok(driver.rejoin?.waiting);
 nearby.pop();
 assert.ok(Array.from({length:30},(_,i)=>step(360+i).speed).some(speed=>speed<0));
});

test('a player ahead of the suspect does not draw the backup through it',()=>{
 const car=(x,speed,model)=>({x,z:-55.8,yaw:-Math.PI/2,speed,lateralSpeed:0,model});
 const player=car(-250,32,'patrol'),suspect=car(-340,20,'suspect'),unit=car(-355,27,'patrol'),peer=car(-400,20,'suv');
 const formation=stepNetworkSupport(makeNetworkSupport(),{network,player,suspect,supports:[unit,peer],available:[true,true],playerAvailable:true,command:null,commandAt:0,dt,grip:1});
 assert.equal(formation.slots[0].target,suspect);
 const control=chaseRoute(network,makeNetworkDriver('pass'),unit,player,1,1,20,[suspect,peer,player]);
 assert.ok(control.speed<=suspect.speed);
});
