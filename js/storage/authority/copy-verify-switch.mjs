import { WRITER_COMPATIBILITY, requireCompatibleWriter } from "./writer-compatibility.mjs";
import { cloneSupportedValue, areSupportedValuesEqual, validateSupportedValue } from "../records/value-snapshot.mjs";
import { datasetRevision } from "../records/dataset-revision.mjs";
import { createIndexedDBV2Connector, METADATA_KEY, METADATA_STORE } from "../indexeddb/schema-v2-connector.mjs";
import { assertDatabaseConfiguration, PRODUCTION_DATABASE_CONFIG } from "../indexeddb/database-config.mjs";
import { createManagedIndexedDBRepository } from "../indexeddb/managed-repository.mjs";
import { createMigrationWriteCapability } from "./migration-write-capability.mjs";
import { createWriteCoordinator, isCoordinatedWriteLease } from "../records/write-coordinator.mjs";
import { MIGRATION_MARKER_KEY, parseMigrationMarker, validateMigrationMarker } from "./migration-marker.mjs";
import { VISIT_RECORDS_STORE } from "../indexeddb/legacy-schema-connector.js";

const APP = "My Track Passport";
const MARKER_VERSION = 2;
const SHARED_WRITE_LOCK = "my-track-passport:visit-records:write";
const sourceDescriptor = (revision, count) => Object.freeze({ kind: "LOCAL_STORAGE", key: "visitRecords", datasetRevision: revision, recordCount: count });
const destinationDescriptor = (databaseName, fields = {}) => Object.freeze({ kind: "INDEXEDDB", databaseName, schemaVersion: 2,
  recordCount: fields.recordCount ?? null, generation: fields.generation ?? null,
  datasetRevision: fields.datasetRevision ?? null, cutoverId: fields.cutoverId ?? null });
const randomId = cryptoObject => {
  if (typeof cryptoObject?.randomUUID === "function") return cryptoObject.randomUUID();
  if (typeof cryptoObject?.getRandomValues !== "function") throw new Error("Secure random ID generation is unavailable.");
  const bytes = cryptoObject.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonical(Object.getOwnPropertyDescriptor(value, key).value)}`).join(",")}}`;
}
async function sha256(value, cryptoObject) {
  if (typeof cryptoObject?.subtle?.digest !== "function") throw Object.assign(new Error("Web Crypto SHA-256 is unavailable."), { code: "SHA256_UNAVAILABLE" });
  const bytes = new TextEncoder().encode(value);
  const digest = await cryptoObject.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
function readLocal(storage, validateRecords) {
  const raw = storage.getItem("visitRecords");
  if (raw === null) throw Object.assign(new Error("The LocalStorage visitRecords key is missing."), { code: "LOCAL_SOURCE_MISSING" });
  if (typeof raw !== "string") throw Object.assign(new Error("The LocalStorage source is not a string."), { code: "LOCAL_SOURCE_INVALID" });
  const parsed = JSON.parse(raw);
  validateSupportedValue(parsed, { allowBlob: false, allowNegativeZero: true });
  if (!Array.isArray(parsed)) throw Object.assign(new Error("The LocalStorage source is not a Visit Records array."), { code: "LOCAL_SOURCE_INVALID" });
  const records = cloneSupportedValue(parsed, { allowBlob: false, allowNegativeZero: true });
  const before = cloneSupportedValue(records, { allowBlob: false, allowNegativeZero: true });
  const result = validateRecords(records);
  if (result && typeof result.then === "function") { Promise.resolve(result).catch(() => {}); throw Object.assign(new Error("The business validator must be synchronous."), { code: "VALIDATOR_ASYNC_UNSUPPORTED" }); }
  if (result === false || !areSupportedValuesEqual(records, before, { allowBlob: false, allowNegativeZero: true })) {
    throw Object.assign(new Error("The LocalStorage source failed validation or was mutated by its validator."), { code: "LOCAL_SOURCE_INVALID" });
  }
  return Object.freeze({ raw, records, revision: datasetRevision(records), count: records.length });
}
function markerValue({ migrationId, state, source, databaseName, destination = {}, transitionId }) {
  return { app: APP, markerVersion: MARKER_VERSION, writerCompatibility: WRITER_COMPATIBILITY, migrationId, state, transitionId,
    updatedAt: new Date().toISOString(), source: sourceDescriptor(source.revision, source.count),
    destination: state === "LOCAL_PRIMARY" ? null : destinationDescriptor(databaseName, destination) };
}

/**
 * Managed Option-C migration manager. A single submitWrite keeps PREPARE,
 * COPY, VERIFY and SWITCH under the existing shared Web Lock. Fault hooks are
 * deterministic test seams; they are absent from production call sites.
 */
export function createCopyVerifySwitchMigration({ storage = globalThis.localStorage, indexedDB = globalThis.indexedDB,
  databaseConfig = PRODUCTION_DATABASE_CONFIG, validateRecords, coordinator = createWriteCoordinator(), locksProvider, cryptoObject = globalThis.crypto,
  connectorFactory = options => createIndexedDBV2Connector(options), repositoryFactory = options => createManagedIndexedDBRepository(options),
} = {}) {
  if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") throw new TypeError("A writable LocalStorage implementation is required.");
  const databaseName = assertDatabaseConfiguration(databaseConfig);
  if (typeof validateRecords !== "function") throw new TypeError("A synchronous business record validator is required.");
  if (!coordinator || typeof coordinator.submitWrite !== "function" || typeof coordinator.getStatus !== "function") throw new TypeError("The managed shared write coordinator is required.");
  const capability = createMigrationWriteCapability();
  let activeConnector = null;
  const stageLog = [];
  let markerStarted = false;
  const inject = async point => { stageLog.push(point); };
  const setMarker = (marker, phase) => {
    const checked = validateMigrationMarker(marker);
    if (checked.state !== "VALID") throw Object.assign(new Error("Refusing to persist an invalid migration marker."), { code: "MIGRATION_MARKER_INVALID" });
    const serialized = JSON.stringify(marker);
    let writeError = null;
    try { storage.setItem(MIGRATION_MARKER_KEY, serialized); } catch (cause) { writeError = cause; }
    let readback;
    try { readback = storage.getItem(MIGRATION_MARKER_KEY); }
    catch (cause) {
      markerStarted = true;
      throw Object.assign(new Error(`Migration marker outcome is unknown at ${phase}; inspection is required.`), { code: "MIGRATION_MARKER_OUTCOME_UNKNOWN", commitState: "UNKNOWN", cause });
    }
    if (readback === serialized) {
      markerStarted = true;
      if (writeError) throw Object.assign(new Error(`Migration marker persisted at ${phase} although setItem reported an exception; inspection is required.`), { code: "MIGRATION_MARKER_COMMITTED_WITH_ERROR", commitState: "COMMITTED", cause: writeError });
      return;
    }
    if (writeError) throw writeError;
    throw Object.assign(new Error(`Migration marker readback failed at ${phase}.`), { code: "MIGRATION_MARKER_READBACK_FAILED", commitState: markerStarted ? "COMMITTED" : "NOT_COMMITTED" });
  };
  const authority = (state, migrationId, source, more = {}) => ({ state, protocolVersion: 1,
    migrationId, sourceDatasetRevision: source.revision, sourceRecordCount: source.count,
    verifiedDatasetRevision: more.verifiedDatasetRevision ?? null,
    cutoverId: more.cutoverId ?? null, cutoverDatasetRevision: more.cutoverDatasetRevision ?? null,
    cutoverGeneration: more.cutoverGeneration ?? null, cutoverRecordCount: more.cutoverRecordCount ?? null });

  async function execute({ sourceChoiceConfirmed = false, switchConfirmed = false } = {}) {
    const coordinatorState = coordinator.getStatus();
    if (!coordinatorState.webLocksAvailable) throw Object.assign(new Error("Web Locks are unavailable; migration did not start."), { code: "WEB_LOCKS_UNAVAILABLE" });
    if (coordinator.getLockName?.() !== SHARED_WRITE_LOCK) throw Object.assign(new Error("Migration must use the established shared Visit Records Web Lock."), { code: "MIGRATION_LOCK_PROTOCOL_MISMATCH" });
    if (!sourceChoiceConfirmed || !switchConfirmed) throw Object.assign(new Error("Explicit source and switch authorization are both required."), { code: "MIGRATION_AUTHORIZATION_REQUIRED" });
    const operationId = `migration-${randomId(cryptoObject)}`;
    const migrationId = randomId(cryptoObject);
    const transitionId = () => randomId(cryptoObject);
    const lockName = SHARED_WRITE_LOCK;
    let result;
    try { result = await coordinator.submitWrite({ operationId, fingerprint: `copy-verify-switch:${databaseName}:${migrationId}`,
      execute: async lease => {
        if (!lease || lease.lockName !== lockName || lease.acquired !== true) throw Object.assign(new Error("Migration did not receive the shared write lease."), { code: "MIGRATION_LOCK_NOT_HELD" });
        const local = readLocal(storage, validateRecords);
        const markerEvidence = parseMigrationMarker(storage.getItem(MIGRATION_MARKER_KEY));
        requireCompatibleWriter(markerEvidence.marker);
        if (markerEvidence.state !== "ABSENT" && !(markerEvidence.state === "VALID" && markerEvidence.marker.state === "LOCAL_PRIMARY")) {
          throw Object.assign(new Error("An existing migration state requires explicit recovery; a new migration cannot replace it."), { code: "MIGRATION_STATE_CONFLICT" });
        }
        activeConnector = connectorFactory({ indexedDB, dbName: databaseName });
        const presence = await activeConnector.probe();
        if (presence.state !== "ABSENT") throw Object.assign(new Error("The target database is not positively absent; migration will not create or overwrite it."), { code: presence.state === "UNKNOWN" ? "DATABASE_EXISTENCE_UNKNOWN" : "TARGET_DATABASE_ALREADY_EXISTS" });
        const source = { ...local, sha256: await sha256(local.raw, cryptoObject), serializedSha256: await sha256(canonical(local.records), cryptoObject) };
        if (storage.getItem("visitRecords") !== source.raw) throw Object.assign(new Error("The LocalStorage source changed during preparation."), { code: "MIGRATION_SOURCE_CHANGED" });
        await inject("PREPARE_VALIDATED");
        const copyingMarker = markerValue({ migrationId, state: "COPYING", source, databaseName,
          destination: {}, transitionId: transitionId() });
        setMarker(copyingMarker, "COPYING");
        await inject("COPYING_MARKER_COMMITTED");
        const db = await activeConnector.createNew();
        await inject("TARGET_CREATED");
        const repository = repositoryFactory({ connection: db, validateRecords,
          authorizeMigration: auth => auth?.capability === capability && isCoordinatedWriteLease(auth?.lease) });
        const authorization = { capability, lease };
        const commitTransition = async options => {
          let committed;
          try { committed = await repository.migrationCommit({ ...options, authorization }); }
          catch (cause) {
            if (["COMMITTED", "UNKNOWN"].includes(cause?.commitState)) coordinator.pause(`Migration transaction outcome requires inspection: ${cause.code || cause.message}`, cause.commitState);
            throw cause;
          }
          if (committed?.commitState === "UNKNOWN") {
            coordinator.pause("Migration transaction commit outcome is unknown; explicit inspection is required.", "UNKNOWN");
            throw Object.assign(new Error("The migration transaction outcome is unknown."), { code: "MIGRATION_COMMIT_UNKNOWN", commitState: "UNKNOWN" });
          }
          if (committed?.commitState !== "COMMITTED" || committed.committed !== true) {
            throw Object.assign(new Error("The migration transition was not confirmed committed."), { code: "MIGRATION_COMMIT_NOT_CONFIRMED", commitState: committed?.commitState || "NOT_COMMITTED" });
          }
          return committed;
        };
        let snapshot = await repository.readSnapshot("migration-initial-target");
        let commit = await commitTransition({ authority: authority("COPYING", migrationId, source),
          expectedGeneration: snapshot.generation, expectedDatasetRevision: snapshot.datasetRevision,
          expectedAuthorityState: "UNCLAIMED" });
        if (commit.commitState !== "COMMITTED") throw Object.assign(new Error("Target staging ownership was not committed."), { code: "COPYING_COMMIT_NOT_CONFIRMED" });
        await inject("COPYING_AUTHORITY_COMMITTED");
        snapshot = await repository.readSnapshot("migration-copy-target");
        commit = await commitTransition({ records: source.records, authority: authority("COPIED_UNVERIFIED", migrationId, source),
          expectedGeneration: snapshot.generation, expectedDatasetRevision: snapshot.datasetRevision,
          expectedAuthorityState: "COPYING" });
        if (commit.commitState !== "COMMITTED") throw Object.assign(new Error("Copied records were not committed."), { code: "COPY_NOT_COMMITTED" });
        await inject("COPY_TRANSACTION_COMMITTED");
        snapshot = await repository.readSnapshot("migration-copy-confirmation");
        const copiedMarker = markerValue({ migrationId, state: "COPIED_UNVERIFIED", source, databaseName,
          destination: { recordCount: snapshot.recordCount, generation: snapshot.generation, datasetRevision: snapshot.datasetRevision }, transitionId: transitionId() });
        setMarker(copiedMarker, "COPIED_UNVERIFIED");
        await inject("COPIED_MARKER_COMMITTED");

        // Independent persisted read; no active IDB transaction crosses async hashing.
        const copied = await repository.readSnapshot("migration-independent-verification");
        validateRecords(copied.records);
        if (!areSupportedValuesEqual(source.records, copied.records, { allowBlob: false, allowNegativeZero: true })
          || copied.recordCount !== source.count || copied.order.length !== source.count
          || copied.order.some((id, index) => id !== source.records[index]?.id)
          || copied.datasetRevision !== source.revision) throw Object.assign(new Error("The independently read IDB dataset does not exactly match the frozen source snapshot."), { code: "MIGRATION_TARGET_MISMATCH" });
        const targetHash = await sha256(canonical(copied.records), cryptoObject);
        if (targetHash !== source.serializedSha256) throw Object.assign(new Error("Deterministic source and target content hashes differ."), { code: "MIGRATION_HASH_MISMATCH" });
        await inject("VERIFY_DATA_MATCHED");
        const sourceNow = readLocal(storage, validateRecords);
        if (sourceNow.raw !== source.raw || sourceNow.revision !== source.revision || sourceNow.count !== source.count) {
          throw Object.assign(new Error("LocalStorage changed during migration verification."), { code: "MIGRATION_SOURCE_CHANGED" });
        }
        snapshot = await repository.readSnapshot("migration-verify-target-current");
        const verifiedReceipt = authority("VERIFIED_READY", migrationId, source, { verifiedDatasetRevision: copied.datasetRevision });
        commit = await commitTransition({ authority: verifiedReceipt,
          expectedGeneration: snapshot.generation, expectedDatasetRevision: snapshot.datasetRevision,
          expectedAuthorityState: "COPIED_UNVERIFIED" });
        if (commit.commitState !== "COMMITTED") throw Object.assign(new Error("VERIFIED_READY metadata was not committed."), { code: "VERIFY_COMMIT_NOT_CONFIRMED" });
        await inject("VERIFIED_METADATA_COMMITTED");
        snapshot = await repository.readSnapshot("migration-verified-target");
        const verifiedMarker = markerValue({ migrationId, state: "VERIFIED_READY", source, databaseName,
          destination: { recordCount: snapshot.recordCount, generation: snapshot.generation, datasetRevision: snapshot.datasetRevision }, transitionId: transitionId() });
        setMarker(verifiedMarker, "VERIFIED_READY");
        await inject("VERIFIED_MARKER_COMMITTED");

        if (!switchConfirmed) throw Object.assign(new Error("An explicit switch confirmation is required."), { code: "SWITCH_AUTHORIZATION_REQUIRED" });
        const switchSource = readLocal(storage, validateRecords);
        if (switchSource.raw !== source.raw || switchSource.revision !== source.revision || switchSource.count !== source.count) {
          throw Object.assign(new Error("The source changed before the authority switch."), { code: "MIGRATION_SOURCE_CHANGED" });
        }
        const currentMarker = parseMigrationMarker(storage.getItem(MIGRATION_MARKER_KEY));
        if (currentMarker.state !== "VALID" || currentMarker.marker.state !== "VERIFIED_READY" || currentMarker.marker.migrationId !== migrationId) {
          throw Object.assign(new Error("The verified marker no longer authorizes this switch."), { code: "SWITCH_MARKER_CONFLICT" });
        }
        snapshot = await repository.readSnapshot("migration-pre-switch");
        if (snapshot.authority?.state !== "VERIFIED_READY" || snapshot.authority.migrationId !== migrationId
          || snapshot.authority.verifiedDatasetRevision !== snapshot.datasetRevision || snapshot.datasetRevision !== source.revision
          || snapshot.recordCount !== source.count || !areSupportedValuesEqual(snapshot.records, source.records, { allowBlob: false, allowNegativeZero: true })) {
          throw Object.assign(new Error("The destination no longer matches the verified migration evidence."), { code: "SWITCH_TARGET_NOT_VERIFIED" });
        }
        const cutoverId = randomId(cryptoObject);
        const cutoverGeneration = snapshot.generation + 1;
        const primaryReceipt = authority("INDEXEDDB_PRIMARY", migrationId, source, {
          verifiedDatasetRevision: snapshot.datasetRevision, cutoverId, cutoverDatasetRevision: snapshot.datasetRevision,
          cutoverGeneration, cutoverRecordCount: snapshot.recordCount
        });
        commit = await commitTransition({ authority: primaryReceipt,
          expectedGeneration: snapshot.generation, expectedDatasetRevision: snapshot.datasetRevision,
          expectedAuthorityState: "VERIFIED_READY" });
        if (commit.commitState !== "COMMITTED") throw Object.assign(new Error("The IDB authority switch was not confirmed committed."), { code: "SWITCH_NOT_COMMITTED" });
        await inject("INDEXEDDB_PRIMARY_COMMITTED");
        const primarySnapshot = await repository.readSnapshot("migration-primary-readback");
        const finalMarker = markerValue({ migrationId, state: "INDEXEDDB_PRIMARY", source, databaseName,
          destination: { recordCount: primarySnapshot.recordCount, generation: primarySnapshot.generation,
            datasetRevision: primarySnapshot.datasetRevision, cutoverId }, transitionId: transitionId() });
        setMarker(finalMarker, "INDEXEDDB_PRIMARY");
        await inject("PRIMARY_MARKER_COMMITTED");
        return Object.freeze({ state: "INDEXEDDB_PRIMARY", migrationId, databaseName, sourceRecordCount: source.count,
          sourceDatasetRevision: source.revision, sourceRawSha256: source.sha256, sourceCanonicalSha256: source.serializedSha256,
          targetCanonicalSha256: targetHash, generation: primarySnapshot.generation, recordCount: primarySnapshot.recordCount,
          cutoverId, stages: Object.freeze([...stageLog]) });
      }
    }); } catch (cause) {
      // Once COPYING is durable, queued cooperative writes must not run after
      // an interrupted migration until an explicit inspection/reconciliation.
      if (markerStarted && !coordinator.getStatus().paused) coordinator.pause(`Migration interrupted after a durable stage; inspect marker and IDB evidence before writes. ${cause?.code || cause?.message || ""}`, cause?.commitState === "UNKNOWN" ? "UNKNOWN" : "COMMITTED");
      throw cause;
    }
    return result;
  }

  return Object.freeze({ execute, getStageLog: () => Object.freeze([...stageLog]), close: () => { try { activeConnector?.close(); } catch {} } });
}




