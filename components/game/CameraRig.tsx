"use client";

import {recordCamera} from '../../lib/driveTrace';
import { useFrame, useThree } from "@react-three/fiber";
import { useMemo, useRef, type MutableRefObject } from "react";
import * as THREE from "three";
import { CAMERA_SETTINGS, type CameraMode, type VehicleId } from "@/lib/gameConfig";
import { driverCameraFrame } from "@/lib/vehicleCamera";
import { computeHelicopterFrame } from "@/lib/cameraMath";
import type { CarSnapshot } from "@/types/game";

type CameraRuntime = { elapsed?:number;result?:string; driving?:object; player: CarSnapshot; suspect: CarSnapshot; supports?: CarSnapshot[] };

export function CameraRig({ runtime, mode, keys, vehicle="patrol" }: {
  runtime: MutableRefObject<CameraRuntime>;
  mode: CameraMode;
  keys: MutableRefObject<Set<string>>;
  vehicle?: VehicleId;
}) {
  const { camera } = useThree();
  const look = useMemo(() => new THREE.Vector3(), []);
  const desired = useMemo(() => new THREE.Vector3(), []);
  const helicopterCenter = useMemo(() => new THREE.Vector3(), []);
  const helicopterTarget = useMemo(() => new THREE.Vector3(), []);
  const helicopterHeight = useRef<number>(CAMERA_SETTINGS.helicopterMinHeight);
  const helicopterYaw = useRef(0);
  const previousTarget=useMemo(()=>new THREE.Vector3(),[]);
  const intermediate=useMemo(()=>new THREE.Vector3(),[]);
  const lastSimulationTime=useRef<number|undefined>(undefined);
  const previousMode = useRef<CameraMode | null>(null);

  useFrame((_, dt) => {
    const {elapsed,result}=runtime.current;
    const previousTime=lastSimulationTime.current;
    lastSimulationTime.current=elapsed;
    const car = runtime.current.player;

    const suspect = runtime.current.suspect;
    const forwardX = -Math.sin(car.yaw), forwardZ = -Math.cos(car.yaw);
    const baseY=car.pose?.y??.02;
    camera.up.set(0,1,0);
    if (mode === "driver") {
      const frame=driverCameraFrame(car,vehicle,keys.current.has("r"));
      desired.set(frame.position.x,frame.position.y,frame.position.z);
      look.set(frame.target.x,frame.target.y,frame.target.z);
      camera.up.set(frame.up.x,frame.up.y,frame.up.z);
      camera.position.copy(desired);
      camera.lookAt(look);
      previousMode.current = mode;
      return;
    } else if (mode === "auto") {
      const frame = computeHelicopterFrame(
        car,
        suspect,
        runtime.current.supports,
        CAMERA_SETTINGS.helicopterFocusDistance,
        CAMERA_SETTINGS.helicopterSupportRadius,
      );
      const height = THREE.MathUtils.clamp(18 + frame.separation * .75, CAMERA_SETTINGS.helicopterMinHeight, CAMERA_SETTINGS.helicopterMaxHeight);
      helicopterTarget.set(frame.centerX, baseY+.35, frame.centerZ);
      if (previousMode.current !== mode) {
        helicopterCenter.copy(helicopterTarget);
        helicopterHeight.current = height;
        helicopterYaw.current = car.yaw;
      } else {
        helicopterCenter.lerp(helicopterTarget, 1 - Math.exp(-dt * 2.15));
        helicopterHeight.current = THREE.MathUtils.damp(helicopterHeight.current, height, 2.2, dt);
        const yawDelta = Math.atan2(Math.sin(car.yaw - helicopterYaw.current), Math.cos(car.yaw - helicopterYaw.current));
        helicopterYaw.current += yawDelta * (1 - Math.exp(-dt * 1.15));
      }
      const stableForwardX = -Math.sin(helicopterYaw.current);
      const stableForwardZ = -Math.cos(helicopterYaw.current);
      const stableRightX = Math.cos(helicopterYaw.current);
      const stableRightZ = -Math.sin(helicopterYaw.current);
      const backDistance = helicopterHeight.current * .72;
      const sideDistance = helicopterHeight.current * .16;
      desired.set(
        helicopterCenter.x - stableForwardX * backDistance + stableRightX * sideDistance,
        helicopterCenter.y+helicopterHeight.current,
        helicopterCenter.z - stableForwardZ * backDistance + stableRightZ * sideDistance,
      );
      look.copy(helicopterCenter);
    } else {
      desired.set(car.x - forwardX * 8, baseY+3.5, car.z - forwardZ * 8);
      look.set(car.x + forwardX * 8, baseY+.65, car.z + forwardZ * 8);
    }
    // In chase view advance the filter on the same clock as the visible car.
    // Replay a catch-up frame as evenly spaced targets at the original 60 Hz.
    const steps=elapsed!==undefined&&previousTime!==undefined?Math.round((elapsed-previousTime)*60):-1;
    if(mode==='chase'&&previousMode.current==='chase'&&result==='playing'&&steps>=0&&steps<=30){
      for(let i=1;i<=steps;i++){
        intermediate.lerpVectors(previousTarget,desired,i/steps);
        camera.position.lerp(intermediate,1-Math.exp(-5/60));
      }
    }else camera.position.lerp(desired, 1 - Math.exp(-dt * (mode === "auto" ? 2.8 : 5)));
    previousTarget.copy(desired);
    camera.lookAt(look);
    previousMode.current = mode;
  });
  // Sample after all camera branches (including driver/rear early returns).
  useFrame(()=>{
    const driving=runtime.current.driving;
    const {w,x,y,z}=camera.quaternion;
    if(driving)recordCamera(driving,Math.atan2(2*(w*y+x*z),1-2*(x*x+y*y)));
  });
  return null;
}
