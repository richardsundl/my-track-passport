import { VISIT_ROLES, getVisitMode, getVisitRoles } from "./visit-domain.mjs";
import { formatCompetitionEvent, formatDistance, formatTrainingRecordDuration, formatTrainingVisitDate, formatVisitDate, formatWarmupRecordDuration } from "../shared/formatters.mjs";
import { recordCompetitionDistance } from "./statistics.mjs";
import { createD3CommitLifecycle } from "./form-commit.mjs";

export function createVisitDetail({
  recordApi, isVisitRecordsReady, requireVisitRecordsReady, getVisitRecords, getTrackName,
  openVisitForm, renderTrackHistory, isMutationBlocked, setPageMutationBusy,
  setVisitRecordActionsEnabled, setCrudOperationMessage, updateAllViews
}) {
  const pendingDeleteOperations = new Map();

  let currentVisitDetailId = null;
  let currentVisitDetailOrigin = "history";

  function renderVisitRecordDetailPage() {
    if (!isVisitRecordsReady()) return;
    const record = getVisitRecords().find(item => item.id === currentVisitDetailId);
    if (!record) return closeVisitRecordDetail();
    const mode = getVisitMode(record);
    document.getElementById("visit-record-detail-title").textContent = mode === "training" ? "Training" : "Competition";
    const content = document.getElementById("visit-record-detail-content");
    content.replaceChildren();
    const card = document.createElement("article"); card.className = "visit-record-detail-card";
    const trackHeading = document.createElement("h3"); trackHeading.textContent = getTrackName(record.trackId) || record.trackId; card.appendChild(trackHeading);
    const date = document.createElement("p"); date.className = "history-meta";
    date.textContent = mode === "training" ? formatTrainingVisitDate(record) : formatVisitDate(record.date); card.appendChild(date);
    if (mode === "training") {
      const duration = document.createElement("p"); duration.textContent = `Duration: ${formatTrainingRecordDuration(record)}`; card.appendChild(duration);
      if (getVisitRoles(record).includes("participant") && record.distanceMetres != null) {
        const distance = document.createElement("p"); distance.textContent = `Distance: ${formatDistance(record.distanceMetres)}`; card.appendChild(distance);
      }
    } else {
      const meeting = document.createElement("strong"); meeting.className = "history-meeting-name"; meeting.textContent = record.eventName || "Name not recorded"; card.appendChild(meeting);
      (record.events || []).forEach(event => {
        const line = document.createElement("p"); line.textContent = formatCompetitionEvent(event); card.appendChild(line);
      });
      if (record.warmupOnTrack) {
        const duration = document.createElement("p"); duration.textContent = `On-track warm-up duration: ${formatWarmupRecordDuration(record)}`; card.appendChild(duration);
      }
      if (getVisitRoles(record).includes("athlete")) {
        const distance = document.createElement("p"); distance.textContent = `Competition distance: ${formatDistance(recordCompetitionDistance(record))}`; card.appendChild(distance);
        const warmup = document.createElement("p"); warmup.textContent = `Warm-up Distance: ${formatDistance(record.warmupOnTrack ? record.warmupDistanceMetres : 0)}`; card.appendChild(warmup);
      }
    }
    const roles = document.createElement("div"); roles.className = "history-role-chips";
    getVisitRoles(record).forEach(role => { const chip = document.createElement("span"); chip.className = "role-chip"; chip.textContent = VISIT_ROLES[mode][role] || role; roles.appendChild(chip); });
    card.appendChild(roles);
    if (record.notes && record.notes.trim()) { const notes = document.createElement("p"); notes.className = "visit-notes-display"; notes.textContent = record.notes; card.appendChild(notes); }
    content.appendChild(card);
    document.getElementById("visit-record-menu").hidden = true;
    document.querySelector(".visit-record-menu-button")?.setAttribute("aria-expanded", "false");
  }

  function openVisitRecordDetail(recordId, origin) {
    if (recordApi && recordApi.getOperationState().operation !== "IDLE") { setCrudOperationMessage("Please wait for the current Visit Record save to finish before opening another record."); return; }
    if (!requireVisitRecordsReady("View Visit Details")) return;
    currentVisitDetailId = recordId;
    currentVisitDetailOrigin = origin;
    document.getElementById("visit-record-detail-page").classList.add("is-open");
    renderVisitRecordDetailPage();
    window.scrollTo(0, 0);
  }

  function closeVisitRecordDetail() {
    if (recordApi && recordApi.getOperationState().operation !== "IDLE") { setCrudOperationMessage("Please wait for the current Visit Record save to finish before leaving this record."); return; }
    if (!isVisitRecordsReady()) return;
    if (document.querySelector(".visit-detail-edit-container")) { renderVisitRecordDetailPage(); return; }
    const record = getVisitRecords().find(item => item.id === currentVisitDetailId);
    document.getElementById("visit-record-detail-page").classList.remove("is-open");
    if (currentVisitDetailOrigin === "track" && record) {
      document.querySelectorAll("#track-list-view > .track-card, #map-track-popup-content > .track-card, #track-detail-content > .track-card")
        .forEach(card => {
          if (card.dataset.trackId === record.trackId) renderTrackHistory(card);
        });
    }
    currentVisitDetailId = null;
  }

  function toggleVisitRecordMenu() {
    const menu = document.getElementById("visit-record-menu");
    menu.hidden = !menu.hidden;
    document.querySelector(".visit-record-menu-button")?.setAttribute("aria-expanded", String(!menu.hidden));
  }

  function editVisitRecordFromDetail() {
    if (!requireVisitRecordsReady("Edit Visit")) return;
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
    const record = recordApi?.getById(currentVisitDetailId); if (!record) return;
    void deleteVisitRecordThroughService(record, { closeDetail: true });
  }

  async function deleteVisitRecordThroughService(record, { closeDetail = false } = {}) {
    if (!record) return false;
    if (isMutationBlocked()) return false;
    const existing = pendingDeleteOperations.get(record.id); if (existing) return existing;
    if (!recordApi?.canMutate()) return false;
    const expectedRevision = recordApi.getRevision(record.id);
    if (!expectedRevision) { setCrudOperationMessage("This Visit Record is no longer available. Refresh the view before deleting."); return false; }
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
        submit: () => recordApi.deleteById(record.id, expectedRevision, operationId, pageOperationToken),
        afterCommit: () => {
          updateAllViews();
          if (closeDetail) { document.getElementById("visit-record-detail-page").classList.remove("is-open"); currentVisitDetailId = null; }
          setCrudOperationMessage("Visit Record deleted.");
        }
      });
      setPageMutationBusy(false);
      setVisitRecordActionsEnabled(true);
      return result.lifecycle === "COMMITTED";
    })();
    pendingDeleteOperations.set(record.id, task);
    try { return await task; } finally { setPageMutationBusy(false); if (pageOperationToken) recordApi.endPageOperation(pageOperationToken); setVisitRecordActionsEnabled(true); if (pendingDeleteOperations.get(record.id) === task) pendingDeleteOperations.delete(record.id); }
  }

  return { renderVisitRecordDetailPage, openVisitRecordDetail, closeVisitRecordDetail, toggleVisitRecordMenu, editVisitRecordFromDetail, deleteVisitRecordFromDetail, deleteVisitRecordThroughService };
}
