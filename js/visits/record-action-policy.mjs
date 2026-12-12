import { getD4ActionAvailability } from "./record-operation-contract.mjs";

/** Central page-action policy. `forceDisabled` is an authoritative override, never an enable bypass. */
export function getD5ActionAvailability({
  visitStatus,
  trackStatus,
  forceDisabled = false,
  pageBusy = false,
  cacheTrusted = true,
  recoveryInProgress = false,
  commitReviewRequired = false,
  canMutate = false,
  backupEnabled = true
} = {}) {
  const allowed = !forceDisabled && !pageBusy && cacheTrusted && !commitReviewRequired;
  if (!allowed) return Object.freeze({ exportEnabled: false, importEnabled: false, trackDependentEnabled: false, directoryEnabled: false, visitedFilterEnabled: false });
  return getD4ActionAvailability({
    visitStatus,
    trackStatus,
    recoveryInProgress,
    commitReviewRequired,
    canMutate: Boolean(canMutate),
    backupEnabled: Boolean(backupEnabled)
  });
}
