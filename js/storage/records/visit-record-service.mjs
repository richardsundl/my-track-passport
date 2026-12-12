import { createCompetitionEventDomain } from "../../visits/competition-event-domain.mjs";
import { createGlobalTimeConflictDomain } from "../../visits/global-time-conflict-domain.mjs";
import { assertActiveRestoreTicket } from "../recovery/json-workflows.mjs";
import { createExtraRunDomain } from "../../visits/extra-run-domain.mjs";
import { createTrainingTime } from "../../visits/training-time.mjs";
import { areSupportedValuesEqual, cloneSupportedValue, createImmutableSnapshot, recordRevision } from "./value-snapshot.mjs";
import { COMMIT_STATES } from "../legacy/localstorage-repository.mjs";
import { datasetRevision } from "./dataset-revision.mjs";
import { createServiceWriteCapability, createWriteCoordinator } from "./write-coordinator.mjs";
import { createRecoveryWriteCapability } from "../recovery/recovery-write-capability.mjs";

export class VisitServiceError extends Error {
  constructor(code, message, { cause, commitState = COMMIT_STATES.NOT_COMMITTED, committed, result, blockedByCommitState, cacheState, backupState } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "VisitServiceError"; this.code = code; this.commitState = commitState;
    if (commitState !== COMMIT_STATES.UNKNOWN) this.committed = committed ?? commitState === COMMIT_STATES.COMMITTED;
    if (result) this.result = result;
    if (blockedByCommitState) this.blockedByCommitState = blockedByCommitState;
    if (cacheState) this.cacheState = cacheState;
    if (backupState) this.backupState = backupState;
    if (cause !== undefined && this.cause === undefined) this.cause = cause;
  }
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    if (typeof Blob !== "undefined" && value instanceof Blob) throw new TypeError("Blob commands require the deferred asynchronous content-revision contract.");
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}
const fingerprint = value => JSON.stringify(canonical(value));

function validate(records, validator, operation, useBusinessError = false) {
  let before, result;
  try { before = cloneSupportedValue(records, { allowBlob: true }); result = validator(records); }
  catch (cause) {
    const code = useBusinessError && cause?.code ? cause.code : "VALIDATION_FAILED";
    const message = useBusinessError && cause?.message ? cause.message : `${operation} was rejected before persistence.`;
    throw new VisitServiceError(code, message, { cause });
  }
  if (result && typeof result.then === "function") { Promise.resolve(result).catch(() => {}); throw new VisitServiceError("VALIDATOR_ASYNC_UNSUPPORTED", "The domain validator must be synchronous."); }
  if (result === false || (useBusinessError && result !== true)) throw new VisitServiceError("VALIDATION_FAILED", `${operation} was rejected before persistence.`);
  try { if (!areSupportedValuesEqual(records, before, { allowBlob: true })) throw new Error("validator mutated candidate"); }
  catch (cause) { throw new VisitServiceError("VALIDATOR_MUTATED_DATA", "The domain validator must be side-effect free.", { cause }); }
}

function changedIds(current, candidate) {
  const a = new Map(current.map(record => [record.id, record])); const b = new Map(candidate.map(record => [record.id, record]));
  return [...new Set([...a.keys(), ...b.keys()])].filter(id => !a.has(id) || !b.has(id) || !areSupportedValuesEqual(a.get(id), b.get(id), { allowBlob: true }));
}

/** A managed service. Every mutation revalidates its selected source within the FIFO/Web Lock critical section. */
export function createVisitRecordService({ repository, cache, validateRecords: validateDomainRecords, validateWriteRecord, trainingTime = createTrainingTime(), competitionEvents = createCompetitionEventDomain(), extraRuns, coordinator = createWriteCoordinator(), mutationsEnabled = true, allowedOperations, onSpecialCommit = () => {}, authorizeSpecialOperation = () => false, verifyRecoveryAuthority = null } = {}) {
  if (!repository || !cache || typeof validateDomainRecords !== "function") throw new TypeError("repository, cache and validateRecords are required.");
  const extraDomain = extraRuns ?? createExtraRunDomain({ trainingTime });
  function validateRecords(records) {
    const result = validateDomainRecords(records);
    if (result !== false && typeof result?.then !== "function") extraDomain.validateRecords(records);
    return result;
  }
  if (validateWriteRecord !== undefined && typeof validateWriteRecord !== "function") throw new TypeError("validateWriteRecord must be a function.");
  if (!coordinator || typeof coordinator.submitWrite !== "function") throw new TypeError("A write coordinator is required.");
  if (typeof mutationsEnabled !== "boolean") throw new TypeError("mutationsEnabled must be a boolean.");
  const mutationNames = ["add", "update", "deleteById", "applyChanges", "replaceAll", "restoreFromError", "maintainLegacy"];
  if (allowedOperations !== undefined && (!Array.isArray(allowedOperations) || allowedOperations.some(name => !mutationNames.includes(name)) || new Set(allowedOperations).size !== allowedOperations.length)) throw new TypeError("allowedOperations must be a unique list of supported mutation names.");
  const allowedMutationOperations = new Set(mutationsEnabled ? (allowedOperations ?? mutationNames) : []);
  const capability = createServiceWriteCapability();
  const recoveryCapability = createRecoveryWriteCapability();
  if (typeof cache.claimController !== "function") throw new TypeError("Cache must expose its one-time Service controller claim.");
  const cacheControl = cache.claimController();
  let invalidationSequence = 0;
  let committedDatasetRevision = null;
  let pauseState = null;
  let lastKeyPresent = null;
  let externalIntegrityIssue = null;
  let unresolvedUnknownHistory = false;

  const cacheState = () => cache.getState();
  function markExternalStorageIssue(code, message) {
    externalIntegrityIssue = Object.freeze({ code, message });
    if (!pauseState) {
      try { cacheControl.setOperationState("CACHE_INVALIDATED"); } catch { /* retain the integrity issue */ }
    }
    notifyCommitted("external-integrity-issue");
  }
  async function assertCurrentWriteAuthority(operation, lease) {
    if (typeof repository.assertWriteAuthority !== "function") return;
    try {
      await repository.assertWriteAuthority({ operation, authorization: { capability, lease } });
    } catch (cause) {
      if (["LOCAL_STORAGE_NOT_PRIMARY", "LOCAL_AUTHORITY_UNAVAILABLE", "STORAGE_AUTHORITY_CHANGED"].includes(cause?.code)) {
        markExternalStorageIssue("STORAGE_AUTHORITY_CHANGED", "The selected LocalStorage source is no longer confirmed primary. This page's Cache was invalidated; re-identify the source before continuing.");
        throw new VisitServiceError("STORAGE_AUTHORITY_CHANGED", "The storage source could not be verified. The operation did not complete.", { cause, commitState: COMMIT_STATES.NOT_COMMITTED, cacheState: cacheState().operation });
      }
      throw cause;
    }
  }
  async function readCurrentSnapshot(operation) {
    const snapshot = typeof repository.readSnapshot === "function"
      ? await repository.readSnapshot(operation)
      : { records: await repository.getAll(), keyPresent: null, raw: undefined };
    if (snapshot.keyPresent === false && lastKeyPresent === true) {
      markExternalStorageIssue("EXTERNAL_STORAGE_KEY_MISSING", "The visitRecords key disappeared while the application was open; the previous trusted Cache was retained.");
      throw new VisitServiceError("EXTERNAL_STORAGE_KEY_MISSING", "The visitRecords key is missing. No empty array was used and no write was made.", { cacheState: cacheState().operation });
    }
    return snapshot;
  }
  function ensureReadable(operation) {
    const current = cacheState();
    const coordinated = coordinator.getStatus();
    if (externalIntegrityIssue) throw new VisitServiceError("EXTERNAL_STORAGE_REVIEW_REQUIRED", "Visit Records storage changed unexpectedly. Inspect the stored data before continuing.", { cacheState: current.operation, cause: externalIntegrityIssue });
    if (pauseState || coordinated.paused || ["COMMIT_UNKNOWN", "CACHE_STALE"].includes(current.operation)) {
      const blocked = pauseState?.commitState ?? coordinated.blockedByCommitState ?? (current.operation === "COMMIT_UNKNOWN" ? COMMIT_STATES.UNKNOWN : COMMIT_STATES.COMMITTED);
      const code = blocked === COMMIT_STATES.UNKNOWN ? "COMMIT_UNKNOWN_PAUSED" : "COMMITTED_CACHE_STALE";
      throw new VisitServiceError(code, `${operation} is unavailable until the committed state is explicitly reconciled.`, { blockedByCommitState: blocked, cacheState: current.operation });
    }
    if (["CACHE_INVALIDATED", "RELOADING"].includes(current.operation)) {
      throw new VisitServiceError("CACHE_REFRESH_IN_PROGRESS", `${operation} is temporarily unavailable while Cache is ${current.operation}; retry after the automatic refresh completes.`, { cacheState: current.operation });
    }
    if (current.state !== "READY") throw new VisitServiceError("VISIT_RECORDS_NOT_READY", `${operation} is unavailable while Visit Records are ${current.state}.`);
  }
  function requireReadyForMutation(operation) {
    const current = cacheState();
    const coordinated = coordinator.getStatus();
    if (externalIntegrityIssue) throw new VisitServiceError("EXTERNAL_STORAGE_REVIEW_REQUIRED", "Visit Records storage changed unexpectedly. Inspect the stored data before continuing.", { cacheState: current.operation, cause: externalIntegrityIssue });
    if (pauseState || coordinated.paused || ["COMMIT_UNKNOWN", "CACHE_STALE"].includes(current.operation)) {
      const blocked = pauseState?.commitState ?? coordinated.blockedByCommitState ?? (current.operation === "COMMIT_UNKNOWN" ? COMMIT_STATES.UNKNOWN : COMMIT_STATES.COMMITTED);
      const code = blocked === COMMIT_STATES.UNKNOWN ? "COMMIT_UNKNOWN_PAUSED" : "COMMITTED_CACHE_STALE";
      throw new VisitServiceError(code, `${operation} is paused pending explicit reconciliation.`, { blockedByCommitState: blocked, cacheState: current.operation });
    }
    if (current.operation === "RELOADING") throw new VisitServiceError("CACHE_REFRESH_IN_PROGRESS", `${operation} is waiting for the automatic Cache refresh to complete.`, { cacheState: current.operation });
    if (current.state !== "READY") throw new VisitServiceError("VISIT_RECORDS_NOT_READY", `${operation} is unavailable while Visit Records are ${current.state}.`);
    if (!["IDLE", "WRITING", "CACHE_INVALIDATED"].includes(current.operation)) throw new VisitServiceError("VISIT_RECORDS_NOT_READY", `${operation} is unavailable while Cache is ${current.operation}.`);
  }

  async function initialize() {
    cacheControl.beginLoading();
    try {
      const snapshot = typeof repository.readSnapshot === "function" ? await repository.readSnapshot("Initialization") : { records: await repository.getAll(), keyPresent: null };
      const records = snapshot.records;
      lastKeyPresent = snapshot.keyPresent;
      validate(records, validateRecords, "Initialization");
      cacheControl.markReady(records); committedDatasetRevision = recordRevision(records); return cache.getState();
    } catch (error) { cacheControl.markError(error); throw error; }
  }

  function pause(commitState, reason) {
    if (commitState === COMMIT_STATES.UNKNOWN) unresolvedUnknownHistory = true;
    pauseState = Object.freeze({ commitState, reason: String(reason || "Explicit reconciliation is required.") });
    coordinator.pause(pauseState.reason, commitState);
    try { cacheControl.setOperationState(commitState === COMMIT_STATES.UNKNOWN ? "COMMIT_UNKNOWN" : "CACHE_STALE"); } catch { /* preserve primary failure */ }
  }

  function makeResult(commitState, stage, changed, extra = {}) {
    return Object.freeze({ commitState, committed: commitState === COMMIT_STATES.COMMITTED, stage, cachePublished: stage === "COMMITTED_CACHE_PUBLISHED", uiRefresh: "pending", changedIds: Object.freeze([...changed]), ...extra });
  }
  function notifyCommitted(reason) {
    for (const listener of listeners) {
      try { listener(Object.freeze({ type: reason, revision: committedDatasetRevision })); } catch { /* observers cannot change commit outcome */ }
    }
  }

  async function commit(operation, plan, lease, { recoverFromError = false } = {}) {
    validate(plan.candidate, validateRecords, operation);
    if (["replaceAll", "restoreFromError", "maintainLegacy"].includes(operation)) {
      requireConflictFree(plan.candidate);
    } else if (plan.writeRecords?.length) {
      const proposedIds = new Set(plan.writeRecords.map(record => record.id));
      requireConflictFree(plan.writeRecords, plan.candidate.filter(record => !proposedIds.has(record.id)));
    }
    let prepared;
    try { prepared = cacheControl.prepare(plan.candidate); }
    catch (cause) { throw new VisitServiceError("CACHE_PREPARATION_FAILED", `${operation} could not prepare Cache before storage write.`, { cause }); }
    let stored;
    try { stored = await plan.repositoryCall({ capability, lease }); }
    catch (cause) {
      if (["LOCAL_STORAGE_NOT_PRIMARY", "LOCAL_AUTHORITY_UNAVAILABLE", "STORAGE_AUTHORITY_CHANGED"].includes(cause?.code)) {
        markExternalStorageIssue("STORAGE_AUTHORITY_CHANGED", "The selected LocalStorage source ceased to be primary before persistence; no candidate was written and the old Cache was invalidated.");
      } else if (cause?.code === "BUSINESS_KEY_MISSING") {
        markExternalStorageIssue("EXTERNAL_STORAGE_KEY_MISSING", "The visitRecords key disappeared before the coordinated write; the previous trusted Cache was retained.");
      } else if (cause?.code === "STORAGE_SNAPSHOT_CHANGED") {
        markExternalStorageIssue("EXTERNAL_STORAGE_CHANGED", "Visit Records changed outside the expected snapshot before the coordinated write; no candidate was written.");
      }
      const state = cause?.commitState === COMMIT_STATES.COMMITTED || cause?.committed === true ? COMMIT_STATES.COMMITTED
        : cause?.commitState === COMMIT_STATES.NOT_COMMITTED ? COMMIT_STATES.NOT_COMMITTED : COMMIT_STATES.UNKNOWN;
      const integrityFailure = cause?.code === "COMMITTED_DATA_INTEGRITY_FAILURE";
      if (state !== COMMIT_STATES.NOT_COMMITTED) pause(state, integrityFailure
        ? `${operation} committed a transaction whose persisted records and metadata may be inconsistent; explicit reconciliation is required.`
        : `${operation} repository outcome requires explicit reconciliation.`);
      const message = integrityFailure
        ? `${operation} transaction committed, but record/metadata integrity could not be confirmed. The candidate Cache was not published and writes are paused pending explicit reconciliation.`
        : `${operation} did not publish a new Cache snapshot.`;
      throw new VisitServiceError(cause?.code || "PERSISTENCE_FAILED", message, { cause, commitState: state, backupState: cause?.backupState });
    }
    let state;
    let statusDescriptor;
    try { statusDescriptor = stored && Object.getOwnPropertyDescriptor(stored, "commitState"); }
    catch (cause) {
      pause(COMMIT_STATES.UNKNOWN, `${operation} returned an unreadable commit result.`);
      throw new VisitServiceError("INVALID_COMMIT_RESULT", `${operation} result does not establish whether storage committed.`, { commitState: COMMIT_STATES.UNKNOWN, cause });
    }
    state = statusDescriptor && Object.hasOwn(statusDescriptor, "value") ? statusDescriptor.value : null;
    if (state === COMMIT_STATES.UNKNOWN || !Object.values(COMMIT_STATES).includes(state)) {
      pause(COMMIT_STATES.UNKNOWN, `${operation} returned no definitive commit state.`);
      throw new VisitServiceError("INVALID_COMMIT_RESULT", `${operation} result does not establish whether storage committed.`, { commitState: COMMIT_STATES.UNKNOWN, cause: new TypeError("Repository must return an own data property: NOT_COMMITTED, COMMITTED, or UNKNOWN.") });
    }
    if (state === COMMIT_STATES.NOT_COMMITTED) {
      const committed = Object.getOwnPropertyDescriptor(stored, "committed");
      if (committed && (!Object.hasOwn(committed, "value") || committed.value !== false)) {
        pause(COMMIT_STATES.UNKNOWN, `${operation} returned contradictory commit indicators.`);
        throw new VisitServiceError("COMMIT_RESULT_CONTRADICTION", "Repository returned contradictory commit indicators.", { commitState: COMMIT_STATES.UNKNOWN });
      }
      return makeResult(state, "NOT_COMMITTED", plan.changedIds);
    }
    if (state === COMMIT_STATES.COMMITTED) lastKeyPresent = true;
    let publishing = false;
    try {
      const committed = Object.getOwnPropertyDescriptor(stored, "committed");
      if (committed && Object.hasOwn(committed, "value") && committed.value !== true) throw new TypeError("Contradictory committed result.");
      const rows = Object.getOwnPropertyDescriptor(stored, "records");
      if (!rows || !Object.hasOwn(rows, "value")) throw new TypeError("Committed records must be an own data property.");
      if (!Array.isArray(rows.value) || !areSupportedValuesEqual(rows.value, prepared, { allowBlob: true })) throw new VisitServiceError("COMMITTED_RESULT_MISMATCH", "Repository committed rows that differ from the prepared Cache snapshot.", { commitState: COMMIT_STATES.COMMITTED });
      if (trainingTime) {
        let persisted;
        try {
          persisted = await readCurrentSnapshot(`${operation} post-commit verification`);
          validate(persisted.records, validateRecords, `${operation} post-commit verification`);
        } catch (cause) {
          throw new VisitServiceError("COMMITTED_READBACK_FAILED", "The committed records could not be read and validated; Cache remains unpublished.", { cause, commitState: COMMIT_STATES.COMMITTED });
        }
        if (!areSupportedValuesEqual(persisted.records, prepared, { allowBlob: true })) {
          throw new VisitServiceError("COMMITTED_READBACK_MISMATCH", "Persisted records differ from the planned commit; Cache remains unpublished.", { commitState: COMMIT_STATES.COMMITTED });
        }
      }
      publishing = true;
      if (recoverFromError) cacheControl.recoverReady(prepared);
      else cacheControl.publishPrepared(prepared);
      committedDatasetRevision = recordRevision(rows.value);
      if (recoverFromError) onSpecialCommit(rows.value, operation);
      notifyCommitted("commit");
      const resultExtra = { recordCount: rows.value.length };
      if (operation === "maintainLegacy") {
        const backupState = Object.getOwnPropertyDescriptor(stored, "backupState");
        if (!backupState || !Object.hasOwn(backupState, "value") || backupState.value !== "VERIFIED") throw new TypeError("Legacy operation did not prove its original backup was verified.");
        resultExtra.backupState = backupState.value;
      }
      return makeResult(COMMIT_STATES.COMMITTED, "COMMITTED_CACHE_PUBLISHED", plan.changedIds, resultExtra);
    } catch (cause) {
      pause(COMMIT_STATES.COMMITTED, `${operation} committed but Cache publication/verification failed.`);
      throw new VisitServiceError(cause?.code || (publishing ? "COMMITTED_CACHE_PUBLISH_FAILED" : "COMMITTED_RESULT_PROCESSING_FAILED"), `${operation} committed; the Cache cannot be treated as current.`, { cause, commitState: COMMIT_STATES.COMMITTED, result: makeResult(COMMIT_STATES.COMMITTED, "COMMITTED_CACHE_FAILED", plan.changedIds) });
    }
  }

  function submit(operation, command, build, options = {}) {
    if (!mutationsEnabled) return Promise.reject(new VisitServiceError("MUTATIONS_DISABLED", `${operation} is disabled in this read-only integration candidate.`));
    if (!allowedMutationOperations.has(operation)) return Promise.reject(new VisitServiceError("MUTATION_NOT_AUTHORIZED", `${operation} is not enabled in this integration candidate.`));
    let owned, ownedOptions;
    try {
      owned = cloneSupportedValue(command, { allowBlob: true });
      ownedOptions = cloneSupportedValue(options.commandOptions ?? {}, { allowBlob: false });
    }
    catch (cause) { return Promise.reject(new VisitServiceError("INVALID_COMMAND", `${operation} input is outside the supported model.`, { cause })); }
    let commandFingerprint;
    try { commandFingerprint = fingerprint({ operation, command: owned, options: ownedOptions }); }
    catch (cause) { return Promise.reject(new VisitServiceError("INVALID_COMMAND_REVISION", `${operation} cannot be safely deduplicated.`, { cause })); }
    return coordinator.submitWrite({ operationId: options.operationId, fingerprint: commandFingerprint, execute: async lease => {
      if (options.requiredState) {
        const current = cacheState();
        if (pauseState || coordinatedPaused()) throw new VisitServiceError("COMMIT_REVIEW_REQUIRED", `${operation} is blocked by an unresolved commit state.`, { commitState: pauseState?.commitState || COMMIT_STATES.UNKNOWN });
        if (current.state !== options.requiredState) throw new VisitServiceError("INVALID_RECOVERY_STATE", `${operation} requires Cache ${options.requiredState}.`, { cacheState: current.state });
      } else requireReadyForMutation(operation);
      // This runs only after the coordinator has granted the shared cross-tab
      // lock, and before the old Repository is allowed to read or build from its
      // backend. The Repository repeats the live check immediately before its
      // own operation as a defense for direct authorized call paths.
      await assertCurrentWriteAuthority(operation, lease);
      try {
        const snapshot = options.requiredState ? null : await readCurrentSnapshot(`${operation} latest snapshot`);
        const latest = options.requiredState ? [] : snapshot.records;
        if (!options.requiredState) validate(latest, validateRecords, `${operation} latest read`);
        if (!options.requiredState) cacheControl.setOperationState("WRITING");
        const plan = build(latest, owned, ownedOptions, snapshot);
        if (validateWriteRecord && plan.writeRecords?.length) {
          validate(plan.writeRecords, records => {
            for (const record of records) {
              const result = validateWriteRecord(record);
              if (result !== true) return result;
            }
            return true;
          }, operation, true);
        }
        return await commit(operation, plan, lease, { recoverFromError: Boolean(options.requiredState) });
      } finally { if (!pauseState && cacheState().operation === "WRITING") cacheControl.setOperationState("IDLE"); }
    }}).catch(error => {
      if (error?.code !== "WRITE_QUEUE_PAUSED") throw error;
      const commitState = error.blockedByCommitState;
      const code = commitState === COMMIT_STATES.UNKNOWN ? "COMMIT_UNKNOWN_PAUSED" : "COMMITTED_CACHE_STALE";
      throw new VisitServiceError(code, "This operation was not run because the write queue requires explicit reconciliation.", { commitState: COMMIT_STATES.NOT_COMMITTED, blockedByCommitState: commitState, cacheState: cacheState().operation, cause: error });
    });
  }

  const coordinatedPaused = () => coordinator.getStatus().paused || Boolean(pauseState);

  const conflictDomain = createGlobalTimeConflictDomain({ trainingTime, competitionEvents, extraRuns: extraDomain });

  function requireConflictFree(proposedVisits, retainedVisits) {
    const result = conflictDomain.validateConflictScope({ proposedVisits, retainedVisits });
    if (result.conflicts.length) {
      throw new VisitServiceError("TIME_CONFLICT", "This change contains overlapping activities.", { result });
    }
    if (result.diagnostics.length) {
      const issue = result.diagnostics[0];
      throw new VisitServiceError("TIME_COVERAGE_UNAVAILABLE",
        `Activity time could not be resolved for Visit ${issue.source.visitId}: ${issue.reason}.`, { result });
    }
  }

  function prepareVisit(record, previous, current) {
    try {
      const prepared = competitionEvents.prepareEventChanges(trainingTime.prepareWrite(record, previous), previous);
      return extraDomain.prepareChanges(prepared, previous, current);
    }
    catch (cause) {
      throw new VisitServiceError(cause.code || "VALIDATION_FAILED", cause.message, { cause });
    }
  }

  function add(record, { operationId } = {}) {
    return submit("add", record, (current, owned, _opts, snapshot) => {
      if (!owned || typeof owned.id !== "string" || !owned.id.trim()) throw new VisitServiceError("INVALID_RECORD", "An added Visit Record requires a non-empty id.");
      if (current.some(value => value.id === owned.id)) throw new VisitServiceError("DUPLICATE_ID", `Visit Record ${owned.id} already exists.`);
      const saved = prepareVisit(owned, null, current);
      const candidate = [...current, saved]; return { candidate, changedIds: [saved.id], writeRecords: [saved], repositoryCall: auth => repository.add(saved, { expectedRaw: snapshot.raw, authorization: auth }) };
    }, { operationId });
  }
  function update(record, { expectedRevision, operationId } = {}) {
    return submit("update", record, (current, owned, opts, snapshot) => {
      const old = current.find(value => value.id === owned?.id);
      if (!old) throw new VisitServiceError("RECORD_NOT_FOUND", `Visit Record ${owned?.id ?? "(missing id)"} no longer exists.`);
      if (typeof opts.expectedRevision !== "string" || recordRevision(old) !== opts.expectedRevision) throw new VisitServiceError("STALE_RECORD", `Visit Record ${owned.id} changed since editing began.`);
      const saved = prepareVisit(owned, old, current);
      return { candidate: current.map(value => value.id === saved.id ? saved : value), changedIds: [saved.id], writeRecords: [saved], repositoryCall: auth => repository.update(saved, { expectedRevisions: { [owned.id]: opts.expectedRevision }, expectedRaw: snapshot.raw, authorization: auth }) };
    }, { operationId, commandOptions: { expectedRevision } });
  }

  const service = {
    initialize,
    getState: cache.getState,
    getAll() { ensureReadable("Read"); return cache.getRecords(); },
    getById(id) { ensureReadable("Read"); return cache.getById(id); },
    getRevision(id) { const value = service.getById(id); return value === null ? null : recordRevision(value); },
    getDatasetRevision() { return datasetRevision(service.getAll()); },
    add: (record, options) => add(record, options),
    update: (record, options) => update(record, options),
    deleteById(id, { expectedRevision, operationId } = {}) {
      return submit("deleteById", { id }, (current, command, opts, snapshot) => {
        const old = current.find(value => value.id === command.id);
        if (!old) throw new VisitServiceError("RECORD_NOT_FOUND", `Visit Record ${command.id} no longer exists.`);
        if (typeof opts.expectedRevision !== "string" || recordRevision(old) !== opts.expectedRevision) throw new VisitServiceError("STALE_RECORD", `Visit Record ${command.id} changed since deletion was requested.`);
        return { candidate: current.filter(value => value.id !== command.id), changedIds: [command.id], repositoryCall: auth => repository.deleteById(command.id, { expectedRevisions: { [command.id]: opts.expectedRevision }, expectedRaw: snapshot.raw, authorization: auth }) };
      }, { operationId, commandOptions: { expectedRevision } });
    },
    applyChanges(changeSet, { expectedRevisions = {}, operationId } = {}) {
      return submit("applyChanges", changeSet, (current, changes, opts, snapshot) => {
        const revisions = opts.expectedRevisions;
        const adds = changes.add ?? []; const updates = changes.update ?? []; const deletes = changes.deleteIds ?? [];
        if (!Array.isArray(adds) || !Array.isArray(updates) || !Array.isArray(deletes)) throw new VisitServiceError("INVALID_CHANGESET", "add, update and deleteIds must be arrays.");
        const byId = new Map(current.map(value => [value.id, value])); const touched = new Set();
        for (const item of adds) { if (touched.has(item?.id) || byId.has(item?.id)) throw new VisitServiceError("DUPLICATE_ID", `Visit Record ${item?.id} already exists or is repeated.`); touched.add(item.id); }
        for (const item of updates) { const old = byId.get(item?.id); if (!old) throw new VisitServiceError("RECORD_NOT_FOUND", `Cannot update missing Visit Record ${item?.id}.`); if (typeof revisions[item.id] !== "string" || revisions[item.id] !== recordRevision(old)) throw new VisitServiceError("STALE_RECORD", `Visit Record ${item.id} changed since batch preparation.`); if (touched.has(item.id)) throw new VisitServiceError("CONFLICTING_CHANGES", `Repeated target ${item.id}.`); touched.add(item.id); }
        for (const id of deletes) { const old = byId.get(id); if (!old) throw new VisitServiceError("RECORD_NOT_FOUND", `Cannot delete missing Visit Record ${id}.`); if (typeof revisions[id] !== "string" || revisions[id] !== recordRevision(old)) throw new VisitServiceError("STALE_RECORD", `Visit Record ${id} changed since batch preparation.`); if (touched.has(id)) throw new VisitServiceError("CONFLICTING_CHANGES", `Repeated target ${id}.`); touched.add(id); }
        const preparedAdds = adds.map(item => prepareVisit(item, null, current));
        const preparedUpdates = updates.map(item => prepareVisit(item, byId.get(item.id), current));
        const updateMap = new Map(preparedUpdates.map(item => [item.id, item])); const deleteSet = new Set(deletes);
        const candidate = current.filter(item => !deleteSet.has(item.id)).map(item => updateMap.get(item.id) ?? item).concat(preparedAdds);
        return { candidate, changedIds: [...touched], writeRecords: [...preparedAdds, ...preparedUpdates], repositoryCall: auth => repository.applyChanges({ add: preparedAdds, update: preparedUpdates, deleteIds: deletes }, { expectedRevisions: revisions, expectedRaw: snapshot.raw, authorization: auth }) };
      }, { operationId, commandOptions: { expectedRevisions } });
    },
    replaceAll(records, { expectedDatasetRevision, operationId } = {}) {
      return submit("replaceAll", records, (current, owned, opts, snapshot) => {
        if (typeof opts.expectedDatasetRevision !== "string" || datasetRevision(current) !== opts.expectedDatasetRevision) throw new VisitServiceError("STALE_DATASET", "The source dataset changed after replacement confirmation; confirm again.");
        return { candidate: owned, changedIds: changedIds(current, owned), repositoryCall: auth => repository.replaceAll(owned, { expectedDatasetRevision: opts.expectedDatasetRevision, expectedRaw: snapshot.raw, authorization: auth }) };
      }, { operationId, commandOptions: { expectedDatasetRevision } });
    },
    restoreFromError(candidate, { originalRaw, operationId } = {}) {
      if (authorizeSpecialOperation("restoreFromError") !== true) return Promise.reject(new VisitServiceError("RESTORE_NOT_AUTHORIZED", "This initialization error is not eligible for dedicated Restore."));
      return submit("restoreFromError", candidate, (_current, owned) => ({
        candidate: owned, changedIds: owned.map(record => record.id),
        repositoryCall: auth => repository.restoreFromError({ candidate: owned, originalRaw, authorization: auth })
      }), { operationId, requiredState: "ERROR", commandOptions: { originalRaw } });
    },
    maintainLegacy(candidate, { originalRaw, operationId } = {}) {
      if (authorizeSpecialOperation("maintainLegacy") !== true) return Promise.reject(new VisitServiceError("LEGACY_MAINTENANCE_NOT_AUTHORIZED", "No explicit legacy maintenance is pending."));
      return submit("maintainLegacy", candidate, (_current, owned) => ({
        candidate: owned, changedIds: owned.map(record => record.id),
        repositoryCall: auth => repository.maintainLegacy({ candidate: owned, originalRaw, authorization: auth })
      }), { operationId, requiredState: "ERROR", commandOptions: { originalRaw } });
    },
    async getExportSnapshot({ signal } = {}) {
      ensureReadable("Export");
      // The coordinator's FIFO places this read after writes already queued in
      // this page. The shared lock additionally excludes cooperating writers.
      const rows = await coordinator.submitRefresh(async lease => {
        await assertCurrentWriteAuthority("Export", lease);
        const snapshot = await readCurrentSnapshot("Export snapshot");
        const current = snapshot.records;
        validate(current, validateRecords, "Export snapshot");
        return createImmutableSnapshot(current, { allowBlob: false });
      }, { signal });
      if (pauseState || coordinator.getStatus().paused) throw new VisitServiceError("COMMIT_REVIEW_REQUIRED", "Export was blocked because the write outcome requires review.", { commitState: pauseState?.commitState || COMMIT_STATES.UNKNOWN });
      return rows;
    },
    async refreshFromStorage() {
      const generation = ++invalidationSequence;
      if (pauseState || coordinator.getStatus().paused) throw new VisitServiceError("RECONCILIATION_REQUIRED", "Normal refresh cannot clear a commit uncertainty.", { blockedByCommitState: coordinator.getStatus().blockedByCommitState });
      return coordinator.submitRefresh(async () => {
        // Do not publish RELOADING while this refresh is merely queued or
        // waiting for the shared Web Lock. Earlier accepted writes must retain
        // their FIFO turn and will reread storage after obtaining that lock.
        cacheControl.setOperationState("RELOADING");
        const snapshot = await readCurrentSnapshot("External refresh");
        const rows = snapshot.records; validate(rows, validateRecords, "External refresh");
        if (externalIntegrityIssue) return Object.freeze({ applied: false, reason: "explicit-reconciliation-required", issue: externalIntegrityIssue.code });
        if (generation !== invalidationSequence) {
          if (!pauseState) cacheControl.setOperationState("CACHE_INVALIDATED");
          return Object.freeze({ applied: false, reason: "superseded" });
        }
        cacheControl.publishPrepared(cacheControl.prepare(rows)); committedDatasetRevision = recordRevision(rows); lastKeyPresent = snapshot.keyPresent; cacheControl.setOperationState("IDLE");
        notifyCommitted("external-refresh");
        return Object.freeze({ applied: true, revision: committedDatasetRevision });
      }).catch(error => {
        if (!pauseState) {
          externalIntegrityIssue ??= Object.freeze({ code: error?.code || "EXTERNAL_REFRESH_FAILED", message: error?.message || "The updated Visit Records could not be read and verified." });
          cacheControl.setOperationState("CACHE_INVALIDATED");
          notifyCommitted("external-integrity-issue");
        }
        throw error;
      });
    },
    invalidate() {
      invalidationSequence++;
      if (!pauseState) cacheControl.setOperationState("CACHE_INVALIDATED");
      notifyCommitted("invalidated");
      return invalidationSequence;
    },
    async reconcile({ verifySnapshot } = {}) {
      if (verifySnapshot !== undefined && typeof verifySnapshot !== "function") throw new TypeError("verifySnapshot must be a function.");
      const priorUnknown = pauseState?.commitState === COMMIT_STATES.UNKNOWN || coordinator.getStatus().blockedByCommitState === COMMIT_STATES.UNKNOWN;
      return coordinator.reconcile(async ({ complete, lease }) => {
        let verification = null;
        if (verifySnapshot) {
          if (!lease) throw new VisitServiceError("WEB_LOCKS_UNAVAILABLE", "Explicit IndexedDB reconciliation requires the shared Web Lock.");
          verification = await verifySnapshot({ lease });
          if (!verification || verification.trusted !== true || verification.source !== "INDEXEDDB") {
            throw new VisitServiceError("RECONCILIATION_SOURCE_UNTRUSTED", "The current IndexedDB authority could not be independently verified; Cache remains paused.");
          }
        }
        const snapshot = typeof repository.readSnapshot === "function" ? await repository.readSnapshot("Explicit reconciliation") : { records: await repository.getAll(), keyPresent: null };
        if (snapshot.keyPresent === false && (lastKeyPresent === true || externalIntegrityIssue)) {
          markExternalStorageIssue("EXTERNAL_STORAGE_KEY_MISSING", "The visitRecords key is still missing. No empty array was written and the previous Cache was not published.");
          throw new VisitServiceError("EXTERNAL_STORAGE_KEY_MISSING", "The visitRecords key is still missing. No empty array was written and the previous Cache was not published.", { cacheState: cacheState().operation });
        }
        const rows = snapshot.records; validate(rows, validateRecords, "Explicit reconciliation");
        const revision = datasetRevision(rows);
        if (verification?.datasetRevision && verification.datasetRevision !== revision) {
          throw new VisitServiceError("RECONCILIATION_SNAPSHOT_CHANGED", "Persisted data changed between source verification and the managed snapshot; Cache remains paused.");
        }
                const prepared = cacheControl.prepare(rows);
        // Only an explicitly verified IndexedDB authority may recover an ERROR Cache
        // after an UNKNOWN outcome. Ordinary initialization errors remain fail-closed.
        if (cacheState().state === "ERROR" && priorUnknown && verification?.trusted === true && verification?.source === "INDEXEDDB") {
          cacheControl.recoverReady(prepared);
        } else {
          cacheControl.publishPrepared(prepared);
        }
        committedDatasetRevision = recordRevision(rows);
        lastKeyPresent = snapshot.keyPresent; externalIntegrityIssue = null;
        cacheControl.setOperationState("IDLE"); pauseState = null; complete();
        notifyCommitted("reconciled");
        return Object.freeze({ state: "READY", count: rows.length, revision, source: verification?.source ?? "MANAGED_REPOSITORY", priorOutcomeUnknown: priorUnknown, historicalUnknownOutcomeRemains: unresolvedUnknownHistory });
      });
    },
    async restoreIndexedDB(candidate, { expectedSnapshot, confirmed = false, preRestoreBackupSavedConfirmed = false } = {}) {
      if (authorizeSpecialOperation("restoreIndexedDB") !== true) throw new VisitServiceError("RESTORE_NOT_AUTHORIZED", "IndexedDB recovery restore requires explicit application authorization.");
      if (confirmed !== true) throw new VisitServiceError("RESTORE_CONFIRMATION_REQUIRED", "Recovery restore requires an explicit confirmation.");
      if (preRestoreBackupSavedConfirmed !== true) throw new VisitServiceError("RESTORE_BACKUP_SAVE_CONFIRMATION_REQUIRED", "Recovery Restore requires explicit confirmation that the separate pre-restore diagnostic export was saved.");
      if (typeof verifyRecoveryAuthority !== "function") throw new VisitServiceError("RECOVERY_AUTHORITY_CHECK_UNAVAILABLE", "Recovery Restore is refused unless current database and migration authority can be revalidated under the shared lock.");
      if (!repository || typeof repository.restoreAuthorized !== "function") throw new VisitServiceError("RECOVERY_REPOSITORY_UNAVAILABLE", "The managed repository does not expose the authorized recovery contract.");
      if (!expectedSnapshot || !Array.isArray(expectedSnapshot.records) || !expectedSnapshot.metadata
        || typeof expectedSnapshot.databaseName !== "string" || !expectedSnapshot.authorityEvidence) throw new VisitServiceError("RECOVERY_EVIDENCE_REQUIRED", "A fresh authority-bound read-only recovery snapshot is required before restore.");
      let owned;
      try { owned = cloneSupportedValue(candidate, { allowBlob: false, allowNegativeZero: true }); validate(owned, validateRecords, "IndexedDB recovery restore"); }
      catch (cause) { throw new VisitServiceError("RECOVERY_CANDIDATE_INVALID", "The restore candidate failed validation before persistence.", { cause }); }
      let expected;
      try { expected = { databaseName: expectedSnapshot.databaseName,
        authorityEvidence: cloneSupportedValue(expectedSnapshot.authorityEvidence, { allowBlob: false, allowNegativeZero: false }),
        records: cloneSupportedValue(expectedSnapshot.records, { allowBlob: false, allowNegativeZero: true }),
        metadata: cloneSupportedValue(expectedSnapshot.metadata, { allowBlob: false, allowNegativeZero: false }) }; }
      catch (cause) { throw new VisitServiceError("RECOVERY_EVIDENCE_INVALID", "The confirmed recovery snapshot is not safely representable.", { cause }); }
      assertActiveRestoreTicket(expectedSnapshot);
      return coordinator.reconcile(async ({ lease, complete }) => {
        if (!lease) throw new VisitServiceError("WEB_LOCKS_UNAVAILABLE", "Recovery restore is refused without the shared Web Lock.");
        let authorityStillValid = false;
        try { authorityStillValid = await verifyRecoveryAuthority(expected.authorityEvidence) === true; }
        catch (cause) { throw new VisitServiceError("RECOVERY_AUTHORITY_RECHECK_FAILED", "Current recovery authority could not be revalidated; no replacement was written.", { cause }); }
        if (!authorityStillValid) throw new VisitServiceError("RECOVERY_AUTHORITY_CHANGED", "Recovery authority or its marker changed after evidence capture; no replacement was written.");
        assertActiveRestoreTicket(expectedSnapshot);
        requireConflictFree(owned);
        const prepared = cacheControl.prepare(owned);
        assertActiveRestoreTicket(expectedSnapshot);
        let stored;
        try {
          stored = await repository.restoreAuthorized({ candidate: owned, expectedDatabaseName: expected.databaseName, expectedRecords: expected.records, expectedMetadata: expected.metadata, authorization: { capability: recoveryCapability, lease } });
        } catch (cause) {
          const state = cause?.commitState === COMMIT_STATES.COMMITTED ? COMMIT_STATES.COMMITTED : cause?.commitState === COMMIT_STATES.UNKNOWN ? COMMIT_STATES.UNKNOWN : COMMIT_STATES.NOT_COMMITTED;
          if (state !== COMMIT_STATES.NOT_COMMITTED) pause(state, "Recovery restore has a committed or unknown result; inspect before continuing.");
          throw new VisitServiceError(cause?.code || "RECOVERY_RESTORE_FAILED", state === COMMIT_STATES.COMMITTED ? "Recovery restore committed, but its result requires explicit inspection; no retry was made."
            : state === COMMIT_STATES.UNKNOWN ? "Recovery restore outcome is unknown; no retry was made." : "Recovery restore was not committed.", { cause, commitState: state });
        }
        try {
          const state = Object.getOwnPropertyDescriptor(stored, "commitState")?.value;
          const rows = Object.getOwnPropertyDescriptor(stored, "records")?.value;
          if (state !== COMMIT_STATES.COMMITTED || !Array.isArray(rows) || !areSupportedValuesEqual(rows, prepared, { allowBlob: false })) {
            throw new VisitServiceError("COMMITTED_RESULT_MISMATCH", "Restore committed but its repository result did not match the confirmed candidate.", { commitState: COMMIT_STATES.COMMITTED });
          }
          let persisted;
          try { persisted = await repository.readSnapshot("Post-restore independent verification"); }
          catch (cause) { throw new VisitServiceError("COMMITTED_RESTORE_VERIFICATION_FAILED", "Restore committed, but an independent read could not verify the saved records and metadata. Cache remains unpublished.", { cause, commitState: COMMIT_STATES.COMMITTED }); }
          const expectedOrder = owned.map(row => row.id);
          if (!Array.isArray(persisted?.records) || !areSupportedValuesEqual(persisted.records, prepared, { allowBlob: false })
            || persisted.recordCount !== owned.length || persisted.generation !== expected.metadata.generation + 1
            || !Array.isArray(persisted.order) || !areSupportedValuesEqual(persisted.order, expectedOrder, { allowBlob: false })
            || !areSupportedValuesEqual(persisted.authority, expected.metadata.authority, { allowBlob: false })) {
            throw new VisitServiceError("COMMITTED_RESTORE_VERIFICATION_FAILED", "Restore committed, but the independently read records, generation, order or authority receipt did not match. Cache remains unpublished.", { commitState: COMMIT_STATES.COMMITTED });
          }
          if (cacheState().state === "ERROR") cacheControl.recoverReady(prepared); else cacheControl.publishPrepared(prepared);
          committedDatasetRevision = recordRevision(rows); lastKeyPresent = true;
          externalIntegrityIssue = null; pauseState = null; cacheControl.setOperationState("IDLE");
          notifyCommitted("indexeddb-restored"); complete();
          return makeResult(COMMIT_STATES.COMMITTED, "COMMITTED_CACHE_PUBLISHED", rows.map(row => row.id), { recordCount: rows.length, authorityPreserved: true });
        } catch (cause) {
          pause(COMMIT_STATES.COMMITTED, cause?.code === "COMMITTED_RESTORE_VERIFICATION_FAILED" ? "Restore committed, but persisted data integrity could not be verified; Cache remains unpublished." : "Restore committed but Cache publication or result validation failed.");
          throw new VisitServiceError(cause?.code || "COMMITTED_CACHE_PUBLISH_FAILED", cause?.code === "COMMITTED_RESTORE_VERIFICATION_FAILED" ? "Restore committed, but the independent integrity check failed. Do not repeat the restore; keep changes paused and inspect storage." : "Restore committed; Cache cannot be treated as current. Do not repeat the restore.", {
            cause, commitState: COMMIT_STATES.COMMITTED, result: makeResult(COMMIT_STATES.COMMITTED, "COMMITTED_CACHE_FAILED", owned.map(row => row.id)) });
        }
      });
    },
    isWritePaused: () => Boolean(pauseState || coordinator.getStatus().paused),
    getIntegrityStatus: () => Object.freeze({ trusted: !externalIntegrityIssue && !pauseState && !coordinator.getStatus().paused && ["IDLE", "WRITING"].includes(cacheState().operation), issue: externalIntegrityIssue, commitState: pauseState?.commitState ?? coordinator.getStatus().blockedByCommitState ?? null, historicalUnknownOutcome: unresolvedUnknownHistory }),
    getCoordinatorStatus: coordinator.getStatus,
    subscribe(listener) { if (typeof listener !== "function") throw new TypeError("listener must be a function."); listeners.add(listener); return () => listeners.delete(listener); }
  };
  const listeners = new Set();
  return Object.freeze(service);
}




