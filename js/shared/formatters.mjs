import { readTrainingDurationSeconds } from "../visits/visit-domain.mjs";

export function createConflictFormatter({ adapter, getTrack }) {
  function localEndpoint(epochMs, zone) {
    if (!Number.isSafeInteger(epochMs) || !zone) return null;
    try {
      const utc = new Date(epochMs).toISOString();
      const endpoint = adapter.utcToLocal(utc, zone);
      return endpoint.status === "ok" ? endpoint : null;
    } catch {
      return null;
    }
  }

  function activity(source, interval, { showOffsets = false, label = "" } = {}) {
    const name = source.activityKind === "extra-run" ? `Extra Run ${source.extraIndex + 1}`
      : source.mode === "competition" ? source.eventName || "Competition" : "Training";
    const kind = source.mode === "competition" && name !== "Competition" ? "Competition · " : "";
    const track = getTrack(source.trackId)?.name || "Track unavailable";
    const meeting = source.meetingName ? ` · ${source.meetingName}` : "";
    const prefix = `${label}${kind}${name}${meeting} at ${track}`;
    if (!interval) return `${prefix}${source.date ? ` · ${formatVisitDate(source.date)}` : ""}`;
    const start = localEndpoint(interval.startMs, interval.timeZone);
    const end = localEndpoint(interval.endMs, interval.timeZone);
    const offsets = showOffsets || start?.offset !== end?.offset || Boolean(start?.occurrence || end?.occurrence);
    const time = endpoint => endpoint
      ? endpoint.time.replace(/\.000$/, "").replace(/(\.\d*?[1-9])0+$/, "$1") +
        (offsets ? ` (UTC${endpoint.offset})` : "")
      : "Local time unavailable";
    const date = start?.date || source.date;
    const finishDate = end && end.date !== date ? `${formatVisitDate(end.date)} ` : "";
    return `${prefix}${date ? ` · ${formatVisitDate(date)}` : ""} · ${time(start)}–${finishDate}${time(end)}`;
  }

  function pair(conflict, label = () => "") {
    const { first, second, firstInterval, secondInterval, overlapStartMs, overlapEndMs } = conflict;
    const a = localEndpoint(firstInterval?.startMs, firstInterval?.timeZone);
    const b = localEndpoint(secondInterval?.startMs, secondInterval?.timeZone);
    const showOffsets = Boolean(a && b && a.offset !== b.offset);
    const firstText = activity(first, firstInterval, { showOffsets, label: label(first) });
    const secondText = activity(second, secondInterval, { showOffsets, label: label(second) });
    const overlap = `${(overlapEndMs - overlapStartMs) / 1000} s overlap`;
    return { firstText, secondText, overlap };
  }

  function rejection(error, operation) {
    if (error?.commitState !== "NOT_COMMITTED" ||
        !["TIME_CONFLICT", "TIME_COVERAGE_UNAVAILABLE"].includes(error.code)) return "";
    const details = error.result;
    const lines = (details?.conflicts ?? []).map(item => {
      const { firstText, secondText, overlap } = pair(item);
      return `${firstText} overlaps ${secondText} (${overlap}).`;
    });
    for (const item of details?.diagnostics ?? []) {
      lines.push(`Unable to verify time conflict for ${activity(item.source)}. Overlap cannot be excluded.`);
    }
    const reason = error.code === "TIME_CONFLICT" ? "The backup contains overlapping activities." : "Time coverage could not be verified.";
    return [`${operation} rejected. ${reason}`, ...lines, "Existing records were not changed."].join("\n");
  }

  return Object.freeze({ activity, pair, rejection });
}

export function todayString() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function formatVisitDate(date, startTime = "") {
  const match = typeof date === "string" && date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return date || "Date unknown";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  if (!months[Number(match[2]) - 1]) return date;
  const formatted = Number(match[3]) + " " + months[Number(match[2]) - 1] + " " + match[1];
  return startTime ? formatted + " at " + startTime : formatted;
}

export function formatTrainingVisitDate(record, utcTime) {
  const date = formatVisitDate(record.date);
  const time = utcTime.read(record);
  if (time.status === "untimed") return date;
  if (time.status !== "ok") return `${date} · Training time unavailable`;
  const end = utcTime.finish(time.startTimeUtc, time.durationSeconds, time.timeZone);
  if (end.status !== "ok") return `${date} · Training time unavailable`;
  const start = utcTime.select(time.date, time.startTime, time.timeZone);
  const startOffset = start.status === "fold"
    ? start.candidates.find(candidate => candidate.utc === time.startTimeUtc)?.offset
    : start.offset;
  const labelOffset = startOffset && (start.status === "fold" || end.occurrence || startOffset !== end.offset);
  const clock = (value, offset) => value.slice(0, 5) + (labelOffset ? ` (UTC${offset})` : "");
  const day = end.dayOffset ? ` (${end.dayOffset > 0 ? "+" : ""}${end.dayOffset})` : "";
  return `${date} from ${clock(time.startTime, startOffset)} to ${clock(end.finishTime, end.offset)}${day}`;
}

export function formatDistance(metres) {
  if (typeof metres === "bigint" || (Number.isSafeInteger(metres) && metres >= 0)) {
    const hundredths = ((typeof metres === "bigint" ? metres : BigInt(metres)) + 5n) / 10n;
    const whole = hundredths / 100n;
    const fraction = new Intl.NumberFormat(undefined, { minimumIntegerDigits: 2, useGrouping: false });
    const formatted = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      .formatToParts(whole).map(part => part.type === "fraction" ? fraction.format(hundredths % 100n) : part.value).join("");
    return formatted + " km";
  }
  if (Number.isNaN(metres)) return "Distance total unavailable";
  const km = Number(metres || 0) / 1000;
  return `${km.toLocaleString(undefined, {
    minimumFractionDigits:2,
    maximumFractionDigits:2
  })} km`;
}

function formatDuration(minutes) {
  const totalMinutes = Number(minutes || 0);
  const hours = Math.floor(totalMinutes / 60);
  const remainingMinutes = totalMinutes % 60;

  return `${String(hours).padStart(2, "0")}:${String(remainingMinutes).padStart(2, "0")}`;
}

export function formatDurationSeconds(totalSeconds) {
  const seconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(remainingSeconds).padStart(2, "0")}`;
}

export function formatTrainingRecordDuration(record) {
  const seconds = readTrainingDurationSeconds(record);
  if (seconds === null) return "unknown";
  const [hours, minutes, remainder] = formatDurationSeconds(seconds).split(":");
  return Number(hours) ? `${Number(hours)}:${minutes}:${remainder}` : `${Number(minutes)}:${remainder}`;
}

export function competitionEventPresentation(visit, competitionTime) {
  return (visit.events || []).map((event, originalIndex) => {
    const time = competitionTime.readEventTime(visit, event);
    const group = time.status === "ok" ? 0 : event.startTime ? 1 : 2;
    return { event, originalIndex, group, utc: time.utc };
  }).sort((left, right) => left.group - right.group ||
    (left.group === 0 ? left.utc.localeCompare(right.utc) : 0) ||
    left.originalIndex - right.originalIndex);
}

export function formatCompetitionEvent(event, visit, competitionTime) {
  let clock = event.startTime?.replace(/^(\d{2}:\d{2}):00$/, "$1");
  if (clock && competitionTime) {
    const saved = competitionTime.readEventTime(visit, event);
    if (saved.status === "ok" && event.startTimeUtc) {
      const resolution = competitionTime.resolveEventStart(visit.date, event.startTime, saved.timeZone);
      const occurrence = resolution.candidates?.find(candidate => candidate.utc === saved.utc);
      if (occurrence) clock += ` (UTC${occurrence.offset})`;
    } else if (saved.status === "unresolved") {
      clock += " (venue time unresolved)";
    }
  }
  const result = `${event.eventName || "Event not recorded"}: ${event.result || "Result not recorded"}`;
  return clock ? `${clock} - ${result}` : result;
}
