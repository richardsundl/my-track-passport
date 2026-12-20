import {sourceId} from "../storage/indexeddb/v21-signal.mjs";
import {validateAuthority} from "../storage/indexeddb/v21-contract.mjs";

function probe(db){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(["metadata"],"readonly");
    const req=tx.objectStore("metadata").getAll();
    tx.onabort=()=>reject(tx.error);
    tx.oncomplete=()=>{try{resolve(validateAuthority(req.result));}catch(e){reject(e);}};
  });
}
export function synchronize({runtime,requireContext,revoke,cache,read,accept,state,busy,suspended,gate,lost,reset,leaving}){
  const {repository,coordinator}=runtime;
  let channel,hidden=false,started=false,level=0,running=false,timer,epoch=0;
  let retryRequired=false;
  function trusted(){
    const {state:ready,operation,published}=cache.getState();
    return !retryRequired && ready==="READY" && operation==="IDLE" && published;
  }
  function listen(){
    if(channel||hidden)return;
    try{
      channel=new BroadcastChannel("mtp-v21-identity-records");
      channel.onmessage=({data:m})=>{
        if(m?.protocol!==2||m.type!=="invalidated"||m.source&&m.source===sourceId())return;
        const id=trusted();
        if(!level&&!busy()&&id&&id.instanceId===m.instanceId&&Number.isSafeInteger(m.generation)&&
           m.generation>=0&&m.generation<=id.generation)return;
        request(2);
      };
    }catch{channel=null;}
  }
  function request(n){
    if(hidden)return;
    level=Math.max(level,retryRequired?2:n);
    drain();
  }
  async function drain(){
    if(!started||running||hidden||!level)return;
    const retryView=state()==="VIEW_ERROR"&&cache.getState().published;
    if(!retryView&&!["READY","READ_ONLY","RECOVERY_REQUIRED","ABSENT_CONFIRMED"].includes(state()))return;
    // Explicit reviews wake us on completion. Keep level intact without a polling timer.
    clearTimeout(timer);
    if(suspended())return;
    if(busy()||coordinator.getStatus().queued){
      timer=setTimeout(drain,200);return;
    }
    const n=retryView?2:level,token=epoch;
    level=0;running=true;
    if(n===2)gate(true);
    try{
      await coordinator.submitRefresh(async()=>{
        if(hidden||epoch!==token)return;
        const id=repository.identity(),db=repository.connection();
        if(n===1&&db&&!retryRequired&&trusted()){
          try{
            const m=await probe(db);
            requireContext();
            const published=trusted();
            if(!level&&published&&m.instanceId===published.instanceId&&m.generation===published.generation&&
                id.instanceId===m.instanceId&&id.generation===m.generation)return;
          }catch{}
        }
        if(hidden||token!==epoch)return;
        gate(true);
        const s=await read();
        if(hidden||token!==epoch){s.close();return;}
        if(["ACCESS_ERROR","BLOCKED"].includes(s.state)){
          s.close();throw Object.assign(Error(s.reason),{stage:s.state});
        }
        if(s.state==="ABSENT_CONFIRMED"&&state()==="ABSENT_CONFIRMED"){
          retryRequired=false;delete document.body.dataset.syncFailure;return;
        }
        if(!["READ_ONLY","RECOVERY_REQUIRED"].includes(s.state)){
          s.close();lost(s.state==="ABSENT_CONFIRMED"?"TARGET_CHANGED":s.state);return;
        }
        if(id.instanceId&&(s.metadata.instanceId!==id.instanceId||s.metadata.generation<id.generation)){
          s.close();lost("TARGET_CHANGED");return;
        }
        if(s.state==="RECOVERY_REQUIRED"){reset();revoke();}
        try{
          if(s.metadata.generation!==id.generation||s.state==="READ_ONLY"&&state()==="RECOVERY_REQUIRED")reset();
          accept(s);
          retryRequired=false;
          delete document.body.dataset.syncFailure;
        }
        finally{if(repository.connection()!==s.connection)s.close();}
      });
    }catch(error){
      if(!hidden&&token===epoch){
        // Keep the gate closed until a new focus, notification or real interval verifies everything.
        retryRequired=true;
        revoke();reset();
        document.body.dataset.syncFailure=error.stage||"REVALIDATE";
        document.getElementById("visit-data-status-message").textContent=
          "Refresh incomplete. Refocus this page to check again. Do not repeat changes.";
      }
    }
    finally{
      running=false;
      if(!hidden&&token===epoch)gate(retryRequired||level===2);
      drain();
    }
  }
  listen();
  window.addEventListener("pagehide",()=>{
    hidden=true;epoch++;level=0;
    channel?.close();channel=null;
    reset();gate(true);repository.disconnect();leaving();
  });
  window.addEventListener("pageshow",e=>{
    if(!e.persisted)return;
    hidden=false;listen();
    // A pending write review must survive restoration. Only explicit verification resumes sync.
    if(runtime.records.getOperationState().paused){gate(false);request(2);return;}
    if(state()==="ABSENT_CONFIRMED"||busy()){location.reload();return;}
    request(2);
  });
  window.addEventListener("focus",()=>{if(started)request(2);});
  document.addEventListener("visibilitychange",()=>{if(started&&!document.hidden)request(2);});
  setInterval(()=>{
    // A restored page may have released its connection before a transient read failure.
    if(!hidden&&!document.hidden&&(repository.connection()||retryRequired))request(1);
  },30000);
  return (n=0)=>{started=true;listen();if(n)request(n);else drain();};
}