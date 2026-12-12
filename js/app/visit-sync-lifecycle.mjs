import { createCrossTabCacheSync } from "../storage/sync/cross-tab-cache-sync.mjs";

/** Idempotent page-lifecycle owner for cross-tab subscriptions. */
export function createD5SyncLifecycle({ service, uiApi, onRefresh, onError, eventTarget = globalThis, channelFactory } = {}) {
  if (!service || !uiApi) throw new TypeError("The managed Service and UI API are required.");
  let sync = null;

  function start() {
    if (sync) return false;
    uiApi.reconnect?.();
    try {
      sync = createCrossTabCacheSync({ service, onRefresh, onError, eventTarget, channelFactory });
      return true;
    } catch (error) {
      uiApi.dispose?.();
      throw error;
    }
  }

  function stop() {
    if (!sync) {
      uiApi.dispose?.();
      return false;
    }
    const current = sync;
    sync = null;
    try { current.dispose(); }
    finally { uiApi.dispose?.(); }
    return true;
  }

  async function resume() {
    start();
    // A BFCache-restored Cache is only a prior snapshot; reread the actual
    // storage source. Service pauses remain intact because refresh rejects them.
    return sync.refreshNow();
  }

  return Object.freeze({
    start,
    stop,
    resume,
    getStatus: () => Object.freeze({ active: sync !== null, sync: sync?.getStatus() ?? null })
  });
}
