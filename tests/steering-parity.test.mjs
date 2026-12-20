import test from 'node:test';
import assert from 'node:assert/strict';
import {RAPIER,physicalWorld} from './helpers/vehicle-world.mjs';
import {pristineDamage} from '../lib/vehicleDamage.ts';
import {readVehicleFrame} from '../lib/vehiclePose.ts';
import {vehicleTargetPedals} from '../lib/vehicleDriver.ts';
import {vehicleCapability} from '../lib/vehicleCapability.ts';
import {GRASS_GROUPS} from '../lib/groundPhysics.ts';
import {makePlayerDriving} from '../lib/playerDriving.ts';
import {applyPlayerForces} from '../lib/playerVehicleForces.ts';
await RAPIER.init();

test('same chassis, speed, damage, surface and longitudinal demand: compare actual steering paths',t=>{
 for(const kind of ['patrol','interceptor','suv','suspect'])for(const speed of [5,15,25])
 for(const grass of [false,true])for(const damaged of [false,true])for(const sign of [-1,1]){
  const d=damaged?{...pristineDamage(),steering:.65,pull:.25,alignment:.5}:pristineDamage();
  function trial(mode){
   const s=physicalWorld(kind),v=s.vehicle,b=v.body,p=makePlayerDriving();
   const keys=new Set([sign>0?'arrowright':'arrowleft']);
   try{
    if(grass)s.ground.setCollisionGroups(GRASS_GROUPS);
    for(let i=0;i<90;i++)s.step();
    b.setLinvel({x:0,y:0,z:-speed},true);
    const trace=[];
    for(let i=0;i<60;i++){
     const f=readVehicleFrame(b);
     const a=vehicleCapability(kind,f.bodyForwardSpeed,d,1,v.surfaces,false);
     const ai=vehicleTargetPedals(v,{speed,yawError:-sign*2},f,a);
     if(mode==='player'){
      applyPlayerForces(b,f,p,d,keys,kind,1,1/60,f);
      s.world.step();
     }else s.step({gear:1,throttle:0,brake:0,steer:mode==='direct'?sign:ai.steer},1,d);
     assert.ok(v.wheelSteering<=a.right+1e-6&&v.wheelSteering>=a.left-1e-6);
     trace.push(v.wheelSteering);
    }
    const f=readVehicleFrame(b);
    return [trace[0],trace[10],f.yaw,f.planarSpeed/Math.abs(f.angularVelocity.y)].map(x=>Number(x.toFixed(4)));
   }finally{s.dispose();}
  }
  const player=trial('player'),direct=trial('direct'),ai=trial('ai');
  assert.ok(Math.abs(player[0])<Math.abs(direct[0])||damaged);
  if(!grass&&!damaged&&sign===1)t.diagnostic(JSON.stringify({kind,speed,player,direct,ai}));
 }
});
