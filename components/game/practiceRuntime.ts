import {makeSuspectRecovery} from '../../lib/suspectRecovery.ts';
import { makePlayerDriving } from '../../lib/playerDriving.ts';
import { pristineDamage } from '../../lib/vehicleDamage.ts';
import { makeDiagnostics } from '../../lib/pitDiagnostics.ts';
import { PRACTICE, practiceSpeed, type PracticeConfig } from '../../lib/practiceConfig.ts';
import { makeSuspectDecision } from '../../lib/suspectDriving.ts';
import { createSeededRandom } from '../../lib/seededRandom.ts';
import { makeDamageEpisodes } from '../../lib/vehicleCollisionDamage.ts';
import type { CarSnapshot } from '../../types/game.ts';
import { makeContactEpisodes } from '../../lib/pitContactEpisode.ts';
export type PracticePhase='ready'|'playing'|'paused'|'qualified'|'outside';
import type {PitCandidate as PracticeCandidate} from '../../lib/pitObservation.ts';
export function makePracticeRuntime(config:PracticeConfig) {
  const car=(x:number,z:number):CarSnapshot=>({x,z,yaw:0,speed:practiceSpeed(config),lateralSpeed:0});
  return {recovery:makeSuspectRecovery(),decision:makeSuspectDecision(config.behaviorSeed ?? 'PIT-TRAINING'),damageEpisodes:makeDamageEpisodes(),mode:'practice' as const,phase:'ready' as PracticePhase,elapsed:0,contactEpisodes:makeContactEpisodes(),
    course:{yaw:0,nextTurn:5,returning:false,random:createSeededRandom(config.behaviorSeed??'PIT-TRAINING')},
    player:car(PRACTICE.playerX,PRACTICE.playerZ),suspect:car(0,0),
    driving:makePlayerDriving(),playerDamage:pristineDamage(),suspectDamage:pristineDamage(),
    candidate:null as PracticeCandidate|null,successPresented:false,
    diagnostics:makeDiagnostics('practice',`${config.weather ?? 'clear'}／白天／${config.vehicle}／${config.speedKph ?? 50} km/h／${config.difficulty ?? 'normal'}`)};
}
export type PracticeRuntime=ReturnType<typeof makePracticeRuntime>;
