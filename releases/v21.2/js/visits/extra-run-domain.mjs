import { createUuidV4 } from "../shared/uuid-v4.mjs";
import { distanceInputMetres } from "./visit-domain.mjs";
import { recordRevision } from "../storage/records/value-snapshot.mjs";
import { createTrainingTime } from "./training-time.mjs";
import { getVisitMode, getVisitRoles, validateLegacyWarmup, withoutLegacyWarmup } from "./visit-domain.mjs";

const timeFields = ["startTime", "durationSeconds", "timeZone", "startTimeUtc"];
const childFields = new Set(["extraId", "distanceMetres", ...timeFields]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const has = (record, key) => record != null && Object.hasOwn(record, key);
export const hasExtraRunsProperty = visit => has(visit, "extraRuns");
const athlete = visit => getVisitMode(visit) === "competition" && getVisitRoles(visit).includes("athlete");
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };

export function extraRunDistanceMetres(km) {
  const metres = distanceInputMetres(km);
  if (!Number.isSafeInteger(metres) || metres <= 0) {
    fail("INVALID_EXTRA_DISTANCE", "Enter positive km using a decimal point and whole metres (maximum 9007199254740.991 km).");
  }
  return metres;
}

// An exact total remains usable even when the eventual Number display boundary is exceeded.
export function sumExtraRunDistance(visits) {
  let metres = 0n;
  for (const visit of visits) {
    for (const run of visit.extraRuns ?? []) {
      if (!Number.isSafeInteger(run.distanceMetres) || run.distanceMetres <= 0) {
        fail("INVALID_EXTRA_DISTANCE", "Extra Run distance must be a positive safe integer number of metres.");
      }
      metres += BigInt(run.distanceMetres);
    }
  }
  return metres;
}

export function validateExtraRunStructure(records) {
  const ids = new Set();
  for (const visit of records) {
    if (has(visit, "extraRunSources")) fail("INVALID_EXTRA_SOURCE", "Extra Run sources cannot be persisted.");
    if (!hasExtraRunsProperty(visit)) continue;
    if (!athlete(visit) || !Array.isArray(visit.extraRuns) || !visit.extraRuns.length) {
      fail("INVALID_EXTRA_COLLECTION", `Visit ${visit.id} requires a non-empty Extra Run array and the Athlete role.`);
    }
    for (const run of visit.extraRuns) {
      if (!run || ![Object.prototype, null].includes(Object.getPrototypeOf(run)) ||
          Reflect.ownKeys(run).some(key => !childFields.has(key)) ||
          !has(run, "extraId") || typeof run.extraId !== "string" || run.extraId.length !== 36 || !uuid.test(run.extraId)) {
        fail("INVALID_EXTRA_RUN", `Visit ${visit.id} contains an invalid Extra Run object or ID.`);
      }
      if (ids.has(run.extraId)) fail("DUPLICATE_EXTRA_ID", `Extra Run ID ${run.extraId} is repeated.`);
      ids.add(run.extraId);
      if (!has(run, "distanceMetres") || !Number.isSafeInteger(run.distanceMetres) || run.distanceMetres <= 0) {
        fail("INVALID_EXTRA_DISTANCE", `Extra Run ${run.extraId} requires positive safe integer metres.`);
      }
      const count = timeFields.filter(key => has(run, key)).length;
      if (count && (count !== timeFields.length || typeof run.startTime !== "string" ||
          !/^\d{2}:\d{2}:\d{2}$/.test(run.startTime) || typeof run.timeZone !== "string" || !run.timeZone ||
          typeof run.startTimeUtc !== "string" || !/T\d{2}:\d{2}:\d{2}\.000Z$/.test(run.startTimeUtc) ||
          !Number.isInteger(run.durationSeconds) || run.durationSeconds < 1 || run.durationSeconds > 359999)) {
        fail("INVALID_EXTRA_TIME", `Extra Run ${run.extraId} requires a complete canonical time snapshot.`);
      }
    }
  }
}

export function createExtraRunDomain({ trainingTime = createTrainingTime(), getTrack = () => null, makeId = createUuidV4 } = {}) {
  function validateTime(visit, run) {
    if (!has(run, "startTime")) return;
    const { startTime, durationSeconds, timeZone, startTimeUtc } = run;
    trainingTime.validateSnapshot({ visitMode: "training", date: visit.date, startTime, durationSeconds, timeZone, startTimeUtc });
  }

  function validateRecords(records) {
    for (const record of records) validateLegacyWarmup(record);
    validateExtraRunStructure(records);
    for (const visit of records) for (const run of visit.extraRuns ?? []) validateTime(visit, run);
  }

  function readInterval(visit, run) {
    if (!timeFields.some(key => has(run, key))) return { status: "skipped", reason: "untimed" };
    try {
      validateExtraRunStructure([{ ...visit, extraRuns: [run] }]);
      validateTime(visit, run);
    } catch (error) {
      return { status: "unresolved", reason: error.code };
    }
    return { status: "ok", utc: run.startTimeUtc, timeZone: run.timeZone, milliseconds: run.durationSeconds * 1000 };
  }

  function prepareTime(visit, startTime, durationSeconds, occurrence) {
    return trainingTime.prepareTime({ date: visit.date, time: startTime, durationSeconds, occurrence,
      timeZone: getTrack(visit.trackId)?.timeZone });
  }

  function prepareChanges(record, previous, current = previous ? [previous] : []) {
    if (previous) validateLegacyWarmup(previous);
    validateLegacyWarmup(record);
    const { extraRunSources, ...visit } = record;
    const oldRuns = previous?.extraRuns ?? [];
    if (Array.isArray(visit.extraRuns) && !visit.extraRuns.length) delete visit.extraRuns;
    validateExtraRunStructure([visit]);
    const runs = visit.extraRuns ?? [];
    const unchanged = previous && visit.date === previous.date && visit.trackId === previous.trackId &&
      oldRuns.length === runs.length && runs.every((run, i) =>
        Object.keys(run).length === Object.keys(oldRuns[i]).length &&
        Object.keys(run).every(key => Object.is(oldRuns[i][key], run[key])));
    if (has(record, "extraRunSources") || (runs.length && !unchanged)) {
      const { revision, rows } = extraRunSources ?? {};
      if (revision !== (previous ? recordRevision(previous) : null) || !Array.isArray(rows) ||
          rows.length !== runs.length) fail("INVALID_EXTRA_SOURCE", "Extra Run sources must match the current Visit revision.");
      const reserved = new Set(current.flatMap(item => (item.extraRuns ?? []).map(run => run.extraId)));
      const used = new Set();
      for (const [index, run] of runs.entries()) {
        const source = rows[index];
        const original = Number.isSafeInteger(source?.index) && source.index >= 0 ? oldRuns[source.index] : undefined;
        if (original) {
          if (original.extraId !== source.extraId || original.extraId !== run.extraId || used.has(source.index)) {
            fail("INVALID_EXTRA_SOURCE", "Extra Run source is repeated or does not match the current child.");
          }
          used.add(source.index);
        } else if (source?.index !== null || has(source, "extraId") || reserved.has(run.extraId)) {
          fail("INVALID_EXTRA_SOURCE", "A new Extra Run requires a fresh ID and a new-row source.");
        }
        if (!has(run, "startTime")) continue;
        const sameStart = original?.startTime === run.startTime && previous.date === visit.date && previous.trackId === visit.trackId;
        if (sameStart && run.timeZone === original.timeZone && run.startTimeUtc === original.startTimeUtc) continue;
        if (sameStart && !has(source, "occurrence")) fail("INVALID_EXTRA_TIME", "Changing a saved start instant requires an explicit occurrence.");
        const result = prepareTime(visit, run.startTime, run.durationSeconds, source?.occurrence);
        if (result.status !== "ok" || result.fields.timeZone !== run.timeZone || result.fields.startTimeUtc !== run.startTimeUtc) {
          fail("INVALID_EXTRA_TIME", `Extra Run ${run.extraId} has an invalid or unresolved start (${result.status}).`);
        }
      }
    }
    const prepared = withoutLegacyWarmup(visit);
    validateRecords([prepared]);
    return prepared;
  }

  return Object.freeze({ validateRecords, readInterval, prepareTime, prepareChanges, makeId });
}
