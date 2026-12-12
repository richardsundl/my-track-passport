import { cloneSupportedValue, areSupportedValuesEqual, validateSupportedValue } from "../records/value-snapshot.mjs";
import { datasetRevision } from "../records/dataset-revision.mjs";
import { createIndexedDBV2Connector, METADATA_KEY, METADATA_STORE } from "../indexeddb/schema-v2-connector.mjs";
import { VISIT_RECORDS_STORE } from "../indexeddb/legacy-schema-connector.js";
import { MIGRATION_MARKER_KEY, parseMigrationMarker } from "./migration-marker.mjs";
import { classifyStorageSources, storagePermissionPolicy } from "./source-policy.mjs";
import { validateAuthorityReceipt } from "./authority-receipt.mjs";

const META_BASE_KEYS = ["generation", "initialized", "key", "order", "primary", "recordCount", "schemaVersion"];
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const exactKeys = (value, keys) => value !== null && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join("|") === [...keys].sort().join("|");
const nonEmpty = value => typeof value === "string" && value.length > 0 && value.trim() === value;
const validRevision = value => typeof value === "string" && value.length > 0;
const validCount = value => Number.isSafeInteger(value) && value >= 0;
const failure = (state, code) => Object.freeze({ state, code, integrity: "INVALID" });

function inspectLocalStorage(storage, validateRecords) {
  let raw;
  try { raw = storage.getItem("visitRecords"); }
  catch (error) { return Object.freeze({ state: "UNREADABLE", code: "LOCAL_STORAGE_READ_FAILED", errorName: error?.name || "Error" }); }
  if (raw === null) return Object.freeze({ state: "MISSING_KEY", keyPresent: false, rawString: null, recordCount: null, datasetRevision: null });
  if (typeof raw !== "string") return Object.freeze({ state: "UNREADABLE", code: "LOCAL_STORAGE_VALUE_NOT_STRING" });
  let records;
  try { records = JSON.parse(raw); }
  catch { return Object.freeze({ state: "JSON_MALFORMED", keyPresent: true, rawStringLength: raw.length }); }
  try {
    validateSupportedValue(records, { allowBlob: false, allowNegativeZero: true });
    if (!Array.isArray(records)) return Object.freeze({ state: "VALIDATION_FAILED", keyPresent: true, code: "ROOT_NOT_ARRAY" });
    const before = cloneSupportedValue(records, { allowBlob: false, allowNegativeZero: true });
    const result = validateRecords(records);
    if (result && typeof result.then === "function") { Promise.resolve(result).catch(() => {}); throw new TypeError("The storage evidence validator must be synchronous."); }
    if (result === false || !areSupportedValuesEqual(records, before, { allowBlob: false, allowNegativeZero: true })) {
      return Object.freeze({ state: "VALIDATION_FAILED", keyPresent: true, code: result === false ? "DOMAIN_VALIDATION_FAILED" : "VALIDATOR_MUTATED_DATA" });
    }
    const revision = datasetRevision(records);
    return Object.freeze({ state: records.length === 0 ? "VALID_EMPTY" : "VALID_NONEMPTY", keyPresent: true,
      recordCount: records.length, datasetRevision: revision, rawStringLength: raw.length });
  } catch (error) {
    return Object.freeze({ state: "VALIDATION_FAILED", keyPresent: true, code: error?.code || "DATA_VALIDATION_FAILED", errorName: error?.name || "Error" });
  }
}

function readDatabaseSnapshot(db) {
  return new Promise((resolve, reject) => {
    let tx; let rows; let metadata; let readError = null;
    try { tx = db.transaction([VISIT_RECORDS_STORE, METADATA_STORE], "readonly"); }
    catch (error) { reject(error); return; }
    tx.oncomplete = () => {
      if (readError) { reject(readError); return; }
      resolve({ rows, metadata });
    };
    tx.onabort = () => reject(readError || tx.error || new Error("IndexedDB readonly evidence transaction aborted."));
    tx.onerror = () => {};
    try {
      const rowRequest = tx.objectStore(VISIT_RECORDS_STORE).getAll();
      const metaRequest = tx.objectStore(METADATA_STORE).get(METADATA_KEY);
      rowRequest.onsuccess = () => { rows = rowRequest.result; };
      metaRequest.onsuccess = () => { metadata = metaRequest.result; };
      rowRequest.onerror = () => { readError = rowRequest.error || new Error("Visit Records read failed."); };
      metaRequest.onerror = () => { readError = metaRequest.error || new Error("Metadata read failed."); };
    } catch (error) { readError = error; try { tx.abort(); } catch {} }
  });
}

function validateIndexedDBSnapshot(snapshot, databaseName, validateRecords) {
  const { rows, metadata } = snapshot;
  if (!Array.isArray(rows)) return failure("PRESENT_INVALID", "RECORD_STORE_READ_INVALID");
  if (metadata === undefined) return failure("PRESENT_INVALID", "METADATA_MISSING");
  try { validateSupportedValue(metadata, { allowBlob: false, allowNegativeZero: false }); }
  catch { return failure("PRESENT_INVALID", "METADATA_VALUE_INVALID"); }
  const shape = Object.hasOwn(metadata, "writerCompatibility") ? [...META_BASE_KEYS, "writerCompatibility"] : META_BASE_KEYS;
  const validMetaShape = exactKeys(metadata, shape) || exactKeys(metadata, [...shape, "authority"]);
  if (!validMetaShape || metadata.key !== METADATA_KEY || metadata.schemaVersion !== 2 || metadata.initialized !== true
    || metadata.primary !== "INDEXEDDB" || !validCount(metadata.generation) || !validCount(metadata.recordCount)
    || !Array.isArray(metadata.order)) return failure("PRESENT_INVALID", "METADATA_INVALID");
  try {
    validateSupportedValue(rows, { allowBlob: false, allowNegativeZero: true });
    const ownedRows = cloneSupportedValue(rows, { allowBlob: false, allowNegativeZero: true });
    const before = cloneSupportedValue(ownedRows, { allowBlob: false, allowNegativeZero: true });
    const validation = validateRecords(ownedRows);
    if (validation && typeof validation.then === "function") Promise.resolve(validation).catch(() => {});
    if ((validation && typeof validation.then === "function") || validation === false
      || !areSupportedValuesEqual(ownedRows, before, { allowBlob: false, allowNegativeZero: true })) return failure("PRESENT_INVALID", "DOMAIN_VALIDATION_FAILED_OR_MUTATING");
    if (metadata.recordCount !== ownedRows.length || metadata.order.length !== ownedRows.length) return failure("PRESENT_INTEGRITY_ERROR", "METADATA_COUNT_MISMATCH");
    const ids = ownedRows.map(row => row && typeof row.id === "string" && row.id.trim() ? row.id : null);
    if (ids.some(id => id === null) || new Set(ids).size !== ids.length) return failure("PRESENT_INTEGRITY_ERROR", "RECORD_ID_INVALID_OR_DUPLICATE");
    const actualIds = new Set(ids); const orderIds = new Set();
    for (const id of metadata.order) {
      if (typeof id !== "string" || !id.trim() || orderIds.has(id) || !actualIds.has(id)) return failure("PRESENT_INTEGRITY_ERROR", "METADATA_ORDER_INVALID");
      orderIds.add(id);
    }
    if (orderIds.size !== actualIds.size) return failure("PRESENT_INTEGRITY_ERROR", "METADATA_ORDER_MISMATCH");
    const rowById = new Map(ownedRows.map(row => [row.id, row]));
    const orderedRows = metadata.order.map(id => rowById.get(id));
    const revision = datasetRevision(orderedRows);
    let authority = Object.freeze({ state: "UNCLAIMED" });
    let state = "INITIALIZED_UNCLAIMED";
    if (own(metadata, "authority")) {
      const checked = validateAuthorityReceipt(metadata.authority, metadata.generation, revision);
      if (!checked.ok) return failure("PRESENT_INTEGRITY_ERROR", checked.code);
      // Keep a normalized, frozen receipt, including its state name.
      const { ok: _ok, ...receipt } = checked;
      authority = Object.freeze(receipt);
      state = checked.state;
    }
    return Object.freeze({ state, integrity: "VALID", code: null, databaseName, schemaVersion: 2,
      recordCount: ownedRows.length, generation: metadata.generation, order: Object.freeze([...metadata.order]),
      datasetRevision: revision, authority, hasMetadataAuthority: own(metadata, "authority"),
      ...(own(metadata, "writerCompatibility") ? { writerCompatibility: metadata.writerCompatibility } : {}) });
  } catch (error) {
    return failure("PRESENT_INVALID", error?.code || "DATA_VALIDATION_FAILED");
  }
}

async function inspectIndexedDB({ indexedDB, databaseName, validateRecords, connectorFactory }) {
  let connector;
  try { connector = connectorFactory({ indexedDB, dbName: databaseName }); }
  catch (error) { return Object.freeze({ state: "UNKNOWN", code: error?.code || "CONNECTOR_UNAVAILABLE" }); }
  try {
    let probe;
    try { probe = await connector.probe(); }
    catch { return Object.freeze({ state: "UNKNOWN", code: "DATABASE_PROBE_FAILED" }); }
    if (!probe || !["ABSENT", "PRESENT", "UNKNOWN"].includes(probe.state)) return Object.freeze({ state: "UNKNOWN", code: "DATABASE_PROBE_INVALID" });
    if (probe.state === "ABSENT") return Object.freeze({ state: "ABSENT" });
    if (probe.state === "UNKNOWN") return Object.freeze({ state: "UNKNOWN", code: probe.reason || "DATABASE_EXISTENCE_UNKNOWN" });
    let opened;
    try { opened = await connector.openExisting(); }
    catch (error) { return Object.freeze({ state: "PRESENT_UNAVAILABLE", code: error?.code || "IDB_OPEN_FAILED" }); }
    if (opened?.state === "UNKNOWN") return Object.freeze({ state: "UNKNOWN", code: opened.reason || "DATABASE_EXISTENCE_UNKNOWN" });
    if (opened?.state === "SCHEMA_INCOMPATIBLE") return Object.freeze({ state: "SCHEMA_INCOMPATIBLE", code: opened.reason || "SCHEMA_INCOMPATIBLE" });
    if (opened?.state === "PRESENT_UNAVAILABLE") return Object.freeze({ state: "PRESENT_UNAVAILABLE", code: opened.reason || "IDB_OPEN_FAILED" });
    if (opened?.state !== "PRESENT" || !opened.db) return Object.freeze({ state: "PRESENT_UNAVAILABLE", code: "OPEN_RESULT_INVALID" });
    let snapshot;
    try { snapshot = await readDatabaseSnapshot(opened.db); }
    catch (error) { return Object.freeze({ state: "PRESENT_UNAVAILABLE", code: error?.name || "IDB_READ_FAILED" }); }
    return validateIndexedDBSnapshot(snapshot, databaseName, validateRecords);
  } finally {
    try { connector.close?.(); } catch {}
  }
}

/**
 * Read-only same-origin evidence inspection. `databaseName` is mandatory and
 * has no formal default; the normal path only probes/opens existing DBs readonly.
 * `historicalBackupAvailable` is explicit caller knowledge; no file scanning occurs.
 */
export async function inspectStorageEvidence({ storage = globalThis.localStorage, indexedDB = globalThis.indexedDB,
  databaseName, validateRecords, historicalBackupAvailable = false,
  connectorFactory = options => createIndexedDBV2Connector(options) } = {}) {
  if (typeof databaseName !== "string" || !databaseName.trim()) throw new TypeError("An explicit IndexedDB database name is required.");
  if (typeof validateRecords !== "function") throw new TypeError("A synchronous domain validator must be provided.");
  let localStorageEvidence = Object.freeze({ state: "UNREADABLE", code: "LOCAL_STORAGE_UNAVAILABLE" });
  let markerEvidence = Object.freeze({ state: "UNREADABLE", marker: null });
  try {
    if (!storage || typeof storage.getItem !== "function") throw new TypeError("Storage getItem unavailable.");
    localStorageEvidence = inspectLocalStorage(storage, validateRecords);
    let rawMarker;
    try { rawMarker = storage.getItem(MIGRATION_MARKER_KEY); markerEvidence = parseMigrationMarker(rawMarker); }
    catch { markerEvidence = Object.freeze({ state: "UNREADABLE", marker: null }); }
  } catch { /* fail-closed evidence objects remain in place */ }
  let indexedDBEvidence;
  try { indexedDBEvidence = await inspectIndexedDB({ indexedDB, databaseName, validateRecords, connectorFactory }); }
  catch (error) { indexedDBEvidence = Object.freeze({ state: "UNKNOWN", code: error?.code || error?.name || "IDB_INSPECTION_FAILED" }); }
  const classification = classifyStorageSources({ localStorage: localStorageEvidence, marker: markerEvidence,
    indexedDB: indexedDBEvidence, historicalBackupAvailable });
  return Object.freeze({ localStorage: localStorageEvidence, marker: markerEvidence, indexedDB: indexedDBEvidence,
    classification, permissions: storagePermissionPolicy(classification), sideEffects: Object.freeze({
      localStorageWrites: 0, indexedDBWriteTransactions: 0, databaseCreated: false, schemaUpgraded: false,
      markerWritten: false, backupFilesystemScanned: false
    }) });
}
