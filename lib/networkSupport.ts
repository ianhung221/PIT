import type {RadioCommand,PursuitRole} from '../types/game.ts';
import type {DrivingCar} from './drivingObservation.ts';
import {relativePosition} from './drivingObservation.ts';
import type {RoadNetwork} from './roadNetwork.ts';
import {locateRoad} from './roadLocation.ts';

export interface NetworkSupportState {
 available?:boolean[];refreshIn?:number;keys?:string[];preferred?:number|null;
 tracking?:number; trackingFor?:number;
 leader:number|null;candidate:number|null;commandAt:number;farFor:number;readyFor:number;
}
export const makeNetworkSupport=():NetworkSupportState=>({leader:null,candidate:null,commandAt:-1,farFor:0,readyFor:0});
export interface NetworkSupportInput {
 network:RoadNetwork;player:DrivingCar;suspect:DrivingCar;supports:DrivingCar[];
 available:boolean[];playerAvailable:boolean;command:RadioCommand|null;commandAt:number;grip:number;dt:number;
 pitPreparing?:boolean;
}
const distance=(a:DrivingCar,b:DrivingCar)=>Math.hypot(a.x-b.x,a.z-b.z);
export function stepNetworkSupport(state:NetworkSupportState,input:NetworkSupportInput){
 const {player,suspect,supports,available,playerAvailable,command,grip,dt,network}=input;
 // Convert identity back to this step's slot only at the API boundary.
 const keys=supports.map((c,i)=>c.id??String(i));
 const resolve=(i:number|null|undefined)=>{
  if(i==null)return null;
  const slot=state.keys?keys.indexOf(state.keys[i]):i;
  return available[slot]&&supports[slot]?slot:null;
 };
 const incumbent=resolve(state.preferred);
 state.leader=resolve(state.leader);
 state.tracking=resolve(state.tracking)??undefined;
 state.candidate=resolve(state.candidate);
 if(state.candidate===null)state.readyFor=0;
 const changed=keys.length!==state.keys?.length||keys.some((key,i)=>key!==state.keys?.[i]||available[i]!==state.available?.[i]);
 state.keys=keys;
 if(changed)state.available=available.slice();
 let preferred:number|null=incumbent;
 state.refreshIn=(state.refreshIn??0)-dt;
 if(changed||state.refreshIn<=0||preferred===null||state.commandAt!==input.commandAt){
  state.refreshIn=.25;
  let best=Infinity;
  const destination=locateRoad(network,suspect);
  for(let i=0;i<supports.length;i++){
   if(!available[i])continue;
   const car=supports[i],here=locateRoad(network,car);
   const same=here.edge===destination.edge&&here.from===destination.from;
   const ahead=same&&here.distance>destination.distance+8;
   const routeCost=same&&!ahead?destination.distance-here.distance:distance(car,suspect)+(here.to===destination.from?8:24);
   const score=routeCost+here.deviation+12*(1-Math.cos(car.yaw-suspect.yaw))+
     20*(1-(car.damage?.engine??1))-(i===incumbent?16:0);
   if(score<best||score===best&&preferred!==null&&keys[i]<keys[preferred]){preferred=i;best=score;}
  }
  state.preferred=preferred;
 }
 if(input.commandAt!==state.commandAt){
  state.commandAt=input.commandAt;state.readyFor=0;
  if((command==='prepare-pit'||command==='move-up')&&playerAvailable){state.leader=null;state.candidate=null;state.farFor=0;}
  if(command==='take-primary')state.candidate=state.leader??preferred;
 }
 state.farFor=distance(player,suspect)>110?state.farFor+dt:0;
 if((!playerAvailable||state.farFor>5||command==='take-primary')&&state.leader===null&&state.candidate===null)state.candidate=preferred;
 if(state.candidate!==null){
  const car=supports[state.candidate],p=locateRoad(network,player),c=locateRoad(network,car);
  const ahead=p.edge===c.edge&&p.from===c.from&&c.distance-p.distance>6;
  const reachableLead=distance(car,suspect)<75&&(ahead||(!playerAvailable||state.farFor>5)&&distance(car,suspect)+8<distance(player,suspect));
  state.readyFor=reachableLead?state.readyFor+dt:0;
  if(state.readyFor>.6){state.leader=state.candidate;state.candidate=null;}
 }
 // Preserve pursuit through an opposite-direction pass without transferring command.
 if(command||state.leader!==null||state.candidate!==null||input.pitPreparing)state.tracking=undefined;
 else {
  const alignment=Math.cos(player.yaw-suspect.yaw);
  if(state.tracking!==undefined){
   const tracker=supports[state.tracking];
   state.trackingFor=(state.trackingFor??0)-dt;
   if(!available[state.tracking]||state.trackingFor<=0||
      (alignment>.6&&relativePosition(suspect,player).forward<0&&distance(player,suspect)<distance(tracker,suspect)+5))state.tracking=undefined;
  }
  const playerAhead=relativePosition(suspect,player).forward;
  const passed=alignment>.7&&playerAhead>6&&player.speed>2;
  const opposite=alignment<-.65&&playerAhead<0;
  if((opposite||passed)&&suspect.speed>2){
   const goal=locateRoad(network,suspect);
   let nearest=110;
   for(let unit=0;unit<supports.length;unit++){
    const car=supports[unit],gap=distance(car,suspect);
    if(!available[unit]||gap>=nearest||relativePosition(car,suspect).forward<2||Math.cos(car.yaw-suspect.yaw)<.7)continue;
    const here=locateRoad(network,car);
    const sameRoad=here.edge===goal.edge&&here.from===goal.from;
    const crossing=here.to===goal.from&&gap<55&&Math.abs(relativePosition(car,suspect).side)<5;
    if(!sameRoad&&!crossing)continue;
    state.tracking=unit;state.trackingFor=5;nearest=gap;
   }
  }
 }
 const followUnit=state.leader??state.tracking??(state.farFor>5?state.candidate:null);
 const leader=followUnit===null?player:supports[followUnit];
 const slots=supports.map((car,unit)=>{
  const taking=unit===state.candidate||unit===state.leader||unit===state.tracking;
  const close=command==='move-up'&&unit===preferred;
  const headway=(command==='prepare-pit'||input.pitPreparing?1.15:close?.55:.85)/Math.sqrt(Math.max(.25,grip));
  // Stagger two cars following the player. In a convoy the lead unit
  // already carries its own following distance behind the suspect.
  const stagger=state.leader===null&&state.tracking===undefined&&unit!==preferred?18:0;
  const gap=taking?14:Math.max(close?9:14,Math.abs(leader.speed)*headway+8)+stagger;
  const role:PursuitRole=!available[unit]?'unavailable':unit===state.leader?'primary':unit===preferred?'secondary':'tertiary';
  const stalledLeader=followUnit!==null&&Math.abs(leader.speed)<.5&&suspect.speed>4&&distance(leader,suspect)>35;
  const target=taking||stalledLeader||followUnit!==null&&distance(car,leader)>80?suspect:leader;
  // Until the candidate is physically ahead it is still a supporting unit.
  const relative=relativePosition(player,car);
  const allowOvertake=unit===state.candidate&&relative.forward<8;
  return {target,gap,role,allowOvertake};
 });
 return {slots,leader:state.leader,candidate:state.candidate,preferred,playerRole:(state.leader===null?'primary':'secondary') as PursuitRole};
}
