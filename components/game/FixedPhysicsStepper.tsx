"use client";
import {recordFrame} from '../../lib/driveTrace';
import type {PlayerDriving} from '../../lib/playerDriving';
import {useFrame} from '@react-three/fiber';
import {useRapier} from '@react-three/rapier';
import {useRef} from 'react';

/** Step exactly once per fixed interval, checking session state between steps. */
export function FixedPhysicsStepper({running,runtime}:{running:()=>boolean;runtime?:{current:{driving:PlayerDriving;player:{yaw:number}}}}) {
  const {step}=useRapier();
  const accumulator=useRef(0);
  useFrame((_,delta)=>{
    if(!running()){accumulator.current=0;return;}
    const start=performance.now();let steps=0;
    accumulator.current+=Math.min(.5,Math.max(0,delta));
    while(accumulator.current>=1/60&&running()){
      step(1/60);steps++;accumulator.current-=1/60;
    }
    if(runtime){
      const {driving,player}=runtime.current;
      recordFrame(driving,{start,steps,frameMs:delta*1000,fixedMs:performance.now()-start,steering:driving.steering,wheel:driving.physics?.wheelSteering??0,yaw:player.yaw});
    }
    if(!running())accumulator.current=0;
  });
  return null;
}
