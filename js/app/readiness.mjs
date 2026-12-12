import { createLocalStorageVisitRecordRepository, VISIT_RECORDS_KEY } from "../storage/legacy/localstorage-repository.mjs";
import { createVisitRecordCache } from "../storage/records/committed-cache.mjs";
import { createVisitRecordService } from "../storage/records/visit-record-service.mjs";
import { createWriteCoordinator } from "../storage/records/write-coordinator.mjs";
import { areSupportedValuesEqual, cloneSupportedValue } from "../storage/records/value-snapshot.mjs";
import { migrateVisitRecordsDetached, validateVisitRecords } from "../visits/visit-domain.mjs";

export const D2_STATES = Object.freeze({ UNINITIALISED:"UNINITIALISED", LOADING:"LOADING", READY:"READY", ERROR:"ERROR" });

export function createD2Runtime({ storage = globalThis.localStorage, validateRecords = validateVisitRecords, migrateRecords = migrateVisitRecordsDetached, coordinatorOptions = {}, enabledMutationOperations = [] } = {}) {
  if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") throw new TypeError("A candidate LocalStorage implementation is required.");
  if (typeof validateRecords !== "function" || typeof migrateRecords !== "function") throw new TypeError("Production domain validator and pure migration are required.");
  const cache = createVisitRecordCache();
  const coordinator = createWriteCoordinator(coordinatorOptions);
  let source = Object.freeze({ kind:"UNINITIALISED", keyPresent:null, raw:null, legacyMaintenanceRequired:false });
  let initializationPromise = null;
  let service;
  const baseRepository = createLocalStorageVisitRecordRepository({ getStorage: () => storage, validateRecords });
  async function readManagedSnapshot(operation = "readSnapshot") {
    let snapshot;
    try { snapshot = await baseRepository.readInitializationSnapshot(operation); }
    catch (error) {
      const raw = typeof error?.raw === "string" ? error.raw : null;
      source = Object.freeze({ kind:"ERROR", keyPresent:raw !== null ? true : null, raw, legacyMaintenanceRequired:false, error });
      throw error;
    }
    source = Object.freeze({ kind:snapshot.keyPresent ? (snapshot.records.length ? "PRESENT" : "EMPTY_ARRAY") : "MISSING_KEY", keyPresent:snapshot.keyPresent, raw:snapshot.raw, legacyMaintenanceRequired:false });
    let migrated;
    try {
      const migrationInput = cloneSupportedValue(snapshot.records, { allowBlob:false });
      migrated = migrateRecords(migrationInput);
      if (!Array.isArray(migrated)) throw new TypeError("Legacy migration must return a Visit Records array.");
      validateRecords(migrated);
    } catch (cause) {
      const error = Object.assign(new Error(`Stored Visit Records are invalid after supported migration: ${cause?.message || cause}`), { code:"INITIALIZATION_VALIDATION_FAILED", cause, raw:snapshot.raw });
      source = Object.freeze({ kind:"ERROR", keyPresent:snapshot.keyPresent, raw:snapshot.raw, legacyMaintenanceRequired:false, error });
      throw error;
    }
    if (!areSupportedValuesEqual(migrated, snapshot.records, { allowBlob:false })) {
      const error = Object.assign(new Error("Stored records require legacy maintenance; no writeback or transformed Cache publication was performed."), { code:"LEGACY_MAINTENANCE_REQUIRED", raw:snapshot.raw });
      source = Object.freeze({ ...source, kind:"LEGACY_MAINTENANCE_REQUIRED", legacyMaintenanceRequired:true, error });
      throw error;
    }
    return Object.freeze({ ...snapshot, records:snapshot.records });
  }
  const repository = Object.freeze({
    ...baseRepository,
    readSnapshot: readManagedSnapshot,
    async getAll() { return (await readManagedSnapshot("getAll")).records; }
  });
  service = createVisitRecordService({
    repository, cache, validateRecords, coordinator,
    mutationsEnabled: enabledMutationOperations.length > 0,
    allowedOperations: enabledMutationOperations,
    authorizeSpecialOperation(operation) {
      if (operation === "restoreFromError") return source.kind === "ERROR" && typeof source.raw === "string" && ["INVALID_JSON", "INVALID_STORED_STRUCTURE", "INITIALIZATION_VALIDATION_FAILED"].includes(source.error?.code);
      if (operation === "maintainLegacy") return source.kind === "LEGACY_MAINTENANCE_REQUIRED" && typeof source.raw === "string";
      return false;
    },
    onSpecialCommit(rows) {
      source = Object.freeze({ kind: rows.length ? "PRESENT" : "EMPTY_ARRAY", keyPresent: true, raw: JSON.stringify(rows), legacyMaintenanceRequired: false });
    }
  });
  const controller = Object.freeze({
    getState() {
      const state = cache.getState();
      return Object.freeze({ status:state.state, error:state.error || source.error || null, recordCount:state.count, source });
    },
    initialize() {
      if (!initializationPromise) {
        source = Object.freeze({ kind:"LOADING", keyPresent:null, raw:null, legacyMaintenanceRequired:false });
        initializationPromise = service.initialize().then(() => {
          if (source.kind === "LOADING" || source.kind === "UNINITIALISED") source = Object.freeze({ kind:"READY", keyPresent:null, raw:null, legacyMaintenanceRequired:false });
          return controller.getState();
        }).catch(error => {
          if (source.kind === "UNINITIALISED" || source.kind === "LOADING") source = Object.freeze({ kind:"ERROR", keyPresent:null, raw:null, legacyMaintenanceRequired:false, error });
          throw error;
        });
      }
      return initializationPromise;
    }
  });
  return Object.freeze({ cache, service, repository, coordinator, controller, getSourceState:() => source, getSnapshot:() => service.getAll() });
}

/** App-level initializer: one exact shared Promise for all callers in a page lifetime. */
export function createD2ApplicationInitializer(runInitialization, onFailure = () => {}) {
  if (typeof runInitialization !== "function" || typeof onFailure !== "function") throw new TypeError("Initialization and failure handlers are required.");
  let promise = null;
  return Object.freeze({ initialize() {
    if (!promise) promise = Promise.resolve().then(runInitialization).catch(error => {
      try { onFailure(error); } catch { /* preserve the original initialization error */ }
      throw error;
    });
    return promise;
  } });
}

/** Tracks Visit and Directory readiness independently; Retry never reruns Visit initialization. */
export function createD2ReadinessBarrier({ loadTracks, initializeVisit } = {}) {
  if (typeof loadTracks !== "function" || typeof initializeVisit !== "function") throw new TypeError("Track and Visit initializers are required.");
  let initializationPromise = null;
  let retryPromise = null;
  let retryGeneration = 0;
  let tracks = Object.freeze({ status:"UNINITIALISED", value:null, error:null });
  let visit = Object.freeze({ status:"UNINITIALISED", value:null, error:null });
  const snapshot = () => Object.freeze({ tracks, visit, ready:tracks.status === "READY" && visit.status === "READY" });
  const runTrackLoad = async generation => {
    tracks = Object.freeze({ status:"LOADING", value:null, error:null });
    try {
      const value = await loadTracks();
      if (generation === retryGeneration) tracks = value === false
        ? Object.freeze({ status:"ERROR", value:false, error:new Error("Track Directory did not load.") })
        : Object.freeze({ status:"READY", value, error:null });
    } catch (error) {
      if (generation === retryGeneration) tracks = Object.freeze({ status:"ERROR", value:null, error });
    }
  };
  const runVisitLoad = async () => {
    visit = Object.freeze({ status:"LOADING", value:null, error:null });
    try {
      const value = await initializeVisit();
      visit = Object.freeze({ status:value?.status === "READY" ? "READY" : "ERROR", value, error:value?.status === "READY" ? null : value?.error || null });
    } catch (error) { visit = Object.freeze({ status:"ERROR", value:null, error }); }
  };
  return Object.freeze({
    initialize() {
      if (!initializationPromise) {
        const generation = retryGeneration;
        initializationPromise = Promise.all([runTrackLoad(generation), runVisitLoad()]).then(snapshot);
      }
      return initializationPromise;
    },
    retryTracks() {
      if (retryPromise) return retryPromise;
      if (tracks.status === "READY") return Promise.resolve(snapshot());
      const generation = ++retryGeneration;
      retryPromise = runTrackLoad(generation).then(snapshot).finally(() => { if (generation === retryGeneration) retryPromise = null; });
      return retryPromise;
    },
    updateVisitState(value) {
      if (!initializationPromise) throw new Error("The readiness barrier must be initialized before publishing a Visit state.");
      if (!value || !["LOADING", "READY", "ERROR"].includes(value.status)) throw new TypeError("A valid managed Visit state is required.");
      visit = Object.freeze({ status:value.status, value, error:value.status === "READY" ? null : value.error || null });
      return snapshot();
    },
    getState: snapshot
  });
}
