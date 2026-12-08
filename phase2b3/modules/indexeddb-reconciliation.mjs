import { diagnoseIndexedDBRecovery } from "./indexeddb-recovery-diagnostics.mjs";

export function createIndexedDBReconciliation({ service, storage = globalThis.localStorage, indexedDB = globalThis.indexedDB,
  databaseName, validateRecords, diagnosticOptions = {} } = {}) {
  if (!service || typeof service.reconcile !== "function") throw new TypeError("The managed Service reconcile API is required.");
  if (typeof databaseName !== "string" || !databaseName.trim()) throw new TypeError("An explicit IndexedDB database name is required.");
  if (typeof validateRecords !== "function") throw new TypeError("The domain validator is required.");
  let lastResult = null;
  async function reconcile() {
    let diagnostic = null;
    const result = await service.reconcile({
      verifySnapshot: async () => {
        diagnostic = await diagnoseIndexedDBRecovery({ storage, indexedDB, databaseName, validateRecords, service, ...diagnosticOptions });
        const trusted = diagnostic.classification.state === "INDEXEDDB_PRIMARY"
          && diagnostic.trustedBusinessSnapshot?.source === "INDEXEDDB"
          && diagnostic.indexedDB.state === "READABLE_DIAGNOSTIC";
        if (!trusted) {
          lastResult = Object.freeze({ state: "REFUSED", classification: diagnostic.classification, sideEffects: diagnostic.sideEffects });
          return { trusted: false, source: null };
        }
        return { trusted: true, source: "INDEXEDDB", datasetRevision: diagnostic.indexedDB.datasetRevision };
      }
    });
    lastResult = Object.freeze({ state: "RECONCILED", result, classification: diagnostic.classification, sideEffects: diagnostic.sideEffects });
    return lastResult;
  }
  return Object.freeze({ reconcile, getLastResult: () => lastResult });
}
