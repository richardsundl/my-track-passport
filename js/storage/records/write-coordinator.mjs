const validServiceCapabilities = new WeakSet();
const validWriteLeases = new WeakMap();

export function createServiceWriteCapability() {
  const capability = Object.freeze({});
  validServiceCapabilities.add(capability);
  return capability;
}

export function isServiceWriteCapability(value) { return Boolean(value && validServiceCapabilities.has(value)); }
export function isCoordinatedWriteLease(value) { return Boolean(value && validWriteLeases.get(value) === true); }

export class WriteCoordinatorError extends Error {
  constructor(code, message, { cause, commitState = "NOT_COMMITTED", blockedByCommitState } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "WriteCoordinatorError";
    this.code = code;
    this.commitState = commitState;
    if (commitState !== "UNKNOWN") this.committed = commitState === "COMMITTED";
    if (blockedByCommitState) this.blockedByCommitState = blockedByCommitState;
  }
}

function getDefaultLocks() {
  try { return globalThis.navigator?.locks ?? null; } catch { return null; }
}

/** FIFO command coordinator plus one stable same-origin Web Lock. */
export function createWriteCoordinator({ locksProvider = getDefaultLocks(), lockName = "my-track-passport:visit-records:write", maxRecentOperationIds = 256 } = {}) {
  if (typeof lockName !== "string" || !lockName.trim()) throw new TypeError("A stable Web Lock name is required.");
  if (!Number.isInteger(maxRecentOperationIds) || maxRecentOperationIds < 1) throw new TypeError("maxRecentOperationIds must be a positive integer.");
  let tail = Promise.resolve();
  let paused = null;
  let sequence = 0;
  let pendingCount = 0;
  const operationIds = new Map();

  const status = () => Object.freeze({
    queued: pendingCount,
    paused: Boolean(paused),
    pauseReason: paused?.reason ?? null,
    blockedByCommitState: paused?.commitState ?? null,
    lockName,
    webLocksAvailable: Boolean(locksProvider && typeof locksProvider.request === "function")
  });

  function pause(reason, commitState) {
    if (!["COMMITTED", "UNKNOWN"].includes(commitState)) throw new TypeError("Only COMMITTED or UNKNOWN outcomes pause the write queue.");
    paused ??= Object.freeze({ reason: String(reason || "Explicit reconciliation is required."), commitState });
    return status();
  }

  function rejectPaused() {
    return new WriteCoordinatorError("WRITE_QUEUE_PAUSED", "The write was not run because reconciliation is required.", {
      commitState: "NOT_COMMITTED", blockedByCommitState: paused?.commitState ?? "UNKNOWN"
    });
  }

  function schedule(execute, { useLock, allowPaused = false, signal } = {}) {
    pendingCount++;
    const task = tail.then(async () => {
      if (signal?.aborted) throw new WriteCoordinatorError("COORDINATED_READ_ABORTED", "The queued coordinated read was cancelled before it started.");
      if (paused && !allowPaused) throw rejectPaused();
      if (useLock && (!locksProvider || typeof locksProvider.request !== "function")) {
        throw new WriteCoordinatorError("WEB_LOCKS_UNAVAILABLE", "Web Locks are unavailable; this mutation was not started.");
      }
      if (!useLock && (!locksProvider || typeof locksProvider.request !== "function")) return execute(null);
      let entered = false;
      try {
        return await locksProvider.request(lockName, { mode: "exclusive", ...(signal ? { signal } : {}) }, async lock => {
          if (!lock) throw new WriteCoordinatorError("LOCK_NOT_ACQUIRED", "The exclusive Visit Records lock was not granted.");
          entered = true;
          const lease = Object.freeze({ lockName, acquired: true });
          validWriteLeases.set(lease, true);
          try { return await execute(lease); }
          finally { validWriteLeases.set(lease, false); }
        });
      } catch (cause) {
        if (cause instanceof WriteCoordinatorError) throw cause;
        if (!entered) throw new WriteCoordinatorError("LOCK_ACQUISITION_FAILED", "The exclusive Visit Records lock could not be acquired.", { cause });
        throw cause;
      }
    });
    tail = task.then(() => undefined, () => undefined);
    return task.finally(() => { pendingCount--; });
  }

  function pruneOperationIds() {
    while (operationIds.size > maxRecentOperationIds) {
      const first = operationIds.entries().next().value;
      if (!first) break;
      if (first[1].pending) {
        const later = [...operationIds.entries()].find(([, entry]) => !entry.pending);
        if (!later) break;
        operationIds.delete(later[0]);
      } else operationIds.delete(first[0]);
    }
  }

  function makeRoomForOperationId() {
    while (operationIds.size >= maxRecentOperationIds) {
      const completed = [...operationIds.entries()].find(([, entry]) => !entry.pending);
      if (!completed) return false;
      operationIds.delete(completed[0]);
    }
    return true;
  }

  function submitWrite({ operationId, fingerprint, execute } = {}) {
    if (typeof execute !== "function") return Promise.reject(new TypeError("A write executor is required."));
    if (typeof fingerprint !== "string" || !fingerprint) return Promise.reject(new TypeError("A deterministic command fingerprint is required."));
    if (operationId !== undefined && (typeof operationId !== "string" || !operationId.trim() || operationId.length > 160)) return Promise.reject(new WriteCoordinatorError("INVALID_OPERATION_ID", "operationId must be a non-empty string of at most 160 characters."));
    const token = operationId ?? `internal-${++sequence}`;
    if (operationId !== undefined && operationIds.has(token)) {
      const existing = operationIds.get(token);
      if (existing.fingerprint !== fingerprint) return Promise.reject(new WriteCoordinatorError("OPERATION_ID_REUSED", "This operationId was already used for a different command."));
      operationIds.delete(token); operationIds.set(token, existing);
      return existing.promise;
    }
    if (operationId !== undefined && !makeRoomForOperationId()) return Promise.reject(new WriteCoordinatorError("OPERATION_ID_CAPACITY", "Too many distinct operation IDs are pending; no operation was queued."));
    const entry = { fingerprint, pending: true, promise: null };
    const promise = schedule(lease => {
      if (!lease) throw new WriteCoordinatorError("WEB_LOCKS_UNAVAILABLE", "Web Locks are unavailable; this mutation was not started.");
      return execute(lease);
    }, { useLock: true });
    entry.promise = promise;
    if (operationId !== undefined) {
      operationIds.set(token, entry);
      promise.then(() => { entry.pending = false; pruneOperationIds(); }, () => { entry.pending = false; pruneOperationIds(); });
    }
    return promise;
  }

  function submitRefresh(execute, { signal } = {}) {
    if (typeof execute !== "function") return Promise.reject(new TypeError("A refresh executor is required."));
    // When available, a refresh takes the same cross-tab lock as writers. It
    // remains a read when Web Locks are unavailable, preserving read access.
    return schedule(execute, { useLock: Boolean(locksProvider && typeof locksProvider.request === "function"), signal });
  }

  function reconcile(execute) {
    if (typeof execute !== "function") return Promise.reject(new TypeError("A reconciliation executor is required."));
    return schedule(async lease => {
      let completed = false;
      const complete = () => { completed = true; };
      const result = await execute({ lease, complete });
      if (!completed) throw new WriteCoordinatorError("RECONCILIATION_NOT_CONFIRMED", "Reconciliation did not explicitly confirm a validated Cache reload.", { commitState: "UNKNOWN" });
      paused = null;
      return result;
    }, { useLock: Boolean(locksProvider && typeof locksProvider.request === "function"), allowPaused: true });
  }

  return Object.freeze({
    submitWrite,
    submitRefresh,
    reconcile,
    pause,
    getStatus: status,
    getLockName: () => lockName
  });
}
