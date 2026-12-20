import { appendCompetitionSummary } from "./competition-timeline.mjs";
import { VISIT_ROLES, getVisitMode, getVisitRoles } from "./visit-domain.mjs";
import { formatDistance, formatTrainingRecordDuration, formatTrainingVisitDate, formatVisitDate } from "../shared/formatters.mjs";
import { createD3CommitLifecycle } from "./form-commit.mjs";

export function createVisitDetail({
  bindPresentation,currentBinding,recordApi, isVisitRecordsReady, requireVisitRecordsReady, getVisitRecords, getTrackName, utcTime, competitionTime,
  openVisitForm, renderTrackHistory, isMutationBlocked, setPageMutationBusy,
  setVisitRecordActionsEnabled, setCrudOperationMessage, updateAllViews
}) {
  let detailBinding=null;
  const validDetail=()=>currentBinding(detailBinding) && detailBinding.visitId===currentVisitDetailId &&
    document.getElementById("visit-record-detail-page").classList.contains("is-open");
  function leaveDetail(){
    detailBinding=null;
    currentVisitDetailId=null;
    document.getElementById("visit-record-menu").hidden=true;
    document.getElementById("visit-record-detail-page").classList.remove("is-open");
    document.getElementById("visit-record-detail-content").replaceChildren();
  }
  let suspendedDraft = false;
  function refreshDetail(){
    if (suspendedDraft && isVisitRecordsReady()) {
      suspendedDraft = false;
      if (document.querySelector(".visit-detail-edit-container .visit-form"))
        document.getElementById("visit-record-detail-page").classList.add("is-open");
    }
    if(currentVisitDetailId && !document.querySelector(".visit-detail-edit-container")) renderVisitRecordDetailPage();
  }

  let currentVisitDetailId = null;
  let currentVisitDetailOrigin = "history";

  function renderVisitRecordDetailPage() {
    detailBinding=null;
    if (!isVisitRecordsReady()) return;
    const record = getVisitRecords().find(item => item.id === currentVisitDetailId);
    if (!record) return leaveDetail();
    const mode = getVisitMode(record);
    document.getElementById("visit-record-detail-title").textContent = mode === "training" ? "Training" : "Competition";
    const content = document.getElementById("visit-record-detail-content");
    content.replaceChildren();
    const card = document.createElement("article"); card.className = "visit-record-detail-card";
    const trackHeading = document.createElement("h3"); trackHeading.textContent = getTrackName(record.trackId) || record.trackId; card.appendChild(trackHeading);
    const date = document.createElement("p"); date.className = "history-meta";
    date.textContent = mode === "training" ? formatTrainingVisitDate(record, utcTime) : formatVisitDate(record.date); card.appendChild(date);
    if (mode === "training") {
      const duration = document.createElement("p"); duration.textContent = `Duration: ${formatTrainingRecordDuration(record)}`; card.appendChild(duration);
      if (getVisitRoles(record).includes("participant") && record.distanceMetres != null) {
        const distance = document.createElement("p"); distance.textContent = `Distance: ${formatDistance(record.distanceMetres)}`; card.appendChild(distance);
      }
    } else {
      appendCompetitionSummary(card, record, competitionTime);
    }
    const roles = document.createElement("div"); roles.className = "history-role-chips";
    getVisitRoles(record).forEach(role => { const chip = document.createElement("span"); chip.className = "role-chip"; chip.textContent = VISIT_ROLES[mode][role] || role; roles.appendChild(chip); });
    card.appendChild(roles);
    if (record.notes && record.notes.trim()) { const notes = document.createElement("p"); notes.className = "visit-notes-display"; notes.textContent = record.notes; card.appendChild(notes); }
    content.appendChild(card);
    document.getElementById("visit-record-menu").hidden = true;
    document.querySelector(".visit-record-menu-button")?.setAttribute("aria-expanded", "false");
    detailBinding=bindPresentation(record);
    setVisitRecordActionsEnabled();
  }

  function openVisitRecordDetail(recordId, origin) {
    if (recordApi && recordApi.getOperationState().operation !== "IDLE") { setCrudOperationMessage("Please wait for the current Visit Record save to finish before opening another record."); return; }
    if (!isVisitRecordsReady() || !requireVisitRecordsReady("View Visit Details")) return;
    currentVisitDetailId = recordId;
    currentVisitDetailOrigin = origin;
    document.getElementById("visit-record-detail-page").classList.add("is-open");
    renderVisitRecordDetailPage();
    document.getElementById("visit-record-detail-page").scrollTop = 0;
  }

  function closeVisitRecordDetail() {
    if (recordApi && recordApi.getOperationState().operation !== "IDLE") { setCrudOperationMessage("Please wait for the current Visit Record save to finish before leaving this record."); return; }
    if (!isVisitRecordsReady()) {
      // Expose storage status without reading an untrusted snapshot or discarding a draft.
      if (document.querySelector(".visit-detail-edit-container .visit-form")) {
        suspendedDraft = true;
        document.getElementById("visit-record-detail-page").classList.remove("is-open");
      } else leaveDetail();
      document.getElementById("visit-data-status").scrollIntoView();
      return;
    }
    if (document.querySelector(".visit-detail-edit-container")) { renderVisitRecordDetailPage(); return; }
    const record = getVisitRecords().find(item => item.id === currentVisitDetailId);
    document.getElementById("visit-record-detail-page").classList.remove("is-open");
    if (currentVisitDetailOrigin === "track" && record) {
      document.querySelectorAll("#track-list-view > .track-card, #map-track-popup-content > .track-card, #track-detail-content > .track-card")
        .forEach(card => {
          if (card.dataset.trackId === record.trackId) renderTrackHistory(card);
        });
    }
    leaveDetail();
  }

  function toggleVisitRecordMenu() {
    const menu = document.getElementById("visit-record-menu");
    menu.hidden = !menu.hidden;
    document.querySelector(".visit-record-menu-button")?.setAttribute("aria-expanded", String(!menu.hidden));
  }

  function editVisitRecordFromDetail() {
    if (!validDetail() || !recordApi.canMutate() || !requireVisitRecordsReady("Edit Visit")) return;
    detailBinding=null;
    const record = getVisitRecords().find(item => item.id === currentVisitDetailId);
    if (!record) return;
    const content = document.getElementById("visit-record-detail-content"); content.replaceChildren();
    const container = document.createElement("div"); container.className = "visit-detail-edit-container"; content.appendChild(container);
    openVisitForm(null, record, container);
    document.getElementById("visit-record-detail-title").textContent = "Edit visit";
    document.getElementById("visit-record-menu").hidden = true;
  }

  function deleteVisitRecordFromDetail() {
    if (!requireVisitRecordsReady("Delete Visit")) return;
    if(validDetail())void deleteVisitRecordThroughService(detailBinding, {closeDetail:true});
  }

  async function deleteVisitRecordThroughService(binding, { closeDetail = false } = {}) {
    if (!currentBinding(binding) || isMutationBlocked() || !recordApi.canMutate()) return false;
    // Copy primitives before confirmation. Never resolve a replacement revision from the live cache.
    const authorization=Object.freeze({
      visitId:binding.visitId, expectedRecordRevision:binding.expectedRecordRevision,
      databaseInstanceId:binding.published.instanceId, displayedDatabaseGeneration:binding.published.generation
    });
    const operationId = recordApi.createRecordId();
    let pageOperationToken = null;
    const task = (async () => {
      if (!confirm("Delete this visit record? This cannot be undone.")) return false;
      pageOperationToken = recordApi.beginPageOperation("DELETING");
      setCrudOperationMessage("Deleting Visit Record…");
      const controls = () => document.querySelectorAll(".track-visit-toggle, .track-stats-add-visit, .history-swipe-edit, .history-swipe-delete, .visit-record-menu button, .visit-record-menu-button, .visit-record-nav .track-detail-back");
      const lifecycle = createD3CommitLifecycle({
        api: {
          canMutate: () => recordApi.canMutate() || recordApi.isPageOperationOwner(pageOperationToken),
          markUiRenderingFailure: error => recordApi.markUiRenderingFailure(error),
          markCommitReviewRequired: (error, state) => recordApi.markCommitReviewRequired(error, state)
        },
        getControls: controls,
        onFailure: (error, state) => {
          setCrudOperationMessage(state === "UNKNOWN" ? "Delete outcome is unknown; further changes are paused for explicit review." : state === "COMMITTED" ? "The record was committed, but Cache publication is not confirmed. Do not retry." : error?.code === "STALE_RECORD" ? "The record changed before deletion; no replacement was written." : "Delete not completed. " + (error?.message || "Please review the record and try again."));
          console.error("CRUD delete failed.", error);
        },
        onUiFailure: error => {
          setCrudOperationMessage("The record was deleted, but the page could not finish updating. Do not repeat the delete; review saved data.");
          console.error("Committed delete; post-commit UI handling failed.", error);
        }
      });
      setPageMutationBusy(true);
      setVisitRecordActionsEnabled(false);
      const result = await lifecycle.run({
        submit: () => recordApi.deleteById(authorization, operationId, pageOperationToken),
        afterCommit: () => {
          updateAllViews();
          if (closeDetail) leaveDetail();
          setCrudOperationMessage("Visit Record deleted.");
        }
      });
      setPageMutationBusy(false);
      setVisitRecordActionsEnabled(true);
      return result.lifecycle === "COMMITTED";
    })();
    try { return await task; } finally { setPageMutationBusy(false); if (pageOperationToken) recordApi.endPageOperation(pageOperationToken); setVisitRecordActionsEnabled(true); }
  }

  return { validDetail, refreshDetail, renderVisitRecordDetailPage, openVisitRecordDetail, closeVisitRecordDetail, toggleVisitRecordMenu, editVisitRecordFromDetail, deleteVisitRecordFromDetail, deleteVisitRecordThroughService };
}
