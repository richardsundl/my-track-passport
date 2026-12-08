/** Pure fail-closed source classification. Inputs are normalized evidence only. */
export const STORAGE_SOURCE_STATES = Object.freeze([
  "NEW_INSTALL", "LOCAL_PRIMARY", "SOURCE_CHOICE_REQUIRED", "COPYING", "COPIED_UNVERIFIED",
  "VERIFIED_READY", "INDEXEDDB_PRIMARY", "RECOVERY_REQUIRED", "IDB_UNAVAILABLE"
]);

const VALID_LOCAL = new Set(["VALID_EMPTY", "VALID_NONEMPTY"]);
const VALID_MARKER_TRANSITIONS = new Set(["LOCAL_PRIMARY", "COPYING", "COPIED_UNVERIFIED", "VERIFIED_READY", "INDEXEDDB_PRIMARY"]);
const make = (state, reason, { readSource = null, canRead = false, canWrite = false, canExport = false, userChoice = false,
  historicalBackupAvailable = false } = {}) => Object.freeze({
  state, reason, readSource, canReadBusinessData: canRead, canWriteBusinessData: canWrite,
  canExportFullBackup: canExport, requiresUserChoice: userChoice, historicalBackupAvailable
});
const localMatchesSource = (local, marker) => VALID_LOCAL.has(local?.state) && marker?.source
  && local.datasetRevision === marker.source.datasetRevision && local.recordCount === marker.source.recordCount;
const destinationMatchesPrimary = (idb, marker) => {
  const a = idb?.authority; const d = marker?.destination;
  return Boolean(a && d && a.state === "INDEXEDDB_PRIMARY" && marker.state === "INDEXEDDB_PRIMARY"
    && marker.migrationId === a.migrationId && d.cutoverId === a.cutoverId
    && marker.source.datasetRevision === a.sourceDatasetRevision && marker.source.recordCount === a.sourceRecordCount
    && d.datasetRevision === a.cutoverDatasetRevision && d.generation === a.cutoverGeneration
    && d.recordCount === a.cutoverRecordCount && d.schemaVersion === 2
    && idb.databaseName === d.databaseName && idb.integrity === "VALID");
};
const verifiedReceiptMatchesCommittedCutover = (idb, marker) => {
  const a = idb?.authority; const d = marker?.destination;
  return Boolean(a && d && a.state === "INDEXEDDB_PRIMARY" && marker.state === "VERIFIED_READY"
    && marker.migrationId === a.migrationId && marker.source.datasetRevision === a.sourceDatasetRevision
    && marker.source.recordCount === a.sourceRecordCount
    && d.databaseName === idb.databaseName && d.schemaVersion === 2
    // The IDB authority receipt is the atomic cutover point and advances the
    // metadata generation once. If writing the matching LS marker then fails,
    // the still-VERIFIED_READY marker legitimately names the immediately
    // preceding generation while carrying the same verified rows/revision.
    && d.datasetRevision === a.cutoverDatasetRevision
    && (d.generation === a.cutoverGeneration || d.generation + 1 === a.cutoverGeneration)
    && d.recordCount === a.cutoverRecordCount && idb.integrity === "VALID");
};
const markerKnown = marker => marker?.state === "VALID" && VALID_MARKER_TRANSITIONS.has(marker.marker?.state);

/**
 * State definitions intentionally do not perform I/O and never choose a source
 * from availability alone. `historicalBackupAvailable` is informational only.
 */
export function classifyStorageSources({ localStorage, marker, indexedDB, historicalBackupAvailable = false } = {}) {
  const ls = localStorage || { state: "UNREADABLE" };
  const m = marker || { state: "ABSENT", marker: null };
  const idb = indexedDB || { state: "UNKNOWN" };
  const mark = m.marker;
  const info = { historicalBackupAvailable: historicalBackupAvailable === true };

  if (m.state === "MALFORMED" || m.state === "UNSUPPORTED_VERSION") return make("RECOVERY_REQUIRED", `MARKER_${m.state}`, info);

  if (idb.state === "UNKNOWN") {
    if (mark?.state === "INDEXEDDB_PRIMARY") return make("IDB_UNAVAILABLE", "PRIMARY_DATABASE_EXISTENCE_UNKNOWN", info);
    return make("RECOVERY_REQUIRED", "DATABASE_EXISTENCE_UNKNOWN", info);
  }
  if (idb.state === "PRESENT_UNAVAILABLE" || idb.state === "SCHEMA_INCOMPATIBLE") {
    if (mark?.state === "INDEXEDDB_PRIMARY") return make("IDB_UNAVAILABLE", idb.state, info);
    return make("RECOVERY_REQUIRED", idb.state, info);
  }
  if (idb.state === "PRESENT_INVALID" || idb.state === "PRESENT_INTEGRITY_ERROR") return make("RECOVERY_REQUIRED", idb.code || "DATABASE_INTEGRITY_FAILURE", info);

  if (idb.state === "INDEXEDDB_PRIMARY") {
    if (idb.integrity !== "VALID" || !idb.authority || idb.authority.state !== "INDEXEDDB_PRIMARY") return make("RECOVERY_REQUIRED", "PRIMARY_EVIDENCE_INVALID", info);
    if (VALID_LOCAL.has(ls.state) && (ls.datasetRevision !== idb.authority.sourceDatasetRevision
      || ls.recordCount !== idb.authority.sourceRecordCount)) return make("RECOVERY_REQUIRED", "LOCAL_SOURCE_CHANGED_AFTER_CUTOVER", info);
    if (m.state === "ABSENT") return make("INDEXEDDB_PRIMARY", "VALID_IDB_CUTOVER_RECEIPT_MARKER_MISSING", { ...info, readSource: "INDEXEDDB", canRead: true, canWrite: true, canExport: true });
    if (markerKnown(m) && verifiedReceiptMatchesCommittedCutover(idb, mark)) {
      return make("INDEXEDDB_PRIMARY", "CUTOVER_COMMITTED_MARKER_UPDATE_PENDING", { ...info, readSource: "INDEXEDDB", canRead: true, canWrite: true, canExport: true });
    }
    if (!markerKnown(m) || !destinationMatchesPrimary(idb, mark)) return make("RECOVERY_REQUIRED", "MARKER_IDB_CUTOVER_CONFLICT", info);
    return make("INDEXEDDB_PRIMARY", "IDB_AUTHORITY_AND_MARKER_AGREE", { ...info, readSource: "INDEXEDDB", canRead: true, canWrite: true, canExport: true });
  }

  // Any marker claiming cutover must be corroborated by primary metadata.
  if (mark?.state === "INDEXEDDB_PRIMARY") return make("RECOVERY_REQUIRED", "MARKER_CLAIMS_MISSING_OR_INVALID_IDB_PRIMARY", info);

  if (idb.state === "ABSENT") {
    if (m.state === "ABSENT") {
      if (ls.state === "MISSING_KEY") return make("NEW_INSTALL", "NO_MARKER_DATABASE_OR_LOCAL_KEY", info);
      if (VALID_LOCAL.has(ls.state)) return make("SOURCE_CHOICE_REQUIRED", "VALID_LOCAL_DATA_WITHOUT_SOURCE_RECEIPT", { ...info, canRead: true, readSource: "LOCAL_STORAGE_PREVIEW", userChoice: true });
      return make("RECOVERY_REQUIRED", `LOCAL_STORAGE_${ls.state}`, info);
    }
    if (mark?.state === "LOCAL_PRIMARY") {
      // LOCAL_PRIMARY is a historical source-selection receipt, not a live
      // dataset checkpoint. Ordinary LocalStorage CRUD/import may legitimately
      // change its revision and count. Current data must still be fully valid,
      // and this branch is reachable only after IDB was positively found absent.
      if (!VALID_LOCAL.has(ls.state)) return make("RECOVERY_REQUIRED", "LOCAL_PRIMARY_SOURCE_INVALID_OR_MISSING", info);
      return make("LOCAL_PRIMARY", "VALID_LOCAL_SOURCE_HISTORICAL_RECEIPT_DATABASE_ABSENT", { ...info, readSource: "LOCAL_STORAGE", canRead: true, canWrite: true, canExport: true });
    }
    if (mark?.state === "COPYING" && localMatchesSource(ls, mark)) {
      return make("COPYING", "COPY_INTENT_RECORDED_TARGET_NOT_CREATED_YET", { ...info, readSource: "LOCAL_STORAGE", canRead: true, canExport: true });
    }
    return make("RECOVERY_REQUIRED", "MIGRATION_RECEIPT_EXISTS_BUT_DATABASE_ABSENT", info);
  }

  if (idb.state === "INITIALIZED_UNCLAIMED" || idb.state === "MIGRATION_STAGING" || idb.state === "VERIFIED_READY") {
    if (m.state === "ABSENT") {
      if (VALID_LOCAL.has(ls.state)) return make("SOURCE_CHOICE_REQUIRED", "UNCLAIMED_IDB_AND_VALID_LOCAL_DATA", { ...info, canRead: true, readSource: "LOCAL_STORAGE_PREVIEW", userChoice: true });
      return make("RECOVERY_REQUIRED", "UNCLAIMED_IDB_WITHOUT_PROVEN_SOURCE", info);
    }
    if (!markerKnown(m) || !localMatchesSource(ls, mark)) return make("RECOVERY_REQUIRED", "MIGRATION_SOURCE_RECEIPT_INVALID", info);
    const d = mark.destination;
    if (idb.integrity !== "VALID" || !d || d.databaseName !== idb.databaseName || d.schemaVersion !== 2) return make("RECOVERY_REQUIRED", "MIGRATION_TARGET_MISMATCH", info);
    if (mark.state === "COPYING" && ["INITIALIZED_UNCLAIMED", "MIGRATION_STAGING"].includes(idb.state)) {
      if (idb.state !== "MIGRATION_STAGING" || idb.authority?.migrationId !== mark.migrationId
        || idb.authority?.sourceDatasetRevision !== mark.source.datasetRevision || idb.authority?.sourceRecordCount !== mark.source.recordCount
        || idb.authority?.migrationState !== "COPYING") {
        return make("RECOVERY_REQUIRED", "COPYING_TARGET_OWNERSHIP_UNPROVEN", info);
      }
      return make("COPYING", "SOURCE_REMAINS_LOCAL_COPY_IN_PROGRESS", { ...info, readSource: "LOCAL_STORAGE", canRead: true, canExport: true });
    }
    if (mark.state === "COPIED_UNVERIFIED" && idb.state === "MIGRATION_STAGING") {
      if (d.recordCount === null || d.generation === null || d.datasetRevision === null) return make("RECOVERY_REQUIRED", "COPIED_TARGET_RECEIPT_INCOMPLETE", info);
      if (idb.authority?.migrationId !== mark.migrationId || idb.authority?.sourceDatasetRevision !== mark.source.datasetRevision
        || idb.authority?.sourceRecordCount !== mark.source.recordCount || idb.authority?.migrationState !== "COPIED_UNVERIFIED") {
        return make("RECOVERY_REQUIRED", "COPIED_TARGET_OWNERSHIP_MISMATCH", info);
      }
      if (d.recordCount !== idb.recordCount || d.generation !== idb.generation || d.datasetRevision !== idb.datasetRevision) return make("RECOVERY_REQUIRED", "COPIED_TARGET_RECEIPT_MISMATCH", info);
      return make("COPIED_UNVERIFIED", "COPY_EXISTS_BUT_VERIFICATION_NOT_COMMITTED", { ...info, readSource: "LOCAL_STORAGE", canRead: true, canExport: true });
    }
    if (mark.state === "VERIFIED_READY" && idb.state === "VERIFIED_READY") {
      if (idb.authority?.migrationId !== mark.migrationId || idb.authority?.sourceDatasetRevision !== mark.source.datasetRevision) return make("RECOVERY_REQUIRED", "VERIFIED_TARGET_OWNERSHIP_MISMATCH", info);
      if (idb.authority?.sourceRecordCount !== mark.source.recordCount) return make("RECOVERY_REQUIRED", "VERIFIED_TARGET_OWNERSHIP_MISMATCH", info);
      if (d.recordCount !== idb.recordCount || d.generation !== idb.generation || d.datasetRevision !== idb.datasetRevision
        || idb.authority?.verifiedDatasetRevision !== idb.datasetRevision) return make("RECOVERY_REQUIRED", "VERIFIED_TARGET_EVIDENCE_MISMATCH", info);
      return make("VERIFIED_READY", "TARGET_VERIFIED_LOCAL_REMAINS_AUTHORITY", { ...info, readSource: "LOCAL_STORAGE", canRead: true, canExport: true });
    }
    return make("RECOVERY_REQUIRED", "MARKER_AND_IDB_TRANSITION_STATE_DISAGREE", info);
  }

  // The database exists but its state does not prove a usable authority.
  return make("RECOVERY_REQUIRED", `UNRECOGNIZED_IDB_EVIDENCE_${idb.state || "MISSING"}`, info);
}

export function storagePermissionPolicy(classification) {
  const state = classification?.state;
  const writable = state === "LOCAL_PRIMARY" || state === "INDEXEDDB_PRIMARY";
  const readable = writable || state === "COPYING" || state === "COPIED_UNVERIFIED" || state === "VERIFIED_READY";
  const sourceChoicePreview = state === "SOURCE_CHOICE_REQUIRED";
  return Object.freeze({
    readBusinessData: readable || sourceChoicePreview,
    mutate: writable,
    import: writable,
    exportFullBackup: writable || ["COPYING", "COPIED_UNVERIFIED", "VERIFIED_READY"].includes(state),
    localStorageReadOnlyPreview: sourceChoicePreview || ["LOCAL_PRIMARY", "COPYING", "COPIED_UNVERIFIED", "VERIFIED_READY"].includes(state),
    requireExplicitSourceChoice: sourceChoicePreview,
    allowAutomaticFallback: false,
    allowAutomaticDatabaseCreate: false,
    allowAutomaticMarkerWrite: false,
    allowMigration: false
  });
}
