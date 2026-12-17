import { escapeHtml } from "../shared/html-utils.mjs";
import { formatDistance, formatVisitDate } from "../shared/formatters.mjs";
import { calculateStatistics, countVisitedTracks, summarizeTrackVisits } from "../visits/statistics.mjs";
import { formatTrackDistance } from "./location.mjs";

export function matchesTrackFilters(track, isVisited, filters, query = "") {
  const { environment, surface, length } = track.specifications || {};

  const matchesVisited =
    filters.visited === "all" ||
    (filters.visited === "visited" && isVisited) ||
    (filters.visited === "not-visited" && !isVisited);

  const matchesEnvironment =
    filters.environment === "all" ||
    String(environment) === filters.environment;

  const matchesSurface =
    filters.surface === "all" ||
    String(surface) === filters.surface;

  const matchesLength =
    filters.length === "all" ||
    (filters.length === "other"
      ? String(length) !== "200m" && String(length) !== "400m"
      : String(length) === filters.length);

  if (!matchesVisited || !matchesEnvironment || !matchesSurface || !matchesLength) {
    return false;
  }

  return track.name.toLowerCase().includes(query.trim().toLowerCase());
}

export function createTrackDirectory({
  isVisitRecordsReady, getTrackVisits, getVisitRecords, openTrackActionDialog,
  openTrackDetailSubpage, openVisitForm, getSortOrder, getTrackDistance,
  syncDirectoryMapLayout, showMap, refreshMap
}) {
  let directoryView = "map";
  const isMapView = () => directoryView === "map" && isVisitRecordsReady();
  let tracks = [];
  let trackById = new Map();

  function setTracks(catalog) {
    tracks = catalog;
    trackById = new Map(catalog.map(track => [track.id, track]));
    document.getElementById("track-list-view").innerHTML = tracks.map(renderTrackCard).join("\n");
  }

  function getTrack(id) {
    return trackById.get(id);
  }

  function getTrackLocation(id) {
    const { latitude, longitude } = getTrack(id)?.location || {};
    if (Number.isFinite(latitude) && Number.isFinite(longitude)) return { lat: latitude, lng: longitude };
    return undefined;
  }

  function isCardVisited(card) {
    return card.querySelector(".status").classList.contains("visited");
  }

  function matchesCard(card, query = "") {
    const track = getTrack(card.dataset.trackId);
    return track && matchesTrackFilters(track, isCardVisited(card), appliedFilters, query);
  }

  function getMapEntries() {
    const entries = [];
    for (const card of document.querySelectorAll("#track-list-view > .track-card")) {
      if (!matchesCard(card)) continue;
      const track = getTrack(card.dataset.trackId);
      const location = getTrackLocation(track.id);
      if (location) entries.push({ track, location, visited: isCardVisited(card) });
    }
    return entries;
  }

  const trackStatsAddVisitButtons = new WeakSet();

  function updateTrackCard(card) {
    if (!isVisitRecordsReady()) return;
    const trackId = card.dataset.trackId;
    const status = card.querySelector(".status");
    const visits = getTrackVisits(trackId);

    // Show the latest visit date so the status remains useful at a glance.
    const latestVisitDate = visits
      .map(record => record.date)
      .filter(Boolean)
      .sort()
      .at(-1);
    if (visits.length && latestVisitDate) {
      const formattedDate = formatVisitDate(latestVisitDate);
      status.textContent = `Last visited: ${formattedDate}`;
    } else if (visits.length) {
      status.textContent = "Visited";
    } else {
      status.textContent = "Not visited";
    }
    status.classList.toggle("visited", visits.length > 0);

    const { trainingCount, competitionCount, trainingDistance, competitionDistance, totalDistance } =
      summarizeTrackVisits(visits);

    // Create the statistics area once per card
  // Create the statistics area inside track details
  let stats = card.querySelector(".track-stats");

  if (!stats) {
    stats = document.createElement("div");
    stats.className = "track-stats";

  const details = card.querySelector(".track-details");
  const recordsPanel = details?.querySelector(".track-records-panel");

  if (details) {
    if (recordsPanel) {
      details.insertBefore(stats, recordsPanel);
    } else {
      details.appendChild(stats);
    }
  }
  }

    // Display statistics
    const statsText =
    `Total visits: ${visits.length}\n` +
    `Training: ${trainingCount} | Competition: ${competitionCount}\n\n` +
    `Running distance\n` +
    `Total: ${formatDistance(totalDistance)}\n` +
    `Training (including Extra Running): ${formatDistance(trainingDistance)}\n` +
    `Competition: ${formatDistance(competitionDistance)}`;

    let statsSummary = stats.querySelector(".track-stats-summary");
    let statsHeading = stats.querySelector(".track-stats-heading");
    if (!statsSummary) {
      stats.replaceChildren();
      statsHeading = document.createElement("h4");
      statsHeading.className = "track-stats-heading";
      statsHeading.textContent = "Visit statistics";
      stats.appendChild(statsHeading);
      statsSummary = document.createElement("div");
      statsSummary.className = "track-stats-summary";
      stats.appendChild(statsSummary);
    } else if (!statsHeading) {
      statsHeading = document.createElement("h4");
      statsHeading.className = "track-stats-heading";
      statsHeading.textContent = "Visit statistics";
      stats.insertBefore(statsHeading, statsSummary);
    }
    statsSummary.textContent = statsText;

    let statsActions = stats.querySelector(".track-stats-actions");
    if (!statsActions) {
      statsActions = document.createElement("div");
      statsActions.className = "track-stats-actions";
      stats.appendChild(statsActions);
    }

    let addVisitButton = stats.querySelector(".track-stats-add-visit");
    if (!addVisitButton) {
      addVisitButton = document.createElement("button");
      addVisitButton.type = "button";
      addVisitButton.className = "secondary track-stats-add-visit";
      addVisitButton.textContent = "Add visit";
      statsActions.appendChild(addVisitButton);
    }
    if (!trackStatsAddVisitButtons.has(addVisitButton)) {
      addVisitButton.addEventListener("click", () => {
        const activeCard = document.querySelector("#track-detail-content > .track-card");
        if (activeCard === card) {
          openTrackDetailSubpage("visit", "records");
        } else {
          const visitToggle = card.querySelector(".track-visit-toggle");
          if (visitToggle) openVisitForm(visitToggle);
        }
      });
      trackStatsAddVisitButtons.add(addVisitButton);
    }
  }

  function updateCount() {
    if (!isVisitRecordsReady()) return;
    const cards = [...document.querySelectorAll("#track-list-view > .track-card")];
    // Count unique tracks visited
    const records = getVisitRecords();
    const visitedCount = countVisitedTracks(records);

    const { trainingDistance, competitionDistance, totalDistance } =
      calculateStatistics(records);

    // Update the display
    document.getElementById("track-count").textContent = cards.length;
    document.getElementById("visited-count").textContent = visitedCount;
    document.getElementById("total-visits").textContent = records.length;

    document.getElementById("total-distance").textContent =
      formatDistance(totalDistance);

    document.getElementById("total-competition-distance").textContent =
      formatDistance(competitionDistance);

    document.getElementById("total-training-distance").textContent =
      formatDistance(trainingDistance);
  }

  let appliedFilters = {
    visited: "all",
    environment: "all",
    surface: "all",
    length: "all"
  };
  // Open the filter modal
  function openFilters() {
    document.getElementById("visited-filter").value = appliedFilters.visited;
    document.getElementById("environment-filter").value = appliedFilters.environment;
    document.getElementById("surface-filter").value = appliedFilters.surface;
    document.getElementById("length-filter").value = appliedFilters.length;

    document.getElementById("filter-modal").style.display = "flex";
  }
  // Reset all filter selections
  function resetFilters() {
    document.getElementById("visited-filter").value = "all";
    document.getElementById("environment-filter").value = "all";
    document.getElementById("surface-filter").value = "all";
    document.getElementById("length-filter").value = "all";
  }

  // Close the filter modal
  function closeFilters() {
    document.getElementById("filter-modal").style.display = "none";
  }

  // Apply the selected filters
  function applyFilters() {
    appliedFilters.visited = document.getElementById("visited-filter").value;
    appliedFilters.environment = document.getElementById("environment-filter").value;
    appliedFilters.surface = document.getElementById("surface-filter").value;
    appliedFilters.length = document.getElementById("length-filter").value;

    const activeCount = Object.values(appliedFilters)
      .filter(value => value !== "all").length;

    const button = document.getElementById("open-filters-button");
    button.textContent = activeCount === 0
      ? "Filters"
      : `Filters · ${activeCount}`;

    closeFilters();
    filterTracks();
  }

  function filterTracks() {
    if (!isVisitRecordsReady()) return;
    document.querySelectorAll("#track-list-view > .track-card").forEach(card => {
      card.style.display = matchesCard(card, document.getElementById("track-search").value) ? "" : "none";
    });

    refreshMap();
  }

  function sortTrackCards() {
    const directory = document.getElementById("track-list-view");

    const cards = Array.from(
      directory.querySelectorAll(":scope > .track-card")
    );

    cards.sort((a, b) => {
      const nameA = getTrack(a.dataset.trackId).name.trim();
      const nameB = getTrack(b.dataset.trackId).name.trim();

      return nameA.localeCompare(nameB, "en", {
        sensitivity: "base"
      });
    });

    cards.forEach(card => {
      directory.appendChild(card);
    });
  }

  function updateTrackDistances(sortOrder) {

    const cards = document.querySelectorAll(
      "#track-list-view > .track-card"
    );

    cards.forEach(card => {

      const trackInfo = card.querySelector(
        ".track-card-summary .track-info"
      );

      if (!trackInfo) return;

      // Find or create the distance element
      let distanceElement = trackInfo.querySelector(".track-distance");

      if (!distanceElement) {
        distanceElement = document.createElement("span");
        distanceElement.className = "track-distance";
        trackInfo.appendChild(distanceElement);
      }

      distanceElement.style.display = card.classList.contains("expanded") ? "none" : "inline";

      const distance = getTrackDistance(card.dataset.trackId);

      distanceElement.textContent = formatTrackDistance(distance, sortOrder);
    });
  }

  function applyTrackSort() {
    const list = document.getElementById("track-list-view");
    const sortOrder = getSortOrder();
    const distanceMode = sortOrder === "near" || sortOrder === "near-custom";
    list.classList.toggle("near-me-mode", distanceMode);
    if (distanceMode) {
      updateTrackDistances(sortOrder);
    } else {
      // Distance labels remain in the DOM when returning to A–Z.
      list.querySelectorAll(".track-distance").forEach(element => {
        element.style.display = "none";
      });
    }
    const cards = Array.from(list.querySelectorAll(":scope > .track-card"));
    cards.sort((a, b) => {
      if (distanceMode) {
        return getTrackDistance(a.dataset.trackId) - getTrackDistance(b.dataset.trackId);
      }
      const nameA = getTrack(a.dataset.trackId).name.trim();
      const nameB = getTrack(b.dataset.trackId).name.trim();
      return nameA.localeCompare(nameB, undefined, { sensitivity: "base" });
    });
    cards.forEach(card => list.appendChild(card));
  }

  function setDirectoryView(view) {
    if (view !== "list" && !isVisitRecordsReady()) view = "list";
    directoryView = view === "list" ? "list" : "map";
    const isMap = isMapView();
    const trackSearch = document.getElementById("track-search");

    if (isMap && trackSearch.value) {
      trackSearch.value = "";
      filterTracks();
    }

    syncDirectoryView();
    if (!isMap) {
      document.getElementById("track-sort-select").value = getSortOrder();
      applyTrackSort();
    }
  }

  // Navigation restores visibility without resetting the search or reordering cards.
  function syncDirectoryView() {
    const isMap = isMapView();
    const directoryPanel = document.querySelector(".directory-page");
    document.getElementById("track-map-view").style.display = isMap ? "block" : "none";
    document.getElementById("map-legend").style.display = isMap ? "flex" : "none";
    
    document.getElementById("track-list-view").style.display = isMap ? "none" : "block";
    document.getElementById("track-search-section").style.display = isMap ? "none" : "block";
    document.getElementById("track-sort-section").style.display = isMap ? "none" : "block";

    document.getElementById("map-view-button").classList.toggle("active", isMap);
    document.getElementById("list-view-button").classList.toggle("active", !isMap);

    syncDirectoryMapLayout();
    const directoryIsVisible = directoryPanel?.classList.contains("active-page") &&
      !directoryPanel.classList.contains("track-detail-open");
    if (isMap && directoryIsVisible) {
      showMap();
    }
  }

  function toggleTrackCard(trigger) {
    const card = trigger.closest(".track-card");
    if (!card) return;
    openTrackActionDialog(card.dataset.trackId, "list");
  }

  return {
    setTracks,
    getTrack,
    getTracks: () => tracks,
    getTrackLocation,
    getCount: () => tracks.length,
    getMapEntries,
    isMapView,
    syncDirectoryView,
    openFilters,
    resetFilters,
    closeFilters,
    applyFilters,
    filterTracks,
    sortTrackCards,
    applyTrackSort,
    setDirectoryView,
    toggleTrackCard,
    updateTrackCard,
    updateCount,
  };
}

export function renderTrackCard(track) {
  const specs = track.specifications || {};
  const location = track.location || {};
  const attr = (name, value) => value === undefined ? "" : ` ${name}="${escapeHtml(value)}"`;
  const cardAttributes = [
    `data-track-id="${escapeHtml(track.id)}"`,
    attr("data-surface", specs.surface), attr("data-environment", specs.environment),
    attr("data-length", specs.length), attr("data-lat", location.latitude), attr("data-lng", location.longitude)
  ].join("");
  const summary = track.summary || {};
  const summaryLabels = [summary.length, summary.surface].filter(value => value !== undefined);
  const standardLanes = Number.isFinite(specs.lanes) ? `${specs.lanes} lanes` : "";
  let lanesHtml = "";
  if (standardLanes) {
    const additionalLanes = typeof summary.lanes === "string" && summary.lanes.startsWith(standardLanes)
      ? summary.lanes.slice(standardLanes.length)
      : "";
    lanesHtml = `<span>${escapeHtml(standardLanes)}${additionalLanes ? `<span class="extra-lanes hide-when-collapsed">${escapeHtml(additionalLanes)}</span>` : ""}</span>`;
  } else if (typeof summary.lanes === "string" && summary.lanes.trim().toUpperCase() === "N/A") {
    lanesHtml = `<span><span class="extra-lanes hide-when-collapsed">${escapeHtml(summary.lanes)}</span></span>`;
  }
  const summaryHtml = [
    ...summaryLabels.map(value => `<span>${escapeHtml(value)}</span>`),
    lanesHtml
  ].filter(Boolean).join("\n          ");

  let content = "";
  const links = Array.isArray(track.externalLinks) ? track.externalLinks : [];
  if (location.address !== undefined || location.mapEmbed || links.length) {
    content += `<div class="location-section">\n`;
    if (location.address !== undefined) content += `<h4>Address</h4><p>${escapeHtml(location.address)}</p>\n`;
    if (location.mapEmbed) {
      content += `<div class="track-location-map" role="region" aria-label="${escapeHtml(location.mapEmbed.title || "Track location map")}"></div>\n`;
    }
    if (links.length) content += `<p>${links.map(link => `<a href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.label)}</a>`).join("<br>")}</p>\n`;
    content += `</div>\n`;
  }

  if (track.description !== undefined) {
    content += `<section class="track-introduction"><h4>About the Track</h4><p>${escapeHtml(track.description)}</p></section>\n`;
  }
  if (Array.isArray(track.gallery) && track.gallery.length) {
    const activeIndex = Math.max(0, track.gallery.findIndex(image => image.active));
    content += `<div class="track-gallery" data-index="${activeIndex}"><div class="track-gallery-images">`;
    content += track.gallery.map((image, index) => `<img src="${escapeHtml(image.src)}" alt="${escapeHtml(image.alt || "")}"${index === activeIndex ? ' class="active"' : ""}>`).join("");
    content += `</div><div class="gallery-controls"><button type="button" class="secondary" aria-label="Previous photo" onclick="changeTrackPhoto(this, -1)">&#10094;</button><span class="gallery-counter">${activeIndex + 1} / ${track.gallery.length}</span><button type="button" class="secondary" aria-label="Next photo" onclick="changeTrackPhoto(this, 1)">&#10095;</button></div></div>\n`;
  }
  if (Array.isArray(track.facilities) && track.facilities.length) {
    content += `<section class="track-facilities"><h4>Facilities</h4><div class="facilities-grid">`;
    content += track.facilities.map(facility => {
      const availability = facility.available === true ? "yes" : facility.available === false ? "no" : "unknown";
      const icon = availability === "yes" ? "✓" : availability === "no" ? "✕" : "?";
      return `<div class="facility-item"><span class="facility-status ${availability}">${icon}</span><div><div class="facility-name">${escapeHtml(facility.name)}</div>${facility.note !== undefined ? `<div class="facility-note">${escapeHtml(facility.note)}</div>` : ""}</div></div>`;
    }).join("");
    content += `</div></section>\n`;
  }

  return `<article class="track-card" ${cardAttributes}>
    <div class="track-card-summary" role="button" tabindex="0" aria-expanded="false" onclick="toggleTrackCard(this)" onkeydown="if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleTrackCard(this); }">
      <h3>${escapeHtml(track.name)}</h3><p class="track-info">${summaryHtml}</p>
    </div>
    <div class="track-card-content">${content}
      <span class="status"></span>
      <button type="button" class="track-visit-toggle">Add visit</button>
      <button type="button" class="secondary track-history-toggle">View records</button>
      <div class="track-details"><div class="visit-form-container"></div><section class="track-records-panel"><h4>Previous records at this track</h4><div class="track-history-list"></div></section></div>
    </div>
  </article>`;
}
