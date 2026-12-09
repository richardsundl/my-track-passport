import { mountCompetitionEvents, restoreCompetitionEvents, collectCompetitionEvents } from "./competition-events.mjs";
import { getExternalEditConflict } from "./edit-conflict.mjs";
import { captureEditBase, createEventIdentityMap, mergeEditedRecord } from "./edit-record.mjs";
import { createD3CommitLifecycle } from "./form-commit.mjs";
import { VISIT_ROLES, calculateTrainingDuration, calculateTrainingFinish, getVisitMode, getVisitRoles, parseTrainingClock, readTrainingDurationSeconds, validateTrainingWrite } from "./visit-domain.mjs";
import { todayString } from "../shared/formatters.mjs";

function addField(parent, labelText, type, className, options = {}) {
  const label = document.createElement("label");
  label.textContent = labelText;
  const input = document.createElement(type === "select" ? "select" : "input");
  if (type !== "select") input.type = type;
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

const trainingUnits = [
  ["Hours", "training-hours", 99, 3600],
  ["Minutes", "training-minutes", 59, 60],
  ["Seconds", "training-seconds", 59, 1]
];

function mountTrainingTime(fields, makeId) {
  const start = addField(fields, "Start time", "time", "training-start-time", { step: "1" });
  start.closest("label").classList.add("training-start-field");
  const radioName = `training-time-mode-${makeId()}`;
  function addMode(value, caption) {
    const group = document.createElement("div");
    group.className = `training-${value}-field`;
    const title = document.createElement("label");
    title.className = "training-time-choice";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = radioName;
    radio.value = value;
    const text = document.createElement("span");
    text.textContent = caption;
    title.append(radio, text);
    group.append(title);
    fields.append(group);
    return { group, radio };
  }

  const durationMode = addMode("duration", "Training duration");
  const picker = document.createElement("div");
  picker.className = "duration-picker";
  durationMode.group.append(picker);
  const units = trainingUnits.map(([caption, className, max]) => {
    const label = document.createElement("label");
    const text = document.createElement("span");
    text.textContent = caption;
    const options = document.createElement("datalist");
    options.id = `duration-options-${makeId()}`;
    for (let value = 0; value <= max; value += 1) {
      const option = document.createElement("option");
      option.value = String(value);
      options.append(option);
    }
    const input = document.createElement("input");
    input.type = "text";
    input.inputMode = "numeric";
    input.autocomplete = "off";
    input.setAttribute("list", options.id);
    input.className = className;
    input.placeholder = "0";
    label.append(text, input, options);
    picker.append(label);
    return input;
  });

  const finishMode = addMode("finish", "Finish time");
  const finish = document.createElement("input");
  finish.type = "time";
  finish.step = "1";
  finish.className = "training-finish-time";
  finish.setAttribute("aria-label", "Finish time");
  const hint = document.createElement("div");
  hint.className = "training-time-hint";
  hint.id = `training-time-hint-${makeId()}`;
  hint.setAttribute("aria-live", "polite");
  finish.setAttribute("aria-describedby", hint.id);
  finishMode.radio.setAttribute("aria-describedby", hint.id);
  finishMode.group.append(finish, hint);

  let useFinish = false;
  const emptyDuration = () => units.map(() => "");
  let durationDraft = emptyDuration();
  let finishDraft = "";
  let invalidStoredDuration = false;
  const durationInput = () => units.map(input => input.value);
  function readDuration(values) {
    let seconds = 0;
    for (const [index, [caption, , max, multiplier]] of trainingUnits.entries()) {
      const value = values[index].trim();
      if (value !== "" && (!/^\d+$/.test(value) || Number(value) > max)) {
        throw new Error(`Training duration ${caption.toLowerCase()} must be a whole number from 0 to ${max}.`);
      }
      seconds += Number(value) * multiplier;
    }
    return seconds;
  }

  function setDuration(seconds) {
    const values = seconds === null ? emptyDuration() : [
      Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60
    ];
    units.forEach((input, index) => { input.value = values[index]; });
  }

  function showCalculation() {
    durationMode.radio.checked = !useFinish;
    finishMode.radio.checked = useFinish;
    finish.readOnly = !useFinish;
    units.forEach(input => { input.readOnly = useFinish; });
    let end = null;
    let longDuration = false;
    if (useFinish) {
      const duration = calculateTrainingDuration(start.value, finish.value);
      setDuration(duration);
      end = calculateTrainingFinish(start.value, duration);
    } else {
      if (!invalidStoredDuration && !start.validity.badInput) {
        try {
          const duration = readDuration(durationInput());
          end = calculateTrainingFinish(start.value, duration);
          // Even without a start, a full-day duration cannot transfer to finish mode.
          longDuration = (end ?? calculateTrainingFinish("00:00:00", duration))?.canUseFinishTime === false;
        } catch { /* An invalid duration has no derived finish. */ }
      }
      finish.value = end?.finishTime ?? "";
    }
    finishMode.radio.disabled = longDuration;
    const messages = [];
    if (end?.crossesDay) messages.push(`(+${end.dayOffset})`);
    if (longDuration) messages.push("Finish time mode is unavailable for durations of 24 hours or more.");
    if (invalidStoredDuration) messages.push("Correct or clear the saved training duration.");
    const message = messages.join(" ");
    if (hint.textContent !== message) hint.textContent = message;
  }

  function switchMode(next) {
    if (next === useFinish || (next && finishMode.radio.disabled)) return;
    if (next) {
      durationDraft = durationInput();
      if (finish.value) finishDraft = finish.value;
      finish.value = finishDraft;
    } else {
      finishDraft = finish.value;
      if (calculateTrainingDuration(start.value, finish.value) !== null) durationDraft = durationInput();
      units.forEach((input, index) => { input.value = durationDraft[index]; });
    }
    useFinish = next;
    showCalculation();
  }

  durationMode.radio.addEventListener("change", () => switchMode(false));
  finishMode.radio.addEventListener("change", () => switchMode(true));
  for (const control of [start, finish, ...units]) {
    const update = () => {
      if (!useFinish && units.includes(control)) {
        invalidStoredDuration = false;
        finishDraft = "";
      }
      if (useFinish && control === finish) {
        invalidStoredDuration = false;
        durationDraft = emptyDuration();
      }
      showCalculation();
    };
    control.addEventListener("input", update);
    control.addEventListener("change", update);
  }
  showCalculation();

  return {
    restore(record) {
      const raw = record.startTime ?? "";
      start.value = parseTrainingClock(raw) !== null && raw.length === 5 ? `${raw}:00` : raw;
      const duration = readTrainingDurationSeconds(record);
      invalidStoredDuration = duration === null && (record.durationSeconds != null || record.durationMinutes != null);
      setDuration(invalidStoredDuration ? (record.durationSeconds ?? record.durationMinutes * 60) : duration);
      showCalculation();
    },
    collect() {
      if (start.validity.badInput || (useFinish && finish.validity.badInput)) {
        throw new Error("Enter a valid time, including hours, minutes and seconds.");
      }
      if (invalidStoredDuration) throw new Error("Correct or clear the saved training duration.");
      const raw = start.value;
      const startTime = raw ? (raw.length === 5 ? `${raw}:00` : raw) : null;
      let durationSeconds;
      if (useFinish) {
        if (!startTime && !finish.value) {
          if (durationDraft.some(value => value.trim() && !/^0+$/.test(value.trim()))) {
            throw new Error("Switch to Training duration to complete or clear the entered duration.");
          }
          return { startTime: null, durationSeconds: null };
        }
        if (!startTime || !finish.value) throw new Error("Provide both a training start time and finish time, or clear both.");
        durationSeconds = calculateTrainingDuration(startTime, finish.value);
        if (durationSeconds === null) throw new Error("Finish time must differ from start time.");
      } else {
        const duration = readDuration(durationInput());
        if (!startTime && duration === 0 && finishDraft) {
          throw new Error("Switch to Finish time to complete or clear the entered finish time.");
        }
        durationSeconds = !startTime && duration === 0 ? null : duration;
      }
      validateTrainingWrite({ visitMode: "training", startTime, durationSeconds });
      return { startTime, durationSeconds };
    }
  };
}


export function createVisitForm({
  recordApi, makeId, requireVisitRecordsReady, setPageMutationBusy,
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
    const heading = document.createElement("h4"); heading.textContent = recordToEdit ? `Edit visit · ${trackName}` : trackName; form.appendChild(heading);
    const mode = document.createElement("input"); mode.type = "hidden"; mode.className = "visit-type"; mode.value = recordToEdit ? getVisitMode(recordToEdit) : "training"; form.appendChild(mode);
    const modeWrap = document.createElement("fieldset"); modeWrap.className = "visit-roles visit-mode-choices";
    const modeLegend = document.createElement("legend"); modeLegend.textContent = "Visit mode (choose one)"; modeWrap.appendChild(modeLegend); form.appendChild(modeWrap);
    const modeRadioName = `visit-mode-${makeId()}`;
    [{value:"training",label:"Training"},{value:"competition",label:"Competition"}].forEach(item => {
      const labelEl = document.createElement("label"); labelEl.className = "role-choice";
      const input = document.createElement("input"); input.type = "radio"; input.name = modeRadioName; input.value = item.value; input.checked = mode.value === item.value;
      input.addEventListener("change", () => { if (input.checked) { mode.value = input.value; mode.dispatchEvent(new Event("change")); } });
      mode.addEventListener("change", () => { input.checked = mode.value === input.value; });
      labelEl.append(input, document.createTextNode(` ${item.label}`)); modeWrap.appendChild(labelEl);
    });
    const rolesWrap = document.createElement("fieldset"); rolesWrap.className = "visit-roles";
    const rolesLegend = document.createElement("legend"); rolesLegend.textContent = "Roles (select all that apply)"; rolesWrap.appendChild(rolesLegend); form.appendChild(rolesWrap);
    let selectedRoles = new Set(recordToEdit ? getVisitRoles(recordToEdit) : []);
    const renderRoleChoices = () => {
      rolesWrap.replaceChildren(rolesLegend);
      Object.entries(VISIT_ROLES[mode.value]).forEach(([role, label]) => {
        const labelEl = document.createElement("label"); labelEl.className = "role-choice";
        const input = document.createElement("input"); input.type = "checkbox"; input.value = role; input.checked = selectedRoles.has(role);
        input.addEventListener("change", () => {
          const removesData = !input.checked && recordToEdit && selectedRoles.has(role) && ((mode.value === "training" && role === "participant") || (mode.value === "competition" && role === "athlete"));
          if (removesData && !confirm(role === "participant" ? "Removing Participant permanently deletes Training Distance. Continue?" : "Removing Athlete permanently deletes warm-up information, event entries and results. Continue?")) { input.checked = true; return; }
          if (input.checked) selectedRoles.add(role); else selectedRoles.delete(role);
          if (mode.value === "training" && role === "participant") {
            const oldDistance = fields.querySelector(".training-distance");
            if (input.checked && !oldDistance) {
              const distance = addField(fields, "Training distance (km)", "number", "training-distance", {required:true,min:"0.001",step:"any",placeholder:"e.g. 4.25"});
              distance.closest("label")?.classList.add("training-distance-field");
              fields.insertBefore(distance.closest("label"), fields.querySelector(".training-start-time")?.closest("label") || null);
            }
            if (!input.checked) oldDistance?.closest("label")?.remove();
          }
          if (mode.value === "competition" && role === "athlete") {
            const athleteFields = fields.querySelector(".athlete-fields");
            if (athleteFields) {
              athleteFields.hidden = !input.checked;
              athleteFields.querySelectorAll("input,select,textarea").forEach(control => { control.disabled = !input.checked; if (!input.checked) control.value = ""; });
            }
          }
        });
        labelEl.append(input, document.createTextNode(` ${label}`)); rolesWrap.appendChild(labelEl);
      });
    };
    const fields = document.createElement("div"); fields.className = "mode-fields"; form.appendChild(fields);
    // Optional notes shared by all visit types
    const notesLabel = document.createElement("label");
    notesLabel.textContent = "Notes (optional)";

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

  form.appendChild(actions);
  form.appendChild(operationStatus);

    let trainingTime;
    let addCompetitionEventRow;
   function renderModeFields() {
    // Preserve the currently selected date before rebuilding the fields
    const existingDate = fields.querySelector(".visit-date");
    const selectedDate = existingDate
      ? existingDate.value
      : (recordToEdit?.date || todayString());

    fields.replaceChildren();
    fields.className = mode.value === "training" ? "mode-fields training-fields-grid" : "mode-fields";

    const dateField = addField(
      fields,
       mode.value === "training"
         ? "Training date"
          : "Competition date",
     "date",
     "visit-date",
     { required: true, value: selectedDate }
   );
      if (mode.value === "training") dateField.closest("label")?.classList.add("training-date-field");
      if (mode.value === "training") {
        if (selectedRoles.has("participant")) {
          const distance = addField(fields, "Training distance (km)", "number", "training-distance", {required:true,min:"0.001",step:"any",placeholder:"e.g. 4.25"});
          distance.closest("label")?.classList.add("training-distance-field");
        }
        trainingTime = mountTrainingTime(fields, makeId);
      } else {
        trainingTime = null;
        addField(fields, "Competition / meeting name", "text", "event-name", {required:true,placeholder:"e.g. South of England League"});
        const athleteFieldStart = fields.children.length;

        
        const warmup = document.createElement("input"); warmup.type = "hidden"; warmup.className = "warmup-on-track"; warmup.value = "no"; fields.appendChild(warmup);
        const warmupChoices = document.createElement("fieldset"); warmupChoices.className = "visit-roles warmup-choices";
        const warmupLegend = document.createElement("legend"); warmupLegend.textContent = "Did you warm up on the track?"; warmupChoices.appendChild(warmupLegend); fields.appendChild(warmupChoices);
        const warmupRadioName = `warmup-on-track-${makeId()}`;
        [{value:"yes",label:"Yes"},{value:"no",label:"No"}].forEach(item => {
          const label = document.createElement("label"); label.className = "role-choice";
          const radio = document.createElement("input"); radio.type = "radio"; radio.name = warmupRadioName; radio.value = item.value; radio.checked = item.value === "no";
          radio.addEventListener("change", () => {
            if (!radio.checked) return;
            warmup.value = radio.value;
            warmup.dispatchEvent(new Event("change"));
          });
          warmup.addEventListener("change", () => { radio.checked = warmup.value === radio.value; });
          label.append(radio, document.createTextNode(` ${item.label}`)); warmupChoices.appendChild(label);
        });
        const warmupDetails = document.createElement("div"); warmupDetails.className = "warmup-details"; warmupDetails.hidden = true; fields.appendChild(warmupDetails);
        const warmupInputsGrid = document.createElement("div"); warmupInputsGrid.className = "warmup-details-grid"; warmupDetails.appendChild(warmupInputsGrid);
        const warmupDistanceLabel = document.createElement("label"); warmupDistanceLabel.textContent = "Warm-up distance on track (km)";
        const warmupDistance = document.createElement("input"); warmupDistance.type = "number"; warmupDistance.min = "0"; warmupDistance.step = "any"; warmupDistance.className = "warmup-distance"; warmupDistance.placeholder = "e.g. 2"; warmupDistance.disabled = true;
        warmupDistanceLabel.appendChild(warmupDistance); warmupInputsGrid.appendChild(warmupDistanceLabel);
        const warmupDurationLabel = document.createElement("label");
        warmupDurationLabel.textContent = "On-track warm-up duration";
        const warmupDurationPicker = document.createElement("div");
        warmupDurationPicker.className = "duration-picker";
        [["Hours", "warmup-hours", 99], ["Minutes", "warmup-minutes", 59], ["Seconds", "warmup-seconds", 59]].forEach(([caption, className, max]) => {
          const unitLabel = document.createElement("label");
          const unitCaption = document.createElement("span"); unitCaption.textContent = caption;
          const listId = `duration-options-${makeId()}`;
          const options = document.createElement("datalist"); options.id = listId;
          for (let value = 0; value <= max; value += 1) {
            const option = document.createElement("option"); option.value = String(value); options.appendChild(option);
          }
          const input = document.createElement("input"); input.type = "text"; input.inputMode = "numeric"; input.autocomplete = "off"; input.setAttribute("list", listId); input.className = className; input.placeholder = "0"; input.disabled = true;
          unitLabel.append(unitCaption, input, options); warmupDurationPicker.appendChild(unitLabel);
        });
        warmupDurationLabel.appendChild(warmupDurationPicker); warmupInputsGrid.appendChild(warmupDurationLabel);
        const warmupDurationInputs = [...warmupDurationPicker.querySelectorAll("input")];

        warmup.addEventListener("change", () => {
          const enabled = warmup.value === "yes";
          warmupDetails.hidden = !enabled;
          warmupDistance.disabled = !enabled;
          warmupDurationInputs.forEach(input => { input.disabled = !enabled; });

          if (!enabled) {
            warmupDistance.value = "";
            warmupDurationInputs.forEach(input => { input.value = ""; });
           }
        });

        addCompetitionEventRow = mountCompetitionEvents(fields, { addField, makeId });
        const athleteFields = document.createElement("div"); athleteFields.className = "athlete-fields";
        [...fields.children].slice(athleteFieldStart).forEach(node => athleteFields.appendChild(node));
        fields.appendChild(athleteFields);
        athleteFields.hidden = !selectedRoles.has("athlete");
        athleteFields.querySelectorAll("input,select,textarea").forEach(control => { control.disabled = athleteFields.hidden; });
      }
    }
    let previousMode = recordToEdit ? getVisitMode(recordToEdit) : mode.value;
    mode.addEventListener("change", () => {
      if (recordToEdit && !confirm("Changing visit mode deletes incompatible roles and mode-specific data. The date and Notes will be kept. Continue?")) { mode.value = previousMode; return; }
      selectedRoles = new Set(); previousMode = mode.value; renderRoleChoices(); renderModeFields();
    });
    renderRoleChoices(); renderModeFields();

    if (recordToEdit) {
      mode.value = getVisitMode(recordToEdit);
      selectedRoles = new Set(getVisitRoles(recordToEdit));
      renderRoleChoices();
      renderModeFields();
      notesInput.value = recordToEdit.notes || "";
      const dateInput = fields.querySelector(".visit-date");
      if (dateInput) dateInput.value = recordToEdit.date || "";
      if (getVisitMode(recordToEdit) === "training") {
        const distanceInput = fields.querySelector(".training-distance");
        if (distanceInput) distanceInput.value = (Number(recordToEdit.distanceMetres || 0) / 1000).toString();
        trainingTime.restore(recordToEdit);
      } else {
        const legacyMinutes = recordToEdit.durationMinutes == null ? null : Number(recordToEdit.durationMinutes);
        const totalDurationSeconds = recordToEdit.durationSeconds != null ? Number(recordToEdit.durationSeconds) : (legacyMinutes == null ? null : legacyMinutes * 60);
        if (totalDurationSeconds != null) {
          fields.querySelector(".training-hours").value = Math.floor(totalDurationSeconds / 3600);
          fields.querySelector(".training-minutes").value = Math.floor(totalDurationSeconds % 3600 / 60);
          fields.querySelector(".training-seconds").value = totalDurationSeconds % 60;
        }
        else if (getVisitMode(recordToEdit) === "competition") {
          const nameInput = fields.querySelector(".event-name");
          if (nameInput) nameInput.value = recordToEdit.eventName || "";


          const warmup = fields.querySelector(".warmup-on-track");
          const warmupDistance = fields.querySelector(".warmup-distance");
          if (warmup) {
            warmup.value = recordToEdit.warmupOnTrack ? "yes" : "no";
            warmup.dispatchEvent(new Event("change"));
          }
          if (warmupDistance && recordToEdit.warmupOnTrack) warmupDistance.value = (Number(recordToEdit.warmupDistanceMetres || 0) / 1000).toString();
          if (recordToEdit.warmupOnTrack) {
            const warmupSeconds = recordToEdit.warmupDurationSeconds != null
              ? Number(recordToEdit.warmupDurationSeconds)
              : Number(recordToEdit.warmupDurationMinutes || 0) * 60;
            fields.querySelector(".warmup-hours").value = Math.floor(warmupSeconds / 3600);
            fields.querySelector(".warmup-minutes").value = Math.floor(warmupSeconds % 3600 / 60);
            fields.querySelector(".warmup-seconds").value = warmupSeconds % 60;
          }

          restoreCompetitionEvents(fields, recordToEdit.events, addCompetitionEventRow, eventIdentity);
        }
      }
    }
    const athleteFieldsAfterLoad = fields.querySelector(".athlete-fields");
    if (athleteFieldsAfterLoad) athleteFieldsAfterLoad.querySelectorAll("input,select,textarea").forEach(control => { control.disabled = !selectedRoles.has("athlete"); });

    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (submitLifecycle.isBusyOrClosed()) return;
      const date = fields.querySelector(".visit-date")?.value;
      if (!date) { alert("Please select the visit date."); return; }
      let record;
      
      if (!selectedRoles.size) { alert("Select at least one role before saving."); return; }
      if (mode.value === "training") {
        const distanceInput = fields.querySelector(".training-distance");
        const km = distanceInput ? Number(distanceInput.value) : 0;
        if (selectedRoles.has("participant") && (!Number.isFinite(km) || km <= 0)) {
          alert("Please enter a distance greater than 0 km.");
          return;
        }
        let timeFields;
        try {
          timeFields = trainingTime.collect();
        } catch (error) {
          alert(error.message);
          return;
        }
        record = createVisitRecord(card.dataset.trackId, "training", {
          ...(recordToEdit ? { id: recordToEdit.id } : {}),
          date,
          ...(selectedRoles.has("participant") ? { distanceMetres: Math.round(km * 1000) } : {}),
          ...timeFields
        });
      } else {
        const eventName = fields.querySelector(".event-name").value.trim();
        if (!eventName) { alert("Please enter the competition name."); return; }
        if (!selectedRoles.has("athlete")) {
          record = createVisitRecord(card.dataset.trackId, "competition", { ...(recordToEdit ? { id: recordToEdit.id } : {}), date, eventName });
        } else {
        
        const competition = collectCompetitionEvents(fields, eventName);
        if (!competition) return;
        const { rows, events } = competition;
        
        const warmupOnTrack =
    fields.querySelector(".warmup-on-track").value === "yes";

  const warmupKm = warmupOnTrack
    ? Number(fields.querySelector(".warmup-distance").value)
    : 0;

  const warmupDurationParts = warmupOnTrack
    ? [".warmup-hours", ".warmup-minutes", ".warmup-seconds"].map(selector => fields.querySelector(selector).value.trim())
    : ["", "", ""];

  let warmupDurationSeconds = 0;

  if (
    warmupOnTrack &&
    (
  !Number.isFinite(warmupKm) ||
  warmupKm < 0 ||
  fields.querySelector(".warmup-distance").value.trim() === ""
    )
  ) {
    alert("Please enter the on-track warm-up distance.");
    return;
  }

  if (warmupOnTrack) {
    const durationLimits = [99, 59, 59];
    const invalidIndex = warmupDurationParts.findIndex((value, index) => value !== "" && (!/^\d+$/.test(value) || Number(value) > durationLimits[index]));
    if (invalidIndex !== -1) {
  const unit = ["hours (0–99)", "minutes (0–59)", "seconds (0–59)"][invalidIndex];
  alert(`Warm-up duration ${unit} must be a whole number within the allowed range.`);
  return;
    }

    warmupDurationSeconds = Number(warmupDurationParts[0] || 0) * 3600 + Number(warmupDurationParts[1] || 0) * 60 + Number(warmupDurationParts[2] || 0);

    if (warmupDurationSeconds <= 0) {
  alert("Warm-up duration must be greater than 00:00:00.");
  return;
    }
  }

  const preservedEvents = recordToEdit ? eventIdentity.merge(rows, events) : events;
  record = createVisitRecord(card.dataset.trackId, "competition", {
    ...(recordToEdit ? { id: recordToEdit.id } : {}),
    date,
    eventName,
    events: preservedEvents,
    warmupOnTrack,
    warmupDistanceMetres: Math.round(warmupKm * 1000),
    warmupDurationSeconds
  });

        }


      }
      record.roles = [...selectedRoles];
      record.notes = notesInput.value.trim();
      record.updatedAt = new Date().toISOString();
      const operationId = recordApi.createRecordId();
      if (recordToEdit) record = mergeEditedRecord(editBase, record, { previousMode: getVisitMode(editBase.snapshot), nextMode: mode.value, roles: [...selectedRoles], updatedAt: new Date().toISOString() });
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
    if (conflict.kind === "UNCHANGED") {
      preview?.remove();
      if (status?.dataset.externalConflict === "true") { status.textContent = ""; delete status.dataset.externalConflict; }
      return;
    }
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
