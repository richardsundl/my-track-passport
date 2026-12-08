const trustedSnapshots = new WeakSet();
const BlobConstructor = globalThis.Blob;
const nativeBlobOwnKeys = new Set(typeof BlobConstructor === "function" ? Reflect.ownKeys(new BlobConstructor()) : []);

function ownKeys(value) { return Reflect.ownKeys(value); }
function fail(message) { throw new TypeError(message); }

function descriptorValue(object, key, path) {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.get || descriptor.set) {
    fail(`${path} must be an own data property.`);
  }
  if (!descriptor.enumerable) fail(`${path} must be enumerable.`);
  return descriptor.value;
}

/** Validate the complete supported value graph without invoking user accessors. */
export function validateSupportedValue(value, { allowBlob = true, allowNegativeZero = false } = {}) {
  const active = new WeakSet();
  const visit = (item, path) => {
    if (item === null || typeof item === "string" || typeof item === "boolean") return;
    if (typeof item === "number") {
      if (!Number.isFinite(item)) fail(`${path} must be a finite number.`);
      if (Object.is(item, -0) && !allowNegativeZero) fail(`${path} cannot be negative zero.`);
      return;
    }
    if (typeof item !== "object") fail(`${path} has an unsupported type.`);
    if (active.has(item)) fail(`${path} contains a circular reference.`);
    active.add(item);
    try {
      if (typeof BlobConstructor === "function" && item instanceof BlobConstructor) {
        if (!allowBlob) fail(`${path} contains a Blob that cannot be stored as JSON.`);
        if (Object.getPrototypeOf(item) !== BlobConstructor.prototype) fail(`${path} contains an unsupported Blob subclass.`);
        const blobKeys = ownKeys(item);
        const stringKey = blobKeys.find(key => typeof key !== "symbol");
        const unexpectedSymbol = blobKeys.find(key => typeof key === "symbol" && !nativeBlobOwnKeys.has(key));
        if (stringKey !== undefined || unexpectedSymbol !== undefined) fail(`${path} Blob wrappers cannot have custom properties.`);
        return;
      }
      if (Array.isArray(item)) {
        if (Object.getPrototypeOf(item) !== Array.prototype) fail(`${path} has an unsupported array prototype.`);
        const keys = ownKeys(item);
        if (keys.some(key => typeof key === "symbol")) fail(`${path} cannot have symbol properties.`);
        const lengthDescriptor = Object.getOwnPropertyDescriptor(item, "length");
        if (!lengthDescriptor || !Object.hasOwn(lengthDescriptor, "value") || !Number.isSafeInteger(lengthDescriptor.value) || lengthDescriptor.value < 0) fail(`${path} has an invalid length.`);
        const length = lengthDescriptor.value;
        if (keys.length !== length + 1 || !keys.includes("length")) fail(`${path} must be a dense array without extra properties.`);
        for (let index = 0; index < length; index++) {
          const key = String(index);
          if (!Object.hasOwn(item, key)) fail(`${path} cannot be sparse.`);
          const descriptor = Object.getOwnPropertyDescriptor(item, key);
          const element = descriptorValue(item, key, `${path}[${index}]`);
          if (descriptor.writable !== descriptor.configurable) fail(`${path}[${index}] has an unsupported property descriptor.`);
          visit(element, `${path}[${index}]`);
        }
        return;
      }
      const proto = Object.getPrototypeOf(item);
      if (proto !== Object.prototype && proto !== null) fail(`${path} has an unsupported object prototype.`);
      for (const key of ownKeys(item)) {
        if (typeof key === "symbol") fail(`${path} cannot have symbol properties.`);
        visit(descriptorValue(item, key, `${path}.${key}`), `${path}.${key}`);
      }
    } finally { active.delete(item); }
  };
  visit(value, "value");
  return true;
}

function cloneValidated(value) {
  if (value === null || typeof value !== "object") return value;
  if (typeof BlobConstructor === "function" && value instanceof BlobConstructor) return Object.freeze(new BlobConstructor([value], { type: value.type }));
  if (Array.isArray(value)) {
    const result = [];
    for (let i = 0; i < value.length; i++) result.push(cloneValidated(Object.getOwnPropertyDescriptor(value, String(i)).value));
    return result;
  }
  const result = Object.create(Object.getPrototypeOf(value));
  for (const key of Object.keys(value)) Object.defineProperty(result, key, { value: cloneValidated(Object.getOwnPropertyDescriptor(value, key).value), enumerable: true, writable: true, configurable: true });
  return result;
}

function freezeOwned(value) {
  if (value && typeof value === "object") {
    if (typeof BlobConstructor === "function" && value instanceof BlobConstructor) return Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) freezeOwned(Object.getOwnPropertyDescriptor(value, key).value);
    Object.freeze(value);
  }
  return value;
}

export function cloneSupportedValue(value, options = {}) {
  validateSupportedValue(value, options);
  return cloneValidated(value);
}

function equalValidated(a, b) {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (typeof BlobConstructor === "function" && (a instanceof BlobConstructor || b instanceof BlobConstructor)) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ak = Object.keys(a).sort(); const bk = Object.keys(b).sort();
  if (ak.length !== bk.length || ak.some((key, i) => key !== bk[i])) return false;
  return ak.every(key => equalValidated(Object.getOwnPropertyDescriptor(a, key).value, Object.getOwnPropertyDescriptor(b, key).value));
}

export function areSupportedValuesEqual(a, b, options = {}) {
  validateSupportedValue(a, options); validateSupportedValue(b, options);
  return equalValidated(a, b);
}

export function sameValue(a, b) {
  try { return areSupportedValuesEqual(a, b, { allowBlob: true, allowNegativeZero: true }); }
  catch { return false; }
}

export function createImmutableSnapshot(records, { reuseFrom = null } = {}) {
  validateSupportedValue(records, { allowBlob: true });
  if (!Array.isArray(records)) fail("Visit Records snapshot must be an array.");
  const reusable = Array.isArray(reuseFrom) && trustedSnapshots.has(reuseFrom) ? reuseFrom : null;
  const priorById = new Map();
  if (reusable) for (const previous of reusable) if (previous && typeof previous.id === "string") priorById.set(previous.id, previous);
  const snapshot = records.map((record, index) => {
    const id = Object.getOwnPropertyDescriptor(record, "id")?.value;
    const previous = typeof id === "string" ? priorById.get(id) : null;
    if (previous && sameValue(previous, record)) return previous;
    return freezeOwned(cloneValidated(record));
  });
  Object.freeze(snapshot);
  trustedSnapshots.add(snapshot);
  return snapshot;
}

export function serializeJsonRecords(records) {
  validateSupportedValue(records, { allowBlob: false });
  if (!Array.isArray(records)) fail("Visit Records must be an array.");
  const serialized = JSON.stringify(records);
  if (JSON.parse(serialized).length !== records.length) fail("Visit Records could not be serialized losslessly.");
  return serialized;
}

export function recordRevision(record) {
  validateSupportedValue(record, { allowBlob: true, allowNegativeZero: true });
  const containsBlob = value => {
    if (!value || typeof value !== "object") return false;
    if (typeof BlobConstructor === "function" && value instanceof BlobConstructor) return true;
    return Reflect.ownKeys(value).some(key => typeof key !== "symbol" && containsBlob(Object.getOwnPropertyDescriptor(value, key).value));
  };
  if (containsBlob(record)) throw new TypeError("Synchronous record revisions cannot verify Blob content; asynchronous Blob-content versioning is deferred.");
  const encode = value => {
    if (value === null) return ["null"];
    if (typeof value === "number") return ["number", Object.is(value, -0) ? "-0" : String(value)];
    if (typeof value !== "object") return [typeof value, value];
    if (Array.isArray(value)) return ["array", value.map(encode)];
    return ["object", Object.keys(value).sort().map(key => [key, encode(Object.getOwnPropertyDescriptor(value, key).value)])];
  };
  return JSON.stringify(encode(record));
}
