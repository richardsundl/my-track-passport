export class SecureRandomUnavailableError extends Error {
  constructor(cause) {
    super("A secure random source is required to create a UUID v4.", cause === undefined ? undefined : { cause });
    this.name = "SecureRandomUnavailableError";
    this.code = "SECURE_RANDOM_UNAVAILABLE";
    if (cause !== undefined && this.cause === undefined) this.cause = cause;
  }
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function createUuidV4(cryptoProvider = globalThis.crypto) {
  if (cryptoProvider && typeof cryptoProvider.randomUUID === "function") {
    try {
      const value = cryptoProvider.randomUUID();
      if (typeof value === "string" && UUID_V4.test(value)) return value.toLowerCase();
    } catch (_) { /* Use the approved secure byte API if available. */ }
  }
  if (cryptoProvider && typeof cryptoProvider.getRandomValues === "function") {
    try {
      const bytes = cryptoProvider.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = [...bytes].map(value => value.toString(16).padStart(2, "0"));
      return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
    } catch (cause) { throw new SecureRandomUnavailableError(cause); }
  }
  throw new SecureRandomUnavailableError();
}

