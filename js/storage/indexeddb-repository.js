import {
  IndexedDBInfrastructureError,
  VISIT_RECORDS_STORE,
  describeIndexedDBError
} from "./indexeddb/legacy-schema-connector.js";

function wrapError(operation, cause, overrideCode) {
  const described = describeIndexedDBError(cause);
  const message = cause && cause.message ? cause.message : described.message;
  return new IndexedDBInfrastructureError(
    overrideCode || described.code,
    operation,
    "IndexedDB " + operation + " failed: " + message,
    cause
  );
}

function requireId(id, operation) {
  if (typeof id !== "string" || id.trim() === "") {
    throw new IndexedDBInfrastructureError("INVALID_ID", operation, "A non-empty string Visit Record id is required.");
  }
}

function requireRecord(record, operation) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new IndexedDBInfrastructureError("INVALID_RECORD", operation, "A Visit Record must be a non-array object.");
  }
  requireId(record.id, operation);
}

function runTransaction(db, mode, operation, enqueue) {
  return new Promise((resolve, reject) => {
    let transaction;
    let result;
    let requestError = null;
    let forcedError = null;
    try {
      if (!db || typeof db.transaction !== "function") {
        throw new IndexedDBInfrastructureError("CONNECTION_CLOSED", operation, "The IndexedDB connection is not available.");
      }
      transaction = db.transaction(VISIT_RECORDS_STORE, mode);
    } catch (error) {
      reject(error instanceof IndexedDBInfrastructureError ? error : wrapError(operation, error));
      return;
    }

    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => {
      if (!requestError && transaction.error) requestError = transaction.error;
    };
    transaction.onabort = () => {
      const cause = forcedError || requestError || transaction.error || new Error("Transaction aborted.");
      const forcedCode = forcedError instanceof IndexedDBInfrastructureError
        ? forcedError.code
        : undefined;
      reject(wrapError(operation, cause, forcedCode));
    };

    const setResult = value => { result = value; };
    const capture = (request, onSuccess) => {
      request.onsuccess = () => {
        try {
          onSuccess(request.result);
        } catch (error) {
          forcedError = error;
          try { transaction.abort(); } catch (_) {}
        }
      };
      request.onerror = () => {
        requestError = request.error || new Error("IndexedDB request failed.");
        // Do not cancel the event: IndexedDB's default behavior aborts the
        // transaction, which is required for atomic writes.
      };
      return request;
    };

    try {
      enqueue(transaction.objectStore(VISIT_RECORDS_STORE), transaction, setResult, capture);
    } catch (error) {
      forcedError = error;
      try { transaction.abort(); } catch (_) {
        reject(error instanceof IndexedDBInfrastructureError ? error : wrapError(operation, error));
      }
    }
  });
}

/**
 * A small promise-based Visit Record store adapter. It accepts an already-open
 * connection; opening/closing and schema validation belong to the connector.
 */
export function createIndexedDBRepository(connection) {
  if (!connection || typeof connection.transaction !== "function") {
    throw new IndexedDBInfrastructureError("CONNECTION_REQUIRED", "createRepository", "An open IndexedDB connection is required.");
  }

  return Object.freeze({
    async getAll() {
      return runTransaction(connection, "readonly", "getAll", (store, _tx, setResult, capture) => {
        capture(store.getAll(), records => setResult(records));
      });
    },

    async getById(id) {
      requireId(id, "getById");
      return runTransaction(connection, "readonly", "getById", (store, _tx, setResult, capture) => {
        capture(store.get(id), record => setResult(record === undefined ? null : record));
      });
    },

    async add(record) {
      requireRecord(record, "add");
      return runTransaction(connection, "readwrite", "add", (store, _tx, setResult, capture) => {
        capture(store.add(record), () => setResult(record.id));
      });
    },

    async update(record) {
      requireRecord(record, "update");
      return runTransaction(connection, "readwrite", "update", (store, transaction, setResult, capture) => {
        capture(store.get(record.id), existing => {
          if (existing === undefined) {
            const error = new IndexedDBInfrastructureError(
              "RECORD_NOT_FOUND",
              "update",
              "Cannot update Visit Record " + record.id + " because it does not exist."
            );
            try { transaction.abort(); } catch (_) {}
            throw error;
          }
          capture(store.put(record), () => setResult(record.id));
        });
      });
    },

    async deleteById(id) {
      requireId(id, "deleteById");
      return runTransaction(connection, "readwrite", "deleteById", (store, transaction, setResult, capture) => {
        capture(store.get(id), existing => {
          if (existing === undefined) {
            setResult(false);
            return;
          }
          capture(store.delete(id), () => setResult(true));
        });
      });
    },

    async replaceAll(records) {
      if (!Array.isArray(records)) {
        throw new IndexedDBInfrastructureError("INVALID_RECORDS", "replaceAll", "replaceAll requires an array of Visit Records.");
      }
      records.forEach(record => requireRecord(record, "replaceAll"));
      return runTransaction(connection, "readwrite", "replaceAll", (store, _tx, setResult, capture) => {
        capture(store.clear(), () => {});
        records.forEach(record => capture(store.add(record), () => {}));
        setResult(records.length);
      });
    }
  });
}

