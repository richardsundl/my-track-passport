import { getVisitMode, getVisitRoles } from "./visit-domain.mjs";

export function calculateStatistics(records) {
  const trainingDistance = records.reduce((sum, record) => {
    if (getVisitMode(record) === "training" && getVisitRoles(record).includes("participant")) {
      return sum + Number(record.distanceMetres || 0);
    }

    if (getVisitMode(record) === "competition" && getVisitRoles(record).includes("athlete") && record.warmupOnTrack) {
      return sum + Number(record.warmupDistanceMetres || 0);
    }

    return sum;
  }, 0);

  const competitionDistance = records.reduce((sum, record) => sum + recordCompetitionDistance(record), 0);

  const totalDistance = trainingDistance + competitionDistance;

  return { trainingDistance, competitionDistance, totalDistance };
}

export function recordCompetitionDistance(record) {
  if (getVisitMode(record) !== "competition" || !getVisitRoles(record).includes("athlete")) return 0;
  return Array.isArray(record.events)
    ? record.events.reduce((sum, item) => sum + Number(item.distanceMetres || 0), 0)
    : 0;
}

export function summarizeTrackVisits(records) {
  const trainingCount = records.filter(record => getVisitMode(record) === "training").length;
  const competitionCount = records.filter(record => getVisitMode(record) === "competition").length;

  const { trainingDistance, competitionDistance, totalDistance } =
    calculateStatistics(records);

  const trainingDuration = records.reduce((sum, record) => {
    if (getVisitMode(record) === "training" && getVisitRoles(record).includes("participant")) {
      return sum + (record.durationSeconds != null ? Number(record.durationSeconds) : Number(record.durationMinutes || 0) * 60);
    }

    if (getVisitMode(record) === "competition" && getVisitRoles(record).includes("athlete") && record.warmupOnTrack) {
      return sum + (record.warmupDurationSeconds != null ? Number(record.warmupDurationSeconds) : Number(record.warmupDurationMinutes ?? 0) * 60);
    }

    return sum;
  }, 0);
  return { trainingCount, competitionCount, trainingDistance, competitionDistance, totalDistance, trainingDuration };
}

export function countVisitedTracks(records) {
  return new Set(records.map(record => record.trackId)).size;
}
