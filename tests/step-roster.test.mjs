import test from 'node:test';
import assert from 'node:assert/strict';
import {captureRoster} from '../lib/stepRoster.ts';
import {recentFrames,recordFrame,markInput,consumeInput} from '../lib/driveTrace.ts';
import {physicalWorld,RAPIER,stepVehiclePhysics} from './helpers/vehicle-world.mjs';
import {readVehicleFrame} from '../lib/vehiclePose.ts';
import {pristineDamage} from '../lib/vehicleDamage.ts';
import {sampleCollisionDamage} from '../lib/vehicleCollisionDamage.ts';

test('membership, independent damage ownership and observation order',async()=>{
 await RAPIER.init();
 const sim=physicalWorld(),episodes={};
 try{
  const vehicles=[sim.vehicle,sim.add('suspect',0,-8),...['suv','patrol','interceptor'].map((k,i)=>sim.add(k,10+i*10,0))];
  const bindings=vehicles.map((v,i)=>({body:v.body,kind:v.config.kind,id:['one','target','delta','31','77'][i],damage:pristineDamage(),commit(d){bindings[i].damage=d;}}));
  for(let t=0;t<210;t++){
   const n=t%4;
   const subset=bindings.map((u,i)=>i<n+2?u:{...u,body:null});
   if(t%2)subset.reverse();
   if(t===120)sim.vehicle.body.setLinvel({x:0,y:0,z:-18},true);
   const actors=captureRoster(subset,b=>readVehicleFrame(b));
   assert.equal(actors.length,n+2);
   for(const v of vehicles)stepVehiclePhysics(v,{gear:1,throttle:0,brake:0,steer:0});
   sim.world.step();
   const damage=sampleCollisionDamage(sim.world,actors,episodes,t/60);
   actors.forEach((a,i)=>a.commit(damage[i]));
  }
  assert.ok(bindings.slice(0,2).every(a=>a.damage.body<1));
  assert.ok(bindings.slice(2).every(a=>a.damage.body===1));
  assert.throws(()=>captureRoster([bindings[0],bindings[0]],readVehicleFrame));
 }finally{sim.dispose();}
});
test('drive samples are bounded, chronological and isolated on restart',()=>{
 const s={};
 for(let i=0;i<300;i++)recordFrame(s,{start:i});
 markInput(s);consumeInput(s);recordFrame(s,{start:300});
 const a=recentFrames(s);
 assert.equal(a.length,240);assert.equal(a[0].start,61);
 assert.ok(a.at(-1).physicsAt>=a.at(-1).inputAt);
 assert.deepEqual(recentFrames({}),[]);
});
