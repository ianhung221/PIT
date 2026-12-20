import type {RigidBody} from '@dimforge/rapier3d-compat';
import type {VehicleDamage} from '../types/game.ts';
import type {PhysicsVehicleKind} from './vehiclePhysicsConfig.ts';
import type {VehicleFrame} from './vehiclePose.ts';

export interface UnitBinding {
  id:string;
  kind:PhysicsVehicleKind;
  body:RigidBody|null;
  damage:VehicleDamage;
  commit:(damage:VehicleDamage)=>void;
}

// Membership is captured once, before any controller writes. The same identities
// own contact history even when an earlier member is unavailable.
export function captureRoster(units:UnitBinding[], observe:(body:RigidBody)=>VehicleFrame) {
  const ids=new Set<string>();
  const handles=new Set<number>();
  return units.flatMap(unit=>{
    const body=unit.body;
    if(!body)return [];
    if(ids.has(unit.id)||handles.has(body.handle))throw Error('Duplicate physics participant');
    ids.add(unit.id);
    handles.add(body.handle);
    return [{...unit,body,before:observe(body)}];
  });
}
