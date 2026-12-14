import {createImmutableSnapshot, validateSupportedValue} from "../storage/records/value-snapshot.mjs";
import {datasetRevision} from "../storage/records/dataset-revision.mjs";

const fields = ["app","kind","version","exportedAt","recordCount","visitRecords"];

export function validatedRecords(input, validateDomain) {
  validateSupportedValue(input, {allowBlob:false, allowNegativeZero:false});
  const records = createImmutableSnapshot(input);
  datasetRevision(records); // also rejects duplicate IDs
  if (validateDomain(records) !== true) throw Error("Invalid or overlapping activity times.");
  return records;
}

export function parseBusinessBackup(text, validateDomain) {
  const file = JSON.parse(text);
  if (file && (file.kind === "DIAGNOSTIC_ONLY" || Object.hasOwn(file,"diagnosticFormatVersion"))) {
    throw Error("A diagnostic file is not a business backup.");
  }
  if (!file || typeof file !== "object" || Array.isArray(file) ||
      Object.keys(file).length !== fields.length || !fields.every(key => Object.hasOwn(file,key)) ||
      file.app !== "My Track Passport" || file.kind !== "BUSINESS_BACKUP" || file.version !== 21 ||
      typeof file.exportedAt !== "string" || !Number.isFinite(Date.parse(file.exportedAt)) ||
      new Date(file.exportedAt).toISOString() !== file.exportedAt ||
      !Array.isArray(file.visitRecords) || Object.is(file.recordCount,-0) ||
      file.recordCount !== file.visitRecords.length) {
    throw Error("Expected a v21 business backup with a valid date and matching record count.");
  }
  return Object.freeze({exportedAt:file.exportedAt, records:validatedRecords(file.visitRecords,validateDomain)});
}
