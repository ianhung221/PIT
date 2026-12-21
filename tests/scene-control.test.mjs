import test from 'node:test';
import assert from 'node:assert/strict';
import recent from './helpers/core-989f.json' with {type:'json'};
import old from './helpers/r5-989f.json' with {type:'json'};
import counter from './helpers/d00d-control.json' with {type:'json'};
import {generateNetwork} from '../lib/networkGenerator.ts';
import {networkControlGeometry,boxPolygon} from '../lib/networkGeometry.ts';
import {resolveScene} from '../lib/missionControl.ts';
import {initialControl,assessVehicleControl,stepPracticalControl} from '../lib/vehicleControlAssessment.ts';
import {drivingPoint,observeDriving} from '../lib/drivingObservation.ts';
import {pitMissionResolution} from '../lib/pitContact.ts';
import {observePitStep} from '../lib/pitObservation.ts';
import {makeDiagnostics} from '../lib/pitDiagnostics.ts';
import {makeContactEpisodes} from '../lib/pitContactEpisode.ts';
import {recordMissionContact} from '../components/game/missionContact.ts';
import {RAPIER,physicalWorld,physicsSnapshot} from './helpers/vehicle-world.mjs';
import {installNetwork} from './helpers/network-world.mjs';
import {stepBlockade,makeBlockade,blockadeControl} from '../lib/supportContainment.ts';
import {makeNetworkDriver,chaseRoute,escapeRoute} from '../lib/networkPursuit.ts';
import {sampleCollisionDamage} from '../lib/vehicleCollisionDamage.ts';
import {pristineDamage} from '../lib/vehicleDamage.ts';
import {readVehicleFrame} from '../lib/vehiclePose.ts';
import {driveVehicleTarget} from '../lib/vehicleDriver.ts';
import {stepLocalDriving,makeLocalDriving} from '../lib/localDriving.ts';

const network=generateNetwork(recent[1].map),dt=1/60;
const scene=()=>({elapsed:0,controlCheckedAt:-1,control:initialControl(),heldFor:0,disabledFor:0});
const unit=(c,i)=>({...c,angularSpeed:c.pose.angularSpeed,id:String(i),available:true,vertical:0});
const [p,s,u,v]=recent[1].vehicles.map(({state:c,id},i)=>({...unit(c,i),id,model:c.model??(id==='player'?'patrol':'suspect')}));
function step(r,target,police,mobile=true,settled=true,geometry=()=>networkControlGeometry(network,target)){
  r.elapsed+=dt;
  return resolveScene(r,target,police,mobile,settled,geometry,dt);
}
test('64BF diagonal, 9DFC and permutations: same two guards must persist for 4 seconds',()=>{
  for(const [target,a,b,c] of [[s,p,u,v],old[0].cars.map(unit)]){
    const r=scene(),third={...c,x:target.x+17,z:target.z,speed:6};
    for(let i=0;i<240;i++){
      assert.equal(step(r,target,i%2?[third,a,b]:[b,a,third]),null);
      assert.ok(r.practical,JSON.stringify(r.control));
    }
    assert.ok(r.practical.seconds>3.97);
    assert.equal(step(r,target,[a,b,third]),'practical');
  }
});
test('64BF opening either end, changed identity, unavailable guard, partial exit search and accumulated creeping interrupt',()=>{
  for(const gap of [.25,.5])for(const dir of [-1,1]){
    const r=scene(),guard=dir===1?u:p;
    for(let i=0;i<240;i++)step(r,s,[p,u,v]);
    const moved={...guard,...drivingPoint({...guard,yaw:s.yaw},0,dir*gap)};
    for(let i=0;i<250;i++)assert.equal(step(r,s,[dir===1?p:u,moved,v]),null);
    assert.equal(r.practical,undefined);
  }
  for(const invalid of [[],[p],[u],[u,{...p,id:'new'}],[u,{...p,available:false}],[u,{...p,id:u.id}],[p,{...u,speed:.2}]]){
    const r=scene();step(r,s,[p,u]);assert.ok(r.practical);
    step(r,s,invalid);assert.equal(r.practical,undefined);
  }
  const r=scene();step(r,s,[p,u]);
  for(let i=0;i<20;i++)step(r,{...s,z:s.z+.004*(i%2?1:-1)},[p,u]);
  assert.ok((r.practical?.seconds??0)<.15);
  const truncated=assessVehicleControl(s,[p,u],networkControlGeometry(network,s),0);
  assert.equal(stepPracticalControl(undefined,truncated,s,[p,u],dt,true),undefined);
});
test('D00D physically escapable switchbacks do not receive practical credit',()=>{
  for(const {map,cars} of counter){
    const [t,...guards]=cars.map(unit);
    const a=assessVehicleControl(t,guards,networkControlGeometry(generateNetwork(map),t));
    assert.equal(stepPracticalControl(undefined,a,t,guards,dt,true),undefined);
  }
});
const officer=(x,extra={})=>({...p,x:s.x+x,z:s.z,speed:0,lateralSpeed:0,...extra});
test('disabled scene requires the same local officer, clear ground, stable motion and fresh elapsed time',()=>{
  const barrier=()=>[{...networkControlGeometry(network,s)[0],walls:[boxPolygon({x:s.x+4,z:s.z,halfX:.16,halfZ:12})]}];
  assert.equal(pitMissionResolution(false,0,0,8,9),null);
  for(const [cars,geo] of [[[]],[[officer(12.001)]],[[officer(8)],barrier],[[officer(8,{speed:.45})]],
    [[officer(8,{angularSpeed:.12})]],[[officer(8,{pose:{...p.pose,y:3}})]],[[officer(8,{available:false})]],
    [[officer(8,{pose:{...p.pose,groundedWheels:1}})]],[[p,u,v].map(c=>({...c,available:false}))]]){
    const r={...scene(),heldFor:8};
    for(let i=0;i<85;i++)assert.equal(step(r,s,cars,false,true,geo),null);
    assert.equal(r.disabledFor,0);assert.equal(r.heldFor,0);
  }
  const r=scene(),a=officer(12),b=officer(9,{id:'Z'});
  for(let i=0;i<72;i++)assert.equal(step(r,s,[a],false),null);
  assert.ok(r.disabledFor>1.17);
  assert.equal(step(r,s,[b],false),null);assert.equal(r.disabledFor,0);
  step(r,s,[a,b],false);assert.equal(r.confirmer,'Z');
  step(r,s,[b],false,false);assert.equal(r.disabledFor,0);
  step(r,s,[b],false);step(r,s,[b],true);assert.equal(r.confirmer,undefined);
  for(const c of [a,b]){
    const m=scene();
    for(let i=0;i<72;i++)assert.equal(step(m,s,[c],false),null);
    assert.equal(step(m,s,[c],false),'disabled');
  }
  const flipped={...s,pose:{...s.pose,headingValid:false,groundedWheels:0,rolloverDisabled:true}};
  const f=scene();
  for(let i=0;i<72;i++)step(f,flipped,[b],false);
  assert.equal(step(f,s,[b],true),null);assert.equal(f.disabledFor,0);
  for(let i=0;i<72;i++)step(f,flipped,[b],false);
  assert.equal(step(f,flipped,[b],false),'disabled');
});
const valid={localX:.975,localZ:1.6,playerLocalX:-1,playerLocalZ:-2,normalSide:.9,closingSpeed:5,normalSpeed:2,headingDelta:0,halfWidth:.975,halfLength:2.193,playerHalfLength:2.356,authorized:true};
const straight={headingValid:true,yaw:0,planarSpeed:12,lateralSpeed:0};
const spun={...straight,yaw:1.2,planarSpeed:6};
test('fresh impact never adds time or spin to a separated candidate, in either mode',()=>{
  for(const mode of ['practice','mission'])for(const hit of [valid,{...valid,normalSpeed:9},{...valid,authorized:false}]){
    const r={elapsed:0,contactEpisodes:makeContactEpisodes(),diagnostics:makeDiagnostics(mode,'test')};
    const first=observePitStep(r,null,valid,straight,straight,dt);
    r.elapsed=.11;
    const next=observePitStep(r,first.candidate,hit,straight,straight,dt);
    assert.equal(first.candidate.contactTime,dt);assert.equal(next.success,false);
    assert.ok(r.diagnostics.events.some(x=>x.attempt===1&&x.evidence.status==='expired'));
    assert.equal(r.diagnostics.latest.id,2);
    assert.equal(next.decision.unsafe,hit!==valid);
    assert.equal(next.decision.promoted,hit===valid);
    r.elapsed+=dt;
    const last=observePitStep(r,next.candidate,hit,straight,spun,dt);
    assert.equal(last.decision.countAttempt,false);assert.equal(last.success,hit===valid);
    assert.equal(last.decision.unsafe,false);
  }
});

await RAPIER.init();
test('final step violation survives a successful stop without a qualifying PIT',()=>{
  const r={...scene(),contactEpisodes:makeContactEpisodes(),diagnostics:makeDiagnostics('mission','final'),
    attempts:0,successfulContacts:0,unsafeContacts:0,pitCandidate:null};
  for(let i=0;i<72;i++)step(r,s,[p],false);
  const messages=[];
  recordMissionContact(r,{...valid,authorized:false},straight,straight,dt,false,(_,msg)=>messages.push(msg));
  assert.equal(step(r,s,[p],false),'disabled');
  assert.equal(r.unsafeContacts,1);assert.equal(r.successfulContacts,0);
  assert.match(messages[0],/未授權/);
});
test('64BF solved dynamic chassis with brakes held and preserved diagonal placement',()=>{
  const sim=physicalWorld('suspect'),r=scene(),cars=[s,p,u,v];
  try{
    installNetwork(sim,network);
    const vs=cars.map((c,i)=>{
      const car=i?sim.add(c.model):sim.vehicle;
      car.body.setTranslation({x:c.x,y:c.pose.y,z:c.z},true);
      car.body.setRotation(c.pose.quaternion,true);
      return car;
    });
    let result;
    for(let i=0;i<360&&!result;i++){
      for(const car of vs)driveVehicleTarget(car,{speed:0,yawError:0});
      sim.world.step();
      const [t,...others]=vs.map((car,j)=>unit({...physicsSnapshot(car),model:cars[j].model},j));
      result=step(r,t,others);
    }
    assert.equal(result,'practical',JSON.stringify(r.control));
  }finally{sim.dispose();}
});
test('responder passes a parked player on the way to a disabled vehicle',()=>{
  const sim=physicalWorld(),d=makeNetworkDriver('response'),yaw=-Math.PI/2;
  try{
    installNetwork(sim,network);
    const [car,player,subject]=[sim.vehicle,sim.add('patrol'),sim.add('suspect')];
    [car,player,subject].forEach((v,i)=>{
      v.body.setTranslation({x:[-625.5,-610.5,-552.4][i],y:-.315,z:-55.8},true);
      v.body.setRotation({x:0,y:Math.sin(yaw/2),z:0,w:Math.cos(yaw/2)},true);
      if(i)v.body.setBodyType(RAPIER.RigidBodyType.Fixed,true);
    });
    const others=[{...physicsSnapshot(player),model:'patrol',id:'player'},{...physicsSnapshot(subject),model:'suspect',id:'suspect'}];
    let gap,closest=Infinity;
    for(let i=0;i<900;i++){
      const current={...physicsSnapshot(car),model:'patrol'};
      gap=Math.hypot(current.x-others[1].x,current.z-others[1].z);
      closest=Math.min(closest,Math.hypot(current.x-others[0].x,current.z-others[0].z));
      if(gap<12)break;
      const ctl=chaseRoute(network,d,current,others[1],i*dt,1,8,others,false,true,undefined,'suspect',true);
      driveVehicleTarget(car,ctl);sim.world.step();
    }
    assert.ok(closest>3&&gap<=12,JSON.stringify({closest,gap,mode:d.local.mode,pose:physicsSnapshot(car)}));
  }finally{sim.dispose();}
});

for(const [label,start] of [
  ['EB39',[[804.96332,-61.07529,-1.00926],[804.49738,-58.46644,-1.00904]]],
  ['4A95',[[-559.819275,-57.600025,-1.558610],[-560.221375,-55.501976,-1.560218]]]
])test(label+': side-by-side stopped police can separate without reversing into each other',()=>{
  const sim=physicalWorld('patrol');
  try{
    installNetwork(sim,network);
    const vs=[sim.vehicle,sim.add('suv')],ls=vs.map(()=>({...makeLocalDriving(),mode:'blocked',elapsed:1}));
    vs.forEach((v,i)=>placeStopped(v,start[i]));
    for(let i=0;i<360;i++){
      const cars=vs.map((v,j)=>({...physicsSnapshot(v),model:j?'suv':'patrol'}));
      cars.forEach((car,j)=>{
        const input={network,car,observation:observeDriving(network,car,[cars[1-j]],i*dt),speed:8,yawError:0,grip:1,dt};
        const cmd=stepLocalDriving(ls[j],input);
        if(i===0)assert.equal(cmd.mode,j?'reversing':'blocked');
        driveVehicleTarget(vs[j],cmd);
      });
      sim.world.step();
      if(i===300)assert.ok(ls.every(l=>l.mode==='following'));
      // Rapier's speculative contacts are initially within the skin but
      // do not penetrate. Require full separation after the retreat.
      checkClear(sim,vs[0],vs[1],i>=180);
    }
    assert.ok(vs[0].body.translation().x>start[0][0]+5);
    assert.ok(vs.every(car=>physicsSnapshot(car).speed>5));
  }finally{sim.dispose();}
});

function placeStopped(v,[x,z,yaw]){
  v.body.setTranslation({x,y:-.315,z},true);
  v.body.setRotation({x:0,y:Math.sin(yaw/2),z:0,w:Math.cos(yaw/2)},true);
}
function checkClear(sim,a,b,separated,checkImpulse=true){
  for(let k=0;k<a.body.numColliders();k++)for(let l=0;l<b.body.numColliders();l++)
    sim.world.contactPair(a.body.collider(k),b.body.collider(l),m=>{
      if(separated)assert.equal(m.numSolverContacts(),0);
      for(let h=0;h<m.numContacts();h++){
        assert.ok(m.contactDist(h)>0);
        if(checkImpulse)assert.ok(m.contactImpulse(h)<.01);
      }
    });
}

for(const [label,poses,peer] of [
  ['B1D5',[[698.16895,63.26067,-1.55465],[697.24164,61.03812,-1.65918],
    [701.20386,58.11282,2.23045],[692.836,54.44963,1.06303]],'patrol'],
  ['4A95',[[696.528625,-40.017475,1.670758],[695.831299,-36.498295,-.076151],
    [-559.819275,-57.600025,-1.558610],[-560.221375,-55.501976,-1.560218]],'suv']
])test(label+': clear a stopped flank on pavement, but never drive through a blocker',()=>{
  const sim=physicalWorld('suspect'),d=makeNetworkDriver('probe');
  try{
    installNetwork(sim,network);
    const start=poses;
    const vs=[sim.vehicle,sim.add(peer),sim.add('patrol'),sim.add('suv')];
    vs.forEach((v,i)=>{
      placeStopped(v,start[i]);
      if(i)v.body.setBodyType(RAPIER.RigidBodyType.Fixed,true);
    });
    const [initial,...others]=vs.map((v,i)=>({...physicsSnapshot(v),id:String(i),model:['suspect',peer,'patrol','suv'][i]}));
    const blocked={...others[0],...drivingPoint(initial,0,6),yaw:initial.yaw,id:'blocker'};
    const local={...makeLocalDriving(),mode:'braking',elapsed:1};
    const input={network,car:initial,observation:observeDriving(network,initial,[...others,blocked],0),dt,speed:8,yawError:0,grip:1};
    assert.ok(stepLocalDriving(local,input).speed<=0);
    assert.equal(local.straightExit,undefined);
    // Already within the combined 1 cm contact skin. Tangential motion
    // can load the solver, so also run the game's actual damage sampler.
    const episodes={},actors=vs.map((v,i)=>({kind:[initial,...others][i].model,body:v.body,damage:pristineDamage()}));
    let straight=false;
    for(let i=0;i<600;i++){
      const car={...physicsSnapshot(sim.vehicle),model:'suspect'};
      const before=actors.map(a=>({...a,before:readVehicleFrame(a.body,0)}));
      driveVehicleTarget(sim.vehicle,escapeRoute(network,d,car,i*dt,1,0,others));
      straight||=!!d.local.straightExit;
      sim.world.step();
      for(const other of vs.slice(1))checkClear(sim,sim.vehicle,other,i>=360,false);
      for(const damage of sampleCollisionDamage(sim.world,before,episodes,i*dt))assert.deepEqual(damage,pristineDamage());
    }
    assert.ok(straight);
    const pos=sim.vehicle.body.translation();
    if(label==='B1D5')assert.ok(pos.x>initial.x+30);
    else assert.ok(Math.hypot(pos.x-initial.x,pos.z-initial.z)>15);
    assert.ok(physicsSnapshot(sim.vehicle).speed>10);
  }finally{sim.dispose();}
});

test('640F: complete a short front crawl beside a parked SUV, stop for a moving or crossing flank',()=>{
  const sim=physicalWorld('suspect'),b=makeBlockade(),r=scene();
  try{
    installNetwork(sim,network);
    const road={network,segments:[],code:network.code,seed:network.seed};
    const kinds=['suspect','suv','patrol','suv'];
    const drivers=kinds.map((_,i)=>makeNetworkDriver('640F'+i));
    const vs=[sim.vehicle,...kinds.slice(1).map(k=>sim.add(k))];
    const poses=[[728.72699,-51.77715,1.94417],[727.86377,-47.70523,-.26114],
      [732.96637,-53.45782,1.94430],[723.34540,-50.05971,1.73815]];
    vs.forEach((v,i)=>placeStopped(v,poses[i]));
    let result,checked=false;
    for(let i=0;i<720;i++){
      const [target,player,...guards]=vs.map((v,j)=>unit({...physicsSnapshot(v),model:kinds[j]},j));
      result=step(r,target,[player,...guards]);
      if(result)break;
      stepBlockade(b,{road,index:25,suspect:target,player,supports:guards,dt,assessment:r.control});
      driveVehicleTarget(vs[0],escapeRoute(network,drivers[0],target,i*dt,1,0,[player,...guards],'advanced'));
      driveVehicleTarget(vs[1],{speed:0,yawError:0});
      guards.forEach((guard,j)=>{
        const neighbors=[player,target,guards[1-j]];
        const touching=()=>{
          let hit=false;
          const self=vs[j+2].body,other=vs[0].body;
          for(let a=0;a<self.numColliders();a++)for(let h=0;h<other.numColliders();h++)
            sim.world.contactPair(self.collider(a),other.collider(h),m=>{if(m.numSolverContacts())hit=true;});
          return hit;
        };
        const cmd=blockadeControl(b,j,guard,target,neighbors,road,dt,1,touching);
        if(!checked&&j===1&&cmd?.speed<0){
          for(const obstacle of [{...player,speed:1},{...player,...drivingPoint(guard,2.3,-3)}]){
            const order=blockadeControl(structuredClone(b),j,guard,target,[obstacle,target,guards[0]],road,dt,1,()=>false);
            assert.equal(order.speed,0);
          }
          checked=true;
        }
        driveVehicleTarget(vs[j+2],cmd??chaseRoute(network,drivers[j+2],guard,target,i*dt,1,16+j*6,neighbors));
      });
      sim.world.step();
      checkClear(sim,vs[3],vs[1],true);
    }
    assert.ok(checked);
    assert.equal(result,'practical');
    assert.ok(r.practical.seconds>=4);
  }finally{sim.dispose();}
});

test('64BF physical parking drift permits four seconds only with both guards',async()=>{
 const {makePlayerDriving}=await import('../lib/playerDriving.ts');
 const {applyPlayerForces}=await import('../lib/playerVehicleForces.ts');
 const f=physicalWorld(),d=makePlayerDriving(),body=f.vehicle.body;
 try{
  for(let i=0;i<120;i++)f.step();
  const z=body.translation().z,closed=scene(),open=scene();
  body.setLinvel({x:0,y:0,z:-.27},true);
  d.commands.push('toggle');
  let result=null;
  for(let i=0;i<300;i++){
   applyPlayerForces(body,readVehicleFrame(body,0),d,pristineDamage(),new Set(),'patrol',1,dt);
   f.world.step();
   const frame=readVehicleFrame(body,0);
   const guard={...p,x:p.x+(frame.z-z)*Math.sin(p.yaw),z:p.z+(frame.z-z)*Math.cos(p.yaw),speed:frame.forwardSpeed};
   assert.ok(d.handbrake);
   result??=step(closed,s,[guard,u]);
   assert.equal(step(open,s,[guard]),null);
  }
  assert.equal(result,'practical');
 }finally{f.dispose();}
});
