import { hasSameTrainingTime } from "./visit-domain.mjs";
import { cloneSupportedValue, recordRevision } from "../storage/records/value-snapshot.mjs";

function deepFreeze(value) { if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.freeze(value); for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]); } return value; }
export function captureEditBase(record, expectedRevision) {
  if (!record || typeof record.id !== "string" || typeof expectedRevision !== "string" || recordRevision(record) !== expectedRevision) throw new TypeError("A matching immutable edit base and revision are required.");
  const snapshot = deepFreeze(cloneSupportedValue(record, { allowBlob: false }));
  return Object.freeze({ id: snapshot.id, expectedRevision, snapshot });
}
export function createEventIdentityMap() {
  const originals = new WeakMap();
  return Object.freeze({
    bind(row, originalEvent) { if (!row || !originalEvent || typeof row !== "object") throw new TypeError("An event row and source event are required."); originals.set(row, deepFreeze(cloneSupportedValue(originalEvent, { allowBlob: false }))); },
    merge(rows, editedEvents) {
      if (!Array.isArray(rows) || !Array.isArray(editedEvents) || rows.length !== editedEvents.length) throw new TypeError("Event rows and edited values must have matching arrays.");
      return editedEvents.map((edited, index) => { const original = originals.get(rows[index]); return original ? { ...cloneSupportedValue(original, { allowBlob: false }), ...cloneSupportedValue(edited, { allowBlob: false }) } : cloneSupportedValue(edited, { allowBlob: false }); });
    }
  });
}
const modeFields = ["distanceMetres","startTime","durationMinutes","durationSeconds","eventName","events","warmupOnTrack","warmupDistanceMetres","warmupDurationMinutes","warmupDurationSeconds"];
export function mergeEditedRecord(editBase, formRecord, { previousMode, nextMode, roles, updatedAt } = {}) {
  if (!editBase?.snapshot || !formRecord || editBase.id !== editBase.snapshot.id) throw new TypeError("A captured edit base and form record are required.");
  const base = cloneSupportedValue(editBase.snapshot, { allowBlob: false });
  const output = { ...base };
  if (previousMode !== nextMode) for (const key of modeFields) delete output[key];
  else if (previousMode === "training" && !roles.includes("participant")) delete output.distanceMetres;
  else if (previousMode === "competition" && !roles.includes("athlete")) for (const key of ["events","warmupOnTrack","warmupDistanceMetres","warmupDurationMinutes","warmupDurationSeconds"]) delete output[key];
  Object.assign(output, cloneSupportedValue(formRecord, { allowBlob: false }));
  if (previousMode === "competition" && nextMode === "competition") delete output.warmupDurationMinutes;
  if (previousMode === "training" && nextMode === "training") {
    if (hasSameTrainingTime(base, formRecord)) {
      for (const key of ["startTime", "durationSeconds", "durationMinutes"]) {
        if (Object.hasOwn(base, key)) output[key] = base[key];
        else delete output[key];
      }
    } else {
      delete output.durationMinutes;
    }
  }
  delete output.type;
  output.id = editBase.id;
  output.createdAt = editBase.snapshot.createdAt ?? output.createdAt;
  output.updatedAt = updatedAt;
  return output;
}
