const recoveryCapabilities = new WeakSet();
export function createRecoveryWriteCapability() {
  const value = Object.freeze({});
  recoveryCapabilities.add(value);
  return value;
}
export function isRecoveryWriteCapability(value) { return Boolean(value && recoveryCapabilities.has(value)); }
