export function changeTrackPhoto(button, direction) {
  const gallery = button.closest(".track-gallery");
  if (!gallery) return;

  const images = gallery.querySelectorAll(
    ".track-gallery-images img"
  );

  if (images.length === 0) return;

  let index = Number(gallery.dataset.index || 0);

  index = (index + direction + images.length) % images.length;

  gallery.dataset.index = index;

  images.forEach((image, i) => {
    image.classList.toggle("active", i === index);
  });

  gallery.querySelector(".gallery-counter").textContent =
    `${index + 1} / ${images.length}`;
}

export function createTrackDetail({
  getTrack, getTrackLocation, updateTrackCard, openVisitForm, renderTrackHistory,
  syncDirectoryMapLayout, isMapView, invalidateMapSize
}) {
  let trackDetailReturnScrollTop = 0;

  function openTrackDetailPage(trackId, openVisit = false) {
    const original = document.querySelector(
      `#track-list-view > .track-card[data-track-id="${trackId}"]`
    );
    if (!original) return;

    const content = document.getElementById("track-detail-content");
    content.replaceChildren();
    const card = original.cloneNode(true);
    const name = getTrack(trackId)?.name.trim() || "Track details";
    card.dataset.trackName = name;
    card.classList.add("expanded");
    card.dataset.trackDetailClone = "true";
    updateTrackCard(card);
    card.querySelectorAll("[id]").forEach(element => element.removeAttribute("id"));
    const summary = card.querySelector(".track-card-summary");
    if (summary) {
      summary.removeAttribute("role");
      summary.removeAttribute("tabindex");
      summary.removeAttribute("onclick");
      summary.removeAttribute("onkeydown");
      summary.setAttribute("aria-expanded", "true");
      summary.querySelector("h3")?.remove();
    }
    card.querySelector(".collapse-track-card")?.remove();

    const cardContent = card.querySelector(".track-card-content");
    const status = card.querySelector(".status");
    const visitButton = card.querySelector(".track-visit-toggle");
    const historyButton = card.querySelector(".track-history-toggle");
    const details = card.querySelector(".track-details");
    const stats = card.querySelector(".track-stats");
    if (details && stats && !details.contains(stats)) {
      const recordsPanel = details.querySelector(".track-records-panel");
      if (recordsPanel) {
        details.insertBefore(stats, recordsPanel);
      } else {
        details.appendChild(stats);
      }
    }
    const lineBreak = status?.nextElementSibling?.tagName === "BR"
      ? status.nextElementSibling
      : null;

    status?.remove();
    lineBreak?.remove();
    visitButton?.remove();
    historyButton?.remove();
    details?.remove();

    const home = document.createElement("div");
    home.className = "track-detail-home";

    const visitCard = document.createElement("section");
    visitCard.className = "track-detail-visit-card";
    if (status) visitCard.appendChild(status);

    const visitActions = document.createElement("div");
    visitActions.className = "track-detail-visit-actions";
    if (visitButton) {
      visitButton.removeAttribute("onclick");
      visitButton.addEventListener("click", () => openTrackDetailSubpage("visit"));
      visitActions.appendChild(visitButton);
    }
    if (historyButton) {
      historyButton.removeAttribute("onclick");
      historyButton.addEventListener("click", () => openTrackDetailSubpage("records"));
      historyButton.textContent = "View records";
      visitActions.appendChild(historyButton);
    }
    visitCard.appendChild(visitActions);

    const information = document.createElement("section");
    information.className = "track-detail-information-card";
    if (summary) information.appendChild(summary);
    if (cardContent) information.appendChild(cardContent);

    home.append(visitCard, information);
    card.replaceChildren(home);

    const subpage = document.createElement("section");
    subpage.className = "track-detail-subpage";
    subpage.dataset.mode = "";
    if (details) {
      details.style.display = "block";
      const formContainer = details.querySelector(".visit-form-container");
      if (formContainer) formContainer.style.display = "none";
      const recordsPanel = details.querySelector(".track-records-panel");
      if (recordsPanel) recordsPanel.style.display = "none";
      const stats = details.querySelector(".track-stats");
      if (stats) stats.style.display = "none";
      subpage.appendChild(details);
    }
    card.appendChild(subpage);

    const distance = card.querySelector(".track-distance");
    if (distance) distance.remove();

    document.querySelector("#track-detail-page .track-detail-nav h2").textContent = name;
    content.appendChild(card);

    const directory = document.querySelector(".directory-page");
    if (!directory.classList.contains("track-detail-open")) {
      trackDetailReturnScrollTop = window.scrollY;
    }
    directory.classList.add("track-detail-open");
    syncDirectoryMapLayout();
    window.scrollTo(0, 0);

    requestAnimationFrame(() => initialiseTrackLocationMaps(card));
    if (openVisit) {
      openTrackDetailSubpage("visit", "directory");
    }
  }

  function openTrackDetailSubpage(mode, returnTarget = "information") {
    const card = document.querySelector("#track-detail-content > .track-card");
    if (!card) return;
    updateTrackCard(card);
    const home = card.querySelector(".track-detail-home");
    const subpage = card.querySelector(".track-detail-subpage");
    const details = card.querySelector(".track-details");
    if (!home || !subpage || !details) return;

    const navButton = document.querySelector("#track-detail-page .track-detail-back");
    const navTitle = document.querySelector("#track-detail-page .track-detail-nav h2");
    const formContainer = details.querySelector(".visit-form-container");
    const recordsPanel = details.querySelector(".track-records-panel");
    const stats = details.querySelector(".track-stats");
    const historyButton = card.querySelector(".track-history-toggle");

    home.style.display = "none";
    subpage.style.display = "block";
    subpage.dataset.mode = mode;
    if (mode === "visit") {
      subpage.dataset.returnTarget = returnTarget;
    }
    details.style.display = "block";
    if (navButton) {
      navButton.setAttribute("aria-label", "Back to track information");
      navButton.setAttribute("onclick", "closeTrackDetailSubpage()");
    }

    if (mode === "visit") {
      navTitle.textContent = "Add visit";
      if (formContainer) {
        formContainer.replaceChildren();
        formContainer.style.display = "none";
      }
      if (recordsPanel) recordsPanel.style.display = "none";
      if (stats) stats.style.display = "none";
      const visitButton = card.querySelector(".track-visit-toggle");
      if (visitButton) openVisitForm(visitButton);
    } else {
      navTitle.textContent = "Visit records";
      if (formContainer) {
        formContainer.replaceChildren();
        formContainer.style.display = "none";
      }
      if (recordsPanel) recordsPanel.style.display = "block";
      if (stats) stats.style.display = "block";
      if (historyButton) historyButton.textContent = "View records";
      renderTrackHistory(card);
    }
    window.scrollTo(0, 0);
  }

  function closeTrackDetailSubpage() {
    const card = document.querySelector("#track-detail-content > .track-card");
    if (!card) return;
    const home = card.querySelector(".track-detail-home");
    const subpage = card.querySelector(".track-detail-subpage");
    const details = card.querySelector(".track-details");
    const formContainer = card.querySelector(".visit-form-container");
    const recordsPanel = card.querySelector(".track-records-panel");
    const stats = card.querySelector(".track-stats");
    const visitButton = card.querySelector(".track-visit-toggle");
    const historyButton = card.querySelector(".track-history-toggle");
    const returnToDirectory = subpage?.dataset.returnTarget === "directory";
    const returnToRecords = subpage?.dataset.mode === "visit" && subpage?.dataset.returnTarget === "records";

    if (formContainer) {
      formContainer.replaceChildren();
      formContainer.style.display = "none";
    }
    if (recordsPanel) recordsPanel.style.display = "none";
    if (stats) stats.style.display = "none";
    if (details) details.style.display = "none";
    if (visitButton) visitButton.textContent = "Add visit";
    if (historyButton) historyButton.textContent = "View records";
    if (subpage) {
      subpage.style.display = "none";
      subpage.dataset.mode = "";
    }

    if (returnToDirectory) {
      closeTrackDetailPage();
      return;
    }

    if (returnToRecords) {
      if (home) home.style.display = "none";
      if (subpage) {
        subpage.style.display = "block";
        subpage.dataset.mode = "records";
        subpage.dataset.returnTarget = "information";
      }
      if (details) details.style.display = "block";
      if (recordsPanel) recordsPanel.style.display = "block";
      if (stats) stats.style.display = "block";
      if (historyButton) historyButton.textContent = "View records";
      const navButton = document.querySelector("#track-detail-page .track-detail-back");
      if (navButton) {
        navButton.setAttribute("aria-label", "Back to track information");
        navButton.setAttribute("onclick", "closeTrackDetailSubpage()");
      }
      document.querySelector("#track-detail-page .track-detail-nav h2").textContent = "Visit records";
      renderTrackHistory(card);
      window.scrollTo(0, 0);
      return;
    }

    if (home) home.style.display = "block";

    const navButton = document.querySelector("#track-detail-page .track-detail-back");
    if (navButton) {
      navButton.setAttribute("aria-label", "Back to Track Directory");
      navButton.setAttribute("onclick", "closeTrackDetailPage()");
    }
    document.querySelector("#track-detail-page .track-detail-nav h2").textContent =
      card.dataset.trackName || "Track details";
    window.scrollTo(0, 0);
  }

  function closeTrackDetailPage() {
    document.querySelector(".directory-page")?.classList.remove("track-detail-open");
    syncDirectoryMapLayout();
    document.getElementById("track-detail-content").replaceChildren();
    window.scrollTo(0, trackDetailReturnScrollTop);
    if (isMapView()) {
      window.setTimeout(() => {
        invalidateMapSize();
      }, 50);
    }
  }

  const trackLocationMaps = new WeakMap();

  function initialiseTrackLocationMaps(root) {
    if (!window.L || !root) return;

    root.querySelectorAll(".track-location-map").forEach(container => {
      if (trackLocationMaps.has(container)) {
        trackLocationMaps.get(container).invalidateSize();
        return;
      }

      const card = container.closest(".track-card");
      const coordinates = getTrackLocation(card?.dataset.trackId);
      if (!coordinates) return;
      const { lat, lng } = coordinates;

      const map = L.map(container, { scrollWheelZoom: false }).setView([lat, lng], 16);
      const streetLayer = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", {
        maxZoom: 19,
        attribution: 'Tiles &copy; Esri &mdash; Sources: Esri, HERE, Garmin, FAO, NOAA, USGS, &copy; OpenStreetMap contributors'
      });
      const satelliteLayer = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
        maxZoom: 19,
        attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community'
      });

      satelliteLayer.addTo(map);
      L.control.layers({ "Street map": streetLayer, "Satellite": satelliteLayer }, null, {
        position: "topright",
        collapsed: true
      }).addTo(map);
      L.marker([lat, lng]).addTo(map);
      trackLocationMaps.set(container, map);
    });
  }

  function bindGallerySwipe() {
    // Mobile photo swiping
    document.addEventListener("touchstart", event => {
      const gallery = event.target.closest(".track-gallery");
      if (!gallery) return;

      gallery.dataset.touchStartX =
        event.touches[0].clientX;
    }, { passive: true });


    document.addEventListener("touchend", event => {
      const gallery = event.target.closest(".track-gallery");
      if (!gallery) return;

      const startX = Number(gallery.dataset.touchStartX);
      if (!startX) return;

      const endX = event.changedTouches[0].clientX;
      const difference = endX - startX;

      if (Math.abs(difference) > 40) {
        const direction = difference < 0 ? 1 : -1;

        const button = gallery.querySelector(
          ".gallery-controls button:last-child"
        );

        changeTrackPhoto(button, direction);
      }

      delete gallery.dataset.touchStartX;
    }, { passive: true });
  }

  return {
    openTrackDetailPage,
    openTrackDetailSubpage,
    closeTrackDetailPage,
    closeTrackDetailSubpage,
    bindGallerySwipe,
    changeTrackPhoto,
  };
}
