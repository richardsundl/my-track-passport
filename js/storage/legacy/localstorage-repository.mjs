import { areSupportedValuesEqual, cloneSupportedValue, recordRevision, serializeJsonRecords, validateSupportedValue } from "../records/value-snapshot.mjs";
import { isCoordinatedWriteLease, isServiceWriteCapability } from "../records/write-coordinator.mjs";
import { datasetRevision } from "../records/dataset-revision.mjs";

export const VISIT_RECORDS_KEY = "visitRecords";

export const COMMIT_STATES = Object.freeze({ NOT_COMMITTED: "NOT_COMMITTED", COMMITTED: "COMMITTED", UNKNOWN: "UNKNOWN" });

export class VisitRepositoryError extends Error {
  constructor(code, operation, message, { cause, commitState = COMMIT_STATES.NOT_COMMITTED, committed } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "VisitRepositoryError";
    this.code = code;
    this.operation = operation;
    this.commitState = commitState;
    if (commitState !== COMMIT_STATES.UNKNOWN) this.committed = committed ?? commitState === COMMIT_STATES.COMMITTED;
    if (cause !== undefined && this.cause === undefined) this.cause = cause;
  }
}

function validateRecords(records, validator, operation) {
  try { validateSupportedValue(records, { allowBlob: false }); }
  catch (cause) { throw new VisitRepositoryError("INVALID_RECORDS", operation, "Visit Records do not match the supported JSON data contract.", { cause }); }
  if (!Array.isArray(records)) throw new VisitRepositoryError("INVALID_RECORDS", operation, "Visit Records must be an array.");
  const ids = new Set();
  for (const record of records) {
    if (!record || typeof record !== "object" || Array.isArray(record) || typeof record.id !== "string" || !record.id.trim()) {
      throw new VisitRepositoryError("INVALID_RECORD", operation, "Each Visit Record must be an object with a non-empty id.");
    }
    if (ids.has(record.id)) throw new VisitRepositoryError("DUPLICATE_ID", operation, `Duplicate Visit Record id: ${record.id}`);
    ids.add(record.id);
  }
  const before = cloneSupportedValue(records, { allowBlob: false });
  let validationResult;
  try { validationResult = validator(records); }
  catch (cause) { throw new VisitRepositoryError("VALIDATION_FAILED", operation, "Visit Records failed domain validation.", { cause }); }
  if (validationResult && (typeof validationResult === "object" || typeof validationResult === "function")) {
    let then;
    try { then = validationResult.then; } catch (cause) { throw new VisitRepositoryError("VALIDATOR_ASYNC_UNSUPPORTED", operation, "The domain validator must be synchronous.", { cause }); }
    if (typeof then === "function") { Promise.resolve(validationResult).catch(() => {}); throw new VisitRepositoryError("VALIDATOR_ASYNC_UNSUPPORTED", operation, "The domain validator must be synchronous."); }
  }
  if (validationResult === false) throw new VisitRepositoryError("VALIDATION_FAILED", operation, "Visit Records failed domain validation.");
  try { if (!areSupportedValuesEqual(records, before, { allowBlob: false })) throw new Error("validator mutated records"); }
  catch (cause) { throw new VisitRepositoryError("VALIDATOR_MUTATED_DATA", operation, "The domain validator must not mutate Visit Records.", { cause }); }
}

/** Inject storage; construction and module import are side-effect free. */
export function createLocalStorageVisitRecordRepository({
  getStorage,
  validateRecords: validator,
  readWriterMarker = () => null,
  getWriteAuthority = async () => Object.freeze({ state: "UNKNOWN", canWriteBusinessData: false }),
  authorizeWrite = authorization => isServiceWriteCapability(authorization?.capability) && isCoordinatedWriteLease(authorization?.lease)
} = {}) {
  if (typeof getStorage !== "function") throw new TypeError("getStorage must be injected; the repository never reads global LocalStorage implicitly.");
  if (typeof validator !== "function") throw new TypeError("The approved domain validateRecords callback must be injected.");
  if (typeof getWriteAuthority !== "function") throw new TypeError("A live storage-authority reader must be injected; writes fail closed without it.");
  if (typeof authorizeWrite !== "function") throw new TypeError("authorizeWrite must be a function.");

  function requireAuthorization(operation, authorization) {
    let allowed = false;
    try { allowed = authorizeWrite(authorization, operation) === true; }
    catch (cause) { throw new VisitRepositoryError("WRITE_NOT_AUTHORIZED", operation, "Repository writes require a coordinated Service authorization.", { cause }); }
    if (!allowed) throw new VisitRepositoryError("WRITE_NOT_AUTHORIZED", operation, "Repository writes require a coordinated Service authorization.");
  }

  function storage(operation) {
    try {
      const value = getStorage();
      if (!value || typeof value.getItem !== "function" || typeof value.setItem !== "function") throw new TypeError("Injected storage does not implement getItem/setItem.");
      return value;
    } catch (cause) {
      throw new VisitRepositoryError("STORAGE_UNAVAILABLE", operation, "The injected LocalStorage is unavailable.", { cause });
    }
  }

  async function assertWriteAuthority(operation, authorization) {
    let evidence;
    try { evidence = await getWriteAuthority(Object.freeze({ operation, authorization })); }
    catch (cause) {
      throw new VisitRepositoryError("LOCAL_AUTHORITY_UNAVAILABLE", operation,
        "The current storage authority could not be verified; the LocalStorage write was not started.",
        { cause, commitState: COMMIT_STATES.NOT_COMMITTED });
    }
    if (evidence?.state !== "LOCAL_PRIMARY" || evidence?.canWriteBusinessData !== true) {
      throw new VisitRepositoryError("LOCAL_STORAGE_NOT_PRIMARY", operation,
        `The current storage state is ${String(evidence?.state || "UNKNOWN")}; the LocalStorage write was not started. Re-identify the source before continuing.`,
        { commitState: COMMIT_STATES.NOT_COMMITTED });
    }
    return evidence;
  }

  async function readInitializationSnapshot(operation = "readInitializationSnapshot") {
    const store = storage(operation);
    let raw;
    try { raw = store.getItem(VISIT_RECORDS_KEY); }
    catch (cause) { throw new VisitRepositoryError("READ_FAILED", operation, "Could not read Visit Records.", { cause }); }
    if (raw === null) return Object.freeze({ records: [], keyPresent: false, raw: null });
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch (cause) { const error = new VisitRepositoryError("INVALID_JSON", operation, "Stored Visit Records contain invalid JSON.", { cause }); error.raw = raw; throw error; }
    try {
      validateSupportedValue(parsed, { allowBlob: false });
      if (!Array.isArray(parsed)) throw new TypeError("Visit Records must be an array.");
      return Object.freeze({ records: cloneSupportedValue(parsed, { allowBlob: false }), keyPresent: true, raw });
    } catch (cause) {
      const error = new VisitRepositoryError("INVALID_STORED_STRUCTURE", operation, "Stored Visit Records do not have a supported JSON array structure.", { cause });
      error.raw = raw;
      throw error;
    }
  }

  async function readSnapshot(operation = "readSnapshot") {
    const snapshot = await readInitializationSnapshot(operation);
    validateRecords(snapshot.records, validator, operation);
    return snapshot;
  }

  async function readAll(operation = "getAll") { return (await readSnapshot(operation)).records; }

  async function commit(records, operation, changedIds, expectedRaw) {
    const marker = readWriterMarker();
    await assertWriteAuthority(operation);
    if (readWriterMarker() !== marker) throw new VisitRepositoryError("STORAGE_AUTHORITY_CHANGED", operation, "The LocalStorage writer marker changed before the write.");
    validateRecords(records, validator, operation);
    let serialized;
    try { serialized = serializeJsonRecords(records); }
    catch (cause) { throw new VisitRepositoryError("UNSUPPORTED_PERSISTED_VALUE", operation, "Visit Records cannot be represented losslessly in LocalStorage JSON.", { cause }); }
    let resultRecords;
    try { resultRecords = cloneSupportedValue(records, { allowBlob: false }); }
    catch (cause) { throw new VisitRepositoryError("RESULT_PREPARATION_FAILED", operation, "The commit result could not be prepared before writing.", { cause }); }
    const store = storage(operation);
    let prior;
    try { prior = store.getItem(VISIT_RECORDS_KEY); }
    catch (cause) { throw new VisitRepositoryError("READ_FAILED", operation, "Could not verify the current Visit Records before writing.", { cause }); }
    if (expectedRaw !== undefined && prior !== expectedRaw) {
      const missing = prior === null && expectedRaw !== null;
      throw new VisitRepositoryError(missing ? "BUSINESS_KEY_MISSING" : "STORAGE_SNAPSHOT_CHANGED", operation, missing
        ? "The visitRecords key disappeared before the coordinated write; no replacement was written."
        : "The Visit Records source changed before the coordinated write; no replacement was written.");
    }
    try {
      store.setItem(VISIT_RECORDS_KEY, serialized);
    } catch (cause) {
      let after;
      try { after = store.getItem(VISIT_RECORDS_KEY); }
      catch (readCause) {
        const combinedCause = new AggregateError([cause, readCause], "The setItem error and verification read error were both observed.");
        throw new VisitRepositoryError("COMMIT_OUTCOME_UNKNOWN", operation, "The storage write threw and its outcome could not be verified.", { cause: combinedCause, commitState: COMMIT_STATES.UNKNOWN });
      }
      if (after === prior) throw new VisitRepositoryError("PERSISTENCE_FAILED", operation, "The storage write failed; the prior value remains stored.", { cause, commitState: COMMIT_STATES.NOT_COMMITTED });
      if (after === serialized) {
        return Object.freeze({ commitState: COMMIT_STATES.COMMITTED, committed: true, operation, changedIds: Object.freeze([...changedIds]), records: resultRecords, warning: new VisitRepositoryError("WRITE_THREW_AFTER_COMMIT", operation, "Storage contains the candidate although setItem threw.", { cause, commitState: COMMIT_STATES.COMMITTED }) });
      }
      throw new VisitRepositoryError("COMMIT_OUTCOME_UNKNOWN", operation, "The storage write threw and storage differs from both the prior and candidate values.", { cause, commitState: COMMIT_STATES.UNKNOWN });
    }
    let after;
    try { after = store.getItem(VISIT_RECORDS_KEY); }
    catch (cause) { throw new VisitRepositoryError("COMMIT_OUTCOME_UNKNOWN", operation, "Storage accepted setItem, but its result could not be verified.", { cause, commitState: COMMIT_STATES.UNKNOWN }); }
    if (after !== serialized) {
      throw new VisitRepositoryError("COMMIT_OUTCOME_UNKNOWN", operation, "Storage returned from setItem without retaining the exact candidate; the outcome cannot be safely inferred.", { commitState: COMMIT_STATES.UNKNOWN });
    }
    return Object.freeze({ commitState: COMMIT_STATES.COMMITTED, committed: true, operation, changedIds: Object.freeze([...changedIds]), records: resultRecords });
  }

  async function applyChanges(changeSet, { expectedRevisions, expectedRaw, authorization } = {}) {
    const operation = "applyChanges";
    requireAuthorization(operation, authorization);
    await assertWriteAuthority(operation, authorization);
    if (!changeSet || typeof changeSet !== "object" || Array.isArray(changeSet)) throw new VisitRepositoryError("INVALID_CHANGESET", operation, "A change set object is required.");
    let adds;
    let updates;
    let deleteIds;
    let revisions;
    try {
      validateSupportedValue(changeSet, { allowBlob: false });
      const allowedKeys = new Set(["add", "update", "deleteIds"]);
      if (Object.keys(changeSet).some(key => !allowedKeys.has(key))) throw new TypeError("Change set contains an unsupported property.");
      adds = cloneSupportedValue(changeSet.add ?? [], { allowBlob: false });
      updates = cloneSupportedValue(changeSet.update ?? [], { allowBlob: false });
      deleteIds = cloneSupportedValue(changeSet.deleteIds ?? [], { allowBlob: false });
      revisions = expectedRevisions === undefined ? undefined : cloneSupportedValue(expectedRevisions, { allowBlob: false });
    } catch (cause) {
      throw new VisitRepositoryError("UNSUPPORTED_CHANGE_VALUE", operation, "Change values are not losslessly representable in LocalStorage JSON.", { cause });
    }
    if (!Array.isArray(adds) || !Array.isArray(updates) || !Array.isArray(deleteIds)) throw new VisitRepositoryError("INVALID_CHANGESET", operation, "add, update, and deleteIds must be arrays.");
    const touched = new Set();
    const touch = id => {
      if (typeof id !== "string" || !id.trim()) throw new VisitRepositoryError("INVALID_ID", operation, "Every change requires a non-empty id.");
      if (touched.has(id)) throw new VisitRepositoryError("CONFLICTING_CHANGES", operation, `More than one change targets ${id}.`);
      touched.add(id);
    };
    for (const record of adds) { if (!record || typeof record !== "object") throw new VisitRepositoryError("INVALID_RECORD", operation, "Added records must be objects."); touch(record.id); }
    for (const record of updates) { if (!record || typeof record !== "object") throw new VisitRepositoryError("INVALID_RECORD", operation, "Updated records must be objects."); touch(record.id); }
    for (const id of deleteIds) touch(id);

    const sourceSnapshot = await readSnapshot(operation);
    if (expectedRaw !== undefined && sourceSnapshot.raw !== expectedRaw) {
      const missing = sourceSnapshot.raw === null && expectedRaw !== null;
      throw new VisitRepositoryError(missing ? "BUSINESS_KEY_MISSING" : "STORAGE_SNAPSHOT_CHANGED", operation, missing
        ? "The visitRecords key is missing; no replacement was written."
        : "The Visit Records source changed before this operation; no replacement was written.");
    }
    const current = sourceSnapshot.records;
    const byId = new Map(current.map(record => [record.id, record]));
    for (const record of adds) if (byId.has(record.id)) throw new VisitRepositoryError("DUPLICATE_ID", operation, `Visit Record ${record.id} already exists.`);
    for (const record of updates) if (!byId.has(record.id)) throw new VisitRepositoryError("RECORD_NOT_FOUND", operation, `Cannot update missing Visit Record ${record.id}.`);
    for (const id of deleteIds) if (!byId.has(id)) throw new VisitRepositoryError("RECORD_NOT_FOUND", operation, `Cannot delete missing Visit Record ${id}.`);
    if ([...updates.map(record => record.id), ...deleteIds].length && revisions === undefined) {
      throw new VisitRepositoryError("EXPECTED_REVISION_REQUIRED", operation, "Updates and deletes require an expected revision at the Repository boundary.");
    }
    if (revisions !== undefined) {
      if (!revisions || typeof revisions !== "object" || Array.isArray(revisions)) throw new VisitRepositoryError("INVALID_EXPECTED_REVISIONS", operation, "expectedRevisions must be an object keyed by Visit Record id.");
      for (const id of [...updates.map(record => record.id), ...deleteIds]) {
        if (!Object.hasOwn(revisions, id) || typeof revisions[id] !== "string" || recordRevision(byId.get(id)) !== revisions[id]) {
          throw new VisitRepositoryError("STALE_RECORD", operation, `Visit Record ${id} changed since the command was prepared.`);
        }
      }
    }

    const candidate = current.filter(record => !deleteIds.includes(record.id)).map(record => {
      const replacement = updates.find(updated => updated.id === record.id);
      return replacement ? cloneSupportedValue(replacement, { allowBlob: false }) : record;
    });
    for (const record of adds) candidate.push(cloneSupportedValue(record, { allowBlob: false }));
    validateRecords(candidate, validator, operation);
    if (touched.size === 0) return Object.freeze({ commitState: COMMIT_STATES.NOT_COMMITTED, committed: false, operation, changedIds: Object.freeze([]), records: current });
    return commit(candidate, operation, touched, expectedRaw);
  }

  return Object.freeze({
    readSnapshot: () => readSnapshot("readSnapshot"),
    /** Re-evaluates live source evidence; called by Service inside the shared write lock. */
    assertWriteAuthority: ({ operation = "write", authorization } = {}) => assertWriteAuthority(operation, authorization),
    readInitializationSnapshot,
    getAll: () => readAll("getAll"),
    async getById(id) {
      if (typeof id !== "string" || !id.trim()) throw new VisitRepositoryError("INVALID_ID", "getById", "A non-empty id is required.");
      return (await readAll("getById")).find(record => record.id === id) ?? null;
    },
    async add(record, options = {}) { return applyChanges({ add: [record] }, options); },
    async update(record, options = {}) { return applyChanges({ update: [record] }, options); },
    async deleteById(id, options = {}) { return applyChanges({ deleteIds: [id] }, options); },
    async replaceAll(records, { authorization, expectedDatasetRevision, expectedRaw } = {}) {
      requireAuthorization("replaceAll", authorization);
      await assertWriteAuthority("replaceAll", authorization);
      if (!Array.isArray(records)) throw new VisitRepositoryError("INVALID_RECORDS", "replaceAll", "replaceAll requires an array.");
      let owned;
      try { owned = cloneSupportedValue(records, { allowBlob: false }); }
      catch (cause) { throw new VisitRepositoryError("UNSUPPORTED_CHANGE_VALUE", "replaceAll", "Replacement records are not losslessly representable in LocalStorage JSON.", { cause }); }
      const sourceSnapshot = await readSnapshot("replaceAll");
      if (expectedRaw !== undefined && sourceSnapshot.raw !== expectedRaw) {
        const missing = sourceSnapshot.raw === null && expectedRaw !== null;
        throw new VisitRepositoryError(missing ? "BUSINESS_KEY_MISSING" : "STORAGE_SNAPSHOT_CHANGED", "replaceAll", missing
          ? "The visitRecords key is missing; no replacement was written."
          : "The Visit Records source changed before replacement; confirmation is required again.");
      }
      const existing = sourceSnapshot.records;
      if (typeof expectedDatasetRevision !== "string" || datasetRevision(existing) !== expectedDatasetRevision) {
        throw new VisitRepositoryError("STALE_DATASET", "replaceAll", "The source dataset changed after replacement was confirmed; confirmation is required again.");
      }
      const ids = new Set([...existing, ...owned].filter(Boolean).map(record => record.id));
      return commit(owned, "replaceAll", ids, expectedRaw);
    },
    async restoreFromError({ candidate, originalRaw, authorization } = {}) {
      const operation = "restoreFromError";
      requireAuthorization(operation, authorization);
      await assertWriteAuthority(operation, authorization);
      if (typeof originalRaw !== "string") throw new VisitRepositoryError("RECOVERY_SNAPSHOT_INVALID", operation, "A readable original storage snapshot is required.");
      let currentRaw;
      try { currentRaw = storage(operation).getItem(VISIT_RECORDS_KEY); }
      catch (cause) { throw new VisitRepositoryError("RECOVERY_SNAPSHOT_READ_FAILED", operation, "Could not verify the original Visit Records before recovery.", { cause }); }
      if (currentRaw === null || currentRaw !== originalRaw) throw new VisitRepositoryError("RECOVERY_SNAPSHOT_CHANGED", operation, "The original Visit Records value changed or is missing; no replacement was written.");
      let owned;
      try { owned = cloneSupportedValue(candidate, { allowBlob: false }); }
      catch (cause) { throw new VisitRepositoryError("RECOVERY_CANDIDATE_INVALID", operation, "The recovery candidate is not supported.", { cause }); }
      validateRecords(owned, validator, operation);
      const ids = new Set(owned.map(record => record.id));
      return commit(owned, operation, ids, originalRaw);
    },
    async maintainLegacy({ candidate, originalRaw, authorization } = {}) {
      const operation = "maintainLegacy";
      requireAuthorization(operation, authorization);
      await assertWriteAuthority(operation, authorization);
      if (typeof originalRaw !== "string") throw new VisitRepositoryError("LEGACY_SOURCE_INVALID", operation, "A readable legacy source snapshot is required.");
      const store = storage(operation);
      let currentRaw;
      try { currentRaw = store.getItem(VISIT_RECORDS_KEY); }
      catch (cause) { throw new VisitRepositoryError("LEGACY_SOURCE_READ_FAILED", operation, "Could not verify legacy source data.", { cause }); }
      if (currentRaw !== originalRaw) throw new VisitRepositoryError("LEGACY_SOURCE_CHANGED", operation, "Legacy source data changed; maintenance was not started.");
      let owned;
      try { owned = cloneSupportedValue(candidate, { allowBlob: false }); validateRecords(owned, validator, operation); }
      catch (cause) { throw new VisitRepositoryError("LEGACY_CANDIDATE_INVALID", operation, "Migrated legacy data failed validation.", { cause }); }
      let existingBackup;
      try { existingBackup = store.getItem("visitRecords_v13_backup"); }
      catch (cause) { throw new VisitRepositoryError("LEGACY_BACKUP_READ_FAILED", operation, "Could not inspect the historical backup; primary data was not changed.", { cause }); }
      if (existingBackup !== null && existingBackup !== originalRaw) throw new VisitRepositoryError("LEGACY_BACKUP_CONFLICT", operation, "A different historical backup already exists; it was not overwritten.");
      if (existingBackup === null) {
        try { store.setItem("visitRecords_v13_backup", originalRaw); }
        catch (cause) {
          let after;
          try { after = store.getItem("visitRecords_v13_backup"); }
          catch (readCause) { throw new VisitRepositoryError("LEGACY_BACKUP_OUTCOME_UNKNOWN", operation, "Backup write failed and its result could not be verified; primary data was not changed.", { cause: new AggregateError([cause, readCause]), commitState: COMMIT_STATES.UNKNOWN }); }
          if (after !== originalRaw) throw new VisitRepositoryError("LEGACY_BACKUP_FAILED", operation, "The original data backup was not verified; primary data was not changed.", { cause });
        }
        let verifiedBackup;
        try { verifiedBackup = store.getItem("visitRecords_v13_backup"); }
        catch (cause) { throw new VisitRepositoryError("LEGACY_BACKUP_VERIFY_FAILED", operation, "Could not verify the original data backup; primary data was not changed.", { cause }); }
        if (verifiedBackup !== originalRaw) throw new VisitRepositoryError("LEGACY_BACKUP_VERIFY_FAILED", operation, "The original data backup did not match; primary data was not changed.");
      }
      let sourceAfterBackup;
      try { sourceAfterBackup = store.getItem(VISIT_RECORDS_KEY); }
      catch (cause) { throw new VisitRepositoryError("LEGACY_SOURCE_RECHECK_FAILED", operation, "Could not recheck source after backup; primary data was not changed.", { cause }); }
      if (sourceAfterBackup !== originalRaw) throw new VisitRepositoryError("LEGACY_SOURCE_CHANGED", operation, "Legacy source changed after backup; the backup was retained and primary data was not changed.");
      const ids = new Set(owned.map(record => record.id));
      let result;
      try { result = await commit(owned, operation, ids, originalRaw); }
      catch (cause) {
        const error = new VisitRepositoryError("LEGACY_PRIMARY_WRITE_FAILED", operation, "The original data backup was verified, but the primary Visit Records write did not complete normally.", { cause, commitState: cause?.commitState ?? COMMIT_STATES.UNKNOWN });
        error.backupState = "VERIFIED";
        throw error;
      }
      return Object.freeze({ ...result, backupState: "VERIFIED" });
    },
    applyChanges
  });
}



