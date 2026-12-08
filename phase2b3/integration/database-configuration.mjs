import { DATABASE_NAME as MANAGED_DATABASE_NAME, DATABASE_VERSION as MANAGED_SCHEMA_VERSION } from "../modules/indexeddb-v2-connector.mjs";

export const PRODUCTION_DATABASE_CONFIG = Object.freeze({
  mode: "PRODUCTION",
  databaseName: MANAGED_DATABASE_NAME,
  schemaVersion: MANAGED_SCHEMA_VERSION
});

const ISOLATED_TEST_DATABASE_PATTERN = /^MyTrackPassport-2B6A-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const exactKeys = ["databaseName", "mode", "schemaVersion"];

export function assertDatabaseConfiguration(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).sort().join("|") !== exactKeys.join("|")) {
    throw new TypeError("An explicit, exact managed database configuration is required.");
  }
  if (value.schemaVersion !== MANAGED_SCHEMA_VERSION) {
    throw new TypeError("The managed database schema version is not supported.");
  }
  if (value.mode === "PRODUCTION" && value.databaseName === MANAGED_DATABASE_NAME) {
    return value.databaseName;
  }
  if (value.mode === "ISOLATED_TEST" && typeof value.databaseName === "string"
    && ISOLATED_TEST_DATABASE_PATTERN.test(value.databaseName)
    && value.databaseName !== MANAGED_DATABASE_NAME) {
    return value.databaseName;
  }
  throw new TypeError("The database identity is not authorized for this runtime mode.");
}
