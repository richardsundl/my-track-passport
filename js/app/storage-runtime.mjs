import { createVisitRecordCache } from "../storage/records/committed-cache.mjs";
import { createVisitRecordService } from "../storage/records/visit-record-service.mjs";
import { createWriteCoordinator } from "../storage/records/write-coordinator.mjs";
const SHARED_WRITE_LOCK = 'my-track-passport:visit-records:write';
import { createLocalStorageVisitRecordRepository, VISIT_RECORDS_KEY } from "../storage/legacy/localstorage-repository.mjs";
import { createIndexedDBV2Connector } from "../storage/indexeddb/schema-v2-connector.mjs";
import { createManagedIndexedDBRepository } from "../storage/indexeddb/managed-repository.mjs";
import { createCopyVerifySwitchMigration } from "../storage/authority/copy-verify-switch.mjs";
import { inspectStorageEvidence } from "../storage/authority/evidence-inspector.mjs";
import { MIGRATION_MARKER_KEY, validateMigrationMarker } from "../storage/authority/migration-marker.mjs";
import { datasetRevision } from "../storage/records/dataset-revision.mjs";
import { createUuidV4 } from "../shared/uuid-v4.mjs";
import { diagnoseIndexedDBRecovery } from "../storage/recovery/diagnostics.mjs";
import { captureRestoreEvidence, createDiagnosticExport, prepareRestoreTicket, executeRestoreTicket } from "../storage/recovery/json-workflows.mjs";
import { createRestoreAuthorityProof, sameRestoreAuthorityProof } from "../storage/recovery/restore-authority-evidence.mjs";
import { createIndexedDBReconciliation } from "../storage/recovery/reconciliation.mjs";
import { assertDatabaseConfiguration, PRODUCTION_DATABASE_CONFIG } from "../storage/indexeddb/database-config.mjs";

const denied = (code, message) => Object.assign(new Error(message), { code, commitState: "NOT_COMMITTED" });

/** One application Runtime with a stable Service, Cache and Coordinator. Repository selection is permitted only after fresh source inspection. */
export function createApplicationStorageRuntime({ storage = globalThis.localStorage, indexedDB = globalThis.indexedDB,
  databaseConfig = PRODUCTION_DATABASE_CONFIG, validateRecords, validateWriteRecord, migrateRecords, locksProvider = globalThis.navigator?.locks, cryptoObject = globalThis.crypto,
  enabledMutationOperations = ["add", "update", "deleteById", "applyChanges", "replaceAll", "restoreFromError", "maintainLegacy"] } = {}) {
  if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") throw new TypeError("Managed LocalStorage is required.");
  const databaseName = assertDatabaseConfiguration(databaseConfig);
  if (typeof validateRecords !== "function" || typeof migrateRecords !== "function") throw new TypeError("Approved domain validation and migration functions are required.");
  const coordinator = createWriteCoordinator({ locksProvider });
  const cache = createVisitRecordCache();
  let source = Object.freeze({ kind: "UNINITIALISED", classification: null, evidence: null });
  let activeRepository = null;
  let idbConnection = null;
  let initializePromise = null;
  let initialised = false;
  let recoveryRepository = null;
  let recoveryConnector = null;
  let recoveryCapture = null;
  let recoveryAuthorizationArmed = false;
  const recoveryTickets = new WeakSet();

  const inspect = async () => inspectStorageEvidence({ storage, indexedDB, databaseName, validateRecords });
  const publishEvidence = value => {
    source = Object.freeze({ kind: value.classification.state, classification: value.classification,
      reason: value.classification.reason, evidence: value });
    return source;
  };
  const currentAuthority = async expected => {
    const value = await inspect();
    const classification = value.classification;
    if (classification.state !== expected || classification.canWriteBusinessData !== true) {
      publishEvidence(value);
      throw denied("STORAGE_AUTHORITY_CHANGED", `The selected storage source is now ${classification.state}; no write was started.`);
    }
    publishEvidence(value);
    return classification;
  };
  const localRepository = createLocalStorageVisitRecordRepository({
    getStorage: () => storage, validateRecords,
    getWriteAuthority: () => currentAuthority("LOCAL_PRIMARY")
  });

  async function openPrimaryIndexedDB() {
    const evidence = await inspect();
    publishEvidence(evidence);
    if (evidence.classification.state !== "INDEXEDDB_PRIMARY" || !evidence.classification.canWriteBusinessData) {
      throw denied("INDEXEDDB_NOT_PRIMARY", `IndexedDB is not a verified primary source (${evidence.classification.state}).`);
    }
    const connector = createIndexedDBV2Connector({ indexedDB, dbName: databaseName });
    const opened = await connector.openExisting();
    if (opened.state !== "PRESENT" || !opened.db) { connector.close(); throw denied("INDEXEDDB_OPEN_FAILED", `The verified primary database could not be opened (${opened.reason || opened.state}).`); }
    if (idbConnection) { try { idbConnection.close(); } catch {} }
    idbConnection = opened.db;
    return createManagedIndexedDBRepository({ connection: idbConnection, validateRecords });
  }

  const repository = Object.freeze({
    async readSnapshot(operation) { if (!activeRepository) throw denied("SOURCE_NOT_SELECTED", "Choose a verified storage source before reading Visit Records."); return activeRepository.readSnapshot(operation); },
    async getAll() { if (!activeRepository) throw denied("SOURCE_NOT_SELECTED", "Choose a verified storage source before reading Visit Records."); return activeRepository.getAll(); },
    async getById(id) { if (!activeRepository) throw denied("SOURCE_NOT_SELECTED", "Choose a verified storage source before reading Visit Records."); return activeRepository.getById(id); },
    assertWriteAuthority: async options => {
      if (!activeRepository) throw denied("SOURCE_NOT_SELECTED", "No verified storage source is active.");
      const expected = source.kind;
      if (!["LOCAL_PRIMARY", "INDEXEDDB_PRIMARY"].includes(expected)) throw denied("STORAGE_AUTHORITY_CHANGED", `Writes are unavailable while storage is ${expected}.`);
      await currentAuthority(expected);
      if (typeof activeRepository.assertWriteAuthority === "function") return activeRepository.assertWriteAuthority(options);
      return true;
    },
    add: (...args) => activeRepository.add(...args),
    update: (...args) => activeRepository.update(...args),
    deleteById: (...args) => activeRepository.deleteById(...args),
    applyChanges: (...args) => activeRepository.applyChanges(...args),
    replaceAll: (...args) => activeRepository.replaceAll(...args),
    restoreFromError: (...args) => activeRepository.restoreFromError(...args),
    maintainLegacy: (...args) => activeRepository.maintainLegacy(...args),
    restoreAuthorized: (...args) => activeRepository.restoreAuthorized(...args),
    readRecoverySnapshot: (...args) => activeRepository.readRecoverySnapshot(...args)
  });

  async function verifyRecoveryAuthority(expectedProof) {
    if (!recoveryRepository || typeof recoveryRepository.readRecoverySnapshot !== "function") return false;
    const diagnostic = await diagnoseIndexedDBRecovery({ storage, indexedDB, databaseName, validateRecords, service });
    const snapshot = await recoveryRepository.readRecoverySnapshot();
    const actualProof = createRestoreAuthorityProof({ databaseName, diagnostic, snapshot });
    return sameRestoreAuthorityProof(expectedProof, actualProof);
  }
  const service = createVisitRecordService({ repository, cache, validateRecords, validateWriteRecord, coordinator,
    mutationsEnabled: true, allowedOperations: enabledMutationOperations,
    verifyRecoveryAuthority,
    authorizeSpecialOperation(operation) {
      return source.kind === "RECOVERY_REQUIRED" && operation === "restoreFromError"
        || source.kind === "LEGACY_MAINTENANCE_REQUIRED" && operation === "maintainLegacy"
        || operation === "restoreIndexedDB" && recoveryAuthorizationArmed === true;
    }
  });
  const controller = Object.freeze({
    getState() {
      const state = cache.getState();
      return Object.freeze({ status: state.state, error: state.error || null, recordCount: state.count, source });
    },
    async initialize() { return initialize(); }
  });

  async function initialize() {
    if (initializePromise) return initializePromise;
    initializePromise = (async () => {
      const evidence = await inspect(); publishEvidence(evidence);
      if (source.kind === "NEW_INSTALL" || source.kind === "SOURCE_CHOICE_REQUIRED") {
        return Object.freeze({ status: source.kind, error: null, recordCount: evidence.localStorage.recordCount ?? null, source });
      }
      if (source.kind === "LOCAL_PRIMARY" || ["COPYING", "COPIED_UNVERIFIED", "VERIFIED_READY"].includes(source.kind)) activeRepository = localRepository;
      else if (source.kind === "INDEXEDDB_PRIMARY") activeRepository = await openPrimaryIndexedDB();
      else {
        const error = Object.assign(new Error(`Storage requires review (${source.kind}: ${source.reason}).`), { code: source.reason || "STORAGE_RECOVERY_REQUIRED" });
        source = Object.freeze({ ...source, error });
        try { await service.initialize(); } catch { /* the one managed Cache Controller records ERROR; no diagnostic preview is published */ }
        return Object.freeze({ status: "ERROR", error, recordCount: null, source });
      }
      const result = await service.initialize();
      initialised = true;
      return Object.freeze({ status: result.state, error: result.error || null, recordCount: result.count, source });
    })().catch(error => { initializePromise = null; throw error; });
    return initializePromise;
  }

  async function persistLocalMarker(localEvidence) {
    if (!localEvidence || !["VALID_EMPTY", "VALID_NONEMPTY"].includes(localEvidence.state)) throw denied("LOCAL_SOURCE_INVALID", "LocalStorage does not contain a valid Visit Records array.");
    const raw = storage.getItem(VISIT_RECORDS_KEY);
    if (raw === null) throw denied("LOCAL_SOURCE_MISSING", "The visitRecords key disappeared before LocalStorage was selected.");
    const parsed = JSON.parse(raw);
    const markerId = createUuidV4(cryptoObject);
    const marker = Object.freeze({ app: "My Track Passport", markerVersion: 1, migrationId: markerId,
      state: "LOCAL_PRIMARY", transitionId: markerId, updatedAt: new Date().toISOString(),
      source: Object.freeze({ kind: "LOCAL_STORAGE", key: VISIT_RECORDS_KEY, datasetRevision: datasetRevision(parsed), recordCount: parsed.length }),
      destination: null });
    if (validateMigrationMarker(marker).state !== "VALID") throw denied("LOCAL_MARKER_INVALID", "Could not construct a valid LocalStorage source receipt.");
    const serialized = JSON.stringify(marker);
    storage.setItem(MIGRATION_MARKER_KEY, serialized);
    if (storage.getItem(MIGRATION_MARKER_KEY) !== serialized) throw denied("LOCAL_MARKER_READBACK_FAILED", "The LocalStorage source receipt could not be verified.");
    const checked = await inspect();
    if (checked.classification.state !== "LOCAL_PRIMARY" || !checked.classification.canWriteBusinessData
      || checked.localStorage.recordCount !== parsed.length || checked.localStorage.datasetRevision !== marker.source.datasetRevision) {
      publishEvidence(checked); throw denied("LOCAL_PRIMARY_NOT_VERIFIED", "The selected LocalStorage source did not pass final verification.");
    }
    publishEvidence(checked); activeRepository = localRepository;
    const result = await service.initialize(); initialised = true;
    initializePromise = Promise.resolve(Object.freeze({ status: result.state, error: result.error || null, recordCount: result.count, source }));
    return controller.getState();
  }

  async function chooseLocalStorage() {
    if (!coordinator.getStatus().webLocksAvailable || coordinator.getLockName() !== SHARED_WRITE_LOCK) throw denied("WEB_LOCKS_UNAVAILABLE", "LocalStorage cannot be selected without the shared cross-tab write lock.");
    return coordinator.submitWrite({ operationId: `source-choice-${createUuidV4(cryptoObject)}`, fingerprint: `select-local:${databaseName}`,
      execute: async lease => {
        if (!lease || lease.lockName !== SHARED_WRITE_LOCK) throw denied("SOURCE_CHOICE_LOCK_REQUIRED", "The shared Visit Records lock was not acquired.");
        const evidence = await inspect(); publishEvidence(evidence);
        if (source.kind === "NEW_INSTALL") {
          if (evidence.marker.state !== "ABSENT" || evidence.indexedDB.state !== "ABSENT" || evidence.localStorage.state !== "MISSING_KEY") throw denied("NEW_INSTALL_PRECONDITION_CHANGED", "New-install evidence changed; no data was initialized.");
          storage.setItem(VISIT_RECORDS_KEY, "[]");
          if (storage.getItem(VISIT_RECORDS_KEY) !== "[]") throw denied("INITIAL_DATA_READBACK_FAILED", "The empty Visit Records value could not be verified. No source receipt was written.");
          const afterKey = await inspect(); publishEvidence(afterKey);
          if (afterKey.localStorage.state !== "VALID_EMPTY" || afterKey.marker.state !== "ABSENT" || afterKey.indexedDB.state !== "ABSENT") throw denied("NEW_INSTALL_CHANGED_AFTER_KEY_WRITE", "Storage changed after initialisation; no source receipt was written.");
          await persistLocalMarker(afterKey.localStorage);
        } else if (source.kind === "SOURCE_CHOICE_REQUIRED") {
          if (evidence.marker.state !== "ABSENT" || evidence.indexedDB.state !== "ABSENT" || !["VALID_EMPTY", "VALID_NONEMPTY"].includes(evidence.localStorage.state)) throw denied("SOURCE_CHOICE_PRECONDITION_CHANGED", "The existing LocalStorage data cannot be selected safely.");
          // Preserve the exact existing raw visitRecords string; only a source receipt is added.
          await persistLocalMarker(evidence.localStorage);
        } else throw denied("SOURCE_CHOICE_NOT_REQUIRED", `LocalStorage cannot be selected while storage is ${source.kind}.`);
        return controller.getState();
      }
    });
  }

  const migration = createCopyVerifySwitchMigration({ storage, indexedDB, databaseConfig, validateRecords, coordinator, cryptoObject });
  async function migrateToIndexedDB({ sourceChoiceConfirmed, switchConfirmed } = {}) {
    if (!sourceChoiceConfirmed || !switchConfirmed) throw denied("MIGRATION_AUTHORIZATION_REQUIRED", "Both source and IndexedDB switch confirmations are required.");
    const result = await migration.execute({ sourceChoiceConfirmed, switchConfirmed });
    const evidence = await inspect(); publishEvidence(evidence);
    if (source.kind !== "INDEXEDDB_PRIMARY") throw denied("CUTOVER_NOT_VERIFIED", "IndexedDB authority was not confirmed after migration.");
    activeRepository = await openPrimaryIndexedDB();
    const reconciled = await service.reconcile();
    initialised = true;
    initializePromise = Promise.resolve(Object.freeze({ status: reconciled.state, error: null, recordCount: reconciled.count, source }));
    return Object.freeze({ migration: result, state: controller.getState() });
  }

  async function captureIndexedDBRecovery() {
    const diagnostic = await diagnoseIndexedDBRecovery({ storage, indexedDB, databaseName, validateRecords, service });
    if (!["INDEXEDDB_PRIMARY", "RECOVERY_REQUIRED"].includes(diagnostic.classification.state)
      || ["ABSENT", "UNKNOWN"].includes(diagnostic.indexedDB.databaseState)) {
      throw denied("RECOVERY_AUTHORITY_UNPROVEN", "The current IndexedDB source cannot be proven as the recovery target; no replacement is available.");
    }
    if (diagnostic.indexedDB.state !== "READABLE_DIAGNOSTIC") {
      throw denied("RECOVERY_SNAPSHOT_UNREADABLE", "The existing IndexedDB records or metadata cannot be fully read for a recovery copy. Restore is unavailable.");
    }
    if (!recoveryConnector || !recoveryRepository) {
      const connector = createIndexedDBV2Connector({ indexedDB, dbName: databaseName });
      const opened = await connector.openExisting();
      if (opened.state !== "PRESENT" || !opened.db) { connector.close(); throw denied("RECOVERY_DATABASE_UNAVAILABLE", "The existing IndexedDB database could not be opened without creating or upgrading it."); }
      if (recoveryConnector) recoveryConnector.close();
      recoveryConnector = connector;
      recoveryRepository = createManagedIndexedDBRepository({ connection: opened.db, validateRecords });
      activeRepository = recoveryRepository;
    }
    const captured = await captureRestoreEvidence({ repository: recoveryRepository, diagnostic, cryptoObject });
    const exportFile = createDiagnosticExport(captured);
    if (exportFile.digest?.state !== "AVAILABLE" || typeof exportFile.digest.sha256 !== "string") {
      throw denied("RECOVERY_DIGEST_UNAVAILABLE", "A verifiable diagnostic file could not be produced; Restore remains paused.");
    }
    recoveryCapture = captured;
    return Object.freeze({ kind: exportFile.kind, trusted: false, source: exportFile.source,
      validationState: exportFile.validationState, recordCount: captured.evidence.recordCount,
      generation: captured.evidence.generation, datasetRevision: captured.evidence.datasetRevision,
      digest: exportFile.digest.sha256, json: exportFile.json, databaseName: captured.databaseName,
      authorityClass: captured.evidence.authorityProof.sourceClass });
  }

  function prepareIndexedDBRestore(text) {
    if (!recoveryCapture) throw denied("RECOVERY_EVIDENCE_REQUIRED", "Capture and download the current recovery evidence before selecting a replacement backup.");
    const ticket = prepareRestoreTicket(text, { migrate: migrateRecords, validate: validateRecords, expectedSnapshot: recoveryCapture });
    recoveryTickets.add(ticket);
    return Object.freeze({ ticket, version: ticket.version, recordCount: ticket.recordCount, expiresAt: ticket.expiresAt,
      targetCount: recoveryCapture.evidence.recordCount, targetGeneration: recoveryCapture.evidence.generation });
  }

  async function executeIndexedDBRestore(prepared, { confirmed = false, preRestoreBackupSavedConfirmed = false } = {}) {
    if (!prepared || !recoveryTickets.has(prepared)) throw denied("RESTORE_TICKET_INVALID", "The recovery ticket is invalid or already used.");
    if (confirmed !== true || preRestoreBackupSavedConfirmed !== true) throw denied("RESTORE_CONFIRMATION_REQUIRED", "Both explicit recovery confirmations are required.");
    recoveryTickets.delete(prepared);
    recoveryAuthorizationArmed = true;
    try {
      const result = await executeRestoreTicket(prepared, { service, confirmed: true, preRestoreBackupSavedConfirmed: true });
      const evidence = await inspect(); publishEvidence(evidence);
      if (evidence.classification.state !== "INDEXEDDB_PRIMARY" || result?.commitState !== "COMMITTED" || result?.cachePublished !== true) {
        try { service.invalidate(); } catch { /* keep the committed outcome; inaccessible Cache must fail closed */ }
        throw Object.assign(new Error("Restore committed or returned, but current IndexedDB authority/cache verification did not complete. Do not retry."), { code: "COMMITTED_RESTORE_FINAL_CHECK_FAILED", commitState: "COMMITTED" });
      }
      activeRepository = await openPrimaryIndexedDB(); initialised = true; recoveryCapture = null;
      return result;
    } finally { recoveryAuthorizationArmed = false; }
  }

  async function reconcile() {
    const evidence = await inspect(); publishEvidence(evidence);
    if (source.kind === "INDEXEDDB_PRIMARY") {
      activeRepository = await openPrimaryIndexedDB();
      const verifier = createIndexedDBReconciliation({ service, storage, indexedDB, databaseName, validateRecords });
      return verifier.reconcile();
    }
    if (source.kind === "LOCAL_PRIMARY") {
      if (evidence.localStorage.state !== "VALID_EMPTY" && evidence.localStorage.state !== "VALID_NONEMPTY") throw denied("LOCAL_SOURCE_UNVERIFIED", "LocalStorage is not a currently verified primary source.");
      activeRepository = localRepository;
      return service.reconcile();
    }
    throw denied("RECONCILIATION_SOURCE_UNTRUSTED", `Storage is ${source.kind}; explicit checking cannot select or rebuild a source.`);
  }

  async function reinspect() {
    const evidence = await inspect();
    publishEvidence(evidence);
    if (source.kind === "INDEXEDDB_PRIMARY" && initialised) {
      activeRepository = await openPrimaryIndexedDB();
      if (cache.getState().state === "READY") await service.reconcile();
    } else if (source.kind === "LOCAL_PRIMARY" && initialised) {
      activeRepository = localRepository;
      if (cache.getState().state === "READY") await service.reconcile();
    } else {
      activeRepository = null;
    }
    return controller.getState();
  }

  return Object.freeze({ cache, service, repository, coordinator, controller, inspect, reinspect, initialize,
    chooseLocalStorage, migrateToIndexedDB, reconcile, captureIndexedDBRecovery, prepareIndexedDBRestore, executeIndexedDBRestore, getSourceState: () => source,
    close() { migration.close(); if (idbConnection) { try { idbConnection.close(); } catch {} idbConnection = null; } if (recoveryConnector) { try { recoveryConnector.close(); } catch {} recoveryConnector = null; } recoveryRepository = null; }
  });
}




