import {transferPanel} from "./transfer-panel.mjs";
import {synchronize} from "./v21-sync.mjs";
let transfers,transferBusy=false,syncBusy=false,left=false;
import {ordinaryRuntime} from "./ordinary-runtime.mjs";
import {createVisitForm} from "../visits/visit-form.mjs";
import {createConflictFormatter} from "../shared/formatters.mjs";
import { createCompetitionEventDomain } from "../visits/competition-event-domain.mjs";
import { createGlobalTimeConflictDomain } from "../visits/global-time-conflict-domain.mjs";
import { createTimeZoneAdapter } from "../shared/time-zone.mjs";
import { createExtraRunDomain } from "../visits/extra-run-domain.mjs";
import { createTrainingTime } from "../visits/training-time.mjs";
import { createApplicationEventBinder, createNavigation } from "./navigation.mjs";
import {createVisitRecordCache} from "../storage/records/committed-cache.mjs";
import {observeExisting} from "../storage/indexeddb/v21-read.mjs";
import {validateVisitRecords} from "../visits/visit-domain.mjs";
import {createD2ReadinessBarrier} from "./readiness-barrier.mjs";

import {bindFirstUse} from "./first-use.mjs";

export const directStartupInterface = 1;
const cache = createVisitRecordCache();
const controller = cache.claimController();
let d3UiApi, visitForm, runtime;
let pageMutationBusy=false;
let loadTrackCatalog, crudOperationMessageTimer, applicationReadinessBarrier;
let current = "CHECKING";
export function readVisitRecords() { return cache.getRecords(); }
function isVisitRecordsReady() { return current === "READ_ONLY" || current === "READY"; }
const requireVisitRecordsReady = isVisitRecordsReady;
const disabledSelector = ".track-visit-toggle,.track-stats-add-visit,.history-swipe-edit,.history-swipe-delete,.visit-record-menu button,.visit-record-menu-button";
function setVisitRecordActionsEnabled() {
  transfers?.update();
  const disabled=pageMutationBusy || !d3UiApi?.canMutate();
  document.querySelectorAll(disabledSelector).forEach(node => { node.disabled = disabled; });
}
function render(state, reason = "") {
  if(state==="READ_ONLY" && runtime?.available()) state="READY";
  const wasReady = isVisitRecordsReady();
  current = state;
  const body = document.body;
  const ready = isVisitRecordsReady();
  body.dataset.visitState = ready ? "READY" : "ERROR";
  body.dataset.visitUiState = body.dataset.visitState;
  document.getElementById("visit-data-status-message").textContent =
    ready ? (state==="READY" ? "" : "Verified snapshot · Read only. Writing unavailable.") :
    state === "ABSENT_CONFIRMED" ? "" :
    state + " · " + reason + ". Records unavailable. Close other tabs and reload to check again.";
  document.getElementById("v21-first-use").hidden = state !== "ABSENT_CONFIRMED";
  document.getElementById("map-view-button").disabled = !ready;
  document.getElementById("visited-filter").disabled = !ready;
  body.dataset.storageState = state;
  if (wasReady !== ready && document.querySelector(".directory-page.active-page")) {
    trackDirectory.syncDirectoryView();
  }
  setVisitRecordActionsEnabled();
}
function invalidate(state) {
  transfers?.reset();
  if (cache.getState().state === "READY") controller.setOperationState("CACHE_INVALIDATED");
  document.getElementById("visit-record-detail-page").classList.remove("is-open");
  document.querySelectorAll(".page-panel, .nav-button").forEach(node => { node.hidden = true; node.style.display = "none"; });
  render(state, "Storage connection changed");
}
function openVisitForm(...args) { visitForm?.openVisitForm(...args); }
function editVisitRecordFromDetail() { visitDetail?.editVisitRecordFromDetail(); }
function deleteVisitRecordFromDetail() { visitDetail?.deleteVisitRecordFromDetail(); }
const showPage = createNavigation({ isOperationActive: () => d3UiApi && d3UiApi.getOperationState().operation !== "IDLE",
  setCrudOperationMessage, closeTrackDetailPage, closeTrackDetailSubpage, syncMapLayout: () => trackMap?.syncDirectoryMapLayout(),
  syncDirectoryView: () => trackDirectory.syncDirectoryView() });
const bindEvents = createApplicationEventBinder();
function bindStaticEvents() {
  bindEvents({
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

let visitHistory, visitDetail;
function renderHistoryRoleFilters() { visitHistory?.renderHistoryRoleFilters(); }
function renderHistory() { visitHistory?.renderHistory(); }
function renderTrackHistory(card) { visitHistory?.renderTrackHistory(card); }
function openVisitRecordDetail(recordId, origin) { visitDetail?.openVisitRecordDetail(recordId, origin); }
function closeVisitRecordDetail() { visitDetail?.closeVisitRecordDetail(); }
function toggleVisitRecordMenu() { visitDetail?.toggleVisitRecordMenu(); }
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
  if (!readiness.ready || !isVisitRecordsReady()) return;
  trackDirectory.sortTrackCards();
  renderHistoryRoleFilters();
  updateAllViews();
  setVisitRecordActionsEnabled();
}

export async function startApplication() {
  controller.beginLoading();
  new MutationObserver(setVisitRecordActionsEnabled).observe(document.body, {childList:true, subtree:true});
  const [catalog, directoryUi, mapUi, locationUi, detailUi, visitHistoryUi, visitDetailUi] = await Promise.all([
    import("../tracks/catalog.mjs"),
    import("../tracks/directory.mjs"),
    import("../tracks/map.mjs"),
    import("../tracks/location.mjs"),
    import("../tracks/detail.mjs"),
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
  const adapter = await createTimeZoneAdapter();
  if (adapter.status !== "ready") throw Error("The release time engine is unavailable.");
  const trainingTime = createTrainingTime({
    adapter,
    getTrack: id => trackDirectory.getTrack(id)
  });
  const competitionEvents = createCompetitionEventDomain({ adapter, getTrack });
  const extraRuns = createExtraRunDomain({ trainingTime, getTrack });
  const conflictDomain = createGlobalTimeConflictDomain({ trainingTime, competitionEvents, extraRuns });
  const conflictFormatter = createConflictFormatter({ adapter, getTrack });
  function precheckConflict(draft, previous, expectedRevision) {
    if (!d3UiApi.canMutate()) return null;
    const retainedVisits = d3UiApi.getAll();
    if (previous && d3UiApi.getRevision(previous.id) !== expectedRevision) return null;
    const prepared = extraRuns.prepareChanges(
      competitionEvents.prepareEventChanges(trainingTime.prepareWrite(draft, previous), previous), previous, retainedVisits);
    validateCore([prepared]);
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
  const getVisitRecords = readVisitRecords;
  const getTrackName = id => trackDirectory.getTrack(id)?.name;
  function refresh(checked) {
    if(checked){
      document.querySelectorAll(".visit-form-container,.visit-detail-edit-container").forEach(node=>node.replaceChildren());
      document.getElementById("visit-record-detail-page").classList.remove("is-open");
      closeTrackDetailPage();
    }
    updateAllViews();
  }
  runtime=ordinaryRuntime({cache,controller,validateDomain,validateCore,trainingTime,competitionEvents,extraRuns,
    refresh,enableControls:setVisitRecordActionsEnabled,isCurrent:()=>current==="READY"&&!transferBusy&&!syncBusy&&!left});
  d3UiApi=runtime.records;
  const setPageMutationBusy=busy=>{pageMutationBusy=busy;};
  visitForm = createVisitForm({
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
    openVisitForm, renderTrackHistory, isMutationBlocked: () => pageMutationBusy,
    setPageMutationBusy, setVisitRecordActionsEnabled, setCrudOperationMessage, updateAllViews
  });
  function validateCore(rows) {
    validateVisitRecords(rows);
    for (const row of rows) trainingTime.validateSnapshot(row);
    competitionEvents.validateRecords(rows);
    return true;
  }
  function validateDomain(rows) {
    validateCore(rows);
    extraRuns.validateRecords(rows);
    const {conflicts, diagnostics} = conflictDomain.validateConflictScope({proposedVisits:rows});
    return !conflicts.length && !diagnostics.length;
  }
  const read=()=>observeExisting(validateDomain,invalidate);
  const state=()=>document.body.dataset.storageState;
  const ordinaryBusy=()=>pageMutationBusy||d3UiApi.getOperationState().paused||runtime.coordinator.getStatus().paused||
    !["IDLE", "CACHE_INVALIDATED"].includes(cache.getState().operation);
  function publish(s){
    if(left||current==="TARGET_CHANGED")throw Error("Page no longer active.");
    const prepared=controller.prepare(s.records);
    if(cache.getState().state==="ERROR")controller.recoverReady(prepared);
    else {controller.publishPrepared(prepared);controller.setOperationState("IDLE");}
    runtime.bind(s);
  }
  function repaint(){
    render("READ_ONLY");
    applyApplicationReadiness(applicationReadinessBarrier.updateVisitState({status:"READY"}));
    visitForm.markOpenEditDraftAfterExternalRefresh();
    startSync();
  }
  function accept(s){
    if(state()==="ABSENT_CONFIRMED")for(const id of ["start-empty","restore-new","new-backup"])document.getElementById(id).disabled=true;
    if(s.state==="RECOVERY_REQUIRED"){runtime.bind(s);render(s.state,s.reason);return;}
    publish(s);
    repaint();
  }
  const active=()=>!left&&current!=="TARGET_CHANGED";
  transfers=transferPanel({runtime,controller,cache,validateDomain,read,publish,refresh:repaint,
    state,occupied:()=>ordinaryBusy()||syncBusy,gate:v=>{transferBusy=v;},controls:setVisitRecordActionsEnabled,active});
  const startSync=synchronize({runtime,read,accept,state,
    busy:()=>ordinaryBusy()||transfers.blocked()||firstUseBusy(),
    gate:v=>{syncBusy=v;left=false;setVisitRecordActionsEnabled();},
    lost:invalidate,reset:transfers.reset,leaving:()=>{left=true;}});
  let firstUseBusy=()=>false;
  const initializeVisit = async () => {
    const result=await read();
    if(["RECOVERY_REQUIRED","READ_ONLY"].includes(result.state))runtime.bind(result);
    if(result.state==="READ_ONLY")controller.markReady(result.records);
    else controller.markError(new Error(result.state));
    render(result.state,result.reason);
    return cache.getState().state==="READY"?{status:"READY"}:{status:"ERROR"};
  };
  bindStaticEvents();
  applicationReadinessBarrier=createD2ReadinessBarrier({loadTracks:loadTrackCards,initializeVisit});
  applyApplicationReadiness(await applicationReadinessBarrier.initialize());
  if(current==="ABSENT_CONFIRMED")firstUseBusy=bindFirstUse({validateDomain,invalidate,accept});
  startSync();
}