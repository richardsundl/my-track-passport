import {notify} from "./v21-signal.mjs";
import {CONFIG, openSnapshotTransaction, validateAuthority, revisionHash} from "./v21-contract.mjs";
import {observeExisting} from "./v21-read.mjs";
import {WRITE_LOCK, matchesPlan} from "./v21-create.mjs";
import {isCoordinatedWriteLease, isServiceWriteCapability} from "../records/write-coordinator.mjs";
import {areSupportedValuesEqual, recordRevision} from "../records/value-snapshot.mjs";
import {datasetRevision} from "../records/dataset-revision.mjs";

const same = (a,b) => areSupportedValuesEqual(a,b,{allowBlob:false});
function failure(code, message, commitState="NOT_COMMITTED") {
  return Object.assign(new Error(message), {commitState,code});
}
function requireLease(lease) {
  if (!isCoordinatedWriteLease(lease) || lease.lockName!==WRITE_LOCK)
    throw failure("LOCK_REQUIRED","An active v21 write lock is required.");
}
function authorize({lease,capability}) {
  requireLease(lease);
  if (!isServiceWriteCapability(capability)) throw failure("UNAUTHORIZED","Invalid service capability.");
}

function checkTargets(command,options,operation,byId) {
  const batch=operation==="applyChanges";
  const adds=batch ? command.add??[] : operation==="add"?[command]:[];
  const updates=batch ? command.update??[] : operation==="update"?[command]:[];
  const deleted=batch ? command.deleteIds??[] : operation==="deleteById"?[command.id]:[];
  for(const row of adds) if(byId.has(row.id)) throw failure("DUPLICATE_ID","ID already exists.");
  for(const id of [...updates.map(row=>row.id),...deleted]) {
    const expected=batch ? options.expectedRevisions[id] : options.expectedRevision;
    if(!byId.has(id) || recordRevision(byId.get(id))!==expected)
      throw failure("STALE_RECORD","Target changed since confirmation.");
  }
  return {adds,updates,deleted};
}

// All checks and request scheduling in this function are synchronous.
// Precomputed hashes are bound to the exact checked preimage and candidate.
function queueDelta(tx, states, rows, intent) {
  const {before,after,operation,command,options,authorization,validateDomain}=intent;
  authorize(authorization);
  const meta=validateAuthority(states);
  validateDomain.context(intent.context);
  if(operation==="deleteById" && (options.visitId!==command.id ||
      options.expectedRecordRevision!==options.expectedRevision ||
      options.databaseInstanceId!==meta.instanceId || options.displayedDatabaseGeneration!==meta.generation))
    throw failure("STALE_DATABASE","Deletion authorization expired.");
  if(!same(meta,before.metadata) || meta.generation+1!==after.metadata.generation)
    throw failure("STALE_DATABASE","Database identity, protocol or generation changed.");
  const byId=new Map(rows.map(row=>[row.id,row]));
  const current=meta.order.map(id=>byId.get(id));
  if(rows.length!==current.length || !same(current,before.records))
    throw failure("STALE_DATASET","The stored records changed during preparation.");
  const {adds,updates,deleted}=checkTargets(command,options,operation,byId);
  const next=new Map(after.records.map(row=>[row.id,row]));
  const removed=new Set(deleted);
  const edited=new Set(updates.map(r=>r.id));
  const rebuilt=current.filter(r=>!removed.has(r.id)).map(r=>edited.has(r.id)?next.get(r.id):r)
    .concat(adds.map(r=>next.get(r.id)));
  if(!same(rebuilt,after.records) || !validateDomain(rebuilt))
    throw failure("INVALID_PLAN","Invalid ordered write plan.");
  const store=tx.objectStore("visitRecords");
  for(const id of deleted) store.delete(id);
  for(const row of updates) store.put(next.get(row.id));
  for(const row of adds) store.add(next.get(row.id));
  tx.objectStore("metadata").put(after.metadata);
}

export function transact(db,intent,waiting) {
  return new Promise((resolve,reject)=>{
    let tx;
    try {tx=openSnapshotTransaction(db,"readwrite");}
    catch(e){reject(failure("TRANSACTION_UNAVAILABLE",e.message));return;}
    let prepared=false, problem;
    const timer=setTimeout(waiting,10000);
    tx.onabort=()=>{
      clearTimeout(timer);
      reject(failure(problem?.state || problem?.code || "TRANSACTION_ABORTED",problem?.message || "Transaction aborted. Nothing was saved."));
    };
    tx.oncomplete=()=>{
      clearTimeout(timer);
      if(!prepared || problem) return reject(failure("COMMITTED_DATA_INTEGRITY_FAILURE","Unexpected transaction completion.","COMMITTED"));
      notify(intent.after.metadata,intent.operation);
      resolve({commitState:"COMMITTED",committed:true,records:intent.after.records});
    };
    function abort(error) {
      problem=error;
      try { tx.abort(); } catch { /* retain lock until terminal event */ }
    }
    try {
      const profiles=tx.objectStore("profile").getAll();
      const meta=tx.objectStore("metadata").getAll();
      const rows=tx.objectStore("visitRecords").getAll();
      const keys=intent.replace ? tx.objectStore("visitRecords").getAllKeys() : null;
      let count=0;
      const ready=()=>{
        if(++count!==(keys?4:3))return;
        try {
          if(keys){
            requireLease(intent.lease);
            intent.replace(tx,meta.result,rows.result,keys.result,profiles.result);
          } else {
            if(!same(profiles.result,intent.before.profiles))throw Error("Stale Profile");
            queueDelta(tx,meta.result,rows.result,intent);
          }
          prepared=true;
        }
        catch(error) { abort(error); }
      };
      profiles.onsuccess=meta.onsuccess=rows.onsuccess=ready;
      if(keys) keys.onsuccess=ready;
    } catch(error) { abort(error); }
  });
}

export function createOrdinaryRepository({validateDomain,waiting}) {
  let db,instanceId,generation,review;
  function bind(snapshot) {
    if(instanceId && (snapshot.metadata.instanceId!==instanceId || snapshot.metadata.generation<generation))
      throw failure("STALE_DATABASE","Different or earlier database. Reload.");
    if(db && db!==snapshot.connection) db.close();
    db=snapshot.connection;
    instanceId=snapshot.metadata.instanceId;
    generation=snapshot.metadata.generation;
  }
  async function observe() {
    const snapshot=await observeExisting(validateDomain,()=>{});
    snapshot.close();
    if(snapshot.state!=="READ_ONLY") throw failure(snapshot.state,snapshot.reason || "Authority verification failed.");
    if(snapshot.metadata.instanceId!==instanceId || snapshot.metadata.generation<generation)
      throw failure("TARGET_CHANGED","Storage replaced. Reload.");
    return {profiles:snapshot.evidence.profiles,metadata:snapshot.metadata,records:snapshot.records,state:snapshot.state};
  }
  async function readSnapshot(operation) {
    const snapshot=await observe();
    if(operation!=="Explicit reconciliation") generation=snapshot.metadata.generation;
    return snapshot;
  }
  async function prepareWrite(intent) {
    const {authorization,before,candidate}=intent;
    authorize(authorization);
    validateDomain.context(intent.context);
    const metadata=before.metadata;
    if(!db || db.name!==CONFIG.databaseName || metadata.instanceId!==instanceId ||
        metadata.generation!==generation || generation>=Number.MAX_SAFE_INTEGER)
      throw failure("STALE_DATABASE","No compatible current instance or generation.");
    if(same(before.records,candidate))return {commitState:"NOT_COMMITTED",committed:false};
    const next={...metadata,generation:generation+1,recordCount:candidate.length,
      order:candidate.map(row=>row.id),datasetHash:await revisionHash(datasetRevision(candidate))};
    validateAuthority([next]);
    const after={metadata:next,records:candidate};
    review={before,after};
    return {...intent,after,validateDomain};
  }
  async function commitOrdinary(intent) {
    let prepared;
    try { prepared=await prepareWrite(intent); }
    catch(error) { throw failure(error.code||"PREPARE_FAILED",error.message); }
    if(prepared.commitState==="NOT_COMMITTED")return prepared;
    const result=await transact(db,prepared,waiting);
    // Confirmed completion proves the generation this transaction wrote.
    generation=prepared.after.metadata.generation;
    return result;
  }
  async function verifyCommitted(){
    const snapshot=await observe();
    if(!matchesPlan(snapshot,review.after))throw failure("COMMITTED_READBACK_MISMATCH","Independent readback mismatch.","COMMITTED");
    return snapshot;
  }
  async function verifyForReview({lease}) {
    requireLease(lease);
    const snapshot=await observe();
    const comparison=review && matchesPlan(snapshot,review.after)?"Matches expected data":
      review && matchesPlan(snapshot,review.before)?"Matches previous data":"Different current data";
    const message=comparison+". Generation "+snapshot.metadata.generation+", "+snapshot.records.length+
      " records. Accept this verified snapshot? A check cannot establish the outcome of an earlier uncertain operation.";
    if(!confirm(message))throw failure("CHECK_CANCELLED","Check cancelled. Changes remain paused.");
    return {trusted:true,source:"INDEXEDDB",metadata:snapshot.metadata,datasetRevision:datasetRevision(snapshot.records)};
  }
  function acceptReview(metadata) {
    if(metadata.instanceId!==instanceId || metadata.generation<generation)
      throw failure("INVALID_REVIEW","Cannot accept a different instance or earlier generation.");
    generation=metadata.generation;
  }
  return Object.freeze({bind,identity:()=>({instanceId,generation}),disconnect:()=>{db?.close();db=null;},connection:()=>db,readSnapshot,commitOrdinary,verifyCommitted,verifyForReview,acceptReview,
    assertWriteAuthority:({authorization})=>authorize(authorization),
    canWrite:()=>!!db && generation<Number.MAX_SAFE_INTEGER});
}