import { getVisitMode, getVisitRoles, resolveEventConfiguration, parseCompetitionResult, competitionHurdleMetres, competitionImplementGrams, validateCompetitionEvent } from "./visit-domain.mjs";
import { addUtcMilliseconds, formatUtc, parseUtc, validateTimeZone } from "../shared/time-zone.mjs";
import { createUuidV4 } from "../shared/uuid-v4.mjs";
import { areSupportedValuesEqual, recordRevision } from "../storage/records/value-snapshot.mjs";

const resultKeys = ["resultType", "resultCentiseconds", "resultDistanceMetres"];
const utcKeys = ["timeZone", "startTimeUtc"];
const featureKeys = ["eventId", ...resultKeys, ...utcKeys];
const discardedKeys = ["endTimeUtc", "finishTime", "finishDate", "durationSeconds", "occurrence", "date"];
const uuidV4 = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const clock = value => value == null || value === "" ? null : (typeof value === "string" && value.length === 5 ? value + ":00" : value);
const has = (value, keys) => keys.some(key => Object.hasOwn(value, key));
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const athlete = record => record && getVisitMode(record) === "competition" && getVisitRoles(record).includes("athlete");
export const hasEventContract = record => record && getVisitMode(record) === "competition" &&
  Array.isArray(record.events) && record.events.some(event => event && has(event, featureKeys));

export { parseCompetitionResult as parseEventResult };

export function validateEventIds(records) {
  const seen = new Set();
  for (const record of records) {
    if (getVisitMode(record) !== "competition") continue;
    for (const event of record.events ?? []) {
      if (!Object.hasOwn(event, "eventId")) fail("INVALID_EVENT_ID", "Missing persistent Event ID.");
      if (typeof event.eventId !== "string" || !uuidV4.test(event.eventId)) fail("INVALID_EVENT_ID", "An event ID must be a UUID v4.");
      const id = event.eventId.toLowerCase();
      if (seen.has(id)) fail("DUPLICATE_EVENT_ID", "Duplicate competition event ID.");
      seen.add(id);
    }
  }
  return true;
}

function sameOptionalUnit(left, right, parse) {
  if (left === right) return true;
  if ((left == null || left === "") && (right == null || right === "")) return true;
  const leftValue = parse(left);
  return leftValue != null && leftValue === parse(right);
}

export function createCompetitionEventDomain({ adapter, getTrack = () => null, makeId = createUuidV4 } = {}) {
  function resolveEventStart(date, time, timeZone, occurrence) {
    if (adapter?.status !== "ready") return { status: "adapter-unavailable" };
    const result = adapter.localToUtc(date, time, timeZone);
    if (result.status === "fold" && ["earlier", "later"].includes(occurrence)) {
      return { status: "unique", ...result.candidates[occurrence === "earlier" ? 0 : 1] };
    }
    if (occurrence != null && ["unique", "fold"].includes(result.status)) return { status: "invalid-occurrence" };
    return result;
  }

  function validateEventSnapshot(event, visit) {
    const expected = parseCompetitionResult(event);
    if (clock(event.startTime) && !has(event,utcKeys))
      fail("INVALID_EVENT_UTC_FIELDS","Timed Events require a saved UTC snapshot.");
    const standard = has(event, resultKeys);
    if (has(event, discardedKeys)) fail("EVENT_FIELD_COLLISION", "The Event contains reserved extension fields that cannot coexist with the standardized snapshot.");
    if (standard) {
      for (const key of resultKeys) {
        if (Object.hasOwn(event, key) !== Object.hasOwn(expected, key) || event[key] !== expected[key]) {
          fail("INVALID_EVENT_RESULT_FIELDS", "The standard result fields must match the original result.");
        }
      }
    }
    if (!has(event, utcKeys)) return true;
    if (!standard || typeof event.timeZone !== "string" || typeof event.startTimeUtc !== "string" ||
        typeof event.startTime !== "string" || event.startTime.length !== 8 ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/.test(event.startTimeUtc)) {
      fail("INVALID_EVENT_UTC_FIELDS", "Event UTC requires a complete result, start time, zone and UTC snapshot.");
    }
    try {
      if (formatUtc(parseUtc(event.startTimeUtc)) !== event.startTimeUtc) throw new RangeError();
    } catch { fail("INVALID_EVENT_UTC_FIELDS", "Invalid Event UTC timestamp."); }
    const zone = validateTimeZone(event.timeZone, { track: true });
    if (zone.status === "unsupported-time-zone") fail("EVENT_TIME_ZONE_UNSUPPORTED","Time zone unavailable.");
    if (zone.status !== "supported") fail("INVALID_EVENT_TIME_ZONE", "The Event time zone is unavailable or invalid.");
    if (adapter?.status !== "ready") fail("EVENT_ADAPTER_UNAVAILABLE", "Event time-zone validation is unavailable.");
    const local = adapter.utcToLocal(event.startTimeUtc, event.timeZone);
    if (local.status !== "ok" || local.date !== visit.date || local.time !== event.startTime + ".000") {
      fail("EVENT_TZ_RULE_MISMATCH", "The saved Event UTC and local time disagree.");
    }
    return true;
  }

  function readEventTime(visit, event) {
    if (!athlete(visit) || !clock(event.startTime)) return { status: "untimed" };
    if (has(event, utcKeys)) {
      try { validateEventSnapshot(event, visit); }
      catch (error) { return { status: "unresolved", reason: error.code, startTimeUtc: event.startTimeUtc }; }
      return { status: "ok", utc: event.startTimeUtc, timeZone: event.timeZone };
    }
    const timeZone = getTrack(visit.trackId)?.timeZone;
    const value = resolveEventStart(visit.date, clock(event.startTime), timeZone);
    return value.status === "unique" ? { status: "ok", utc: value.utc, timeZone }
      : { status: "unresolved", reason: value.status, ...(value.status === "fold" ? { candidates: value.candidates } : {}) };
  }

  function readEventInterval(visit, event) {
    const config = resolveEventConfiguration(event);
    if (!config || !athlete(visit) || !clock(event.startTime)) return { status: "skipped", reason: "untimed" };
    if (config.type === "field") return { status: "skipped", reason: "field" };
    try {
      const milliseconds = config.definition.fixedDurationMilliseconds ??
        parseCompetitionResult(event).resultCentiseconds * 10;
      return { ...readEventTime(visit, event), milliseconds };
    } catch (error) { return { status: "unresolved", reason: error.code ?? "invalid-finish" }; }
  }

  function getEventFinish(visit, event) {
    const activity = readEventInterval(visit, event);
    if (activity.status !== "ok") return { status: activity.status, reason: activity.reason };
    try {
      return { status: "ok", utc: addUtcMilliseconds(activity.utc, activity.milliseconds), milliseconds: activity.milliseconds };
    } catch (error) { return { status: "unresolved", reason: error.code ?? "invalid-finish" }; }
  }

  function prepareEventChanges(record, previous) {
    const { eventSources, ...visit } = record;
    if (!athlete(visit)) {
      if (Object.hasOwn(record, "eventSources")) fail("INVALID_EVENT_SOURCE", "Unexpected Event sources on this Visit.");
      if (getVisitMode(visit) === "competition" && visit.events?.length) fail("INVALID_EVENT_SOURCE", "Only Athlete Visits can write events.");
      return record;
    }
    if (!Array.isArray(visit.events) || !visit.events.length) fail("INVALID_EVENT_SOURCE", "An Athlete Visit needs at least one Event.");
    const oldEvents = athlete(previous) ? previous.events ?? [] : [];
    const shifted = previous && (previous.date !== visit.date || previous.trackId !== visit.trackId);
    if (eventSources === undefined && oldEvents.length && !shifted && areSupportedValuesEqual(visit.events, oldEvents)) {
      for (const event of visit.events) validateEventSnapshot(event, visit);
      return visit;
    }
    const rows = eventSources?.rows ?? (!oldEvents.length && eventSources === undefined ? visit.events.map(() => null) : null);
    if (!Array.isArray(rows) || rows.length !== visit.events.length ||
        (eventSources !== undefined && eventSources.revision !== (previous ? recordRevision(previous) : null))) {
      fail("INVALID_EVENT_SOURCE", "Event sources must match the current Visit revision.");
    }
    const indexes = new Set();
    const oldIds = new Set(oldEvents.map(event => event.eventId?.toLowerCase()).filter(Boolean));
    const events = visit.events.map((input, index) => {
      if (!input || typeof input !== "object" || Array.isArray(input)) fail("INVALID_EVENT_SOURCE", "Event rows must be objects.");
      const source = rows[index];
      // A direct identified snapshot is not a local-time form draft.
      if (Object.hasOwn(input,"eventId") && (eventSources === undefined || source !== null || has(input,resultKeys)))
        validateEventSnapshot(input,visit);
      if (Object.hasOwn(input,"eventId") && (typeof input.eventId !== "string" || !uuidV4.test(input.eventId)))
        fail("INVALID_EVENT_ID","Invalid supplied Event ID.");
      if (has(input,resultKeys)) {
        const result = parseCompetitionResult(input);
        for (const key of resultKeys) {
          if (Object.hasOwn(input,key) !== Object.hasOwn(result,key) || result[key] !== input[key])
            fail("INVALID_EVENT_RESULT_FIELDS","Mismatched supplied result.");
        }
      }
      if (has(input,utcKeys) && (!clock(input.startTime) || utcKeys.some(key=>Object.hasOwn(input,key) && typeof input[key] !== "string")))
        fail("INVALID_EVENT_UTC_FIELDS","Invalid supplied UTC fields.");
      let original;
      if (source !== null) {
        const slot = source?.index;
        original = Number.isInteger(slot) && slot >= 0 ? oldEvents[slot] : undefined;
        if (!original || indexes.has(slot) || source.eventId !== (original.eventId ?? null)) {
          fail("INVALID_EVENT_SOURCE", "Event source is missing, repeated or no longer matches.");
        }
        indexes.add(slot);
      }
      if (original?.eventId && Object.hasOwn(input, "eventId") && original.eventId !== input.eventId) {
        fail("INVALID_EVENT_SOURCE", "An existing Event ID cannot be replaced.");
      }
      const changed = key => !areSupportedValuesEqual(input[key] ?? null, original?.[key] ?? null);
      const sameStart = original && clock(input.startTime) === clock(original.startTime) &&
        (!Object.hasOwn(input, "startTimeUtc") || input.startTimeUtc === original.startTimeUtc);
      const config = resolveEventConfiguration(input);
      const previousConfig = original && resolveEventConfiguration(original);
      const sameConfig = config && previousConfig && config.type === previousConfig.type &&
        config.category === previousConfig.category && input.selectedEvent === original.selectedEvent;
      const unitKeys = ["hurdleHeight", "implementWeight"];
      const sameUnit = {
        hurdleHeight: sameOptionalUnit(input.hurdleHeight, original?.hurdleHeight, competitionHurdleMetres),
        implementWeight: sameOptionalUnit(input.implementWeight, original?.implementWeight, competitionImplementGrams)
      };
      const knownKeys = new Set(["eventName", "eventCategory", "eventType", "selectedEvent", "startTime",
        "eventId", "result", "distanceMetres", ...unitKeys, ...resultKeys, ...utcKeys]);
      const resultUnchanged = original?.result === input.result;
      const otherChange = !resultUnchanged || changed("distanceMetres") || unitKeys.some(key => !sameUnit[key]) ||
        (input.selectedEvent === "Other" && changed("eventName")) ||
        Object.keys(input).some(key => !knownKeys.has(key) &&
          (!original || !Object.hasOwn(original, key) || !areSupportedValuesEqual(input[key], original[key])));
      const contractChanged = key => Object.hasOwn(input, key) &&
        (!original || !Object.hasOwn(original, key) || !Object.is(input[key], original[key]));
      const fieldsChanged = [...resultKeys, "timeZone", "eventId"].some(contractChanged);
      if (original && sameConfig && sameStart && !otherChange && !fieldsChanged && !(shifted && clock(input.startTime))) {
        validateEventSnapshot(original, visit);
        return original;
      }

      const event = { ...original, ...input };
      if (has(event, discardedKeys)) fail("EVENT_FIELD_COLLISION", "The Event contains reserved extension fields. Keep the original evidence and resolve the field conflict before editing.");
      if (original && sameConfig) {
        const preserved = ["eventType", "eventCategory", "selectedEvent", ...unitKeys.filter(key => sameUnit[key])];
        if (unitKeys.every(key => sameUnit[key]) && !(input.selectedEvent === "Other" && changed("eventName"))) preserved.push("eventName");
        for (const key of preserved) {
          if (Object.hasOwn(original, key)) event[key] = original[key];
          else delete event[key];
        }
      }
      if (original && !sameConfig) {
        if (!config?.definition.hurdleType && (!Object.hasOwn(input, "hurdleHeight") || !changed("hurdleHeight"))) delete event.hurdleHeight;
        if (!config?.definition.implementWeights && (!Object.hasOwn(input, "implementWeight") || !changed("implementWeight"))) delete event.implementWeight;
      }
      const standard = parseCompetitionResult(event);
      for (const key of resultKeys) {
        if (contractChanged(key) && (!Object.hasOwn(standard, key) || input[key] !== standard[key])) {
          fail("INVALID_EVENT_RESULT_FIELDS", "Submitted standard result fields disagree with the result.");
        }
        delete event[key];
      }
      Object.assign(event, standard);
      event.eventId = original?.eventId ?? input.eventId ?? source?.newId ?? makeId();
      if (!original?.eventId && (typeof event.eventId !== "string" || !uuidV4.test(event.eventId) || event.eventId !== event.eventId.toLowerCase())) {
        fail("INVALID_EVENT_ID", "Use a lowercase UUID v4 for a new Event.");
      }
      if (!original?.eventId && oldIds.has(event.eventId.toLowerCase())) {
        fail("INVALID_EVENT_SOURCE", "A new Event cannot reuse an original Event ID.");
      }
      if (utcKeys.some(key => Object.hasOwn(input, key) && typeof input[key] !== "string")) {
        fail("INVALID_EVENT_UTC_FIELDS", "Submitted UTC fields must be valid strings.");
      }
      event.startTime = clock(input.startTime);
      delete event.timeZone;
      delete event.startTimeUtc;
      if (event.startTime) {
        const preserve = sameStart && !shifted && original.startTimeUtc;
        if (preserve) {
          if (Object.hasOwn(input, "timeZone") && input.timeZone !== original.timeZone) fail("INVALID_EVENT_UTC_FIELDS", "The saved Event zone cannot be replaced while keeping its start.");
          event.timeZone = original.timeZone;
          event.startTimeUtc = original.startTimeUtc;
        } else {
          const zone = getTrack(visit.trackId)?.timeZone;
          if (validateTimeZone(zone, { track: true }).status !== "supported") fail("INVALID_EVENT_TIME_ZONE", "The track time zone is unavailable.");
          const result = resolveEventStart(visit.date, event.startTime, zone);
          const supplied = input.startTimeUtc;
          const start = result.status === "unique" ? result : result.candidates?.find(candidate => candidate.utc === supplied);
          if (!start) fail("EVENT_START_" + result.status.toUpperCase().replaceAll("-", "_"), "The Event start could not be resolved. A repeated time requires an explicit UTC choice.");
          if ((supplied != null && supplied !== start.utc) || (input.timeZone != null && input.timeZone !== zone)) fail("INVALID_EVENT_UTC_FIELDS", "Submitted UTC does not match the Event start.");
          event.timeZone = zone;
          event.startTimeUtc = start.utc;
        }
      } else if (has(input, utcKeys) && utcKeys.some(changed)) {
        fail("INVALID_EVENT_UTC_FIELDS", "An untimed Event cannot include UTC fields.");
      }
      validateCompetitionEvent(event, "Competition Event");
      validateEventSnapshot(event, visit);
      return event;
    });
    return { ...visit, events };
  }

  function validateRecords(records) {
    validateEventIds(records);
    for (const record of records) {
      if (Object.hasOwn(record, "eventSources")) fail("INVALID_EVENT_SOURCE", "Write context cannot be stored.");
      if (getVisitMode(record) !== "competition") continue;
      for (const event of record.events ?? []) validateEventSnapshot(event, record);
    }
    return true;
  }

  return Object.freeze({ resolveEventStart, validateEventSnapshot, validateRecords, readEventTime, readEventInterval, getEventFinish, prepareEventChanges });
}
