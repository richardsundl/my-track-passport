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
export function synchronize({runtime,read,accept,state,busy,gate,lost,reset,leaving}){
  const {repository,coordinator}=runtime;
  let channel,hidden=false,started=false,level=0,running=false,timer,epoch=0;
  const seen=new Set();
  function listen(){
    if(channel||hidden)return;
    try{
      channel=new BroadcastChannel("mtp-v21-records");
      channel.onmessage=({data:m})=>{
        if(m?.protocol!==2||m.type!=="invalidated"||m.source&&m.source===sourceId()||seen.has(m.eventId))return;
        if(m.eventId){seen.add(m.eventId);if(seen.size>128)seen.delete(seen.values().next().value);}
        const id=repository.identity();
        if(id.instanceId===m.instanceId&&Number.isSafeInteger(m.generation)&&m.generation<=id.generation&&
           state()!=="RECOVERY_REQUIRED")return;
        request(2);
      };
    }catch{channel=null;}
  }
  function request(n){
    if(hidden)return;
    level=Math.max(level,n);
    drain();
  }
  async function drain(){
    if(!started||running||hidden||!level)return;
    if(!["READY","READ_ONLY","RECOVERY_REQUIRED","ABSENT_CONFIRMED"].includes(state()))return;
    if(busy()||coordinator.getStatus().queued){
      clearTimeout(timer);timer=setTimeout(drain,200);return;
    }
    const n=level,token=epoch;
    level=0;running=true;
    if(n===2)gate(true);
    try{
      await coordinator.submitRefresh(async()=>{
        if(hidden||epoch!==token)return;
        const id=repository.identity(),db=repository.connection();
        if(n===1&&db){
          try{
            const m=await probe(db);
            if(m.instanceId===id.instanceId&&m.generation===id.generation)return;
          }catch{}
          gate(true);
        }
        const s=await read();
        if(hidden||token!==epoch){s.close();return;}
        if(s.state==="ABSENT_CONFIRMED"&&state()==="ABSENT_CONFIRMED")return;
        if(!["READ_ONLY","RECOVERY_REQUIRED"].includes(s.state)||
          id.instanceId&&(s.metadata.instanceId!==id.instanceId||s.metadata.generation<id.generation)){
          s.close();lost("TARGET_CHANGED");return;
        }
        if(s.state==="RECOVERY_REQUIRED"&&state()!=="RECOVERY_REQUIRED"&&id.instanceId){
          s.close();lost("TARGET_CHANGED");return;
        }
        if(s.metadata.generation!==id.generation||s.state==="READ_ONLY"&&state()==="RECOVERY_REQUIRED")reset();
        try{accept(s);}catch(e){s.close();throw e;}
      });
    }catch{if(!hidden&&token===epoch)lost("TARGET_CHANGED");}
    finally{
      running=false;
      if(!hidden)gate(false);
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
    if(state()==="ABSENT_CONFIRMED"||busy()){location.reload();return;}
    request(2);
  });
  window.addEventListener("focus",()=>{if(started)request(2);});
  document.addEventListener("visibilitychange",()=>{if(started&&!document.hidden)request(2);});
  setInterval(()=>{if(!document.hidden&&repository.connection())request(1);},30000);
  return ()=>{started=true;listen();drain();};
}