/** Pure v1/v14 Backup parsing shared by normal Import and dedicated ERROR Restore. */
export function parseAndValidateBackupText(text, { migrate, validate } = {}) {
  if (typeof text !== "string") throw Object.assign(new TypeError("Backup file content must be text."), { code: "BACKUP_TEXT_INVALID" });
  if (typeof migrate !== "function" || typeof validate !== "function") throw new TypeError("Approved migration and Domain validation functions are required.");
  let envelope;
  try { envelope = JSON.parse(text); }
  catch (cause) { throw Object.assign(new Error(cause.message), { code: "BACKUP_JSON_INVALID", cause }); }
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) || envelope.app !== "My Track Passport" || ![1, 14].includes(envelope.version) || !Array.isArray(envelope.visitRecords)) {
    throw Object.assign(new Error("This is not a valid or supported My Track Passport backup file."), { code: "BACKUP_STRUCTURE_INVALID" });
  }
  let records;
  try {
    records = migrate(envelope.visitRecords);
    if (!Array.isArray(records)) throw new TypeError("Migration must return a Visit Records array.");
    const result = validate(records);
    if (result && typeof result.then === "function") throw new TypeError("Domain validation must be synchronous.");
    if (result === false) throw new TypeError("Domain validation rejected the Visit Records.");
  } catch (cause) { throw Object.assign(new Error(`Backup Visit Records are invalid: ${cause?.message || cause}`), { code: "BACKUP_RECORDS_INVALID", cause }); }
  return Object.freeze({ ...envelope, visitRecords: records });
}

/** The current format remains the approved v14 JSON envelope. */
export function createV14BackupEnvelope(records, exportedAt = new Date().toISOString()) {
  if (!Array.isArray(records)) throw new TypeError("Export requires a Visit Records array.");
  const timestamp = new Date(exportedAt);
  if (!Number.isFinite(timestamp.getTime()) || timestamp.toISOString() !== exportedAt) throw new TypeError("exportedAt must be a valid ISO timestamp.");
  return Object.freeze({ app: "My Track Passport", version: 14, exportedAt, visitRecords: records });
}
