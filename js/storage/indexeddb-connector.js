export const DEFAULT_DATABASE_NAME = "MyTrackPassportDB";
export const DATABASE_VERSION = 1;
export const VISIT_RECORDS_STORE = "visitRecords";

export class IndexedDBInfrastructureError extends Error {
  constructor(code, operation, message, cause) {
    super(message);
    this.name = "IndexedDBInfrastructureError";
    this.code = code;
    this.operation = operation;
    if (cause !== undefined) this.cause = cause;
  }
}

function errorName(error) {
  return error && typeof error.name === "string" ? error.name : "UnknownError";
}

function notify(callback, value) {
  if (typeof callback !== "function") return;
  try {
    callback(value);
  } catch (_) {
    // Observers must not change database lifecycle behavior.
  }
}

function schemaError(message) {
  return new IndexedDBInfrastructureError("SCHEMA_INVALID", "open", message);
}

function verifySchema(db) {
  const storeNames = Array.from(db.objectStoreNames);
  if (db.version !== DATABASE_VERSION) {
    throw schemaError("Database version " + db.version + " is not the supported schema version " + DATABASE_VERSION + ".");
  }
  if (storeNames.length !== 1 || storeNames[0] !== VISIT_RECORDS_STORE) {
    throw schemaError("Expected exactly one object store named " + VISIT_RECORDS_STORE + ".");
  }

  let transaction;
  try {
    transaction = db.transaction(VISIT_RECORDS_STORE, "readonly");
    const store = transaction.objectStore(VISIT_RECORDS_STORE);
    if (store.keyPath !== "id" || store.autoIncrement !== false) {
      throw schemaError("Object store " + VISIT_RECORDS_STORE + " must use keyPath id with autoIncrement disabled.");
    }
    const indexNames = Array.from(store.indexNames).sort();
    const expectedNames = ["date", "trackId"];
    if (indexNames.length !== expectedNames.length || indexNames.some((name, index) => name !== expectedNames[index])) {
      throw schemaError("Expected exactly the non-unique date and trackId indexes.");
    }
    for (const spec of [
      { name: "trackId", keyPath: "trackId" },
      { name: "date", keyPath: "date" }
    ]) {
      const index = store.index(spec.name);
      if (index.keyPath !== spec.keyPath || index.unique !== false || index.multiEntry !== false) {
        throw schemaError("Index " + spec.name + " does not match the required non-unique schema.");
      }
    }
  } catch (error) {
    if (error instanceof IndexedDBInfrastructureError) throw error;
    throw schemaError("Could not inspect the expected object store: " + error.message);
  } finally {
    if (transaction) {
      try { transaction.abort(); } catch (_) {}
    }
  }
}

/**
 * Creates a connector without opening a database. The database is opened only
 * by an explicit call to open(). The indexedDB factory and database name are
 * injectable so tests cannot target the formal database accidentally.
 */
export function createIndexedDBConnector(options = {}) {
  const factory = Object.prototype.hasOwnProperty.call(options, "indexedDB")
    ? options.indexedDB
    : globalThis.indexedDB;
  const databaseName = Object.prototype.hasOwnProperty.call(options, "dbName")
    ? options.dbName
    : DEFAULT_DATABASE_NAME;
  if (typeof databaseName !== "string" || databaseName.trim() === "") {
    throw new IndexedDBInfrastructureError("INVALID_DATABASE_NAME", "createConnector", "dbName must be a non-empty string.");
  }
  const onBlocked = options.onBlocked;
  const onVersionChange = options.onVersionChange;
  let connection = null;
  let activeOpen = null;

  function close() {
    if (activeOpen) {
      const operation = activeOpen;
      operation.invalidated = true;
      if (!operation.settled) {
        operation.reject(new IndexedDBInfrastructureError(
          "CONNECTION_CLOSED",
          "open",
          "The connection was closed before opening completed."
        ));
      }
      if (operation.upgradeTransaction) {
        try { operation.upgradeTransaction.abort(); } catch (_) {}
      }
    }
    if (connection) {
      const db = connection;
      connection = null;
      try { db.close(); } catch (_) {}
    }
  }

  function open() {
    if (connection) return Promise.resolve(connection);
    if (activeOpen) {
      if (!activeOpen.settled) return activeOpen.promise;
      return Promise.reject(new IndexedDBInfrastructureError(
        "IDB_OPEN_REQUEST_PENDING",
        "open",
        "The previous IndexedDB open request has settled for its caller but is still active in the browser. Wait for it to finish before retrying."
      ));
    }
    if (!factory || typeof factory.open !== "function") {
      return Promise.reject(new IndexedDBInfrastructureError(
        "IDB_UNAVAILABLE",
        "open",
        "IndexedDB is not available in this environment."
      ));
    }

    let resolvePromise;
    let rejectPromise;
    const operation = {
      request: null,
      upgradeTransaction: null,
      settled: false,
      invalidated: false,
      promise: new Promise((resolve, reject) => {
        resolvePromise = resolve;
        rejectPromise = reject;
      }),
      resolve(value) {
        if (operation.settled) return;
        operation.settled = true;
        resolvePromise(value);
      },
      reject(error) {
        if (operation.settled) return;
        operation.settled = true;
        rejectPromise(error);
      }
    };
    activeOpen = operation;

    const finishRequest = () => {
      if (activeOpen === operation) activeOpen = null;
    };

    try {
      operation.request = factory.open(databaseName, DATABASE_VERSION);
    } catch (error) {
      operation.reject(new IndexedDBInfrastructureError(
        "IDB_OPEN_FAILED",
        "open",
        "Could not start the IndexedDB open request: " + error.message,
        error
      ));
      finishRequest();
      return operation.promise;
    }

    const request = operation.request;
    request.onupgradeneeded = event => {
      const tx = request.transaction;
      operation.upgradeTransaction = tx;
      if (operation.invalidated || operation.settled || activeOpen !== operation) {
        try { tx.abort(); } catch (_) {}
        return;
      }
      try {
        if (event.oldVersion === 0 && event.newVersion === DATABASE_VERSION) {
          const store = request.result.createObjectStore(VISIT_RECORDS_STORE, { keyPath: "id", autoIncrement: false });
          store.createIndex("trackId", "trackId", { unique: false });
          store.createIndex("date", "date", { unique: false });
        } else {
          throw schemaError("Refusing to modify an existing database schema during infrastructure initialization.");
        }
      } catch (error) {
        try { tx.abort(); } catch (_) {}
        operation.reject(error instanceof IndexedDBInfrastructureError
          ? error
          : new IndexedDBInfrastructureError("SCHEMA_INIT_FAILED", "initializeSchema", "Could not initialize the database schema: " + error.message, error));
      }
    };

    request.onblocked = event => {
      if (operation.settled) return;
      operation.invalidated = true;
      const error = new IndexedDBInfrastructureError(
        "IDB_OPEN_BLOCKED",
        "open",
        "Opening database " + databaseName + " is blocked by another open connection. The underlying request remains active until the browser finishes it."
      );
      operation.reject(error);
      notify(onBlocked, { databaseName, event, error });
    };

    request.onerror = () => {
      operation.upgradeTransaction = null;
      const cause = request.error;
      const code = cause && cause.name === "VersionError" ? "IDB_VERSION_UNSUPPORTED" : "IDB_OPEN_FAILED";
      operation.reject(new IndexedDBInfrastructureError(
        code,
        "open",
        "Could not open database " + databaseName + (cause ? ": " + cause.message : "."),
        cause
      ));
      finishRequest();
    };

    request.onsuccess = () => {
      operation.upgradeTransaction = null;
      const db = request.result;
      if (operation.invalidated || operation.settled || activeOpen !== operation) {
        try { db.close(); } catch (_) {}
        if (!operation.settled) {
          operation.reject(new IndexedDBInfrastructureError("CONNECTION_CLOSED", "open", "The connection was closed before opening completed."));
        }
        finishRequest();
        return;
      }
      try {
        verifySchema(db);
      } catch (error) {
        try { db.close(); } catch (_) {}
        operation.reject(error);
        finishRequest();
        return;
      }

      connection = db;
      db.onversionchange = event => {
        if (connection === db) connection = null;
        try { db.close(); } catch (_) {}
        notify(onVersionChange, { databaseName, oldVersion: event.oldVersion, newVersion: event.newVersion });
      };
      db.onclose = () => {
        if (connection === db) connection = null;
      };
      operation.resolve(db);
      finishRequest();
    };

    return operation.promise;
  }

  return Object.freeze({
    databaseName,
    version: DATABASE_VERSION,
    open,
    close,
    isOpen: () => Boolean(connection)
  });
}

export function describeIndexedDBError(error) {
  if (error instanceof IndexedDBInfrastructureError) return error;
  const name = errorName(error);
  const code = name === "QuotaExceededError" ? "QUOTA_EXCEEDED"
    : name === "ConstraintError" ? "DUPLICATE_KEY"
    : name === "DataCloneError" ? "DATA_CLONE_FAILED"
    : name === "NotFoundError" ? "NOT_FOUND"
    : name === "DataError" ? "INVALID_KEY"
    : name === "AbortError" ? "TRANSACTION_ABORTED"
    : "IDB_OPERATION_FAILED";
  return new IndexedDBInfrastructureError(code, "unknown", error && error.message ? error.message : "IndexedDB operation failed.", error);
}

