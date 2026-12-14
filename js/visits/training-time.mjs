import {
  addUtcSeconds, calendarDayOffset, elapsedMilliseconds, formatUtc, parseLocalDateTime, parseUtc, validateTimeZone
} from "../shared/time-zone.mjs";
import {
  getVisitMode, MAX_TRAINING_DURATION_SECONDS, parseTrainingClock,
  readTrainingDurationSeconds, validateTrainingWrite
} from "./visit-domain.mjs";

const fields = ["startTime", "durationMinutes", "durationSeconds", "timeZone", "startTimeUtc"];
const derived = ["finishTime", "finishDate", "endTimeUtc", "dayOffset", "timeInputMode", "occurrence", "offset"];
const hasStart = record => record.startTime != null && record.startTime !== "";
const validDuration = seconds => Number.isInteger(seconds) && seconds >= 1 && seconds <= MAX_TRAINING_DURATION_SECONDS;
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
export const hasTrainingUtc = record => getVisitMode(record) === "training" &&
  (Object.hasOwn(record, "timeZone") || Object.hasOwn(record, "startTimeUtc"));

function sameStart(a, b) {
  return a.trackId === b.trackId && a.date === b.date &&
    parseTrainingClock(a.startTime) === parseTrainingClock(b.startTime);
}

function preserveTime(record, previous) {
  const copy = { ...record };
  for (const key of fields) {
    if (Object.hasOwn(previous, key)) copy[key] = previous[key];
    else delete copy[key];
  }
  return copy;
}

export function createTrainingTime({ adapter, getTrack = () => null } = {}) {
  const ready = adapter?.status === "ready";
  const status = ready ? "ready" : "unavailable";

  function select(date, time, timeZone, occurrence) {
    if (!ready) return { status: "adapter-unavailable" };
    const result = adapter.localToUtc(date, time, timeZone);
    if (result.status === "fold" && (occurrence === "earlier" || occurrence === "later")) {
      return { status: "unique", timeZone, ...result.candidates[occurrence === "earlier" ? 0 : 1], occurrence };
    }
    if (occurrence != null && (result.status === "unique" || result.status === "fold")) {
      return { status: "invalid-occurrence" };
    }
    return result;
  }

  function finish(startUtc, durationSeconds, timeZone) {
    if (!ready) return { status: "adapter-unavailable" };
    if (!validDuration(durationSeconds)) return { status: "invalid-duration" };
    const start = adapter.utcToLocal(startUtc, timeZone);
    if (start.status !== "ok") return start;
    try {
      const endTimeUtc = addUtcSeconds(startUtc, durationSeconds);
      const end = adapter.utcToLocal(endTimeUtc, timeZone);
      if (end.status !== "ok") return end;
      return { status: "ok", endTimeUtc, finishDate: end.date, finishTime: end.time.slice(0, 8),
        occurrence: end.occurrence, offset: end.offset, dayOffset: calendarDayOffset(start.date, end.date),
        canUseFinishTime: durationSeconds < 86400 };
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return { status: "invalid-input" };
    }
  }

  function duration({ date, time, occurrence, finishDate, finishTime, finishOccurrence, timeZone }) {
    const start = select(date, time, timeZone, occurrence);
    if (start.status !== "unique") return { ...start, endpoint: "start" };
    const end = select(finishDate, finishTime, timeZone, finishOccurrence);
    if (end.status !== "unique") return { ...end, endpoint: "finish" };
    const seconds = elapsedMilliseconds(start.utc, end.utc) / 1000;
    if (seconds <= 0) return { status: "nonpositive-duration" };
    if (seconds >= 86400) return { status: "duration-mode-required" };
    return { status: "ok", startTimeUtc: start.utc, endTimeUtc: end.utc, durationSeconds: seconds };
  }

  function finishCandidates({ date, time, occurrence, finishTime, timeZone }) {
    const start = select(date, time, timeZone, occurrence);
    if (start.status !== "unique") return { ...start, endpoint: "start" };
    try { parseLocalDateTime(date, finishTime); }
    catch { return { status: "invalid-input", endpoint: "finish" }; }
    const candidates = [];
    const gaps = [];
    // The finish window is less than one UTC day. Even combining the largest
    // IANA offset spread and a skipped/repeated date, its local labels lie
    // within three Gregorian labels of the start's local date.
    for (let delta = -3; delta <= 3; delta++) {
      let finishDate;
      try { finishDate = addUtcSeconds(date + "T00:00:00.000Z", delta * 86400).slice(0, 10); }
      catch { continue; }
      const resolved = adapter.localToUtc(finishDate, finishTime, timeZone);
      if (resolved.status === "gap") {
        if (delta >= 0 && delta <= 2) gaps.push(finishDate);
        continue;
      }
      const choices = resolved.status === "fold" ? resolved.candidates : resolved.status === "unique" ? [resolved] : [];
      for (const [index, candidate] of choices.entries()) {
        const seconds = elapsedMilliseconds(start.utc, candidate.utc) / 1000;
        if (seconds > 0 && seconds < 86400) candidates.push({
          finishDate, finishTime: parseLocalDateTime(finishDate, finishTime).time,
          endTimeUtc: candidate.utc, offset: candidate.offset, durationSeconds: seconds,
          occurrence: choices.length === 2 ? (index === 0 ? "earlier" : "later") : null
        });
      }
    }
    candidates.sort((a, b) => a.durationSeconds - b.durationSeconds);
    const result = candidates.length === 0 ? "no-valid-finish" : candidates.length === 1 ? "unique" : "multiple";
    return { status: result, candidates, gaps };
  }

  function validateSnapshot(record) {
    if (!hasTrainingUtc(record)) return true;
    if (!Object.hasOwn(record, "timeZone") || !Object.hasOwn(record, "startTimeUtc") ||
        typeof record.timeZone !== "string" || !record.timeZone || typeof record.startTimeUtc !== "string" ||
        typeof record.startTime !== "string" || record.startTime.length !== 8 ||
        !validDuration(record.durationSeconds) || Object.hasOwn(record, "durationMinutes") ||
        derived.some(key => Object.hasOwn(record, key))) {
      fail("INVALID_TRAINING_UTC_FIELDS", "Training UTC requires an atomic, seconds-precision time unit with a zone snapshot.");
    }
    let ms;
    try {
      parseLocalDateTime(record.date, record.startTime);
      ms = parseUtc(record.startTimeUtc);
    } catch { fail("INVALID_TRAINING_UTC_FIELDS", "Training UTC contains an invalid date, start clock or instant."); }
    if (ms % 1000 !== 0 || formatUtc(ms) !== record.startTimeUtc) {
      fail("INVALID_TRAINING_UTC_FIELDS", "Training UTC must be canonical and aligned to a whole second.");
    }
    const zone = validateTimeZone(record.timeZone, { track: true });
    if (zone.status === "invalid-time-zone" || zone.status === "missing-time-zone") {
      fail("INVALID_TRAINING_TIME_ZONE", "The Training zone is invalid.");
    }
    if (!ready) fail("TRAINING_ADAPTER_UNAVAILABLE", "The time-zone adapter is unavailable.");
    const view = adapter.utcToLocal(record.startTimeUtc, record.timeZone);
    if (view.status === "invalid-time-zone" || view.status === "missing-time-zone") fail("INVALID_TRAINING_TIME_ZONE", "The Training zone is invalid.");
    if (view.status === "unsupported-time-zone") fail("TRAINING_TIME_ZONE_UNSUPPORTED", "The Training snapshot zone is unavailable in this runtime.");
    if (view.status !== "ok" || view.date !== record.date || view.time !== record.startTime + ".000") {
      fail("TRAINING_TZ_RULE_MISMATCH", "The saved UTC and local time disagree. The input may be damaged or use different time-zone rules; the saved values were not changed.");
    }
    return true;
  }

  function read(record) {
    if (getVisitMode(record) !== "training") return { status: "not-training" };
    if (hasTrainingUtc(record)) {
      try { validateSnapshot(record); }
      catch (error) { return { status: "unresolved", reason: error.code, startTimeUtc: record.startTimeUtc, timeZone: record.timeZone }; }
      return { status: "ok", source: "snapshot", date: record.date, startTime: record.startTime,
        startTimeUtc: record.startTimeUtc, timeZone: record.timeZone, durationSeconds: record.durationSeconds };
    }
    const durationSeconds = readTrainingDurationSeconds(record);
    if (!hasStart(record) && record.durationMinutes == null && record.durationSeconds == null) return { status: "untimed" };
    if (!durationSeconds || !hasStart(record)) return { status: "unresolved", reason: "invalid-legacy-time" };
    const timeZone = getTrack(record.trackId)?.timeZone;
    const start = select(record.date, record.startTime, timeZone);
    if (start.status !== "unique") return { status: "unresolved", reason: start.status, resolution: start };
    return { status: "ok", source: "legacy", date: record.date,
      startTime: parseLocalDateTime(record.date, record.startTime).time,
      startTimeUtc: start.utc, timeZone, durationSeconds };
  }

  function prepareWrite(record, previous) {
    const previousTraining = previous && getVisitMode(previous) === "training";
    const previousUtc = previousTraining && hasTrainingUtc(previous);
    if (getVisitMode(record) !== "training") {
      if (previousUtc && (Object.hasOwn(record, "timeZone") || Object.hasOwn(record, "startTimeUtc"))) {
        fail("INVALID_TRAINING_UTC_FIELDS", "Remove the Training UTC fields when changing Visit mode.");
      }
      return record;
    }

    const currentUtc = hasTrainingUtc(record);
    const unchangedStart = previousTraining && sameStart(record, previous);
    const unchangedDuration = previousTraining &&
      readTrainingDurationSeconds(record) === readTrainingDurationSeconds(previous);

    if (previousTraining && !previousUtc && !currentUtc && unchangedStart && unchangedDuration) {
      // Preserve malformed historical fields too, but only if their raw values are unchanged.
      const invalid = (hasStart(record) && parseTrainingClock(record.startTime) === null) ||
        (hasStart(previous) && parseTrainingClock(previous.startTime) === null) ||
        (readTrainingDurationSeconds(record) === null && fields.slice(1, 3).some(key => record[key] !== previous[key]));
      if (!invalid) return preserveTime(record, previous);
    }
    validateTrainingWrite(record);
    if (!hasStart(record)) {
      if (currentUtc) fail("INVALID_TRAINING_UTC_FIELDS", "Clear both UTC fields with locally entered Training time.");
      return record;
    }

    if (previousUtc && unchangedStart &&
        record.startTimeUtc === previous.startTimeUtc && record.timeZone === previous.timeZone) {
      if (unchangedDuration) {
        const saved = preserveTime(record, previous);
        validateSnapshot(saved);
        return saved;
      }
      validateSnapshot(record);
      return record;
    }
    if (!currentUtc) {
      fail("TRAINING_UTC_REQUIRED", "A changed or newly timed Training record requires its UTC start and zone.");
    }
    validateSnapshot(record);
    const zone = getTrack(record.trackId)?.timeZone;
    if (!zone || record.timeZone !== zone) {
      fail("TRAINING_TRACK_TIME_ZONE_MISMATCH", "Use the current Track time zone when setting a Training start instant.");
    }
    return record;
  }

  function prepareTime({ date, time, timeZone, occurrence, durationSeconds }) {
    if (!validDuration(durationSeconds)) return { status: "invalid-duration" };
    const start = select(date, time, timeZone, occurrence);
    if (start.status !== "unique") return start;
    return { status: "ok", fields: {
      date, startTime: parseLocalDateTime(date, time).time, durationSeconds, timeZone, startTimeUtc: start.utc
    } };
  }

  return Object.freeze({ status, select, prepareTime, finish, duration, finishCandidates, read, validateSnapshot, prepareWrite,
    localDate: (utc, timeZone) => ready ? adapter.localDate(utc, timeZone) : { status: "adapter-unavailable" } });
}
