import type {VehicleFrame} from './vehiclePose.ts';
import {V2_PIT,type PhysicalContact} from './pitContact.ts';
import {observeContactEpisode,finishContactEpisode,type makeContactEpisodes} from './pitContactEpisode.ts';
import {observeDiagnostic,closeContactDiagnostic,outcomeSample,updateDiagnostic,type PitDiagnostics} from './pitDiagnostics.ts';

export interface PitCandidate {
  startYaw:number; startSpeed:number; expires:number; contactTime:number;
  side:-1|1; authorized:boolean; quality:number; episodeId:number;
}
interface Observation {
  elapsed:number;
  contactEpisodes:ReturnType<typeof makeContactEpisodes>;
  diagnostics:PitDiagnostics;
}
type Motion=Pick<VehicleFrame,'yaw'|'planarSpeed'|'lateralSpeed'|'headingValid'>;

// The first impulse of a different episode cannot finish the previous PIT.
// Its last attributable observation is the pre-impact frame of this step.
export function observePitStep(state:Observation,candidate:PitCandidate|null,contact:PhysicalContact|null,
  before:Motion,after:Motion,dt:number) {
  const {elapsed:at,contactEpisodes:segments,diagnostics}=state;
  const previous=segments.current;
  const decision=observeContactEpisode(segments,contact,at);
  const episode=segments.current;
  if(previous!==episode)closeContactDiagnostic(diagnostics,previous,at);
  let success=false,progress=0,ended='';
  function measure(c:PitCandidate,frame:Motion,time:number,interrupted=false){
    const sample=outcomeSample(c.startYaw,frame.yaw,c.startSpeed,frame.planarSpeed,
      frame.lateralSpeed,c.contactTime,c.expires-time,frame.headingValid);
    const stop=interrupted||!frame.headingValid||time>=c.expires-1e-8;
    updateDiagnostic(diagnostics,sample,time,stop,interrupted?'新接觸已開始，前次評估結束':undefined);
    progress=sample.progress;
    if(!sample.success&&!stop)return;
    if(segments.current?.diagnosticId===c.episodeId)finishContactEpisode(segments);
    success=sample.success;
    if(!success){progress=0;ended=diagnostics.latest?.message??'評估結束';}
    candidate=null;
  }
  if(candidate&&decision.started)measure(candidate,before,at-dt,true);
  if(contact&&episode){
    observeDiagnostic(diagnostics,contact,episode,at,decision.changed);
    if(decision.unsafe)candidate=null;
    if(decision.promoted){
      candidate={startYaw:before.yaw,startSpeed:before.planarSpeed,expires:at+V2_PIT.window,
        side:contact.localX>0?1:-1,authorized:contact.authorized,quality:Math.min(1,contact.normalSpeed/5),
        contactTime:0,episodeId:episode.diagnosticId};
    }
    if(candidate&&candidate.episodeId===episode.diagnosticId)candidate.contactTime+=dt;
  }
  if(candidate)measure(candidate,after,at);
  return {candidate,decision,success,progress,ended};
}
