import { recordRevision, validateSupportedValue } from "./value-snapshot.mjs";

function compareId(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

/** Exact typed content token plus a separate, order-sensitive ID sequence token. */
export function datasetRevision(records) {
  validateSupportedValue(records, { allowBlob: false, allowNegativeZero: true });
  if (!Array.isArray(records)) throw new TypeError("Dataset revision requires an array.");
  const ids = new Set();
  const content = records.map(record => {
    if (!record || typeof record !== "object" || Array.isArray(record) || typeof record.id !== "string" || !record.id.trim()) {
      throw new TypeError("Dataset revision requires records with non-empty string IDs.");
    }
    if (ids.has(record.id)) throw new TypeError("Dataset revision cannot include duplicate record IDs.");
    ids.add(record.id);
    return [record.id, recordRevision(record)];
  }).sort((left, right) => compareId(left[0], right[0]));
  const order = records.map(record => record.id);
  return JSON.stringify(["mtp-dataset-revision-v1", content, order]);
}
