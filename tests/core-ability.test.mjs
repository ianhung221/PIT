import test from 'node:test';
import assert from 'node:assert/strict';
import {RAPIER,physicalWorld} from './helpers/vehicle-world.mjs';
import {installNetwork} from './helpers/network-world.mjs';
import {generateNetwork} from '../lib/networkGenerator.ts';
import {GRASS_GROUPS} from '../lib/groundPhysics.ts';
import {vehicleCapability} from '../lib/vehicleCapability.ts';
import {makePlayerDriving,stepPlayerDriving} from '../lib/playerDriving.ts';
import {isDisabledVehicleSettled} from '../lib/vehicleControlAssessment.ts';
import {readVehicleFrame} from '../lib/vehiclePose.ts';
import {sampleVehiclePhysics} from '../lib/vehiclePhysics.ts';
import {contactVelocity} from '../lib/vehicleCollisionDamage.ts';
import {applySeverityDamage,pristineDamage,playerVehicleStatus} from '../lib/vehicleDamage.ts';
import reports from './helpers/core-989f.json' with {type:'json'};
await RAPIER.init();
const neutral={throttle:0,steer:0,gear:1,brake:0};
function settle(s){for(let i=0;i<90;i++)s.step();}
function experiment(kind,weather,grass){
 const s=physicalWorld(kind);
 try{
  if(grass)s.ground.setCollisionGroups(GRASS_GROUPS);
  settle(s);
  const b=s.vehicle.body;
  for(let i=0;i<120;i++)s.step({...neutral,throttle:.7},weather);
  const start=-b.linvel().z;
  b.setLinvel({x:0,y:0,z:-20},true);
  for(let i=0;i<60;i++)s.step(neutral,weather);
  const coast=-b.linvel().z;
  const z=b.translation().z;
  b.setLinvel({x:0,y:0,z:-20},true);
  for(let i=0;i<360&&-b.linvel().z>.2;i++)s.step({...neutral,brake:1},weather);
  assert.ok(Math.abs(b.linvel().z)<.21);
  assert.ok(s.vehicle.surfaces.every(x=>x===(grass?'grass':'road')));
  return {start,coast,stop:z-b.translation().z};
 }finally{s.dispose();}
}
for(const k of ['patrol','suv','interceptor','suspect'])for(const g of [1,.78,.58]){
 test(k+' grass and road '+g,t=>{
  const a=experiment(k,g,false),b=experiment(k,g,true);
  t.diagnostic(JSON.stringify({a,b}));
  assert.ok(b.start>4&&b.start<a.start&&b.coast<a.coast&&b.stop>a.stop);
 });
}
test('989F two surfaces, transition, loss of support',()=>{
 const s=physicalWorld();
 try{
  installNetwork(s,generateNetwork(reports[0].map));
  const b=s.vehicle.body;
  b.setTranslation({x:-340,z:-52,y:1},true);
  b.setRotation({x:0,y:-Math.SQRT1_2,z:0,w:Math.SQRT1_2},true);
  settle(s);
  assert.deepEqual(s.vehicle.surfaces,['road','grass','road','grass']);
  assert.ok(s.vehicle.wheelFriction[1]<s.vehicle.wheelFriction[0]);
  b.setTranslation({x:-340,z:-40,y:8},true);
  s.step();s.step();
  assert.equal(s.vehicle.ability.rolling,0);
  assert.equal(s.vehicle.ability.braking,0);
 }finally{s.dispose();}
});
test('alignment is pull and resistance, not loss of the rack',()=>{
 const cap=d=>vehicleCapability('suspect',5,d,1,Array(4).fill('road'),false);
 const d=reports[3].vehicles[1].damage;
 assert.equal(d.alignment,0);
 assert.ok(cap(d).authority>0&&cap(d).rolling>0&&cap(d).pull===0);
 const left=applySeverityDamage(pristineDamage(),{localX:-1,localZ:0,halfWidth:1,halfLength:2},.5);
 const right=applySeverityDamage(pristineDamage(),{localX:1,localZ:0,halfWidth:1,halfLength:2},.5);
 assert.equal(cap(left).pull,-cap(right).pull);
 assert.ok(cap(left).pull<0);
 assert.equal(playerVehicleStatus({...pristineDamage(),alignment:0}).steeringAuthority,1);
 const car=physicalWorld('suspect');
 try{
  settle(car);
  for(let i=0;i<80;i++)car.step({...neutral,steer:1,throttle:.35},1,d);
  assert.ok(Math.abs(readVehicleFrame(car.vehicle.body).yaw)>.1);
 }finally{car.dispose();}
});
test('impact velocity accounts for angular motion',()=>{
 const v=contactVelocity({x:0,y:0,z:0,velocityX:0,velocityY:0,velocityZ:0,angularVelocity:{x:0,y:2,z:0}},{x:1,y:0,z:-2});
 assert.deepEqual(v,{x:-4,y:0,z:-2});
});
test('a roof needs real chassis contact, not valid planar heading or wheel support',()=>{
 const s=physicalWorld('suspect');
 try{
  const v=s.vehicle,b=v.body;
  b.setRotation({x:0,y:0,z:1,w:0},true);
  b.setTranslation({x:0,y:.64,z:0},true);
  for(let i=0;i<240;i++){s.step();sampleVehiclePhysics(v,1/60);}
  const f=readVehicleFrame(b);
  const a={...f,validPose:true,groundedWheels:v.groundedWheels,rolloverDisabled:v.disabled,groundContact:v.groundContact};
  assert.ok(v.disabled&&!f.headingValid&&isDisabledVehicleSettled(a));
  for(const change of [{velocityX:.21},{groundContact:false},{validPose:false},{angularSpeed:.13},{groundedWheels:4}])
   assert.equal(isDisabledVehicleSettled({...a,...change}),false);
 }finally{s.dispose();}
});
test('mirrored steering reversal reduces delay without instant reversal',t=>{
 for(const speed of [5,15,30])for(const g of [1,.58])for(const sign of [-1,1]){
  const s=physicalWorld(),p=makePlayerDriving(),b=s.vehicle.body;
  try{
   settle(s);b.setLinvel({x:0,y:0,z:-speed},true);
   let input=0,yaw=0;
   for(let i=-18;i<40;i++){
    stepPlayerDriving(p,{steer:i<0?sign:-sign,throttle:false,brake:false},speed,45,8,true,1/60);
    s.step({...neutral,steer:p.steering},g);
    if(i>=0&&p.steering*sign<0)input||=i+1;
    if(i>=0&&b.angvel().y*sign>0)yaw||=i+1;
   }
   t.diagnostic(JSON.stringify({speed,g,sign,input,yaw}));
   assert.ok(input>1&&input<=8);
   const reference=({5:[15,18],15:[15,16],30:[13,14]})[speed][g===1?0:1];
   assert.ok(yaw>=input&&yaw<=reference);
  }finally{s.dispose();}
 }
});
test('real wheels cross both grass boundaries without an unstable pose',()=>{
 const n=generateNetwork(reports[0].map);
 for(const kind of ['patrol','interceptor','suv','suspect']){
  const s=physicalWorld(kind);
  try{
   installNetwork(s,n);
   const b=s.vehicle.body;
   b.setTranslation({x:-340,z:-40,y:.3},true);
   settle(s);
   const seen=new Set();
   // Check the crossing within four seconds. Continue observing the exit
   // until all models have covered the same 32 metres.
   for(let i=0;i<300;i++){
    s.step({...neutral,throttle:.35});
    const f=readVehicleFrame(b);
    assert.ok(f.headingValid&&f.tilt<.4&&Math.abs(f.velocityY)<3,kind);
    seen.add(s.vehicle.surfaces.filter(x=>x==='road').length);
    if(i===239)assert.ok(seen.has(2)&&seen.has(4)&&s.vehicle.surfaces.every(x=>x==='grass'),kind);
    if(b.translation().z<-72)break;
   }
   assert.ok(seen.has(0)&&seen.has(2)&&seen.has(4)&&b.translation().z<-72,kind);
   assert.ok(s.vehicle.surfaces.includes('grass'));
  }finally{s.dispose();}
 }
});
test('same displayed health can mean loss of power, steering or stability',()=>{
 const predict=d=>vehicleCapability('patrol',12,d,1,Array(4).fill('road'),false);
 const a={...pristineDamage(),steering:.44},b={...pristineDamage(),alignment:0};
 assert.equal(playerVehicleStatus(a).health,playerVehicleStatus(b).health);
 assert.ok(predict(a).rightCurvature<predict(b).rightCurvature);
 assert.ok(predict(a).rolling<predict(b).rolling);
 assert.equal(predict({...a,engine:.16}).accel,0);
 assert.ok(predict({...a,engine:.16}).braking>0);
});
