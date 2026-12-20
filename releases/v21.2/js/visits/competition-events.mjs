import { markRequired } from "./visit-label.mjs";
import { distanceInputMetres } from "./visit-domain.mjs";
import { competitionEventPresentation } from "../shared/formatters.mjs";
import { EVENT_CONFIG, resolveEventConfiguration, competitionImplementGrams, validateCompetitionEvent } from "./visit-domain.mjs";

import {committedProfile} from "../app/profile-ui.mjs";
import {customWeight,effective,numberText} from "../profile.mjs";

export function categoryOrder(type,profile){
  const ids=Object.keys(EVENT_CONFIG[type].categories).filter(id=>id!=="relay");
  const priority=[profile.primary,...profile.other].filter(id=>ids.includes(id));
  return [...priority,...ids.filter(id=>!priority.includes(id)),...(type==="track"?["relay"]:[])];
}
function applyWeight(select,value){
  const grams=competitionImplementGrams(value);
  const preset=[...select.options].find(o=>grams!==null&&competitionImplementGrams(o.value)===grams);
  select.value=preset?.value??"Custom";
  select.dispatchEvent(new Event("change"));
  if(!preset)select.closest(".event-row").querySelector(".competition-weight-custom").value=numberText(value);
}

function canonicalClock(value) {
  return value?.length === 5 ? `${value}:00` : value || null;
}

export function mountCompetitionEvents(fields, {
  addField, makeId, dateField, trackId, trackZone, competitionTime, originalVisit
}) {
  const rowTimes = new WeakMap();
  const initialFields = new WeakMap();
  const fieldValues = row => Array.from(row.querySelectorAll("input:not([type=radio]), select"), control =>
    [control.className, control.value, control.validity.badInput]);

  function refreshTimes() {
    for (const row of eventsList.children) rowTimes.get(row).refresh();
  }
  dateField.addEventListener("input", refreshTimes);
  dateField.addEventListener("change", refreshTimes);

  const eventsHeading = document.createElement("h4"); eventsHeading.textContent = "Events entered"; eventsHeading.style.marginTop = "16px"; fields.appendChild(eventsHeading);
  const eventsList = document.createElement("div"); eventsList.className = "events-list"; fields.appendChild(eventsList);
  const addEventButton = document.createElement("button"); addEventButton.type = "button"; addEventButton.className = "secondary"; addEventButton.textContent = "Add another event"; fields.appendChild(addEventButton);

  function updateRemoveButtons() {
    for (const button of eventsList.querySelectorAll(".competition-remove-event")) {
      button.disabled = eventsList.children.length <= 1;
    }
  }

  function addEventRow(existing=false) {
    const profile=committedProfile();
    const defaults=effective(profile);
    let previousSlot;
    const row = document.createElement("div"); row.className = "event-row";
    const typeSelect = document.createElement("input"); typeSelect.type = "hidden"; typeSelect.className = "competition-event-type"; typeSelect.value = !existing && Object.hasOwn(EVENT_CONFIG.field.categories,profile.primary) ? "field" : "track"; row.appendChild(typeSelect);
    const typeChoices = document.createElement("fieldset"); typeChoices.className = "visit-roles competition-event-type-choices";
    const typeLegend = document.createElement("legend"); typeLegend.textContent = "Event type"; markRequired(typeLegend); typeChoices.appendChild(typeLegend); row.appendChild(typeChoices);
    const typeRadioName = `competition-event-type-${makeId()}`;
    ["track", "field"].forEach(value => {
      const label = document.createElement("label"); label.className = "role-choice";
      const radio = document.createElement("input"); radio.type = "radio"; radio.name = typeRadioName; radio.value = value; radio.checked = value === typeSelect.value;
      radio.addEventListener("change", () => {
        if (!radio.checked) return;
        typeSelect.value = radio.value;
        typeSelect.dispatchEvent(new Event("change"));
      });
      typeSelect.addEventListener("change", () => { radio.checked = typeSelect.value === radio.value; });
      label.append(radio, document.createTextNode(` ${EVENT_CONFIG[value].label}`)); typeChoices.appendChild(label);
    });
    const category = addField(row, "Event category", "select", "competition-event-category", {required:true,items:[]});
    const eventSelect = addField(row, "Event", "select", "competition-event-select", {required:true,items:[]});
    const eventStartTime = addField(row, "Event start time", "time", "competition-event-start-time", { required: false, step: "1" });
    const occurrence = addField(row, "Event start occurrence", "select", "competition-event-occurrence", { items: [] });
    const occurrenceLabel = occurrence.closest("label");
    const timeError = document.createElement("p");
    timeError.id = `competition-time-error-${makeId()}`;
    timeError.className = "small-label competition-time-error";
    timeError.setAttribute("aria-live", "polite");
    eventStartTime.setAttribute("aria-describedby", timeError.id);
    occurrence.setAttribute("aria-describedby", timeError.id);

    let original;
    let previousKey;
    let choice = "";
    function refresh({ advisory = false } = {}) {
      const time = canonicalClock(eventStartTime.value);
      const date = dateField.value;
      const sameStart = original && date === originalVisit.date && trackId === originalVisit.trackId &&
        time === canonicalClock(original.startTime);
      const zone = sameStart && original.startTimeUtc ? original.timeZone : trackZone;
      const key = JSON.stringify([date, trackId, time, zone]);
      if (previousKey !== key) {
        choice = sameStart ? original.startTimeUtc ?? "" : "";
        previousKey = key;
      }
      const resolution = time && date && competitionTime.resolveEventStart(date, time, zone);
      const candidates = resolution?.status === "fold" ? resolution.candidates : [];
      if (!candidates.some(candidate => candidate.utc === choice)) choice = "";
      const options = [
        new Option("Select an occurrence", ""),
        ...candidates.map((candidate, index) =>
          new Option(`${index === 0 ? "Earlier" : "Later"} occurrence (UTC${candidate.offset})`, candidate.utc))
      ];
      if (!advisory) {
        occurrence.replaceChildren(...options);
        occurrence.value = choice;
        occurrenceLabel.hidden = !candidates.length;
        occurrence.disabled = occurrenceLabel.hidden || eventStartTime.disabled;
      }

      let message = "";
      let blocked = false;
      if (eventStartTime.validity.badInput) {
        message = "Enter a complete Event start time or clear it.";
        blocked = true;
      } else if (resolution?.status === "gap") {
        message = "This start time does not exist at the venue. Change or clear it.";
        blocked = !sameStart;
      } else if (candidates.length && !choice) {
        message = sameStart
          ? "This saved start occurs twice. Select an occurrence to resolve it."
          : "This start occurs twice at the venue. Select an occurrence.";
        blocked = !sameStart || candidates.some(candidate => candidate.utc === original.startTimeUtc);
      } else if (resolution && !["unique", "fold"].includes(resolution.status)) {
        message = "The venue start time could not be resolved. Check the date and track or clear the start.";
        blocked = !sameStart;
      }
      if (!advisory) {
        timeError.textContent = message;
        timeError.hidden = !message;
        eventStartTime.setAttribute("aria-invalid", String(blocked && !candidates.length));
        occurrence.setAttribute("aria-invalid", String(blocked && Boolean(candidates.length)));
      }
      return { blocked, time, choice, control: candidates.length ? occurrence : eventStartTime };
    }
    rowTimes.set(row, {
      refresh,
      restore(event, originalIndex) {
        this.originalIndex = originalIndex;
        original = event;
        eventStartTime.defaultValue = event.startTime || "";
        eventStartTime.value = eventStartTime.defaultValue;
        previousKey = null;
        refresh();
      }
    });
    eventStartTime.addEventListener("input", refresh);
    eventStartTime.addEventListener("change", refresh);
    occurrence.addEventListener("change", () => { choice = occurrence.value; refresh(); });

    
    const dynamic = document.createElement("div"); dynamic.className = "event-dynamic-fields"; row.appendChild(dynamic);
    const resultContainer = document.createElement("div"); resultContainer.className = "competition-result-container";
    const startResultGrid = document.createElement("div"); startResultGrid.className = "event-start-result-grid";
    startResultGrid.append(eventStartTime.closest("label"), resultContainer); row.append(startResultGrid, occurrenceLabel, timeError);
    const eventError = document.createElement("p");
    eventError.id = `competition-event-error-${makeId()}`;
    eventError.className = "small-label competition-event-error";
    eventError.hidden = true;
    eventError.setAttribute("aria-live", "polite");
    row.appendChild(eventError);
    function renderEventOptions() {
      const categoryConfig = EVENT_CONFIG[typeSelect.value].categories[category.value];
      const options = [...Object.keys(categoryConfig.events).map(name => ({value:name,label:name})), {value:"Other",label:"Other"}];
      eventSelect.replaceChildren();
      options.forEach(item=>{const option=document.createElement("option");option.value=item.value;option.textContent=item.label;eventSelect.appendChild(option);});
      renderDynamicFields();
    }
    function renderCategories() {
      const categoryConfig = EVENT_CONFIG[typeSelect.value].categories;
      category.replaceChildren();
      categoryOrder(typeSelect.value,profile).forEach(value => { const item=categoryConfig[value]; const option=document.createElement("option"); option.value=value; option.textContent=item.label; category.appendChild(option); });
      renderEventOptions();
    }
    function renderDynamicFields() {
      const height=dynamic.querySelector(".competition-hurdle-height");
      const prior=height?.value==="Custom"?dynamic.querySelector(".competition-hurdle-height-custom")?.value:height?.value;
      dynamic.replaceChildren();
      resultContainer.replaceChildren();
      const name = eventSelect.value;
      const categoryConfig = EVENT_CONFIG[typeSelect.value].categories[category.value];
      const definition = categoryConfig.events[name] || (name === "Other" ? EVENT_CONFIG.specialEvents.other : null);
      const isFieldEvent = typeSelect.value === "field";
      if (isFieldEvent) {
        addField(resultContainer, "Result (metres, two decimal places)", "number", "competition-result-value", {required:true,min:"0",step:"any",placeholder:definition?.resultPlaceholder || "Enter result in metres"});
      } else if (definition?.resultType === "distance") {
        const distanceInput = addField(resultContainer, "Distance covered (whole metres)", "text", "competition-result-distance", {required:true,placeholder:definition.resultPlaceholder || "e.g. 15200"});
        distanceInput.inputMode = "numeric";
      } else {
        addField(resultContainer, "Result / time", "text", "competition-result-time", {required:true,placeholder:definition?.resultPlaceholder || "e.g. 12.45, 1:08.6 or 1:02:03.45"});
      }
      if (name === "Other") {
        addField(dynamic, isFieldEvent ? "Custom field event name" : "Custom event name", "text", "competition-custom-name", {required:true,placeholder:"Enter event name"});
        if (!isFieldEvent) addField(dynamic, "Running distance to count (metres)", "text", "competition-manual-distance-metres", {required:true,inputMode:"numeric",value:"0"});
      }
      const oldSlot=previousSlot;
      previousSlot=null;
      if (definition?.hurdleType) {
        const isSteeplechase = definition.hurdleType === "steeplechase";
        const heightOptions = isSteeplechase ? EVENT_CONFIG.rules.steeplechaseHeights : EVENT_CONFIG.rules.hurdleHeights;
        const hurdle = addField(dynamic, isSteeplechase ? "Obstacle / barrier height" : "Hurdle height", "select", "competition-hurdle-height", {required:true,items:[...heightOptions.map(value=>({value,label:value})),{value:"Custom",label:"Custom"}]});
        hurdle.addEventListener("change", () => {
          dynamic.querySelector(".competition-hurdle-height-custom-label")?.remove();
          if (hurdle.value === "Custom") {
            const label = document.createElement("label"); label.className = "competition-hurdle-height-custom-label"; label.textContent = "Custom height (metres; numbers only)";
            markRequired(label);
            const input = document.createElement("input"); input.type = "number"; input.min = "0.001"; input.step = "any"; input.required = true; input.className = "competition-hurdle-height-custom"; input.placeholder = "e.g. 0.762";
            label.appendChild(input); dynamic.appendChild(label);
          }
        });
      }
      if (!existing && definition?.hurdleType) {
        const slot=definition.hurdleType==="steeplechase"?"sc":["300mH","400mH"].includes(name)?"long":"short";
        const value=slot===oldSlot && parseFloat(prior)>0 ? prior : defaults[slot];
        previousSlot=slot;
        const select=dynamic.querySelector(".competition-hurdle-height");
        select.value=[...select.options].some(o=>o.value===value)?value:"Custom";
        if(select.value==="Custom"){
          select.dispatchEvent(new Event("change"));
          dynamic.querySelector(".competition-hurdle-height-custom").value=value;
        }
      }
      if (definition?.implementWeights) {
        const items=definition.implementWeights.map(value=>({value,label:value}));
        items.push({value:"Custom",label:"Custom Weight"});
        const select=addField(dynamic,"Implement weight","select","competition-implement-weight",{required:true,items});
        select.addEventListener("change",()=>{
          dynamic.querySelector(".competition-weight-custom")?.closest("label")?.remove();
          if(select.value==="Custom"){
            const input=addField(dynamic,"Weight (kg)","text","competition-weight-custom",{required:true,placeholder:"e.g. 5.125"});
            input.inputMode="decimal";
          }
        });
        if(!existing)applyWeight(select,defaults[{"Shot put":"sp",Discus:"dt",Javelin:"jt",Hammer:"ht"}[name]]);
      }
      if (!isFieldEvent && name !== "Other") {
        const note = document.createElement("p"); note.className = "small-label";
        note.textContent = definition.distanceFromResult
          ? "Competition distance is taken from the result (metres)."
          : `Competition distance counted automatically: ${definition.distanceMetres} m${definition.distanceConvention === "one-leg" ? " (one leg only)" : ""}.`;
        dynamic.appendChild(note);
      } else if (isFieldEvent) {
        const note = document.createElement("p"); note.className = "small-label"; note.textContent = "Field events do not add a competition running distance."; dynamic.appendChild(note);
      }
    }
    typeSelect.addEventListener("change", renderCategories);
    category.addEventListener("change", renderEventOptions);
    eventSelect.addEventListener("change", renderDynamicFields);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "secondary competition-remove-event";
    remove.textContent = "Remove event";
    remove.addEventListener("click", () => {
      if (eventsList.children.length <= 1) return;
      const neighbour = row.nextElementSibling ?? row.previousElementSibling;
      row.remove();
      updateRemoveButtons();
      fields.dispatchEvent(new Event("activitychange", { bubbles: true }));
      neighbour.querySelector(".competition-event-start-time").focus();
    });
    row.appendChild(remove);
    eventsList.appendChild(row);
    updateRemoveButtons();
    renderCategories();
    refresh();
    initialFields.set(row, JSON.stringify(fieldValues(row)));
  }
  addEventButton.addEventListener("click", () => {
    addEventRow();
    fields.dispatchEvent(new Event("activitychange", { bubbles: true }));
  });
  addEventRow(Boolean(originalVisit?.events?.length));
  return {
    addEventRow, rowTimes,
    hasActivity: () => Array.from(eventsList.children).some(row =>
      JSON.stringify(fieldValues(row)) !== initialFields.get(row))
  };
}

export function restoreCompetitionEvents(fields, visit, competitionTime, { addEventRow, rowTimes }, eventIdentity) {
  const savedEvents = competitionEventPresentation(visit, competitionTime);
  const eventsList = fields.querySelector(".events-list");
  if (savedEvents.length && eventsList && addEventRow) {
    for (let i = 1; i < savedEvents.length; i++) addEventRow(true);
    const rows = [...eventsList.querySelectorAll(".event-row")];
    savedEvents.forEach(({ event: saved, originalIndex }, index) => {
      const row = rows[index];
      if (!row) return;
      eventIdentity.bind(row, saved, originalIndex);

      rowTimes.get(row).restore(saved, originalIndex);

      const typeSelect = row.querySelector(".competition-event-type");
      const category = row.querySelector(".competition-event-category");
      const eventNameBase = (saved.eventName || "").split(" (")[0];
      const savedSelection = saved.selectedEvent || eventNameBase;
      const savedConfiguration = resolveEventConfiguration({ ...saved, selectedEvent: savedSelection });
      if (savedConfiguration) {
        typeSelect.value = savedConfiguration.type;
        typeSelect.dispatchEvent(new Event("change"));
        category.value = savedConfiguration.category;
        category.dispatchEvent(new Event("change"));
      }
      const eventSelect = row.querySelector(".competition-event-select");
      let selected = savedSelection;
      if (![...eventSelect.options].some(option => option.value === selected)) selected = "Other";
      eventSelect.value = selected || "Other";
      eventSelect.dispatchEvent(new Event("change"));
      const customNameInput = row.querySelector(".competition-custom-name");
      if (customNameInput && selected === "Other") customNameInput.value = saved.eventName ?? "";
      const resultValueInput = row.querySelector(".competition-result-value");
      const resultDistanceInput = row.querySelector(".competition-result-distance");
      if (resultValueInput) resultValueInput.value = saved.result ?? "";
      if (resultDistanceInput) resultDistanceInput.value = saved.result ?? "";
      const timeInput = row.querySelector(".competition-result-time");
      if (timeInput && saved.result != null) timeInput.value = String(saved.result);
      const hurdleSelect = row.querySelector(".competition-hurdle-height");
      if (hurdleSelect && saved.hurdleHeight) {
        const known = [...hurdleSelect.options].some(option => option.value === saved.hurdleHeight);
        hurdleSelect.value = known ? saved.hurdleHeight : "Custom";
        hurdleSelect.dispatchEvent(new Event("change"));
        if (!known) {
          const customHeight = row.querySelector(".competition-hurdle-height-custom");
          if (customHeight) customHeight.value = String(saved.hurdleHeight).trim().replace(/\s*m$/i, "");
        }
      }
      const weightSelect = row.querySelector(".competition-implement-weight");
      if (weightSelect && saved.implementWeight) {
        applyWeight(weightSelect,saved.implementWeight);
      }
      const manualDistance = row.querySelector(".competition-manual-distance-metres");
      if (manualDistance) manualDistance.value = String(saved.distanceMetres || 0);
    });
  }
}

export function collectCompetitionEvents(fields, { rowTimes }, { advisory = false } = {}) {
  const rows = [...fields.querySelectorAll(".event-row")];
  if (!rows.length) return;

  const events = [];
  let firstInvalid;
  for (const row of rows) {
    const timing = rowTimes.get(row).refresh({ advisory });
    if (timing.blocked) firstInvalid ??= timing.control;
    const startTime = timing.time;

    const eventType = row.querySelector(".competition-event-type").value;
    const category = row.querySelector(".competition-event-category").value;
    const selectedName = row.querySelector(".competition-event-select").value;
    const resolvedEvent = resolveEventConfiguration({ eventType, eventCategory: category, selectedEvent: selectedName });
    const definition = resolvedEvent?.definition;
    const customName = row.querySelector(".competition-custom-name")?.value;
    let result = "";
    const fieldResultInput = row.querySelector(".competition-result-value");
    const distanceResultInput = row.querySelector(".competition-result-distance");
    if (fieldResultInput) {
      result = fieldResultInput.value;
    } else if (distanceResultInput) {
      result = distanceResultInput.value;
    } else {
      result = row.querySelector(".competition-result-time")?.value || "";
    }
    const baseName = selectedName === "Other" ? customName : selectedName;
    let distanceMetres = 0;
    let displayName = baseName;
    if (eventType !== "field") {
      if (definition?.distanceFromResult) {
        distanceMetres = distanceInputMetres(result, false);
      } else if (selectedName === "Other") {
        distanceMetres = distanceInputMetres(row.querySelector(".competition-manual-distance-metres")?.value, false);
      } else {
        distanceMetres = definition?.distanceMetres;
      }
      const hurdleSelect = row.querySelector(".competition-hurdle-height");
      let hurdle = hurdleSelect?.value || null;
      if (hurdle === "Custom") hurdle = row.querySelector(".competition-hurdle-height-custom")?.value.trim() || "Custom";
      if (hurdle) displayName += ` (${selectedName.endsWith(" SC") ? "barrier" : "hurdle"} height: ${hurdle}${/^\d/.test(hurdle) && !hurdle.includes("m") ? " m" : ""})`;
    }
    const weightField=row.querySelector(".competition-weight-custom");
    const weight=weightField?customWeight(weightField.value):row.querySelector(".competition-implement-weight")?.value;
    if (weight) displayName += ` (${weight})`;
    const hurdleSelect = row.querySelector(".competition-hurdle-height");
    let savedHurdle = hurdleSelect?.value || null;
    if (savedHurdle === "Custom") savedHurdle = row.querySelector(".competition-hurdle-height-custom")?.value.trim() || null;
    const item = { eventName: displayName,
             eventType,
             eventCategory: category,
             selectedEvent: selectedName,
             startTime,
             ...(timing.choice ? { startTimeUtc: timing.choice } : {}),
             result,
             distanceMetres,
             hurdleHeight: savedHurdle,
            implementWeight: weight || null
           };
    events.push(item);
    const groupError = row.querySelector(".competition-event-error");
    if (!advisory) row.querySelector(`[aria-describedby="${groupError.id}"]`)?.removeAttribute("aria-describedby");
    let control = row.querySelector(".competition-result-value, .competition-result-distance, .competition-result-time");
    let message = "";
    try {
      if(weightField&&!weight){
        control=weightField;
        throw Error("Enter positive kg with up to three decimal places.");
      }
      if (!definition) {
        control = row.querySelector(".competition-event-select");
        throw new Error("Select a valid Event configuration.");
      }
      if (selectedName === "Other" && !customName?.trim()) {
        control = row.querySelector(".competition-custom-name");
        throw new Error("Enter a custom Event name.");
      }
      if (hurdleSelect?.value === "Custom" && !(Number(savedHurdle) > 0)) {
        control = row.querySelector(".competition-hurdle-height-custom");
        throw new Error("Enter a valid custom hurdle height.");
      }
      if (distanceMetres === null && eventType === "track" && selectedName === "Other") {
        control = row.querySelector(".competition-manual-distance-metres");
        throw Error("Enter whole metres from 0 to 9007199254740991.");
      }
      validateCompetitionEvent({ ...item, startTime: null }, "Event");
    } catch (error) {
      message = error.message;
      firstInvalid ??= control;
    }
    if (!advisory) {
      groupError.textContent = message;
      groupError.hidden = !message;
      if (message && control) control.setAttribute("aria-describedby", groupError.id);
    }
  }
  if (firstInvalid) {
    if (!advisory) firstInvalid.focus();
    return;
  }
  // Keep source bindings aligned with payload order even when the form displays a chronological view.
  const submission = rows.map((row, index) => ({
    row, event: events[index], originalIndex: rowTimes.get(row).originalIndex ?? Infinity
  })).sort((left, right) => left.originalIndex === right.originalIndex ? 0 : left.originalIndex - right.originalIndex);
  return { rows: submission.map(item => item.row), events: submission.map(item => item.event) };
}
