import { extraRunDistanceMetres } from "./extra-run-domain.mjs";
import { kilometreText } from "./visit-domain.mjs";
import { mountIntervalControls } from "./time-interval-controls.mjs";

export function mountExtraRunning(container, { addField, makeId, makeExtraId, dateField, trackId, trackZone, utcTime, originalVisit }) {
  const warning = document.createElement("p");
  warning.className = "extra-running-warning";
  warning.hidden = true;
  warning.setAttribute("role", "status");
  const group = document.createElement("fieldset");
  group.className = "extra-running";
  const title = document.createElement("legend");
  title.textContent = "Extra Running";
  const guidance = document.createElement("p");
  guidance.textContent = "Only include warm-up, recovery and cool-down runs completed on this track.";
  const list = document.createElement("div");
  const add = document.createElement("button");
  add.type = "button";
  add.className = "secondary extra-add-run";
  group.append(title, guidance, list, add);
  container.append(warning, group);
  const rows = [];

  function refresh() {
    add.textContent = rows.length ? "Add Another Run" : "Add Extra Running";

    for (const [index, entry] of rows.entries()) {
      entry.title.textContent = `Run ${index + 1}`;
      entry.remove.setAttribute("aria-label", `Remove run ${index + 1}`);
    }
  }

  function activityChanged() {
    group.dispatchEvent(new Event("activitychange", { bubbles: true }));
  }

  function addRow(original, sourceIndex) {
    const extraId = original?.extraId ?? makeExtraId();
    const row = document.createElement("fieldset");
    row.className = "extra-run-row";
    row.dataset.extraId = extraId;
    const title = document.createElement("legend");
    row.append(title);
    const distance = addField(row, "Distance (km)", "text", "extra-distance", { required: true, inputMode: "decimal" });
    const timeFields = document.createElement("div");
    timeFields.className = "training-fields-grid extra-time-fields";
    row.append(timeFields);
    const time = mountIntervalControls(timeFields, makeId, { addField, dateField, trackId, trackZone, utcTime, extra: true });
    if (original) {
      distance.value = kilometreText(original.distanceMetres);
      time.restore({ ...original, trackId, date: originalVisit.date });
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "secondary extra-remove-run";
    remove.textContent = "Remove run";
    row.append(remove);
    // Compare the restored input text, since kilometre Number conversion can lose a metre.
    const restoredDistance = original ? { text: distance.value, metres: original.distanceMetres } : null;
    const entry = { extraId, row, title, distance, restoredDistance, time, remove, sourceIndex };
    rows.push(entry);
    list.append(row);
    remove.addEventListener("click", () => {
      const index = rows.indexOf(entry);
      rows.splice(index, 1);
      time.dispose();
      row.remove();
      refresh();
      (rows[index]?.distance ?? rows[index - 1]?.distance ?? add).focus();
      activityChanged();
    });
    refresh();
    return distance;
  }

  add.addEventListener("click", () => {
    addRow().focus();
    activityChanged();
  });
  (originalVisit?.extraRuns ?? []).forEach(addRow);
  refresh();
  return {
    setActive(active, hasEvents) {
      group.hidden = !active;
      group.disabled = !active;
      const hasRuns = rows.some(({ row }) =>
        Array.from(row.querySelectorAll("input:not([type=radio])")).some(input =>
          input.value !== "" || input.validity.badInput));
      const activities = hasEvents && hasRuns ? "Competition Events and Extra Runs"
        : hasEvents ? "Competition Events" : hasRuns ? "Extra Runs" : "";
      warning.hidden = active || !activities;
      warning.textContent = warning.hidden ? "" : `${activities} will be removed when you save without the Athlete role.`;
    },
    collect(revision, advisory) {
      if (!rows.length) return {};
      const extraRuns = [];
      const sources = [];
      for (const [index, entry] of rows.entries()) {
        try {
          const { distance, restoredDistance } = entry;
          const distanceMetres = restoredDistance && distance.validity.valid && distance.value === restoredDistance.text
            ? restoredDistance.metres
            : extraRunDistanceMetres(distance.value);
          const fields = entry.time.collect({ advisory });
          const occurrence = entry.time.occurrence();
          extraRuns.push({ extraId: entry.extraId, distanceMetres, ...fields });
          sources.push({
            ...(entry.sourceIndex === undefined ? { index: null } : { index: entry.sourceIndex, extraId: entry.extraId }),
            ...(occurrence ? { occurrence } : {})
          });
        } catch (error) {
          throw new Error(`Extra Run ${index + 1} · ${error.message}`);
        }
      }
      return { extraRuns, extraRunSources: { revision, rows: sources } };
    }
  };
}
