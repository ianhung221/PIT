import test from 'node:test';
import assert from 'node:assert/strict';
import {RAPIER,physicalWorld,physicsSnapshot} from './helpers/vehicle-world.mjs';
import {readVehicleFrame} from '../lib/vehiclePose.ts';
import {makePracticeRuntime} from '../components/game/practiceRuntime.ts';
import {stepPracticeSuspect} from '../components/game/suspectStep.ts';
import {PRACTICE,practiceSpeed} from '../lib/practiceConfig.ts';
import {applyPlayerForces} from '../lib/playerVehicleForces.ts';
import {physicalContactSample} from '../lib/physicalContactSample.ts';
import {observePitStep} from '../lib/pitObservation.ts';
import {makeDamageEpisodes,sampleCollisionDamage} from '../lib/vehicleCollisionDamage.ts';
await RAPIER.init();
const dt=1/60;
function trial(right,delay,duration,difficulty='normal',observe=true){
 const config={vehicle:'patrol',weather:'clear',behaviorSeed:'PIT-TRAINING',speedKph:50,difficulty};
 const r=makePracticeRuntime(config),sim=physicalWorld('patrol',-.49),p=sim.vehicle,s=sim.add('suspect');
 const episodes=makeDamageEpisodes();
 try{
  p.body.setTranslation({x:PRACTICE.playerX,y:p.body.translation().y,z:PRACTICE.playerZ},true);
  for(const v of [p,s])v.body.setLinvel({x:0,y:0,z:-practiceSpeed(config)},true);
  let success=null,first,positions=[],pushed=0;
  for(let tick=0;tick<530;tick++){
   const pf=readVehicleFrame(p.body),sf=readVehicleFrame(s.body),pre={player:pf,suspect:sf};
   const keys=new Set(tick<150?['w']:['s']);if(tick<right)keys.add('d');if(tick>=delay&&tick<delay+duration)keys.add('a');
   applyPlayerForces(p.body,pf,r.driving,r.playerDamage,keys,'patrol',1,dt,pf);
   r.elapsed+=dt;
   stepPracticeSuspect(r,config,s,physicsSnapshot(s),sf,p.body.translation(),s.body.translation(),1,dt);
   sim.world.step();
   [r.playerDamage,r.suspectDamage]=sampleCollisionDamage(sim.world,[{body:p.body,kind:'patrol',damage:r.playerDamage,before:pf},{body:s.body,kind:'suspect',damage:r.suspectDamage,before:sf}],episodes,r.elapsed);
   const post=readVehicleFrame(s.body);
   positions.push([post.x,post.z,s.wheelSteering,r.decision.random,s.pedals]);
   if(!observe)continue;
   const sample=physicalContactSample(sim.world,p.body,s.body,readVehicleFrame(p.body),post,pre,'patrol',true);
   const result=observePitStep(r,r.candidate,sample,sf,post,dt);
   if(sample&&s.pedals.throttle>.9)pushed++;
   if(sample&&!first)first=[tick,result.decision.assessment.classification,sample.localZ,sample.normalSpeed];
   r.candidate=result.candidate;
   if(result.success&&!success)success=tick;
  }
  return {success,first,positions,pushed,speed:physicsSnapshot(s).speed};
 }finally{sim.dispose();}
}

test('stock practice spawn and key sequence: observe PIT, recover and resume without a grading influence',t=>{
 for(const difficulty of ['basic','normal','advanced']){
  const graded=trial(10,48,75,difficulty,true);
  const blind=trial(10,48,75,difficulty,false);
  assert.deepEqual(graded.positions,blind.positions);
  if(difficulty!=='advanced')assert.ok(graded.success);
  if(graded.success)assert.ok(graded.speed>8);
  else {
   // The advanced course evades the first approach. Sustained reverse from
   // the player then physically pushes the car despite full throttle.
   assert.equal(difficulty,'advanced');assert.ok(graded.pushed>15);
   assert.ok(graded.first[0]>200);
  }
  t.diagnostic(JSON.stringify({difficulty,qualifiedStep:graded.success,finalSpeed:graded.speed,contactAtFullPower:graded.pushed}));
 }
});
