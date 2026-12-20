import { markRequired, requiredNotice } from "./visit-label.mjs";
import { distanceInputMetres, kilometreText } from "./visit-domain.mjs";
import { mountIntervalControls } from "./time-interval-controls.mjs";
import { mountExtraRunning } from "./extra-running-form.mjs";
import { mountCompetitionEvents, restoreCompetitionEvents, collectCompetitionEvents } from "./competition-events.mjs";
import { getExternalEditConflict } from "./edit-conflict.mjs";
import { captureEditBase, createEventIdentityMap, mergeEditedRecord } from "./edit-record.mjs";
import { createD3CommitLifecycle } from "./form-commit.mjs";
import { VISIT_ROLES, getVisitMode, getVisitRoles } from "./visit-domain.mjs";
import { todayString } from "../shared/formatters.mjs";

function addField(parent, labelText, type, className, options = {}) {
  const label = document.createElement("label");
  label.textContent = labelText;
  if (options.required) markRequired(label);
  const input = document.createElement(type === "select" ? "select" : "input");
  if (type !== "select") input.type = type;
    if (options.inputMode) input.inputMode = options.inputMode;
  if (className) input.className = className;
  if (options.min !== undefined) input.min = options.min;
  if (options.step !== undefined) input.step = options.step;
  if (options.placeholder) input.placeholder = options.placeholder;
  if (options.required) input.required = true;
  if (options.value !== undefined) input.value = options.value;
  if (type === "select") {
    options.items.forEach(item => {
      const option = document.createElement("option"); option.value = item.value; option.textContent = item.label; input.appendChild(option);
    });
  }
  label.appendChild(input); parent.appendChild(label); return input;
}

export function createVisitForm({
  recordApi, makeId, makeExtraId, utcTime, competitionTime, precheckConflict, conflictFormatter, getTrack, requireVisitRecordsReady, setPageMutationBusy,
  setVisitRecordActionsEnabled, setCrudOperationMessage, updateAllViews, renderVisitRecordDetailPage
}) {
  function createVisitRecord(trackId, visitMode, fields = {}) {
    const id = typeof fields.id === "string" ? fields.id : recordApi ? recordApi.createRecordId() : (() => { throw new Error("Secure Visit Record ID generation is unavailable."); })();
    return { id, trackId, visitMode, roles: [], date: null, createdAt: new Date().toISOString(), ...fields };
  }

  function openVisitForm(button, recordToEdit = null, targetContainer = null) {
    if (!recordApi?.canMutate()) { alert("Add and Edit are unavailable until Visit Records are READY and the shared write lock is available."); return; }
    if (!requireVisitRecordsReady(recordToEdit ? "Edit Visit" : "Add Visit")) return;
    const editBase = recordToEdit ? captureEditBase(recordToEdit, recordApi.getRevision(recordToEdit.id)) : null;
    if (editBase) recordToEdit = editBase.snapshot;
    const card = button && button.closest(".track-card")
      ? button.closest(".track-card")
      : (recordToEdit
          ? (document.querySelector(`#track-list-view > .track-card[data-track-id="${recordToEdit.trackId}"]`) || document.querySelector(`#track-detail-content > .track-card[data-track-id="${recordToEdit.trackId}"]`))
          : null);
    if (!card) return;
   const container = targetContainer || card.querySelector(".visit-form-container");


    document.querySelectorAll(".visit-form-container").forEach(el => {
      if (el !== container) {
        el.style.display = "none";
        el.replaceChildren();
        const otherDetails = el.closest(".track-details");
        if (otherDetails) otherDetails.style.display = "none";
      }
    });

  if (container.style.display === "block" && !recordToEdit) {
    container.style.display = "none";
    container.replaceChildren();

    const recordsPanel = card.querySelector(".track-records-panel");
    const recordsAreOpen = recordsPanel &&
  recordsPanel.style.display === "block";

    card.querySelector(".track-details").style.display =
  recordsAreOpen ? "block" : "none";

    if (button && button.classList.contains("track-visit-toggle")) {
  button.textContent = "Add visit";
    }

    return;
  }
    container.replaceChildren(); container.style.display = "block";
    card.querySelector(".track-details").style.display = "block";

  if (!targetContainer && button &&
  button.classList.contains("track-visit-toggle")) {
    button.textContent = "Cancel";
  }
    const form = document.createElement("form"); form.className = "visit-form";
    if (editBase) { form.dataset.editRecordId = editBase.id; form.dataset.editExpectedRevision = editBase.expectedRevision; }
    const eventIdentity = createEventIdentityMap();
    let submitLifecycle = null;
    const trackName = card.dataset.trackName ||
      card.querySelector(".track-card-summary h3")?.textContent.trim() ||
      card.querySelector("h3")?.textContent.trim() ||
      "Track";
    const heading = document.createElement("h4"); heading.textContent = recordToEdit ? `Edit visit · ${trackName}` : trackName; form.append(heading, requiredNotice());
    const mode = document.createElement("input"); mode.type = "hidden"; mode.className = "visit-type"; mode.value = recordToEdit ? getVisitMode(recordToEdit) : "training"; form.appendChild(mode);
    const modeWrap = document.createElement("fieldset"); modeWrap.className = "visit-roles visit-mode-choices";
    const modeLegend = document.createElement("legend"); modeLegend.textContent = "Visit mode (choose one)"; markRequired(modeLegend); modeWrap.appendChild(modeLegend); form.appendChild(modeWrap);
    const modeRadioName = `visit-mode-${makeId()}`;
    [{value:"training",label:"Training"},{value:"competition",label:"Competition"}].forEach(item => {
      const labelEl = document.createElement("label"); labelEl.className = "role-choice";
      const input = document.createElement("input"); input.type = "radio"; input.name = modeRadioName; input.value = item.value; input.checked = mode.value === item.value;
      input.addEventListener("change", () => { if (input.checked) { mode.value = input.value; mode.dispatchEvent(new Event("change")); } });
      mode.addEventListener("change", () => { input.checked = mode.value === input.value; });
      labelEl.append(input, document.createTextNode(` ${item.label}`)); modeWrap.appendChild(labelEl);
    });
    const rolesWrap = document.createElement("fieldset"); rolesWrap.className = "visit-roles";
    const rolesLegend = document.createElement("legend"); rolesLegend.textContent = "Roles (select all that apply)"; markRequired(rolesLegend); rolesWrap.appendChild(rolesLegend); form.appendChild(rolesWrap);
    let selectedRoles = new Set(recordToEdit ? getVisitRoles(recordToEdit) : []);
    const renderRoleChoices = () => {
      rolesWrap.replaceChildren(rolesLegend);
      Object.entries(VISIT_ROLES[mode.value]).forEach(([role, label]) => {
        const labelEl = document.createElement("label"); labelEl.className = "role-choice";
        const input = document.createElement("input"); input.type = "checkbox"; input.value = role; input.checked = selectedRoles.has(role);
        input.addEventListener("change", () => {
          const removesDistance = !input.checked && recordToEdit && selectedRoles.has(role) && mode.value === "training" && role === "participant";
          if (removesDistance && !confirm("Removing Participant permanently deletes Training Distance. Continue?")) { input.checked = true; return; }
          if (input.checked) selectedRoles.add(role); else selectedRoles.delete(role);
          if (mode.value === "training" && role === "participant") {
            const oldDistance = fields.querySelector(".training-distance");
            if (input.checked && !oldDistance) {
              const distance = addField(fields, "Training distance (km)", "text", "training-distance", {required:true,inputMode:"decimal",placeholder:"e.g. 4.25"});
              distance.closest("label")?.classList.add("training-distance-field");
              fields.insertBefore(distance.closest("label"), fields.querySelector(".training-start-group") || null);
            }
            if (!input.checked) oldDistance?.closest("label")?.remove();
          }
          if (mode.value === "competition" && role === "athlete") {
            syncAthleteFields();
          }
        });
        labelEl.append(input, document.createTextNode(` ${label}`)); rolesWrap.appendChild(labelEl);
      });
    };
    const fields = document.createElement("div"); fields.className = "mode-fields"; form.appendChild(fields);
    // Optional notes shared by all visit types
    const notesLabel = document.createElement("label");
    notesLabel.textContent = "Notes";

    const notesInput = document.createElement("textarea");
    notesInput.className = "visit-notes";
    notesInput.rows = 3;
    notesInput.placeholder = "Write about your experience...";

    notesLabel.appendChild(notesInput);
    form.appendChild(notesLabel);

    const actions = document.createElement("div"); 
    actions.className = "form-actions";

  const save = document.createElement("button"); 
  save.type = "submit"; 
  save.textContent = recordToEdit ? "Update visit" : "Save visit";
  actions.append(save);
  const operationStatus = document.createElement("p"); operationStatus.className = "crud-form-status"; operationStatus.setAttribute("role", "status"); operationStatus.setAttribute("aria-live", "polite"); operationStatus.style.minHeight = "1.4em";
  const saveButton = save;
  const conflictSummary = document.createElement("div");
  conflictSummary.className = "time-conflict-feedback conflict-summary";
  conflictSummary.setAttribute("aria-live", "polite");
  conflictSummary.setAttribute("aria-atomic", "true");
  let submittedConflictMapping;
    let pageOperationToken = null;
    const lifecycleApi = {
      canMutate: () => recordApi.canMutate() || recordApi.isPageOperationOwner(pageOperationToken),
      markUiRenderingFailure: error => recordApi.markUiRenderingFailure(error),
      markCommitReviewRequired: (error, state) => recordApi.markCommitReviewRequired(error, state)
    };
  submitLifecycle = createD3CommitLifecycle({
    api: lifecycleApi,
    getControls: () => form.querySelectorAll("input,select,textarea,button"),
    onFailure: (error, commitState) => {
  if (commitState === "NOT_COMMITTED" && ["TIME_CONFLICT", "TIME_COVERAGE_UNAVAILABLE"].includes(error?.code)) {
    advisoryResult = error.result;
    needsPrecheck = false;
    showConflicts(advisoryResult, submittedConflictMapping);
    operationStatus.textContent = "Not saved. Your form draft is retained.";
    saveButton.textContent = recordToEdit ? "Update visit" : "Save visit";
    setVisitRecordActionsEnabled(true);
    return;
  }
  if (commitState === "UNKNOWN") {
    operationStatus.textContent = "Save outcome is unknown. Changes are paused pending explicit storage review. Your form draft is retained.";
    saveButton.textContent = "Review save status";
  } else if (commitState === "COMMITTED") {
    operationStatus.textContent = "The record was committed, but Cache publication is not confirmed. Do not retry this operation.";
    saveButton.textContent = "Saved; review required";
  } else if (error?.code === "STALE_RECORD") {
    operationStatus.textContent = "This record changed after editing began. Your draft is retained; reload the current record and reapply your changes before saving.";
    saveButton.textContent = recordToEdit ? "Update visit" : "Save visit";
  } else if (error?.code === "RECORD_NOT_FOUND") {
    operationStatus.textContent = "This record no longer exists. Your draft is retained and was not recreated.";
    saveButton.textContent = recordToEdit ? "Update visit" : "Save visit";
  } else {
    operationStatus.textContent = "Not saved. " + (error?.message || "The operation failed before a confirmed write.") + " Your form draft is retained.";
    saveButton.textContent = recordToEdit ? "Update visit" : "Save visit";
  }
  setVisitRecordActionsEnabled(true);
  console.error("CRUD Service operation failed.", error);
    },
    onUiFailure: error => {
  operationStatus.textContent = "The record was saved, but this form could not finish updating. Do not submit again; review saved data before continuing.";
  saveButton.textContent = "Saved; review required";
  setCrudOperationMessage("The Visit Record was committed, but the page could not be refreshed. Do not submit it again; review saved data before continuing.");
  console.error("Committed CRUD operation; post-commit UI handling failed.", error);
    }
  });

  if (recordToEdit) {
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "secondary";
    cancel.textContent = "Cancel";

    cancel.addEventListener("click", () => {
  if (targetContainer) {
    // Visit History page: remove the inline edit form
    container.remove();
    if (targetContainer.classList.contains("visit-detail-edit-container")) renderVisitRecordDetailPage();
  } else {
    // Track Directory: close the form
    container.style.display = "none";
    container.replaceChildren();

    const visitToggle = card.querySelector(".track-visit-toggle");
    if (visitToggle) visitToggle.textContent = "Add visit";

    const recordsPanel = card.querySelector(".track-records-panel");
    const recordsAreOpen = recordsPanel &&
      recordsPanel.style.display === "block";

    card.querySelector(".track-details").style.display =
      recordsAreOpen ? "block" : "none";
  }
    });

    actions.append(cancel);
  }

  form.append(conflictSummary, actions);
  form.appendChild(operationStatus);

    let trainingTime;
    let extraRunning;
    let competitionDraft;
    function syncAthleteFields() {
      const active = selectedRoles.has("athlete");
      const events = fields.querySelector(".athlete-fields");
      if (events) { events.hidden = !active; events.disabled = !active; }
      extraRunning?.setActive(active, competitionControls.hasActivity());
    }
    let competitionControls;
    let chosenDate = recordToEdit ? recordToEdit.date ?? "" : null;
    const trackId = recordToEdit?.trackId ?? card.dataset.trackId;
    const trackZone = getTrack(trackId)?.timeZone;
    function renderModeFields() {
      const isTraining = mode.value === "training";
      const localToday = isTraining ? utcTime.localDate(new Date().toISOString(), trackZone) : null;
      const selectedDate = chosenDate ?? (isTraining ? localToday?.date ?? "" : todayString());
      trainingTime?.dispose();
      fields.replaceChildren();
    fields.className = mode.value === "training" ? "mode-fields training-fields-grid" : "mode-fields";

      if (!isTraining && competitionDraft) {
        fields.append(...competitionDraft.nodes);
        if (selectedDate !== competitionDraft.dateField.value) {
          competitionDraft.dateField.value = selectedDate;
          competitionDraft.dateField.dispatchEvent(new Event("change"));
        }
        syncAthleteFields();
        return;
      }

    const dateField = addField(
      fields,
       mode.value === "training"
         ? "Training date"
          : "Competition date",
     "date",
     "visit-date",
     { required: true, value: selectedDate }
   );
      const rememberDate = () => { chosenDate = dateField.value; };
      dateField.addEventListener("input", rememberDate);
      dateField.addEventListener("change", rememberDate);
      if (mode.value === "training") dateField.closest("label")?.classList.add("training-date-field");
      if (mode.value === "training") {
        if (selectedRoles.has("participant")) {
          const distance = addField(fields, "Training distance (km)", "text", "training-distance", {required:true,inputMode:"decimal",placeholder:"e.g. 4.25"});
          distance.closest("label")?.classList.add("training-distance-field");
        }
        trainingTime = mountIntervalControls(fields, makeId, { addField, dateField, trackId, trackZone, utcTime });
      } else {
        trainingTime = null;
        addField(fields, "Competition / meeting name", "text", "event-name", {required:true,placeholder:"e.g. South of England League"});
        const athleteFields = document.createElement("fieldset");
        athleteFields.className = "athlete-fields";
        fields.append(athleteFields);
        competitionControls = mountCompetitionEvents(athleteFields, {
          addField, makeId, dateField, trackId, trackZone,
          competitionTime, originalVisit: recordToEdit
        });
        extraRunning = mountExtraRunning(fields, { addField, makeId, makeExtraId, dateField, trackId, trackZone, utcTime,
          originalVisit: recordToEdit && getVisitMode(recordToEdit) === "competition" ? recordToEdit : null });
        competitionDraft = { nodes: [...fields.children], dateField };
        syncAthleteFields();
      }
    }
    let previousMode = recordToEdit ? getVisitMode(recordToEdit) : mode.value;
    mode.addEventListener("change", () => {
      if (recordToEdit && !confirm("Changing visit mode deletes incompatible roles and mode-specific data. The date and Notes will be kept. Continue?")) { mode.value = previousMode; return; }
      if (previousMode === "competition") competitionDraft.roles = new Set(selectedRoles);
      selectedRoles = mode.value === "competition" ? new Set(competitionDraft?.roles ?? []) : new Set();
      previousMode = mode.value; renderRoleChoices(); renderModeFields();
    });
    renderRoleChoices(); renderModeFields();

    if (recordToEdit) {
      mode.value = getVisitMode(recordToEdit);
      selectedRoles = new Set(getVisitRoles(recordToEdit));
      notesInput.value = recordToEdit.notes || "";
      const dateInput = fields.querySelector(".visit-date");
      if (dateInput) dateInput.value = recordToEdit.date || "";
      if (getVisitMode(recordToEdit) === "training") {
        const distanceInput = fields.querySelector(".training-distance");
        if (distanceInput) distanceInput.value = kilometreText(recordToEdit.distanceMetres);
        trainingTime.restore(recordToEdit);
      } else if (getVisitMode(recordToEdit) === "competition") {
          const nameInput = fields.querySelector(".event-name");
          if (nameInput) nameInput.value = recordToEdit.eventName || "";


          restoreCompetitionEvents(fields, recordToEdit, competitionTime, competitionControls, eventIdentity);
      }
    }
    let advisoryTimer;
    let advisoryResult;
    let needsPrecheck = true;

    function clearAdvisory() {
      advisoryResult = undefined;
      needsPrecheck = true;
      showConflicts();
    }
    let draftId = recordToEdit?.id;
    const visitId = () => draftId ??= recordApi.createRecordId();

    function buildDraft({ advisory = false } = {}) {
      const report = message => { if (!advisory) alert(message); };
      let submittedRows = [];
      const date = fields.querySelector(".visit-date")?.value;
      if (!date) { report("Please select the visit date."); return; }
      let record;
      
      if (!selectedRoles.size) { report("Select at least one role before saving."); return; }
      if (mode.value === "training") {
        const distanceInput = fields.querySelector(".training-distance");
      const metres = distanceInputMetres(distanceInput?.value);
      if (selectedRoles.has("participant") && metres === null) {
        report("Enter non-negative training km using a decimal point and whole metres (maximum 9007199254740.991 km).");
          return;
        }
        let timeFields;
        try {
          timeFields = trainingTime.collect({ advisory });
        } catch (error) {
          report(error.message);
          return;
        }
        record = createVisitRecord(trackId, "training", {
          id: visitId(),
          date,
          ...(selectedRoles.has("participant") ? { distanceMetres: metres } : {}),
          ...timeFields
        });
      } else {
        const eventName = fields.querySelector(".event-name").value.trim();
        if (!eventName) { report("Please enter the competition name."); return; }
        if (!selectedRoles.has("athlete")) {
          record = createVisitRecord(trackId, "competition", { id: visitId(), date, eventName });
        } else {
        
        const competition = collectCompetitionEvents(fields, competitionControls, { advisory });
        if (!competition) return;
        const { rows, events } = competition;
        const eventDraft = eventIdentity.writeDraft(rows, events, editBase?.expectedRevision ?? null);
        const savedOrder = eventDraft.eventSources.rows.map((source, index) => ({ source, index }))
          .sort((left, right) => (left.source?.index ?? Infinity) - (right.source?.index ?? Infinity) || left.index - right.index);
        submittedRows = savedOrder.map(({ index }) => rows[index]);
        
        let extraDraft;
        try {
          extraDraft = extraRunning.collect(editBase?.expectedRevision ?? null, advisory);
        } catch (error) {
          report(error.message);
          return;
        }
        record = createVisitRecord(trackId, "competition", {
          id: visitId(), date, eventName,
          events: savedOrder.map(({ index }) => eventDraft.events[index]),
          eventSources: { revision: eventDraft.eventSources.revision, rows: savedOrder.map(({ source }) => source) },
          ...extraDraft
        });
        }


      }
      record.roles = [...selectedRoles];
      record.notes = notesInput.value.trim();
      record.updatedAt = new Date().toISOString();
      if (recordToEdit) record = mergeEditedRecord(editBase, record, {
        previousMode: getVisitMode(editBase.snapshot), nextMode: mode.value,
        roles: [...selectedRoles], updatedAt: record.updatedAt
      });
      return { record, rows: submittedRows };
    }

    function showConflicts(result, mapping, draftRecord) {
      const pairs = result?.conflicts ?? [];
      const unresolved = result?.diagnostics ?? [];
      const rowNotes = new Map();
      const trainingNotes = [];
      const localRow = source => {
        if (source.visitId !== mapping?.id) return undefined;
        if (source.activityKind === "extra-run") {
          return [...fields.querySelectorAll(".extra-run-row")].find(row => row.dataset.extraId === source.extraId);
        }
        return mapping.rows[source.eventIndex];
      };
      const label = source => {
        const row = localRow(source);
        const index = [...fields.querySelectorAll(".event-row")].indexOf(row);
        return index >= 0 ? `Event ${index + 1} · ` : "";
      };
      const addNote = (source, text) => {
        if (source.visitId !== mapping?.id) return;
        const row = localRow(source);
        if (!row && source.mode === "training") trainingNotes.push(text);
        if (!row) return;
        const list = rowNotes.get(row) ?? [];
        list.push(text);
        rowNotes.set(row, list);
      };
      const currentLabel = source => {
        if (source.visitId !== draftRecord?.id || source.mode !== "competition") return source;
        return {
          ...source,
          meetingName: draftRecord.eventName,
          eventName: draftRecord.events?.[source.eventIndex]?.eventName ?? source.eventName
        };
      };
      const messages = pairs.map(pair => {
        const described = { ...pair, first: currentLabel(pair.first), second: currentLabel(pair.second) };
        const { firstText, secondText, overlap } = conflictFormatter.pair(described, label);
        const sibling = pair.first.visitId === pair.second.visitId;
        const prefix = sibling ? "Overlaps another activity in this visit: " : "Time conflict detected with ";
        addNote(pair.first, `${prefix}${secondText} (${overlap}).`);
        addNote(pair.second, `${prefix}${firstText} (${overlap}).`);
        return `${firstText} overlaps ${secondText} (${overlap}).`;
      });
      for (const item of unresolved) {
        const text = `Unable to verify time conflict for ${conflictFormatter.activity(currentLabel(item.source))}. Overlap cannot be excluded.`;
        messages.push(text);
        addNote(item.source, text);
      }
      function render(panel, heading, lines) {
        const signature = JSON.stringify([heading, lines]);
        if (panel.dataset.content === signature) return;
        panel.dataset.content = signature;
        panel.replaceChildren();
        if (!lines.length) return;
        if (heading) {
          const title = document.createElement("strong");
          title.textContent = heading;
          panel.append(title);
        }
        const list = document.createElement("ul");
        for (const line of lines) {
          const item = document.createElement("li");
          item.textContent = line;
          list.append(item);
        }
        panel.append(list);
      }
      const heading = [
        pairs.length ? `Time conflict detected · ${pairs.length} conflict${pairs.length === 1 ? "" : "s"}` : "",
        unresolved.length ? "Unable to verify time conflict" : ""
      ].filter(Boolean).join(" · ");
      render(conflictSummary, heading, messages);

      for (const row of fields.querySelectorAll(".event-row, .extra-run-row, .training-start-group")) {
        const lines = row.matches(".event-row, .extra-run-row") ? rowNotes.get(row) ?? [] : row.closest(".extra-run-row") ? [] : trainingNotes;
        let panel = row.querySelector(".activity-conflicts");
        if (!panel && lines.length) {
          panel = document.createElement("div");
          panel.className = "time-conflict-feedback activity-conflicts";
          panel.id = `activity-conflicts-${makeId()}`;
          row.setAttribute("role", "group");
          row.setAttribute("aria-describedby", panel.id);
          row.append(panel);
        }
        if (panel) render(panel, "", lines);
      }
    }

    const conflictInputs = ".visit-date, .training-start-time, .training-finish-time, .training-hours, .training-minutes, .training-seconds, .training-time-choice input, .training-time-selection select, .competition-event-start-time, .competition-event-occurrence, .competition-result-time, .competition-result-value, .competition-result-distance, .competition-event-category, .competition-event-select, .competition-event-type-choices input, .competition-hurdle-height, .competition-hurdle-height-custom, .competition-implement-weight, .visit-roles input, .visit-mode-choices input";

    // These inputs can complete an existing activity without changing its interval.
    const validityInputs = ".event-name, .training-distance, .extra-distance, .competition-manual-distance-metres, .competition-custom-name";

    function schedulePrecheck(event) {
      const validityOnly = event?.target.matches(validityInputs);
      if (!validityOnly && event && event.type !== "activitychange" && !event.target.matches(conflictInputs)) return;
      if (!validityOnly) needsPrecheck = true;
      clearTimeout(advisoryTimer);
      advisoryTimer = setTimeout(() => {
        if (!form.isConnected || submitLifecycle.isBusyOrClosed()) return;
        try {
          if ([...form.elements].some(control => control.willValidate && !control.validity.valid)) {
            clearAdvisory();
            return;
          }
          const draft = buildDraft({ advisory: true });
          if (!draft) {
            clearAdvisory();
            return;
          }
          if (needsPrecheck) {
            advisoryResult = precheckConflict(draft.record, editBase?.snapshot, editBase?.expectedRevision);
            needsPrecheck = advisoryResult == null;
          }
          showConflicts(advisoryResult, { id: draft.record.id, rows: draft.rows },
            validityOnly ? draft.record : undefined);
        } catch {
          // Existing field validation owns incomplete or invalid drafts.
          clearAdvisory();
        }
      }, 120);
    }
    for (const eventName of ["input", "change", "activitychange"]) {
      form.addEventListener(eventName, schedulePrecheck);
    }
    schedulePrecheck();

    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (submitLifecycle.isBusyOrClosed() || !recordApi.canMutate() || form.dataset.invalidEdit) return;
      clearTimeout(advisoryTimer);
      const draft = buildDraft();
      if (!draft) {
        clearAdvisory();
        return;
      }
      const { record, rows } = draft;
      submittedConflictMapping = { id: record.id, rows };
      const operationId = recordApi.createRecordId();
      saveButton.textContent = recordToEdit ? "Saving update…" : "Saving…";
      operationStatus.textContent = recordToEdit ? "Saving update…" : "Saving…";
      pageOperationToken = recordApi.beginPageOperation(recordToEdit ? "EDITING" : "ADDING");
      setPageMutationBusy(true);
      setVisitRecordActionsEnabled(false);
      try { await submitLifecycle.run({
        submit: () => recordToEdit ? recordApi.update(record, editBase.expectedRevision, operationId, pageOperationToken) : recordApi.add(record, operationId, pageOperationToken),
        afterCommit: () => {
          updateAllViews();
          container.style.display = "none";
          container.replaceChildren();
          if (!targetContainer) {
            const visitToggle = card.querySelector(".track-visit-toggle");
            if (visitToggle) visitToggle.textContent = "Add visit";
            const recordsPanel = card.querySelector(".track-records-panel");
            const historyToggle = card.querySelector(".track-history-toggle");
            const stats = card.querySelector(".track-stats");
            if (stats) stats.style.display = "block";
            if (recordsPanel) recordsPanel.style.display = "block";
            const detailSubpage = card.querySelector(".track-detail-subpage");
            if (detailSubpage) {
              detailSubpage.dataset.mode = "records";
              document.querySelector("#track-detail-page .track-detail-nav h2").textContent = "Visit records";
            }
            if (historyToggle) historyToggle.textContent = "View records";
            card.querySelector(".track-details").style.display = "block";
          }
          if (targetContainer?.classList.contains("visit-detail-edit-container")) renderVisitRecordDetailPage();
          setCrudOperationMessage(recordToEdit ? "Visit record updated." : "Visit record saved.");
        }
      }); } finally { setPageMutationBusy(false); recordApi.endPageOperation(pageOperationToken); pageOperationToken = null; setVisitRecordActionsEnabled(true); }
    });      container.appendChild(form);
    container.scrollIntoView({behavior:"smooth",block:"nearest"});
  }

  function markOpenEditDraftAfterExternalRefresh() {
    const form = document.querySelector(".visit-form[data-edit-record-id]");
    if (!form) return;
    const id = form.dataset.editRecordId;
    const latest = recordApi.getById(id);
    const conflict = getExternalEditConflict(form.dataset.editExpectedRevision, latest);
    const status = form.querySelector(".crud-form-status");
    const preview = form.querySelector(".external-record-review");
    const submit=form.querySelector('[type="submit"]');
    if (conflict.kind === "UNCHANGED") {
      if(form.dataset.invalidEdit){delete form.dataset.invalidEdit;submit.disabled=false;}
      preview?.remove();
      if (status?.dataset.externalConflict === "true") { status.textContent = ""; delete status.dataset.externalConflict; }
      return;
    }
    form.dataset.invalidEdit=conflict.kind;
    submit.disabled=true;
    if (status) {
      status.dataset.externalConflict = "true";
      status.textContent = conflict.kind === "DELETED"
      ? "This record was deleted in another tab. Your draft is retained and will not be recreated. Close only when you have reviewed the saved state."
      : "This record changed in another tab. Your draft and original revision are retained; saving will be rejected until you review the latest saved record.";
    }
    if (conflict.kind === "DELETED") { preview?.remove(); return; }
    const details = preview || document.createElement("details"); details.className = "external-record-review";
    const summary = document.createElement("summary"); summary.textContent = "View latest saved record (read only)";
    const pre = details.querySelector("pre") || document.createElement("pre");
    summary.textContent = `View latest saved record (revision ${conflict.currentRevision})`;
    pre.textContent = JSON.stringify(conflict.latestRecord, null, 2);
    if (!preview) { details.append(summary, pre); status?.after(details); }
    else { details.replaceChildren(summary, pre); }
  }

  return { openVisitForm, markOpenEditDraftAfterExternalRefresh };
}
