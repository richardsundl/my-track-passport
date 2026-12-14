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

  if (extraDistance === 0n) {
    const trainingDistance = records.reduce((sum, record) =>
      isTrainingParticipant(record) ? sum + Number(record.distanceMetres || 0) : sum, 0);
    const competitionDistance = records.reduce((sum, record) => sum + recordCompetitionDistance(record), 0);
    return { trainingDistance, competitionDistance, totalDistance: trainingDistance + competitionDistance };
  }

  let training = extraDistance;
  let competition = 0n;
  for (const record of records) {
    if (isTrainingParticipant(record)) training = addSupportedMetres(training, record.distanceMetres ?? 0);
    for (const event of competitionEvents(record)) competition = addSupportedMetres(competition, event.distanceMetres);
  }

  return {
    trainingDistance: preferNumber(training),
    competitionDistance: preferNumber(competition),
    totalDistance: training === null || competition === null ? NaN : preferNumber(training + competition)
  };
}

function addSupportedMetres(sum, metres) {
  return sum === null || !Number.isSafeInteger(metres) ? null : sum + BigInt(metres);
}

function preferNumber(metres) {
  if (metres === null) return NaN;
  return metres <= BigInt(Number.MAX_SAFE_INTEGER) && metres >= BigInt(Number.MIN_SAFE_INTEGER)
    ? Number(metres) : metres;
}

export function recordCompetitionDistance(record) {
  return competitionEvents(record).reduce((sum, item) => sum + Number(item.distanceMetres || 0), 0);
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
