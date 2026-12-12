import { hasEventContract } from "./competition-event-domain.mjs";
import { hasTrainingUtc } from "./training-time.mjs";
import { hasExtraRunsProperty, validateExtraRunStructure } from "./extra-run-domain.mjs";
import { validateLegacyWarmup } from "./visit-domain.mjs";

/** Backup parsing shared by normal Import and dedicated ERROR Restore. */
export function parseAndValidateBackupText(text, { migrate, validate } = {}) {
  if (typeof text !== "string") throw Object.assign(new TypeError("Backup file content must be text."), { code: "BACKUP_TEXT_INVALID" });
  if (typeof migrate !== "function" || typeof validate !== "function") throw new TypeError("Approved migration and Domain validation functions are required.");
  let envelope;
  try { envelope = JSON.parse(text); }
  catch (cause) { throw Object.assign(new Error(cause.message), { code: "BACKUP_JSON_INVALID", cause }); }
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) || envelope.app !== "My Track Passport" || ![1, 14, 15, 16, 17].includes(envelope.version) || !Array.isArray(envelope.visitRecords)) {
    throw Object.assign(new Error("This is not a valid or supported My Track Passport backup file."), { code: "BACKUP_STRUCTURE_INVALID" });
  }
  let records;
  try {
    for (const record of envelope.visitRecords) validateLegacyWarmup(record);
    const containsExtras = envelope.visitRecords.some(hasExtraRunsProperty);
    if ((envelope.version === 17) !== containsExtras) {
      throw Object.assign(new Error("Backup v17 is required exactly when the dataset contains Extra Runs."), { code: "BACKUP_EXTRA_VERSION_MISMATCH" });
    }
    if (envelope.version < 15 && envelope.visitRecords.some(record => record && hasTrainingUtc(record))) {
      throw Object.assign(new Error("Training UTC fields require a v15 backup envelope."), { code: "BACKUP_UTC_VERSION_MISMATCH" });
    }
    if (envelope.version < 16 && envelope.visitRecords.some(hasEventContract)) {
      throw Object.assign(new Error("Competition Event contract fields require a v16 backup envelope."), { code: "BACKUP_EVENT_VERSION_MISMATCH" });
    }
    records = envelope.version >= 15 ? envelope.visitRecords : migrate(envelope.visitRecords);
    if (!Array.isArray(records)) throw new TypeError("Migration must return a Visit Records array.");
    validateExtraRunStructure(records);
    const result = validate(records);
    if (result && typeof result.then === "function") throw new TypeError("Domain validation must be synchronous.");
    if (result === false) throw new TypeError("Domain validation rejected the Visit Records.");
  } catch (cause) { throw Object.assign(new Error(`Backup Visit Records are invalid: ${cause?.message || cause}`), { code: "BACKUP_RECORDS_INVALID", diagnosticCode: cause?.code, cause }); }
  return Object.freeze({ ...envelope, visitRecords: records });
}

/** Select the smallest envelope that supports the trusted snapshot. */
export function createBackupEnvelope(records, exportedAt = new Date().toISOString()) {
  if (!Array.isArray(records)) throw new TypeError("Export requires a Visit Records array.");
  validateExtraRunStructure(records);
  for (const record of records) validateLegacyWarmup(record);
  const timestamp = new Date(exportedAt);
  if (!Number.isFinite(timestamp.getTime()) || timestamp.toISOString() !== exportedAt) throw new TypeError("exportedAt must be a valid ISO timestamp.");
  return Object.freeze({ app: "My Track Passport", version: records.some(hasExtraRunsProperty) ? 17 : records.some(hasEventContract) ? 16 : records.some(hasTrainingUtc) ? 15 : 14, exportedAt, visitRecords: records });
}
