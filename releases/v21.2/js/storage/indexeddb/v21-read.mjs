import {canonical,validateProfile} from "../../profile.mjs";
import {revisionHash,CONFIG, fault, openSnapshotTransaction, validateSnapshot} from "./v21-contract.mjs";
import {validateSupportedValue, areSupportedValuesEqual} from "../records/value-snapshot.mjs";

export const verifiedProfiles=new WeakMap();
export async function inventory() {
  const factory = globalThis.indexedDB;
  if (!factory) throw fault("ACCESS_ERROR","IndexedDB unavailable");
  if (typeof factory.databases !== "function") throw fault("PRESENCE_UNKNOWN","enumeration unavailable");
  const list = await factory.databases();
  if (!Array.isArray(list) || list.some(x => !x || typeof x.name !== "string" ||
      !Number.isSafeInteger(x.version) || x.version < 1)) throw fault("PRESENCE_UNKNOWN","invalid inventory");
  const matches = list.filter(x => x.name === CONFIG.databaseName);
  if (matches.length > 1) throw fault("PRESENCE_UNKNOWN","ambiguous inventory");
  return {factory, entry: matches[0]};
}

// A positive enumeration is required. A versionless open can still encounter
// a concurrent deletion. Never let the resulting upgrade commit.
export function observeExisting(validateDomain, invalidate, timeoutMs = 10000) {
  return new Promise(resolve => {
    let db, evidence, capturedAt, finished = false, invalid = false;
    const timer = setTimeout(() => finish("ACCESS_ERROR","timeout"), timeoutMs);
    function finish(state, reason, records, metadata) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (!records && state!=='RECOVERY_REQUIRED') db?.close();
      resolve({state, capturedAt, evidence:state==='RECOVERY_REQUIRED'||records?evidence:null, reason, records, metadata:metadata??evidence?.metadata, connection:db, close: () => db?.close()});
    }
    function failed(error) {
      finish(error?.state || "ACCESS_ERROR", error?.message || "storage request failed");
    }
    function lost() {
      db.close();
      if (invalid) return;
      invalid = true;
      if (finished) invalidate("TARGET_CHANGED");
      else finish("TARGET_CHANGED","connection lost");
    }
    function read() {
      const tx = openSnapshotTransaction(db);
      const profiles=tx.objectStore("profile").getAll();
      const states = tx.objectStore("metadata").getAll();
      const rows = tx.objectStore("visitRecords").getAll();
      const keys=tx.objectStore("visitRecords").getAllKeys();
      tx.onabort = () => failed(tx.error);
      tx.oncomplete = async () => {
        if (finished) return;
        try {
          capturedAt=new Date().toISOString();
          evidence={metadata:states.result[0],profiles:profiles.result,rawEntries:rows.result.map((value,i)=>({key:keys.result[i],value}))};
          const records = await validateSnapshot(states.result, rows.result, validateDomain);
          try {
            const [row]=profiles.result;
            validateSupportedValue(profiles.result,{allowBlob:false,allowNegativeZero:false});
            if(profiles.result.length!==1||row.key!=="self"||Object.keys(row).length!==2||
              await revisionHash(canonical(validateProfile(row.value)))!==states.result[0].profileHash)throw Error();
          }catch(e){throw fault("RECOVERY_REQUIRED",e.code==="PROFILE_PRESET"?e.message.replace(/\.$/,""):"Invalid Profile or profile digest");}
          verifiedProfiles.set(states.result[0],structuredClone(profiles.result[0].value));
          finish("READ_ONLY","verified", records, states.result[0]);
        } catch (e) {
          if(e.state==="RECOVERY_REQUIRED"){
            try{
              validateSupportedValue(evidence,{allowBlob:false,allowNegativeZero:false});
              const seen=new WeakSet();
              const encoded=JSON.stringify(evidence,(_,v)=>{
                if(v&&typeof v==="object"){
                  if(seen.has(v))throw Error("Repeated reference");
                  seen.add(v);
                }
                return v;
              });
              if(!areSupportedValuesEqual(JSON.parse(encoded),evidence)) throw Error("Lossy evidence");
            }catch{return finish("EVIDENCE_UNREADABLE","Lossless capture unavailable");}
          }
          failed(e);
        }
      };
    }
    async function inspect() {
      const {factory, entry} = await inventory();
      if (finished) return;
      if (!entry) return finish("ABSENT_CONFIRMED","no matching database");
      if (entry.version !== CONFIG.schemaVersion) return finish("INCOMPATIBLE","version");
      const request = factory.open(CONFIG.databaseName);
      let upgrade = false;
      request.onupgradeneeded = () => {
        upgrade = true;
        try { request.transaction.abort(); }
        catch { finish("REVIEW_REQUIRED","abort not confirmed"); }
      };
      request.onblocked = () => finish("BLOCKED","close other tabs");
      request.onerror = event => {
        event.preventDefault();
        if (upgrade) finish("TARGET_CHANGED","upgrade refused");
        else failed(request.error);
      };
      request.onsuccess = () => {
        db = request.result;
        if (finished || upgrade) {
          db.close();
          finish("REVIEW_REQUIRED","unexpected upgrade");
          return;
        }
        db.onversionchange = db.onclose = lost;
        try { read(); } catch (e) { failed(e); }
      };
    }
    inspect().catch(failed);
  });
}