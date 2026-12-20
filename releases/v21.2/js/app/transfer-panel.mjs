import {canonical} from "../profile.mjs";
import {encodeVerifiedBackup} from "../visits/v21-backup.mjs";
import {parseBusinessBackup} from "../visits/v21-backup.mjs";
import {CONFIG,validateAuthority,revisionHash} from "../storage/indexeddb/v21-contract.mjs";
import {transact} from "../storage/indexeddb/v21-write.mjs";
import {matchesPlan,creationAvailable} from "../storage/indexeddb/v21-create.mjs";
import {datasetRevision} from "../storage/records/dataset-revision.mjs";
import {validateSupportedValue} from "../storage/records/value-snapshot.mjs";

export const invalidBackupMessage="Cannot import this backup. Use an intact My Track Passport v21 revision 3 backup. Older formats require offline conversion.";
export function confirmImport(count,{firstUse=false}={}){
  const summary=`This backup contains ${count} visit record${count===1?"":"s"}.\n\n`;
  if(firstUse)return window.confirm(summary+"Import these records to get started?");
  const warning=count?"Importing will replace your Profile and ALL your current visit records.":
    "Importing this empty backup will replace your Profile and delete ALL your current visit records.";
  return window.confirm(summary+warning+"\n\nHave you exported your current data and do you want to continue?");
}

const by=id=>document.getElementById(id);
const requireOk=(condition,message="Target changed. Preview again.")=>{if(!condition)throw Error(message);};
function encode(data, indent) {
  validateSupportedValue(data,{allowBlob:false});
  const seen=new WeakSet();
  return JSON.stringify(data,(_,value)=>{
    if(value && typeof value==="object"){
      requireOk(!seen.has(value),"Shared references cannot be captured.");
      seen.add(value);
    }
    return value;
  }, indent);
}
function download(text,name) {
  const link=document.createElement("a");
  requireOk("download" in link && typeof URL.createObjectURL==="function","Download unavailable.");
  link.href=URL.createObjectURL(new Blob([text],{type:"application/json"}));
  link.download=name+".json";
  document.body.append(link);
  try {link.click();}
  finally {link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),60000);}
}
export function transferPanel({revalidate,runtime,controller,cache,validateDomain,read,publish,refresh,
    state,occupied,gate,controls,active}) {
  const {repository,coordinator}=runtime;
  const dialog=by("replace-dialog"),saved=by("diagnostic-saved"),file=by("backup-file");
  const vault=new WeakMap();
  let key,seq=0,diagnosis,busy=false,review=null;
  const recovery=()=>state()==="RECOVERY_REQUIRED";
  const ready=()=>["READY","READ_ONLY"].includes(state());
  const say=(stage,text)=>{
    document.body.dataset.transferStage=stage;
    by("transfer-message").textContent=text;
  };
  function update(){
    const idle=!busy&&!review&&!occupied()&&active()&&!coordinator.getStatus().paused;
    const canDiagnose=recovery()&&creationAvailable()&&repository.canWrite();
    by("recovery-tools").hidden=!canDiagnose;
    by("diagnose").disabled=!canDiagnose||!idle;
    saved.disabled=!idle||!diagnosis;
    by("recover-file").disabled=!canDiagnose||!idle||!diagnosis||!saved.checked;
    const downloadable=typeof Blob==="function"&&typeof URL.createObjectURL==="function"&&"download" in document.createElement("a");
    by("diagnose").disabled||=!downloadable;
    by("export-backup-button").disabled=!idle||!ready()||!downloadable;
    by("import-backup-button").disabled=!idle||state()!=="READY";
    file.disabled=by("import-backup-button").disabled&&by("recover-file").disabled;
    by("review-transfer").hidden=!review;
    by("review-transfer").disabled=busy||!active();
  }
  function reset(){
    seq++;
    if(key)vault.delete(key);
    key=diagnosis=null;saved.checked=false;
    if(dialog.open){dialog.close("cancel");say("CANCELLED","Target or selection changed. Preview again.");}
    update();
  }
  function block(value){
    busy=value;
    gate(value||!!review);
    controls();
  }
  function suspendIfUnavailable(error){
    if(error?.state!=="ACCESS_ERROR" && error?.code!=="ACCESS_ERROR")return;
    if(cache.getState().state==="READY")controller.setOperationState("CACHE_INVALIDATED");
    revalidate();
  }
  function target(snapshot,mode){
    const id=repository.identity();
    if(snapshot.state!==(mode?"RECOVERY_REQUIRED":"READ_ONLY") ||
       snapshot.metadata?.instanceId!==id.instanceId || snapshot.metadata?.generation<id.generation){
      if(cache.getState().state==="READY")controller.setOperationState("CACHE_INVALIDATED");
      revalidate();
      throw Error("Storage authority changed. Verify again.");
    }
    requireOk(active()&&snapshot.state===(mode?"RECOVERY_REQUIRED":"READ_ONLY")&&
      snapshot.metadata.instanceId===id.instanceId&&snapshot.metadata.generation>=id.generation);
    return encode(snapshot.evidence);
  }
  async function capture(mode){
    const snapshot=await read();
    try {return {snapshot,raw:target(snapshot,mode)};}
    finally {snapshot.close();}
  }
  async function exportFile(mode){
    if(busy||review||occupied())return;
    reset();block(true);
    const epoch=seq;
    try{
      await coordinator.submitRefresh(async lease=>{
        requireOk(!mode||lease,"Recovery requires Web Locks.");
        const {snapshot:s,raw}=await capture(mode);
        const time=s.capturedAt;
        const text=mode?encode({app:CONFIG.app,kind:"DIAGNOSTIC_ONLY",diagnosticFormatVersion:1,
          trusted:false,capturedAt:time,origin:location.origin,databaseName:CONFIG.databaseName,
          schemaVersion:CONFIG.schemaVersion,...s.evidence,failureCodes:[s.state,s.reason]}):
        await encodeVerifiedBackup(s.records,time,validateDomain,s.evidence.profiles[0].value);
        const hash=await revisionHash(text);
        requireOk(epoch===seq&&active());
        download(text,mode?"MTP-diagnostic-only":`MTP-backup-${time.slice(0,16).replace("T","-").replace(":","-")}`);
        if(mode)diagnosis={raw,hash,time};
        say("DOWNLOAD", mode
          ? "Sensitive diagnostic · "+time+". Download requested. Verify the saved file yourself. SHA-256 "+hash
          : lease ? "" : "Read-only snapshot · "+time);
      });
    }catch(e){suspendIfUnavailable(e);say("REFUSED",e.message);}
    finally{block(false);}
  }
  by("export-backup-button").onclick=()=>exportFile(false);
  by("diagnose").onclick=()=>exportFile(true);
  saved.onchange=()=>{if(!saved.checked)reset();update();};
  let selection;
  function choose(mode){
    if(mode?by("recover-file").disabled:by("import-backup-button").disabled)return;
    selection={mode,seq:++seq,diagnosis};
    file.value="";file.click();
  }
  by("import-backup-button").onclick=()=>choose(false);
  by("recover-file").onclick=()=>choose(true);
  function importFailed(stage,message){
    say(stage,"");
    window.alert("Import failed: "+message);
  }
  file.onchange=async()=>{
    const selected=selection;
    selection=null;
    if(!selected&&key){reset();say("REFUSED","File changed. Preview again.");return;}
    if(!selected||selected.seq!==seq||busy||review||!file.files[0])return;
    block(true);
    try{
      const {mode}=selected;
      const context=validateDomain.context();
      const bytes=await file.files[0].arrayBuffer();
      let backup;
      try{
        backup=await parseBusinessBackup(new TextDecoder("utf-8",{fatal:true}).decode(bytes),validateDomain);
      }catch(e){
        if(mode||e.state==="ACCESS_ERROR")throw e;
        reset();
        return importFailed("REFUSED",e.code==="PROFILE_PRESET"||e.code==="TOKEN_UNAVAILABLE"||e.state==="ACCESS_ERROR"?e.message:invalidBackupMessage);
      }
      const {records,exportedAt}=backup;
      const hash=await revisionHash(datasetRevision(records));
      const {snapshot:s,raw}=await coordinator.submitRefresh(()=>capture(mode));
      validateDomain.context(context);
      requireOk(selected.seq===seq&&active()&&recovery()===mode);
      requireOk(!mode||(saved.checked&&selected.diagnosis?.raw===raw),"Diagnostic changed. Capture it again.");
      const meta=s.metadata;
      const after={profile:backup.profile,records,metadata:{...CONFIG,key:"state",instanceId:meta.instanceId,
        profileRevision:meta.profileRevision+1,profileHash:await revisionHash(canonical(backup.profile)),
        generation:meta.generation+1,recordCount:records.length,order:records.map(r=>r.id),datasetHash:hash}};
      validateAuthority([after.metadata]);
      key={};
      vault.set(key,{...selected,context,origin:location.origin,raw,after,before:s,
        revision:mode?null:datasetRevision(s.records),deadline:Date.now()+300000,until:performance.now()+300000});
      if(!mode){
        say("PREVIEW","");
        return await finishReplacement(confirmImport(records.length));
      }
      by("replace-preview").textContent=[
        "Recovery · saved diagnostic SHA-256 "+diagnosis.hash,
        location.origin+" · "+CONFIG.databaseName,meta.instanceId+" · generation "+meta.generation,
        "Current records: "+s.evidence.rawEntries.length+" · candidate: "+records.length,
        records.length?"Replace ALL records. No merge.":"EMPTY backup: remove ALL existing records.",
        exportedAt+" · SHA-256 "+hash,"Confirm within five minutes."].join("\n");
      dialog.returnValue="";dialog.showModal();
      say("PREVIEW","Review the replacement.");
    }catch(e){
      reset();
      suspendIfUnavailable(e);
      if(selected.mode||e.state==="ACCESS_ERROR")say("REFUSED",e.message);
      else importFailed("REFUSED","Could not read the file or verify your current records.");
    }
    finally{block(false);}
  };
  function valid(t){
    validateDomain.context(t.context);
    requireOk(active()&&t.seq===seq&&location.origin===t.origin&&t.mode===recovery()&&
      (!t.mode?state()==="READY":t.diagnosis===diagnosis&&saved.checked)&&
      Date.now()<t.deadline&&performance.now()<t.until,"Confirmation expired. Preview again.");
  }
  function queue(t,tx,states,rows,keys,profiles){
    const metadata=validateAuthority(states);
    const rawEntries=rows.map((value,i)=>({key:keys[i],value}));
    requireOk(keys.length===rows.length&&encode({metadata,profiles,rawEntries})===t.raw);
    if(!t.mode){
      const map=new Map(rows.map(r=>[r.id,r]));
      requireOk(datasetRevision(metadata.order.map(id=>map.get(id)))===t.revision);
    }
    requireOk(validateDomain(t.after.records)===true);
    valid(t);
    const store=tx.objectStore("visitRecords");
    tx.objectStore("profile").clear();
    tx.objectStore("profile").add({key:"self",value:t.after.profile});
    store.clear();
    for(const row of t.after.records)store.add(row);
    tx.objectStore("metadata").put(t.after.metadata);
  }
  function apply(s){
    review.stage="PUBLICATION_FAILED";
    try { publish(s); }
    catch(e){s.close();throw e;}
    review.stage="VIEW_FAILED";
    refresh();
  }
  async function commit(t,lease){
    valid(t);
    const s=await read();
    try{
      requireOk(target(s,t.mode)===t.raw);
      requireOk(await revisionHash(datasetRevision(t.after.records))===t.after.metadata.datasetHash);
      valid(t);
      const intent={lease,operation:t.mode?"recovery":"import",after:t.after,
        replace:(...args)=>queue(t,...args)};
      review={t,outcome:"UNKNOWN",stage:"UNKNOWN"};
      try {await transact(s.connection,intent,()=>say("WAITING_FOR_TERMINAL",
        "Waiting for storage. Do not retry. Reload can only check current data."));}
      catch(e){
        if(e.commitState==="NOT_COMMITTED")review=null;
        else if(e.commitState==="COMMITTED")review.outcome="COMMITTED";
        throw e;
      }
      review.outcome="COMMITTED";review.stage="READBACK_FAILED";
    }finally{s.close();}
    repository.disconnect();
    const verified=await read();
    if(!active()||seq!==t.seq||!matchesPlan(verified,t.after)){verified.close();throw Error("Readback mismatch.");}
    try { validateDomain.context(t.context); }
    catch(error){verified.close();throw error;}
    apply(verified);
    review=null;
  }
  dialog.onclose=()=>finishReplacement(dialog.returnValue==="replace");
  async function finishReplacement(confirmed){
    const t=key&&vault.get(key);
    if(!t)return;
    vault.delete(key);key=null;
    if(!confirmed){reset();say("CANCELLED",t.mode?"No records replaced.":"");return;}
    block(true);
    say("PENDING","");
    try{
      valid(t);
      await coordinator.submitWrite({fingerprint:t.after.metadata.datasetHash,execute:lease=>commit(t,lease)});
      document.body.dataset.transferOutcome="COMMITTED";
      say("PUBLISHED","");
    }catch(e){
      document.body.dataset.transferOutcome=review?.outcome||"NOT_COMMITTED";
      if(review){
        if(review.stage!=="VIEW_FAILED")controller.setOperationState(review.outcome==="UNKNOWN"?"COMMIT_UNKNOWN":"CACHE_STALE");
        say(review.stage,review.outcome+" · "+review.stage+". Do not repeat. Check current records.");
      }else{
        if(e.code==="INCOMPATIBLE" || e.code==="ACCESS_ERROR" || e.state==="ACCESS_ERROR"){
          controller.setOperationState("CACHE_INVALIDATED");
          revalidate();
        }
        const stage=e.code==="TRANSACTION_ABORTED"?"ABORTED":"REFUSED";
        if(t.mode)say(stage,"Not saved. "+e.message+" Preview again.");
        else importFailed(stage,"No records were replaced. Check your current records and select the backup again.");
      }
    }finally{reset();block(false);}
  }
  by("review-transfer").onclick=async()=>{
    if(!review||busy||!active())return;
    block(true);
    try{
      await coordinator.submitRefresh(async lease=>{
        requireOk(lease);
        const {snapshot:s,raw}=await capture(false);
        const t=review.t;
        requireOk(s.metadata.instanceId===t.after.metadata.instanceId&&
          (review.outcome!=="COMMITTED"||s.metadata.generation>=t.after.metadata.generation));
        const match=matchesPlan(s,t.after)?"Matches expected":raw===t.raw?"Matches previous":"Different verified data";
        requireOk(confirm(match+" · generation "+s.metadata.generation+", "+s.records.length+
          " records. Accept current data? This cannot prove a past outcome."),"Cancelled.");
        const next=await read();
        try{requireOk(target(next,false)===raw);apply(next);}
        catch(e){if(repository.connection()!==next.connection)next.close();throw e;}
        review=null;
      });
      say("CHECKED","Current records verified. No replay. An unknown outcome remains unknown.");
    }catch(e){say("CHECK_FAILED",e.message+" Still paused. Reload to re-identify storage.");}
    finally{block(false);}
  };
  return {update,reset,blocked:()=>busy||!!review};
}
