import { createCompetitionEventDomain } from "../../visits/competition-event-domain.mjs";
import { createGlobalTimeConflictDomain } from "../../visits/global-time-conflict-domain.mjs";

import { createExtraRunDomain } from "../../visits/extra-run-domain.mjs";
import { createTrainingTime } from "../../visits/training-time.mjs";
import { areSupportedValuesEqual, cloneSupportedValue, recordRevision } from "./value-snapshot.mjs";
const COMMIT_STATES = Object.freeze({NOT_COMMITTED:"NOT_COMMITTED",COMMITTED:"COMMITTED",UNKNOWN:"UNKNOWN"});
import { datasetRevision } from "./dataset-revision.mjs";
import { createServiceWriteCapability } from "./write-coordinator.mjs";

export class VisitServiceError extends Error {
  constructor(code, message, { cause, commitState = COMMIT_STATES.NOT_COMMITTED, committed, result, blockedByCommitState, cacheState } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "VisitServiceError"; this.code = code; this.commitState = commitState;
    if (commitState !== COMMIT_STATES.UNKNOWN) this.committed = committed ?? commitState === COMMIT_STATES.COMMITTED;
    if (result) this.result = result;
    if (blockedByCommitState) this.blockedByCommitState = blockedByCommitState;
    if (cacheState) this.cacheState = cacheState;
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
    const code = (useBusinessError || cause?.state==='ACCESS_ERROR') && cause?.code ? cause.code : "VALIDATION_FAILED";
    const message = useBusinessError && cause?.message ? cause.message : `${operation} was rejected before persistence.`;
    throw new VisitServiceError(code, message, { cause });
  }
  if (result && typeof result.then === "function") { Promise.resolve(result).catch(() => {}); throw new VisitServiceError("VALIDATOR_ASYNC_UNSUPPORTED", "The domain validator must be synchronous."); }
  if (result === false || (useBusinessError && result !== true)) throw new VisitServiceError("VALIDATION_FAILED", `${operation} was rejected before persistence.`);
  try { if (!areSupportedValuesEqual(records, before, { allowBlob: true })) throw new Error("validator mutated candidate"); }
  catch (cause) { throw new VisitServiceError("VALIDATOR_MUTATED_DATA", "The domain validator must be side-effect free.", { cause }); }
}


/** A managed service. Every mutation revalidates its selected source within the FIFO/Web Lock critical section. */
export function createVisitRecordService({ repository, cache, controller, validateRecords: validateDomainRecords, validateCommand, requireContext, validateWriteRecord, trainingTime = createTrainingTime(), competitionEvents = createCompetitionEventDomain(), extraRuns, coordinator, mutationsEnabled = true, allowedOperations } = {}) {
  if (!repository || !cache || typeof validateDomainRecords !== "function") throw new TypeError("repository, cache and validateRecords are required.");
  const extraDomain = extraRuns ?? createExtraRunDomain({ trainingTime });
  function validateRecords(records) {
    const result = validateDomainRecords(records);
    if (!validateCommand && result !== false && typeof result?.then !== "function") extraDomain.validateRecords(records);
    return result;
  }
  if (validateWriteRecord !== undefined && typeof validateWriteRecord !== "function") throw new TypeError("validateWriteRecord must be a function.");
  if (!coordinator || typeof coordinator.submitWrite !== "function") throw new TypeError("A write coordinator is required.");
  if (typeof mutationsEnabled !== "boolean") throw new TypeError("mutationsEnabled must be a boolean.");
  const mutationNames = ["add", "update", "deleteById", "applyChanges"];
  if (allowedOperations !== undefined && (!Array.isArray(allowedOperations) || allowedOperations.some(name => !mutationNames.includes(name)) || new Set(allowedOperations).size !== allowedOperations.length)) throw new TypeError("allowedOperations must be a unique list of supported mutation names.");
  const allowedMutationOperations = new Set(mutationsEnabled ? (allowedOperations ?? mutationNames) : []);
  const capability = createServiceWriteCapability();
  if (typeof cache.claimController !== "function") throw new TypeError("Cache must expose its one-time Service controller claim.");
  const cacheControl = controller ?? cache.claimController();
  let committedDatasetRevision = null;
  let pauseState = null;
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
    try {
      await repository.assertWriteAuthority({ operation, authorization: { capability, lease } });
    } catch (cause) {
      if (cause?.code === "STORAGE_AUTHORITY_CHANGED") {
        markExternalStorageIssue("STORAGE_AUTHORITY_CHANGED", "The v21 database identity changed. Reload to verify storage.");
        throw new VisitServiceError("STORAGE_AUTHORITY_CHANGED", "The storage source could not be verified. The operation did not complete.", { cause, commitState: COMMIT_STATES.NOT_COMMITTED, cacheState: cacheState().operation });
      }
      throw cause;
    }
  }
  async function readCurrentSnapshot(operation) {
    return repository.readSnapshot(operation);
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

  async function commit(operation, plan, lease, context) {
    if (plan.writeRecords?.length) {
      const proposedIds = new Set(plan.writeRecords.map(record => record.id));
      requireConflictFree(plan.writeRecords, plan.candidate.filter(record => !proposedIds.has(record.id)));
    }
    validate(plan.candidate, validateRecords, operation, true);
    let prepared;
    try { prepared = cacheControl.prepare(plan.candidate); }
    catch (cause) { throw new VisitServiceError("CACHE_PREPARATION_FAILED", `${operation} could not prepare Cache before storage write.`, { cause }); }
    let stored;
    try { stored = await plan.repositoryCall({ capability, lease }); }
    catch (cause) {
      if (cause?.code === "STORAGE_AUTHORITY_CHANGED") {
        markExternalStorageIssue("STORAGE_AUTHORITY_CHANGED", "The v21 database identity changed. Reload to verify storage.");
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
      throw new VisitServiceError(cause?.code || "PERSISTENCE_FAILED", message, { cause, commitState: state });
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
    let publishing = false;
    try {
      const committed = Object.getOwnPropertyDescriptor(stored, "committed");
      if (committed && Object.hasOwn(committed, "value") && committed.value !== true) throw new TypeError("Contradictory committed result.");
      const rows = Object.getOwnPropertyDescriptor(stored, "records");
      if (!rows || !Object.hasOwn(rows, "value")) throw new TypeError("Committed records must be an own data property.");
      if (!Array.isArray(rows.value) || !areSupportedValuesEqual(rows.value, prepared, { allowBlob: true })) throw new VisitServiceError("COMMITTED_RESULT_MISMATCH", "Repository committed rows that differ from the prepared Cache snapshot.", { commitState: COMMIT_STATES.COMMITTED });
      let persisted;
      try {
        persisted = await repository.verifyCommitted();
        requireContext?.(context);
        validate(persisted.records, validateRecords, `${operation} post-commit verification`);
      } catch (cause) {
        throw new VisitServiceError("COMMITTED_READBACK_FAILED", "The committed records could not be read and validated; Cache remains unpublished.", { cause, commitState: COMMIT_STATES.COMMITTED });
      }
      if (!areSupportedValuesEqual(persisted.records, prepared, { allowBlob: true })) {
        throw new VisitServiceError("COMMITTED_READBACK_MISMATCH", "Persisted records differ from the planned commit; Cache remains unpublished.", { commitState: COMMIT_STATES.COMMITTED });
      }
      publishing = true;
      cacheControl.publishPrepared(prepared, persisted.metadata);
      committedDatasetRevision = recordRevision(rows.value);
      notifyCommitted("commit");
      const resultExtra = { recordCount: rows.value.length };
      return makeResult(COMMIT_STATES.COMMITTED, "COMMITTED_CACHE_PUBLISHED", plan.changedIds, resultExtra);
    } catch (cause) {
      pause(COMMIT_STATES.COMMITTED, `${operation} committed but Cache publication/verification failed.`);
      throw new VisitServiceError(publishing ? "COMMITTED_CACHE_PUBLISH_FAILED" : cause?.code || "COMMITTED_RESULT_PROCESSING_FAILED", `${operation} committed; the Cache cannot be treated as current.`, { cause, commitState: COMMIT_STATES.COMMITTED, result: makeResult(COMMIT_STATES.COMMITTED, "COMMITTED_CACHE_FAILED", plan.changedIds) });
    }
  }

  function submit(operation, command, build, options = {}) {
    if (!mutationsEnabled) return Promise.reject(new VisitServiceError("MUTATIONS_DISABLED", `${operation} is disabled in this read-only integration candidate.`));
    if (!allowedMutationOperations.has(operation)) return Promise.reject(new VisitServiceError("MUTATION_NOT_AUTHORIZED", `${operation} is not enabled in this integration candidate.`));
    let owned, ownedOptions, context;
    try { context=requireContext?.(); }
    catch (cause) { return Promise.reject(new VisitServiceError('ACCESS_ERROR',cause.message,{cause})); }
    try {
      owned = cloneSupportedValue(command, { allowBlob: true });
      ownedOptions = cloneSupportedValue(options.commandOptions ?? {}, { allowBlob: false });
    }
    catch (cause) { return Promise.reject(new VisitServiceError("INVALID_COMMAND", `${operation} input is outside the supported model.`, { cause })); }
    if(operation==="deleteById") Object.freeze(ownedOptions);
    let commandFingerprint;
    try { commandFingerprint = fingerprint({ operation, command: owned, options: ownedOptions }); }
    catch (cause) { return Promise.reject(new VisitServiceError("INVALID_COMMAND_REVISION", `${operation} cannot be safely deduplicated.`, { cause })); }
    return coordinator.submitWrite({ operationId: options.operationId, fingerprint: commandFingerprint, execute: async lease => {
      requireReadyForMutation(operation);
      try { requireContext?.(context); }
      catch (cause) { throw new VisitServiceError("ACCESS_ERROR",cause.message,{cause}); }
      await assertCurrentWriteAuthority(operation, lease);
      try {
        const snapshot = await readCurrentSnapshot(`${operation} latest snapshot`);
        if(operation==="deleteById" && (ownedOptions.databaseInstanceId!==snapshot.metadata.instanceId ||
            ownedOptions.displayedDatabaseGeneration!==snapshot.metadata.generation))
          throw new VisitServiceError("STALE_DATABASE","Records changed. Review and confirm again.");
        requireContext?.(context);
        const latest = snapshot.records;
        validate(latest, validateRecords, `${operation} latest read`);
        cacheControl.setOperationState("WRITING");
        const plan = build(latest, owned, ownedOptions);
        plan.repositoryCall = authorization => repository.commitOrdinary({
          authorization, context, before: snapshot, candidate: plan.candidate,
          operation, command: owned, options: ownedOptions
        });
        if (validateWriteRecord && plan.writeRecords?.length) {
          validate(plan.writeRecords, records => {
            for (const record of records) {
              const result = validateWriteRecord(record);
              if (result !== true) return result;
            }
            return true;
          }, operation, true);
        }
        return await commit(operation, plan, lease, context);
      } finally { if (!pauseState && cacheState().operation === "WRITING") cacheControl.setOperationState("IDLE"); }
    }}).catch(error => {
      if (error?.code !== "WRITE_QUEUE_PAUSED") throw error;
      const commitState = error.blockedByCommitState;
      const code = commitState === COMMIT_STATES.UNKNOWN ? "COMMIT_UNKNOWN_PAUSED" : "COMMITTED_CACHE_STALE";
      throw new VisitServiceError(code, "This operation was not run because the write queue requires explicit reconciliation.", { commitState: COMMIT_STATES.NOT_COMMITTED, blockedByCommitState: commitState, cacheState: cacheState().operation, cause: error });
    });
  }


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
      validateCommand?.(record);
      const prepared = competitionEvents.prepareEventChanges(trainingTime.prepareWrite(record, previous), previous);
      return extraDomain.prepareChanges(prepared, previous, current);
    }
    catch (cause) {
      throw new VisitServiceError(cause.code || "VALIDATION_FAILED", cause.message, { cause });
    }
  }

  function add(record, { operationId } = {}) {
    return submit("add", record, (current, owned) => {
      if (!owned || typeof owned.id !== "string" || !owned.id.trim()) throw new VisitServiceError("INVALID_RECORD", "An added Visit Record requires a non-empty id.");
      if (current.some(value => value.id === owned.id)) throw new VisitServiceError("DUPLICATE_ID", `Visit Record ${owned.id} already exists.`);
      const saved = prepareVisit(owned, null, current);
      const candidate = [...current, saved]; return { candidate, changedIds: [saved.id], writeRecords: [saved] };
    }, { operationId });
  }
  function update(record, { expectedRevision, operationId } = {}) {
    return submit("update", record, (current, owned, opts) => {
      const old = current.find(value => value.id === owned?.id);
      if (!old) throw new VisitServiceError("RECORD_NOT_FOUND", `Visit Record ${owned?.id ?? "(missing id)"} no longer exists.`);
      if (typeof opts.expectedRevision !== "string" || recordRevision(old) !== opts.expectedRevision) throw new VisitServiceError("STALE_RECORD", `Visit Record ${owned.id} changed since editing began.`);
      const saved = prepareVisit(owned, old, current);
      return { candidate: current.map(value => value.id === saved.id ? saved : value), changedIds: [saved.id], writeRecords: [saved] };
    }, { operationId, commandOptions: { expectedRevision } });
  }

  const service = {
    getState: cache.getState,
    getAll() { ensureReadable("Read"); return cache.getRecords(); },
    getById(id) { ensureReadable("Read"); return cache.getById(id); },
    getRevision(id) { const value = service.getById(id); return value === null ? null : recordRevision(value); },
    getDatasetRevision() { return datasetRevision(service.getAll()); },
    add: (record, options) => add(record, options),
    update: (record, options) => update(record, options),
    deleteById(id, { authorization, operationId } = {}) {
      if (!id || authorization?.visitId!==id || typeof authorization.expectedRecordRevision!=="string" ||
          !authorization.expectedRecordRevision || typeof authorization.databaseInstanceId!=="string" ||
          !authorization.databaseInstanceId || !Number.isSafeInteger(authorization.displayedDatabaseGeneration) ||
          authorization.displayedDatabaseGeneration<0)
        return Promise.reject(new VisitServiceError("INVALID_DELETE_AUTHORIZATION","Review the displayed Visit again."));
      return submit("deleteById", { id }, (current, command, opts) => {
        const old = current.find(value => value.id === command.id);
        if (!old) throw new VisitServiceError("RECORD_NOT_FOUND", `Visit Record ${command.id} no longer exists.`);
        if (typeof opts.expectedRevision !== "string" || recordRevision(old) !== opts.expectedRevision) throw new VisitServiceError("STALE_RECORD", `Visit Record ${command.id} changed since deletion was requested.`);
        return { candidate: current.filter(value => value.id !== command.id), changedIds: [command.id] };
      }, { operationId, commandOptions: { ...authorization, expectedRevision:authorization.expectedRecordRevision } });
    },
    applyChanges(changeSet, { expectedRevisions = {}, operationId } = {}) {
      return submit("applyChanges", changeSet, (current, changes, opts) => {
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
        return { candidate, changedIds: [...touched], writeRecords: [...preparedAdds, ...preparedUpdates] };
      }, { operationId, commandOptions: { expectedRevisions } });
    },
    async reconcile({ verifySnapshot } = {}) {
      if (typeof verifySnapshot !== "function") throw new TypeError("verifySnapshot must be a function.");
      const priorUnknown = pauseState?.commitState === COMMIT_STATES.UNKNOWN || coordinator.getStatus().blockedByCommitState === COMMIT_STATES.UNKNOWN;
      return coordinator.reconcile(async ({ complete, lease }) => {
        if (!lease) throw new VisitServiceError("WEB_LOCKS_UNAVAILABLE", "Explicit IndexedDB reconciliation requires the shared Web Lock.");
        const verification = await verifySnapshot({ lease });
        if (!verification?.trusted || verification.source !== "INDEXEDDB" || !verification.metadata || !verification.datasetRevision)
          throw new VisitServiceError("RECONCILIATION_SOURCE_UNTRUSTED", "The current IndexedDB authority could not be verified.");
        const snapshot = await repository.readSnapshot("Explicit reconciliation");
        const rows = snapshot.records; validate(rows, validateRecords, "Explicit reconciliation");
        const revision = datasetRevision(rows);
        if ((verification?.metadata && !areSupportedValuesEqual(snapshot.metadata, verification.metadata, {allowBlob:false})) ||
            (verification?.datasetRevision && verification.datasetRevision !== revision)) {
          throw new VisitServiceError("RECONCILIATION_SNAPSHOT_CHANGED", "Persisted data changed between source verification and the managed snapshot; Cache remains paused.");
        }
        const prepared = cacheControl.prepare(rows);
        if (verification?.metadata) repository.acceptReview?.(verification.metadata);
        cacheControl.publishPrepared(prepared, snapshot.metadata);
        committedDatasetRevision = recordRevision(rows);
        externalIntegrityIssue = null;
        cacheControl.setOperationState("IDLE"); pauseState = null; complete();
        notifyCommitted("reconciled");
        return Object.freeze({ state: "READY", count: rows.length, revision, source: verification.source, priorOutcomeUnknown: priorUnknown, historicalUnknownOutcomeRemains: unresolvedUnknownHistory });
      });
    },
    getIntegrityStatus: () => Object.freeze({ trusted: !externalIntegrityIssue && !pauseState && !coordinator.getStatus().paused && ["IDLE", "WRITING"].includes(cacheState().operation), issue: externalIntegrityIssue, commitState: pauseState?.commitState ?? coordinator.getStatus().blockedByCommitState ?? null, historicalUnknownOutcome: unresolvedUnknownHistory }),
    getCoordinatorStatus: coordinator.getStatus,
    subscribe(listener) { if (typeof listener !== "function") throw new TypeError("listener must be a function."); listeners.add(listener); return () => listeners.delete(listener); }
  };
  const listeners = new Set();
  return Object.freeze(service);
}