import { createBackupEnvelope, parseAndValidateBackupText as parseBackup } from "./backup-format.mjs";
import { migrateVisitRecords, validateVisitRecords } from "./visit-domain.mjs";
import { requireCommittedCachePublished } from "./record-operation-contract.mjs";
import { getD5ActionAvailability } from "./record-action-policy.mjs";
import { todayString } from "../shared/formatters.mjs";

export const D4_BACKUP_OPERATIONS_ENABLED = true;
export function parseAndValidateBackupText(text, validate = validateVisitRecords) {
  return parseBackup(text, { migrate: migrateVisitRecords, validate });
}

export function createBackupUi({ formatConflictRejection, getValidateRecords, getRecordApi, getSourceState, getTrackStatus, makeId,
  requireVisitRecordsReady, getVisitRecordsState, isVisitRecordsReady, isRecoveryInProgress,
  isRecoveryReviewRequired, refreshMigrationControls, setVisitStatusMessage,
  setVisitRecordActionsEnabled, updateAllViews }) {
  let importInProgress = false;

  async function exportBackup() {
    const d3UiApi = getRecordApi();
    if (!D4_BACKUP_OPERATIONS_ENABLED || !requireVisitRecordsReady("Export", true, { requiresTracks: false })) return;
    const button = document.querySelector(".backup-section button");
    if (button?.disabled) return;
    if (button) button.disabled = true;
    setVisitRecordActionsEnabled(true);
    try {
      let timeout;
      const abortController = new AbortController();
      const snapshotPromise = d3UiApi.getExportSnapshot({ signal: abortController.signal });
      const snapshot = await Promise.race([snapshotPromise, new Promise((_, reject) => { timeout = setTimeout(() => { abortController.abort(); reject(Object.assign(new Error("Export could not obtain a trusted committed snapshot before the bounded wait expired."), { code: "EXPORT_SNAPSHOT_TIMEOUT" })); }, 5000); })]).finally(() => clearTimeout(timeout));
      const backupData = createBackupEnvelope(snapshot);
      const json = JSON.stringify(backupData, null, 2);
      const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      const now = new Date();
      const link = document.createElement("a");
      link.href = url;
      link.download = `my-track-passport-backup-${todayString()}-${String(now.getHours()).padStart(2, "0")}-${String(now.getMinutes()).padStart(2, "0")}.json`;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      alert("Backup exported successfully!");
      const savedBackup = document.getElementById("migration-backup-saved"); if (getSourceState().kind === "LOCAL_PRIMARY" && savedBackup) savedBackup.disabled = false; refreshMigrationControls();
    } catch (error) {
      setVisitStatusMessage(`Export was not completed. ${error?.message || "A trusted snapshot was unavailable."}`);
      console.error("Visit Records export failed:", error);
    } finally {
      if (button && isVisitRecordsReady() && !isRecoveryInProgress() && !isRecoveryReviewRequired() && !d3UiApi?.getOperationState().paused) button.disabled = false;
      setVisitRecordActionsEnabled(true);
    }
  }

  async function importBackup(event) {
    const d3UiApi = getRecordApi();
    if (!D4_BACKUP_OPERATIONS_ENABLED) { if (event?.target) event.target.value = ""; alert("Import is disabled in this integration build."); return; }
    if (!requireVisitRecordsReady("Import", true, { requiresTracks: false })) {
      if (event?.target) event.target.value = "";
      return;
    }
    const file = event.target.files[0];

    if (!file) return;
    if (importInProgress) return;
    importInProgress = true;
    event.target.disabled = true;
    const importButton = document.getElementById("import-backup-button");
    if (importButton) importButton.disabled = true;
    let pageOperationToken = null;

    try {
      pageOperationToken = d3UiApi.beginPageOperation("IMPORTING");
      // Read the selected JSON file
      const text = await file.text();

      // Share the same version compatibility, migration and validation path as recovery.
      const backupData = parseAndValidateBackupText(text, getValidateRecords?.());

      // Capture the exact dataset revision the user is about to confirm.
      const importTicket = d3UiApi.prepareImport(backupData.visitRecords, pageOperationToken);
      const confirmed = confirm(
        `This backup contains ${backupData.visitRecords.length} visit records.\n\n` +
        "Importing will replace ALL your current visit records.\n\n" +
        "Have you exported your current data and do you want to continue?"
      );

      if (!confirmed) { d3UiApi.cancelImport(importTicket); return; }
      const result = await d3UiApi.commitConfirmedImport(importTicket, `normal-import-${makeId()}`, pageOperationToken);
      requireCommittedCachePublished(result, "Import");
      try {
        updateAllViews();
        alert(`Import successful!\n${result.recordCount} visit records restored.`);
      } catch (uiError) {
        d3UiApi.markUiRenderingFailure(uiError);
        setVisitStatusMessage("The backup was saved, but the page could not finish refreshing. Do not import it again; refresh the page after reviewing the saved data.");
        console.error("Import committed but UI refresh failed:", uiError);
      }

    } catch (error) {
      if (error?.commitState === "UNKNOWN" || error?.commitState === "COMMITTED") {
        setVisitStatusMessage(`Import outcome ${error.commitState} requires review. Do not retry or roll back; inspect stored data before continuing. ${error.message || ""}`);
      } else alert(formatConflictRejection?.(error, "Import") || ("Import failed: " + error.message));

    } finally {
      // Allow the same file to be selected again
      event.target.value = "";
      if (pageOperationToken) d3UiApi.endPageOperation(pageOperationToken);
      importInProgress = false;
      setVisitRecordActionsEnabled(true);
      event.target.disabled = !getD5ActionAvailability({ visitStatus: getVisitRecordsState().status, trackStatus: getTrackStatus(), cacheTrusted: d3UiApi?.getOperationState().integrity.trusted, pageBusy: false, canMutate: Boolean(d3UiApi?.canMutate()), backupEnabled: D4_BACKUP_OPERATIONS_ENABLED }).importEnabled;
      if (importButton) importButton.disabled = event.target.disabled;
    }
  }

  return { exportBackup, importBackup, isImportInProgress: () => importInProgress };
}
