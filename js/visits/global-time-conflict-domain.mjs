import { calendarDayOffset, parseLocalDateTime, parseUtc } from "../shared/time-zone.mjs";
import { getVisitMode, getVisitRoles, readTrainingDurationSeconds } from "./visit-domain.mjs";

const maximumDurationMs = 359999990;
const maximumOffsetSpreadMs = 44 * 3600000;
const overlaps = (a, b) => a.startMs < b.endMs && b.startMs < a.endMs;
const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const sourceKey = source => JSON.stringify(source.activityKind === "extra-run"
  ? [source.visitId, "extra-run", source.extraId]
  : [source.visitId, source.eventIndex, source.eventId]);
const compareSource = (a, b) => compareText(sourceKey(a), sourceKey(b));

function localOffset(date, clock, utc) {
  try {
    const local = parseLocalDateTime(date, clock);
    return parseUtc(`${local.date}T${local.time}.000Z`) - parseUtc(utc);
  } catch {
    return null;
  }
}

function interval(source, date, clock, utc, durationMs, timeZone) {
  const startMs = parseUtc(utc);
  const endMs = startMs + durationMs;
  if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) ||
      !Number.isSafeInteger(durationMs) || durationMs <= 0 || durationMs > maximumDurationMs) {
    return unresolved(source, date, "INVALID_INTERVAL");
  }
  return { status: "eligible", source, date, startMs, endMs, timeZone, offsetMs: localOffset(date, clock, utc) };
}

function unresolved(source, date, reason, possibilities = []) {
  return { status: "unresolved", source, date, reason, possibilities };
}

function possibleIntervals(candidates, durationMs) {
  if (!candidates?.length || !Number.isSafeInteger(durationMs) || durationMs <= 0 ||
      durationMs > maximumDurationMs) return [];
  return candidates.map(({ epochMilliseconds, utc }) => {
    const startMs = epochMilliseconds ?? parseUtc(utc);
    return { startMs, endMs: startMs + durationMs };
  });
}

export function createGlobalTimeConflictDomain({ trainingTime, competitionEvents, extraRuns } = {}) {
  function classifyVisit(visit) {
    const mode = getVisitMode(visit);
    const visitSource = { visitId: visit.id, trackId: visit.trackId, mode, date: visit.date,
      ...(typeof visit.eventName === "string" && visit.eventName ? { meetingName: visit.eventName } : {}) };
    if (mode === "training") {
      if (!visit.startTime) return [{ status: "excluded", source: visitSource, reason: "untimed" }];
      const resolved = trainingTime.read(visit);
      if (resolved.status !== "ok") {
        return [unresolved(visitSource, visit.date, resolved.reason,
          possibleIntervals(resolved.resolution?.status === "fold" ? resolved.resolution.candidates : [],
            (readTrainingDurationSeconds(visit) ?? 0) * 1000))];
      }
      return [interval(visitSource, visit.date, resolved.startTime, resolved.startTimeUtc, resolved.durationSeconds * 1000, resolved.timeZone)];
    }

    if (mode !== "competition" || !getVisitRoles(visit).includes("athlete")) {
      return [{ status: "excluded", source: visitSource, reason: "non-athlete" }];
    }

    const events = (visit.events ?? []).map((event, eventIndex) => {
      const source = { ...visitSource, eventIndex,
        ...(event.eventId ? { eventId: event.eventId } : {}),
        ...(event.eventName || event.selectedEvent ? { eventName: event.eventName || event.selectedEvent } : {}) };
      const activity = competitionEvents.readEventInterval(visit, event);
      if (activity.status === "skipped") return { status: "excluded", source, reason: activity.reason };
      if (activity.status !== "ok") {
        return unresolved(source, visit.date, activity.reason,
          possibleIntervals(activity.candidates, activity.milliseconds));
      }
      return interval(source, visit.date, event.startTime, activity.utc, activity.milliseconds, activity.timeZone);
    });
    const runs = (visit.extraRuns ?? []).map((run, extraIndex) => {
      const source = { ...visitSource, activityKind: "extra-run", extraId: run.extraId, extraIndex };
      const activity = extraRuns?.readInterval(visit, run) ?? { status: "unresolved", reason: "EXTRA_TIME_UNAVAILABLE" };
      if (activity.status === "skipped") return { status: "excluded", source, reason: activity.reason };
      if (activity.status !== "ok") return unresolved(source, visit.date, activity.reason);
      return interval(source, visit.date, run.startTime, activity.utc, activity.milliseconds, activity.timeZone);
    });
    return [...events, ...runs];
  }

  function validateConflictScope({ proposedVisits, retainedVisits = [] }) {
    const proposed = proposedVisits.flatMap(classifyVisit);
    const active = proposed.filter(value => value.status === "eligible");
    const retained = active.length ? retainedVisits.flatMap(classifyVisit) : [];
    const external = retained.filter(value => value.status === "eligible");
    let minOffset = Infinity;
    let maxOffset = -Infinity;
    let offsetsKnown = true;
    for (const candidate of external) {
      if (candidate.offsetMs === null) offsetsKnown = false;
      else {
        minOffset = Math.min(minOffset, candidate.offsetMs);
        maxOffset = Math.max(maxOffset, candidate.offsetMs);
      }
    }
    const conflicts = [];
    for (const [index, activity] of active.entries()) {
      const canFilter = Boolean(external.length && offsetsKnown && activity.offsetMs !== null &&
        Math.max(Math.abs(activity.offsetMs - minOffset), Math.abs(activity.offsetMs - maxOffset)) <= maximumOffsetSpreadMs);
      for (const candidate of external) {
        if (canFilter && Math.abs(calendarDayOffset(activity.date, candidate.date)) > 6) continue;
        if (overlaps(activity, candidate)) recordConflict(activity, candidate);
      }
      for (const candidate of active.slice(index + 1)) {
        if (overlaps(activity, candidate)) recordConflict(activity, candidate);
      }
    }
    function recordConflict(a, b) {
      const [first, second] = compareSource(a.source, b.source) <= 0 ? [a, b] : [b, a];
      conflicts.push({
        first: first.source, second: second.source,
        firstInterval: { startMs: first.startMs, endMs: first.endMs, timeZone: first.timeZone },
        secondInterval: { startMs: second.startMs, endMs: second.endMs, timeZone: second.timeZone },
        overlapStartMs: Math.max(a.startMs, b.startMs), overlapEndMs: Math.min(a.endMs, b.endMs)
      });
    }
    const diagnostics = proposed.filter(value => value.status === "unresolved");
    for (const candidate of retained) {
      if (candidate.status === "unresolved" && active.some(activity =>
        !candidate.possibilities.length || candidate.possibilities.some(possible => overlaps(activity, possible)))) {
        diagnostics.push(candidate);
      }
    }
    conflicts.sort((a, b) => a.overlapStartMs - b.overlapStartMs ||
      compareSource(a.first, b.first) || compareSource(a.second, b.second));
    diagnostics.sort((a, b) => compareSource(a.source, b.source));
    return { conflicts, diagnostics };
  }

  return Object.freeze({ classifyVisit, validateConflictScope });
}

