import { sumExtraRunDistance } from "./extra-run-domain.mjs";
import { getVisitMode, getVisitRoles } from "./visit-domain.mjs";

const isTrainingParticipant = record => getVisitMode(record) === "training" && getVisitRoles(record).includes("participant");

function competitionEvents(record) {
  if (getVisitMode(record) !== "competition" || !getVisitRoles(record).includes("athlete")) return [];
  return Array.isArray(record.events) ? record.events : [];
}

export function calculateStatistics(records) {
  const extraDistance = sumExtraRunDistance(records.filter(record =>
    getVisitMode(record) === "competition" && getVisitRoles(record).includes("athlete")));

  let trainingDistance = extraDistance;
  let competitionDistance = 0n;
  for (const record of records) {
    if (isTrainingParticipant(record)) trainingDistance += BigInt(record.distanceMetres);
    competitionDistance += recordCompetitionDistance(record);
  }
  return {trainingDistance, competitionDistance, totalDistance: trainingDistance + competitionDistance};
}

export function recordCompetitionDistance(record) {
  return competitionEvents(record).reduce((sum, item) => sum + BigInt(item.distanceMetres), 0n);
}

export function summarizeTrackVisits(records) {
  const trainingCount = records.filter(record => getVisitMode(record) === "training").length;
  const competitionCount = records.filter(record => getVisitMode(record) === "competition").length;

  const { trainingDistance, competitionDistance, totalDistance } =
    calculateStatistics(records);

  return { trainingCount, competitionCount, trainingDistance, competitionDistance, totalDistance };
}

export function countVisitedTracks(records) {
  return new Set(records.map(record => record.trackId)).size;
}
