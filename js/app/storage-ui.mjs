import { completeD4VisitOperation } from "../visits/record-operation-contract.mjs";
import { getD5ActionAvailability } from "../visits/record-action-policy.mjs";
import { withPageOperationToken } from "../visits/page-operation-token.mjs";
import { migrateVisitRecords } from "../visits/visit-domain.mjs";
import { D4_BACKUP_OPERATIONS_ENABLED, parseAndValidateBackupText } from "../visits/backup-ui.mjs";

export function createStorageUi({ makeId, formatConflictRejection, isPageMutationBusy, isImportInProgress, getTrackCount,
  areRecordsUiReady, setRecordsUiReady, applyApplicationReadiness, updateAllViews }) {
  let d2Runtime, d3UiApi, storageInitialisationController, applicationReadinessBarrier;
  let storageInitialisationFailure = null;
  let storageCheckUiFailed = false;
  let recoveryInProgress = false;
  let recoveryCommittedButUiFailed = false;
  let recoveryUnavailableReason = "";
  let currentIndexedDBRecoveryCapture = null;
  let preparedIndexedDBRestore = null;

  function connect({ runtime, uiApi, readiness }) {
    d2Runtime = runtime;
    d3UiApi = uiApi;
    storageInitialisationController = runtime.controller;
    applicationReadinessBarrier = readiness;
  }

  function getVisitRecordsState() {
    if (storageInitialisationController) return storageInitialisationController.getState();
    if (storageInitialisationFailure) return { status: "ERROR", error: storageInitialisationFailure, recordCount: null };
    return { status: "UNINITIALISED", error: null, recordCount: null };
  }

  function isVisitRecordsReady() {
    return getVisitRecordsState().status === "READY";
  }

  function isRecoverableVisitRecordsError(error) {
    return ["INVALID_JSON", "INVALID_STORED_STRUCTURE", "INITIALIZATION_VALIDATION_FAILED"].includes(error?.code);
  }

  function setVisitStatusMessage(message) {
    const target = document.getElementById("visit-data-status-message");
    if (target) target.textContent = message;
  }

  function clearRecoveryControls() {
    document.getElementById("visit-recovery-controls")?.replaceChildren();
  }

  function renderRestoreEntry() {
    const container = document.getElementById("visit-recovery-controls");
    if (!D4_BACKUP_OPERATIONS_ENABLED || !container || recoveryInProgress || recoveryUnavailableReason || !isRecoverableVisitRecordsError(getVisitRecordsState().error)) {
      clearRecoveryControls();
      return;
    }
    container.replaceChildren();
    const button = document.createElement("button");
    button.type = "button";
    button.id = "restore-visit-records-button";
    button.textContent = "Restore from Backup";
    button.disabled = !d3UiApi?.canCoordinateWrites();
    if (button.disabled) setVisitStatusMessage("Restore is available only when this browser supports the required shared Web Locks; no storage changes were made.");
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.id = "restore-visit-records-file";
    input.hidden = true;
    button.addEventListener("click", () => {
      if (recoveryInProgress) return;
      recoveryInProgress = true;
      button.disabled = true;
      setVisitStatusMessage("Select a valid My Track Passport backup to restore Visit Records.");
      input.click();
    });
    const releaseCancelledSelection = () => {
      if (!recoveryInProgress) return;
      recoveryInProgress = false;
      input.value = "";
      renderVisitRecordsState(getVisitRecordsState());
    };
    input.addEventListener("cancel", releaseCancelledSelection);
    input.addEventListener("change", () => {
      if (!input.files || !input.files.length) {
        releaseCancelledSelection();
        return;
      }
      handleRestoreBackupFile(input).catch(error => handleRestoreFailure(error));
    }, { once: true });
    container.append(button, input);
  }

  function renderIndexedDBRecoveryEntry() {
    const source = d2Runtime?.getSourceState?.();
    const container = document.getElementById("visit-recovery-controls");
    if (!container || source?.kind !== "RECOVERY_REQUIRED") return;
    container.replaceChildren();
    const panel = document.createElement("section"); panel.id = "indexeddb-recovery-panel";
    panel.style.cssText = "margin:.75rem auto;max-width:44rem;padding:1rem;border:1px solid #b76b00;border-radius:.5rem;background:#fff8e8;text-align:left";
    const heading = document.createElement("h2"); heading.textContent = "Check storage and recover records";
    const explanation = document.createElement("p"); explanation.textContent = "The saved database needs review. No unverified records are shown or changed. Before replacing anything, the app will create a separate diagnostic file for you to save.";
    const status = document.createElement("p"); status.id = "indexeddb-recovery-status"; status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
    const inspectButton = document.createElement("button"); inspectButton.type = "button"; inspectButton.id = "inspect-indexeddb-recovery"; inspectButton.textContent = "Create diagnostic copy";
    const saveLabel = document.createElement("label"); saveLabel.style.display = "block";
    const saveAck = document.createElement("input"); saveAck.type = "checkbox"; saveAck.id = "indexeddb-diagnostic-saved"; saveAck.disabled = true;
    saveLabel.append(saveAck, document.createTextNode(" I have saved the separate diagnostic file somewhere safe."));
    const backupInput = document.createElement("input"); backupInput.type = "file"; backupInput.accept = ".json,application/json"; backupInput.id = "indexeddb-recovery-backup-file"; backupInput.hidden = true; backupInput.disabled = true;
    const choose = document.createElement("button"); choose.type = "button"; choose.id = "choose-indexeddb-recovery-backup"; choose.textContent = "Choose a valid backup"; choose.disabled = true;
    const preview = document.createElement("p"); preview.id = "indexeddb-recovery-preview";
    const replace = document.createElement("button"); replace.type = "button"; replace.id = "confirm-indexeddb-recovery"; replace.textContent = "Replace database records"; replace.disabled = true;
    const locksAvailable = Boolean(d3UiApi?.getCoordinatorStatus?.().webLocksAvailable);
    inspectButton.disabled = !locksAvailable || recoveryInProgress;
    if (!locksAvailable) status.textContent = "This browser cannot provide the shared write lock. Recovery is unavailable and no data has been changed.";
    inspectButton.addEventListener("click", async () => {
      inspectButton.disabled = true; recoveryInProgress = true; status.textContent = "Reading the current database and authority evidence…";
      try {
        const capture = await d3UiApi.captureIndexedDBRecovery();
        const bytes = new TextEncoder().encode(capture.json);
        const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(x => x.toString(16).padStart(2, "0")).join("");
        const parsed = JSON.parse(capture.json);
        if (hash !== capture.digest || parsed.kind !== "DIAGNOSTIC_ONLY" || parsed.diagnosticFormatVersion !== 1 || parsed.currentIndexedDBSnapshot?.records?.length !== capture.recordCount) throw new Error("The diagnostic file failed its content or digest check.");
        currentIndexedDBRecoveryCapture = capture; preparedIndexedDBRestore = null; choose.disabled = false; backupInput.disabled = false; saveAck.disabled = false;
        const blob = new Blob([capture.json], { type: "application/json" }); const url = URL.createObjectURL(blob);
        const link = document.createElement("a"); link.href = url; link.download = `my-track-passport-diagnostic-${new Date().toISOString().replace(/[:.]/g, "-")}.json`; link.click(); URL.revokeObjectURL(url);
        saveAck.checked = false; replace.disabled = true;
        status.textContent = `Diagnostic-only file generated and verified (${capture.recordCount} readable records; SHA-256 ${hash}). The app cannot confirm it was saved. Save it, then tick the box.`;
      } catch (error) { currentIndexedDBRecoveryCapture = null; status.textContent = `A complete diagnostic copy could not be prepared. Restore is paused. ${error?.message || "No data was replaced."}`; }
      finally { recoveryInProgress = false; inspectButton.disabled = !d3UiApi?.getCoordinatorStatus?.().webLocksAvailable; }
    });
    saveAck.addEventListener("change", () => { choose.disabled = !saveAck.checked || !currentIndexedDBRecoveryCapture; backupInput.disabled = !saveAck.checked || !currentIndexedDBRecoveryCapture; replace.disabled = !saveAck.checked || !preparedIndexedDBRestore; });
    choose.addEventListener("click", () => backupInput.click());
    backupInput.addEventListener("cancel", () => { backupInput.value = ""; status.textContent = "Backup selection cancelled. No database changes were made."; });
    backupInput.addEventListener("change", async () => {
      preparedIndexedDBRestore = null; replace.disabled = true;
      if (!backupInput.files?.length) return;
      try {
        const prepared = d3UiApi.prepareIndexedDBRestore(await backupInput.files[0].text());
        preparedIndexedDBRestore = prepared;
        preview.textContent = `Backup version ${prepared.version} contains ${prepared.recordCount} records. This will replace ${prepared.targetCount} records in the verified database. The confirmation expires at ${new Date(prepared.expiresAt).toLocaleTimeString("en-GB")}.`;
        replace.disabled = !saveAck.checked;
        status.textContent = "Backup was parsed and validated. Nothing has been written.";
      } catch (error) { status.textContent = `Backup was refused. No database records were changed. ${error?.message || "Select a supported valid backup."}`; }
    });
    replace.addEventListener("click", async () => {
      if (!preparedIndexedDBRestore || !saveAck.checked || !currentIndexedDBRecoveryCapture || recoveryInProgress) return;
      const p = preparedIndexedDBRestore;
      if (!confirm(`Replace all ${p.targetCount} records in this verified IndexedDB database with ${p.recordCount} records from the selected backup?\n\nThe separate diagnostic file must already be saved. This cannot be undone from this screen.`)) return;
      let pageToken = null; let restoreCommitted = false; let restoreCommandSubmitted = false; let terminalMessage = ""; recoveryInProgress = true; replace.disabled = true; inspectButton.disabled = true;
      status.textContent = "Restoring records and checking the committed database…";
      try {
        pageToken = d3UiApi.beginPageOperation("RESTORING");
        restoreCommandSubmitted = true;
        const result = await d3UiApi.executeIndexedDBRestore(p.ticket, `idb-restore-${makeId()}`, { confirmed: true, preRestoreBackupSavedConfirmed: true, pageToken });
        if (result.commitState !== "COMMITTED" || result.cachePublished !== true) throw Object.assign(new Error("Restore did not produce a verified committed Cache."), { commitState: result.commitState || "UNKNOWN" });
        restoreCommitted = true;
        currentIndexedDBRecoveryCapture = null; preparedIndexedDBRestore = null;
        const visit = storageInitialisationController.getState(); const readiness = applicationReadinessBarrier.updateVisitState(visit); applyApplicationReadiness(readiness);
        if (readiness.tracks.status === "READY") updateAllViews();
        terminalMessage = `Restore successful. ${result.recordCount} Visit Records were verified and are ready.`;
      } catch (error) {
        const state = restoreCommitted ? "COMMITTED" : ["NOT_COMMITTED", "COMMITTED", "UNKNOWN"].includes(error?.commitState) ? error.commitState : restoreCommandSubmitted ? "UNKNOWN" : "NOT_COMMITTED";
        if (state === "COMMITTED") { d3UiApi.markCommitReviewRequired(error, "COMMITTED"); terminalMessage = `The database was committed, but the page could not verify or display the result. Do not retry. Check storage before continuing. ${error?.message || ""}`; }
        else if (state === "UNKNOWN") { d3UiApi.markCommitReviewRequired(error, "UNKNOWN"); terminalMessage = `The restore result is unknown. Do not retry or roll back. Check storage before continuing. ${error?.message || ""}`; }
        else terminalMessage = formatConflictRejection?.(error, "Recovery") || `Restore was not committed. Existing database records were not replaced. ${error?.message || ""}`;
      } finally {
        if (pageToken) d3UiApi.endPageOperation(pageToken);
        recoveryInProgress = false;
        const current = storageInitialisationController.getState(); renderVisitRecordsState(current); setVisitRecordActionsEnabled(current.status === "READY" && !d3UiApi.getOperationState().paused);
        if (terminalMessage) setVisitStatusMessage(terminalMessage);
        inspectButton.disabled = !d3UiApi?.getCoordinatorStatus?.().webLocksAvailable;
      }
    });
    panel.append(heading, explanation, inspectButton, saveLabel, choose, backupInput, preview, replace, status); container.append(panel);
  }

  function renderLegacyMaintenanceEntry() {
    const container = document.getElementById("visit-recovery-controls");
    if (!container || recoveryInProgress || d2Runtime?.getSourceState()?.kind !== "LEGACY_MAINTENANCE_REQUIRED") return;
    container.replaceChildren();
    const button = document.createElement("button");
    button.type = "button";
    button.id = "legacy-maintenance-button";
    button.textContent = "Back up and update legacy Visit Records";
    button.disabled = !d3UiApi?.canCoordinateWrites();
    if (button.disabled) setVisitStatusMessage("Legacy maintenance is unavailable because this browser cannot provide the required shared Web Locks.");
    button.addEventListener("click", () => runLegacyMaintenance().catch(error => {
      setVisitStatusMessage(`Legacy maintenance did not complete. ${error?.message || "Unknown result."}`);
    }));
    container.append(button);
  }

  async function runLegacyMaintenance() {
    if (!D4_BACKUP_OPERATIONS_ENABLED || recoveryInProgress) return;
    const source = d2Runtime?.getSourceState();
    if (source?.kind !== "LEGACY_MAINTENANCE_REQUIRED" || typeof source.raw !== "string") return;
    let candidate;
    try {
      candidate = migrateVisitRecords(JSON.parse(source.raw));
      d2Runtime.validateRecords(candidate);
    } catch (error) {
      setVisitStatusMessage(`Legacy maintenance candidate is invalid. No data was written. ${error.message}`);
      return;
    }
    if (!confirm(`This legacy conversion will preserve the exact original Visit Records under the historical backup key before updating the main data. The existing historical backup will never be overwritten. Continue?`)) return;
    let pageOperationToken;
    try { pageOperationToken = d3UiApi.beginPageOperation("MAINTAINING"); }
    catch (error) { setVisitStatusMessage(`Legacy maintenance could not start. ${error?.message || "No data was written."}`); return; }
    return withPageOperationToken(d3UiApi, pageOperationToken, async () => {
      recoveryInProgress = true;
      setVisitStatusMessage("Preserving and verifying the original data before legacy maintenance…");
      setVisitRecordActionsEnabled(false);
      let result;
      try {
        result = await d3UiApi.maintainLegacy(candidate, source.raw, `legacy-maintenance-${makeId()}`, pageOperationToken);
        const readiness = completeD4VisitOperation({ result, operation: "Legacy maintenance", controller: storageInitialisationController, readinessBarrier: applicationReadinessBarrier });
        recoveryInProgress = false;
        try { applyApplicationReadiness(readiness); }
        catch (uiError) { throw Object.assign(new Error("Legacy maintenance committed, but the page could not finish rendering the current readiness state.", { cause: uiError }), { commitState: "COMMITTED", committed: true }); }
      } catch (error) {
        recoveryInProgress = false;
        const state = error?.commitState;
        if (state === "COMMITTED" || state === "UNKNOWN") {
          if (state === "COMMITTED") d3UiApi.markUiRenderingFailure(error);
          recoveryCommittedButUiFailed = true;
          setRecordsUiReady(false);
          document.body.dataset.visitUiState = "ERROR";
          setVisitRecordActionsEnabled(false);
          setVisitStatusMessage(`Legacy maintenance outcome requires review (${state}). The original backup was not removed. Do not retry; inspect storage before continuing.`);
        } else {
          renderVisitRecordsState(storageInitialisationController.getState());
          const verifiedBackup = error?.code === "LEGACY_PRIMARY_WRITE_FAILED" && error?.backupState === "VERIFIED";
          setVisitStatusMessage(verifiedBackup
            ? `The original data backup was saved and verified, but the primary Visit Records update was not committed. The backup was retained and the source data remains unchanged. ${error?.message || ""}`
            : `Legacy maintenance was not confirmed. ${error?.message || "The source was retained."}`);
        }
        console.error("Legacy Visit Records maintenance result:", error);
        return;
      }
      try {
        setVisitStatusMessage("Legacy Visit Records were backed up, verified and updated successfully.");
      } catch (uiError) {
        recoveryCommittedButUiFailed = true;
        recoveryInProgress = true;
        setRecordsUiReady(false);
        d3UiApi.markUiRenderingFailure(uiError);
        document.body.dataset.visitUiState = "ERROR";
        setVisitRecordActionsEnabled(false);
        setVisitStatusMessage("Legacy data was backed up and committed, but the page could not finish rendering. Do not retry; refresh and inspect the saved data.");
        console.error("Legacy maintenance committed but UI refresh failed:", uiError);
      }
    });
  }

  function makeRecoveryRawFilename() {
    const now = new Date();
    const pad = value => String(value).padStart(2, "0");
    return `my-track-passport-recovery-raw-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}.txt`;
  }

  function downloadOriginalVisitRecords(raw) {
    const blob = new Blob([raw], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = makeRecoveryRawFilename();
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function handleRestoreBackupFile(input) {
    if (!D4_BACKUP_OPERATIONS_ENABLED) { recoveryInProgress = false; renderVisitRecordsState(getVisitRecordsState()); return; }
    const file = input.files?.[0];
    if (!file) {
      recoveryInProgress = false;
      renderVisitRecordsState(getVisitRecordsState());
      return;
    }
    let backupData;
    try {
      backupData = parseAndValidateBackupText(await file.text(), d2Runtime.validateRecords);
    } catch (error) {
      recoveryInProgress = false;
      input.value = "";
      renderVisitRecordsState(getVisitRecordsState());
      setVisitStatusMessage(`Restore was not started. ${error.message} The saved Visit Records were not written.`);
      return;
    }

    let originalRaw;
    try {
      originalRaw = window.localStorage.getItem("visitRecords");
    } catch (cause) {
      recoveryUnavailableReason = "The original Visit Records could not be read for safekeeping. Refresh the page; Restore from Backup is unavailable.";
      recoveryInProgress = false;
      renderVisitRecordsState(getVisitRecordsState());
      setVisitStatusMessage(recoveryUnavailableReason);
      return;
    }
    if (originalRaw === null) {
      recoveryUnavailableReason = "The original visitRecords key is missing. This recovery route cannot safely replace it. Refresh the page.";
      recoveryInProgress = false;
      renderVisitRecordsState(getVisitRecordsState());
      setVisitStatusMessage(recoveryUnavailableReason);
      return;
    }

    clearRecoveryControls();
    setVisitStatusMessage(`Backup contains ${backupData.visitRecords.length} Visit Records. The app will request a plain-text copy of the exact existing visitRecords value before replacement.`);
    const controls = document.getElementById("visit-recovery-controls");
    const downloadButton = document.createElement("button");
    downloadButton.type = "button";
    downloadButton.textContent = "Download original data copy (.txt)";
    const acknowledgement = document.createElement("label");
    acknowledgement.style.display = "block";
    acknowledgement.style.marginTop = ".75rem";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.disabled = true;
    const acknowledgementText = document.createTextNode(" I confirm that I have saved the downloaded original data copy.");
    acknowledgement.append(checkbox, acknowledgementText);
    const replaceButton = document.createElement("button");
    replaceButton.type = "button";
    replaceButton.textContent = "Replace all Visit Records";
    replaceButton.disabled = true;
    if (!d3UiApi?.canCoordinateWrites()) setVisitStatusMessage("Restore candidate is valid, but replacement requires shared Web Locks. No data was written.");
    let downloadRequested = false;
    downloadButton.addEventListener("click", () => {
      if (downloadRequested) return;
      try {
        downloadOriginalVisitRecords(originalRaw);
        downloadRequested = true;
        checkbox.disabled = false;
        downloadButton.disabled = true;
        setVisitStatusMessage("The browser download was requested; the app cannot verify whether it was saved. Confirm only after saving the .txt original data copy.");
      } catch (error) {
        setVisitStatusMessage(`Could not request the original data copy download: ${error.message}`);
      }
    });
    checkbox.addEventListener("change", () => { replaceButton.disabled = !d3UiApi?.canCoordinateWrites() || !downloadRequested || !checkbox.checked; });
    replaceButton.addEventListener("click", async () => {
      if (recoveryCommittedButUiFailed || !downloadRequested || !checkbox.checked || !recoveryInProgress) return;
      const confirmed = confirm(`This backup contains ${backupData.visitRecords.length} Visit Records.\n\nThis will replace ALL current Visit Records; it will not merge them. Have you saved the original .txt data copy and do you want to continue?`);
      if (!confirmed) {
        recoveryInProgress = false;
        input.value = "";
        renderVisitRecordsState(getVisitRecordsState());
        return;
      }
      downloadButton.disabled = true;
      checkbox.disabled = true;
      replaceButton.disabled = true;
      setVisitStatusMessage("Restoring Visit Records. Keep this page open until the result is shown.");
      let result;
      let pageOperationToken = null;
      try {
        pageOperationToken = d3UiApi.beginPageOperation("RESTORING");
        result = await d3UiApi.restoreFromError(backupData.visitRecords, originalRaw, `error-restore-${makeId()}`, pageOperationToken);
        const readiness = completeD4VisitOperation({ result, operation: "Restore", controller: storageInitialisationController, readinessBarrier: applicationReadinessBarrier });
        recoveryInProgress = false;
        try { applyApplicationReadiness(readiness); }
        catch (uiError) { throw Object.assign(new Error("The backup was committed and Cache was published, but the page could not finish rendering the current readiness state.", { cause: uiError }), { commitState: "COMMITTED", committed: true }); }
        input.value = "";
      } catch (error) {
        if (error?.commitState === "COMMITTED") d3UiApi.markUiRenderingFailure(error);
        handleRestoreFailure(error);
        return;
      } finally { if (pageOperationToken) d3UiApi.endPageOperation(pageOperationToken); }
      alert(`Restore successful. ${result.recordCount} Visit Records are ready.`);
    });
    controls.append(downloadButton, acknowledgement, replaceButton);
  }

  function handleRestoreFailure(error) {
    const committed = error?.commitState === "COMMITTED" || Boolean(error?.committed);
    const unknown = error?.commitState === "UNKNOWN";
    if (committed || unknown) {
      if (committed) d3UiApi?.markUiRenderingFailure(error);
      recoveryCommittedButUiFailed = true;
      recoveryInProgress = true;
      setRecordsUiReady(false);
      document.body.dataset.visitUiState = "ERROR";
      setVisitStatusMessage(`${unknown ? "The backup write outcome could not be confirmed." : "The backup was written but recovery did not finish."} ${error.message || ""} Refresh and inspect the stored data before continuing. The app did not retry or roll back the write.`);
      clearRecoveryControls();
      setVisitRecordActionsEnabled(false);
      console.error("Visit Records restore committed but could not be fully verified:", error);
      return;
    }
    recoveryInProgress = false;
    renderVisitRecordsState(getVisitRecordsState());
    setVisitStatusMessage(formatConflictRejection?.(error, "Recovery") || `Restore did not replace the stored Visit Records. ${error?.message || "Unknown failure."}`);
    console.error("Visit Records restore failed before a confirmed write:", error);
  }

  function setVisitRecordActionsEnabled(enabled = true) {
    const forceDisabled = enabled === false;
    const operationStatus = d3UiApi?.getOperationState?.();
    const integrity = operationStatus?.integrity || { trusted: true, issue: null };
    const pageBusy = isPageMutationBusy() || isImportInProgress() || recoveryInProgress || Boolean(operationStatus?.operation && operationStatus.operation !== "IDLE");
    const actions = getD5ActionAvailability({
      visitStatus: getVisitRecordsState().status,
      trackStatus: applicationReadinessBarrier?.getState().tracks.status,
      forceDisabled,
      pageBusy,
      cacheTrusted: integrity.trusted,
      recoveryInProgress,
      commitReviewRequired: recoveryCommittedButUiFailed || storageCheckUiFailed || Boolean(operationStatus?.paused),
      canMutate: !forceDisabled && !pageBusy && Boolean(d3UiApi?.canMutate()),
      backupEnabled: D4_BACKUP_OPERATIONS_ENABLED
    }) || { exportEnabled: false, importEnabled: false, trackDependentEnabled: false, directoryEnabled: false, visitedFilterEnabled: false };
    const exportButton = document.getElementById("export-backup-button");
    if (exportButton) exportButton.disabled = forceDisabled || !actions.exportEnabled;
    const importButton = document.getElementById("import-backup-button");
    if (importButton) importButton.disabled = forceDisabled || !actions.importEnabled;
    const backupInput = document.getElementById("backup-file");
    if (backupInput) backupInput.disabled = forceDisabled || !actions.importEnabled;
    document.querySelectorAll(".track-visit-toggle, .track-stats-add-visit, .history-swipe-edit, .history-swipe-delete, .visit-record-menu button, .visit-record-menu-button, .visit-record-nav .track-detail-back").forEach(control => { control.disabled = forceDisabled || !actions.trackDependentEnabled; });
    const mapButton = document.getElementById("map-view-button");
    if (mapButton) mapButton.disabled = forceDisabled || !(actions.directoryEnabled && getTrackCount() > 0);
    const visitedFilter = document.getElementById("visited-filter");
    if (visitedFilter) visitedFilter.disabled = forceDisabled || !actions.visitedFilterEnabled;
    renderExplicitStorageCheck(operationStatus);
  }

  function renderExplicitStorageCheck(operationStatus = d3UiApi?.getOperationState?.()) {
    const container = document.getElementById("visit-integrity-controls");
    if (!container) return;
    const integrity = operationStatus?.integrity;
    const needsCheck = Boolean(operationStatus?.paused || integrity?.issue || integrity?.commitState || recoveryCommittedButUiFailed || storageCheckUiFailed);
    container.replaceChildren();
          const controllerStatus = getVisitRecordsState().status;
    const sourceKind = d2Runtime?.getSourceState?.()?.kind;
    const unknownRecoveryCheck = controllerStatus === "ERROR"
      && operationStatus?.pauseCommitState === "UNKNOWN"
      && ["RECOVERY_REQUIRED", "INDEXEDDB_PRIMARY"].includes(sourceKind);
    if ((!needsCheck || (controllerStatus === "ERROR" && !unknownRecoveryCheck)) || sourceKind === "LEGACY_MAINTENANCE_REQUIRED") return;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Check saved Visit Records";
    button.disabled = Boolean(isPageMutationBusy() || recoveryInProgress);
    button.addEventListener("click", async () => {
      button.disabled = true;
      setVisitStatusMessage("Checking the saved Visit Records under the shared write lock…");
      try {
        const checked = await d3UiApi.reconcile();
        recoveryCommittedButUiFailed = false;
        recoveryInProgress = false;
        try {
          const readiness = applicationReadinessBarrier.updateVisitState(storageInitialisationController.getState());
          applyApplicationReadiness(readiness);
          if (readiness.tracks.status === "READY") updateAllViews();
          storageCheckUiFailed = false;
          setVisitStatusMessage(`Saved Visit Records were read and validated (${checked.count} records). The page view is current. This does not determine whether an earlier uncertain operation committed.`);
          setVisitRecordActionsEnabled(true);
        } catch (uiError) {
          storageCheckUiFailed = true;
          d3UiApi.markStorageCheckUiFailure(uiError);
          setRecordsUiReady(false);
          document.body.dataset.visitUiState = "ERROR";
          setVisitRecordActionsEnabled(false);
          setVisitStatusMessage(`Storage inspection succeeded (${checked.count} records), but the page could not update its readiness or views. No data was written. Actions remain paused; check again after reviewing the page error.`);
          console.error("Storage was checked successfully but readiness/UI update failed:", uiError);
          renderExplicitStorageCheck(d3UiApi.getOperationState());
        }
      } catch (error) {
        setVisitStatusMessage(`Saved Visit Records could not be confirmed. Changes remain paused. ${error?.message || "No data was changed."}`);
        console.error("Explicit Visit Records check failed:", error);
        renderExplicitStorageCheck(d3UiApi.getOperationState());
      }
    });
    container.append(button);
  }

  function handleManagedServiceStatus(operationStatus) {
    const integrity = operationStatus?.integrity || { trusted: true };
    if (!integrity.trusted) {
      setRecordsUiReady(false);
      const issue = integrity.issue;
      document.body.dataset.visitUiState = issue ? "ERROR" : "LOADING";
      setVisitStatusMessage(issue?.code === "EXTERNAL_STORAGE_KEY_MISSING"
        ? "The visitRecords key disappeared while this page was open. The previous Cache was not replaced and no empty array was written. Check the saved data before continuing."
        : issue
          ? `Visit Records require an explicit storage check. ${issue.message || "No empty data was published."}`
          : "Visit Records are being checked after a storage change. Data controls remain unavailable until a trusted snapshot is ready.");
      setVisitRecordActionsEnabled(false);
      return;
    }
    setVisitRecordActionsEnabled(true);
  }

  function renderStorageSourceChoice(state) {
    const panel = document.getElementById("storage-source-choice"); if (!panel) return;
    const source = state?.source || d2Runtime?.getSourceState?.();
    if (!["NEW_INSTALL", "SOURCE_CHOICE_REQUIRED"].includes(source?.kind)) { panel.hidden = true; return; }
    panel.hidden = false; const count = source.evidence?.localStorage?.recordCount;
    document.getElementById("storage-source-choice-message").textContent = source.kind === "NEW_INSTALL"
      ? "No visit records have been saved in this browser. Choose Local Storage to initialise an empty records list. Nothing will be created until you choose."
      : `Existing Local Storage records were found${Number.isSafeInteger(count) ? ` (${count})` : ""}. Choose Local Storage to keep this data unchanged and continue.`;
    const button = document.getElementById("choose-local-storage-button");
    button.hidden = source.evidence?.indexedDB?.state !== "ABSENT";
    button.disabled = !d2Runtime?.coordinator?.getStatus?.().webLocksAvailable;
    document.getElementById("storage-source-choice-error").textContent = button.disabled ? "This browser cannot safely coordinate storage changes, so no records were changed." : "";
  }
  function renderVisitRecordsState(state) {
    document.body.dataset.visitState = state.status;
    const status = document.getElementById("visit-data-status");
    if (!status) return;      if (state.status === "NEW_INSTALL" || state.status === "SOURCE_CHOICE_REQUIRED") {
      document.body.dataset.visitUiState = "LOADING"; setVisitStatusMessage("Choose a storage location to continue. No records have been changed.");
      clearRecoveryControls(); renderStorageSourceChoice(state); setVisitRecordActionsEnabled(false); return;
    }
    renderStorageSourceChoice(state);

    if (state.status === "LOADING") {
      document.body.dataset.visitUiState = "LOADING";
      setVisitStatusMessage(recoveryInProgress ? "Restoring Visit Records…" : "Loading visit records…");
      clearRecoveryControls();
    } else if (state.status === "ERROR") {
      document.body.dataset.visitUiState = "ERROR";
      const detail = state.error && state.error.message ? " " + state.error.message : "";
      setVisitStatusMessage("Visit records could not be loaded. Saved data was left unchanged. Visit Record actions, Import, and Export are disabled." + detail);
      renderRestoreEntry();
      renderLegacyMaintenanceEntry();
      renderIndexedDBRecoveryEntry();
    } else if (state.status === "READY") {
      if (!areRecordsUiReady()) {
        document.body.dataset.visitUiState = "LOADING";
        setVisitStatusMessage("Preparing visit record views…");
        clearRecoveryControls();
      } else {
        document.body.dataset.visitUiState = "READY";
        setVisitStatusMessage("");
        clearRecoveryControls();
      }
    } else {
      document.body.dataset.visitUiState = "LOADING";
      setVisitStatusMessage("Loading visit records…");
    }
    setVisitRecordActionsEnabled(state.status === "READY");
  }

  function requireVisitRecordsReady(operation, notifyUser = true, { requiresTracks = true } = {}) {
    const state = getVisitRecordsState();
    const tracksReady = applicationReadinessBarrier?.getState().tracks.status === "READY";
    const integrity = d3UiApi?.getOperationState?.().integrity;
    const trusted = integrity?.trusted !== false;
    if (state.status === "READY" && trusted && !isPageMutationBusy() && (!requiresTracks || (areRecordsUiReady() && tracksReady)) && !recoveryInProgress && !recoveryCommittedButUiFailed) return true;
    if (notifyUser) {
      const message = recoveryInProgress
        ? "Visit records are being restored. Please wait until recovery completes."
        : !trusted
        ? "Visit records are being checked after a storage change. No unverified snapshot is available for this operation."
        : state.status === "ERROR"
        ? "Visit records are unavailable. Saved data was left unchanged and record operations are disabled."
        : "Visit records are still loading. Please try again when loading is complete.";
      alert(message);
    }
    return false;
  }

  async function initializeVisitData() {
    if (!storageInitialisationController) throw new Error("D2 Runtime was not created before Visit initialization.");
    try {
      renderVisitRecordsState(storageInitialisationController.getState());
      const state = await storageInitialisationController.initialize();
      // Publish Visit-only action availability as soon as its managed Controller is ready.
      // The combined readiness barrier still keeps Track-dependent views and mutations gated.
      renderVisitRecordsState(state);
      return state;
    } catch (error) {
      storageInitialisationFailure = error;
      renderVisitRecordsState(getVisitRecordsState());
      throw error;
    }
  }

  function refreshMigrationControls() {
    const container = document.getElementById("storage-migration-controls"); if (!container) return;
    container.hidden = d2Runtime?.getSourceState?.().kind !== "LOCAL_PRIMARY";
    const checkbox = document.getElementById("migration-backup-saved"); const button = document.getElementById("start-storage-migration-button");
    if (button) button.disabled = !checkbox?.checked || !d3UiApi?.canMutate();
  }
  async function beginStorageMigration() {
    const checkbox = document.getElementById("migration-backup-saved"); if (!checkbox?.checked || !d3UiApi?.canMutate()) return;
    if (!confirm("The saved backup is your separate recovery copy. The original Local Storage records will be kept. Continue with the verified copy and storage switch?")) return;
    if (!confirm("Confirm the final switch: IndexedDB will become the active storage source after verification. Continue?")) return;
    const button = document.getElementById("start-storage-migration-button"); const status = document.getElementById("storage-migration-status");
    button.disabled = true; checkbox.disabled = true; status.textContent = "Checking the source and preparing the verified copy…";
    try { const result = await d2Runtime.migrateToIndexedDB({ sourceChoiceConfirmed: true, switchConfirmed: true }); const state = d2Runtime.controller.getState();
      const ready = applicationReadinessBarrier.updateVisitState(state); renderVisitRecordsState(state); applyApplicationReadiness(ready);
      status.textContent = `Storage move completed. ${result.migration.recordCount} records were verified; the original Local Storage data was kept.`;
    } catch (error) { status.textContent = `Storage migration needs checking. No Local Storage records were removed. ${error?.message || ""}`; console.error("Storage migration requires review:", error); }
    finally { refreshMigrationControls(); }
  }

  function bindSourceActions(startSync) {
    const runtime = d2Runtime;
    document.getElementById("choose-local-storage-button").addEventListener("click", async event => {
      const button = event.currentTarget; button.disabled = true; const errorPanel = document.getElementById("storage-source-choice-error"); errorPanel.textContent = "";
      try { await runtime.chooseLocalStorage(); const visit = runtime.controller.getState(); const ready = applicationReadinessBarrier.updateVisitState(visit);
        renderVisitRecordsState(visit); applyApplicationReadiness(ready); refreshMigrationControls(); startSync();
      } catch (error) { errorPanel.textContent = `Storage was not selected. No existing visitRecords value was replaced. ${error?.message || "Please check storage before continuing."}`; renderStorageSourceChoice({ source: runtime.getSourceState() }); }
      finally { button.disabled = !runtime.coordinator.getStatus().webLocksAvailable || runtime.getSourceState().kind === "LOCAL_PRIMARY"; }
    });
    document.getElementById("migration-backup-saved").addEventListener("change", refreshMigrationControls);
    document.getElementById("start-storage-migration-button").addEventListener("click", beginStorageMigration);
  }

  return { connect, getVisitRecordsState, isVisitRecordsReady, requireVisitRecordsReady,
    initializeVisitData, bindSourceActions, renderVisitRecordsState, handleManagedServiceStatus,
    setVisitRecordActionsEnabled, setVisitStatusMessage, refreshMigrationControls,
    isRecoveryInProgress: () => recoveryInProgress,
    isRecoveryReviewRequired: () => recoveryCommittedButUiFailed,
    markRecoveryReviewRequired: () => { recoveryCommittedButUiFailed = true; },
    markInitializationFailure: error => { storageInitialisationFailure = error; } };
}
