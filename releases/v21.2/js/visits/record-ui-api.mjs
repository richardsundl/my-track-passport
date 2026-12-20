import { areSupportedValuesEqual, cloneSupportedValue } from "../storage/records/value-snapshot.mjs";
import { createUuidV4 } from "../shared/uuid-v4.mjs";

/** Narrow UI boundary: no Repository, Cache controller, capability, lease or replaceAll reference escapes. */
export function createD3UiApi(runtime) {
  if (!runtime || !runtime.service || !runtime.controller || typeof runtime.service.getAll !== "function") throw new TypeError("A ready candidate Runtime is required.");
  const service = runtime.service;
  let active = null;
  let pageHold = null;
  let pause = null;
  const listeners = new Set();
  let unsubscribeService = null;
  const status = () => Object.freeze({
    operation: active?.kind ?? pageHold?.kind ?? "IDLE",
    operationId: active?.id ?? null,
    paused: pause !== null,
    pauseCode: pause?.code ?? null,
    pauseCommitState: pause?.commitState ?? null,
    message: pause?.message ?? null,
    integrity: typeof service.getIntegrityStatus === "function" ? service.getIntegrityStatus() : Object.freeze({ trusted: true, issue: null, commitState: null })
  });
  const emit = () => { const value = status(); for (const listener of listeners) { try { listener(value); } catch {} } };
  function reconnect() {
    if (!unsubscribeService && typeof service.subscribe === "function") unsubscribeService = service.subscribe(() => emit());
    emit();
    return true;
  }
  reconnect();
  const canMutate = () => {
    const state = service.getState();
    const integrity = typeof service.getIntegrityStatus === "function" ? service.getIntegrityStatus() : { trusted: true };
    return state.state === "READY" && state.operation === "IDLE" && integrity.trusted && !pause && !active && !pageHold && service.getCoordinatorStatus().webLocksAvailable;
  };
  function invoke(kind, method, args, operationId, requiredState = "READY", pageToken = null) {
    if (typeof operationId !== "string" || !operationId) return Promise.reject(Object.assign(new Error("A stable operationId is required."), { code: "INVALID_OPERATION_ID", commitState: "NOT_COMMITTED" }));
    if ((pageHold && pageHold.token !== pageToken) || (!pageHold && pageToken !== null)) return Promise.reject(Object.assign(new Error("A different page operation owns the Visit Records controls."), { code: "UI_OPERATION_IN_PROGRESS", commitState: "NOT_COMMITTED" }));
    if (active) {
      if (active.id === operationId && active.method === method && areSupportedValuesEqual(active.args, args, { allowBlob: false })) return active.promise;
      return Promise.reject(Object.assign(new Error("Another Visit Record operation is already in progress."), { code: "UI_OPERATION_IN_PROGRESS", commitState: "NOT_COMMITTED" }));
    }
    if (pageHold?.commandStarted) return Promise.reject(Object.assign(new Error("This page operation has already submitted its one command."), { code: "PAGE_OPERATION_ALREADY_SUBMITTED", commitState: "NOT_COMMITTED" }));
    if (pause) return Promise.reject(Object.assign(new Error("Visit Record changes are paused until the committed state is explicitly checked."), { code: pause.code, commitState: pause.commitState }));
    if (typeof service.getIntegrityStatus === "function" && !service.getIntegrityStatus().trusted && requiredState === "READY") return Promise.reject(Object.assign(new Error("Visit Records are not currently trusted. Use the explicit storage check before making changes."), { code: "EXPLICIT_STORAGE_CHECK_REQUIRED", commitState: "NOT_COMMITTED" }));
    if (service.getState().state !== requiredState) return Promise.reject(Object.assign(new Error(`Visit Records must be ${requiredState} for this operation.`), { code: "VISIT_RECORDS_NOT_READY", commitState: "NOT_COMMITTED" }));
    if (!service.getCoordinatorStatus().webLocksAvailable) return Promise.reject(Object.assign(new Error("This browser does not provide Web Locks; changes remain disabled."), { code: "WEB_LOCKS_UNAVAILABLE", commitState: "NOT_COMMITTED" }));
    const ownedArgs = cloneSupportedValue(args, { allowBlob: false });
    const item = { id: operationId, kind, method, args: ownedArgs, promise: null };
    if (pageHold) pageHold.commandStarted = true;
    active = item; emit();
    item.promise = Promise.resolve().then(() => service[method](...ownedArgs))
      .then(result => {
        if (result?.commitState !== "COMMITTED" || result?.cachePublished !== true) {
          if (result?.commitState === "UNKNOWN" || result?.commitState === "COMMITTED") pause = { code: result.commitState, commitState: result.commitState, message: "Storage outcome or Cache publication requires explicit checking." };
          emit(); return result;
        }
        return result;
      }, error => {
        // An unclassified rejection cannot prove that persistence did not
        // happen. Preserve the conservative boundary and pause for review.
        const commitState = ["NOT_COMMITTED", "COMMITTED", "UNKNOWN"].includes(error?.commitState) ? error.commitState : "UNKNOWN";
        if (commitState === "UNKNOWN" || commitState === "COMMITTED") pause = { code: error.code || commitState, commitState, message: error.message };
        if (error?.commitState === commitState) throw error;
        throw Object.assign(new Error(error?.message || "Service rejected without a known persistence outcome.", { cause: error }), {
          code: error?.code || "COMMIT_OUTCOME_UNKNOWN",
          commitState
        });
      })
      .finally(() => { if (active === item) active = null; emit(); });
    return item.promise;
  }
  return Object.freeze({
    getState: () => service.getState(),
    getAll: () => service.getAll(),
    getById: id => service.getById(id),
    getRevision: id => service.getRevision(id),
    createRecordId: () => createUuidV4(globalThis.crypto),
    canMutate,
    beginPageOperation(kind) {
      if (typeof kind !== "string" || !kind.trim()) throw new TypeError("A page operation kind is required.");
      if (active || pageHold || pause) throw Object.assign(new Error("Another Visit Records operation is active."), { code: "UI_OPERATION_IN_PROGRESS", commitState: "NOT_COMMITTED" });
      const permitted = canMutate();
      if (!permitted) throw Object.assign(new Error("This page operation is not currently authorized by the managed Visit Records state."), { code: "PAGE_OPERATION_NOT_AUTHORIZED", commitState: "NOT_COMMITTED" });
      const token = Object.freeze({}); pageHold = { token, kind, commandStarted: false }; emit(); return token;
    },
    isPageOperationOwner(token) { return Boolean(pageHold && pageHold.token === token); },
    endPageOperation(token) {
      if (!pageHold || pageHold.token !== token) return false;
      pageHold = null; emit(); return true;
    },
    getOperationState: status,
    reconnect,
    async reconcile() {
      if (active || pageHold) throw Object.assign(new Error("Wait for the active Visit Records operation before checking storage."), { code: "UI_OPERATION_IN_PROGRESS", commitState: "NOT_COMMITTED" });
      active = { id: "explicit-storage-check", kind: "CHECKING_STORAGE", method: "reconcile", args: [], promise: null }; emit();
      const item = active;
      try {
        const result = await runtime.reconcile();
        pause = null;
        emit();
        return result;
      } catch (error) {
        const integrity = typeof service.getIntegrityStatus === "function" ? service.getIntegrityStatus() : null;
        if (!pause && !integrity?.issue && integrity?.commitState) pause = { code: error?.code || integrity.commitState, commitState: integrity.commitState, message: error?.message || "Storage could not be confirmed." };
        emit();
        throw error;
      } finally { if (active === item) active = null; emit(); }
    },
    markUiRenderingFailure(error) { pause = { code: "COMMITTED_UI_RENDER_FAILED", commitState: "COMMITTED", message: String(error?.message || error) }; emit(); },
    markStorageCheckUiFailure(error) { pause = { code: "STORAGE_CHECK_UI_FAILED", commitState: null, message: String(error?.message || error) }; emit(); },
    markCommitReviewRequired(error, commitState = "UNKNOWN") {
      const state = commitState === "COMMITTED" ? "COMMITTED" : "UNKNOWN";
      pause = { code: error?.code || (state === "COMMITTED" ? "COMMITTED_CACHE_STALE" : "COMMIT_UNKNOWN"), commitState: state, message: String(error?.message || error) };
      emit();
    },
    subscribe(listener) { if (typeof listener !== "function") throw new TypeError("listener must be a function."); listeners.add(listener); return () => listeners.delete(listener); },
    dispose() { if (unsubscribeService) { unsubscribeService(); unsubscribeService = null; } },
    add(record, operationId, pageToken = null) { return invoke("SAVING", "add", [record, { operationId }], operationId, "READY", pageToken); },
    update(record, expectedRevision, operationId, pageToken = null) { return invoke("SAVING", "update", [record, { expectedRevision, operationId }], operationId, "READY", pageToken); },
    deleteById(authorization, operationId, pageToken = null) {
      const {visitId,databaseInstanceId,expectedRecordRevision,displayedDatabaseGeneration}=authorization??{};
      if(![visitId,databaseInstanceId,expectedRecordRevision].every(v=>typeof v==="string"&&v.length) ||
          !Number.isSafeInteger(displayedDatabaseGeneration)||displayedDatabaseGeneration<0)
        return Promise.reject(Object.assign(Error("Review this Visit before deleting."),{code:"INVALID_DELETE_AUTHORIZATION",commitState:"NOT_COMMITTED"}));
      const frozen=Object.freeze({visitId,databaseInstanceId,expectedRecordRevision,displayedDatabaseGeneration});
      return invoke("DELETING", "deleteById", [visitId, { authorization:frozen, operationId }], operationId, "READY", pageToken);
    },
    applyChanges(changes, options = {}, operationId, pageToken = null) { return invoke("SAVING", "applyChanges", [changes, { ...options, operationId }], operationId, "READY", pageToken); },
  });
}