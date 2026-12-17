import { createUuidV4 } from "../shared/uuid-v4.mjs";
import { cloneSupportedValue, recordRevision } from "../storage/records/value-snapshot.mjs";

function deepFreeze(value) { if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.freeze(value); for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]); } return value; }
export function captureEditBase(record, expectedRevision) {
  if (!record || typeof record.id !== "string" || typeof expectedRevision !== "string" || recordRevision(record) !== expectedRevision) throw new TypeError("A matching immutable edit base and revision are required.");
  const snapshot = deepFreeze(cloneSupportedValue(record, { allowBlob: false }));
  return Object.freeze({ id: snapshot.id, expectedRevision, snapshot });
}
export function createEventIdentityMap() {
  const originals = new WeakMap();
  const draftIds = new WeakMap();
  return Object.freeze({
    bind(row, originalEvent, index) { if (!row || !originalEvent || typeof row !== "object") throw new TypeError("An event row and source event are required."); originals.set(row, { event: deepFreeze(cloneSupportedValue(originalEvent, { allowBlob: false })), index }); },
    writeDraft(rows, events, revision) {
      return {
        events: events.map((event, index) => {
          const row = rows[index];
          if (originals.has(row)) return event;
          if (!draftIds.has(row)) draftIds.set(row, createUuidV4());
          return { ...event, eventId: draftIds.get(row) };
        }),
        eventSources: {
          revision,
          rows: rows.map(row => {
            const original = originals.get(row);
            if (!original) return null;
            if (!original.event.eventId && !draftIds.has(row)) draftIds.set(row, createUuidV4());
            const source = { index: original.index, eventId: original.event.eventId ?? null };
            return draftIds.has(row) ? { ...source, newId: draftIds.get(row) } : source;
          })
        }
      };
    }
  });
}
const trainingTimeFields = ["startTime","durationMinutes","durationSeconds","timeZone","startTimeUtc"];
const modeFields = ["distanceMetres",...trainingTimeFields,"eventName","events","warmupOnTrack","warmupDistanceMetres","warmupDurationMinutes","warmupDurationSeconds"];
export function mergeEditedRecord(editBase, formRecord, { previousMode, nextMode, roles, updatedAt } = {}) {
  if (!editBase?.snapshot || !formRecord || editBase.id !== editBase.snapshot.id) throw new TypeError("A captured edit base and form record are required.");
  const base = cloneSupportedValue(editBase.snapshot, { allowBlob: false });
  const output = { ...base };
  delete output.extraRuns;
  if (previousMode !== nextMode) for (const key of modeFields) delete output[key];
  else if (previousMode === "training" && !roles.includes("participant")) delete output.distanceMetres;
  else if (previousMode === "competition" && !roles.includes("athlete")) for (const key of ["events","warmupOnTrack","warmupDistanceMetres","warmupDurationMinutes","warmupDurationSeconds"]) delete output[key];
  if (previousMode === "training" && nextMode === "training") {
    for (const key of trainingTimeFields) delete output[key];
  }
  Object.assign(output, cloneSupportedValue(formRecord, { allowBlob: false }));
  delete output.type;
  output.id = editBase.id;
  if (Object.hasOwn(editBase.snapshot,"createdAt")) output.createdAt = editBase.snapshot.createdAt;
  else delete output.createdAt;
  output.updatedAt = updatedAt;
  return output;
}
