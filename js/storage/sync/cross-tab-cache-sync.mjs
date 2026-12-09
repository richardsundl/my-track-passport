const KEY = "visitRecords";
const MESSAGE = "mtp-visit-records-invalidated";

let fallbackContextSequence = 0;

export function createNotificationIdGenerator({ crypto = globalThis.crypto, now = Date.now, random = Math.random, performanceNow = () => globalThis.performance?.now?.() ?? 0, timeOrigin = () => globalThis.performance?.timeOrigin ?? now() } = {}) {
  let counter = 0;
  const contextSeed = (() => {
    try { const bytes = new Uint8Array(12); if (crypto?.getRandomValues) { crypto.getRandomValues(bytes); return [...bytes].map(value => value.toString(16).padStart(2, "0")).join(""); } } catch { /* use a non-cryptographic notification-only token */ }
    fallbackContextSequence++;
    return `fallback-${Number(timeOrigin()).toString(36)}-${now().toString(36)}-${Number(performanceNow()).toString(36)}-${Number(random()).toString(36)}-${fallbackContextSequence.toString(36)}`;
  })();
  return () => {
    counter++;
    try { const bytes = new Uint8Array(12); if (crypto?.getRandomValues) { crypto.getRandomValues(bytes); return `secure-${[...bytes].map(value => value.toString(16).padStart(2, "0")).join("")}`; } } catch { /* fallback below */ }
    return `${contextSeed}-${Number(timeOrigin()).toString(36)}-${now().toString(36)}-${Number(performanceNow()).toString(36)}-${Number(random()).toString(36)}-${counter.toString(36)}`;
  };
}

const createId = createNotificationIdGenerator();

/** Notifications carry invalidation metadata only; the Service rereads and validates storage. */
export function createCrossTabCacheSync({ service, eventTarget = globalThis, channelFactory = name => new BroadcastChannel(name), onError = () => {}, onRefresh = () => {}, maxSeen = 256, notificationId = createId } = {}) {
  if (!service || typeof service.invalidate !== "function" || typeof service.refreshFromStorage !== "function" || typeof service.subscribe !== "function") throw new TypeError("A coordinated Visit Record Service is required.");
  if (!Number.isInteger(maxSeen) || maxSeen < 1) throw new TypeError("maxSeen must be a positive integer.");
  if (typeof notificationId !== "function") throw new TypeError("notificationId must be a function.");
  if (typeof onRefresh !== "function") throw new TypeError("onRefresh must be a function.");
  const createId = notificationId;
  const sourceId = createId(); const seen = new Map(); let disposed = false; let refreshPending = null;
  let invalidationVersion = 0; let completedVersion = 0;
  let channel = null; let unsubscribe = () => {};
  try { if (typeof channelFactory === "function") channel = channelFactory(MESSAGE); } catch { channel = null; }

  function remember(id) {
    if (typeof id !== "string" || !id || seen.has(id)) return false;
    seen.set(id, Date.now());
    while (seen.size > maxSeen) seen.delete(seen.keys().next().value);
    return true;
  }
  function report(error) { try { onError(error); } catch { /* observer errors are isolated */ } }
  function drainRefreshes() {
    if (disposed) return Promise.resolve(Object.freeze({ applied: false, reason: "disposed" }));
    if (refreshPending) return refreshPending;
    const run = (async () => {
      let result = Object.freeze({ applied: false, reason: "no pending invalidation" });
      while (!disposed && completedVersion < invalidationVersion) {
        const targetVersion = invalidationVersion;
        try {
          result = await service.refreshFromStorage();
          try { onRefresh(result); } catch (error) { report(error); }
        } catch (error) {
          report(error);
          completedVersion = targetVersion;
          result = Object.freeze({ applied: false, error });
          break;
        }
        completedVersion = targetVersion;
        // An invalidation that arrived during an older read supersedes it. Loop
        // and reread the actual storage value before declaring the peer current.
        if (result?.applied === false && result?.reason === "superseded") {
          invalidationVersion++;
          continue;
        }
      }
      return result;
    })();
    const tracked = run.finally(() => {
      if (refreshPending === tracked) refreshPending = null;
      if (!disposed && completedVersion < invalidationVersion) void drainRefreshes();
    });
    refreshPending = tracked;
    return tracked;
  }
  function refresh(eventId) {
    if (disposed) return refreshPending;
    // Dedupe is diagnostic only: every notice invalidates/coalesces a real storage reread.
    remember(eventId);
    service.invalidate();
    invalidationVersion++;
    return drainRefreshes();
  }
  function onStorage(event) {
    // A null key is the StorageEvent emitted by clear(). It must invalidate
    // the whole managed snapshot, not be mistaken for an unrelated key.
    if (event?.key !== KEY && event?.key !== null) return;
    const storage = (() => { try { return eventTarget.localStorage; } catch { return null; } })();
    if (event.storageArea && storage && event.storageArea !== storage) return;
    void refresh(`storage:${sourceId}:${createId()}`);
  }
  function onMessage(event) {
    const message = event?.data;
    if (!message || message.type !== MESSAGE || typeof message.eventId !== "string") return;
    void refresh(message.eventId);
  }
  try { eventTarget.addEventListener?.("storage", onStorage); } catch (error) { report(error); }
  try { channel?.addEventListener?.("message", onMessage); } catch (error) { report(error); }
  if (channel && !channel.addEventListener) channel.onmessage = onMessage;
  unsubscribe = service.subscribe(event => {
    if (!(["commit", "reconciled"].includes(event?.type)) || disposed) return;
    const eventId = `${sourceId}:${createId()}`;
    remember(eventId);
    try { channel?.postMessage({ type: MESSAGE, sourceId, eventId }); } catch (error) { report(error); }
  });

  return Object.freeze({
    refreshNow: () => refresh(`${sourceId}:manual:${createId()}`),
    getStatus: () => Object.freeze({ disposed, channelAvailable: Boolean(channel), seenNotifications: seen.size, refreshPending: Boolean(refreshPending) }),
    dispose() {
      if (disposed) return;
      disposed = true;
      try { eventTarget.removeEventListener?.("storage", onStorage); } catch (error) { report(error); }
      try { channel?.removeEventListener?.("message", onMessage); } catch { if (channel) channel.onmessage = null; }
      try { channel?.close?.(); } catch (error) { report(error); }
      try { unsubscribe(); } catch (error) { report(error); }
    }
  });
}
