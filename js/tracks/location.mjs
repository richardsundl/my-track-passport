export function requestCurrentLocation(geolocation, onSuccess, onError) {
  if (!geolocation) {
    const error = new Error("Geolocation is not supported by your browser.");
    error.code = "GEOLOCATION_UNSUPPORTED";
    onError(error);
    return;
  }

  geolocation.getCurrentPosition(
    function(position) {
      onSuccess({
        lat: position.coords.latitude,
        lng: position.coords.longitude
      });
    },
    onError,
    {
      enableHighAccuracy: true,
      timeout: 10000,
      maximumAge: 0
    }
  );
}

export function distanceFromLocation(leaflet, reference, location) {
  if (!reference || !location) return Infinity;
  return leaflet.latLng(reference.lat, reference.lng).distanceTo([location.lat, location.lng]);
}

export function formatTrackDistance(distance, order) {
  if (!Number.isFinite(distance)) return "";
  if (order === "near-custom" || distance >= 1000) return `${(distance / 1000).toFixed(1)} km`;
  return `${Math.round(distance)} m`;
}

export function createTrackLocation({ getTrackLocation, showUserLocation, setDirectoryView, applyTrackSort, closeMapTrackPopup }) {
  let userLocation = null;
  let sortReferenceLocation = null;
  let mapClickedLocation = null;
  let trackSortOrder = "az";

  function getUserCurrentLocation(onSuccess, onError) {
    requestCurrentLocation(navigator.geolocation, onSuccess, onError);
  }

  function locateUser() {
    const button = document.getElementById("locate-me-button");
    const setLocatingState = isLocating => {
      if (!button) return;
      button.disabled = isLocating;
      button.setAttribute("aria-busy", String(isLocating));
      button.setAttribute("aria-label", isLocating ? "Locating..." : "Locate me");
      button.title = isLocating ? "Locating..." : "Locate me";
    };
    setLocatingState(true);

    getUserCurrentLocation(
      function(location) {
        userLocation = location;
        showUserLocation(location);

        setLocatingState(false);

      },

      function(error) {
        setLocatingState(false);
        alert(error.code === "GEOLOCATION_UNSUPPORTED"
          ? error.message
          : "Unable to get your location: " + error.message);
      }
    );
  }

  function prepareTrackSortSelection() {
    const sortSelect = document.getElementById("track-sort-select");

    if (trackSortOrder !== "near-custom" ||
        sortSelect.querySelector('[data-sort-placeholder="true"]')) return;

    const placeholder = document.createElement("option");
    placeholder.value = "__sort-placeholder__";
    placeholder.textContent = "Choose sorting...";
    placeholder.disabled = true;
    placeholder.dataset.sortPlaceholder = "true";
    sortSelect.insertBefore(placeholder, sortSelect.firstChild);
    sortSelect.value = placeholder.value;
  }


  // Restore the actual sorting selection if the dropdown is closed
  // without making a new selection
  function restoreTrackSortSelection() {
    const sortSelect = document.getElementById("track-sort-select");

    sortSelect.querySelector('[data-sort-placeholder="true"]')?.remove();
    sortSelect.value = trackSortOrder;
  }

  // Handle changes to the Sort by menu
  function changeTrackSort(value) {

    document.querySelector('#track-sort-select [data-sort-placeholder="true"]')?.remove();

  // Near selected location mode
  if (value === "near-custom") {
    openManualLocationDialog();
    return;
  }
    // A-Z mode
    if (value === "az") {
      trackSortOrder = "az";
      sortReferenceLocation = null;
      applyTrackSort();
      return;
    }

    // Near me mode
    if (value === "near") {
      getUserCurrentLocation(
        function(location) {
          // Save the user's coordinates
          userLocation = location;

          // Use the current location as the sorting reference
          sortReferenceLocation = userLocation;
          trackSortOrder = "near";

          // Update the dropdown
          document.getElementById("track-sort-select").value =
            "near";

          // Sort tracks by distance
          applyTrackSort();

        },

        function(error) {
          // Restore the previous sorting selection
          document.getElementById("track-sort-select").value =
            trackSortOrder;

          alert(error.code === "GEOLOCATION_UNSUPPORTED"
            ? error.message
            : "Unable to get your location: " + error.message);
        }
      );

      return;
    }


  }

  // Open the location dialog after clicking the map
  function openMapLocationDialog(lat, lng) {

    mapClickedLocation = {
      lat: lat,
      lng: lng
    };

    const modal = document.getElementById("location-modal");
    const coordinates = document.getElementById(
      "map-click-coordinates"
    );

    document.getElementById("location-modal-title").textContent =
      "Selected location";

    // Display coordinates to one decimal place
    coordinates.textContent =
      `Latitude: ${lat.toFixed(1)}, Longitude: ${lng.toFixed(1)}`;

    coordinates.style.display = "block";

    // Hide manual input fields
    document.getElementById("manual-coordinate-inputs").style.display =
      "none";

    // Change the action button
    document.getElementById("location-modal-action").textContent =
      "Tracks near here";

    // Mark this as a map-click operation
    modal.dataset.mode = "map";

    modal.style.display = "flex";
  }


  // Open the dialog for manually entering coordinates
  function openManualLocationDialog() {

    const modal = document.getElementById("location-modal");

    document.getElementById("location-modal-title").textContent =
      "Find tracks near a location";

    document.getElementById("map-click-coordinates").style.display =
      "none";

    document.getElementById("manual-coordinate-inputs").style.display =
      "block";

  // Use the latest confirmed location
  const defaultLocation = sortReferenceLocation || mapClickedLocation;

  document.getElementById("custom-latitude").value =
    defaultLocation
      ? defaultLocation.lat.toFixed(4)
      : "";

  document.getElementById("custom-longitude").value =
    defaultLocation
      ? defaultLocation.lng.toFixed(4)
      : "";


    document.getElementById("location-modal-action").textContent =
      "Find tracks";

    modal.dataset.mode = "manual";

    modal.style.display = "flex";
  }

  // Switch from manual coordinate input to map selection
  function selectLocationOnMap() {

    // Close the current dialog
    closeLocationModal();

    // Switch to Map view
    setDirectoryView("map");

  }

  // Close the location dialog
  function closeLocationModal() {

    const modal = document.getElementById("location-modal");

    modal.style.display = "none";

    // Restore the previous sorting selection if the user cancels
    document.getElementById("track-sort-select").value =
      trackSortOrder;
  }


  // Confirm the selected or manually entered location
  function confirmCustomLocation() {

    const modal = document.getElementById("location-modal");

    // Map-click mode
    if (modal.dataset.mode === "map") {

      if (!mapClickedLocation) return;

      sortReferenceLocation = mapClickedLocation;
      trackSortOrder = "near-custom";

    } else {

      // Manual-input mode
      const lat = Number(
        document.getElementById("custom-latitude").value
      );

      const lng = Number(
        document.getElementById("custom-longitude").value
      );

      if (
        document.getElementById("custom-latitude").value.trim() === "" ||
        document.getElementById("custom-longitude").value.trim() === "" ||
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < -90 ||
        lat > 90 ||
        lng < -180 ||
        lng > 180
      ) {
        alert("Please enter valid latitude and longitude values.");
        return;
      }

      sortReferenceLocation = {
        lat: lat,
        lng: lng
      };

      trackSortOrder = "near-custom";
    }

    // Close dialog
    modal.style.display = "none";

    // Switch to Near... sorting
    document.getElementById("track-sort-select").value =
      "near-custom";

    // Switch to List view
    // This also applies the distance sorting
    setDirectoryView("list");

    // Scroll to the top
    window.scrollTo(0, 0);
  }

  // Open the track list sorted by distance
  function showTracksNearMe() {

    if (!userLocation) {
      alert("Please locate your position first.");
      return;
    }

  // Close the shared map dialog
  closeMapTrackPopup();

    // Select Near me sorting
    trackSortOrder = "near";
    sortReferenceLocation = userLocation;

    document.getElementById("track-sort-select").value = "near";

    // Switch to List view
    setDirectoryView("list");

    // Sort tracks by distance
    applyTrackSort();

    // Scroll to the directory list
    window.scrollTo(0, 0);
  }

  function showTracksNearTrack(trackId) {

    // Get the selected track's coordinates
    const location = getTrackLocation(trackId);
    if (!location) return;

    // Use this track as the sorting reference
    sortReferenceLocation = {
      lat: location.lat,
      lng: location.lng
    };

    // Save the selected location for future use
    mapClickedLocation = {
      lat: location.lat,
      lng: location.lng
    };

    // Set Near... sorting mode
    trackSortOrder = "near-custom";

    document.getElementById("track-sort-select").value =
      "near-custom";

    // Close the action dialog
    closeMapTrackPopup();

    // Switch to List view and sort by distance
    setDirectoryView("list");

    // Scroll to the top
    window.scrollTo(0, 0);
  }

  function getTrackDistance(trackId) {
    return distanceFromLocation(window.L, sortReferenceLocation, getTrackLocation(trackId));
  }

  return {
    locateUser,
    getTrackDistance,
    getSortOrder: () => trackSortOrder,
    prepareTrackSortSelection,
    restoreTrackSortSelection,
    changeTrackSort,
    openMapLocationDialog,
    openManualLocationDialog,
    selectLocationOnMap,
    closeLocationModal,
    confirmCustomLocation,
    showTracksNearMe,
    showTracksNearTrack,
  };
}
