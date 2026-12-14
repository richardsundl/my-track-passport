import {confirmImport,invalidBackupMessage} from "./transfer-panel.mjs";
import {parseBusinessBackup,validatedRecords} from "../visits/v21-backup.mjs";
import {datasetRevision} from "../storage/records/dataset-revision.mjs";
import {revisionHash} from "../storage/indexeddb/v21-contract.mjs";
import {observeExisting} from "../storage/indexeddb/v21-read.mjs";
import {creationAvailable,initializeMissing,matchesPlan,WRITE_LOCK} from "../storage/indexeddb/v21-create.mjs";

export function bindFirstUse({validateDomain,invalidate,accept}) {
  const byId=id=>document.getElementById(id);
  const body=document.body, panel=byId("v21-first-use"), message=byId("visit-data-status-message");
  const start=byId("start-empty"), restore=byId("restore-new"), input=byId("new-backup");
  const check=byId("check-created");
  let busy=false, left=false, sequence=0, reviewPlan=null;
  function controls(enabled) {
    start.disabled=restore.disabled=input.disabled=!enabled;
  }
  function eligible() {
    return !left && body.dataset.storageState==="ABSENT_CONFIRMED" && creationAvailable();
  }
  function reset(reason) {
    sequence++;
    busy=false;
    input.value="";
    controls(eligible());
    byId("new-error").textContent=reason;
  }
  function stop(state,outcome,reason) {
    panel.hidden=true;
    controls(false);
    body.dataset.storageState=state;
    body.dataset.commitState=outcome;
    message.textContent=reason;
  }
  function review(outcome,plan) {
    reviewPlan=plan;
    stop("REVIEW_REQUIRED",outcome,(outcome==="COMMITTED"?"Database committed but not verified.":"Creation outcome unknown.")+
      " Do not repeat creation. Check current storage or reload. A new check cannot establish a previous unknown outcome.");
    check.hidden=false;
  }
  function publish(snapshot,outcome) {
    if (left) { snapshot.close(); return; }
    check.hidden=true;
    body.dataset.commitState=outcome;
    try {
      accept(snapshot);
      message.textContent=outcome==="COMMITTED"?"":
        outcome==="EXISTING"?"Another page created this database. Loaded existing records without replacing them.":
        "Current snapshot verified. This does not establish a previous unknown result.";
    } catch {
      snapshot.close();
      stop("VIEW_ERROR",outcome,"Snapshot verified. Display failed. Reload to view current records. Do not repeat creation.");
    }
  }
  check.onclick=async()=>{
    if (!reviewPlan || check.disabled) return;
    check.disabled=true;
    try {
      await navigator.locks.request(WRITE_LOCK,{mode:"exclusive"},async lock=>{
        if (!lock) throw Error("Lock unavailable");
        const snapshot=await observeExisting(validateDomain,invalidate);
        if (!matchesPlan(snapshot,reviewPlan)) {
          snapshot.close();
          throw Error("Storage differs or cannot be verified. Reload to identify the current database.");
        }
        publish(snapshot,body.dataset.commitState==="COMMITTED"?"COMMITTED":"UNKNOWN");
      });
    } catch(error) {
      message.textContent="No retry was made. "+error.message;
    } finally { check.disabled=false; }
  };
  async function prepare(file) {
    if (busy || !eligible()) return;
    busy=true;
    controls(false);
    const seq=++sequence;
    byId("new-error").textContent="";
    try {
      let records;
      if(file){
        const bytes=await file.arrayBuffer();
        if(seq!==sequence || !eligible())return;
        try{
          records=parseBusinessBackup(new TextDecoder("utf-8",{fatal:true}).decode(bytes),validateDomain).records;
        }catch{
          reset("");
          return window.alert("Import failed: "+invalidBackupMessage);
        }
      }else records=validatedRecords([],validateDomain);
      const hash=await revisionHash(datasetRevision(records));
      if (seq!==sequence || !eligible()) {busy=false;return;}
      const deadline=Date.now()+300000, monotonic=performance.now()+300000;
      const ticket=Object.freeze({seq,records,hash,deadline,monotonic,origin:location.origin});
      if(file && !confirmImport(records.length,{firstUse:true}))return reset("");
      await create(ticket);
    } catch(error) {
      reset("");
      window.alert(file?"Import failed: Could not read or verify the backup.":"Could not prepare a new database.");
    }
  }
  start.onclick=()=>prepare(null);
  restore.onclick=()=>{if (!busy && eligible()) {input.value="";input.click();}};
  input.onchange=()=>{const file=input.files[0];if(file)prepare(file);};
  async function create(ticket){
    const active=()=>!left && ticket.seq===sequence && location.origin===ticket.origin &&
      Date.now()<ticket.deadline && performance.now()<ticket.monotonic;
    if (!active()) return reset("Confirmation expired. Please confirm again.");
    stop("CREATING","PENDING","Waiting for exclusive access and verification…");
    const pending=state=>stop("WAITING_FOR_TERMINAL",state,
      "Waiting for storage. Do not retry. Wait or reload to inspect current data only. Reload cannot determine the previous result.");
    try {
      await initializeMissing({...ticket,active,validateDomain,invalidate,pending,publish,review});
    } catch(error) { stop("CREATION_REFUSED","NOT_COMMITTED",error.message+" Reload to check storage."); }
    finally {busy=false;}
  }
  window.addEventListener("pagehide",()=>{left=true;busy=false;sequence++;controls(false);});
  controls(eligible());
  if (!eligible()) byId("new-error").textContent="Creation requires Web Locks, secure randomness and SHA-256.";
  return ()=>busy;
}
