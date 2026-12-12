import { WRITER_COMPATIBILITY } from "../authority/writer-compatibility.mjs";
import { IndexedDBInfrastructureError, DEFAULT_DATABASE_NAME, VISIT_RECORDS_STORE } from "./legacy-schema-connector.js";

export const DATABASE_NAME = DEFAULT_DATABASE_NAME;
export const DATABASE_VERSION = 2;
export const METADATA_STORE = "metadata";
export const METADATA_KEY = "state";

export class IndexedDBV2Error extends Error {
  constructor(code, operation, message, { cause, commitState = "NOT_COMMITTED" } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "IndexedDBV2Error";
    this.code = code;
    this.operation = operation;
    this.commitState = commitState;
    if (commitState !== "UNKNOWN") this.committed = commitState === "COMMITTED";
    if (cause !== undefined && this.cause === undefined) this.cause = cause;
  }
}

const fail = (code, operation, message, cause) => new IndexedDBV2Error(code, operation, message, { cause });
function namesOf(list) { return Array.from(list || []); }
function hasName(list, name) { return typeof list?.contains === "function" ? list.contains(name) : namesOf(list).includes(name); }

function assertV1Store(store) {
  if (!store || store.keyPath !== "id" || store.autoIncrement !== false) throw fail("SCHEMA_INCOMPATIBLE", "upgradeV1", "Schema v1 visitRecords must use keyPath id without autoIncrement.");
  const indexes = namesOf(store.indexNames).sort();
  if (indexes.join(",") !== "date,trackId") throw fail("SCHEMA_INCOMPATIBLE", "upgradeV1", "Schema v1 must contain only date and trackId indexes.");
  for (const [name, path] of [["date", "date"], ["trackId", "trackId"]]) {
    const index = store.index(name);
    if (index.keyPath !== path || index.unique || index.multiEntry) throw fail("SCHEMA_INCOMPATIBLE", "upgradeV1", `Schema v1 index ${name} is incompatible.`);
  }
}

export function verifySchemaV2(db) {
  if (!db || db.version !== DATABASE_VERSION) throw fail("SCHEMA_INCOMPATIBLE", "verifySchema", `Expected schema version ${DATABASE_VERSION}.`);
  const stores = namesOf(db.objectStoreNames).sort();
  if (stores.join(",") !== `${METADATA_STORE},${VISIT_RECORDS_STORE}`) throw fail("SCHEMA_INCOMPATIBLE", "verifySchema", "Schema v2 must contain exactly visitRecords and metadata stores.");
  let tx;
  try {
    tx = db.transaction([VISIT_RECORDS_STORE, METADATA_STORE], "readonly");
    const records = tx.objectStore(VISIT_RECORDS_STORE);
    assertV1Store(records);
    const metadata = tx.objectStore(METADATA_STORE);
    if (metadata.keyPath !== "key" || metadata.autoIncrement !== false || namesOf(metadata.indexNames).length !== 0) {
      throw fail("SCHEMA_INCOMPATIBLE", "verifySchema", "metadata must use keyPath key, no autoIncrement, and no indexes.");
    }
  } catch (cause) {
    if (cause instanceof IndexedDBV2Error) throw cause;
    throw fail("SCHEMA_INCOMPATIBLE", "verifySchema", "Could not inspect schema v2 stores.", cause);
  } finally { if (tx) { try { tx.abort(); } catch {} } }
  return true;
}

function createSchema(db, tx, { initialize }) {
  const records = db.createObjectStore(VISIT_RECORDS_STORE, { keyPath: "id", autoIncrement: false });
  records.createIndex("trackId", "trackId", { unique: false });
  records.createIndex("date", "date", { unique: false });
  const metadata = db.createObjectStore(METADATA_STORE, { keyPath: "key", autoIncrement: false });
  if (initialize) metadata.put({
    key: METADATA_KEY, schemaVersion: 2, initialized: true, primary: "INDEXEDDB",
    generation: 0, recordCount: 0, order: [], writerCompatibility: WRITER_COMPATIBILITY
  });
  return tx;
}

function openRequest(factory, name, version, onUpgrade) {
  return new Promise((resolve, reject) => {
    let request;
    let settled = false;
    let upgradeError = null;
    const rejectOnce = cause => { if (settled) return; settled = true; reject(cause); };
    const resolveOnce = db => {
      if (settled) { try { db.close(); } catch {} return; }
      settled = true; resolve(db);
    };
    try { request = version === undefined ? factory.open(name) : factory.open(name, version); }
    catch (cause) { rejectOnce(fail("IDB_OPEN_FAILED", "open", "Could not start the IndexedDB open request.", cause)); return; }
    request.onupgradeneeded = event => {
      if (settled) { try { request.transaction.abort(); } catch {} return; }
      try { onUpgrade?.(request.result, request.transaction, event); }
      catch (cause) {
        upgradeError = cause instanceof IndexedDBV2Error ? cause : fail("SCHEMA_UPGRADE_FAILED", "upgrade", "The requested schema operation was refused.", cause);
        try { request.transaction.abort(); } catch {}
      }
    };
    request.onblocked = () => rejectOnce(fail("IDB_OPEN_BLOCKED", "open", "The database open is blocked by another connection."));
    request.onerror = () => rejectOnce(upgradeError || fail("IDB_OPEN_FAILED", "open", request.error?.message || "IndexedDB open failed.", request.error));
    request.onsuccess = () => resolveOnce(request.result);
  });
}
/** Side-effect-free connector. Every database name is injected; no default database is opened. */
export function createIndexedDBV2Connector({ indexedDB = globalThis.indexedDB, dbName } = {}) {
  if (typeof dbName !== "string" || !dbName.trim()) throw new TypeError("An explicit database name is required.");
  if (!indexedDB || typeof indexedDB.open !== "function") throw fail("IDB_UNAVAILABLE", "createConnector", "IndexedDB is unavailable.");
  let connection = null;

  async function probe() {
    if (typeof indexedDB.databases !== "function") return Object.freeze({ state: "UNKNOWN", reason: "DATABASES_API_UNAVAILABLE" });
    let list;
    try { list = await indexedDB.databases(); }
    catch (cause) { return Object.freeze({ state: "UNKNOWN", reason: "DATABASE_ENUMERATION_FAILED", cause }); }
    if (!Array.isArray(list) || list.some(item => !item || typeof item.name !== "string")) return Object.freeze({ state: "UNKNOWN", reason: "DATABASE_ENUMERATION_INVALID" });
    const found = list.find(item => item.name === dbName);
    return found ? Object.freeze({ state: "PRESENT", version: Number.isInteger(found.version) ? found.version : null }) : Object.freeze({ state: "ABSENT" });
  }

  async function openExisting() {
    const presence = await probe();
    if (presence.state === "ABSENT") return Object.freeze({ state: "ABSENT", db: null });
    if (presence.state !== "PRESENT") return Object.freeze({ state: "UNKNOWN", reason: presence.reason, cause: presence.cause });
    try {
      const db = await openRequest(indexedDB, dbName, undefined, (openingDb, tx, event) => {
        if (event.oldVersion === 0) throw fail("DB_DISAPPEARED_DURING_OPEN", "openExisting", "The database disappeared after a positive existence probe; refusing implicit creation.");
        throw fail("SCHEMA_UPGRADE_REQUIRED", "openExisting", "Ordinary open refuses schema upgrade.");
      });
      try { verifySchemaV2(db); } catch (cause) { try { db.close(); } catch {} throw cause; }
      db.onversionchange = () => { if (connection === db) connection = null; try { db.close(); } catch {} };
      connection = db;
      return Object.freeze({ state: "PRESENT", db });
    } catch (cause) {
      if (cause?.code === "SCHEMA_UPGRADE_REQUIRED" || cause?.code === "SCHEMA_INCOMPATIBLE") {
        return Object.freeze({ state: "SCHEMA_INCOMPATIBLE", reason: cause.code, error: cause });
      }
      return Object.freeze({ state: "PRESENT_UNAVAILABLE", reason: cause.code || "IDB_OPEN_FAILED", error: cause });
    }
  }

  async function createNew() {
    const presence = await probe();
    if (presence.state === "UNKNOWN") throw fail("DATABASE_EXISTENCE_UNKNOWN", "createNew", "Cannot create while database existence is unknown.");
    if (presence.state !== "ABSENT") throw fail("DATABASE_ALREADY_EXISTS", "createNew", "createNew refuses an existing database; use the explicit upgrade path if authorized.");
    const db = await openRequest(indexedDB, dbName, DATABASE_VERSION, (openingDb, tx, event) => {
      if (event.oldVersion !== 0) throw fail("DATABASE_CREATION_RACE", "createNew", "A database appeared after the absence probe; no implicit upgrade was performed.");
      createSchema(openingDb, tx, { initialize: true });
    });
    try { verifySchemaV2(db); } catch (cause) { try { db.close(); } catch {} throw cause; }
    db.onversionchange = () => { if (connection === db) connection = null; try { db.close(); } catch {} };
    connection = db;
    return db;
  }

  async function upgradeV1ToV2() {
    const presence = await probe();
    if (presence.state !== "PRESENT") throw fail(presence.state === "UNKNOWN" ? "DATABASE_EXISTENCE_UNKNOWN" : "DATABASE_ABSENT", "upgradeV1ToV2", "Explicit v1 upgrade requires a positively detected existing database.");
    if (presence.version !== 1) throw fail("SCHEMA_INCOMPATIBLE", "upgradeV1ToV2", "Explicit upgrade only accepts schema version 1.");
    let upgraded = false;
    const db = await openRequest(indexedDB, dbName, DATABASE_VERSION, (openingDb, tx, event) => {
      if (event.oldVersion !== 1) throw fail("SCHEMA_UPGRADE_RACE", "upgradeV1ToV2", "Database version changed after the probe; no upgrade was performed.");
      assertV1Store(tx.objectStore(VISIT_RECORDS_STORE));
      openingDb.createObjectStore(METADATA_STORE, { keyPath: "key", autoIncrement: false });
      upgraded = true;
    });
    if (!upgraded) { try { db.close(); } catch {} throw fail("SCHEMA_UPGRADE_NOT_APPLIED", "upgradeV1ToV2", "The explicit v1 upgrade did not run."); }
    try { verifySchemaV2(db); } catch (cause) { try { db.close(); } catch {} throw cause; }
    db.onversionchange = () => { if (connection === db) connection = null; try { db.close(); } catch {} };
    connection = db;
    return db;
  }

  function close() { const db = connection; connection = null; if (db) { try { db.close(); } catch {} } }
  return Object.freeze({ dbName, version: DATABASE_VERSION, probe, openExisting, createNew, upgradeV1ToV2, close, isOpen: () => Boolean(connection) });
}



