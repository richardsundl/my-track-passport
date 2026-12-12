import { createCompetitionEventDomain } from "../visits/competition-event-domain.mjs";
import { createGlobalTimeConflictDomain } from "../visits/global-time-conflict-domain.mjs";
import { createConflictFormatter } from "../shared/formatters.mjs";
import { createTimeZoneAdapter } from "../shared/time-zone.mjs";
import { createExtraRunDomain } from "../visits/extra-run-domain.mjs";
import { createTrainingTime } from "../visits/training-time.mjs";
import { createApplicationEventBinder, createNavigation } from "./navigation.mjs";
import { createStorageUi } from "./storage-ui.mjs";
import { createBackupUi } from "../visits/backup-ui.mjs";

let loadTrackCatalog, visitRecordCache, storageInitialisationController;
let d3UiApi, d5SyncLifecycle, d2Runtime, crudOperationMessageTimer, appInitializationPromise;
let applicationReadinessBarrier, conflictFormatter;
let pageMutationBusy = false;
let recordsUiReady = false;

export function readVisitRecords() {
  if (!visitRecordCache) throw new Error("Visit Record cache has not been initialised.");
  return d3UiApi ? d3UiApi.getAll() : visitRecordCache.requireRecords("legacy visitRecords access");
}

const formatConflictRejection = (error, operation) => conflictFormatter?.rejection(error, operation);
const storageUi = createStorageUi({ makeId, formatConflictRejection, isPageMutationBusy: () => pageMutationBusy,
  isImportInProgress: () => backupUi.isImportInProgress(), getTrackCount: () => trackDirectory?.getCount(),
  areRecordsUiReady: () => recordsUiReady, setRecordsUiReady: value => { recordsUiReady = value; },
  applyApplicationReadiness, updateAllViews });
const { getVisitRecordsState, isVisitRecordsReady, requireVisitRecordsReady, initializeVisitData,
  renderVisitRecordsState, handleManagedServiceStatus, setVisitRecordActionsEnabled, setVisitStatusMessage,
  refreshMigrationControls } = storageUi;
const backupUi = createBackupUi({ formatConflictRejection, getValidateRecords: () => d2Runtime?.validateRecords, getRecordApi: () => d3UiApi, getSourceState: () => d2Runtime?.getSourceState(),
  getTrackStatus: () => applicationReadinessBarrier?.getState().tracks.status,
  makeId, requireVisitRecordsReady, getVisitRecordsState, isVisitRecordsReady,
  isRecoveryInProgress: storageUi.isRecoveryInProgress, isRecoveryReviewRequired: storageUi.isRecoveryReviewRequired,
  refreshMigrationControls, setVisitStatusMessage, setVisitRecordActionsEnabled, updateAllViews });
const showPage = createNavigation({ isOperationActive: () => d3UiApi && d3UiApi.getOperationState().operation !== "IDLE",
  setCrudOperationMessage, closeTrackDetailPage, closeTrackDetailSubpage, syncMapLayout: () => trackMap?.syncDirectoryMapLayout(),
  isMapView: () => trackDirectory?.isMapView(), showMap: () => trackMap.showMap() });
const bindEvents = createApplicationEventBinder();
function bindStaticEvents() {
  bindEvents({
    "export": ["click", backupUi.exportBackup],
    "import": ["click", () => document.getElementById("backup-file").click()],
    "backup-file": ["change", backupUi.importBackup],
    "map": ["click", () => setDirectoryView("map")],
    "list": ["click", () => setDirectoryView("list")],
    "filters": ["click", openFilters],
    "sort": ["change", event => changeTrackSort(event.currentTarget.value)],
    "filters-reset": ["click", resetFilters],
    "filters-close": ["click", closeFilters],
    "filters-apply": ["click", applyFilters],
    "location-backdrop": ["click", event => { if (event.target === event.currentTarget) closeLocationModal(); }],
    "location-map": ["click", selectLocationOnMap],
    "location-confirm": ["click", confirmCustomLocation],
    "location-close": ["click", closeLocationModal],
    "visit-close": ["click", closeVisitRecordDetail],
    "visit-menu": ["click", toggleVisitRecordMenu],
    "visit-edit": ["click", editVisitRecordFromDetail],
    "visit-delete": ["click", deleteVisitRecordFromDetail],
    "map-backdrop": ["click", event => { if (event.target === event.currentTarget) closeMapTrackPopup(); }],
    "records": ["click", () => showPage("records")],
    "directory": ["click", () => showPage("directory")],
  });
  const sort = document.getElementById("track-sort-select");
  sort.addEventListener("pointerdown", prepareTrackSortSelection);
  sort.addEventListener("blur", restoreTrackSortSelection);
}

// Existing dynamic HTML in Track Directory and Track Detail calls these four entry points.
Object.assign(window, { toggleTrackCard, changeTrackPhoto, closeTrackDetailPage, closeTrackDetailSubpage });

    function makeId() {
      return Date.now().toString(36) + Math.random().toString(36).slice(2);
    }

    function getTrackVisits(trackId) { return readVisitRecords().filter(record => record.trackId === trackId); }

let trackDirectory, trackMap, trackLocation, trackDetail;

function openFilters() { trackDirectory?.openFilters(); }
function resetFilters() { trackDirectory?.resetFilters(); }
function closeFilters() { trackDirectory?.closeFilters(); }
function applyFilters() { trackDirectory?.applyFilters(); }
function setDirectoryView(view) { trackDirectory?.setDirectoryView(view); }
function filterTracks() { trackDirectory?.filterTracks(); }
function toggleTrackCard(trigger) { trackDirectory?.toggleTrackCard(trigger); }
function changeTrackSort(value) { trackLocation?.changeTrackSort(value); }
function prepareTrackSortSelection() { trackLocation?.prepareTrackSortSelection(); }
function restoreTrackSortSelection() { trackLocation?.restoreTrackSortSelection(); }
function closeLocationModal() { trackLocation?.closeLocationModal(); }
function selectLocationOnMap() { trackLocation?.selectLocationOnMap(); }
function confirmCustomLocation() { trackLocation?.confirmCustomLocation(); }
function closeMapTrackPopup() { trackMap?.closeMapTrackPopup(); }
function openTrackDetailPage(trackId, openVisit = false) { trackDetail?.openTrackDetailPage(trackId, openVisit); }
function openTrackDetailSubpage(mode, returnTarget) { trackDetail?.openTrackDetailSubpage(mode, returnTarget); }
function closeTrackDetailPage() { trackDetail?.closeTrackDetailPage(); }
function closeTrackDetailSubpage() { trackDetail?.closeTrackDetailSubpage(); }
function changeTrackPhoto(button, direction) { trackDetail?.changeTrackPhoto(button, direction); }


let visitForm, visitHistory, visitDetail;

function openVisitForm(button, recordToEdit, targetContainer) { visitForm?.openVisitForm(button, recordToEdit, targetContainer); }
function renderHistoryRoleFilters() { visitHistory?.renderHistoryRoleFilters(); }
function renderHistory() { visitHistory?.renderHistory(); }
function renderTrackHistory(card) { visitHistory?.renderTrackHistory(card); }
function openVisitRecordDetail(recordId, origin) { visitDetail?.openVisitRecordDetail(recordId, origin); }
function closeVisitRecordDetail() { visitDetail?.closeVisitRecordDetail(); }
function toggleVisitRecordMenu() { visitDetail?.toggleVisitRecordMenu(); }
function editVisitRecordFromDetail() { visitDetail?.editVisitRecordFromDetail(); }
function deleteVisitRecordFromDetail() { visitDetail?.deleteVisitRecordFromDetail(); }
function renderVisitRecordDetailPage() { visitDetail?.renderVisitRecordDetailPage(); }

    function setCrudOperationMessage(message) {
      const node = document.getElementById("crud-operation-status"); if (!node) return;
      node.textContent = message; clearTimeout(crudOperationMessageTimer);
      crudOperationMessageTimer = setTimeout(() => { if (node.textContent === message) node.textContent = ""; }, 7000);
    }






    function updateAllViews() {
      if (!isVisitRecordsReady()) return;
      document.querySelectorAll("#track-list-view > .track-card, #map-track-popup-content > .track-card, #track-detail-content > .track-card").forEach(card => {
        trackDirectory.updateTrackCard(card);
        if (card.querySelector(".track-details")?.style.display === "block") {
          renderTrackHistory(card);
        }
      });
      trackDirectory.updateCount();
      renderHistory();
      filterTracks();
    }

    function applyExternalVisitSnapshot(result) {
      const status = d3UiApi?.getOperationState?.();
      if (!result?.applied) {
        if (status) handleManagedServiceStatus(status);
        return;
      }
      const visitState = storageInitialisationController.getState();
      const readiness = applicationReadinessBarrier.updateVisitState(visitState);
      recordsUiReady = readiness.ready === true && visitState.status === "READY";
      renderVisitRecordsState(visitState);
      try {
        if (recordsUiReady) updateAllViews();
        visitForm.markOpenEditDraftAfterExternalRefresh();
        if (document.getElementById("visit-record-detail-page")?.classList.contains("is-open") && !document.querySelector(".visit-detail-edit-container")) renderVisitRecordDetailPage();
        setVisitRecordActionsEnabled(true);
      } catch (error) {
        storageUi.markRecoveryReviewRequired();
        recordsUiReady = false;
        d3UiApi.markUiRenderingFailure(error);
        document.body.dataset.visitUiState = "ERROR";
        setVisitRecordActionsEnabled(false);
        setVisitStatusMessage("Saved Visit Records changed in another tab, but this page could not finish refreshing. The storage snapshot is retained; check saved Visit Records before continuing.");
        console.error("External Visit Records committed snapshot could not be rendered.", error);
      }
    }

    


async function loadTrackCards() {
  try {
    trackDirectory.setTracks(await loadTrackCatalog());
    setVisitRecordActionsEnabled(isVisitRecordsReady());
    console.log(`Track cards loaded successfully (${trackDirectory.getCount()}).`);
    return true;
  } catch (error) {
    console.error("Error loading track cards:", error);
    const container = document.getElementById("track-list-view");
    container.replaceChildren();
    const message = document.createElement("p");
    message.textContent = `Unable to load Track Directory: ${error.message}`;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Retry loading tracks";
    retry.addEventListener("click", async () => {
      retry.disabled = true;
      const readiness = await applicationReadinessBarrier.retryTracks();
      applyApplicationReadiness(readiness);
    });
    container.append(message, retry);
    return false;
  }
}

function applyApplicationReadiness(readiness) {
  const tracksLoaded = readiness.tracks.status === "READY";
  const visitState = readiness.visit.value || getVisitRecordsState();
  recordsUiReady = readiness.ready === true && visitState.status === "READY";
  renderVisitRecordsState(visitState);
  if (tracksLoaded) {
    trackDirectory.sortTrackCards();
    if (recordsUiReady) {
      setVisitRecordActionsEnabled(true);
      renderHistoryRoleFilters();
      trackDirectory.updateCount();
      renderHistory();
      updateAllViews();
      setDirectoryView("map");
    } else {
      setDirectoryView("list");
      setVisitRecordActionsEnabled(true);
    }
  } else {
    setVisitRecordActionsEnabled(true);
  }
}

async function initializeAppOnce(runtimeModule, domainModule, readinessModule, databaseConfigModule) {
  const [uiModule, syncLifecycleModule, catalog, directoryUi, mapUi, locationUi, detailUi, visitFormUi, visitHistoryUi, visitDetailUi] = await Promise.all([import("../visits/record-ui-api.mjs"),   import("./visit-sync-lifecycle.mjs"),  
    import("../tracks/catalog.mjs"),
    import("../tracks/directory.mjs"),
    import("../tracks/map.mjs"),
    import("../tracks/location.mjs"),
    import("../tracks/detail.mjs"),
    import("../visits/visit-form.mjs"),
    import("../visits/visit-history.mjs"),
    import("../visits/visit-detail.mjs")
  ]);
  const trackData = await catalog.loadTrackCatalog();
  loadTrackCatalog = async () => trackData;
  const isMapView = () => trackDirectory.isMapView();
  const getTrack = id => trackDirectory.getTrack(id);
  const getTrackLocation = id => trackDirectory.getTrackLocation(id);
  const syncDirectoryMapLayout = () => trackMap.syncDirectoryMapLayout();
  const openTrackActionDialog = (id, source) => trackMap.openTrackActionDialog(id, source);
  const updateTrackCard = card => trackDirectory.updateTrackCard(card);
  trackDirectory = directoryUi.createTrackDirectory({
    isVisitRecordsReady, getTrackVisits, getVisitRecords: readVisitRecords, openTrackActionDialog,
    openTrackDetailSubpage, openVisitForm, getSortOrder: () => trackLocation.getSortOrder(),
    getTrackDistance: id => trackLocation.getTrackDistance(id), syncDirectoryMapLayout,
    showMap: () => trackMap.showMap(), refreshMap: () => trackMap.refreshDirectoryMap()
  });
  trackMap = mapUi.createTrackMap({
    isVisitRecordsReady, requireVisitRecordsReady, isMapView, getTrack,
    getMapEntries: () => trackDirectory.getMapEntries(), getTracks: () => trackDirectory.getTracks(),
    getTrackLocation, locateUser: () => trackLocation.locateUser(),
    openMapLocationDialog: (lat, lng) => trackLocation.openMapLocationDialog(lat, lng),
    showTracksNearMe: () => trackLocation.showTracksNearMe(),
    showTracksNearTrack: id => trackLocation.showTracksNearTrack(id), openTrackDetailPage
  });
  trackLocation = locationUi.createTrackLocation({
    getTrackLocation, showUserLocation: point => trackMap.showUserLocation(point),
    setDirectoryView, applyTrackSort: () => trackDirectory.applyTrackSort(), closeMapTrackPopup
  });
  trackDetail = detailUi.createTrackDetail({
    getTrack, getTrackLocation, updateTrackCard, openVisitForm, renderTrackHistory,
    syncDirectoryMapLayout, isMapView, invalidateMapSize: () => trackMap.invalidateSize()
  });
  trackDetail.bindGallerySwipe();
  window.addEventListener("resize", trackMap.handleDirectoryViewportResize, { passive: true });
  window.visualViewport?.addEventListener("resize", trackMap.handleDirectoryViewportResize, { passive: true });
  document.getElementById("track-search").addEventListener("input", filterTracks);
  document.getElementById("history-type-filter").addEventListener("change", () => { renderHistoryRoleFilters(); renderHistory(); });
  showPage("records");
  if (runtimeModule.directStorageStartupInterface !== 1 || typeof runtimeModule.createApplicationStorageRuntime !== "function") {
    throw new Error("The storage startup module is incompatible. Reload the page to try again.");
  }
  const runtimeDatabaseConfig = databaseConfigModule.PRODUCTION_DATABASE_CONFIG;
  const adapter = await createTimeZoneAdapter();
  if (adapter.status !== "ready") throw Error("The release time engine is unavailable.");
  const trainingTime = createTrainingTime({
    adapter,
    getTrack: id => trackDirectory.getTrack(id)
  });
  const competitionEvents = createCompetitionEventDomain({ adapter, getTrack });
  const extraRuns = createExtraRunDomain({ trainingTime, getTrack });
  const conflictDomain = createGlobalTimeConflictDomain({ trainingTime, competitionEvents, extraRuns });
  conflictFormatter = createConflictFormatter({ adapter, getTrack });
  function precheckConflict(draft, previous, expectedRevision) {
    if (!d3UiApi.canMutate()) return null;
    const retainedVisits = d3UiApi.getAll();
    if (previous && d3UiApi.getRevision(previous.id) !== expectedRevision) return null;
    const prepared = extraRuns.prepareChanges(
      competitionEvents.prepareEventChanges(trainingTime.prepareWrite(draft, previous), previous), previous, retainedVisits);
    d2Runtime.validateRecords([prepared]);
    return conflictDomain.validateConflictScope({
      proposedVisits: [prepared],
      retainedVisits: retainedVisits.filter(record => record.id !== prepared.id)
    });
  }
  const competitionTime = Object.freeze({
    resolveEventStart: competitionEvents.resolveEventStart,
    readEventTime: competitionEvents.readEventTime,
    readEventInterval: competitionEvents.readEventInterval,
    readExtraInterval: extraRuns.readInterval
  });
  const runtime = runtimeModule.createApplicationStorageRuntime({ storage: window.localStorage, indexedDB: window.indexedDB,
    databaseConfig: runtimeDatabaseConfig, validateRecords: domainModule.validateVisitRecords,
    trainingTime,
    competitionEvents,
    extraRuns,
    migrateRecords: domainModule.migrateVisitRecordsDetached,
    enabledMutationOperations: ["add", "update", "deleteById", "applyChanges", "replaceAll", "restoreFromError", "maintainLegacy"] });
  d2Runtime = runtime; d3UiApi = uiModule.createD3UiApi(runtime);
  const getVisitRecords = readVisitRecords;
  const getTrackName = id => trackDirectory.getTrack(id)?.name;
  const setPageMutationBusy = busy => { pageMutationBusy = busy; };
  visitForm = visitFormUi.createVisitForm({
    recordApi: d3UiApi, makeId, makeExtraId: extraRuns.makeId, utcTime: trainingTime, competitionTime, precheckConflict, conflictFormatter, getTrack, requireVisitRecordsReady, setPageMutationBusy,
    setVisitRecordActionsEnabled, setCrudOperationMessage, updateAllViews, renderVisitRecordDetailPage
  });
  visitHistory = visitHistoryUi.createVisitHistory({
    isVisitRecordsReady, getVisitRecords, getTrackVisits, getTrackName, makeId, utcTime: trainingTime, competitionTime,
    canMutate: () => d3UiApi.canMutate(), openVisitRecordDetail, editVisitRecordFromDetail,
    deleteVisitRecordThroughService: record => visitDetail.deleteVisitRecordThroughService(record)
  });
  visitDetail = visitDetailUi.createVisitDetail({
    recordApi: d3UiApi, isVisitRecordsReady, requireVisitRecordsReady, getVisitRecords, getTrackName, utcTime: trainingTime, competitionTime,
    openVisitForm, renderTrackHistory, isMutationBlocked: () => pageMutationBusy || backupUi.isImportInProgress() || storageUi.isRecoveryInProgress(),
    setPageMutationBusy, setVisitRecordActionsEnabled, setCrudOperationMessage, updateAllViews
  });
  d3UiApi.subscribe(handleManagedServiceStatus);
  visitRecordCache = runtime.cache; storageInitialisationController = runtime.controller;
  applicationReadinessBarrier = readinessModule.createD2ReadinessBarrier({ loadTracks: loadTrackCards, initializeVisit: initializeVisitData });
  storageUi.connect({ runtime, uiApi: d3UiApi, readiness: applicationReadinessBarrier });
  const startSync = () => {
    if (d5SyncLifecycle) return;
    d5SyncLifecycle = syncLifecycleModule.createD5SyncLifecycle({ service: runtime.service, uiApi: d3UiApi, onRefresh: applyExternalVisitSnapshot,
      onError: error => { handleManagedServiceStatus(d3UiApi.getOperationState()); console.error("Cross-tab Visit Records refresh failed; no stale Cache was published.", error); }
    }); d5SyncLifecycle.start();
    window.addEventListener("pagehide", () => { d5SyncLifecycle?.stop(); });
    window.addEventListener("pageshow", async event => {
      if (!event.persisted || !d5SyncLifecycle) return;
      setPageMutationBusy(true);
      setVisitRecordActionsEnabled(false);
      try {
        const state = await runtime.reinspect();
        if (!["LOCAL_PRIMARY", "INDEXEDDB_PRIMARY"].includes(state.source.kind)) throw Error("Storage requires explicit review.");
        await d5SyncLifecycle.resume();
      } catch (error) {
        runtime.service.invalidate();
        recordsUiReady = false;
        setVisitStatusMessage("The restored page cannot verify its storage. Reload the page to try again.");
        console.error("Restored page verification failed:", error);
      } finally {
        setPageMutationBusy(false);
        setVisitRecordActionsEnabled(recordsUiReady);
      }
    });
  };
  storageUi.bindSourceActions(startSync);
  bindStaticEvents();
  renderVisitRecordsState({ status: "LOADING" });
  const readiness = await applicationReadinessBarrier.initialize(); const visit = readiness.visit.value;
  if (["NEW_INSTALL", "SOURCE_CHOICE_REQUIRED"].includes(visit?.status)) renderVisitRecordsState(visit);
  else { applyApplicationReadiness(readiness); refreshMigrationControls(); if (visit?.status === "READY") startSync(); }
  const activation = document.getElementById("writer-activation");
  if (["WRITER_PREACTIVATION", "RECOVERY_REQUIRED"].includes(runtime.getSourceState().kind)) {
    activation.hidden = false;
    activation.disabled = false;
    activation.addEventListener("click", async () => {
      activation.disabled = true;
      try {
        const ticket = await runtime.captureWriterActivation();
        if (!confirm(`Activate the v20 writer fence for ${ticket.kind}? Visit Records will stay unchanged. Older versions will lose managed write access.`)) return;
        await runtime.activateWriter(ticket, { confirmed: true });
        location.reload();
      } catch (error) { setVisitStatusMessage(error.message); }
      finally { activation.disabled = false; }
    });
  }
  return readiness;
}
function handleApplicationInitializationFailure(error) {
  storageUi.markInitializationFailure(error);
  recordsUiReady = false;
  document.body.dataset.visitState = "ERROR";
  renderVisitRecordsState({ status: "ERROR", error, recordCount: null });
  setVisitRecordActionsEnabled(false);
  console.error("My Track Passport initialization failed:", error);
}

export const directStartupInterface = 1;

export function startApplication() {
  if (appInitializationPromise) return appInitializationPromise;
  appInitializationPromise = Promise.all([import("./storage-runtime.mjs"), import("../visits/visit-domain.mjs"), import("./readiness.mjs"), import("../storage/indexeddb/database-config.mjs")])
    .then(([runtimeModule, domainModule, readinessModule, databaseConfigModule]) => {
      const initializer = readinessModule.createD2ApplicationInitializer(() => initializeAppOnce(runtimeModule, domainModule, readinessModule, databaseConfigModule), handleApplicationInitializationFailure);
      return initializer.initialize();
    }, error => { handleApplicationInitializationFailure(error); throw error; });
  return appInitializationPromise;
}
