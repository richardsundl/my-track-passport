import { WRITER_COMPATIBILITY, requireCompatibleWriter } from "../authority/writer-compatibility.mjs";
import { cloneSupportedValue, areSupportedValuesEqual, recordRevision, validateSupportedValue } from "../records/value-snapshot.mjs";
import { datasetRevision } from "../records/dataset-revision.mjs";
import { isCoordinatedWriteLease, isServiceWriteCapability } from "../records/write-coordinator.mjs";
import { IndexedDBInfrastructureError, VISIT_RECORDS_STORE } from "./legacy-schema-connector.js";
import { IndexedDBV2Error, METADATA_KEY, METADATA_STORE } from "./schema-v2-connector.mjs";
import { validateAuthorityReceipt } from "../authority/authority-receipt.mjs";
import { isMigrationWriteCapability } from "../authority/migration-write-capability.mjs";
import { isRecoveryWriteCapability } from "../recovery/recovery-write-capability.mjs";

export const IDB_COMMIT_STATES = Object.freeze({ NOT_COMMITTED: "NOT_COMMITTED", COMMITTED: "COMMITTED", UNKNOWN: "UNKNOWN" });
const WRITE_STORES = Object.freeze([VISIT_RECORDS_STORE, METADATA_STORE]);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const codeUnitCompare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export class ManagedIndexedDBRepositoryError extends Error {
  constructor(code, operation, message, { cause, commitState = IDB_COMMIT_STATES.NOT_COMMITTED } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "ManagedIndexedDBRepositoryError";
    this.code = code; this.operation = operation; this.commitState = commitState;
    if (commitState !== IDB_COMMIT_STATES.UNKNOWN) this.committed = commitState === IDB_COMMIT_STATES.COMMITTED;
    if (cause !== undefined && this.cause === undefined) this.cause = cause;
  }
}
function error(code, operation, message, cause) { return new ManagedIndexedDBRepositoryError(code, operation, message, { cause }); }
function idOf(record, operation) {
  if (!record || typeof record !== "object" || Array.isArray(record) || typeof record.id !== "string" || !record.id.trim()) {
    throw error("INVALID_RECORD", operation, "Each Visit Record must be an object with a non-empty id.");
  }
  return record.id;
}
function cloneRecords(records, operation) {
  try {
    validateSupportedValue(records, { allowBlob: false, allowNegativeZero: true });
    if (!Array.isArray(records)) throw new TypeError("Visit Records must be an array.");
    const cloned = cloneSupportedValue(records, { allowBlob: false, allowNegativeZero: true });
    const ids = new Set();
    for (const record of cloned) {
      const id = idOf(record, operation);
      if (ids.has(id)) throw error("DUPLICATE_ID", operation, `Duplicate Visit Record id: ${id}.`);
      ids.add(id);
    }
    return cloned;
  } catch (cause) {
    if (cause instanceof ManagedIndexedDBRepositoryError) throw cause;
    throw error("INVALID_RECORDS", operation, "Visit Records are outside the supported structured data contract.", cause);
  }
}
function validateDomain(records, validator, operation) {
  const before = cloneSupportedValue(records, { allowBlob: false, allowNegativeZero: true });
  let result;
  try { result = validator(records); }
  catch (cause) { throw error("VALIDATION_FAILED", operation, "Visit Records failed synchronous domain validation.", cause); }
  let then;
  try { then = result && result.then; }
  catch (cause) { throw error("VALIDATOR_ASYNC_UNSUPPORTED", operation, "The domain validator result could not be inspected safely.", cause); }
  if (typeof then === "function") {
    Promise.resolve(result).catch(() => {});
    throw error("VALIDATOR_ASYNC_UNSUPPORTED", operation, "The domain validator must be synchronous.");
  }
  if (result === false) throw error("VALIDATION_FAILED", operation, "Visit Records failed domain validation.");
  if (!areSupportedValuesEqual(records, before, { allowBlob: false, allowNegativeZero: true })) {
    throw error("VALIDATOR_MUTATED_DATA", operation, "The domain validator must not mutate candidate data.");
  }
}
function normalizeMeta(meta, actualRows, operation) {
  if (meta === undefined) throw error("RECOVERY_REQUIRED", operation, "The database has no trusted initialization metadata.");
  try { validateSupportedValue(meta, { allowBlob: false, allowNegativeZero: false }); }
  catch (cause) { throw error("METADATA_INVALID", operation, "Database metadata contains unsupported values.", cause); }
  const keys = ["generation", "initialized", "key", "order", "primary", "recordCount", "schemaVersion"].sort();
  if (meta && own(meta, "writerCompatibility")) keys.push("writerCompatibility");
  keys.sort();
  const keysWithAuthority = [...keys, "authority"].sort();
  if (!meta || typeof meta !== "object" || Array.isArray(meta)
    || ![keys, keysWithAuthority].some(expected => Object.keys(meta).sort().join("|") === expected.join("|"))
    || meta.key !== METADATA_KEY || meta.schemaVersion !== 2 || meta.initialized !== true || meta.primary !== "INDEXEDDB"
    || !Number.isSafeInteger(meta.generation) || meta.generation < 0
    || !Number.isSafeInteger(meta.recordCount) || meta.recordCount < 0 || !Array.isArray(meta.order)) {
    throw error("METADATA_INVALID", operation, "Database metadata does not match the trusted schema-v2 state contract.");
  }
  if (meta.recordCount !== actualRows.length || meta.order.length !== actualRows.length) {
    throw error("METADATA_DATA_MISMATCH", operation, "Metadata count/order does not match the actual Visit Records store.");
  }
  const ids = actualRows.map(row => idOf(row, operation));
  const actual = new Set(ids);
  const ordered = new Set();
  for (const id of meta.order) {
    if (typeof id !== "string" || !id.trim() || ordered.has(id) || !actual.has(id)) {
      throw error("METADATA_ORDER_INVALID", operation, "Metadata order contains an invalid, duplicate, missing, or extra record ID.");
    }
    ordered.add(id);
  }
  if (ordered.size !== actual.size) throw error("METADATA_ORDER_INVALID", operation, "Metadata order does not contain every Visit Record exactly once.");
  let authority;
  if (own(meta, "authority")) {
    const rowById = new Map(actualRows.map(row => [row.id, row]));
    const orderedRows = meta.order.map(id => rowById.get(id));
    const checked = validateAuthorityReceipt(meta.authority, meta.generation, datasetRevision(orderedRows));
    if (!checked.ok) throw error(checked.code, operation, "Database authority receipt does not satisfy the accepted contract.");
    authority = cloneSupportedValue(checked.receipt, { allowBlob: false, allowNegativeZero: false });
  }
  return Object.freeze({ ...meta, ...(authority ? { authority } : {}), order: Object.freeze([...meta.order]) });
}
function orderRows(rows, meta) {
  const byId = new Map(rows.map(row => [row.id, row]));
  return meta.order.map(id => byId.get(id));
}
function expectedRevision(expectedRevisions, id, old, operation) {
  if (!expectedRevisions || typeof expectedRevisions !== "object" || Array.isArray(expectedRevisions)
    || !own(expectedRevisions, id) || typeof expectedRevisions[id] !== "string") {
    throw error("EXPECTED_REVISION_REQUIRED", operation, `A valid expected revision is required for ${id}.`);
  }
  if (recordRevision(old) !== expectedRevisions[id]) throw error("STALE_RECORD", operation, `Visit Record ${id} changed since the command was prepared.`);
}
function freezeCommitResult(operation, changedIds, records, metadata) {
  return Object.freeze({
    commitState: IDB_COMMIT_STATES.COMMITTED, committed: true, operation,
    changedIds: Object.freeze([...changedIds]), records,
    generation: metadata.generation, recordCount: metadata.recordCount,
    order: metadata.order, ...(metadata.authority ? { authority: metadata.authority } : {})
  });
}

export function createManagedIndexedDBRepository({ connection, validateRecords: validator, authorizeWrite = auth => isServiceWriteCapability(auth?.capability) && isCoordinatedWriteLease(auth?.lease), authorizeMigration = auth => isMigrationWriteCapability(auth?.capability) && isCoordinatedWriteLease(auth?.lease), authorizeRecovery = auth => isRecoveryWriteCapability(auth?.capability) && isCoordinatedWriteLease(auth?.lease) } = {}) {
  if (!connection || typeof connection.transaction !== "function") throw new TypeError("An open schema-v2 IndexedDB connection is required.");
  if (typeof validator !== "function") throw new TypeError("The approved synchronous validateRecords callback must be injected.");
  if (typeof authorizeWrite !== "function") throw new TypeError("authorizeWrite must be a function.");
  if (typeof authorizeMigration !== "function") throw new TypeError("authorizeMigration must be a function.");
  if (typeof authorizeRecovery !== "function") throw new TypeError("authorizeRecovery must be a function.");

  function requireAuthorization(operation, authorization) {
    let allowed = false;
    try { allowed = authorizeWrite(authorization, operation) === true; }
    catch (cause) { throw error("WRITE_NOT_AUTHORIZED", operation, "A coordinated Service capability and active write lease are required.", cause); }
    if (!allowed) throw error("WRITE_NOT_AUTHORIZED", operation, "A coordinated Service capability and active write lease are required.");
  }

  async function assertWriteAuthority({ operation = "mutation", authorization } = {}) {
    requireAuthorization(operation, authorization);
    const snapshot = await readSnapshot("Current IndexedDB authority");
    if (snapshot.authority?.state !== "INDEXEDDB_PRIMARY") {
      throw error("STORAGE_AUTHORITY_UNAVAILABLE", operation, "IndexedDB is not proven as the primary business-data authority; no write was started.");
    }
    return Object.freeze({ state: "INDEXEDDB_PRIMARY", generation: snapshot.generation, datasetRevision: snapshot.datasetRevision });
  }
  function readSnapshot(operation = "readSnapshot") {
    return new Promise((resolve, reject) => {
      let tx;
      let rows; let meta; let gotRows = false; let gotMeta = false; let forcedError = null; let outcome = null;
      try { tx = connection.transaction(WRITE_STORES, "readonly"); }
      catch (cause) { reject(error("TRANSACTION_START_FAILED", operation, "Could not start the read transaction.", cause)); return; }
      tx.oncomplete = () => {
        if (forcedError) { reject(forcedError); return; }
        try {
          const ownedRows = cloneRecords(rows, operation);
          validateDomain(ownedRows, validator, operation);
          const trustedMeta = normalizeMeta(meta, ownedRows, operation);
          const ordered = orderRows(ownedRows, trustedMeta);
          const revisions = Object.create(null);
          for (const record of ordered) Object.defineProperty(revisions, record.id, { value: recordRevision(record), enumerable: true });
          const frozenRecords = cloneSupportedValue(ordered, { allowBlob: false, allowNegativeZero: true });
          resolve(Object.freeze({
            records: frozenRecords, keyPresent: true, raw: undefined,
            generation: trustedMeta.generation, recordCount: trustedMeta.recordCount,
            order: Object.freeze([...trustedMeta.order]), authority: trustedMeta.authority ?? null,
            recordRevisions: Object.freeze(revisions), datasetRevision: datasetRevision(frozenRecords)
          }));
        } catch (cause) { reject(cause instanceof ManagedIndexedDBRepositoryError ? cause : error("SNAPSHOT_INVALID", operation, "The stored snapshot could not be verified.", cause)); }
      };
      tx.onerror = () => {};
      tx.onabort = () => reject(forcedError || error("READ_TRANSACTION_ABORTED", operation, "The read transaction was aborted.", tx.error));
      try {
        const recordRequest = tx.objectStore(VISIT_RECORDS_STORE).getAll();
        const metadataRequest = tx.objectStore(METADATA_STORE).get(METADATA_KEY);
        recordRequest.onsuccess = () => { rows = recordRequest.result; gotRows = true; if (gotRows && gotMeta) { /* transaction completion is the read boundary */ } };
        recordRequest.onerror = () => {};
        metadataRequest.onsuccess = () => { meta = metadataRequest.result; gotMeta = true; if (gotRows && gotMeta) { /* transaction completion is the read boundary */ } };
        metadataRequest.onerror = () => {};
      } catch (cause) { forcedError = error("READ_REQUEST_FAILED", operation, "Could not enqueue snapshot reads.", cause); try { tx.abort(); } catch {} }
    });
  }

  function write(operation, prepare, authorization, { migration = false } = {}) {
    if (migration) {
      let allowed = false;
      try { allowed = authorizeMigration(authorization, operation) === true; }
      catch (cause) { throw error("MIGRATION_WRITE_NOT_AUTHORIZED", operation, "A coordinated migration capability and active shared write lease are required.", cause); }
      if (!allowed) throw error("MIGRATION_WRITE_NOT_AUTHORIZED", operation, "A coordinated migration capability and active shared write lease are required.");
    } else requireAuthorization(operation, authorization);
    return new Promise((resolve, reject) => {
      let tx; let preparationError = null; let abortCallError = null; let rows; let meta; let hasRows = false; let hasMeta = false; let writesIssued = false; let preparedResult = null; let ready = false;
      try { tx = connection.transaction(WRITE_STORES, "readwrite"); }
      catch (cause) { reject(error("TRANSACTION_START_FAILED", operation, "Could not start the readwrite transaction.", cause)); return; }
      const abortFor = cause => {
        preparationError = cause instanceof ManagedIndexedDBRepositoryError ? cause : error("TRANSACTION_PREPARATION_FAILED", operation, "The write candidate failed while queuing the transaction.", cause);
        try { tx.abort(); } catch (abortError) { abortCallError = abortError; }
      };
      const completionIntegrityError = cause => new ManagedIndexedDBRepositoryError(
        "COMMITTED_DATA_INTEGRITY_FAILURE", operation,
        "The IndexedDB transaction completed after an incomplete write plan; persisted records and metadata may be inconsistent. Explicit reconciliation is required.",
        { cause, commitState: IDB_COMMIT_STATES.COMMITTED }
      );
      const confirmedAbortError = () => {
        if (preparationError?.commitState === IDB_COMMIT_STATES.NOT_COMMITTED && !abortCallError) return preparationError;
        const causes = [preparationError, abortCallError, tx.error].filter(Boolean);
        return error("TRANSACTION_ABORTED", operation, "The IndexedDB transaction aborted; none of its writes committed.", causes.length > 1 ? new AggregateError(causes) : causes[0]);
      };
      const tryPrepare = () => {
        if (ready || !hasRows || !hasMeta) return;
        ready = true;
        try {
          const currentOwned = cloneRecords(rows, operation);
          validateDomain(currentOwned, validator, operation);
          const trustedMeta = normalizeMeta(meta, currentOwned, operation);
          requireCompatibleWriter(trustedMeta);
          const current = orderRows(currentOwned, trustedMeta);
          const plan = prepare(current, trustedMeta);
          if (!plan || !Array.isArray(plan.records) || !Array.isArray(plan.changedIds) || !Array.isArray(plan.order)) throw error("INVALID_WRITE_PLAN", operation, "The managed write plan is invalid.");
          const candidate = cloneRecords(plan.records, operation);
          validateDomain(candidate, validator, operation);
          const nextOrder = [...plan.order];
          if (nextOrder.length !== candidate.length || nextOrder.some((id, i) => id !== candidate[i].id)) throw error("ORDER_PLAN_MISMATCH", operation, "Candidate records and metadata order do not match exactly.");
          if (trustedMeta.generation === Number.MAX_SAFE_INTEGER) throw error("GENERATION_EXHAUSTED", operation, "Metadata generation cannot be incremented safely.");
          const authority = own(plan, "authority") ? plan.authority
            : trustedMeta.authority ? cloneSupportedValue(trustedMeta.authority, { allowBlob: false, allowNegativeZero: false }) : undefined;
          if (authority !== undefined) {
            const receiptCheck = validateAuthorityReceipt(authority, trustedMeta.generation + 1, datasetRevision(candidate));
            if (!receiptCheck.ok) throw error(receiptCheck.code, operation, "The requested authority transition is invalid for the candidate snapshot.");
          }
          const nextMeta = {
            key: METADATA_KEY, schemaVersion: 2, initialized: true, primary: "INDEXEDDB",
            generation: trustedMeta.generation + 1, recordCount: candidate.length, order: nextOrder, writerCompatibility: WRITER_COMPATIBILITY,
            ...(authority !== undefined ? { authority: cloneSupportedValue(authority, { allowBlob: false, allowNegativeZero: false }) } : {})
          };
          const preparedRecords = cloneSupportedValue(candidate, { allowBlob: false, allowNegativeZero: true });
          preparedResult = { records: preparedRecords, changedIds: [...plan.changedIds], metadata: nextMeta };
          if (plan.noCommit === true) {
            preparedResult = { notCommitted: true, records: cloneSupportedValue(current, { allowBlob: false, allowNegativeZero: true }), changedIds: [], metadata: trustedMeta };
            return;
          }
          if (operation === "replaceAll") {
            const store = tx.objectStore(VISIT_RECORDS_STORE);
            store.clear();
            writesIssued = true;
            for (const record of candidate) store.add(record);
          } else {
            const store = tx.objectStore(VISIT_RECORDS_STORE);
            for (const id of plan.deleteIds || []) { store.delete(id); writesIssued = true; }
            for (const record of plan.updateRecords || []) { store.put(record); writesIssued = true; }
            for (const record of plan.addRecords || []) { store.add(record); writesIssued = true; }
          }
          tx.objectStore(METADATA_STORE).put(nextMeta);
          writesIssued = true;
        } catch (cause) { abortFor(cause); }
      };
      tx.oncomplete = () => {
        if (preparationError) {
          if (writesIssued) reject(completionIntegrityError(new AggregateError([preparationError, ...(abortCallError ? [abortCallError] : [])])));
          else reject(error("TRANSACTION_NOT_COMMITTED", operation, "The transaction completed without any write request being issued.", preparationError));
          return;
        }
        if (!preparedResult) {
          if (writesIssued) reject(completionIntegrityError(new Error("The transaction completed after write requests were issued, but no prepared operation result exists.")));
          else reject(error("TRANSACTION_RESULT_MISSING", operation, "The transaction completed without a prepared operation result."));
          return;
        }
        if (preparedResult.notCommitted) {
          resolve(Object.freeze({ commitState: IDB_COMMIT_STATES.NOT_COMMITTED, committed: false, operation, changedIds: Object.freeze([]), records: preparedResult.records, generation: preparedResult.metadata.generation, recordCount: preparedResult.metadata.recordCount, order: preparedResult.metadata.order }));
          return;
        }
        try { resolve(freezeCommitResult(operation, preparedResult.changedIds, preparedResult.records, preparedResult.metadata)); }
        catch (cause) { reject(new ManagedIndexedDBRepositoryError("COMMITTED_RESULT_PROCESSING_FAILED", operation, "The IndexedDB transaction committed, but its result could not be processed.", { cause, commitState: IDB_COMMIT_STATES.COMMITTED })); }
      };
      tx.onerror = () => {};
      tx.onabort = () => reject(confirmedAbortError());
      try {
        const recordRequest = tx.objectStore(VISIT_RECORDS_STORE).getAll();
        const metadataRequest = tx.objectStore(METADATA_STORE).get(METADATA_KEY);
        recordRequest.onsuccess = () => { rows = recordRequest.result; hasRows = true; tryPrepare(); };
        recordRequest.onerror = () => {};
        metadataRequest.onsuccess = () => { meta = metadataRequest.result; hasMeta = true; tryPrepare(); };
        metadataRequest.onerror = () => {};
      } catch (cause) { abortFor(cause); }
    });
  }

  function readRecoverySnapshot() {
    return new Promise((resolve, reject) => {
      let tx, rows, meta, failure = null;
      try { tx = connection.transaction(WRITE_STORES, "readonly"); }
      catch (cause) { reject(error("RECOVERY_READ_FAILED", "readRecoverySnapshot", "Could not open the read-only recovery snapshot transaction.", cause)); return; }
      tx.oncomplete = () => {
        if (failure) { reject(failure); return; }
        try {
          validateSupportedValue(rows, { allowBlob: false, allowNegativeZero: true });
          validateSupportedValue(meta, { allowBlob: false, allowNegativeZero: false });
          resolve(Object.freeze({ databaseName: connection.name, records: cloneSupportedValue(rows, { allowBlob: false, allowNegativeZero: true }), metadata: cloneSupportedValue(meta, { allowBlob: false, allowNegativeZero: false }) }));
        } catch (cause) { reject(error("RECOVERY_SNAPSHOT_UNSUPPORTED", "readRecoverySnapshot", "The recovery target cannot be safely snapshotted for an exact-confirmation restore.", cause)); }
      };
      tx.onabort = () => reject(failure || error("RECOVERY_READ_ABORTED", "readRecoverySnapshot", "The recovery snapshot transaction aborted.", tx.error));
      tx.onerror = () => {};
      try {
        const rr = tx.objectStore(VISIT_RECORDS_STORE).getAll(), mr = tx.objectStore(METADATA_STORE).get(METADATA_KEY);
        rr.onsuccess = () => { rows = rr.result; }; mr.onsuccess = () => { meta = mr.result; };
        rr.onerror = () => { failure = rr.error || new Error("Visit Record diagnostic read failed."); };
        mr.onerror = () => { failure = mr.error || new Error("Metadata diagnostic read failed."); };
      } catch (cause) { failure = cause; try { tx.abort(); } catch {} }
    });
  }

  function restoreAuthorized({ candidate: records, expectedDatabaseName, expectedRecords, expectedMetadata, authorization } = {}) {
    let allowed = false;
    try { allowed = authorizeRecovery(authorization, "restoreAuthorized") === true; }
    catch (cause) { throw error("RECOVERY_NOT_AUTHORIZED", "restoreAuthorized", "An explicit recovery capability and active write lease are required.", cause); }
    if (!allowed) throw error("RECOVERY_NOT_AUTHORIZED", "restoreAuthorized", "An explicit recovery capability and active write lease are required.");
    if (typeof expectedDatabaseName !== "string" || connection.name !== expectedDatabaseName) {
      throw error("RECOVERY_DATABASE_IDENTITY_CHANGED", "restoreAuthorized", "Restore evidence is bound to a different IndexedDB database.");
    }
    const candidate = cloneRecords(records, "restoreAuthorized"); validateDomain(candidate, validator, "restoreAuthorized");
    const expected = cloneRecords(expectedRecords, "restoreAuthorized");
    const expectedMeta = cloneSupportedValue(expectedMetadata, { allowBlob: false, allowNegativeZero: false });
    return new Promise((resolve, reject) => {
      let tx, rows, meta, failure = null, issued = false, prepared = false, plan = null;
      try { tx = connection.transaction(WRITE_STORES, "readwrite"); }
      catch (cause) { reject(error("TRANSACTION_START_FAILED", "restoreAuthorized", "Could not start the recovery write transaction.", cause)); return; }
      const abortFor = cause => { failure = cause; try { tx.abort(); } catch (abortError) { failure = new AggregateError([cause, abortError]); } };
      const verifyAndQueue = () => {
        if (prepared || rows === undefined || meta === undefined) return;
        prepared = true;
        try {
          const keys = ["generation", "initialized", "key", "order", "primary", "recordCount", "schemaVersion", "authority", "writerCompatibility"].sort();
          if (!meta || typeof meta !== "object" || Array.isArray(meta) || Object.keys(meta).sort().join("|") !== keys.join("|")
            || meta.key !== METADATA_KEY || meta.schemaVersion !== 2 || meta.initialized !== true || meta.primary !== "INDEXEDDB"
            || !Number.isSafeInteger(meta.generation) || meta.generation < 0 || meta.generation >= Number.MAX_SAFE_INTEGER
            || !Array.isArray(meta.order) || !Number.isSafeInteger(meta.recordCount) || meta.recordCount < 0) {
            throw error("RECOVERY_AUTHORITY_UNPROVEN", "restoreAuthorized", "Restore requires structurally valid IndexedDB-primary metadata and an authority receipt.");
          }
          requireCompatibleWriter(meta);
          const checked = validateAuthorityReceipt(meta.authority, meta.generation, datasetRevision(candidate));
          if (!checked.ok || checked.state !== "INDEXEDDB_PRIMARY") throw error("RECOVERY_AUTHORITY_UNPROVEN", "restoreAuthorized", "The historical IndexedDB authority receipt cannot be proven; destructive recovery is refused.");
          if (meta.generation !== expectedMeta.generation || !areSupportedValuesEqual(meta, expectedMeta, { allowBlob: false, allowNegativeZero: false })
            || !areSupportedValuesEqual(rows, expected, { allowBlob: false, allowNegativeZero: true })) {
            throw error("RECOVERY_TARGET_CHANGED", "restoreAuthorized", "The database changed after recovery confirmation; no replacement was written.");
          }
          const nextMeta = { key: METADATA_KEY, schemaVersion: 2, initialized: true, primary: "INDEXEDDB",
            generation: meta.generation + 1, recordCount: candidate.length, order: candidate.map(row => row.id), writerCompatibility: WRITER_COMPATIBILITY,
            authority: cloneSupportedValue(meta.authority, { allowBlob: false, allowNegativeZero: false }) };
          const store = tx.objectStore(VISIT_RECORDS_STORE); store.clear(); issued = true;
          for (const row of candidate) store.add(row);
          tx.objectStore(METADATA_STORE).put(nextMeta); issued = true;
          plan = { nextMeta, changedIds: [...new Set([...rows.map(row => row.id), ...candidate.map(row => row.id)])] };
        } catch (cause) { abortFor(cause); }
      };
      tx.oncomplete = () => {
        if (failure) { reject(new ManagedIndexedDBRepositoryError("COMMITTED_DATA_INTEGRITY_FAILURE", "restoreAuthorized", "The transaction completed after a failed recovery write plan; inspect persisted data before further action.", { cause: failure, commitState: IDB_COMMIT_STATES.COMMITTED })); return; }
        if (!plan) { reject(error(issued ? "COMMITTED_RESULT_PROCESSING_FAILED" : "RECOVERY_NOT_COMMITTED", "restoreAuthorized", "Recovery transaction completed without a complete result descriptor.")); return; }
        try { resolve(freezeCommitResult("restoreAuthorized", plan.changedIds, Object.freeze(cloneSupportedValue(candidate, { allowBlob: false, allowNegativeZero: true })), plan.nextMeta)); }
        catch (cause) { reject(new ManagedIndexedDBRepositoryError("COMMITTED_RESULT_PROCESSING_FAILED", "restoreAuthorized", "Restore committed but result construction failed.", { cause, commitState: IDB_COMMIT_STATES.COMMITTED })); }
      };
      tx.onerror = () => {};
      tx.onabort = () => {
        const cause = failure || tx.error;
        if (cause?.commitState === IDB_COMMIT_STATES.NOT_COMMITTED) reject(cause);
        else reject(new ManagedIndexedDBRepositoryError("RECOVERY_TRANSACTION_ABORTED", "restoreAuthorized", "Recovery transaction aborted; no replacement committed.", { cause, commitState: IDB_COMMIT_STATES.NOT_COMMITTED }));
      };
      try {
        const rr=tx.objectStore(VISIT_RECORDS_STORE).getAll(), mr=tx.objectStore(METADATA_STORE).get(METADATA_KEY);
        rr.onsuccess=()=>{rows=rr.result;verifyAndQueue();}; mr.onsuccess=()=>{meta=mr.result;verifyAndQueue();};
        rr.onerror=()=>{failure=rr.error||new Error("Recovery target rows could not be read.");};
        mr.onerror=()=>{failure=mr.error||new Error("Recovery authority metadata could not be read.");};
      } catch (cause) { abortFor(cause); }
    });
  }
  function normalizeChanges(changeSet, operation) {
    if (!changeSet || typeof changeSet !== "object" || Array.isArray(changeSet)) throw error("INVALID_CHANGESET", operation, "A change-set object is required.");
    try { validateSupportedValue(changeSet, { allowBlob: false, allowNegativeZero: true }); }
    catch (cause) { throw error("UNSUPPORTED_CHANGE_VALUE", operation, "Change-set values are unsupported.", cause); }
    const allowed = new Set(["add", "update", "deleteIds"]);
    if (Object.keys(changeSet).some(key => !allowed.has(key))) throw error("INVALID_CHANGESET", operation, "Change-set contains an unsupported field.");
    const adds = cloneRecords(changeSet.add ?? [], operation);
    const updates = cloneRecords(changeSet.update ?? [], operation);
    const deletes = cloneSupportedValue(changeSet.deleteIds ?? [], { allowBlob: false });
    if (!Array.isArray(deletes)) throw error("INVALID_CHANGESET", operation, "deleteIds must be an array.");
    const touched = new Set();
    for (const record of [...adds, ...updates]) { if (touched.has(record.id)) throw error("CONFLICTING_CHANGES", operation, `More than one change targets ${record.id}.`); touched.add(record.id); }
    for (const id of deletes) { if (typeof id !== "string" || !id.trim()) throw error("INVALID_ID", operation, "Every deleted record requires a non-empty id."); if (touched.has(id)) throw error("CONFLICTING_CHANGES", operation, `More than one change targets ${id}.`); touched.add(id); }
    return { adds, updates, deletes, expectedRevisions: undefined };
  }

  function applyChanges(changeSet, { expectedRevisions, authorization } = {}) {
    const operation = "applyChanges";
    requireAuthorization(operation, authorization);
    const normalized = normalizeChanges(changeSet, operation);
    const updatesAndDeletes = [...normalized.updates.map(record => record.id), ...normalized.deletes];
    let ownedRevisions;
    if (updatesAndDeletes.length) {
      if (!expectedRevisions || typeof expectedRevisions !== "object" || Array.isArray(expectedRevisions)) throw error("EXPECTED_REVISION_REQUIRED", operation, "Updates and deletes require expectedRevisions.");
      try { validateSupportedValue(expectedRevisions, { allowBlob: false }); ownedRevisions = cloneSupportedValue(expectedRevisions, { allowBlob: false }); }
      catch (cause) { throw error("INVALID_EXPECTED_REVISIONS", operation, "expectedRevisions must be a plain supported value.", cause); }
    }
    return write(operation, (current, metadata) => {
      const byId = new Map(current.map(record => [record.id, record]));
      for (const record of normalized.adds) if (byId.has(record.id)) throw error("DUPLICATE_ID", operation, `Visit Record ${record.id} already exists.`);
      for (const record of normalized.updates) {
        const prior = byId.get(record.id);
        if (!prior) throw error("RECORD_NOT_FOUND", operation, `Cannot update missing Visit Record ${record.id}.`);
        expectedRevision(ownedRevisions, record.id, prior, operation);
      }
      for (const id of normalized.deletes) {
        const prior = byId.get(id);
        if (!prior) throw error("RECORD_NOT_FOUND", operation, `Cannot delete missing Visit Record ${id}.`);
        expectedRevision(ownedRevisions, id, prior, operation);
      }
      const deleteSet = new Set(normalized.deletes); const updateMap = new Map(normalized.updates.map(record => [record.id, record]));
      const candidate = current.filter(record => !deleteSet.has(record.id)).map(record => updateMap.get(record.id) || record);
      candidate.push(...normalized.adds);
      if (normalized.adds.length + normalized.updates.length + normalized.deletes.length === 0) {
        return { records: current, changedIds: [], order: [...metadata.order], noCommit: true };
      }
      validateDomain(candidate, validator, operation);
      return { records: candidate, changedIds: [...normalized.adds, ...normalized.updates].map(record => record.id).concat(normalized.deletes), order: candidate.map(record => record.id), addRecords: normalized.adds, updateRecords: normalized.updates, deleteIds: normalized.deletes };
    }, authorization);
  }

  function replaceAll(records, { expectedDatasetRevision, authorization } = {}) {
    const operation = "replaceAll";
    requireAuthorization(operation, authorization);
    const candidate = cloneRecords(records, operation);
    if (typeof expectedDatasetRevision !== "string") throw error("EXPECTED_DATASET_REVISION_REQUIRED", operation, "replaceAll requires the expected dataset revision.");
    validateDomain(candidate, validator, operation);
    return write(operation, (current, metadata) => {
      const currentRevision = datasetRevision(current);
      if (currentRevision !== expectedDatasetRevision) throw error("STALE_DATASET", operation, "The Visit Records dataset or its order changed after replacement was prepared.");
      return { records: candidate, changedIds: [...new Set([...current.map(r => r.id), ...candidate.map(r => r.id)])], order: candidate.map(record => record.id) };
    }, authorization);
  }

  function migrationCommit({ records, authority, expectedGeneration, expectedDatasetRevision, expectedAuthorityState, authorization } = {}) {
    let allowed = false;
    try { allowed = authorizeMigration(authorization, "migrationCommit") === true; }
    catch (cause) { throw error("MIGRATION_WRITE_NOT_AUTHORIZED", "migrationCommit", "A coordinated migration capability and active shared write lease are required.", cause); }
    if (!allowed) throw error("MIGRATION_WRITE_NOT_AUTHORIZED", "migrationCommit", "A coordinated migration capability and active shared write lease are required.");
    const suppliedRecords = records === undefined ? undefined : cloneRecords(records, "migrationCommit");
    if (!authority || !Number.isSafeInteger(expectedGeneration) || typeof expectedDatasetRevision !== "string"
      || typeof expectedAuthorityState !== "string") throw error("MIGRATION_TRANSITION_INVALID", "migrationCommit", "A complete expected migration transition is required.");
    const writeOperation = suppliedRecords === undefined ? "migrationCommit" : "replaceAll";
    return write(writeOperation, (current, metadata) => {
      if (metadata.generation !== expectedGeneration || datasetRevision(current) !== expectedDatasetRevision
        || (metadata.authority?.state ?? "UNCLAIMED") !== expectedAuthorityState) {
        throw error("MIGRATION_STALE_STATE", "migrationCommit", "The migration target changed before its authorized transition.");
      }
      const candidate = suppliedRecords ?? current;
      validateDomain(candidate, validator, "migrationCommit");
      return { records: candidate, changedIds: [...new Set([...current.map(row => row.id), ...candidate.map(row => row.id)])],
        order: candidate.map(row => row.id), authority };
    }, authorization, { migration: true });
  }

  async function activateWriter(expected, authorization) {
    requireAuthorization("activateWriter", authorization);
    const exact = (a, b) => areSupportedValuesEqual(a, b, { allowBlob: false, allowNegativeZero: true });
    const sameSnapshot = snapshot => exact(snapshot.records, expected.records) && exact(snapshot.metadata, expected.metadata);
    const before = await readRecoverySnapshot();
    if (!sameSnapshot(before)) throw error("ACTIVATION_STALE", "activateWriter", "IndexedDB changed after activation was confirmed.");
    const verified = normalizeMeta(before.metadata, cloneRecords(before.records, "activateWriter"), "activateWriter");
    if (verified.authority?.state !== "INDEXEDDB_PRIMARY") throw error("ACTIVATION_AUTHORITY_UNPROVEN", "activateWriter", "IndexedDB Primary authority is required.");
    if (own(verified, "writerCompatibility")) {
      requireCompatibleWriter(verified);
      return { activated: false, generation: verified.generation };
    }
    if (verified.generation >= Number.MAX_SAFE_INTEGER) throw error("GENERATION_EXHAUSTED", "activateWriter", "Metadata generation cannot advance.");
    const next = { ...before.metadata, generation: verified.generation + 1, writerCompatibility: WRITER_COMPATIBILITY };
    await new Promise((resolve, reject) => {
      const tx = connection.transaction(WRITE_STORES, "readwrite");
      let failure;
      const rows = tx.objectStore(VISIT_RECORDS_STORE).getAll();
      const meta = tx.objectStore(METADATA_STORE).get(METADATA_KEY);
      const compare = () => {
        if (rows.readyState !== "done" || meta.readyState !== "done") return;
        try {
          if (!sameSnapshot({ records: rows.result, metadata: meta.result })) {
            throw error("ACTIVATION_STALE", "activateWriter", "Physical state changed before activation.");
          }
          tx.objectStore(METADATA_STORE).put(next);
        } catch (cause) { failure = cause; tx.abort(); }
      };
      rows.onsuccess = compare;
      meta.onsuccess = compare;
      tx.oncomplete = resolve;
      tx.onabort = () => reject(failure ?? error("ACTIVATION_ABORTED", "activateWriter", "Activation transaction aborted.", tx.error));
    });
    try {
      const after = await readRecoverySnapshot();
      if (!exact(after.records, before.records) || !exact(after.metadata, next)) throw Error("Activation result differs from its plan.");
    } catch (cause) {
      throw new ManagedIndexedDBRepositoryError("ACTIVATION_READBACK_FAILED", "activateWriter", "Metadata activation committed but readback could not prove the result. Recheck before continuing.", { cause, commitState: IDB_COMMIT_STATES.COMMITTED });
    }
    return { activated: true, generation: next.generation };
  }

  return Object.freeze({
    activateWriter,
    assertWriteAuthority,
    readSnapshot,
    async getAll() { return (await readSnapshot("getAll")).records; },
    async getById(id) {
      if (typeof id !== "string" || !id.trim()) throw error("INVALID_ID", "getById", "A non-empty Visit Record id is required.");
      return (await readSnapshot("getById")).records.find(record => record.id === id) ?? null;
    },
    add(record, options = {}) { return applyChanges({ add: [record] }, options); },
    update(record, options = {}) { return applyChanges({ update: [record] }, options); },
    deleteById(id, options = {}) { return applyChanges({ deleteIds: [id] }, options); },
    applyChanges,
    replaceAll,
    migrationCommit,
    readRecoverySnapshot,
    restoreAuthorized,
    restoreFromError() { return Promise.reject(error("SPECIAL_OPERATION_DEFERRED", "restoreFromError", "IndexedDB-specific ERROR Restore is reserved for Phase 2B.5E.")); },
    maintainLegacy() { return Promise.reject(error("SPECIAL_OPERATION_DEFERRED", "maintainLegacy", "IndexedDB Legacy Maintenance is reserved for Phase 2B.5C/D.")); }
  });
}

