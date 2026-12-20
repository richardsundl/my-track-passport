import {canonical,validateProfile} from "../profile.mjs";
import {revisionHash,validateAuthority} from "../storage/indexeddb/v21-contract.mjs";
import {transact} from "../storage/indexeddb/v21-write.mjs";
import {matchesPlan} from "../storage/indexeddb/v21-create.mjs";
import {areSupportedValuesEqual as same} from "../storage/records/value-snapshot.mjs";

export function sameProfile(a,b){
  return a.instanceId===b.instanceId&&a.profileRevision===b.profileRevision&&a.profileHash===b.profileHash;
}

export async function saveProfile(context,base,value,guard=()=>true){
  const {runtime,read,accept,ready,gate}=context;
  if(!ready())throw Error("Storage busy or read-only. Check again before saving.");
  const profile=structuredClone(validateProfile(value));
  let uncertain=false;
  gate(true);
  try{
    const fingerprint=await revisionHash(canonical(profile));
    await runtime.coordinator.submitWrite({fingerprint,execute:async lease=>{
      const fresh=await read();
      let after;
      try{
        const m=fresh.metadata;
        if(fresh.state!=="READ_ONLY"||!sameProfile(m,base)||m.generation<base.generation||
          m.generation<runtime.repository.identity().generation||!guard())throw Error("Profile changed. Cancel and reopen to review.");
        const metadata={...m,profileHash:fingerprint,profileRevision:m.profileRevision+1,generation:m.generation+1};
        validateAuthority([metadata]);
        after={records:fresh.records,metadata};
        uncertain=true;
        await transact(fresh.connection,{lease,operation:"profile",after,
          replace(tx,states,rows,keys,profiles){
            const rawEntries=rows.map((value,i)=>({key:keys[i],value}));
            if(!guard()||!same({metadata:validateAuthority(states),profiles,rawEntries},fresh.evidence,{allowBlob:false}))
              throw Error("Snapshot changed");
            tx.objectStore("profile").put({key:"self",value:profile});
            tx.objectStore("metadata").put(metadata);
          }},runtime.waiting);
      }finally{fresh.close();}
      const verified=await read();
      if(!matchesPlan(verified,after)){verified.close();throw Error("Readback failed");}
      accept(verified);
      uncertain=false;
    }});
  }catch(e){
    if(uncertain&&e.commitState!=="NOT_COMMITTED"){
      throw Object.assign(Error("Save outcome needs review. Reload to check your profile. Do not repeat this save."),{review:true});
    }
    throw e;
  }finally{gate(false);}
}
