import {CONFIG, revisionHash, validateAuthority} from "./v21-contract.mjs";
import {inventory, observeExisting} from "./v21-read.mjs";
import {datasetRevision} from "../records/dataset-revision.mjs";
import {areSupportedValuesEqual} from "../records/value-snapshot.mjs";
import {createUuidV4} from "../../shared/uuid-v4.mjs";

export const WRITE_LOCK = "my-track-passport:v21-identity:visit-records:write";
const equal = (a,b) => areSupportedValuesEqual(a,b,{allowBlob:false});

export function creationAvailable() {
  try {
    return typeof navigator.locks?.request === "function" && typeof crypto.subtle?.digest === "function" &&
      (typeof crypto.randomUUID === "function" || typeof crypto.getRandomValues === "function");
  } catch { return false; }
}

import {notify} from "./v21-signal.mjs";

// Keep the exclusive lock until the request reaches a terminal event. A timer
// changes the UI only. A late upgrade cannot seed after a timeout or a block.
function createOnce(factory, profile, state, records, active, pending) {
  return new Promise(resolve => {
    let started=false, complete=false, aborted=false, seeded=false, stopped=false;
    const request=factory.open(CONFIG.databaseName,CONFIG.schemaVersion);
    function wait() {
      stopped=true;
      pending(complete ? "COMMITTED" : "UNKNOWN");
    }
    const timer=setTimeout(wait,10000);
    request.onblocked=wait;
    request.onupgradeneeded=event=>{
      const tx=request.transaction;
      started=true;
      tx.onabort=()=>{aborted=true};
      tx.oncomplete=()=>{
        complete=true;
        if (seeded) notify(state);
        if (stopped) pending("COMMITTED");
      };
      try {
        const db=request.result;
        if (stopped || !active() || event.oldVersion!==0 || event.newVersion!==CONFIG.schemaVersion ||
            db.name!==CONFIG.databaseName || db.version!==CONFIG.schemaVersion) throw Error("Creation refused");
        const store=db.createObjectStore("visitRecords",{keyPath:"id"});
        for (const field of ["trackId","date"]) store.createIndex(field,field);
        const metadata=db.createObjectStore("metadata",{keyPath:"key"});
        for (const row of records) store.add(row);
        db.createObjectStore("profile",{keyPath:"key"}).add({key:"self",value:profile});
        metadata.add(state);
        seeded=true;
      } catch {
        try { tx.abort(); } catch { wait(); }
      }
    };
    request.onerror=event=>{
      event.preventDefault();
      clearTimeout(timer);
      if (!started && request.error?.name==="VersionError") return resolve("EXISTING");
      resolve(complete ? "COMMITTED_UNVERIFIED" : aborted || !started ? "NOT_COMMITTED" : "UNKNOWN");
    };
    request.onsuccess=()=>{
      clearTimeout(timer);
      request.result.close();
      if (!started) return resolve("EXISTING");
      if (!complete || aborted) return resolve("UNKNOWN");
      resolve(seeded && !stopped ? "COMMITTED" : "COMMITTED_UNVERIFIED");
    };
  });
}

export function matchesPlan(snapshot, plan) {
  return snapshot.state==="READ_ONLY" && equal(snapshot.metadata,plan.metadata) &&
    equal(snapshot.records,plan.records);
}

import {canonical,empty,validateProfile} from "../../profile.mjs";
export async function initializeMissing({profile=empty(),context, records, hash, active, validateDomain, invalidate, pending, publish, review}) {
  const ensureCurrent=()=>{
    if (!active()) throw Error("Confirmation expired. Reload to check storage.");
  };
  ensureCurrent();
  return navigator.locks.request(WRITE_LOCK,{mode:"exclusive"},async lease=>{
    if (!lease || lease.name!==WRITE_LOCK || lease.mode!=="exclusive") throw Error("Exclusive lock unavailable.");
    ensureCurrent();
    if (validateDomain(records)!==true || await revisionHash(datasetRevision(records))!==hash) {
      throw Error("The confirmed snapshot no longer matches.");
    }
    const metadata=Object.freeze({...CONFIG,key:"state",instanceId:createUuidV4(),generation:0,profileRevision:0,profileHash:await revisionHash(canonical(validateProfile(profile))),
      recordCount:records.length,order:Object.freeze(records.map(row=>row.id)),datasetHash:hash});
    validateAuthority([metadata]);
    const plan={metadata,records};
    const {factory,entry}=await inventory();
    ensureCurrent();
    const outcome=entry ? "EXISTING" : await createOnce(factory,profile,metadata,records,active,pending);
    if (outcome==="NOT_COMMITTED") throw Error("Creation was not committed. Reload to inspect storage.");
    if (outcome==="UNKNOWN" || outcome==="COMMITTED_UNVERIFIED") {
      return review(outcome==="UNKNOWN"?"UNKNOWN":"COMMITTED",plan);
    }
    const created=outcome==="COMMITTED";
    try {
      const snapshot=await observeExisting(validateDomain,invalidate);
      try { validateDomain.context(context); }
      catch(error){snapshot.close();throw error;}
      if (snapshot.state!=="READ_ONLY" || (created && !matchesPlan(snapshot,plan))) {
        snapshot.close();
        throw Error("Target changed or failed verification ("+snapshot.state+"). Reload to inspect.");
      }
      publish(snapshot,created?"COMMITTED":"EXISTING");
    } catch (error) {
      if (!created) throw error;
      review("COMMITTED",plan);
    }
  });
}