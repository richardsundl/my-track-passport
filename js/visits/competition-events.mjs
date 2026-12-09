import { EVENT_CONFIG, resolveEventConfiguration, exceedsScoringTableLimit } from "./visit-domain.mjs";

export function normalizeTrackTimeResult(value) {
  const parts = String(value ?? "").trim().split(":");
  if (!parts.length || parts.length > 3 || parts.some(part => !part)) return null;
  const lastIndex = parts.length - 1;
  if (parts.some((part, index) => index !== lastIndex && !/^\d{1,2}$/.test(part))) return null;
  if (!/^\d{1,2}(?:\.\d{1,2})?$/.test(parts[lastIndex])) return null;

  const values = parts.map(Number);
  const seconds = values[lastIndex];
  if (seconds >= 60) return null;
  if (parts.length >= 2 && values[lastIndex - 1] >= 60) return null;
  if (parts.length === 3 && values[0] > 99) return null;

  if (!parts[lastIndex].includes(".")) parts[lastIndex] += ".0";
  return parts.join(":");
}

export function normalizeFieldResult(value) {
  const text = String(value ?? "").trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  return `${whole}.${fraction.padEnd(2, "0")}`;
}

export function mountCompetitionEvents(fields, { addField, makeId }) {
  const eventsHeading = document.createElement("h4"); eventsHeading.textContent = "Events entered"; eventsHeading.style.marginTop = "16px"; fields.appendChild(eventsHeading);
  const eventsList = document.createElement("div"); eventsList.className = "events-list"; fields.appendChild(eventsList);
  const addEventButton = document.createElement("button"); addEventButton.type = "button"; addEventButton.className = "secondary"; addEventButton.textContent = "Add another event"; fields.appendChild(addEventButton);

  function addEventRow() {
    const row = document.createElement("div"); row.className = "event-row";
    const typeSelect = document.createElement("input"); typeSelect.type = "hidden"; typeSelect.className = "competition-event-type"; typeSelect.value = "track"; row.appendChild(typeSelect);
    const typeChoices = document.createElement("fieldset"); typeChoices.className = "visit-roles competition-event-type-choices";
    const typeLegend = document.createElement("legend"); typeLegend.textContent = "Event type"; typeChoices.appendChild(typeLegend); row.appendChild(typeChoices);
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
    const eventStartTime = addField(row, "Event start time", "time", "competition-event-start-time", { required: false });
    
    const dynamic = document.createElement("div"); dynamic.className = "event-dynamic-fields"; row.appendChild(dynamic);
    const resultContainer = document.createElement("div"); resultContainer.className = "competition-result-container";
    const startResultGrid = document.createElement("div"); startResultGrid.className = "event-start-result-grid";
    startResultGrid.append(eventStartTime.closest("label"), resultContainer); row.appendChild(startResultGrid);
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
      Object.entries(categoryConfig).forEach(([value, item]) => { const option=document.createElement("option"); option.value=value; option.textContent=item.label; category.appendChild(option); });
      renderEventOptions();
    }
    function renderDynamicFields() {
      dynamic.replaceChildren();
      resultContainer.replaceChildren();
      const name = eventSelect.value;
      const categoryConfig = EVENT_CONFIG[typeSelect.value].categories[category.value];
      const definition = categoryConfig.events[name] || (name === "Other" ? EVENT_CONFIG.specialEvents.other : null);
      const isFieldEvent = typeSelect.value === "field";
      if (isFieldEvent) {
        addField(resultContainer, "Result (metres; numbers only)", "number", "competition-result-value", {required:true,min:"0",step:"any",placeholder:definition?.resultPlaceholder || "Enter result in metres"});
      } else if (definition?.resultType === "distance") {
        const distanceInput = addField(resultContainer, "Distance covered (whole metres)", "text", "competition-result-distance", {required:true,placeholder:definition.resultPlaceholder || "e.g. 15200"});
        distanceInput.inputMode = "numeric";
      } else {
        addField(resultContainer, "Result / time", "text", "competition-result-time", {required:true,placeholder:definition?.resultPlaceholder || "e.g. 12.45, 1:08.6 or 1:02:03"});
      }
      if (name === "Other") {
        addField(dynamic, isFieldEvent ? "Custom field event name" : "Custom event name", "text", "competition-custom-name", {required:true,placeholder:"Enter event name"});
        if (!isFieldEvent) addField(dynamic, "Running distance to count (metres)", "number", "competition-manual-distance-metres", {required:true,min:"0",step:"1",value:"0"});
      }
      if (definition?.hurdleType) {
        const isSteeplechase = definition.hurdleType === "steeplechase";
        const heightOptions = isSteeplechase ? EVENT_CONFIG.rules.steeplechaseHeights : EVENT_CONFIG.rules.hurdleHeights;
        const hurdle = addField(dynamic, isSteeplechase ? "Obstacle / barrier height" : "Hurdle height", "select", "competition-hurdle-height", {required:true,items:[...heightOptions.map(value=>({value,label:value})),{value:"Custom",label:"Custom"}]});
        hurdle.addEventListener("change", () => {
          dynamic.querySelector(".competition-hurdle-height-custom-label")?.remove();
          if (hurdle.value === "Custom") {
            const label = document.createElement("label"); label.className = "competition-hurdle-height-custom-label"; label.textContent = "Custom height (metres; numbers only)";
            const input = document.createElement("input"); input.type = "number"; input.min = "0.001"; input.step = "any"; input.required = true; input.className = "competition-hurdle-height-custom"; input.placeholder = "e.g. 0.762";
            label.appendChild(input); dynamic.appendChild(label);
          }
        });
      }
      if (definition?.implementWeights) addField(dynamic, "Implement weight", "select", "competition-implement-weight", {required:true,items:definition.implementWeights.map(value=>({value,label:value}))});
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
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "secondary"; remove.textContent = "Remove event"; remove.addEventListener("click", () => { if (eventsList.children.length > 1) row.remove(); }); row.appendChild(remove);
    eventsList.appendChild(row);
    renderCategories();
  }
  addEventButton.addEventListener("click", addEventRow); addEventRow();
  return addEventRow;
}

export function restoreCompetitionEvents(fields, events, addEventRow, eventIdentity) {
  const savedEvents = Array.isArray(events) ? events : [];
  const eventsList = fields.querySelector(".events-list");
  if (savedEvents.length && eventsList && addEventRow) {
    for (let i = 1; i < savedEvents.length; i++) addEventRow();
    const rows = [...eventsList.querySelectorAll(".event-row")];
    savedEvents.forEach((saved, index) => {
      const row = rows[index];
      if (!row) return;
      eventIdentity.bind(row, saved);

  const eventStartTimeInput =
    row.querySelector(".competition-event-start-time");

  if (eventStartTimeInput) {
    eventStartTimeInput.value = saved.startTime || "";
  }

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
      if (customNameInput) {
        let customName = saved.eventName || "";
        customName = customName.replace(/\s+\((?:hurdle|barrier) height:.*$/, "").replace(/\s+\((?:\d+(?:\.\d+)?\s*(?:kg|g))\)$/, "");
        if (selected === "Other") customNameInput.value = customName;
      }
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
          if (customHeight) customHeight.value = String(saved.hurdleHeight).replace(/\s*m$/i, "");
        }
      }
      const weightSelect = row.querySelector(".competition-implement-weight");
      if (weightSelect && saved.implementWeight) weightSelect.value = saved.implementWeight;
      const manualDistance = row.querySelector(".competition-manual-distance-metres");
      if (manualDistance) manualDistance.value = String(saved.distanceMetres || 0);
    });
  }
}

export function collectCompetitionEvents(fields, eventName) {
  const rows = [...fields.querySelectorAll(".event-row")];

  let invalidTrackTimeResult = false;
  let invalidFieldResult = false;
  const events = rows.map(row => {
     const startTime =
     row.querySelector(".competition-event-start-time").value || null;

    const eventType = row.querySelector(".competition-event-type").value;
    const category = row.querySelector(".competition-event-category").value;
    const selectedName = row.querySelector(".competition-event-select").value;
    const resolvedEvent = resolveEventConfiguration({ eventType, eventCategory: category, selectedEvent: selectedName });
    const definition = resolvedEvent.definition;
    const customName = row.querySelector(".competition-custom-name")?.value.trim();
    let result = "";
    const fieldResultInput = row.querySelector(".competition-result-value");
    const distanceResultInput = row.querySelector(".competition-result-distance");
    if (fieldResultInput) {
      result = fieldResultInput.value.trim();
    } else if (distanceResultInput) {
      result = distanceResultInput.value.trim();
    } else {
      result = row.querySelector(".competition-result-time")?.value.trim() || "";
    }
    if (eventType === "track" && !definition.distanceFromResult) {
      const normalizedResult = normalizeTrackTimeResult(result);
      if (normalizedResult === null) invalidTrackTimeResult = true;
      else result = normalizedResult;
    } else if (eventType === "field") {
      const normalizedResult = normalizeFieldResult(result);
      if (normalizedResult === null) invalidFieldResult = true;
      else result = normalizedResult;
    }
    const baseName = selectedName === "Other" ? customName : selectedName;
    let distanceMetres = 0;
    let displayName = baseName;
    if (eventType !== "field") {
      if (definition.distanceFromResult) {
        distanceMetres = Math.round(Number(result || 0));
      } else if (selectedName === "Other") {
        distanceMetres = Math.round(Number(row.querySelector(".competition-manual-distance-metres")?.value || 0));
      } else {
        distanceMetres = Math.round(Number(definition.distanceMetres || 0));
      }
      const hurdleSelect = row.querySelector(".competition-hurdle-height");
      let hurdle = hurdleSelect?.value || null;
      if (hurdle === "Custom") hurdle = row.querySelector(".competition-hurdle-height-custom")?.value.trim() || "Custom";
      if (hurdle) displayName += ` (${selectedName.endsWith(" SC") ? "barrier" : "hurdle"} height: ${hurdle}${/^\d/.test(hurdle) && !hurdle.includes("m") ? " m" : ""})`;
    }
    const weight = row.querySelector(".competition-implement-weight")?.value;
    if (weight) displayName += ` (${weight})`;
    const hurdleSelect = row.querySelector(".competition-hurdle-height");
    let savedHurdle = hurdleSelect?.value || null;
    if (savedHurdle === "Custom") savedHurdle = row.querySelector(".competition-hurdle-height-custom")?.value.trim() || null;
    return { eventName: displayName,
             eventType,
             eventCategory: category,
             selectedEvent: selectedName,
             startTime,
             result,
             distanceMetres,
             hurdleHeight: savedHurdle,
            implementWeight: weight || null
           };
  });
  if (!eventName) { alert("Please enter the competition name."); return; }
  if (invalidTrackTimeResult) {
    alert("Enter a track time as ss, m:ss or h:mm:ss (up to 99 hours), with seconds and minutes from 0 to 59 and at most 2 decimal places.");
    return;
  }
  if (invalidFieldResult) {
    alert("Enter a field result as a whole number or with 1 or 2 decimal places, e.g. 6, 6.1 or 6.25.");
    return;
  }
  if (events.some(item => resolveEventConfiguration(item)?.definition?.distanceFromResult && (!/^\d+$/.test(item.result) || Number(item.result) <= 0))) {
    alert("For a 1 hour run, enter a positive whole number of metres.");
    return;
  }
  const tooGoodEvent = events.find(exceedsScoringTableLimit);
  if (tooGoodEvent) {
    alert(`That result looks too good to be true: ${tooGoodEvent.eventName} exceeds the men's World Athletics scoring-table limit.`);
    return;
  }
  if (!events.length || events.some((item, index) => {
    const row = rows[index];
    if (!item.eventName || !item.result) return true;
    const definition = resolveEventConfiguration(item)?.definition;
    if (definition?.distanceFromResult && (!Number.isFinite(item.distanceMetres) || item.distanceMetres <= 0)) return true;
    if (item.selectedEvent === "Other" && !row.querySelector(".competition-custom-name")?.value.trim()) return true;
    if (item.selectedEvent === "Other" && item.eventType === "track" && (!Number.isFinite(item.distanceMetres) || item.distanceMetres < 0)) return true;
    if (definition?.implementWeights && !item.implementWeight) return true;
    const hurdleSelect = row.querySelector(".competition-hurdle-height");
    if (hurdleSelect?.value === "Custom") {
      const customHeight = Number(row.querySelector(".competition-hurdle-height-custom")?.value);
      if (!Number.isFinite(customHeight) || customHeight <= 0) return true;
    }
    return false;
  })) { alert("Please complete each event, result, and any required distance, hurdle height or implement weight. Remove any unused event row."); return; }
  return { rows, events };
}
