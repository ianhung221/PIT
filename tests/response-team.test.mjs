import test from 'node:test';
import assert from 'node:assert/strict';
import {RAPIER,physicalWorld,physicsSnapshot} from './helpers/vehicle-world.mjs';
import {installNetwork} from './helpers/network-world.mjs';
import {generateNetwork} from '../lib/networkGenerator.ts';
import {routePoints} from '../lib/roadRouting.ts';
import {followNetworkRoute} from '../lib/networkDriving.ts';
import {makeNetworkDriver,chaseRoute,localNetworkControl,supportOrder} from '../lib/networkPursuit.ts';
import {makeNetworkSupport,stepNetworkSupport} from '../lib/networkSupport.ts';
import {waitForBlockadeRetry,stepBlockade,makeBlockade,blockadeControl} from '../lib/supportContainment.ts';
import {driveVehicleTarget} from '../lib/vehicleDriver.ts';
import {advanceArc,reachableArc} from '../lib/maneuverArc.ts';
import {pristineDamage} from '../lib/vehicleDamage.ts';
import {drivingPoint} from '../lib/drivingObservation.ts';
import reports from './helpers/core-989f.json' with {type:'json'};
const network=generateNetwork(reports[0].map),dt=1/60;
await RAPIER.init();
const car=(id,x)=>({id,x,z:-55.8,yaw:-Math.PI/2,speed:12,lateralSpeed:0,model:'patrol'});
test('roles follow identifiers across reorder, loss, recovery, additional units and empty roster',()=>{
 const player=car('p',-450),suspect=car('s',-310),a=car('g7',-340),b=car('k9',-390),c=car('new',-365);
 const state=makeNetworkSupport();
 const step=(supports,available=supports.map(()=>true))=>stepNetworkSupport(state,{network,supports,available,player,suspect,dt,command:'take-primary',commandAt:1,grip:1,playerAvailable:true});
 for(let i=0;i<45;i++)step([b,a]);
 assert.equal(step([a,b,c]).leader,0);
 assert.equal(step([a,b,c],[false,true,true]).candidate,2);
 assert.equal(step([a,b],[false,false]).leader,null);
 assert.equal(step([]).slots.length,0);
 assert.equal(step([b,a],[true,false]).candidate,0);
 assert.equal(step([a,b],[true,false]).candidate,0);
});
test('5CAD healthy peer advances even with off-road candidate stalled',t=>{
 const [player,suspect,a,b]=reports[0].vehicles.map(c=>({...c.state,id:c.id}));
 const sim=physicalWorld('suv'),v=sim.vehicle,d=makeNetworkDriver('peer'),state=makeNetworkSupport();
 try{
  installNetwork(sim,network);
  v.body.setTranslation({x:b.x,z:b.z,y:b.pose.y},true);v.body.setRotation(b.pose.quaternion,true);
  for(let i=0;i<720;i++){
   const self={...physicsSnapshot(v),model:'suv',id:b.id};
   const slot=stepNetworkSupport(state,{network,player,suspect,supports:[a,self],available:[false,true],playerAvailable:true,command:null,commandAt:0,grip:1,dt}).slots[1];
   if(i>310)assert.equal(slot.target,suspect);
   driveVehicleTarget(v,chaseRoute(network,d,self,slot.target,i*dt,1,slot.gap,[a,player,suspect]));
   sim.world.step();
  }
  const progress=b.x-physicsSnapshot(v).x;
  t.diagnostic(JSON.stringify({progress}));assert.ok(progress>40);
 }finally{sim.dispose();}
});
for(const sign of [-1,1])test('braking lead in bend '+sign,t=>{
 const junction=network.nodes.find(n=>n.id==='t1-1-1');
 const points=routePoints(network,[{edge:'e22',from:'t1-0-1',to:junction.id},{edge:sign===1?'e25':'e20',from:junction.id,to:sign===1?'t1-1-2':'t1-1-0'}]);
 const sim=physicalWorld(),lead=sim.vehicle,tail=sim.add('suv'),d=makeNetworkDriver('turn');
 try{
  installNetwork(sim,network);
  for(const v of [lead,tail]){
   v.body.setTranslation({x:junction.x-(v===lead?48:66),z:junction.z+2.7,y:-.31},true);
   v.body.setRotation({x:0,y:-Math.SQRT1_2,z:0,w:Math.SQRT1_2},true);
   v.body.setLinvel({x:15,y:0,z:0},true);
  }
  const p={index:0},q={index:0};let min=Infinity,contacts=0;
  for(let i=0;i<660;i++){
   const a={...physicsSnapshot(lead),model:'patrol'},b={...physicsSnapshot(tail),model:'suv'};
   const first=followNetworkRoute(a,points,p,1,0,1,'normal');
   if(a.x>junction.x-10&&i<390)first.speed=Math.min(first.speed,3);
   const second=followNetworkRoute(b,points,q,1,0,4,'normal');
   const order=localNetworkControl(network,d,b,[a],i*dt,1,second,dt);
   driveVehicleTarget(lead,first);driveVehicleTarget(tail,order);sim.world.step();
   min=Math.min(min,Math.hypot(a.x-b.x,a.z-b.z));
   for(let j=0;j<tail.body.numColliders();j++)sim.world.contactPairsWith(tail.body.collider(j),other=>{if(other.parent()?.handle===lead.body.handle)contacts++;});
  }
  t.diagnostic(JSON.stringify({min,contacts}));assert.equal(contacts,0);assert.ok(physicsSnapshot(tail).speed>3);
 }finally{sim.dispose();}
});
test('short rear-axle sweep compared to powered forward and reverse motion',t=>{
 let worst=0;
 for(const model of ['patrol','suv','suspect'])for(const gear of [-1,1])for(const sign of [-1,1])for(const steering of [1,.58]){
  const sim=physicalWorld(model),v=sim.vehicle,damage={...pristineDamage(),steering,alignment:steering,pull:1-steering};
  try{
   for(let i=0;i<60;i++)sim.step();
   const a=reachableArc({model,speed:2,damage},1),curve=sign>0?a.max:a.min;
   let pose=physicsSnapshot(v),travelled=0;
   for(let i=0;i<150&&travelled<3;i++){
    const start=physicsSnapshot(v);
    const rate=v.body.angvel().y;
    driveVehicleTarget(v,{speed:gear*2,yawError:(curve*gear*2+rate*.25)/1.8},1,damage);
    sim.world.step();
    const end=physicsSnapshot(v),r=drivingPoint(start,0,-a.rear),s=drivingPoint(end,0,-a.rear);
    const distance=Math.hypot(r.x-s.x,r.z-s.z);
    travelled+=distance;pose=advanceArc(pose,gear*distance,curve,a.rear);
   }
   const end=physicsSnapshot(v);
   const error=Math.hypot(end.x-pose.x,end.z-pose.z)+3*Math.abs(end.yaw-pose.yaw);
   assert.ok(travelled>2.9);worst=Math.max(error,worst);
  }finally{sim.dispose();}
 }
 t.diagnostic(JSON.stringify({worst}));assert.ok(worst<.35);
});

{
const network={version:1,seed:'CONTAIN',code:'NET1:CONTAIN',nodes:[{id:'a',x:0,z:100,radius:16},{id:'b',x:0,z:-300,radius:16}],edges:[{id:'ab',a:'a',b:'b',length:400,width:16,biome:'country'}],objects:[],towns:[],bounds:{minX:-100,maxX:100,minZ:-350,maxZ:150},spawn:{edge:'ab',from:'a',distance:50}};
const road={network,segments:[],seed:'CONTAIN',code:'NET1:CONTAIN'};
const car=(x,z)=>({x,z,yaw:0,speed:0,lateralSpeed:0});

test('single-owner rear approach hands off without a stop at the incident boundary',async t=>{
 await RAPIER.init();
 for(const [z,limit] of [[25,7],[52,11.68],[85,13.33]]){
  const sim=physicalWorld('suspect');
  try{
   installNetwork(sim,network);
   const s=sim.vehicle,p=sim.add('patrol',2.7,-5.1),v=sim.add('suv',2.7,z),b=makeBlockade(),d=makeNetworkDriver('r5');
   s.body.setTranslation({x:2.7,y:-.315,z:0},true);
   let held=null;
   for(let f=0;f<900;f++){
    const [c,y,u]=[s,p,v].map(physicsSnapshot),nb=[c,y];
    stepBlockade(b,{road,index:0,suspect:c,player:y,supports:[car(-5,-30),u],available:[false,true],dt:1/60});
    const target=supportOrder(d,f/60,u,!!b.anchor&&b.nearby[1],
     ()=>blockadeControl(b,1,u,c,nb,road,1/60,1),()=>waitForBlockadeRetry(b,u,c),()=>chaseRoute(network,d,{...u,model:'suv'},c,f/60,1,22,nb,false,false));
    if(z>25&&u.z<30&&u.z>12)assert.ok(u.speed>.5);
    for(const w of [p,s])driveVehicleTarget(w,{speed:0,yawError:0},1);
    driveVehicleTarget(v,target,1);sim.world.step();
    if(b.phase==='holding'){held=f/60;break;}
   }
   t.diagnostic(JSON.stringify({z,held}));assert.ok(held!==null&&held<limit);
  }finally{sim.dispose();}
 }
});


}
