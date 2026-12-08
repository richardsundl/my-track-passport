/** Shared strict authority-receipt contract used by the repository and inspector. */
export const AUTHORITY_RECEIPT_KEYS = Object.freeze([
  "state", "protocolVersion", "migrationId", "sourceDatasetRevision", "sourceRecordCount",
  "verifiedDatasetRevision", "cutoverId", "cutoverDatasetRevision", "cutoverGeneration", "cutoverRecordCount"
]);

const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const exactKeys = (value, keys) => value !== null && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join("|") === [...keys].sort().join("|");
const nonEmpty = value => typeof value === "string" && value.length > 0 && value.trim() === value;
const validRevision = value => typeof value === "string" && value.length > 0;
const validCount = value => Number.isSafeInteger(value) && value >= 0;

/**
 * Validate the accepted B5C receipt shape and its state-specific invariants.
 * Return normalized inspector evidence; never mutate or repair the supplied value.
 */
export function validateAuthorityReceipt(value, metaGeneration, currentDatasetRevision) {
  const keys = AUTHORITY_RECEIPT_KEYS;
  if (!exactKeys(value, keys) || value.protocolVersion !== 1
    || !["UNCLAIMED", "COPYING", "COPIED_UNVERIFIED", "VERIFIED_READY", "INDEXEDDB_PRIMARY"].includes(value.state)) {
    return { ok: false, code: "METADATA_AUTHORITY_INVALID" };
  }
  const idOrNull = field => value[field] === null || nonEmpty(value[field]);
  const revisionOrNull = field => value[field] === null || validRevision(value[field]);
  const countOrNull = field => value[field] === null || validCount(value[field]);
  if (!idOrNull("migrationId") || !idOrNull("cutoverId") || !revisionOrNull("sourceDatasetRevision")
    || !revisionOrNull("verifiedDatasetRevision") || !revisionOrNull("cutoverDatasetRevision")
    || !countOrNull("sourceRecordCount") || !countOrNull("cutoverGeneration") || !countOrNull("cutoverRecordCount")) {
    return { ok: false, code: "METADATA_AUTHORITY_INVALID" };
  }
  if (value.state === "UNCLAIMED") {
    if (keys.some(key => !["state", "protocolVersion"].includes(key) && value[key] !== null)) return { ok: false, code: "METADATA_AUTHORITY_INVALID" };
    return { ok: true, state: "INITIALIZED_UNCLAIMED", receipt: Object.freeze({ ...value }) };
  }
  if (!nonEmpty(value.migrationId) || !validRevision(value.sourceDatasetRevision) || !validCount(value.sourceRecordCount)) {
    return { ok: false, code: "METADATA_AUTHORITY_INVALID" };
  }
  if (value.state === "COPYING" || value.state === "COPIED_UNVERIFIED") {
    return { ok: true, state: "MIGRATION_STAGING", migrationState: value.state,
      migrationId: value.migrationId, sourceDatasetRevision: value.sourceDatasetRevision,
      sourceRecordCount: value.sourceRecordCount, receipt: Object.freeze({ ...value }) };
  }
  if (value.state === "VERIFIED_READY") {
    if (!validRevision(value.verifiedDatasetRevision) || value.verifiedDatasetRevision !== currentDatasetRevision) {
      return { ok: false, code: "METADATA_VERIFICATION_MISMATCH" };
    }
    return { ok: true, state: "VERIFIED_READY", migrationId: value.migrationId,
      sourceDatasetRevision: value.sourceDatasetRevision, sourceRecordCount: value.sourceRecordCount,
      verifiedDatasetRevision: value.verifiedDatasetRevision, receipt: Object.freeze({ ...value }) };
  }
  if (!nonEmpty(value.cutoverId) || !validRevision(value.cutoverDatasetRevision)
    || !validCount(value.cutoverGeneration) || value.cutoverGeneration > metaGeneration
    || !validCount(value.cutoverRecordCount)) return { ok: false, code: "METADATA_CUTOVER_RECEIPT_INVALID" };
  return { ok: true, state: "INDEXEDDB_PRIMARY", migrationId: value.migrationId,
    sourceDatasetRevision: value.sourceDatasetRevision, sourceRecordCount: value.sourceRecordCount,
    cutoverId: value.cutoverId, cutoverDatasetRevision: value.cutoverDatasetRevision,
    cutoverGeneration: value.cutoverGeneration, cutoverRecordCount: value.cutoverRecordCount,
    receipt: Object.freeze({ ...value }) };
}
