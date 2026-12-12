import { parseAndValidateBackupText, createBackupEnvelope } from "../../visits/backup-format.mjs";
import { serializeJsonRecords, cloneSupportedValue } from "../records/value-snapshot.mjs";
import { datasetRevision } from "../records/dataset-revision.mjs";
import { createRestoreAuthorityProof } from "./restore-authority-evidence.mjs";

const tickets = new WeakMap();
const capturedRestoreEvidence = new WeakMap();
const activeRestoreDeadlines = new WeakMap();

export function assertActiveRestoreTicket(expectedSnapshot) {
  const expiresAt = activeRestoreDeadlines.get(expectedSnapshot);
  if (expiresAt === undefined) throw Object.assign(new Error("A current private recovery ticket is required."), {
    code: "RESTORE_TICKET_INVALID", commitState: "NOT_COMMITTED"
  });
  if (Date.now() > expiresAt) throw Object.assign(new Error("Recovery Restore evidence expired; capture and confirm a fresh target snapshot before continuing."), {
    code: "RESTORE_TICKET_EXPIRED", commitState: "NOT_COMMITTED"
  });
}
export const RESTORE_TICKET_TTL_MS = 5 * 60 * 1000;
function makeTicket(payload) { const token = Object.freeze({ ticketId: crypto.randomUUID() }); tickets.set(token, payload); return token; }
async function digest(text, cryptoObject) {
  if (!cryptoObject?.subtle || typeof TextEncoder !== "function") return Object.freeze({ state: "UNAVAILABLE", sha256: null });
  const bytes = await cryptoObject.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Object.freeze({ state: "AVAILABLE", sha256: [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, "0")).join("") });
}

export async function exportTrustedBackup({ service, exportedAt = new Date().toISOString(), cryptoObject = globalThis.crypto } = {}) {
  if (!service || typeof service.getExportSnapshot !== "function") throw new TypeError("The managed Service export API is required.");
  const snapshot = await service.getExportSnapshot();
  const records = cloneSupportedValue(snapshot, { allowBlob: false, allowNegativeZero: true });
  const envelope = createBackupEnvelope(records, exportedAt);
  const json = JSON.stringify(envelope);
  return Object.freeze({ kind: "TRUSTED_BUSINESS_BACKUP", app: "My Track Passport", version: envelope.version,
    recordCount: records.length, datasetRevision: datasetRevision(records), json, digest: await digest(json, cryptoObject) });
}

export function createDiagnosticExport(diagnostic, { exportedAt = new Date().toISOString() } = {}) {
  if (!diagnostic || typeof diagnostic !== "object") throw new TypeError("A recovery diagnostic result is required.");
  const capture = capturedRestoreEvidence.get(diagnostic);
  if (capture) return Object.freeze({ kind: "DIAGNOSTIC_ONLY", trusted: false, source: "PRE_RESTORE_CAPTURE",
    validationState: capture.authorityProof.sourceClass, exportedAt,
    warning: "This is a diagnostic recovery record, not a normal application backup. Save it independently and verify the saved file before any destructive Restore.",
    digest: capture.diagnosticDocumentDigest, json: capture.diagnosticDocumentJson,
    data: cloneSupportedValue(JSON.parse(capture.diagnosticDocumentJson), { allowBlob: false, allowNegativeZero: true }) });
  const source = diagnostic.trustedBusinessSnapshot;
  const payload = source ? cloneSupportedValue(source.records, { allowBlob: false, allowNegativeZero: true })
    : diagnostic.indexedDB?.preview ?? diagnostic.localStorage?.preview;
  if (payload == null) throw Object.assign(new Error("No safely readable diagnostic preview is available."), { code: "DIAGNOSTIC_EXPORT_UNAVAILABLE" });
  const result = { kind: "DIAGNOSTIC_ONLY", trusted: Boolean(source), source: source?.source ?? "UNVERIFIED_PREVIEW",
    validationState: diagnostic.classification?.state ?? "UNKNOWN", exportedAt,
    warning: "Diagnostic data is not a trusted application backup and must not be presented as a normal application backup.",
    data: cloneSupportedValue(payload, { allowBlob: false, allowNegativeZero: true }) };
  return Object.freeze({ ...result, json: JSON.stringify({ app: "My Track Passport", diagnosticFormatVersion: 1, ...result }) });
}

export function prepareImportTicket(text, { service, migrate, validate } = {}) {
  if (!service || typeof service.getDatasetRevision !== "function" || typeof service.replaceAll !== "function") throw new TypeError("Managed Service revision and replaceAll APIs are required.");
  const envelope = parseAndValidateBackupText(text, { migrate, validate });
  const records = cloneSupportedValue(envelope.visitRecords, { allowBlob: false, allowNegativeZero: true });
  const expectedDatasetRevision = service.getDatasetRevision();
  const token = makeTicket({ kind: "IMPORT", used: false, records, expectedDatasetRevision, version: envelope.version, count: records.length });
  return Object.freeze({ token, version: envelope.version, recordCount: records.length, expectedDatasetRevision });
}

export async function executeImportTicket(ticket, { service, confirmed = false, operationId = crypto.randomUUID() } = {}) {
  const data = tickets.get(ticket?.token);
  if (!data || data.kind !== "IMPORT" || data.used) throw Object.assign(new Error("Import ticket is invalid or already consumed."), { code: "IMPORT_TICKET_INVALID" });
  if (confirmed !== true) throw Object.assign(new Error("Import requires explicit confirmation."), { code: "IMPORT_CONFIRMATION_REQUIRED" });
  data.used = true;
  const result = await service.replaceAll(data.records, { expectedDatasetRevision: data.expectedDatasetRevision, operationId });
  if (result?.commitState !== "COMMITTED" || result.cachePublished !== true) {
    const state = ["NOT_COMMITTED", "COMMITTED", "UNKNOWN"].includes(result?.commitState) ? result.commitState : "UNKNOWN";
    throw Object.assign(new Error("Import did not produce a committed and published result."), { code: state === "COMMITTED" ? "COMMITTED_CACHE_STALE" : state === "UNKNOWN" ? "COMMIT_UNKNOWN" : "IMPORT_NOT_COMMITTED", commitState: state });
  }
  return Object.freeze({ commitState: result.commitState, cachePublished: true, recordCount: result.recordCount, version: data.version });
}

export async function captureRestoreEvidence({ repository, diagnostic, cryptoObject = globalThis.crypto } = {}) {
  if (!repository || typeof repository.readRecoverySnapshot !== "function") throw new TypeError("A managed recovery-capable repository is required.");
  const snapshot = await repository.readRecoverySnapshot();
  const databaseName = snapshot.databaseName;
  const authorityProof = createRestoreAuthorityProof({ databaseName, diagnostic, snapshot });
  if (!authorityProof) throw Object.assign(new Error("Restore requires a proven IndexedDB primary identity with a matching marker/authority receipt, or a recoverable data-integrity fault under that proven authority."), { code: "RECOVERY_AUTHORITY_UNPROVEN" });
  const safeJson = serializeJsonRecords(snapshot.records);
  const diagnosticState = cloneSupportedValue({ databaseName: diagnostic.databaseName, classification: diagnostic.classification,
    marker: diagnostic.marker, permissions: diagnostic.permissions, localStorage: diagnostic.localStorage,
    indexedDB: { ...diagnostic.indexedDB, code: diagnostic.indexedDB?.code ?? null },
    comparison: diagnostic.comparison, managedRuntime: diagnostic.managedRuntime,
    sideEffects: diagnostic.sideEffects }, { allowBlob: false, allowNegativeZero: true });
  const capturedAt = new Date().toISOString();
  const diagnosticDocumentJson = JSON.stringify({ app: "My Track Passport", diagnosticFormatVersion: 1,
    kind: "DIAGNOSTIC_ONLY", trusted: false, source: "PRE_RESTORE_CAPTURE", capturedAt, databaseName,
    diagnosticState, currentIndexedDBSnapshot: { records: snapshot.records, metadata: snapshot.metadata }, authorityProof });
  const diagnosticDocumentDigest = await digest(diagnosticDocumentJson, cryptoObject);
  const captured = Object.freeze({ kind: "RESTORE_EVIDENCE_CAPTURE", databaseName, records: snapshot.records, metadata: snapshot.metadata,
    evidence: Object.freeze({ databaseName, classification: diagnostic.classification.state,
      generation: snapshot.metadata.generation, recordCount: snapshot.records.length,
      datasetRevision: (() => { try { return datasetRevision(snapshot.records); } catch { return null; } })(),
      diagnosticBackup: safeJson, diagnosticBackupDigest: await digest(safeJson, cryptoObject),
      diagnosticDocumentDigest, authorityReceipt: snapshot.metadata.authority, authorityProof }) });
  capturedRestoreEvidence.set(captured, { databaseName,
    records: cloneSupportedValue(snapshot.records, { allowBlob: false, allowNegativeZero: true }),
    metadata: cloneSupportedValue(snapshot.metadata, { allowBlob: false, allowNegativeZero: false }),
    authorityProof, diagnosticBackup: safeJson,
    diagnosticBackupDigest: captured.evidence.diagnosticBackupDigest,
    diagnosticDocumentJson, diagnosticDocumentDigest });
  return captured;
}

export function prepareRestoreTicket(text, { migrate, validate, expectedSnapshot } = {}) {
  const captured = capturedRestoreEvidence.get(expectedSnapshot);
  if (!captured) throw new TypeError("A fresh, authority-bound pre-restore evidence capture is required.");
  const envelope = parseAndValidateBackupText(text, { migrate, validate });
  const records = cloneSupportedValue(envelope.visitRecords, { allowBlob: false, allowNegativeZero: true });
  const issuedAt = Date.now();
  const expiresAt = issuedAt + RESTORE_TICKET_TTL_MS;
  const token = makeTicket({ kind: "RESTORE", used: false, issuedAt, expiresAt, records,
    expectedSnapshot: { databaseName: captured.databaseName,
      records: cloneSupportedValue(captured.records, { allowBlob: false, allowNegativeZero: true }),
      metadata: cloneSupportedValue(captured.metadata, { allowBlob: false, allowNegativeZero: false }),
      authorityEvidence: cloneSupportedValue(captured.authorityProof, { allowBlob: false, allowNegativeZero: false }) }, version: envelope.version });
  return Object.freeze({ token, version: envelope.version, recordCount: records.length, expiresAt });
}

export async function executeRestoreTicket(ticket, { service, confirmed = false, preRestoreBackupSavedConfirmed = false } = {}) {
  const data = tickets.get(ticket?.token);
  if (!data || data.kind !== "RESTORE" || data.used) throw Object.assign(new Error("Restore ticket is invalid or already consumed."), { code: "RESTORE_TICKET_INVALID", commitState: "NOT_COMMITTED" });
  if (!Number.isFinite(data.expiresAt) || Date.now() > data.expiresAt) {
    data.used = true;
    throw Object.assign(new Error("Recovery Restore evidence expired; capture and confirm a fresh target snapshot before continuing."), { code: "RESTORE_TICKET_EXPIRED", commitState: "NOT_COMMITTED" });
  }
  if (confirmed !== true) throw Object.assign(new Error("Recovery Restore requires explicit user confirmation."), { code: "RESTORE_CONFIRMATION_REQUIRED", commitState: "NOT_COMMITTED" });
  if (preRestoreBackupSavedConfirmed !== true) throw Object.assign(new Error("Recovery Restore requires explicit confirmation that the separate pre-restore diagnostic export was saved."), { code: "RESTORE_BACKUP_SAVE_CONFIRMATION_REQUIRED", commitState: "NOT_COMMITTED" });
  data.used = true;
  activeRestoreDeadlines.set(data.expectedSnapshot, data.expiresAt);
  try {
    return await service.restoreIndexedDB(data.records, { expectedSnapshot: data.expectedSnapshot, confirmed: true, preRestoreBackupSavedConfirmed: true });
  } finally {
    activeRestoreDeadlines.delete(data.expectedSnapshot);
  }
}
