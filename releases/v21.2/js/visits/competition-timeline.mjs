import { competitionEventPresentation, formatCompetitionEvent, formatDistance, formatDurationSeconds } from "../shared/formatters.mjs";
import { parseUtc } from "../shared/time-zone.mjs";
import { sumExtraRunDistance } from "./extra-run-domain.mjs";
import { recordCompetitionDistance } from "./statistics.mjs";
import { getVisitRoles, resolveEventConfiguration } from "./visit-domain.mjs";

export function competitionActivityTimeline(visit, time) {
  const events = competitionEventPresentation(visit, time).map(item => {
    const field = resolveEventConfiguration(item.event)?.type === "field";
    const start = item.group === 0 ? parseUtc(item.utc) : null;
    const occupied = start !== null && !field ? time.readEventInterval(visit, item.event) : null;
    const end = field ? start : occupied?.status === "ok" ? start + occupied.milliseconds : null;
    return { ...item, start, end, field, priority: field ? 2 : 0,
      text: formatCompetitionEvent(item.event, visit, time) };
  });
  const references = events.filter(item => item.start !== null && item.end !== null);
  let earliest = Infinity;
  let latest = -Infinity;
  const fieldStarts = new Set();
  for (const reference of references) {
    earliest = Math.min(earliest, reference.start);
    latest = Math.max(latest, reference.end);
    if (reference.field) fieldStarts.add(reference.start);
  }
  let unavailable = false;
  const extras = [];
  for (const [originalIndex, run] of (visit.extraRuns ?? []).entries()) {
    const interval = time.readExtraInterval(visit, run);
    if (interval.status === "skipped") continue;
    if (interval.status !== "ok") { unavailable = true; continue; }
    if (!references.length) continue;
    const start = parseUtc(interval.utc);
    const end = start + interval.milliseconds;
    let category;
    if (fieldStarts.has(start)) category = earliest < start ? "Recovery" : "Warm Up";
    else if (end <= earliest) category = "Warm Up";
    else if (start >= latest) category = "Cool Down";
    else category = "Recovery";
    extras.push({ start, originalIndex, group: 0, priority: 1, run, category,
      text: `${run.startTime.slice(0, 5)} – ${category}: ${formatDistance(run.distanceMetres)} – ${formatDurationSeconds(run.durationSeconds)}` });
  }
  const entries = [...events, ...extras].sort((a, b) => a.group - b.group ||
    (a.group === 0 ? a.start - b.start || a.priority - b.priority : 0) ||
    a.originalIndex - b.originalIndex);
  return { entries, unavailable };
}

export function appendCompetitionSummary(parent, visit, time) {
  const meeting = document.createElement("strong");
  meeting.className = "history-meeting-name";
  meeting.textContent = visit.eventName || "Name not recorded";
  parent.append(meeting);
  const { entries, unavailable } = competitionActivityTimeline(visit, time);
  const appendLine = (text, style) => {
    const line = document.createElement("div");
    line.className = style;
    line.textContent = text;
    parent.append(line);
  };
  for (const entry of entries) appendLine(entry.text, entry.run ? "extra-activity" : "competition-activity");
  if (unavailable) appendLine("Extra Running time unavailable", "extra-activity");
  if (getVisitRoles(visit).includes("athlete")) {
    appendLine(`Competition distance: ${formatDistance(recordCompetitionDistance(visit))}`, "competition-distance-summary");
    if (visit.extraRuns?.length) appendLine(`Other Distance: ${formatDistance(sumExtraRunDistance([visit]))}`, "other-distance-summary");
  }
}
