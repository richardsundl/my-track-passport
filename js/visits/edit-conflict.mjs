import { recordRevision } from "../storage/records/value-snapshot.mjs";

/** Classify an external update without changing the form's captured revision or draft. */
export function getExternalEditConflict(expectedRevision, latestRecord) {
  if (latestRecord === null || latestRecord === undefined) {
    return Object.freeze({ kind: "DELETED", expectedRevision, currentRevision: null, latestRecord: null });
  }
  const currentRevision = recordRevision(latestRecord);
  if (currentRevision === expectedRevision) {
    return Object.freeze({ kind: "UNCHANGED", expectedRevision, currentRevision, latestRecord });
  }
  return Object.freeze({ kind: "STALE", expectedRevision, currentRevision, latestRecord });
}
