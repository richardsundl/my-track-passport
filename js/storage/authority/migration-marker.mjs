/**
 * Option-C LocalStorage migration receipt, schema v1.
 * This parser is pure: callers supply the raw value and it performs no I/O.
 */
export const MIGRATION_MARKER_KEY = "mtp.storage-migration.v1";
export const MIGRATION_MARKER_VERSION = 2;

const STATES = new Set(["LOCAL_PRIMARY", "COPYING", "COPIED_UNVERIFIED", "VERIFIED_READY", "INDEXEDDB_PRIMARY"]);
const isPlain = value => value !== null && typeof value === "object" && !Array.isArray(value)
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const exactKeys = (value, keys) => isPlain(value) && Object.keys(value).sort().join("|") === [...keys].sort().join("|");
const nonEmpty = value => typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value;
const revision = value => typeof value === "string" && value.length > 0 && value.length <= 65536;
const count = value => Number.isSafeInteger(value) && value >= 0;
const isoDate = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

const SOURCE_KEYS = ["kind", "key", "datasetRevision", "recordCount"];
const DESTINATION_KEYS = ["kind", "databaseName", "schemaVersion", "recordCount", "generation", "datasetRevision", "cutoverId"];

/** Parse and strictly validate a marker value. No storage access occurs here. */
export function validateMigrationMarker(value) {
  const keys = ["app", "markerVersion", "migrationId", "state", "transitionId", "updatedAt", "source", "destination"];
  if (!isPlain(value)) return Object.freeze({ state: "MALFORMED", marker: null });
  if (value.markerVersion !== 1 && value.markerVersion !== MIGRATION_MARKER_VERSION) {
    return Object.freeze({ state: Number.isSafeInteger(value.markerVersion) ? "UNSUPPORTED_VERSION" : "MALFORMED", marker: null });
  }
  if (value.markerVersion === 2) keys.push("writerCompatibility");
  if (!exactKeys(value, keys) || (value.markerVersion === 2 &&
      (!Number.isSafeInteger(value.writerCompatibility) || value.writerCompatibility < 1))) {
    return Object.freeze({ state: "MALFORMED", marker: null });
  }
  if (value.app !== "My Track Passport" || !nonEmpty(value.migrationId) || !STATES.has(value.state)
    || !nonEmpty(value.transitionId) || !isoDate(value.updatedAt)) return Object.freeze({ state: "MALFORMED", marker: null });
  if (!exactKeys(value.source, SOURCE_KEYS) || value.source.kind !== "LOCAL_STORAGE" || value.source.key !== "visitRecords"
    || !revision(value.source.datasetRevision) || !count(value.source.recordCount)) return Object.freeze({ state: "MALFORMED", marker: null });

  let destination = null;
  if (value.destination !== null) {
    if (!exactKeys(value.destination, DESTINATION_KEYS) || value.destination.kind !== "INDEXEDDB"
      || !nonEmpty(value.destination.databaseName) || value.destination.schemaVersion !== 2
      || !(value.destination.recordCount === null || count(value.destination.recordCount))
      || !(value.destination.generation === null || count(value.destination.generation))
      || !(value.destination.datasetRevision === null || revision(value.destination.datasetRevision))
      || !(value.destination.cutoverId === null || nonEmpty(value.destination.cutoverId))) {
      return Object.freeze({ state: "MALFORMED", marker: null });
    }
    destination = Object.freeze({ ...value.destination });
  }
  if (value.state === "LOCAL_PRIMARY" && destination !== null) return Object.freeze({ state: "MALFORMED", marker: null });
  if (value.state !== "LOCAL_PRIMARY" && destination === null) return Object.freeze({ state: "MALFORMED", marker: null });
  if (value.state === "INDEXEDDB_PRIMARY" && (destination.generation === null || destination.recordCount === null
    || destination.datasetRevision === null || destination.cutoverId === null)) return Object.freeze({ state: "MALFORMED", marker: null });
  if (value.state === "VERIFIED_READY" && (destination.generation === null || destination.recordCount === null
    || destination.datasetRevision === null)) return Object.freeze({ state: "MALFORMED", marker: null });

  const marker = Object.freeze({
    app: value.app, markerVersion: value.markerVersion, migrationId: value.migrationId,
    ...(value.markerVersion === 2 ? { writerCompatibility: value.writerCompatibility } : {}),
    state: value.state, transitionId: value.transitionId, updatedAt: value.updatedAt,
    source: Object.freeze({ ...value.source }), destination
  });
  return Object.freeze({ state: "VALID", marker });
}

export function parseMigrationMarker(raw) {
  if (raw === null) return Object.freeze({ state: "ABSENT", marker: null });
  if (typeof raw !== "string") return Object.freeze({ state: "MALFORMED", marker: null });
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return Object.freeze({ state: "MALFORMED", marker: null }); }
  return validateMigrationMarker(parsed);
}

export const MIGRATION_MARKER_STATES = Object.freeze([...STATES]);
