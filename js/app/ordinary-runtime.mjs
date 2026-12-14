import {createD3UiApi} from "../visits/record-ui-api.mjs";
import {createVisitRecordService} from "../storage/records/visit-record-service.mjs";
import {createWriteCoordinator} from "../storage/records/write-coordinator.mjs";
import {createOrdinaryRepository} from "../storage/indexeddb/v21-write.mjs";
import {WRITE_LOCK,creationAvailable} from "../storage/indexeddb/v21-create.mjs";

export function ordinaryRuntime({cache,controller,validateDomain,validateCore,trainingTime,
  competitionEvents,extraRuns,refresh,enableControls,isCurrent}) {
  const status=document.getElementById("visit-data-status-message");
  const check=document.getElementById("check-write");
  const body=document.body;
  function show(stage,commitState,message,review=false) {
    body.dataset.writeStage=stage;
    body.dataset.writeOutcome=commitState;
    status.textContent=message;
    check.hidden=!review;
    enableControls();
  }
  const waiting=()=>show("WAITING_FOR_TERMINAL","UNKNOWN",
    "Still waiting for storage. Do not retry. Wait or reload to inspect current records only. Reload cannot determine this outcome.");
  const repository=createOrdinaryRepository({validateDomain,waiting});
  const coordinator=createWriteCoordinator({lockName:WRITE_LOCK});
  const methods=["add","update","deleteById","applyChanges"];
  const service=createVisitRecordService({cache,controller,repository,coordinator,validateRecords:validateCore,
    trainingTime,competitionEvents,extraRuns,allowedOperations:methods});
  const api=createD3UiApi({service,controller:cache,
    reconcile:()=>service.reconcile({verifySnapshot:repository.verifyForReview})});
  const writable=()=>isCurrent() && creationAvailable() && repository.canWrite();
  const canMutate=()=>writable() && api.canMutate();
  const markUiRenderingFailure=error=>{
    api.markUiRenderingFailure(error);
    show("VIEW_FAILED","COMMITTED","Saved and cache verified. Display failed. Do not repeat the operation. Reload or check storage.",true);
  };
  const markCommitReviewRequired=(error,state)=>{
    api.markCommitReviewRequired(error,state);
    const publishing=error.code==="COMMITTED_CACHE_PUBLISH_FAILED";
    const unknown=state==="UNKNOWN";
    show(unknown?"UNKNOWN":publishing?"PUBLICATION_FAILED":"READBACK_FAILED",state,
      (unknown?"Write outcome unknown.":publishing?"Saved, but cache publication failed.":"Committed, but independent verification failed.")+
      " Do not retry. Check storage before continuing.",true);
  };
  function submit(method,args) {
    if(!writable() || api.getOperationState().paused) return Promise.reject(Object.assign(Error("Writing unavailable."),{commitState:"NOT_COMMITTED"}));
    if(!api.getOperationState().paused && api.getOperationState().operation==="IDLE")
      show("SUBMITTED","PENDING","");
    return api[method](...args).then(result=>{
      if(result.commitState==="NOT_COMMITTED"){
        show("NO_CHANGE","NOT_COMMITTED","");
      }else if(result.cachePublished){
        show("PUBLISHED","COMMITTED","");
        if(method==="applyChanges"){
          try { refresh(); }
          catch(error) {
            markUiRenderingFailure(error);
            return {...result,uiRefresh:"failed"};
          }
          return {...result,uiRefresh:"complete"};
        }
      }
      return result;
    },error=>{
      if(error.commitState==="NOT_COMMITTED"){
        if(!api.getOperationState().paused)
          show(error.code==="TRANSACTION_ABORTED"?"ABORTED":"REJECTED","NOT_COMMITTED",
            error.code==="TRANSACTION_ABORTED"?"Transaction aborted. No changes saved.":"Not saved. "+error.message);
      } else markCommitReviewRequired(error,error.commitState||"UNKNOWN");
      throw error;
    });
  }
  check.onclick=async()=>{
    if(check.disabled || !isCurrent()) return;
    check.disabled=true;
    const outcome=body.dataset.writeOutcome;
    try {
      const result=await api.reconcile();
      try {
        refresh(true);
        show("CHECKED",outcome,result.historicalUnknownOutcomeRemains?
          "Current records verified. The earlier write outcome remains unknown. No operation was replayed.":
          "");
      }catch(error){
        api.markStorageCheckUiFailure(error);
        show("VIEW_FAILED",outcome,"Storage checked. Display failed. Reload without repeating the write.",true);
      }
    } catch(error) {
      show("CHECK_FAILED",outcome,"Check incomplete. "+error.message+" Changes remain paused.",true);
    } finally { check.disabled=false; }
  };
  api.subscribe(enableControls);
  const records=Object.freeze({
    getAll:api.getAll,getRevision:api.getRevision,getById:api.getById,createRecordId:api.createRecordId,
    getOperationState:api.getOperationState,canMutate,markUiRenderingFailure,markCommitReviewRequired,
    beginPageOperation:api.beginPageOperation,endPageOperation:api.endPageOperation,
    isPageOperationOwner:api.isPageOperationOwner,
    ...Object.fromEntries(methods.map(method=>[method,(...args)=>submit(method,args)]))
  });
  return {repository,coordinator,waiting,bind:repository.bind,records,available:()=>creationAvailable()&&repository.canWrite()};
}