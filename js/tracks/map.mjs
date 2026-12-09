import { escapeHtml } from "../shared/html-utils.mjs";

export function formatTrackMapLabel(name) {
  const characters = Array.from(name);
  if (characters.length <= 16) {
    return `<span class="marker-label-line">${escapeHtml(name)}</span>`;
  }

  let splitAt = 16;
  const preferredSpace = name.lastIndexOf(" ", splitAt);
  if (preferredSpace >= 8) splitAt = preferredSpace;

  const firstLine = name.slice(0, splitAt).trim();
  const secondLine = name.slice(splitAt).trim();
  return `<span class="marker-label-line">${escapeHtml(firstLine)}</span>` +
    `<span class="marker-label-line">${escapeHtml(secondLine)}</span>`;
}

export function createTrackMap({
  isVisitRecordsReady, requireVisitRecordsReady, isMapView, getMapEntries,
  getTrack, getTracks, getTrackLocation, locateUser, openMapLocationDialog,
  showTracksNearMe, showTracksNearTrack, openTrackDetailPage
}) {
  let directoryMap = null;
  let directoryMapMarkers = [];
  let directoryMapHasInitialFit = false;
  let refreshDirectoryMapSearchResults = null;
  let userLocationMarker = null;

  function syncDirectoryMapLayout() {
    const main = document.querySelector("main.container");
    const directory = document.querySelector(".directory-page");
    const bottomNav = document.querySelector(".bottom-nav");
    const isMobileViewport = window.matchMedia(
      "(max-width: 600px), (max-height: 500px) and (pointer: coarse)"
    ).matches;
    const isFullscreenMap = isMobileViewport && isMapView() &&
      directory?.classList.contains("active-page") &&
      !directory.classList.contains("track-detail-open");
    if (main) {
      main.classList.toggle("mobile-directory-map", Boolean(isFullscreenMap));
      if (bottomNav) {
        main.style.setProperty(
          "--directory-nav-clearance",
          `${bottomNav.getBoundingClientRect().height}px`
        );
      }
    }
    document.body.classList.toggle("mobile-directory-map-active", Boolean(isFullscreenMap));
  }

  let directoryMapRefreshTimer = null;
  let directoryMapPendingFitBounds = false;
  function scheduleDirectoryMapRefresh({ fitBounds = false, delay = 100 } = {}) {
    directoryMapPendingFitBounds = directoryMapPendingFitBounds || fitBounds;
    if (directoryMapRefreshTimer !== null) window.clearTimeout(directoryMapRefreshTimer);
    directoryMapRefreshTimer = window.setTimeout(() => {
      const shouldFitBounds = directoryMapPendingFitBounds;
      directoryMapPendingFitBounds = false;
      directoryMapRefreshTimer = null;
      const directory = document.querySelector(".directory-page");
      const canRefreshVisibleMap = isMapView() &&
        directory?.classList.contains("active-page") &&
        !directory.classList.contains("track-detail-open");
      if (!directoryMap || !canRefreshVisibleMap) {
        directoryMapPendingFitBounds = directoryMapPendingFitBounds || shouldFitBounds;
        return;
      }
      directoryMap.invalidateSize();
      refreshDirectoryMap({ fitBounds: shouldFitBounds });
    }, delay);
  }

  let directoryViewportResizeFrame = 0;
  function handleDirectoryViewportResize() {
    syncDirectoryMapLayout();
    const directory = document.querySelector(".directory-page");
    if (!directoryMap || !isMapView() ||
        !directory?.classList.contains("active-page") ||
        directory.classList.contains("track-detail-open") ||
        directoryViewportResizeFrame) return;

    directoryViewportResizeFrame = window.requestAnimationFrame(() => {
      directoryViewportResizeFrame = 0;
      if (directoryMap) directoryMap.invalidateSize();
    });
  }

  function initialiseDirectoryMap() {
    if (!isVisitRecordsReady()) return;
    if (directoryMap || !window.L) return;

    directoryMap = L.map("track-map-view", {
      zoomControl: false,
      trackResize: false
    }).setView([51.48, -0.13], 10);

    const TrackSearchControl = L.Control.extend({
      options: { position: "topleft" },
      onAdd: function() {
        const control = L.DomUtil.create("div", "leaflet-control-track-search");
        const toggle = L.DomUtil.create("button", "track-directory-search-toggle", control);
        toggle.type = "button";
        toggle.title = "Search tracks";
        toggle.setAttribute("aria-label", "Search tracks");
        toggle.setAttribute("aria-expanded", "false");
        toggle.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8" stroke="currentColor" stroke-width="2.2"/><path d="m16 16 5 5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';

        const panel = L.DomUtil.create("div", "track-directory-search-panel", control);
        panel.hidden = true;
        const searchBar = L.DomUtil.create("div", "track-directory-search-bar", panel);
        searchBar.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8" stroke="currentColor" stroke-width="2.2"/><path d="m16 16 5 5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
        const input = L.DomUtil.create("input", "track-directory-search-input", searchBar);
        input.type = "text";
        input.placeholder = "Search tracks";
        input.autocomplete = "off";
        input.setAttribute("aria-label", "Search tracks by name");
        const close = L.DomUtil.create("button", "track-directory-search-close", searchBar);
        close.type = "button";
        close.title = "Close search";
        close.setAttribute("aria-label", "Close search");
        close.textContent = "×";
        const results = L.DomUtil.create("div", "track-directory-search-results", panel);

        const showMessage = message => {
          results.replaceChildren();
          const paragraph = document.createElement("p");
          paragraph.className = "track-directory-search-message";
          paragraph.textContent = message;
          results.append(paragraph);
        };

        const getVisibleMapTrackIds = () => new Set(getMapEntries().map(({ track }) => track.id));

        const renderResults = () => {
          const query = input.value.trim();
          if (Array.from(query).length < 3) {
            results.replaceChildren();
            results.hidden = true;
            return;
          }

          const normalizedQuery = query.toLocaleLowerCase();
          const visibleTrackIds = getVisibleMapTrackIds();
          const matches = getTracks()
            .filter(track => visibleTrackIds.has(track.id) && track.name.toLocaleLowerCase().includes(normalizedQuery))
            .sort((first, second) => first.name.localeCompare(second.name));

          results.replaceChildren();
          results.hidden = false;
          if (!matches.length) {
            results.hidden = true;
            return;
          }

          matches.forEach(track => {
            const result = document.createElement("button");
            result.type = "button";
            result.className = "track-directory-search-result";
            result.textContent = track.name;
            result.addEventListener("click", function(event) {
              L.DomEvent.stop(event);
              if (!getVisibleMapTrackIds().has(track.id)) {
                renderResults();
                return;
              }
              const location = getTrackLocation(track.id);
              if (!location) return;
              directoryMap.flyTo(
                [location.lat, location.lng],
                Math.max(directoryMap.getZoom(), 13),
                { animate: true }
              );
              input.blur();
              input.value = "";
              panel.hidden = true;
              results.replaceChildren();
              results.hidden = true;
              control.classList.remove("is-open");
              toggle.setAttribute("aria-expanded", "false");
            });
            results.append(result);
          });
        };
        refreshDirectoryMapSearchResults = renderResults;

        toggle.addEventListener("click", function(event) {
          L.DomEvent.stop(event);
          control.classList.add("is-open");
          toggle.setAttribute("aria-expanded", "true");
          panel.hidden = false;
          renderResults();
          window.setTimeout(() => input.focus(), 0);
        });
        close.addEventListener("click", function(event) {
          L.DomEvent.stop(event);
          input.value = "";
          panel.hidden = true;
          results.replaceChildren();
          results.hidden = true;
          control.classList.remove("is-open");
          toggle.setAttribute("aria-expanded", "false");
          toggle.focus();
        });
        input.addEventListener("input", renderResults);

        L.DomEvent.disableClickPropagation(control);
        L.DomEvent.disableScrollPropagation(control);
        return control;
      }
    });
    new TrackSearchControl().addTo(directoryMap);

    const LocateControl = L.Control.extend({
      options: { position: "bottomright" },
      onAdd: function() {
        const button = L.DomUtil.create("button", "leaflet-control-locate");
        button.type = "button";
        button.id = "locate-me-button";
        button.title = "Locate me";
        button.setAttribute("aria-label", "Locate me");
        button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="6.5" stroke="currentColor" stroke-width="1.8"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/></svg>';
        L.DomEvent.disableClickPropagation(button);
        L.DomEvent.disableScrollPropagation(button);
        L.DomEvent.on(button, "click", function(event) {
          L.DomEvent.stop(event);
          locateUser();
        });
        return button;
      }
    });
    new LocateControl().addTo(directoryMap);
    L.control.zoom({ position: "bottomright" }).addTo(directoryMap);
    
      // Open a location dialog when the user clicks anywhere on the map
    directoryMap.on("click", function(event) {

      openMapLocationDialog(
        event.latlng.lat,
        event.latlng.lng
      );

    });

    const streetLayer = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 19,
      attribution: 'Tiles &copy; Esri &mdash; Sources: Esri, HERE, Garmin, FAO, NOAA, USGS, &copy; OpenStreetMap contributors'
    });

    const satelliteLayer = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 19,
      attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community'
    });

    streetLayer.addTo(directoryMap);

    L.control.layers({
      "Street map": streetLayer,
      "Satellite": satelliteLayer
    }, null, {
      position: "topleft",
      collapsed: true
    }).addTo(directoryMap);

  const scaleControl = L.control.scale({
    position: 'bottomleft',
    metric: true,
    imperial: false
  }).addTo(directoryMap);

  const MobileMapLegendControl = L.Control.extend({
    options: { position: "bottomleft" },
    onAdd: function() {
      const legend = L.DomUtil.create("div", "map-legend mobile-map-legend");
      legend.innerHTML = document.getElementById("map-legend").innerHTML;
      return legend;
    }
  });
  new MobileMapLegendControl().addTo(directoryMap);

  // Show track names when the scale reaches 1 km or below
  function updateTrackLabels() {
    const scaleText = scaleControl._container
      .querySelector('.leaflet-control-scale-line')
      .textContent;

    const showLabels = scaleText.includes('m') &&
      !scaleText.includes('km') ||
      scaleText.includes('1 km');

    document.getElementById('track-map-view')
      .classList.toggle('show-track-labels', showLabels);
  }

  directoryMap.on('zoomend moveend', updateTrackLabels);
  updateTrackLabels();
  }

  function refreshDirectoryMap({ fitBounds = false } = {}) {
    if (!isVisitRecordsReady()) return;
    if (!directoryMap) return;

    directoryMapMarkers.forEach(marker => directoryMap.removeLayer(marker));
    directoryMapMarkers = [];

    const entries = getMapEntries();
    entries.forEach(({ track, location, visited: isVisited }) => {
      const name = track.name.trim();
      const markerHtml = `
        <div class="track-map-marker ${isVisited ? "visited" : "not-visited"}">
          <span class="marker-dot"></span>
          <span class="marker-label">${formatTrackMapLabel(name)}</span>
        </div>`;

      const icon = L.divIcon({
        className: "",
        html: markerHtml,
        iconSize: [1, 1],
        iconAnchor: [0, 0]
      });

      const marker = L.marker([location.lat, location.lng], { icon })
        .addTo(directoryMap)
        .on("click", () => openTrackActionDialog(track.id, "map"));

      directoryMapMarkers.push(marker);
    });

    if (fitBounds) {
      const points = entries.map(({ location }) => [location.lat, location.lng]);

      if (points.length) {
        const bounds = L.latLngBounds(points);
        if (bounds.isValid()) {
          directoryMap.fitBounds(bounds, { padding: [35, 35], maxZoom: 12 });
          directoryMapHasInitialFit = true;
        }
      }
    }

    if (refreshDirectoryMapSearchResults) refreshDirectoryMapSearchResults();
  }

  function showMap() {
    initialiseDirectoryMap();
    scheduleDirectoryMapRefresh({ fitBounds: !directoryMapHasInitialFit });
  }

  function showUserLocation({ lat, lng }) {
    if (userLocationMarker) {
      userLocationMarker.setLatLng([lat, lng]);
    } else {
      userLocationMarker = L.circleMarker([lat, lng], {
        radius: 9,
        color: "#ffffff",
        weight: 3,
        fillColor: "#2684ff",
        fillOpacity: 1,
        bubblingMouseEvents: false
      }).addTo(directoryMap);
      userLocationMarker.on("click", openUserLocationDialog);
    }
    directoryMap.setView([lat, lng], 13);
  }

  function openUserLocationDialog() {

    const content = document.getElementById("map-track-popup-content");
    content.replaceChildren();


    const title = document.createElement("h3");
    title.textContent = "Your location";

    const nearButton = document.createElement("button");
    nearButton.textContent = "Tracks near me";
    nearButton.addEventListener("click", showTracksNearMe);

    const cancelButton = document.createElement("button");
    cancelButton.textContent = "Cancel";
    cancelButton.className = "secondary";
    cancelButton.addEventListener("click", closeMapTrackPopup);

    const actions = document.createElement("div");
    actions.className = "map-track-actions";

    actions.append(title, nearButton, cancelButton);
    content.append(actions);

    document.getElementById("map-track-popup").style.display = "flex";
    document.body.style.overflow = "hidden";
  }

  function openTrackActionDialog(trackId, source = "map") {
    if (!requireVisitRecordsReady("Track Directory visit actions")) return;

    const track = getTrack(trackId);
    if (!track) return;
    const trackName = track.name.trim();

    const content = document.getElementById("map-track-popup-content");
    content.replaceChildren();

    // Create the dialog title
    const title = document.createElement("h3");
    title.textContent = trackName;

    // Create the three action buttons
    const viewButton = document.createElement("button");
    viewButton.textContent = "View";
    viewButton.addEventListener("click", () => {
      closeMapTrackPopup();
      openTrackDetailPage(trackId);
    });

    const addVisitButton = document.createElement("button");
    addVisitButton.textContent = "Add visit";
    addVisitButton.addEventListener("click", () => {
      closeMapTrackPopup();
      openTrackDetailPage(trackId, true);
    });

    let nearButton = null;
    if (source === "map") {
      nearButton = document.createElement("button");
      nearButton.textContent = "Tracks near here";
      nearButton.addEventListener("click", () => {
        showTracksNearTrack(trackId);
      });
    }

    const cancelButton = document.createElement("button");
    cancelButton.textContent = "Cancel";
    cancelButton.className = "secondary";
    cancelButton.addEventListener("click", closeMapTrackPopup);

    // Arrange the dialog
  const actions = document.createElement("div");
  actions.className = "map-track-actions";

  actions.append(title, viewButton, addVisitButton);
  if (nearButton) actions.append(nearButton);
  actions.append(cancelButton);

  content.append(actions);

    // Display the dialog
    document.getElementById("map-track-popup").style.display = "flex";
    document.body.style.overflow = "hidden";
  }

  function closeMapTrackPopup() {
    document.getElementById("map-track-popup").style.display = "none";

    const content = document.getElementById("map-track-popup-content");
    content.replaceChildren();
    content.classList.remove("track-card-popup-mode");

    document.body.style.overflow = "";
  }

  return {
    showMap,
    refreshDirectoryMap,
    handleDirectoryViewportResize,
    syncDirectoryMapLayout,
    invalidateSize: () => directoryMap?.invalidateSize(),
    showUserLocation,
    openTrackActionDialog,
    closeMapTrackPopup,
  };
}
