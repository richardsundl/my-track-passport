// No static dependencies: entry failures and dependency failures have separate protection.
let readRecords;
Object.defineProperty(window, "visitRecords", {
  configurable: false,
  enumerable: true,
  get() {
    if (!readRecords) throw new Error("Visit Record cache has not been initialised.");
    return readRecords();
  }
});

import("./bootstrap.mjs").then(({ startApplication, readVisitRecords }) => {
  readRecords = readVisitRecords;
  return startApplication();
}).catch(error => {
  if (document.body.dataset.visitUiState !== "ERROR") {
    document.body.dataset.visitState = 'ERROR';
    document.body.dataset.visitUiState = 'ERROR';
    document.getElementById('visit-data-status-message').textContent = 'The app could not start. Reload the page to try again.';
  }
  document.querySelectorAll("#export-backup-button, #import-backup-button, #backup-file, #map-view-button, #visited-filter, #choose-local-storage-button, #start-storage-migration-button, .track-visit-toggle, .track-stats-add-visit, .history-swipe-edit, .history-swipe-delete, .visit-record-menu button, .visit-record-menu-button")
    .forEach(control => { control.disabled = true; });
  console.error("Initialization failure was rendered in the protected UI state.", error);
});
