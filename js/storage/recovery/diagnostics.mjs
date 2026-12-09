import { cloneSupportedValue, areSupportedValuesEqual } from "../records/value-snapshot.mjs";
import { datasetRevision } from "../records/dataset-revision.mjs";
import { createIndexedDBV2Connector, METADATA_KEY, METADATA_STORE } from "../indexeddb/schema-v2-connector.mjs";
import { VISIT_RECORDS_STORE } from "../indexeddb/legacy-schema-connector.js";
import { inspectStorageEvidence } from "../authority/evidence-inspector.mjs";

async function sha256(value, cryptoObject) {
  if (!cryptoObject?.subtle || typeof TextEncoder !== "function") return Object.freeze({ state: "UNAVAILABLE", value: null });
  try {
    const digest = await cryptoObject.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
    return Object.freeze({ state: "AVAILABLE", value: [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("") });
  } catch (error) { return Object.freeze({ state: "UNAVAILABLE", value: null, reason: error?.name || "HASH_FAILED" }); }
}
function readLocal(storage) {
  try {
    const raw = storage.getItem("visitRecords");
    if (raw === null) return { state: "MISSING_KEY", keyPresent: false, rawString: null, records: null };
    const records = JSON.parse(raw);
    if (!Array.isArray(records)) return { state: "INVALID_ROOT", keyPresent: true, rawString: raw, records: null };
    try { return { state: "PARSED_PREVIEW", keyPresent: true, rawString: raw, records: cloneSupportedValue(records, { allowBlob: false, allowNegativeZero: true }) }; }
    catch (error) { return { state: "UNSUPPORTED_DATA", keyPresent: true, rawString: raw, records: null, errorName: error?.name || "Error" }; }
  } catch (error) { return { state: "UNREADABLE_OR_MALFORMED", keyPresent: true, rawString: null, records: null, errorName: error?.name || "Error" }; }
}
function readIdb(db) {
  return new Promise((resolve, reject) => {
    let tx, rows, metadata, failure = null;
    try { tx = db.transaction([VISIT_RECORDS_STORE, METADATA_STORE], "readonly"); }
    catch (error) { reject(error); return; }
    tx.oncomplete = () => failure ? reject(failure) : resolve({ rows, metadata });
    tx.onabort = () => reject(failure || tx.error || new Error("Diagnostic read aborted."));
    tx.onerror = () => {};
    try {
      const rr = tx.objectStore(VISIT_RECORDS_STORE).getAll(), mr = tx.objectStore(METADATA_STORE).get(METADATA_KEY);
      rr.onsuccess = () => { rows = rr.result; }; mr.onsuccess = () => { metadata = mr.result; };
      rr.onerror = () => { failure = rr.error || new Error("Record store read failed."); };
      mr.onerror = () => { failure = mr.error || new Error("Metadata read failed."); };
    } catch (error) { failure = error; try { tx.abort(); } catch {} }
  });
}
function safeClone(value) { try { return { ok: true, value: cloneSupportedValue(value, { allowBlob: false, allowNegativeZero: true }) }; } catch (error) { return { ok: false, error: error?.name || "UNSUPPORTED_VALUE" }; } }
function typeOf(value) { if (value === null) return "null"; if (Array.isArray(value)) return "array"; return typeof value; }
function diffRecord(a, b) {
  const keys = [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])].sort(), fields = [];
  for (const key of keys) {
    let equal = false;
    try { equal = Object.hasOwn(a || {}, key) === Object.hasOwn(b || {}, key) && areSupportedValuesEqual(a?.[key], b?.[key], { allowBlob: false, allowNegativeZero: true }); } catch {}
    if (!equal) fields.push(Object.freeze({ field: key, localPresent: Object.hasOwn(a || {}, key), indexedDBPresent: Object.hasOwn(b || {}, key),
      localType: Object.hasOwn(a || {}, key) ? typeOf(a[key]) : "MISSING", indexedDBType: Object.hasOwn(b || {}, key) ? typeOf(b[key]) : "MISSING",
      eventOrderDiffers: key === "events" && Array.isArray(a?.events) && Array.isArray(b?.events) }));
  }
  return fields;
}
export async function diagnoseIndexedDBRecovery({
  storage = globalThis.localStorage, indexedDB = globalThis.indexedDB, databaseName,
  validateRecords, historicalBackupAvailable = false, cryptoObject = globalThis.crypto, service = null,
  connectorFactory = options => createIndexedDBV2Connector(options)
} = {}) {
  if (typeof databaseName !== "string" || !databaseName.trim()) throw new TypeError("An explicit database name is required.");
  if (typeof validateRecords !== "function") throw new TypeError("A synchronous validator is required.");
  const sourceEvidence = await inspectStorageEvidence({ storage, indexedDB, databaseName, validateRecords, historicalBackupAvailable, connectorFactory });
  const local = readLocal(storage);
  let indexed = { state: sourceEvidence.indexedDB.state, rows: null, metadata: null, error: sourceEvidence.indexedDB.code || null };
  if (sourceEvidence.indexedDB.state !== "ABSENT" && sourceEvidence.indexedDB.state !== "UNKNOWN") {
    let connector;
    try {
      connector = connectorFactory({ indexedDB, dbName: databaseName });
      const opened = await connector.openExisting();
      if (opened?.state === "PRESENT" && opened.db) {
        const snap = await readIdb(opened.db), rows = safeClone(snap.rows), metadata = safeClone(snap.metadata);
        indexed = rows.ok && metadata.ok ? { state: "READABLE_DIAGNOSTIC", rows: rows.value, metadata: metadata.value }
          : { state: "READABLE_UNSUPPORTED", rows: rows.ok ? rows.value : null, metadata: metadata.ok ? metadata.value : null, error: rows.error || metadata.error };
      } else indexed = { state: opened?.state || "PRESENT_UNAVAILABLE", rows: null, metadata: null, error: opened?.reason || null };
    } catch (error) { indexed = { state: "PRESENT_UNAVAILABLE", rows: null, metadata: null, error: error?.code || error?.name || "IDB_READ_FAILED" }; }
    finally { try { connector?.close(); } catch {} }
  }
  const meta = indexed.metadata, byId = new Map((indexed.rows || []).filter(row => row && typeof row.id === "string").map(row => [row.id, row]));
  let idbOrdered = null;
  if (Array.isArray(meta?.order) && meta.order.length === (indexed.rows || []).length && meta.order.every(id => byId.has(id))) idbOrdered = meta.order.map(id => byId.get(id));
  const localRecords = local.records, idbRecords = idbOrdered || indexed.rows;
  let managedRuntime = Object.freeze({ available: false, state: "UNAVAILABLE", commitState: null, trusted: null, issue: null, historicalUnknownOutcome: false });
  if (service && typeof service.getIntegrityStatus === "function") {
    try {
      const status = service.getIntegrityStatus();
      const commitState = status?.commitState ?? null;
      const state = commitState === "UNKNOWN" ? "UNKNOWN_OUTCOME_REQUIRES_RECONCILIATION"
        : commitState === "COMMITTED" ? ((sourceEvidence.classification.state === "RECOVERY_REQUIRED" || ["PRESENT_INVALID", "PRESENT_INTEGRITY_ERROR"].includes(sourceEvidence.indexedDB.state)) ? "COMMITTED_DATA_INTEGRITY_REVIEW" : "COMMITTED_CACHE_STALE")
        : status?.trusted === true ? "TRUSTED" : status?.trusted === false ? "PAUSED_OR_UNTRUSTED" : "UNKNOWN";
      managedRuntime = Object.freeze({ available: true, state, commitState, trusted: status?.trusted === true, issue: status?.issue ?? null, historicalUnknownOutcome: status?.historicalUnknownOutcome === true });
    } catch (error) { managedRuntime = Object.freeze({ available: true, state: "STATUS_UNREADABLE", commitState: null, trusted: false, issue: error?.code || error?.name || "STATUS_READ_FAILED", historicalUnknownOutcome: false }); }
  }
  let localRevision = null, idbRevision = null, revisionAvailable = true;
  try { if (Array.isArray(localRecords)) localRevision = datasetRevision(localRecords); } catch { revisionAvailable = false; }
  try { if (Array.isArray(idbRecords)) idbRevision = datasetRevision(idbRecords); } catch { revisionAvailable = false; }
  const localMap = new Map((localRecords || []).filter(row => row && typeof row.id === "string").map(row => [row.id, row]));
  const idbMap = new Map((idbRecords || []).filter(row => row && typeof row.id === "string").map(row => [row.id, row]));
  const missingFromIdb = [...localMap.keys()].filter(id => !idbMap.has(id)), missingFromLocal = [...idbMap.keys()].filter(id => !localMap.has(id));
  const changed = [...localMap.keys()].filter(id => idbMap.has(id) && diffRecord(localMap.get(id), idbMap.get(id)).length)
    .map(id => Object.freeze({ id, fields: Object.freeze(diffRecord(localMap.get(id), idbMap.get(id))) }));
  const localOrder = Array.isArray(localRecords) ? localRecords.map(row => row?.id) : null;
  const idbOrder = meta?.order ?? (Array.isArray(indexed.rows) ? indexed.rows.map(row => row?.id) : null);
  const orderDiffers = Boolean(localOrder && idbOrder && JSON.stringify(localOrder) !== JSON.stringify(idbOrder));
  let equal = null;
  if (Array.isArray(localRecords) && Array.isArray(idbRecords)) { try { equal = areSupportedValuesEqual(localRecords, idbRecords, { allowBlob: false, allowNegativeZero: true }); } catch { equal = false; } }
  const idbPrimary = sourceEvidence.classification.state === "INDEXEDDB_PRIMARY" && sourceEvidence.permissions.readBusinessData === true && indexed.state === "READABLE_DIAGNOSTIC";
  const localPrimary = sourceEvidence.classification.state === "LOCAL_PRIMARY" && sourceEvidence.permissions.readBusinessData === true && Array.isArray(localRecords);
  const trustedSource = idbPrimary ? "INDEXEDDB" : localPrimary ? "LOCAL_STORAGE" : null;
  const trustedRecords = idbPrimary ? cloneSupportedValue(idbRecords, { allowBlob: false, allowNegativeZero: true }) : localPrimary ? cloneSupportedValue(localRecords, { allowBlob: false, allowNegativeZero: true }) : null;
  return Object.freeze({
    databaseName, classification: sourceEvidence.classification, marker: sourceEvidence.marker,
    permissions: sourceEvidence.permissions, managedRuntime,
    localStorage: Object.freeze({ state: local.state, keyPresent: local.keyPresent, rawString: local.rawString, recordCount: localRecords?.length ?? null,
      datasetRevision: localRevision, rawSha256: local.rawString === null ? null : await sha256(local.rawString, cryptoObject), preview: localRecords }),
    indexedDB: Object.freeze({ databaseName, state: indexed.state, databaseState: sourceEvidence.indexedDB.state, code: indexed.error,
      schemaVersion: sourceEvidence.indexedDB.schemaVersion ?? null, generation: meta?.generation ?? null,
      recordCount: indexed.rows?.length ?? null, metadataRecordCount: meta?.recordCount ?? null, metadataOrder: meta?.order ?? null,
      datasetRevision: idbRevision, authority: sourceEvidence.indexedDB.authority ?? null, preview: idbRecords }),
    comparison: Object.freeze({ available: Array.isArray(localRecords) && Array.isArray(idbRecords), equal,
      localIds: Object.freeze([...localMap.keys()]), indexedDBIds: Object.freeze([...idbMap.keys()]),
      missingFromIndexedDB: Object.freeze(missingFromIdb), missingFromLocalStorage: Object.freeze(missingFromLocal),
      changedRecords: Object.freeze(changed), localOrder: localOrder && Object.freeze(localOrder),
      indexedDBOrder: idbOrder && Object.freeze([...idbOrder]), orderDiffers,
      recordTypes: Object.freeze({ local: localRecords?.map(typeOf) ?? null, indexedDB: idbRecords?.map(typeOf) ?? null }),
      revisionAvailable, localSha256: Array.isArray(localRecords) ? await sha256(localRecords, cryptoObject) : { state: "NOT_AVAILABLE", value: null },
      indexedDBSha256: Array.isArray(idbRecords) ? await sha256(idbRecords, cryptoObject) : { state: "NOT_AVAILABLE", value: null } }),
    trustedBusinessSnapshot: trustedSource ? Object.freeze({ source: trustedSource, records: Object.freeze(trustedRecords), count: trustedRecords.length, datasetRevision: trustedSource === "INDEXEDDB" ? idbRevision : localRevision }) : null,
    diagnosticPreviewIsBusinessCache: false, sideEffects: sourceEvidence.sideEffects
  });
}
