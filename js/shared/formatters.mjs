import { calculateTrainingFinish, parseTrainingClock, readTrainingDurationSeconds } from "../visits/visit-domain.mjs";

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

function formatClockMinutes(seconds) {
  const hour = Math.floor(seconds / 3600);
  const minute = Math.floor(seconds / 60) % 60;
  return [hour, minute].map(unit => String(unit).padStart(2, "0")).join(":");
}

export function formatTrainingVisitDate(record) {
  const start = parseTrainingClock(record.startTime);
  if (start === null) return formatVisitDate(record.date);
  const end = calculateTrainingFinish(record.startTime, readTrainingDurationSeconds(record));
  if (!end) return formatVisitDate(record.date, formatClockMinutes(start));
  const formattedDate = formatVisitDate(record.date);
  const offset = end.crossesDay ? ` (+${end.dayOffset})` : "";
  return `${formattedDate} from ${formatClockMinutes(start)} to ${formatClockMinutes(end.finishSecondsOfDay)}${offset}`;
}

export function formatDistance(metres) {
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
  if (record.durationSeconds != null) {
    const seconds = Math.max(0, Math.floor(Number(record.durationSeconds) || 0));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainingSeconds = String(seconds % 60).padStart(2, "0");
    return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${remainingSeconds}` : `${minutes}:${remainingSeconds}`;
  }
  if (record.durationMinutes == null) return "unknown";
  const totalMinutes = Math.max(0, Math.floor(Number(record.durationMinutes) || 0));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:00` : `${minutes}:00`;
}

export function formatWarmupRecordDuration(record) {
  if (record.warmupDurationSeconds != null) return formatDurationSeconds(record.warmupDurationSeconds);
  return typeof record.warmupDurationMinutes === "number" && Number.isFinite(record.warmupDurationMinutes) && record.warmupDurationMinutes >= 0
    ? formatDuration(record.warmupDurationMinutes)
    : "Not recorded";
}

export function formatCompetitionEvent(event) {
  return `${event.startTime || "unknown start time"} - ${event.eventName || "Event not recorded"}: ${event.result || "Result not recorded"}`;
}
