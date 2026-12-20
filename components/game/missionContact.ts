import {observePitStep} from '../../lib/pitObservation.ts';
import type {V2Runtime} from './v2Runtime.ts';
import type {VehicleFrame} from '../../lib/vehiclePose.ts';
import type {PhysicalContact} from '../../lib/pitContact.ts';

export function recordMissionContact(state:V2Runtime,contact:PhysicalContact|null,before:VehicleFrame,
  after:VehicleFrame,dt:number,driveable:boolean,logRuntimeEvent:(state:V2Runtime,message:string)=>void){
    const observation=observePitStep(state,state.pitCandidate,contact,before,after,dt);
    const {decision,success,ended}=observation;
    state.pitCandidate=observation.candidate;
    if(decision.countAttempt)state.attempts++;
    if(ended){
      state.contactFeedback={classification:'scrape',message:ended,at:state.elapsed};
      logRuntimeEvent(state,ended);
    }
    if(decision.changed){
      const message=state.contactEpisodes.current?.status==='expired'?'接觸觀察期限已到，未形成合適接觸':decision.assessment!.reason;
      state.contactFeedback={classification:decision.assessment!.classification,message,at:state.elapsed};
      logRuntimeEvent(state,message);
    }
    if(success){
      state.pitQualified=true;
      state.containmentElapsed=0;
      state.successfulContacts++;
      state.outcome=driveable?'stopped-mobile':'disabled';
      state.contactFeedback={classification:'effective',message:'有效 PIT：失控已確認，尚待控制嫌犯',at:state.elapsed};
      logRuntimeEvent(state,driveable?'有效 PIT：嫌犯車仍可行駛，後援開始包圍':'有效 PIT：嫌犯車已失去行動能力');
    }
    if(decision.unsafe){state.unsafeContacts++;state.outcome='unsafe-pit';}
    state.pit=state.pitCandidate?observation.progress:state.pitQualified?100:0;
}
