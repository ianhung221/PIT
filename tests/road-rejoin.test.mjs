import test from 'node:test';
import assert from 'node:assert/strict';
import reports from './helpers/core-989f.json' with {type:'json'};
import {RAPIER,physicalWorld,physicsSnapshot} from './helpers/vehicle-world.mjs';
import {installNetwork} from './helpers/network-world.mjs';
import {generateNetwork} from '../lib/networkGenerator.ts';
import {makeNetworkDriver,escapeRoute,chaseRoute} from '../lib/networkPursuit.ts';
import {driveVehicleTarget} from '../lib/vehicleDriver.ts';
import {pristineDamage} from '../lib/vehicleDamage.ts';
import {locateRoad} from '../lib/roadLocation.ts';
import {stepMotionPriority,makeSuspectRecovery} from '../lib/suspectRecovery.ts';
import {readVehicleFrame} from '../lib/vehiclePose.ts';
const n=generateNetwork(reports[0].map),dt=1/60;
await RAPIER.init();
const models=['patrol','suspect','patrol','suv'];
function run(t,network,seed,cars,unit,seconds){
 const car=cars[unit],sim=physicalWorld(car.model),v=sim.vehicle,b=v.body;
 const driver=makeNetworkDriver(seed),neighbors=cars.filter(c=>c!==car);
 const recovery=makeSuspectRecovery();
 try{
  installNetwork(sim,network);
  const obstacles=neighbors.map(c=>{
   const o=sim.add(c.model,c.x,c.z);
   o.body.setRotation(c.pose.quaternion,true);
   o.body.setBodyType(RAPIER.RigidBodyType.Fixed,true);
   return o.body.handle;
  });
  b.setTranslation({x:car.x,y:car.pose?.y??b.translation().y,z:car.z},true);
  b.setRotation(car.pose?.quaternion??{x:0,y:Math.sin(car.yaw/2),z:0,w:Math.cos(car.yaw/2)},true);
  b.setLinvel({x:-Math.sin(car.yaw)*car.speed,z:-Math.cos(car.yaw)*car.speed,y:0},true);
  let contacts=0,reverse=0,previous=0,furthest=0,onRoad=0;
  const trace=[];
  for(let f=0;f<seconds*60;f++){
   const self={...physicsSnapshot(v),model:car.model,damage:car.damage,surfaces:v.surfaces};
   if(stepMotionPriority(recovery,v,self,readVehicleFrame(b),car.damage,'advanced',1,dt)==='drive'){
    const command=unit===2?chaseRoute(network,driver,self,cars[1],f*dt,1,14,neighbors):
      escapeRoute(network,driver,self,f*dt,1,0,neighbors,'advanced');
    if(command.speed<0&&previous>=0)reverse++;
    previous=command.speed;
    driveVehicleTarget(v,command,1,car.damage,dt);
   }
   sim.world.step();
   for(let i=0;i<b.numColliders();i++)sim.world.contactPairsWith(b.collider(i),other=>{
    if(obstacles.includes(other.parent()?.handle))sim.world.contactPair(b.collider(i),other,m=>{if(m.numSolverContacts())contacts++;});
   });
   const moved=Math.hypot(self.x-car.x,self.z-car.z),deviation=locateRoad(network,self).deviation;
   furthest=Math.max(moved,furthest);
   onRoad=deviation<5&&self.speed>3?onRoad+dt:0;
   if(f%120===0)trace.push([self.x,self.z,self.speed,deviation,previous].map(i=>+i.toFixed(1)).concat(driver.routeStopReason??driver.local.mode));
   if(onRoad>2&&moved>15)break;
  }
  t.diagnostic(JSON.stringify({seed,trace,contacts,reverse,furthest,onRoad}));
  return {contacts,reverse,furthest,onRoad};
 }finally{sim.dispose();}
}
for(const i of [0,2,3])test('989F constrained replay '+reports[i].source,t=>{
 const r=reports[i],cars=r.vehicles.map(({state,damage,id},j)=>({...state,id,damage,model:models[j]}));
 const {contacts,reverse,furthest,onRoad}=run(t,n,r.settings.behaviorSeed,cars,i===0?2:1,25);
 assert.equal(contacts,0);assert.ok(reverse<=3);
 assert.ok(furthest>6);
 assert.ok(onRoad>=2);
});
const straight={version:1,seed:'grass',nodes:[{id:'a',x:0,z:160,radius:16},{id:'b',x:0,z:-350,radius:16}],edges:[{id:'ab',a:'a',b:'b',width:12,biome:'country',length:510}],objects:[],towns:[],bounds:{minX:-120,maxX:120,minZ:-400,maxZ:200},spawn:{edge:'ab',from:'a',distance:40}};
for(const x of [32,-46])for(const yaw of [0,Math.PI/2,-Math.PI/2,Math.PI])test('open grass '+x+'/'+yaw,t=>{
 const result=run(t,straight,'grass', [{x,z:0,yaw,speed:0,lateralSpeed:0,model:'suspect',damage:pristineDamage()}],0,28);
 assert.ok(result.onRoad>=2);
});
test('DFFA: separate from a parked rear corner before turning back to the road',t=>{
 const cars=[[831.863159,-205.503922,-2.853512],[832.689453,-209.512985,.380526]].map(([x,z,yaw],i)=>({
  x,z,yaw,model:i?'suv':'suspect',speed:0,lateralSpeed:0,damage:pristineDamage(),
  pose:{quaternion:{x:0,y:Math.sin(yaw/2),z:0,w:Math.cos(yaw/2)}}
 }));
 const result=run(t,n,'DFFA',cars,0,20);
 assert.equal(result.contacts,0);
 assert.equal(result.reverse,0);
 assert.ok(result.onRoad>=2);
 assert.ok(result.furthest>20);
});

test('9526: depart along a facade without turning into it or crossing the parked SUV',t=>{
 const cars=[[725.775513,-32.366302,-1.558782],[723.543701,-36.524334,-3.019835]].map(([x,z,yaw],i)=>({
  x,z,yaw,model:i?'suv':'suspect',speed:0,lateralSpeed:0,damage:pristineDamage(),
  pose:{quaternion:{x:0,y:Math.sin(yaw/2),z:0,w:Math.cos(yaw/2)}}
 }));
 const result=run(t,n,'9526',cars,0,25);
 assert.equal(result.contacts,0);
 assert.equal(result.reverse,0);
 assert.ok(result.onRoad>=2);
 assert.ok(result.furthest>25);
});

test('94B6: a blocked merge must not prevent a clear departure parallel to the building',t=>{
 // Natural chase 51A6, 175s. Fixed police positions, fresh chassis and real terrain.
 const network=generateNetwork('NET1:PIT-20261219-94B6');
 const cars=[
  [630.624084,-40.921104,-1.671173],
  [631.639954,-44.423496,-2.924937],
  [626.860596,-41.645676,2.995105],
  [616.170410,-67.217781,-1.583381]
 ].map(([x,z,yaw],i)=>({x,z,yaw,model:['suspect','patrol','patrol','suv'][i],
  pose:{quaternion:{x:0,y:Math.sin(yaw/2),z:0,w:Math.cos(yaw/2)}},speed:0,lateralSpeed:0,damage:pristineDamage()}));
 const [self,...police]=cars;
 const driver=makeNetworkDriver('PIT-20261219-51A6');
 const blocker={...cars[1],x:self.x+5.5,z:self.z+.55};
 for(let k=0;k<360;k++){
  const ctrl=escapeRoute(network,driver,self,k/60,1,0,[...police,blocker],'normal');
  assert.ok(ctrl.speed<=0,'a real obstacle blocks the shoulder');
 }
 const result=run(t,network,'PIT-20261219-51A6',cars,0,30);
 assert.equal(result.contacts,0);
 assert.ok(result.furthest>6);
 assert.ok(result.onRoad>=2);
});

test('51A4: clear a stationary flank under real wheel control',()=>{
 const network=generateNetwork('NET1:PIT-20261219-E71A');
 const [car,...others]=[[674.80908203,122.04727936,0.48762992],[672.10491943,124.19905090,-1.01553828],[-574.435546875,-2.70024228,1.57079751],[649.76049805,114.63235474,-2.60144961]].map(([x,z,yaw],i)=>({
  x,z,yaw,speed:0,lateralSpeed:0,model:['suspect','suv','patrol','suv'][i]
 }));
 const sim=physicalWorld('suspect'),v=sim.vehicle,driver=makeNetworkDriver('PIT-20261219-51A4');
 const damage={...pristineDamage(),engine:0.97140181},grip=0.58;
 try{
  installNetwork(sim,network);
  for(const c of [car,...others]){
   const b=c===car?v.body:sim.add(c.model,c.x,c.z).body;
   b.setTranslation({x:c.x,y:b.translation().y,z:c.z},true);
   b.setRotation({x:0,y:Math.sin(c.yaw/2),z:0,w:Math.cos(c.yaw/2)},true);
   if(c!==car)b.setBodyType(RAPIER.RigidBodyType.Fixed,true);
  }
  for(let k=0;k<720;k++){
   const self={...physicsSnapshot(v),model:'suspect',damage,surfaces:v.surfaces};
   driveVehicleTarget(v,escapeRoute(network,driver,self,k*dt,grip,0,others,'basic'),grip,damage,dt);
   sim.world.step();
   for(let i=0;i<v.body.numColliders();i++){
    const part=v.body.collider(i);
    sim.world.contactPairsWith(part,o=>{
     if(o.parent()||((o.collisionGroups()>>>16)&20))sim.world.contactPair(part,o,m=>assert.equal(m.numSolverContacts(),0));
    });
   }
   const pos=v.body.translation();
   if(Math.hypot(pos.x-car.x,pos.z-car.z)>6)return;
  }
  assert.fail('no progress in 12 seconds');
 }finally{sim.dispose();}
});

test('51A8: clear a stationary flank under real wheel control',()=>{
 const network=generateNetwork('NET1:PIT-20261219-6CC2');
 const [car,...others]=[[830.77233887,568.96789551,1.25767579],[832.11456299,571.50848389,-1.87328001],[549.93707275,540.30535889,1.57045442],[465.23010254,540.29724121,1.57093332]].map(([x,z,yaw],i)=>({
  x,z,yaw,speed:0,lateralSpeed:0,model:['suspect','patrol','patrol','suv'][i]
 }));
 const sim=physicalWorld('suspect'),v=sim.vehicle,driver=makeNetworkDriver('PIT-20261219-51A8');
 const damage={...pristineDamage(),engine:1},grip=0.78;
 try{
  installNetwork(sim,network);
  for(const c of [car,...others]){
   const b=c===car?v.body:sim.add(c.model,c.x,c.z).body;
   b.setTranslation({x:c.x,y:b.translation().y,z:c.z},true);
   b.setRotation({x:0,y:Math.sin(c.yaw/2),z:0,w:Math.cos(c.yaw/2)},true);
   if(c!==car)b.setBodyType(RAPIER.RigidBodyType.Fixed,true);
  }
  for(let k=0;k<720;k++){
   const self={...physicsSnapshot(v),model:'suspect',damage,surfaces:v.surfaces};
   driveVehicleTarget(v,escapeRoute(network,driver,self,k*dt,grip,0,others,'normal'),grip,damage,dt);
   sim.world.step();
   for(let i=0;i<v.body.numColliders();i++){
    const part=v.body.collider(i);
    sim.world.contactPairsWith(part,o=>{
     if(o.parent()||((o.collisionGroups()>>>16)&20))sim.world.contactPair(part,o,m=>assert.equal(m.numSolverContacts(),0));
    });
   }
   const pos=v.body.translation();
   if(Math.hypot(pos.x-car.x,pos.z-car.z)>6)return;
  }
  assert.fail('no progress in 12 seconds');
 }finally{sim.dispose();}
});
