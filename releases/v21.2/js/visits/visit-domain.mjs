import { parseLocalDateTime } from "../shared/time-zone.mjs";

// Extracted from the approved formal index.html domain rules; no persistence or UI dependencies.
    export const VISIT_ROLES = Object.freeze({
      training: Object.freeze({ participant: "Participant", coach: "Coach" }),
      competition: Object.freeze({ athlete: "Athlete", coach: "Coach", spectator: "Spectator", official: "Official", volunteer: "Volunteer", media: "Media", other_staff: "Other Staff" })
    });
    export const getVisitMode = record => record.visitMode || ({ training: "training", competition: "competition", spectating: "competition" }[record.type]);
    export const getVisitRoles = record => Array.isArray(record.roles) ? record.roles : ({ training: ["participant"], competition: ["athlete"], spectating: ["spectator"] }[record.type] || []);
const SECONDS_PER_DAY = 86400;
export const MAX_TRAINING_DURATION_SECONDS = 359999;

// Validate the decimal spelling before any binary floating-point conversion.
export function distanceInputMetres(text, kilometres = true) {
  const syntax = kilometres ? /^(?:[0-9]+|[0-9]*\.[0-9]+)$/ : /^[0-9]+$/;
  if (typeof text !== "string" || !syntax.test(text)) return null;
  const [whole, fraction=""] = text.split(".");
  if (/[1-9]/.test(fraction.slice(3))) return null;
  const digits = (whole + (kilometres ? fraction.slice(0,3).padEnd(3,"0") : "")).replace(/^0+(?=\d)/,"");
  if (digits.length > 16 || (digits.length === 16 && digits > "9007199254740991")) return null;
  return Number(digits);
}

export function kilometreText(metres) {
  const digits = String(metres).padStart(4,"0");
  const fraction = digits.slice(-3).replace(/0+$/,"");
  return digits.slice(0,-3) + (fraction ? "." + fraction : "");
}
const MINUTE_CLOCK_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const TRAINING_CLOCK_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

export function parseTrainingClock(value) {
  if (typeof value !== "string" || (value.length !== 5 && value.length !== 8)) return null;
  const match = TRAINING_CLOCK_PATTERN.exec(value);
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0);
}

function isTrainingDuration(seconds) {
  return Number.isInteger(seconds) && seconds > 0 && seconds <= MAX_TRAINING_DURATION_SECONDS;
}

export function readTrainingDurationSeconds(record) {
  const seconds = record.durationSeconds ?? (typeof record.durationMinutes === "number" ? record.durationMinutes * 60 : null);
  return isTrainingDuration(seconds) ? seconds : null;
}

function formatTrainingClock(seconds) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(unit => String(unit).padStart(2, "0")).join(":");
}

export function calculateTrainingFinish(startTime, durationSeconds) {
  const start = parseTrainingClock(startTime);
  if (start === null || !isTrainingDuration(durationSeconds)) return null;
  const end = start + durationSeconds;
  const finishSecondsOfDay = end % SECONDS_PER_DAY;
  const dayOffset = Math.floor(end / SECONDS_PER_DAY);
  return {
    finishTime: formatTrainingClock(finishSecondsOfDay),
    finishSecondsOfDay,
    dayOffset,
    crossesDay: dayOffset > 0,
    canUseFinishTime: durationSeconds < SECONDS_PER_DAY
  };
}

export function calculateTrainingDuration(startTime, finishTime) {
  const start = parseTrainingClock(startTime);
  const finish = parseTrainingClock(finishTime);
  if (start === null || finish === null || start === finish) return null;
  return (finish - start + SECONDS_PER_DAY) % SECONDS_PER_DAY;
}

function hasTrainingStart(record) {
  return record.startTime != null && record.startTime !== "";
}

function hasTrainingDuration(record) {
  return record.durationSeconds != null || record.durationMinutes != null;
}

export function hasSameTrainingTime(left, right) {
  if (!hasTrainingStart(left) && !hasTrainingDuration(left)) {
    return !hasTrainingStart(right) && !hasTrainingDuration(right);
  }
  const start = parseTrainingClock(left.startTime);
  const duration = readTrainingDurationSeconds(left);
  return start !== null && duration !== null && left.date === right.date
    && start === parseTrainingClock(right.startTime) && duration === readTrainingDurationSeconds(right);
}

export function validateTrainingWrite(record) {
  if (getVisitMode(record) !== "training") return true;
  const hasStart = hasTrainingStart(record);
  const hasDuration = hasTrainingDuration(record);
  if (!hasStart && !hasDuration) return true;
  if (hasStart && parseTrainingClock(record.startTime) === null) {
    throw Object.assign(new Error("Training start time must be a valid HH:MM or HH:MM:SS time."), { code: "INVALID_TRAINING_START" });
  }
  if (hasDuration && readTrainingDurationSeconds(record) === null) {
    throw Object.assign(new Error("Training duration must be a whole number from 1 to 359999 seconds."), { code: "INVALID_TRAINING_DURATION" });
  }
  if (!hasStart || !hasDuration) {
    throw Object.assign(new Error("Provide both a training start time and duration, or clear both."), { code: "INCOMPLETE_TRAINING_TIME" });
  }
  return true;
}

const legacyWarmupFields = ["warmupOnTrack", "warmupDistanceMetres", "warmupDurationMinutes", "warmupDurationSeconds"];

export function validateLegacyWarmup(record) {
  if (!record || !legacyWarmupFields.some(key => Object.hasOwn(record, key))) return;
  const minutes = Object.hasOwn(record, "warmupDurationMinutes");
  const seconds = Object.hasOwn(record, "warmupDurationSeconds");
  if (getVisitMode(record) === "competition" &&
      Object.hasOwn(record, "warmupOnTrack") && record.warmupOnTrack === false &&
      Object.hasOwn(record, "warmupDistanceMetres") && Object.is(record.warmupDistanceMetres, 0) &&
      minutes !== seconds && Object.is(record[minutes ? "warmupDurationMinutes" : "warmupDurationSeconds"], 0)) return;
  throw Object.assign(new Error(`Unsupported legacy Warm-up fields on Visit ${record.id ?? "(unknown)"} (${record.date ?? "unknown date"}, Track ${record.trackId ?? "unknown"}).`),
    { code: "UNSUPPORTED_LEGACY_WARMUP" });
}

export function withoutLegacyWarmup(record) {
  const copy = { ...record };
  for (const key of legacyWarmupFields) delete copy[key];
  return copy;
}

    export const EVENT_CONFIG = Object.freeze({
      track: {
        label: "Track Events",
        categories: {
          sprints: { label: "Sprints", events: {
            "50m": { distanceMetres: 50, resultType: "time", resultPlaceholder: "e.g. 9.09" },
            "60m": { distanceMetres: 60, resultType: "time", resultPlaceholder: "e.g. 10.57" },
            "100m": { distanceMetres: 100, resultType: "time", resultPlaceholder: "e.g. 16.79" },
            "200m": { distanceMetres: 200, resultType: "time", resultPlaceholder: "e.g. 35.05" },
            "300m": { distanceMetres: 300, resultType: "time", resultPlaceholder: "e.g. 56.46" },
            "400m": { distanceMetres: 400, resultType: "time", resultPlaceholder: "e.g. 1:18.01" }
          }},
          hurdles: { label: "Hurdles", events: {
            "60mH": { distanceMetres: 60, resultType: "time", hurdleType: "hurdle", resultPlaceholder: "e.g. 14.39" },
            "80mH": { distanceMetres: 80, resultType: "time", hurdleType: "hurdle", resultPlaceholder: "e.g. 14.39" },
            "100mH": { distanceMetres: 100, resultType: "time", hurdleType: "hurdle", resultPlaceholder: "e.g. 29.49" },
            "110mH": { distanceMetres: 110, resultType: "time", hurdleType: "hurdle", resultPlaceholder: "e.g. 25.43" },
            "300mH": { distanceMetres: 300, resultType: "time", hurdleType: "hurdle", resultPlaceholder: "e.g. 1:07.02" },
            "400mH": { distanceMetres: 400, resultType: "time", hurdleType: "hurdle", resultPlaceholder: "e.g. 1:34.14" }
          }},
          distances: { label: "Distances", events: {
            "800m": { distanceMetres: 800, resultType: "time", resultPlaceholder: "e.g. 2:59.75" },
            "1000m": { distanceMetres: 1000, resultType: "time", resultPlaceholder: "e.g. 3:54.51" },
            "1500m": { distanceMetres: 1500, resultType: "time", resultPlaceholder: "e.g. 6:20.04" },
            "mile": { distanceMetres: 1609, resultType: "time", resultPlaceholder: "e.g. 6:49.66" },
            "2000m": { distanceMetres: 2000, resultType: "time", resultPlaceholder: "e.g. 8:41.22" },
            "3000m": { distanceMetres: 3000, resultType: "time", resultPlaceholder: "e.g. 13:48.92" },
            "two miles": { distanceMetres: 3219, resultType: "time", resultPlaceholder: "e.g. 14:52.87" },
            "5000m": { distanceMetres: 5000, resultType: "time", resultPlaceholder: "e.g. 23:41.02" },
            "10000m": { distanceMetres: 10000, resultType: "time", resultPlaceholder: "e.g. 51:46.31" },
            "1 hour run": { distanceMetres: null, resultType: "distance", distanceFromResult: true, fixedDurationMilliseconds: 3600000, resultPlaceholder: "e.g. 12000" },
            "2000m SC": { distanceMetres: 2000, resultType: "time", hurdleType: "steeplechase", resultPlaceholder: "e.g. 10:50.11" },
            "3000m SC": { distanceMetres: 3000, resultType: "time", hurdleType: "steeplechase", resultPlaceholder: "e.g. 16:44.77" }
          }},
          relay: { label: "Relay", events: {
            "4 by 100m": { distanceMetres: 100, resultType: "time", distanceConvention: "one-leg", resultPlaceholder: "e.g. 1:08.60" },
            "4 by 200m": { distanceMetres: 200, resultType: "time", distanceConvention: "one-leg", resultPlaceholder: "e.g. 2:22.16" },
            "4 by 400m": { distanceMetres: 400, resultType: "time", distanceConvention: "one-leg", resultPlaceholder: "e.g. 5:29.55" }
          }},
          raceWalking: { label: "Race Walking", events: {
            "2000mW": { distanceMetres: 2000, resultType: "time", resultPlaceholder: "e.g. 20:00.00" },
            "3000mW": { distanceMetres: 3000, resultType: "time", resultPlaceholder: "e.g. 26:17.45" },
            "5000mW": { distanceMetres: 5000, resultType: "time", resultPlaceholder: "e.g. 44:13.72" },
            "10000mW": { distanceMetres: 10000, resultType: "time", resultPlaceholder: "e.g. 1:30:56.21" },
            "15000mW": { distanceMetres: 15000, resultType: "time", resultPlaceholder: "e.g. 2:18:08.29" },
            "20000mW": { distanceMetres: 20000, resultType: "time", resultPlaceholder: "e.g. 3:06:48.78" },
            "30000mW": { distanceMetres: 30000, resultType: "time", resultPlaceholder: "e.g. 5:12:55.36" },
            "35000mW": { distanceMetres: 35000, resultType: "time", resultPlaceholder: "e.g. 6:13:16.43" },
            "50000mW": { distanceMetres: 50000, resultType: "time", resultPlaceholder: "e.g. 10:08:33.84" }
          }}
        }
      },
      field: {
        label: "Field Events",
        categories: {
          jumping: { label: "Jumping", events: {
            "High jump": { distanceMetres: 0, resultType: "field-distance", resultPlaceholder: "e.g. 1.28" },
            "Long jump": { distanceMetres: 0, resultType: "field-distance", resultPlaceholder: "e.g. 4.01" },
            "Triple jump": { distanceMetres: 0, resultType: "field-distance", resultPlaceholder: "e.g. 8.59" },
            "Pole vault": { distanceMetres: 0, resultType: "field-distance", resultPlaceholder: "e.g. 2.35" }
          }},
          throwing: { label: "Throwing", events: {
            "Shot put": { distanceMetres: 0, resultType: "field-distance", implementWeights: ["1 kg","2 kg","2.72 kg","3 kg","3.25 kg","3.63 kg","4 kg","5 kg","6 kg","7.26 kg"], resultPlaceholder: "e.g. 6.11" },
            "Javelin": { distanceMetres: 0, resultType: "field-distance", implementWeights: ["300 g","400 g","500 g","600 g","700 g","800 g"], resultPlaceholder: "e.g. 23.10" },
            "Hammer": { distanceMetres: 0, resultType: "field-distance", implementWeights: ["2 kg","3 kg","3.25 kg","3.63 kg","4 kg","5 kg","6 kg","7.26 kg"], resultPlaceholder: "e.g. 21.24" },
            "Discus": { distanceMetres: 0, resultType: "field-distance", implementWeights: ["0.6 kg","0.75 kg","1 kg","1.25 kg","1.5 kg","1.6 kg","1.75 kg","2 kg"], resultPlaceholder: "e.g. 18.21" }
          }}
        }
      },
      specialEvents: { other: { label: "Other", resultType: "contextual" } },
      rules: {
        hurdleHeights: ["0.600 m","0.686 m","0.762 m","0.838 m","0.914 m","0.991 m","1.000 m","1.067 m"],
        steeplechaseHeights: ["0.762 m","0.838 m","0.914 m"]
      }
    });
    export const EVENT_CATEGORY_ALIASES = Object.freeze({ relays: "relay", jumps: "jumping", throws: "throwing" });
    function findEventConfiguration(type, eventName) {
      const categories = EVENT_CONFIG[type]?.categories || {};
      for (const [category, config] of Object.entries(categories)) {
        if (Object.prototype.hasOwnProperty.call(config.events, eventName)) return { type, category, definition: config.events[eventName] };
      }
      return null;
    }
    export function resolveEventConfiguration(event) {
  const {eventType:type,eventCategory:category,selectedEvent:selected} = event ?? {};
  if (!["track","field"].includes(type) || typeof category !== "string" ||
      typeof selected !== "string" || !Object.hasOwn(EVENT_CONFIG[type].categories,category)) return null;
  const choices = EVENT_CONFIG[type].categories[category].events;
  const definition = selected === "Other" ? EVENT_CONFIG.specialEvents.other :
    Object.hasOwn(choices,selected) ? choices[selected] : null;
  return definition ? {type,category,definition} : null;
    }

    // 2025 World Athletics men's tables: use the 1400-point mark when present,
    // otherwise use the best performance listed for that event in the table.
    const TRACK_SCORING_LIMITS = Object.freeze({
      "50m": "5.38", "60m": "6.19", "100m": "9.46", "200m": "18.90", "300m": "29.54", "400m": "41.97",
      "60mH": "6.95", "110mH": "12.28", "300mH": "31.60", "400mH": "44.86",
      "800m": "1:37.91", "1000m": "2:05.84", "1500m": "3:19.44", "mile": "3:35.28",
      "2000m": "4:34.64", "3000m": "7:05.53", "two miles": "7:38.54", "5000m": "12:10.09",
      "10000m": "25:15.44", "2000m SC": "4:50.06", "3000m SC": "7:30.46",
      "4 by 100m": "35.84", "4 by 200m": "1:15.42", "4 by 400m": "2:47.49",
      "3000mW": "9:34.36", "5000mW": "16:08.56", "10000mW": "34:00.99", "15000mW": "52:07.88",
      "20000mW": "1:10:45.40", "30000mW": "1:49:49.02", "35000mW": "2:08:19.89", "50000mW": "3:12:06.40"
    });
    const FIELD_SCORING_LIMITS = Object.freeze({
      "High jump": 2.54, "Pole vault": 6.48, "Long jump": 9.19, "Triple jump": 19.19,
      "Shot put": Object.freeze({ "7.26 kg": 24.66 }),
      "Discus": Object.freeze({ "2 kg": 78.39 }),
      "Hammer": Object.freeze({ "7.26 kg": 92.65 }),
      "Javelin": Object.freeze({ "800 g": 100.90 })
    });

    export function competitionHurdleMetres(value) {
      return typeof value === "string" && value.trim() ? Number(value.trim().replace(/\s*m$/i, "")) : null;
    }

    export function competitionImplementGrams(value) {
      const match = typeof value === "string" && /^(\d+)(?:\.(\d+))?\s*(kg|g)$/i.exec(value.trim());
      if (!match) return null;
      const fraction = (match[2] ?? "").replace(/0+$/, "");
      const scale = match[3].toLowerCase() === "kg" ? 3 : 0;
      if (fraction.length > scale) return null;
      return BigInt(match[1]) * 10n ** BigInt(scale) + BigInt(fraction.padEnd(scale, "0") || "0");
    }

    function decimalUnits(text, places) {
      const [whole, fraction = ""] = text.split(".");
      return BigInt(whole) * 10n ** BigInt(places) + BigInt(fraction.padEnd(places, "0") || "0");
    }

    function timedUnits(text) {
      const match = /^(?:(\d{1,2}):)?(?:(\d{1,2}):)?(\d{1,2})\.(\d{1,2})$/.exec(text);
      if (!match) return null;
      const [, first, second, last, fraction] = match;
      const minutes = Number(second ?? first ?? 0);
      const seconds = Number(last);
      if (minutes > 59 || seconds > 59) return null;
      return (second == null ? 0 : Number(first) * 360000) + minutes * 6000 + seconds * 100 + Number(fraction.padEnd(2, "0"));
    }

    const invalidResult = message => { throw Object.assign(new Error(message), { code: "INVALID_EVENT_RESULT" }); };

    export function parseCompetitionResult(event) {
      const config = resolveEventConfiguration(event);
      if (!config) throw Object.assign(new Error("Choose a valid event, category and type."), { code: "INVALID_EVENT_CONFIG" });
      const result = event.result;
      if (typeof result !== "string" || result !== result.trim()) invalidResult("Enter a result without surrounding whitespace.");
      if (config.type === "track" && !config.definition.distanceFromResult) {
        const value = timedUnits(result);
        if (value == null || value < 1) invalidResult("Enter a positive time result with one or two decimal places.");
        const limit = TRACK_SCORING_LIMITS[event.selectedEvent];
        if (limit && value < timedUnits(limit)) invalidResult("The result exceeds the existing scoring-table limit.");
        return { resultType: "time", resultCentiseconds: value };
      }
      const whole = config.definition.distanceFromResult === true;
      if (!(whole ? /^\d+$/ : /^\d+\.\d{2}$/).test(result)) {
        invalidResult(whole ? "Enter positive whole metres." : "Enter a field result with exactly two decimal places.");
      }
      const places = whole ? 0 : 2;
      const units = decimalUnits(result, places);
      const numeric = Number(result);
      const roundTrip = String(numeric);
      if ((whole && units === 0n) || units > BigInt(Number.MAX_SAFE_INTEGER) ||
          !/^\d+(?:\.\d{1,2})?$/.test(roundTrip) || decimalUnits(roundTrip, places) !== units) {
        invalidResult("The distance result must round-trip exactly as metres.");
      }
      if (!whole) {
        const limits = FIELD_SCORING_LIMITS[event.selectedEvent];
        const grams = competitionImplementGrams(event.implementWeight);
        const weight = limits && typeof limits !== "number" && Object.keys(limits).find(key => grams !== null && competitionImplementGrams(key) === grams);
        const limit = typeof limits === "number" ? limits : limits?.[weight];
        if (limit != null && units > decimalUnits(String(limit), 2)) invalidResult("The result exceeds the existing scoring-table limit.");
      }
      return { resultType: "distance", resultDistanceMetres: numeric };
    }


    export function validateCompetitionEvent(event, label) {
      if (!event || typeof event !== "object" || Array.isArray(event)) throw new Error(`${label} must be a valid object.`);
      if (typeof event.eventName !== "string" || !event.eventName.trim()) throw new Error(`${label} is missing a valid eventName.`);
      if (event.eventType != null && !["track","field"].includes(event.eventType)) throw new Error(`${label} has an invalid eventType.`);
      const resolved = resolveEventConfiguration(event);
      if (!resolved) throw new Error(`${label} has an invalid event type, category or selected event.`);
      const { type, definition } = resolved;
      const isField = type === "field";
      const result = parseCompetitionResult(event);
      const eventClock = Object.hasOwn(event, "startTimeUtc") ? /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/ : MINUTE_CLOCK_PATTERN;
      if (event.startTime != null && event.startTime !== "" && (typeof event.startTime !== "string" || !eventClock.test(event.startTime))) throw new Error(`${label} has an invalid startTime.`);
      if (typeof event.distanceMetres !== "number" || !Number.isFinite(event.distanceMetres) || !Number.isSafeInteger(event.distanceMetres) || Object.is(event.distanceMetres,-0) || event.distanceMetres < 0) throw new Error(`${label} has an invalid distanceMetres.`);

      if (isField) {
        if (event.distanceMetres !== 0) throw new Error(`${label} has an invalid distanceMetres for a field event.`);
      } else if (definition.distanceFromResult) {
        if (event.distanceMetres !== result.resultDistanceMetres) throw new Error(`${label} has an invalid 1 hour run distance result.`);
      } else if (event.selectedEvent !== "Other" && definition.distanceMetres !== event.distanceMetres) {
        throw new Error(`${label} has an invalid distanceMetres for ${event.selectedEvent}.`);
      } else if (event.selectedEvent === "Other" && typeof event.distanceMetres !== "number") {
        throw new Error(`${label} has an invalid custom event distance.`);
      }

      const savedHurdle = event.hurdleHeight;
      if (definition.hurdleType && (typeof savedHurdle !== "string" || !savedHurdle.trim())) throw new Error(`${label} is missing a valid hurdleHeight.`);
      if (savedHurdle != null) {
        if (typeof savedHurdle !== "string" || !savedHurdle.trim()) throw new Error(`${label} has an invalid hurdleHeight.`);
        const presetHeights = definition.hurdleType === "steeplechase" ? EVENT_CONFIG.rules.steeplechaseHeights : EVENT_CONFIG.rules.hurdleHeights;
        const customHeight = competitionHurdleMetres(savedHurdle);
        if (!definition.hurdleType || (!presetHeights.includes(savedHurdle) && (!Number.isFinite(customHeight) || customHeight <= 0))) throw new Error(`${label} has an invalid hurdleHeight.`);
      }

      const savedWeight = event.implementWeight;
      const allowedWeights = definition.implementWeights;
      if (allowedWeights) {
        const grams = competitionImplementGrams(savedWeight);
        const preset = grams !== null && allowedWeights.some(weight => competitionImplementGrams(weight) === grams);
        const custom = type === "field" && resolved.category === "throwing" &&
          ["Shot put","Discus","Javelin","Hammer"].includes(event.selectedEvent) &&
          grams > 0n && /^\d+(?:\.\d+)? kg$/.test(savedWeight);
        if (!preset && !custom) throw new Error(label+" is missing a valid implementWeight.");
      }
      if (!allowedWeights && savedWeight != null) throw new Error(`${label} has an unexpected implementWeight.`);
    }

const commandKeys = ["expectedRevision","expectedRevisions","operationId","authorization","expectedRecordRevision",
  "databaseInstanceId","displayedDatabaseGeneration","visitId"];
function forbidFields(value, keys, label) {
  const key = keys.find(k => Object.hasOwn(value,k));
  if (key) throw Error(label + " cannot contain " + key);
}
const timedKeys = ["startTime","durationSeconds","timeZone","startTimeUtc"];

export function validateVisitRecords(records, {command=false, track}={}) {
      if (!Array.isArray(records)) throw new Error("Visit records must be an array.");
      const ids = new Set();
      records.forEach((record, index) => {
        const label = `Record ${index + 1}`;
        if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error(`${label} must be an object.`);
        if (typeof record.id !== "string" || !record.id.trim()) throw new Error(`${label} is missing a valid id.`);
        if (ids.has(record.id)) throw new Error(`Duplicate record id: ${record.id}`);
        ids.add(record.id);
        if (typeof record.trackId !== "string" || !record.trackId.trim()) throw new Error(`${label} is missing a valid trackId.`);
    if (track && !track(record.trackId)) throw Error(label + " has an unknown trackId.");
    forbidFields(record, [...commandKeys,...legacyWarmupFields,"type","durationMinutes",
      "finishTime","finishDate","endTimeUtc","dayOffset","timeInputMode","occurrence","offset"],label);
    if (!command) forbidFields(record,["eventSources","extraRunSources"],label);
    const {visitMode:mode,roles} = record;
    if (typeof mode !== "string" || !Object.hasOwn(VISIT_ROLES,mode)) throw Error(label+" has invalid visitMode.");
    if (!Array.isArray(roles) || !roles.length || roles.length !== new Set(roles).size ||
        roles.some(role => typeof role !== "string" || !Object.hasOwn(VISIT_ROLES[mode],role)))
      throw Error(label+" has invalid roles.");
    try { parseLocalDateTime(record.date,"00:00"); }
    catch { throw Error(label+" has invalid date."); }
    if (Object.hasOwn(record,"notes") && typeof record.notes !== "string") throw Error(label+" has invalid notes.");
    for (const key of ["createdAt","updatedAt"]) {
      if (!Object.hasOwn(record,key)) continue;
      const value = record[key];
      if (typeof value !== "string" || value.length !== 24 || !Number.isFinite(Date.parse(value)) ||
          new Date(value).toISOString() !== value) throw Error(label+" has invalid "+key);
    }
    if (mode === "training") {
      forbidFields(record,["events","eventName","extraRuns","eventSources","extraRunSources"],label);
      if (roles.includes("participant")) {
        const m = record.distanceMetres;
        if (!Number.isSafeInteger(m) || m < 0 || Object.is(m,-0)) throw Error(label+" has invalid distanceMetres.");
      } else forbidFields(record,["distanceMetres"],label);
      if (timedKeys.some(k=>Object.hasOwn(record,k))) {
        if (!timedKeys.every(k=>Object.hasOwn(record,k)) || !isTrainingDuration(record.durationSeconds) ||
            parseTrainingClock(record.startTime) === null || record.startTime.length !== 8 ||
            typeof record.timeZone !== "string" || typeof record.startTimeUtc !== "string")
          throw Error(label+" requires a complete Training time snapshot.");
      }
      return;
    }
    forbidFields(record,["distanceMetres",...timedKeys],label);
    if (typeof record.eventName !== "string" || !record.eventName.trim()) throw Error(label+" requires eventName.");
    const athlete = roles.includes("athlete");
    if (!athlete) forbidFields(record,["extraRuns","extraRunSources","eventSources"],label);
    if (Object.hasOwn(record,"extraRuns") && (!Array.isArray(record.extraRuns) || !record.extraRuns.length))
      throw Error(label+" has invalid extraRuns.");
    if (!athlete && !Object.hasOwn(record,"events")) return;
    if (!Array.isArray(record.events) || athlete !== Boolean(record.events.length))
      throw Error(label+" has invalid events for these roles.");
    record.events.forEach((event,i)=>{
      const item = label+" Event "+(i+1);
      if (!event || typeof event !== "object" || Array.isArray(event)) throw Error(item+" must be an object.");
      forbidFields(event,[...commandKeys,"eventSources","extraRunSources"],item);
      if (command && event.startTime != null && event.startTime !== "" && parseTrainingClock(event.startTime) === null)
        throw Error(item+" has invalid startTime.");
      validateCompetitionEvent(command ? {...event,startTime:null} : event,item);
    });
      });
      return records;
    }
