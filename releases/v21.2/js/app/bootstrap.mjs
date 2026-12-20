import {mountProfile} from "./profile-ui.mjs";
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
import {verifiedProfiles,observeExisting} from "../storage/indexeddb/v21-read.mjs";
import {validateVisitRecords} from "../visits/visit-domain.mjs";
import {createD2ReadinessBarrier} from "./readiness-barrier.mjs";

import {bindFirstUse} from "./first-use.mjs";

export const directStartupInterface = 1;
let profile;
const cache = createVisitRecordCache(metadata=>{
  const value=verifiedProfiles.get(metadata);
  if(value)profile?.receive({metadata,evidence:{profiles:[{value}]}});
});
const controller = cache.claimController();
let d3UiApi, visitForm, runtime;
let pageMutationBusy=false;
let loadTrackCatalog, crudOperationMessageTimer, applicationReadinessBarrier;
let current = "CHECKING";
export function readVisitRecords() { return cache.getRecords(); }
function isVisitRecordsReady() { return current === "READ_ONLY" || current === "READY"; }
const requireVisitRecordsReady = isVisitRecordsReady;
const disabledSelector = ".track-visit-toggle,.track-stats-add-visit,.history-swipe-edit,.history-swipe-delete,.visit-record-menu button,.visit-record-menu-button";
const rowBindings=new WeakMap();
function bindPresentation(record){
  const {published}=cache.getState();
  if(!published || cache.getById(record.id)!==record)return null;
  return Object.freeze({published,visitId:record.id,expectedRecordRevision:d3UiApi.getRevision(record.id)});
}
function currentBinding(binding){
  return !!binding && binding.published===cache.getState().published;
}
function setVisitRecordActionsEnabled() {
  transfers?.update();
  const disabled=pageMutationBusy || !d3UiApi?.canMutate();
  document.querySelectorAll(disabledSelector).forEach(node => {
    const row=node.matches(".history-swipe-edit,.history-swipe-delete");
    const detail=node.matches(".visit-record-menu button,.visit-record-menu-button");
    node.disabled = disabled || (row&&!currentBinding(rowBindings.get(node))) || (detail&&!visitDetail?.validDetail());
  });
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
    "activities": ["click", () => showPage("activities")],
    "profile": ["click", () => showPage("profile")],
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
        if (card.querySelector(".track-records-panel")?._trackHistoryFiltersBound || card.querySelector(".track-details")?.style.display === "block") {
          renderTrackHistory(card);
        }
      });
      visitDetail?.refreshDetail();
      trackDirectory.updateCount();
      visitHistory?.renderHistory(true);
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
  let trackData;
  try {
    trackData = await catalog.loadTrackCatalog();
    if (!trackData.length || trackData.some(t=>!t.id.trim())) throw Error("Invalid catalogue");
  } catch (cause) {
    render("ACCESS_ERROR","Track catalogue unavailable. Reload to verify");
    throw cause;
  }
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
  // Bind one private directory snapshot to this application lifetime. UI entries are mutable.
  const context = ((rows)=>{
    const tracks = new Map(rows.map(({id,timeZone})=>[id,Object.freeze({id,timeZone})]));
    return Object.freeze({lookup:id=>tracks.get(id)});
  })(trackData);
  function requireContext(expected=context) {
    if (!context || expected!==context || adapter.status!=="ready" || left)
      throw Object.assign(Error("Validation context unavailable. Reload to verify."),{state:"ACCESS_ERROR",code:"ACCESS_ERROR"});
    return context;
  }
  if (adapter.status !== "ready") {
    render("ACCESS_ERROR","Time engine unavailable");
    throw Error("Time engine unavailable.");
  }
  const trainingTime = createTrainingTime({adapter,getTrack:context.lookup});
  const competitionEvents = createCompetitionEventDomain({adapter,getTrack:context.lookup});
  const extraRuns = createExtraRunDomain({trainingTime,getTrack:context.lookup});
  function validateCommand(row) {
    validateVisitRecords([row],{command:true,track:requireContext().lookup});
    trainingTime.validateSnapshot(row);
  }
  const conflictDomain = createGlobalTimeConflictDomain({ trainingTime, competitionEvents, extraRuns });
  const conflictFormatter = createConflictFormatter({ adapter, getTrack });
  function precheckConflict(draft, previous, expectedRevision) {
    if (!d3UiApi.canMutate()) return null;
    const retainedVisits = d3UiApi.getAll();
    if (previous && d3UiApi.getRevision(previous.id) !== expectedRevision) return null;
    validateCommand(draft);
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
    if(checked && !document.querySelector(".visit-form[data-edit-record-id]")){
      document.querySelectorAll(".visit-form-container,.visit-detail-edit-container").forEach(node=>node.replaceChildren());
      document.getElementById("visit-record-detail-page").classList.remove("is-open");
      closeTrackDetailPage();
    }
    updateAllViews();
    if(checked)visitForm.markOpenEditDraftAfterExternalRefresh();
    if(checked)queueMicrotask(()=>startSync()); // Resume retained work after explicit reconciliation.
  }
  runtime=ordinaryRuntime({cache,controller,validateDomain,validateCommand,requireContext,trainingTime,competitionEvents,extraRuns,
    refresh,revalidate:()=>startSync(2),enableControls:setVisitRecordActionsEnabled,isCurrent:()=>current==="READY"&&!transferBusy&&!syncBusy&&!left});
  d3UiApi=runtime.records;
  const setPageMutationBusy=busy=>{pageMutationBusy=busy;};
  visitForm = createVisitForm({
    recordApi: d3UiApi, makeId, makeExtraId: extraRuns.makeId, utcTime: trainingTime, competitionTime, precheckConflict, conflictFormatter, getTrack, requireVisitRecordsReady, setPageMutationBusy,
    setVisitRecordActionsEnabled, setCrudOperationMessage, updateAllViews, renderVisitRecordDetailPage
  });
  visitHistory = visitHistoryUi.createVisitHistory({
    isVisitRecordsReady, getVisitRecords, getTrackVisits, getTrackName, makeId, utcTime: trainingTime, competitionTime,
    bindRow:(record,...buttons)=>{
      const binding=bindPresentation(record);
      for(const button of buttons)rowBindings.set(button,binding);
      return binding;
    }, currentBinding, canMutate: () => d3UiApi.canMutate(), openVisitRecordDetail, editVisitRecordFromDetail,
    deleteVisitRecordThroughService: binding => visitDetail.deleteVisitRecordThroughService(binding)
  });
  visitDetail = visitDetailUi.createVisitDetail({
    bindPresentation,currentBinding,recordApi: d3UiApi,
    isVisitRecordsReady: () => isVisitRecordsReady() && cache.getState().operation === "IDLE",
    requireVisitRecordsReady, getVisitRecords, getTrackName, utcTime: trainingTime, competitionTime,
    openVisitForm, renderTrackHistory, isMutationBlocked: () => pageMutationBusy,
    setPageMutationBusy, setVisitRecordActionsEnabled, setCrudOperationMessage, updateAllViews
  });
  function validateCore(rows) {
    validateVisitRecords(rows,{track:requireContext().lookup});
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
  validateDomain.context = requireContext;
  const read=()=>observeExisting(validateDomain,invalidate);
  const state=()=>document.body.dataset.storageState;
  const paused=()=>d3UiApi.getOperationState().paused||runtime.coordinator.getStatus().paused;
  const ordinaryBusy=()=>pageMutationBusy||paused()||
    !["IDLE", "CACHE_INVALIDATED"].includes(cache.getState().operation);
  profile=mountProfile({runtime,read,accept,
    ready:()=>current==="READY"&&!left&&!ordinaryBusy()&&!syncBusy&&!transferBusy,
    gate:v=>{transferBusy=v;setVisitRecordActionsEnabled();if(!v)startSync(2);}
  });
  function publish(s){
    if(left||current==="TARGET_CHANGED")throw Error("Page no longer active.");
    const observed=runtime.repository.identity();
    if(observed.instanceId && (observed.instanceId!==s.metadata.instanceId || observed.generation>s.metadata.generation))
      throw Error("Different or earlier database.");
    const prepared=controller.prepare(s.records);
    if(cache.getState().state==="ERROR")controller.recoverReady(prepared,s.metadata);
    else {controller.publishPrepared(prepared,s.metadata);controller.setOperationState("IDLE");}
    runtime.bind(s);
    profile.receive(s);
  }
  function repaint(){
    render("READ_ONLY");
    applyApplicationReadiness(applicationReadinessBarrier.updateVisitState({status:"READY"}));
    visitForm.markOpenEditDraftAfterExternalRefresh();
    startSync();
  }
  function accept(s){
    if(state()==="ABSENT_CONFIRMED")for(const id of ["start-empty","restore-new","new-backup"])document.getElementById(id).disabled=true;
    if(s.state==="RECOVERY_REQUIRED"){
      if(cache.getState().state==="READY") controller.setOperationState("CACHE_INVALIDATED");
      runtime.bind(s);
      render(s.state,s.reason);
      return;
    }
    publish(s);
    try { repaint(); }
    catch(cause){ throw Object.assign(Error("Presentation failed",{cause}),{stage:"VIEW_FAILED"}); }
  }
  const active=()=>!left&&current!=="TARGET_CHANGED";
  transfers=transferPanel({revalidate:()=>startSync(2),runtime,controller,cache,validateDomain,read,publish,refresh:repaint,
    state,occupied:()=>ordinaryBusy()||syncBusy,gate:v=>{
      transferBusy=v;
      if(!v)queueMicrotask(()=>startSync());
    },controls:setVisitRecordActionsEnabled,active});
  const startSync=synchronize({runtime,requireContext,cache,read,accept,state,
    revoke:()=>{if(cache.getState().state==="READY"&&!paused()) controller.setOperationState("CACHE_INVALIDATED");},
    suspended:()=>paused()||transferBusy,
    busy:()=>ordinaryBusy()||transfers.blocked()||firstUseBusy(),
    gate:v=>{syncBusy=v;left=false;setVisitRecordActionsEnabled();},
    lost:invalidate,reset:transfers.reset,leaving:()=>{left=true;}});
  let firstUseBusy=()=>false;
  const initializeVisit = async () => {
    const result=await read();
    if(["RECOVERY_REQUIRED","READ_ONLY"].includes(result.state))runtime.bind(result);
    if(result.state==="READ_ONLY"){controller.markReady(result.records,result.metadata);profile.receive(result);}
    else controller.markError(new Error(result.state));
    render(result.state,result.reason);
    return cache.getState().state==="READY"?{status:"READY"}:{status:"ERROR"};
  };
  bindStaticEvents();
  applicationReadinessBarrier=createD2ReadinessBarrier({loadTracks:loadTrackCards,initializeVisit});
  applyApplicationReadiness(await applicationReadinessBarrier.initialize());
  if(current==="ABSENT_CONFIRMED")firstUseBusy=bindFirstUse({
    home:()=>showPage("records"),
    validateDomain,invalidate,accept,owns:s=>runtime.repository.connection()===s.connection,
    presentationFailed:()=>{
      // The verified snapshot and connection remain owned. Only a full repaint can reopen writes.
      current="VIEW_ERROR";
      setVisitRecordActionsEnabled();
    }
  });
  startSync();
}