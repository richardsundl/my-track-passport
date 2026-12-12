import { areSupportedValuesEqual, cloneSupportedValue } from "../storage/records/value-snapshot.mjs";
import { createUuidV4 } from "../shared/uuid-v4.mjs";

/** Narrow UI boundary: no Repository, Cache controller, capability, lease or replaceAll reference escapes. */
export function createD3UiApi(runtime) {
  if (!runtime || !runtime.service || !runtime.controller || typeof runtime.service.getAll !== "function") throw new TypeError("A ready candidate Runtime is required.");
  const service = runtime.service;
  let active = null;
  let pageHold = null;
  let exportPending = null;
  const importTickets = new WeakMap();
  let pause = null;
  const listeners = new Set();
  let unsubscribeService = null;
  const status = () => Object.freeze({
    operation: active?.kind ?? pageHold?.kind ?? (exportPending ? "EXPORTING" : "IDLE"),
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
    return state.state === "READY" && state.operation === "IDLE" && integrity.trusted && !pause && !active && !pageHold && !exportPending && service.getCoordinatorStatus().webLocksAvailable;
  };
  function invoke(kind, method, args, operationId, requiredState = "READY", pageToken = null) {
    if (typeof operationId !== "string" || !operationId) return Promise.reject(Object.assign(new Error("A stable operationId is required."), { code: "INVALID_OPERATION_ID", commitState: "NOT_COMMITTED" }));
    if ((pageHold && pageHold.token !== pageToken) || (!pageHold && pageToken !== null)) return Promise.reject(Object.assign(new Error("A different page operation owns the Visit Records controls."), { code: "UI_OPERATION_IN_PROGRESS", commitState: "NOT_COMMITTED" }));
    if (active) {
      if (active.id === operationId && active.method === method && areSupportedValuesEqual(active.args, args, { allowBlob: false })) return active.promise;
      return Promise.reject(Object.assign(new Error("Another Visit Record operation is already in progress."), { code: "UI_OPERATION_IN_PROGRESS", commitState: "NOT_COMMITTED" }));
    }
    if (pageHold?.commandStarted) return Promise.reject(Object.assign(new Error("This page operation has already submitted its one command."), { code: "PAGE_OPERATION_ALREADY_SUBMITTED", commitState: "NOT_COMMITTED" }));
    if (exportPending) return Promise.reject(Object.assign(new Error("Export is capturing a stable committed snapshot; no mutation was started."), { code: "EXPORT_SNAPSHOT_IN_PROGRESS", commitState: "NOT_COMMITTED" }));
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
  function exportAbortError() { return Object.assign(new Error("The export snapshot request was cancelled before a snapshot was returned."), { name: "AbortError", code: "EXPORT_ABORTED", commitState: "NOT_COMMITTED" }); }
  function throwIfExportAborted(signal) { if (signal?.aborted) throw exportAbortError(); }
  function watchExportAbort(signal) {
    if (!signal) return { promise: new Promise(() => {}), dispose() {} };
    let listener;
    const promise = new Promise((_, reject) => {
      listener = () => reject(exportAbortError());
      if (signal.aborted) listener();
      else signal.addEventListener("abort", listener, { once: true });
    });
    return { promise, dispose() { signal.removeEventListener("abort", listener); } };
  }
  function raceExportAbort(promise, abort) { return Promise.race([promise, abort.promise]); }
  return Object.freeze({
    getState: () => service.getState(),
    getAll: () => service.getAll(),
    getById: id => service.getById(id),
    getRevision: id => service.getRevision(id),
    getDatasetRevision: () => service.getDatasetRevision(),
    getExportSnapshot({ signal } = {}) {
      if (signal !== undefined && (signal === null || typeof signal.aborted !== "boolean" || typeof signal.addEventListener !== "function")) return Promise.reject(new TypeError("Export signal must be an AbortSignal."));
      if (signal?.aborted) return Promise.reject(exportAbortError());
      if (pageHold) return Promise.reject(Object.assign(new Error("Export is unavailable while the page is completing a Visit Records operation."), { code: "UI_OPERATION_IN_PROGRESS", commitState: "NOT_COMMITTED" }));
      // Exports are deliberately not coalesced: each caller owns its own signal.
      // A second caller is rejected so it cannot cancel or inherit another caller's request.
      if (exportPending) return Promise.reject(Object.assign(new Error("Another export snapshot request is already pending."), { code: "EXPORT_ALREADY_PENDING", commitState: "NOT_COMMITTED" }));
      const earlierOperation = active?.promise;
      const item = {};
      const abort = watchExportAbort(signal);
      const read = (async () => {
        if (earlierOperation) await raceExportAbort(earlierOperation, abort);
        throwIfExportAborted(signal);
        const snapshot = await raceExportAbort(service.getExportSnapshot({ signal }), abort);
        throwIfExportAborted(signal);
        return snapshot;
      })().finally(() => abort.dispose());
      item.promise = read.finally(() => { if (exportPending === item) exportPending = null; });
      exportPending = item;
      return item.promise;
    },
    createRecordId: () => createUuidV4(globalThis.crypto),
    canMutate,
    beginPageOperation(kind) {
      if (typeof kind !== "string" || !kind.trim()) throw new TypeError("A page operation kind is required.");
      if (active || pageHold || exportPending || pause) throw Object.assign(new Error("Another Visit Records operation is active."), { code: "UI_OPERATION_IN_PROGRESS", commitState: "NOT_COMMITTED" });
      const recoveryOperation = kind === "RESTORING" || kind === "MAINTAINING";
      const state = service.getState();
      const permitted = recoveryOperation
        ? state.state === "ERROR" && service.getCoordinatorStatus().webLocksAvailable && !service.isWritePaused()
        : canMutate();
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
    getCoordinatorStatus: service.getCoordinatorStatus,
    canCoordinateWrites: () => service.getCoordinatorStatus().webLocksAvailable && !service.isWritePaused() && !pageHold && !active && !exportPending,
    async reconcile() {
      const source = typeof runtime.getSourceState === "function" ? runtime.getSourceState() : null;
            const controllerState = runtime.controller.getState?.();
      const authorizedUnknownRecoveryCheck = pause?.commitState === "UNKNOWN"
        && controllerState?.status === "ERROR"
        && ["RECOVERY_REQUIRED", "INDEXEDDB_PRIMARY"].includes(source?.kind);
      if ((controllerState?.status === "ERROR" && !authorizedUnknownRecoveryCheck) || source?.kind === "LEGACY_MAINTENANCE_REQUIRED") throw Object.assign(new Error("Initialization recovery and legacy maintenance require their dedicated protected flows."), { code: "DEDICATED_RECOVERY_REQUIRED", commitState: "NOT_COMMITTED" });
      if (active || pageHold || exportPending) throw Object.assign(new Error("Wait for the active Visit Records operation before checking storage."), { code: "UI_OPERATION_IN_PROGRESS", commitState: "NOT_COMMITTED" });
      active = { id: "explicit-storage-check", kind: "CHECKING_STORAGE", method: "reconcile", args: [], promise: null }; emit();
      const item = active;
      try {
        const result = typeof runtime.reconcile === "function" ? await runtime.reconcile() : await service.reconcile();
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
    async captureIndexedDBRecovery() {
      if (active || pageHold || exportPending) throw Object.assign(new Error("Wait for the current page operation before inspecting recovery data."), { code: "UI_OPERATION_IN_PROGRESS", commitState: "NOT_COMMITTED" });
      if (typeof runtime.captureIndexedDBRecovery !== "function") throw Object.assign(new Error("IndexedDB recovery diagnostics are unavailable."), { code: "RECOVERY_DIAGNOSTICS_UNAVAILABLE", commitState: "NOT_COMMITTED" });
      const item = { id: "idb-recovery-diagnostic", kind: "INSPECTING_RECOVERY", method: "captureIndexedDBRecovery", args: [], promise: null }; active = item; emit();
      try { return await runtime.captureIndexedDBRecovery(); }
      finally { if (active === item) active = null; emit(); }
    },
    prepareIndexedDBRestore(text) {
      if (active || pageHold || exportPending || typeof runtime.prepareIndexedDBRestore !== "function") throw Object.assign(new Error("Recovery cannot be prepared while another operation is active."), { code: "RESTORE_NOT_READY", commitState: "NOT_COMMITTED" });
      return runtime.prepareIndexedDBRestore(text);
    },
    async executeIndexedDBRestore(prepared, operationId, { confirmed = false, preRestoreBackupSavedConfirmed = false, pageToken = null } = {}) {
      if (typeof operationId !== "string" || !operationId) throw Object.assign(new Error("A stable restore operation id is required."), { code: "INVALID_OPERATION_ID", commitState: "NOT_COMMITTED" });
      if ((pageHold && pageHold.token !== pageToken) || (!pageHold && pageToken !== null)) throw Object.assign(new Error("A different page operation owns the Visit Records controls."), { code: "UI_OPERATION_IN_PROGRESS", commitState: "NOT_COMMITTED" });
      if (active || exportPending || !service.getCoordinatorStatus().webLocksAvailable || service.getState().state !== "ERROR" || service.isWritePaused()) throw Object.assign(new Error("IndexedDB recovery is not currently authorised by the managed state and shared lock."), { code: "RESTORE_NOT_READY", commitState: "NOT_COMMITTED" });
      if (pageHold?.commandStarted) throw Object.assign(new Error("This page operation has already submitted its recovery command."), { code: "PAGE_OPERATION_ALREADY_SUBMITTED", commitState: "NOT_COMMITTED" });
      if (!prepared || confirmed !== true || preRestoreBackupSavedConfirmed !== true) throw Object.assign(new Error("A current ticket, saved-diagnostic acknowledgement and final replacement confirmation are required."), { code: "RESTORE_CONFIRMATION_REQUIRED", commitState: "NOT_COMMITTED" });
      const item = { id: operationId, kind: "RESTORING", method: "executeIndexedDBRestore", args: [], promise: null };
      if (pageHold) pageHold.commandStarted = true; active = item; emit();
      item.promise = Promise.resolve().then(() => runtime.executeIndexedDBRestore(prepared, { confirmed, preRestoreBackupSavedConfirmed }))
        .then(result => {
          if (result?.commitState !== "COMMITTED" || result?.cachePublished !== true) {
            const state = ["NOT_COMMITTED", "COMMITTED", "UNKNOWN"].includes(result?.commitState) ? result.commitState : "UNKNOWN";
            if (state !== "NOT_COMMITTED") pause = { code: result?.code || state, commitState: state, message: "Restore requires explicit result review; do not retry." };
            throw Object.assign(new Error("Restore did not return a committed and trusted Cache result."), { code: state === "COMMITTED" ? "COMMITTED_CACHE_STALE" : state === "UNKNOWN" ? "COMMIT_UNKNOWN" : "RESTORE_NOT_COMMITTED", commitState: state });
          }
          return result;
        }, error => {
          const state = ["NOT_COMMITTED", "COMMITTED", "UNKNOWN"].includes(error?.commitState) ? error.commitState : "UNKNOWN";
          if (state !== "NOT_COMMITTED") pause = { code: error?.code || state, commitState: state, message: error?.message || "Restore result requires explicit review." };
          if (error?.commitState === state) throw error;
          throw Object.assign(new Error(error?.message || "Restore result could not be determined."), { code: error?.code || "COMMIT_OUTCOME_UNKNOWN", commitState: state, cause: error });
        }).finally(() => { if (active === item) active = null; emit(); });
      return item.promise;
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
    deleteById(id, expectedRevision, operationId, pageToken = null) { return invoke("DELETING", "deleteById", [id, { expectedRevision, operationId }], operationId, "READY", pageToken); },
    applyChanges(changes, options = {}, operationId, pageToken = null) { return invoke("SAVING", "applyChanges", [changes, { ...options, operationId }], operationId, "READY", pageToken); },
    prepareImport(records, pageToken = null) {
      if ((pageHold && pageHold.token !== pageToken) || (!pageHold && pageToken !== null) || !Array.isArray(records) || service.getState().state !== "READY" || active || exportPending || pause || (typeof service.getIntegrityStatus === "function" && !service.getIntegrityStatus().trusted)) throw Object.assign(new Error("Import cannot be prepared while Visit Records are unavailable or another operation is active."), { code: "IMPORT_NOT_READY", commitState: "NOT_COMMITTED" });
      const owned = cloneSupportedValue(records, { allowBlob: false });
      const ticket = Object.freeze({});
      importTickets.set(ticket, Object.freeze({ records: owned, expectedDatasetRevision: service.getDatasetRevision() }));
      return ticket;
    },
    commitConfirmedImport(ticket, operationId, pageToken = null) {
      const intent = ticket && typeof ticket === "object" ? importTickets.get(ticket) : null;
      if (!intent) return Promise.reject(Object.assign(new Error("A current, unconsumed Import confirmation is required."), { code: "IMPORT_CONFIRMATION_REQUIRED", commitState: "NOT_COMMITTED" }));
      importTickets.delete(ticket);
      return invoke("IMPORTING", "replaceAll", [intent.records, { expectedDatasetRevision: intent.expectedDatasetRevision, operationId }], operationId, "READY", pageToken);
    },
    cancelImport(ticket) { if (ticket && typeof ticket === "object") importTickets.delete(ticket); },
    restoreFromError(candidate, originalRaw, operationId, pageToken = null) {
      const source = typeof runtime.getSourceState === "function" ? runtime.getSourceState() : null;
      if (source?.kind !== "ERROR" || typeof source.raw !== "string" || source.raw !== originalRaw || ["READ_FAILED", "STORAGE_UNAVAILABLE"].includes(source.error?.code)) return Promise.reject(Object.assign(new Error("Dedicated Restore is unavailable for this initialization state."), { code: "RESTORE_NOT_AUTHORIZED", commitState: "NOT_COMMITTED" }));
      return invoke("RESTORING", "restoreFromError", [candidate, { originalRaw, operationId }], operationId, "ERROR", pageToken);
    },
    maintainLegacy(candidate, originalRaw, operationId, pageToken = null) {
      const source = typeof runtime.getSourceState === "function" ? runtime.getSourceState() : null;
      if (source?.kind !== "LEGACY_MAINTENANCE_REQUIRED" || source.raw !== originalRaw) return Promise.reject(Object.assign(new Error("Legacy maintenance is unavailable for this source state."), { code: "LEGACY_MAINTENANCE_NOT_AUTHORIZED", commitState: "NOT_COMMITTED" }));
      return invoke("MAINTAINING", "maintainLegacy", [candidate, { originalRaw, operationId }], operationId, "ERROR", pageToken);
    }
  });
}

