import { createImmutableSnapshot } from "./value-snapshot.mjs";

export const VISIT_DATA_STATES = Object.freeze({
  UNINITIALISED: "UNINITIALISED",
  LOADING: "LOADING",
  READY: "READY",
  ERROR: "ERROR"
});

export class VisitCacheError extends Error {
  constructor(code, message, cause) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "VisitCacheError";
    this.code = code;
    if (cause !== undefined && this.cause === undefined) this.cause = cause;
  }
}

/** Private immutable committed snapshot. Reads return frozen references without cloning. */
export function createVisitRecordCache(onPublished) {
  let state = VISIT_DATA_STATES.UNINITIALISED;
  let records = null;
  let error = null;
  let operation = "IDLE";
  const preparedSnapshots = new WeakMap();
  const publishedSnapshots = new WeakMap();
  let generation = 0, published = null;
  const controllerToken = Object.freeze({});
  let controllerClaimed = false;

  const snapshotState = () => Object.freeze({ state, published, error, count: state === "READY" ? records.length : null, operation });
  const requireReady = name => {
    if (state !== "READY") throw new VisitCacheError("VISIT_RECORDS_NOT_READY", `Visit Records are ${state}; ${name} is unavailable.`);
    if (["COMMIT_UNKNOWN", "CACHE_STALE", "CACHE_INVALIDATED", "RELOADING"].includes(operation)) throw new VisitCacheError("CACHE_NOT_TRUSTED", `Visit Records Cache is ${operation}; ${name} is unavailable until reconciliation.`);
  };

  function requireController(token) {
    if (token !== controllerToken || !controllerClaimed) throw new VisitCacheError("CACHE_CONTROL_FORBIDDEN", "Only the owning Service may change or publish Cache state.");
  }

  return Object.freeze({
    getState: snapshotState,
    getDiagnosticSnapshot() { return Object.freeze({ state, published, operation, count: Array.isArray(records) ? records.length : null, records, error }); },
    claimController() {
      if (controllerClaimed) throw new VisitCacheError("CACHE_CONTROLLER_ALREADY_CLAIMED", "A Cache may be controlled by only one Service.");
      controllerClaimed = true;
      return Object.freeze({
        beginLoading: () => { requireController(controllerToken); return this.beginLoading(controllerToken); },
        markReady: (rows, metadata) => this.markReady(rows, controllerToken, metadata),
        markError: error => { requireController(controllerToken); return this.markError(error, controllerToken); },
        recoverReady: (rows, metadata) => this.recoverReady(rows, controllerToken, metadata),
        prepare: rows => { requireController(controllerToken); return this.prepare(rows); },
        publishPrepared: (snapshot, metadata) => this.publishPrepared(snapshot, controllerToken, metadata),
        setOperationState: next => { requireController(controllerToken); return this.setOperationState(next, controllerToken); }
      });
    },
    getRecords() { requireReady("read"); return records; },
    getById(id) { requireReady("read"); return records.find(record => record.id === id) ?? null; },
    prepare(recordsToPublish) {
      try {
        const priorGeneration = Array.isArray(recordsToPublish) ? publishedSnapshots.get(recordsToPublish) : undefined;
        if (priorGeneration !== undefined && priorGeneration !== generation) throw new VisitCacheError("STALE_CACHE_SNAPSHOT", "A previously published snapshot cannot be prepared against a newer cache generation.");
        const snapshot = createImmutableSnapshot(recordsToPublish, { reuseFrom: state === "READY" ? records : null });
        preparedSnapshots.set(snapshot, { generation, used: false });
        return snapshot;
      }
      catch (cause) { throw new VisitCacheError("CACHE_SNAPSHOT_REJECTED", "The cache snapshot could not be safely copied.", cause); }
    },
    beginLoading(token) {
      requireController(token);
      if (state !== "UNINITIALISED") throw new VisitCacheError("INVALID_CACHE_TRANSITION", `Cannot load from ${state}.`);
      state = "LOADING"; records = null; error = null; return snapshotState();
    },
    markReady(loadedRecords, token, metadata) {
      requireController(token);
      if (state !== "LOADING") throw new VisitCacheError("INVALID_CACHE_TRANSITION", `Cannot become READY from ${state}.`);
      const prepared = this.prepare(loadedRecords);
      consumeAndPublish(prepared, metadata);
      error = null; state = "READY"; return snapshotState();
    },
    markError(loadError, token) {
      requireController(token);
      if (state !== "LOADING") throw new VisitCacheError("INVALID_CACHE_TRANSITION", `Cannot enter ERROR from ${state}.`);
      records = null; error = loadError instanceof Error ? loadError : new Error(String(loadError)); state = "ERROR"; return snapshotState();
    },
    publishPrepared(prepared, token, metadata) {
      requireController(token);
      if (state !== "READY") throw new VisitCacheError("VISIT_RECORDS_NOT_READY", `Visit Records are ${state}; publication is unavailable.`);
      consumeAndPublish(prepared, metadata); return snapshotState();
    },
    recoverReady(prepared, token, metadata) {
      requireController(token);
      if (state !== "ERROR") throw new VisitCacheError("INVALID_CACHE_TRANSITION", `Cannot recover Cache from ${state}.`);
      consumeAndPublish(prepared, metadata);
      error = null;
      state = "READY";
      operation = "IDLE";
      return snapshotState();
    },
    setOperationState(next, token) {
      requireController(token);
      const allowed = new Set(["IDLE", "WRITING", "COMMIT_UNKNOWN", "CACHE_STALE", "CACHE_INVALIDATED", "RELOADING"]);
      if (!allowed.has(next)) throw new VisitCacheError("INVALID_OPERATION_STATE", `Unsupported operation state: ${next}`);
      operation = next; return snapshotState();
    }
  });

  function consumeAndPublish(snapshot, metadata) {
    const token = snapshot && typeof snapshot === "object" ? preparedSnapshots.get(snapshot) : undefined;
    if (!Array.isArray(snapshot) || !token) throw new VisitCacheError("INVALID_CACHE_SNAPSHOT", "Only a snapshot prepared by this cache can be published.");
    if (token.used) throw new VisitCacheError("CACHE_SNAPSHOT_ALREADY_PUBLISHED", "A prepared Cache snapshot is one-shot.");
    if (token.generation !== generation) throw new VisitCacheError("STALE_CACHE_SNAPSHOT", "The Cache changed after this snapshot was prepared.");
    const {instanceId, generation: version} = metadata ?? {};
    if (typeof instanceId !== "string" || !instanceId || !Number.isSafeInteger(version) || version < 0 ||
        (published && (published.instanceId !== instanceId || version < published.generation)))
      throw new VisitCacheError("INVALID_PUBLICATION", "Missing, foreign or obsolete database identity.");
    // No callbacks or fallible work between publication of identity and records.
    const identity = Object.freeze({instanceId, generation: version});
    token.used = true;
    published = identity;
    records = snapshot;
    generation++;
    publishedSnapshots.set(snapshot, generation);
    if(onPublished)queueMicrotask(()=>{if(published===identity)onPublished(metadata);});
  }
}

