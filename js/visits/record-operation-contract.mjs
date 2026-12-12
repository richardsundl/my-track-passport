/** Require the committed/published result contract shared by D4 page operations. */
export function requireCommittedCachePublished(result, operation) {
  if (result?.commitState === "COMMITTED" && result.cachePublished === true) return result;
  const commitState = ["NOT_COMMITTED", "COMMITTED", "UNKNOWN"].includes(result?.commitState) ? result.commitState : "UNKNOWN";
  const code = commitState === "COMMITTED" ? "COMMITTED_CACHE_STALE" : commitState === "UNKNOWN" ? "COMMIT_UNKNOWN" : "OPERATION_NOT_COMMITTED";
  const message = commitState === "COMMITTED"
    ? `${operation} was committed, but its Cache snapshot was not confirmed as published.`
    : commitState === "UNKNOWN"
      ? `${operation} outcome is unknown and requires inspection; do not retry.`
      : `${operation} was not committed.`;
  throw Object.assign(new Error(message), { code, commitState, ...(commitState === "UNKNOWN" ? {} : { committed: commitState === "COMMITTED" }) });
}

/** Publish a successful managed Visit transition into the existing dual-readiness barrier. */
export function completeD4VisitOperation({ result, operation, controller, readinessBarrier } = {}) {
  requireCommittedCachePublished(result, operation);
  try {
    if (!controller || typeof controller.getState !== "function" || !readinessBarrier || typeof readinessBarrier.updateVisitState !== "function") {
      throw Object.assign(new Error(`${operation} committed, but the existing Visit readiness boundary is unavailable.`), { code: "COMMITTED_READINESS_UNAVAILABLE" });
    }
    const visitState = controller.getState();
    if (visitState?.status !== "READY") throw Object.assign(new Error(`${operation} committed and Cache was published, but the managed Controller is not READY.`), { code: "COMMITTED_VISIT_NOT_READY" });
    return readinessBarrier.updateVisitState(visitState);
  } catch (cause) {
    if (cause?.commitState === "COMMITTED") throw cause;
    throw Object.assign(new Error(`${operation} committed and Cache was published, but readiness integration failed. Do not repeat the operation.`, { cause }), { code: cause?.code || "COMMITTED_READINESS_UPDATE_FAILED", commitState: "COMMITTED", committed: true, result });
  }
}

/** Separate Visit-only backup actions from Track-dependent record/directory actions. */
export function getD4ActionAvailability({ visitStatus, trackStatus, recoveryInProgress = false, commitReviewRequired = false, canMutate = false, backupEnabled = true } = {}) {
  const visitReady = visitStatus === "READY" && !recoveryInProgress && !commitReviewRequired;
  const combinedReady = visitReady && trackStatus === "READY";
  return Object.freeze({
    exportEnabled: visitReady && backupEnabled,
    importEnabled: visitReady && backupEnabled && canMutate,
    trackDependentEnabled: combinedReady && canMutate,
    directoryEnabled: combinedReady,
    visitedFilterEnabled: combinedReady
  });
}
