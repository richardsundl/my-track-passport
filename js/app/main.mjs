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

Promise.resolve().then(() => {
  if (new URL("./", location.href).href !== new URL("../../", import.meta.url).href) {
    throw new Error("The application entry and module paths do not agree.");
  }
  return import("./bootstrap.mjs");
}).then(({ directStartupInterface, startApplication, readVisitRecords }) => {
  if (directStartupInterface !== 1 || typeof startApplication !== "function" || typeof readVisitRecords !== "function") {
    throw new Error("The startup modules are incompatible. Reload the page to try again.");
  }
  readRecords = readVisitRecords;
  return startApplication();
}).catch(error => {
  if (document.body.dataset.visitUiState !== "ERROR") {
    document.body.dataset.visitState = 'ERROR';
    document.body.dataset.visitUiState = 'ERROR';
    document.getElementById('visit-data-status-message').textContent = 'The app could not start safely. ' + (error?.message || 'Reload the page to try again.');
  }
  document.querySelectorAll("#export-backup-button, #import-backup-button, #backup-file, #map-view-button, #visited-filter, #choose-local-storage-button, #start-storage-migration-button, .track-visit-toggle, .track-stats-add-visit, .history-swipe-edit, .history-swipe-delete, .visit-record-menu button, .visit-record-menu-button")
    .forEach(control => { control.disabled = true; });
  console.error("Initialization failure was rendered in the protected UI state.", error);
});
