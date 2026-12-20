import {datasetRevision} from "../records/dataset-revision.mjs";
import {createImmutableSnapshot, validateSupportedValue} from "../records/value-snapshot.mjs";

export const CONFIG = Object.freeze({
  databaseName: "MyTrackPassportDB-v21-identity", schemaVersion: 2, writerCompatibility: 5,
  app: "My Track Passport", authority: "IDB_PRIMARY_V21_PROFILE"
});

export function fault(state, reason) {
  return Object.assign(new Error(reason), {state});
}
function requireThat(ok, state, reason) {
  if (!ok) throw fault(state, reason);
}
function sameNames(actual, expected) {
  return actual.length === expected.length && expected.every(x => Array.from(actual).includes(x));
}

export function openSnapshotTransaction(db,mode="readonly") {
  const check = (ok, field) => requireThat(ok, "INCOMPATIBLE", field);
  check(db.name === CONFIG.databaseName && db.version === CONFIG.schemaVersion, "database");
  const stores = ["metadata", "visitRecords", "profile"];
  check(sameNames(db.objectStoreNames, stores), "stores");
  const tx = db.transaction(stores, mode);
  const profile=tx.objectStore("profile");
  check(profile.keyPath==="key"&&!profile.autoIncrement&&!profile.indexNames.length,"profile");
  const meta = tx.objectStore("metadata"), rows = tx.objectStore("visitRecords");
  check(meta.keyPath === "key" && !meta.autoIncrement && !meta.indexNames.length, "metadata");
  check(rows.keyPath === "id" && !rows.autoIncrement && sameNames(rows.indexNames, ["trackId","date"]), "visitRecords");
  for (const name of ["trackId","date"]) {
    const index = rows.index(name);
    check(index.keyPath === name && !index.unique && !index.multiEntry, name);
  }
  return tx;
}

const natural = n => Number.isSafeInteger(n) && n >= 0 && !Object.is(n,-0);
export function validateAuthority(states) {
  const check = (ok, field) => requireThat(ok, "AUTHORITY_INVALID", field);
  requireThat(states.length, "INCOMPLETE", "missing state");
  check(states.length === 1, "multiple metadata entries");
  const m = states[0];
  check(m && Object.getPrototypeOf(m) === Object.prototype && m.key === "state", "key");
  check(sameNames(Object.keys(m), ["key",...Object.keys(CONFIG),"instanceId","generation","recordCount","order","datasetHash","profileHash","profileRevision"]), "fields");
  for (const [field, value] of Object.entries(CONFIG)) {
    if (field === "writerCompatibility" || field === "schemaVersion") {
      requireThat(m[field] === value, "INCOMPATIBLE", "This database requires a different app version ("+field+"). Use the matching version to access your records");
    } else check(m[field] === value, field);
  }
  check(typeof m.instanceId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(m.instanceId), "instanceId");
  check(natural(m.profileRevision)&&m.profileRevision<=m.generation&&typeof m.profileHash==="string"&&/^[0-9a-f]{64}$/.test(m.profileHash),"profile");
  check(natural(m.generation) && natural(m.recordCount), "generation/count");
  check(typeof m.datasetHash === "string" && /^[0-9a-f]{64}$/.test(m.datasetHash), "datasetHash");
  check(Array.isArray(m.order) && Object.keys(m.order).length === m.order.length &&
    Array.from(m.order).every(id => typeof id === "string" && id.trim()), "order");
  return m;
}

export async function revisionHash(revision) {
  try {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(revision));
    return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,"0")).join("");
  } catch { throw fault("ACCESS_ERROR","SHA-256 unavailable"); }
}

export async function validateSnapshot(states, rows, validateDomain) {
  const meta = validateAuthority(states);
  let records, revision;
  try {
    validateSupportedValue(rows, {allowBlob:false});
    validateSupportedValue(meta, {allowBlob:false});
  } catch { throw fault("EVIDENCE_UNREADABLE","unsupported values"); }
  try {
    const map = new Map(rows.map(row => [row.id,row]));
    const {order, recordCount} = meta;
    if (map.size !== rows.length || recordCount !== rows.length || order.length !== recordCount ||
        new Set(order).size !== recordCount || !order.every(id => map.has(id))) throw Error("order/count");
    records = createImmutableSnapshot(order.map(id => map.get(id)));
    revision = datasetRevision(records);
  } catch { throw fault("RECOVERY_REQUIRED","invalid order, record identity or revision"); }
  requireThat(await revisionHash(revision) === meta.datasetHash, "RECOVERY_REQUIRED", "digest mismatch");
  try {
    if (validateDomain(records) !== true) throw Error("overlapping or unresolved activities");
  } catch (error) {
    if (error.state === "ACCESS_ERROR" || /ADAPTER_UNAVAILABLE|TIME_ZONE_UNSUPPORTED/.test(error.code || ""))
      throw fault("ACCESS_ERROR", "Validation dependency unavailable. Reload to verify.");
    throw fault("RECOVERY_REQUIRED", "Business validation: " + error.message);
  }
  return records;
}