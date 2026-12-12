import { validateAuthorityReceipt } from "../authority/authority-receipt.mjs";
import { validateMigrationMarker } from "../authority/migration-marker.mjs";

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function metadataReceipt(snapshot, databaseName) {
  const meta = snapshot?.metadata;
  if (snapshot?.databaseName !== databaseName || typeof databaseName !== "string" || !databaseName
    || !Array.isArray(snapshot?.records) || !meta || typeof meta !== "object" || Array.isArray(meta)
    || meta.key !== "state" || meta.schemaVersion !== 2 || meta.initialized !== true || meta.primary !== "INDEXEDDB"
    || !Number.isSafeInteger(meta.generation) || meta.generation < 0 || !Array.isArray(meta.order)
    || !Number.isSafeInteger(meta.recordCount) || meta.recordCount < 0) return null;
  const checked = validateAuthorityReceipt(meta.authority, meta.generation, null);
  if (!checked.ok || checked.state !== "INDEXEDDB_PRIMARY") return null;
  return { meta, receipt: checked.receipt };
}

function markerMatches(markerEvidence, databaseName, meta, receipt) {
  if (markerEvidence?.state === "ABSENT") return true;
  if (markerEvidence?.state !== "VALID") return false;
  const parsed = validateMigrationMarker(markerEvidence.marker);
  if (parsed.state !== "VALID") return false;
  const marker = parsed.marker;
  const destination = marker?.destination;
  if (!marker || !destination || !["INDEXEDDB_PRIMARY", "VERIFIED_READY"].includes(marker.state)
    || marker.migrationId !== receipt.migrationId
    || marker.source?.datasetRevision !== receipt.sourceDatasetRevision
    || marker.source?.recordCount !== receipt.sourceRecordCount
    || destination.kind !== "INDEXEDDB" || destination.databaseName !== databaseName
    || destination.schemaVersion !== 2 || destination.datasetRevision !== receipt.cutoverDatasetRevision
    || destination.recordCount !== receipt.cutoverRecordCount
    || ![receipt.cutoverGeneration, receipt.cutoverGeneration - 1].includes(destination.generation)) return false;
  if (marker.state === "INDEXEDDB_PRIMARY") {
    return destination.cutoverId === receipt.cutoverId
      && destination.generation === receipt.cutoverGeneration
      && destination.datasetRevision === receipt.cutoverDatasetRevision
      && destination.recordCount === receipt.cutoverRecordCount;
  }
  return destination.cutoverId === null || destination.cutoverId === receipt.cutoverId;
}

/**
 * Produce a narrow restore-authority proof from the current source diagnostic
 * and the exact read-only repository snapshot. Data-integrity recovery is
 * allowed only when a valid primary receipt and its marker/database identity
 * still agree. This is an application protocol check, not a defense against
 * arbitrary same-origin code that ignores Web Locks.
 */
export function createRestoreAuthorityProof({ databaseName, diagnostic, snapshot } = {}) {
  const identity = metadataReceipt(snapshot, databaseName);
  if (!identity || diagnostic?.databaseName !== databaseName || diagnostic?.indexedDB?.databaseName !== databaseName) return null;
  const state = diagnostic.classification?.state;
  const sourceState = diagnostic.indexedDB?.databaseState;
  const primary = state === "INDEXEDDB_PRIMARY" && sourceState === "INDEXEDDB_PRIMARY";
  const recoverableIntegrity = state === "RECOVERY_REQUIRED"
    && ["PRESENT_INVALID", "PRESENT_INTEGRITY_ERROR"].includes(sourceState)
    && diagnostic.indexedDB?.state === "READABLE_DIAGNOSTIC";
  if (!primary && !recoverableIntegrity) return null;
  if (!markerMatches(diagnostic.marker, databaseName, identity.meta, identity.receipt)) return null;
  return Object.freeze({
    databaseName,
    sourceClass: primary ? "INDEXEDDB_PRIMARY" : "RECOVERY_REQUIRED_WITH_VERIFIED_PRIMARY_RECEIPT",
    markerState: diagnostic.marker.state,
    marker: diagnostic.marker.marker,
    authorityReceipt: identity.receipt,
    metadataGeneration: identity.meta.generation,
    writerCompatibility: identity.meta.writerCompatibility ?? null,
    integrityCode: diagnostic.indexedDB.code ?? null
  });
}

export function sameRestoreAuthorityProof(expected, actual) {
  return Boolean(expected && actual && same(expected, actual));
}
