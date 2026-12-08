const capabilities = new WeakSet();

/** Internal migration-only capability; ordinary business parameters cannot forge it. */
export function createMigrationWriteCapability() {
  const value = Object.freeze({});
  capabilities.add(value);
  return value;
}

export function isMigrationWriteCapability(value) { return Boolean(value && capabilities.has(value)); }
