import { VISIT_ROLES, getVisitMode, getVisitRoles } from "./visit-domain.mjs";
import { formatCompetitionEvent, formatDistance, formatTrainingRecordDuration, formatTrainingVisitDate, formatVisitDate, formatWarmupRecordDuration } from "../shared/formatters.mjs";
import { recordCompetitionDistance } from "./statistics.mjs";

export function formatTrainingRecordSummary(record) {
  const values = [];
  if (getVisitRoles(record).includes("participant") && record.distanceMetres != null) {
    const kilometres = Number(record.distanceMetres) / 1000;
    const distance = kilometres.toFixed(2).replace(/\.?0+$/, "");
    values.push(`${distance}km`);
  }
  if (record.durationSeconds != null || record.durationMinutes != null) {
    values.push(formatTrainingRecordDuration(record));
  }
  return values.join("\u00a0\u00a0");
}

export function selectVisitHistory(records, mode, roles) {
  return records
    .filter(record => (mode === "all" || getVisitMode(record) === mode) && roles.every(role => getVisitRoles(record).includes(role)))
    .sort((a, b) => (b.date || b.createdAt || "").localeCompare(a.date || a.createdAt || ""));
}

export function createVisitHistory({
  isVisitRecordsReady, getVisitRecords, getTrackVisits, getTrackName, makeId, canMutate,
  openVisitRecordDetail, editVisitRecordFromDetail, deleteVisitRecordThroughService
}) {
  function renderHistoryRoleFilters() {
    const mode = document.querySelector("#history-type-filter input:checked")?.value || "all";
    const container = document.getElementById("history-role-filters"); container.replaceChildren();
    container.dataset.mode = mode;
    if (mode === "all") return;
    Object.entries(VISIT_ROLES[mode]).forEach(([role, label]) => {
      const item = document.createElement("label"); item.className = "role-choice";
      const input = document.createElement("input"); input.type = "checkbox"; input.value = role; input.addEventListener("change", renderHistory);
      item.append(input, document.createTextNode(` ${label}`)); container.appendChild(item);
    });
  }

  function makeSwipeableVisitRecord(item, record, origin) {
    const wrapper = document.createElement("div");
    wrapper.className = "history-swipe-container";
    const actions = document.createElement("div");
    actions.className = "history-swipe-actions";
    const editButton = document.createElement("button");
    editButton.type = "button";
    editButton.className = "history-swipe-edit";
    editButton.textContent = "Edit";
    editButton.setAttribute("aria-label", "Edit visit record");
    editButton.addEventListener("click", event => {
      event.stopPropagation();
      wrapper.classList.remove("is-swiped");
      openVisitRecordDetail(record.id, origin);
      editVisitRecordFromDetail();
    });
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "history-swipe-delete";
    deleteButton.textContent = "Delete";
    deleteButton.setAttribute("aria-label", "Delete visit record");
    deleteButton.addEventListener("click", event => {
      event.stopPropagation();
      void deleteVisitRecordThroughService(record);
    });
    actions.append(editButton, deleteButton);
    editButton.disabled = deleteButton.disabled = !canMutate();
    wrapper.append(actions, item);

    let touchStartX = 0;
    let touchStartY = 0;
    item.addEventListener("touchstart", event => {
      const touch = event.changedTouches[0];
      touchStartX = touch.clientX;
      touchStartY = touch.clientY;
    }, { passive: true });
    item.addEventListener("touchend", event => {
      const touch = event.changedTouches[0];
      const deltaX = touch.clientX - touchStartX;
      const deltaY = touch.clientY - touchStartY;
      if (Math.abs(deltaX) < 45 || Math.abs(deltaX) < Math.abs(deltaY)) return;
      item._suppressSwipeClick = true;
      window.setTimeout(() => { item._suppressSwipeClick = false; }, 500);
      if (deltaX < 0) {
        wrapper.parentElement?.querySelectorAll(".history-swipe-container.is-swiped").forEach(open => open.classList.remove("is-swiped"));
        wrapper.classList.add("is-swiped");
      } else {
        wrapper.classList.remove("is-swiped");
      }
    }, { passive: true });
    return wrapper;
  }

  function renderHistory() {
    if (!isVisitRecordsReady()) return;
    const list = document.getElementById("visit-history-list"); list.replaceChildren();
    const filter = document.querySelector("#history-type-filter input:checked")?.value || "all";
    const selectedRoles = [...document.querySelectorAll("#history-role-filters input:checked")].map(input => input.value);
    const sorted = selectVisitHistory(getVisitRecords(), filter, selectedRoles);
    if (!sorted.length) { const empty = document.createElement("p"); empty.className = "empty-history"; empty.textContent = "No visits match this filter yet."; list.appendChild(empty); return; }
    sorted.forEach(record => {
      const item = document.createElement("article"); item.className = "history-record"; item.setAttribute("role", "button"); item.tabIndex = 0;
      const heading = document.createElement("h4"); heading.textContent = getTrackName(record.trackId) || record.trackId; item.appendChild(heading);
      const meta = document.createElement("div"); meta.className = "history-meta";
      const visitMode = getVisitMode(record);
      const summaryHeading = document.createElement("div"); summaryHeading.className = "history-summary-heading";
      const modeHeading = document.createElement("h4"); modeHeading.textContent = visitMode === "training" ? "Training" : "Competition"; summaryHeading.appendChild(modeHeading);
      const roleChips = document.createElement("div"); roleChips.className = "history-role-chips";
      getVisitRoles(record).forEach(role => { const chip = document.createElement("span"); chip.className = "role-chip"; chip.textContent = VISIT_ROLES[visitMode][role] || role; roleChips.appendChild(chip); });
      summaryHeading.appendChild(roleChips); meta.appendChild(summaryHeading);
      const visitDate = document.createElement("div"); visitDate.className = "history-mode-date";
      visitDate.textContent = visitMode === "training" ? formatTrainingVisitDate(record) : formatVisitDate(record.date); meta.appendChild(visitDate);
      const lines = [];

      if (visitMode === "training") {
    const summary = formatTrainingRecordSummary(record);
    if (summary) lines.push(summary);
  }

      if (visitMode === "competition") {
    const meetingName = document.createElement("strong"); meetingName.className = "history-meeting-name"; meetingName.textContent = record.eventName || "Name not recorded"; meta.appendChild(meetingName);


    (record.events || []).forEach(event =>
    lines.push(
  formatCompetitionEvent(event)
    )
  );

    if (record.warmupOnTrack) {
  lines.push(`On-track warm-up duration: ${formatWarmupRecordDuration(record)}`);
    }

    if (getVisitRoles(record).includes("athlete")) {
  const competitionDistance = recordCompetitionDistance(record);
  lines.push(`Competition distance: ${formatDistance(competitionDistance)}`);
  lines.push(`Warm-up Distance: ${formatDistance(record.warmupOnTrack ? record.warmupDistanceMetres : 0)}`);
    }
  }

      if (lines.length) {
        const detailText = document.createElement("span"); detailText.textContent = lines.join("\n"); detailText.style.whiteSpace = "pre-line"; meta.appendChild(detailText);
      }
      item.appendChild(meta);
      item.addEventListener("click", () => {
        if (item._suppressSwipeClick) { item._suppressSwipeClick = false; return; }
        if (item.parentElement.classList.contains("is-swiped")) { item.parentElement.classList.remove("is-swiped"); return; }
        openVisitRecordDetail(record.id, "history");
      });
      item.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openVisitRecordDetail(record.id, "history"); } });
      list.appendChild(makeSwipeableVisitRecord(item, record, "history"));
    });
  }

  function toggleTrackHistory(button) {
    const card = button.closest(".track-card");
    const details = card.querySelector(".track-details");
    const recordsPanel = card.querySelector(".track-records-panel");

    const isOpen = recordsPanel.style.display === "block";

    // Only show or hide the records panel
    recordsPanel.style.display = isOpen ? "none" : "block";

    // Keep the details container open if either form or records is visible
    const formContainer = card.querySelector(".visit-form-container");
    const formIsOpen = formContainer &&
      formContainer.style.display === "block";

    details.style.display = (!isOpen || formIsOpen) ? "block" : "none";

    // Update statistics together with the records panel
    const stats = card.querySelector(".track-stats");
    if (stats) {
      stats.style.display = isOpen ? "none" : "block";
    }

    button.textContent = isOpen ? "View records" : "Hide records";

    if (!isOpen) {
      renderTrackHistory(card);
    }
  }

  function updateTrackHistoryRoleFilters(card) {
    const panel = card.querySelector(".track-records-panel");
    const modeChoices = panel?.querySelector(".track-history-mode");
    const roleFilters = panel?.querySelector(".track-history-role-filters");
    if (!modeChoices || !roleFilters) return;
    roleFilters.replaceChildren();
    const mode = modeChoices.querySelector("input:checked")?.value || "all";
    if (mode === "all") return;
    Object.entries(VISIT_ROLES[mode]).forEach(([role, label]) => {
      const choice = document.createElement("label"); choice.className = "role-choice";
      const input = document.createElement("input"); input.type = "checkbox"; input.value = role;
      input.addEventListener("change", () => renderTrackHistory(card));
      choice.append(input, document.createTextNode(` ${label}`)); roleFilters.appendChild(choice);
    });
  }

  function ensureTrackHistoryFilters(card) {
    const panel = card.querySelector(".track-records-panel");
    const list = panel?.querySelector(".track-history-list");
    if (!panel || !list || panel._trackHistoryFiltersBound) return;
    let controls = panel.querySelector(".track-history-filters");
    let modeChoices = controls?.querySelector(".track-history-mode");
    let roleFilters = controls?.querySelector(".track-history-role-filters");
    if (!controls) {
      controls = document.createElement("div"); controls.className = "track-history-filters";
      modeChoices = document.createElement("fieldset"); modeChoices.className = "visit-roles track-history-mode";
      const modeLegend = document.createElement("legend"); modeLegend.textContent = "Visit mode"; modeChoices.appendChild(modeLegend);
      const modeRadioName = `track-history-mode-${makeId()}`;
      [{value:"all",label:"All"},{value:"training",label:"Training"},{value:"competition",label:"Competition"}].forEach(item => {
        const choice = document.createElement("label"); choice.className = "role-choice";
        const input = document.createElement("input"); input.type = "radio"; input.name = modeRadioName; input.value = item.value; input.checked = item.value === "all";
        choice.append(input, document.createTextNode(` ${item.label}`)); modeChoices.appendChild(choice);
      });
      roleFilters = document.createElement("div"); roleFilters.className = "track-history-role-filters"; roleFilters.setAttribute("aria-label", "Filter by roles");
      controls.append(modeChoices, roleFilters);
      panel.insertBefore(controls, list);
    }
    modeChoices.addEventListener("change", () => { updateTrackHistoryRoleFilters(card); renderTrackHistory(card); });
    panel._trackHistoryFiltersBound = true;
    updateTrackHistoryRoleFilters(card);
  }

  function renderTrackHistory(card) {
    if (!isVisitRecordsReady()) return;
    ensureTrackHistoryFilters(card);
    const list = card.querySelector(".track-history-list");
    if (!list) return;
    list.replaceChildren();
    const panel = card.querySelector(".track-records-panel");
    const selectedMode = panel.querySelector(".track-history-mode input:checked")?.value || "all";
    const selectedRoles = [...panel.querySelectorAll(".track-history-role-filters input:checked")].map(input => input.value);
    const records = selectVisitHistory(getTrackVisits(card.dataset.trackId), selectedMode, selectedRoles);
    if (!records.length) {
      const empty = document.createElement("p");
      empty.className = "track-history-empty";
      empty.textContent = selectedMode === "all" && selectedRoles.length === 0
        ? "No previous records for this track yet."
        : "No visits match this filter yet.";
      list.appendChild(empty);
      return;
    }

    records.forEach(record => {
      const row = document.createElement("article");
      row.className = "history-record track-history-item"; row.setAttribute("role", "button"); row.tabIndex = 0;
      const mode = getVisitMode(record);
      const meta = document.createElement("div");
      meta.className = "history-meta";
      const summaryHeading = document.createElement("div"); summaryHeading.className = "history-summary-heading";
      const title = document.createElement("h4");
      title.textContent = mode === "training" ? "Training" : "Competition";
      summaryHeading.appendChild(title);
      const roleChips = document.createElement("div"); roleChips.className = "history-role-chips";
      getVisitRoles(record).forEach(role => { const chip = document.createElement("span"); chip.className = "role-chip"; chip.textContent = VISIT_ROLES[mode][role] || role; roleChips.appendChild(chip); });
      summaryHeading.appendChild(roleChips); meta.appendChild(summaryHeading);
      const visitDate = document.createElement("div"); visitDate.className = "history-mode-date";
      visitDate.textContent = mode === "training" ? formatTrainingVisitDate(record) : formatVisitDate(record.date); meta.appendChild(visitDate);
      row.appendChild(meta);
      const detail = document.createElement("p");
      const lines = [];
      if (mode === "training") {
    const summary = formatTrainingRecordSummary(record);
    if (summary) lines.push(summary);
  }
      if (mode === "competition") {
    const meetingName = document.createElement("strong"); meetingName.className = "history-meeting-name"; meetingName.textContent = record.eventName || "Name not recorded"; meta.appendChild(meetingName);

  (record.events || []).forEach(event =>
    lines.push(
  formatCompetitionEvent(event)
    )
  );

    if (record.warmupOnTrack) {
  lines.push(`On-track warm-up duration: ${formatWarmupRecordDuration(record)}`);
    }

    if (getVisitRoles(record).includes("athlete")) {
  const competitionDistance = recordCompetitionDistance(record);
  lines.push(`Competition distance: ${formatDistance(competitionDistance)}`);
  lines.push(`Warm-up Distance: ${formatDistance(record.warmupOnTrack ? record.warmupDistanceMetres : 0)}`);
    }
  }

      if (lines.length) {
        detail.textContent = lines.join("\n");
        meta.appendChild(detail);
      }
      row.appendChild(meta);
      row.addEventListener("click", () => {
        if (row._suppressSwipeClick) { row._suppressSwipeClick = false; return; }
        if (row.parentElement.classList.contains("is-swiped")) { row.parentElement.classList.remove("is-swiped"); return; }
        openVisitRecordDetail(record.id, "track");
      });
      row.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openVisitRecordDetail(record.id, "track"); } });
      list.appendChild(makeSwipeableVisitRecord(row, record, "track"));
    });
  }

  return { renderHistoryRoleFilters, renderHistory, renderTrackHistory, toggleTrackHistory };
}
