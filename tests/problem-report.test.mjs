import test from 'node:test';
import assert from 'node:assert/strict';
import {createProblemReport,recordSupportControl} from '../components/game/problemReport.ts';

test('support trace retains stop reasons, target changes and minimum centre distance',()=>{
 const control={at:0,source:'route',target:'player',speed:5,reason:'following'};
 const runtime={supportHistory:[[],[]],supportControl:[control,null]};
 const tick=d=>{control.at++;recordSupportControl(runtime,0,d);};
 tick(12);tick(6);tick(9);
 control.target='suspect';tick(10);
 control.speed=0;control.reason='wait';tick(11);
 control.reason='hold';tick(12);
 const history=runtime.supportHistory[0];
 assert.equal(history.length,4);
 assert.equal(history[0].minCenterDistance,6);
 assert.equal(history[0].until,3);
 assert.equal(history[0].target,'player');
 assert.equal(history[2].reason,'wait');
 for(let i=0;i<20;i++){control.speed=i%2;tick(10);}
 assert.equal(history.length,16);
});

test('report captures readable values without serializing internal path searches',()=>{
 const runtime={
  road:{code:'NET1:TEST',network:{unwanted:'large map'}},elapsed:12.5,
  player:{x:1},playerDamage:{engine:.7},driving:{cruise:true},
  suspect:{x:2},suspectDamage:{engine:1},supports:[{x:3},{x:4}],supportDamage:[{},{}],
  supportControl:[{at:12.5,source:'封鎖控制',speed:0,reason:'未知'},null],
  networkDrivers:[{blocked:true,local:{mode:'blocked',reason:'等待通道'}},...Array.from({length:2},()=>({blocked:false,local:{mode:'waiting',reason:''}}))],
  blockade:{phase:'approaching',frontUnit:1,stages:[0,0],settled:[0,0],blockedFor:[0,0],available:[true,true],playerCovered:[false,false],search:()=>{}},
  eventLog:['[12.0s] 等待','[8.0s] 開始'],control:{status:'uncertain'},pitQualified:false,
  heldFor:0,disabledFor:.25,result:'playing',outcome:'playing',
 };
 const config={weather:'rain'};
 const raw=createProblemReport(runtime,config,'版本 abc1234');
 const report=JSON.parse(raw);
 assert.equal(report.version,'版本 abc1234');
 assert.equal(report.settings.weather,'rain');
 assert.deepEqual(report.resolution,{version:2,heldFor:0,disabledFor:.25,result:'playing',outcome:'playing'});
 assert.equal(report.vehicles.player.driving.cruise,true);
 assert.equal(report.vehicles.suspect.driver.localReason,'等待通道');
 assert.equal(report.vehicles.supports[0].driver.localMode,'waiting');
 assert.equal(report.vehicles.supports[0].control.source,'封鎖控制');
 assert.equal(report.vehicles.supports[1].control,null);
 assert.deepEqual(report.events,runtime.eventLog);
 assert.equal(raw.includes('large map'),false);
 runtime.player.x=99;
 assert.equal(report.vehicles.player.state.x,1);
});
