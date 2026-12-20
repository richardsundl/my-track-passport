import { formatDurationSeconds } from "../shared/formatters.mjs";
import { readTrainingDurationSeconds } from "./visit-domain.mjs";

const trainingUnits = [
  ["Hours", "training-hours", 99, 3600],
  ["Minutes", "training-minutes", 59, 60],
  ["Seconds", "training-seconds", 59, 1]
];

export function mountIntervalControls(fields, makeId, { addField, dateField, trackId, trackZone, utcTime, extra = false }) {
  const listeners = new AbortController();
  const listen = (element, type, update) => element.addEventListener(type, update, { signal: listeners.signal });
  const durationLabel = extra ? "Duration" : "Training duration";
  const startGroup = document.createElement("div");
  startGroup.className = "training-start-group";
  fields.append(startGroup);
  const start = addField(startGroup, "Start time", "time", "training-start-time", { step: "1" });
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

  const durationMode = addMode("duration", durationLabel);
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

  const zoneLabel = document.createElement("p");
  zoneLabel.className = "training-zone-label";
  start.closest("label").after(zoneLabel);

  function choice(parent, className, caption) {
    const label = document.createElement("label");
    label.className = "training-time-selection";
    label.textContent = caption;
    const select = document.createElement("select");
    select.className = className;
    select.setAttribute("aria-describedby", hint.id);
    label.append(select);
    parent.append(label);
    return { label, select };
  }

  const startChoice = choice(startGroup, "training-start-occurrence", "Start time occurrence");
  startChoice.label.classList.add("training-start-occurrence-field");
  const finishChoice = choice(finishMode.group, "training-finish-candidate", "Finish time occurrence or date");
  start.setAttribute("aria-describedby", hint.id);
  hint.setAttribute("role", "status");

  let useFinish = false;
  let durationDraft = [];
  let finishDraft = "";
  let original;
  let restoredStart;
  let invalidStoredDuration = false;
  let startKey = null;
  let startUtcChoice = "";
  let finishUtcChoice = "";
  let snapshotAbandoned = false;
  let current;

  const emptyDuration = () => units.map(() => "");
  const durationInput = () => units.map(input => input.value);
  const clock = value => value.length === 5 ? value + ":00" : value;
  const offsetText = value => `UTC${value}`;
  const allTimeFields = ["startTime", "durationSeconds", "durationMinutes", "timeZone", "startTimeUtc"];

  function readDuration(values) {
    let seconds = 0;
    for (const [index, [caption, , max, multiplier]] of trainingUnits.entries()) {
      const value = values[index].trim();
      if (value !== "" && (!/^\d+$/.test(value) || Number(value) > max)) {
        throw new Error(`${durationLabel} ${caption.toLowerCase()} must be a whole number from 0 to ${max}.`);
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

  function showChoice(control, options, selected) {
    const signature = JSON.stringify(options);
    if (signature !== control.signature) {
      control.signature = signature;
      const makeOption = (label, value) => new Option(label, value);
      control.select.replaceChildren(makeOption("Select an option", ""),
        ...options.map(({label, value}) => makeOption(label, value)));
    }
    control.label.hidden = options.length === 0;
    control.select.disabled = control.label.hidden;
    control.select.value = selected || "";
  }

  function messageFor(status, field) {
    if (status === "gap") return `This local ${field} time does not exist. Enter another time.`;
    if (status === "fold") return "This local start time occurs twice. Select which occurrence you mean.";
    if (status === "invalid-input") return `Enter a valid local ${field} date and time.`;
    if (status === "adapter-unavailable") return "Time-zone conversion is unavailable. You can save a visit without times.";
    return "The track time zone is unavailable. Check the track or save without times.";
  }

  function calculate() {
    const date = dateField.value;
    const startTime = clock(restoredStart ?? start.value);
    const sameWall = original && original.trackId === trackId && date === original.date &&
      startTime === clock(original.startTime ?? "");
    const snapshot = sameWall && original.startTimeUtc && !snapshotAbandoned ? original : null;
    const zone = snapshot?.timeZone ?? trackZone;
    const key = JSON.stringify([date,startTime,zone]);
    if (key !== startKey) {
      if (startKey !== null) startUtcChoice = "";
      startKey = key;
    }
    if (!startUtcChoice && snapshot && startKey === key) startUtcChoice = snapshot.startTimeUtc;

    const result = { zone, sameWall, startTime, options: [], ends: [], duration: null, end: null, error: "" };
    let seconds = null;
    if (!useFinish) {
      try { seconds = readDuration(durationInput()); }
      catch (error) { result.error = error.message; }
      result.duration = seconds;
    }
    if (invalidStoredDuration) result.error = extra ? "Correct or clear the saved duration." : "Correct or clear the saved training duration.";
    if (start.validity.badInput || (useFinish && finish.validity.badInput)) {
      result.error = "Enter a valid time, including hours, minutes and seconds.";
    }
    if (result.error) return result;

    const finishClock = useFinish ? clock(finish.value) : "";
    if (!startTime && !finishClock && (useFinish || seconds === 0)) {
      if (useFinish && durationDraft.some(value => value.trim() && (extra || !/^0+$/.test(value.trim())))) result.error = "Switch to " + durationLabel + " to complete or clear the entered duration.";
      else if (!useFinish && finishDraft) result.error = "Switch to Finish time to complete or clear the entered finish time.";
      else if (extra && !useFinish && durationInput().some(value => value.trim())) result.error = "Provide a Start Time and positive duration, or clear the duration fields.";
      else result.untimed = true;
      return result;
    }
    if (!startTime || (useFinish ? !finishClock : !seconds)) {
      result.error = useFinish ? extra ? "Provide both Start Time and Finish Time, or clear both." : "Provide both a training start time and finish time, or clear both."
        : extra ? "Provide both Start Time and a positive duration, or clear both." : "Provide both a training start time and a positive duration, or clear both.";
      return result;
    }

    const resolution = utcTime.select(date, startTime, zone);
    let startInstant = resolution;
    let occurrence;
    if (resolution.status === "fold") {
      result.options = resolution.candidates.map((candidate, index) => ({
        value: candidate.utc,
        label: `${index === 0 ? "First" : "Second"} occurrence — ${startTime} (${offsetText(candidate.offset)})`
      }));
      const index = resolution.candidates.findIndex(candidate => candidate.utc === startUtcChoice);
      if (index !== -1) {
        occurrence = index === 0 ? "earlier" : "later";
        startInstant = utcTime.select(date, startTime, zone, occurrence);
      }
    }
    if (startInstant.status !== "unique") {
      result.error = messageFor(startInstant.status, "start");
      result.preserveUnresolved = !useFinish && sameWall && !startUtcChoice &&
        !original.startTimeUtc && seconds === readTrainingDurationSeconds(original);
      return result;
    }
    result.startTimeUtc = startInstant.utc;
    result.occurrence = occurrence;

    if (useFinish) {
      const computed = utcTime.finishCandidates({ date, time: startTime, occurrence, finishTime: finishClock, timeZone: zone });
      result.ends = computed.candidates ?? [];
      const candidate = result.ends.length === 1 ? result.ends[0] : result.ends.find(end => end.endTimeUtc === finishUtcChoice);
      if (!candidate) {
        finishUtcChoice = "";
        result.error = result.ends.length > 1 ? "Select a finish date or occurrence before saving."
          : computed.gaps?.length ? messageFor("gap", "finish")
          : "Finish time must be after start time and less than 24 hours later.";
        return result;
      }
      seconds = candidate.durationSeconds;
      finishUtcChoice = candidate.endTimeUtc;
    }
    result.duration = seconds;
    const end = utcTime.finish(startInstant.utc, seconds, zone);
    if (end.status !== "ok") result.error = messageFor(end.status, "finish");
    else result.end = end;
    return result;
  }

  function showCalculation() {
    durationMode.radio.checked = !useFinish;
    finishMode.radio.checked = useFinish;
    finish.readOnly = !useFinish;
    units.forEach(input => { input.readOnly = useFinish; });
    current = calculate();
    if (useFinish) setDuration(current.end ? current.duration : null);
    else finish.value = current.end?.finishTime ?? "";
    finishMode.radio.disabled = !useFinish && current.duration >= 86400;
    showChoice(startChoice, current.options, startUtcChoice);
    showChoice(finishChoice, current.ends.length > 1 ? current.ends.map(end => ({
      value: end.endTimeUtc,
      label: `${end.finishDate} ${end.finishTime} (${offsetText(end.offset)}) · ${formatDurationSeconds(end.durationSeconds)}`
    })) : [], finishUtcChoice);
    const messages = [];
    if (current.end?.dayOffset) messages.push(`(${current.end.dayOffset > 0 ? "+" : ""}${current.end.dayOffset})`);
    if (finishMode.radio.disabled) messages.push("Finish time mode is unavailable for durations of 24 hours or more.");
    if (current.error) messages.push(current.error);
    const zoneText = current.zone ? `Local time · ${current.zone}` : "Track time zone unavailable";
    if (zoneLabel.textContent !== zoneText) zoneLabel.textContent = zoneText;
    const message = messages.join(" ");
    if (hint.textContent !== message) hint.textContent = message;
  }

  function switchMode(next) {
    if (next === useFinish || (next && finishMode.radio.disabled)) return;
    if (next) {
      durationDraft = durationInput();
      finish.value = current.end?.finishTime ?? finishDraft;
      finishUtcChoice = current.end?.endTimeUtc ?? "";
    } else {
      finishDraft = current.end ? "" : finish.value;
      if (current.end) setDuration(current.duration);
      else units.forEach((input, index) => { input.value = durationDraft[index]; });
    }
    useFinish = next;
    previousFinishClock = clock(finish.value);
    showCalculation();
  }

  listen(durationMode.radio, "change", () => switchMode(false));
  listen(finishMode.radio, "change", () => switchMode(true));
  listen(startChoice.select, "change", () => {
    startUtcChoice = startChoice.select.value;
    if (original?.timeZone !== trackZone && original?.startTimeUtc && startUtcChoice !== original.startTimeUtc) {
      snapshotAbandoned = true;
      startUtcChoice = "";
    }
    showCalculation();
  });
  listen(finishChoice.select, "change", () => {
    finishUtcChoice = finishChoice.select.value;
    showCalculation();
  });
  for (const control of [dateField, start, finish, ...units]) {
    const update = () => {
      if (control === start) restoredStart = undefined;
      if (!useFinish && units.includes(control)) {
        invalidStoredDuration = false;
        finishDraft = "";
      }
      if (useFinish && control === finish && clock(finish.value) !== previousFinishClock) {
        invalidStoredDuration = false;
        durationDraft = emptyDuration();
        finishUtcChoice = "";
      }
      previousFinishClock = clock(finish.value);
      showCalculation();
    };
    listen(control, "input", update);
    listen(control, "change", update);
  }
  let previousFinishClock = "";
  showCalculation();

  return {
    dispose: () => listeners.abort(),
    occurrence: () => current.occurrence,
    restore(record) {
      original = record;
      restoredStart = clock(record.startTime ?? "");
      start.value = restoredStart;
      const duration = readTrainingDurationSeconds(record);
      invalidStoredDuration = duration === null && (record.durationSeconds != null || record.durationMinutes != null);
      setDuration(invalidStoredDuration ? (record.durationSeconds ?? record.durationMinutes * 60) : duration);
      startKey = null;
      showCalculation();
    },
    collect({ advisory = false } = {}) {
      if (!advisory) showCalculation();
      if (current.untimed) return {};
      if (!current.error || current.preserveUnresolved) {
        const sameDuration = original && readTrainingDurationSeconds(original) === current.duration;
        const preserve = current.sameWall && sameDuration && (current.preserveUnresolved ||
          (original.startTimeUtc ? current.startTimeUtc === original.startTimeUtc : !current.options.length));
        if (preserve) return Object.fromEntries(allTimeFields.filter(key => Object.hasOwn(original, key)).map(key => [key,original[key]]));
        return { startTime: current.startTime, durationSeconds: current.duration, timeZone: current.zone, startTimeUtc: current.startTimeUtc };
      }
      throw new Error(current.error);
    }
  };
}
