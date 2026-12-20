import test from 'node:test';
import assert from 'node:assert/strict';
import { RAPIER, physicalWorld, physicsSnapshot, stepVehiclePhysics } from './helpers/vehicle-world.mjs';
import { installNetwork } from './helpers/network-world.mjs';
import { generateNetwork } from '../lib/networkGenerator.ts';
import { routePoints } from '../lib/roadRouting.ts';
import { followNetworkRoute } from '../lib/networkDriving.ts';
import { driveVehicleTarget } from '../lib/vehicleDriver.ts';
import { SUSPECT, VEHICLES } from '../lib/gameConfig.ts';

await RAPIER.init();
const network = generateNetwork('NET1:PIT-20261213-989F');
const junction = network.nodes.find(node => node.id === 't1-1-1');

function start(vehicle, gap) {
  vehicle.body.setTranslation({ x: junction.x - 80 - gap, y: -.2, z: junction.z + 2.7 }, true);
  vehicle.body.setRotation({ x: 0, y: -Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, true);
  vehicle.body.setLinvel({ x: 16.5, y: 0, z: 0 }, true);
}

function laneMargin(car, spec, sign) {
  let margin = 8;
  for (const side of [-spec.width / 2, spec.width / 2]) {
    for (const end of [-spec.length / 2, spec.length / 2]) {
      const x = car.x - junction.x + side * Math.cos(car.yaw) + end * Math.sin(car.yaw);
      const z = car.z - junction.z - side * Math.sin(car.yaw) + end * Math.cos(car.yaw);
      if (x < -16) margin = Math.min(margin, z, 8 - z);
      if (sign * z > 16) margin = Math.min(margin, -sign * x, 8 + sign * x);
      if (x > 16 || sign * z < -16) return -Infinity;
    }
  }
  return margin;
}

// Record the solo patrol's pedals once. Replay cannot respond to the suspect.
function recordPatrol(points, sign, pace, gain, gap) {
  const world = physicalWorld('patrol');
  try {
    installNetwork(world, network);
    const car = world.vehicle, progress = { index: 0 }, inputs = [];
    start(car, gap);
    let margin = 8;
    for (let step = 0; step < 690; step++) {
      const p = physicsSnapshot(car);
      margin = Math.min(margin, laneMargin(p, VEHICLES.patrol, sign));
      const target = followNetworkRoute(p, points, progress, 1, 0, 1.5, 'advanced');
      const distance = Math.max(0, junction.x - p.x - 16);
      if (sign * (p.z - junction.z) < 24) {
        target.speed = Math.max(target.speed, Math.min(16.5, Math.sqrt(pace ** 2 + 10 * distance)));
      }
      target.yawError *= gain;
      inputs.push(driveVehicleTarget(car, target, 1));
      world.world.step();
      if (sign * (p.z - junction.z) > 53) break;
    }
    return { inputs, margin };
  } finally { world.dispose(); }
}

for (const sign of [1, -1]) {
  const points = routePoints(network, [
    { edge: 'e22', from: 't1-0-1', to: junction.id },
    { edge: sign === 1 ? 'e25' : 'e20', from: junction.id, to: sign === 1 ? 't1-1-2' : 't1-1-0' },
  ]);
  // The original 1.4 steering gain crossed the centre line on the right exit.
  for (const [pace, gain] of [[11, 1.7], [10, 1.3]]) {
    for (const gap of [10, 15, 20]) {
      test(`989F turn ${sign}, patrol ${pace} m/s, gap ${gap} m`, t => {
        const solo = recordPatrol(points.map(p => ({ ...p, wideTurn: undefined })), sign, pace, gain, gap);
        const world = physicalWorld('suspect');
        try {
          installNetwork(world, network);
          const car = world.vehicle, patrol = world.add('patrol');
          start(car, 0);
          start(patrol, gap);
          const progress = { index: 0 };
          let margin = solo.margin, deviation = 0, closest = Infinity, minimum = Infinity;
          let hit = false, finished = false;
          for (const input of solo.inputs) {
            const p = physicsSnapshot(car), q = physicsSnapshot(patrol);
            const target = followNetworkRoute(p, points, progress, 1, 0, 1.5, 'advanced');
            margin = Math.min(margin, laneMargin(p, SUSPECT, sign), laneMargin(q, VEHICLES.patrol, sign));
            deviation = Math.max(deviation, target.deviation);
            closest = Math.min(closest, Math.hypot(p.x - q.x, p.z - q.z));
            minimum = Math.min(minimum, p.speed * 3.6);
            if ([p,q].every(v => sign * (v.z - junction.z) > 50)) { finished = true; break; }
            driveVehicleTarget(car, target, 1);
            stepVehiclePhysics(patrol, input, 1);
            world.world.step();
            for (let i = 0; i < car.body.numColliders(); i++) {
              const collider = car.body.collider(i);
              world.world.contactPairsWith(collider, other => {
                if (other.parent()?.handle !== patrol.body.handle) return;
                world.world.contactPair(collider, other, m => { if (m.numSolverContacts()) hit = true; });
              });
            }
            if (hit) break;
          }
          t.diagnostic(JSON.stringify({ hit, finished, margin, closest, deviation, minimum }));
          assert.ok(!hit && finished && margin >= 0 && deviation < 4);
        } finally { world.dispose(); }
      });
    }
  }
}
