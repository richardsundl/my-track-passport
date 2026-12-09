export function createNavigation({ isOperationActive, setCrudOperationMessage,
  closeTrackDetailPage, closeTrackDetailSubpage, syncMapLayout, isMapView, showMap }) {
  function showPage(page) {
        if (isOperationActive()) { setCrudOperationMessage("Please wait for the current Visit Record save to finish before navigating."); return; }
    const directoryPanel = document.querySelector(".directory-page");
    if (page === "directory" && directoryPanel?.classList.contains("track-detail-open")) {
      const isDirectoryActive = directoryPanel.classList.contains("active-page");
      const subpage = document.querySelector("#track-detail-content .track-detail-subpage");
      const isSubpageOpen = subpage?.style.display === "block";

      if (isSubpageOpen) {
        closeTrackDetailSubpage();
      } else {
        closeTrackDetailPage();
      }

      // In the directory, the navigation button acts exactly like the current
      // back button. From another page, also finish navigating to the directory.
      if (isDirectoryActive) return;
      if (directoryPanel.classList.contains("track-detail-open")) {
        closeTrackDetailPage();
      }
    }

    // Hide the main banner on Track Directory
    const mainHeader = document.querySelector("main.container > header");

    if (mainHeader) {
      mainHeader.style.display = page === "directory" ? "none" : "block";
    }
    // Show the selected page
    document.querySelectorAll(".page-panel").forEach(panel => {
      panel.classList.remove("active-page");
    });

    document.querySelectorAll(".nav-button").forEach(button => {
      button.classList.remove("active");
    });

    // Activate the selected page
    document.querySelectorAll(".records-page").forEach(panel => {
      if (page === "records") {
        panel.classList.add("active-page");
      }
    });

    document.querySelectorAll(".directory-page").forEach(panel => {
      if (page === "directory") {
        panel.classList.add("active-page");
      }
    });

    // Highlight the selected navigation button
    const activeButton = document.querySelector(
      `.nav-button[data-page="${page}"]`
    );

    if (activeButton) {
      activeButton.classList.add("active");
    }

    syncMapLayout();

    // Return to the top when switching pages
    window.scrollTo(0, 0);

    if (page === "directory" && isMapView()) showMap();
  }

  return showPage;
}

export function createApplicationEventBinder(root = document) {
  let bound = false;
  return function bind(actions) {
    if (bound) return;
    const controls = [...root.querySelectorAll("[data-app-action]")].map(node => {
      const binding = actions[node.dataset.appAction];
      if (!binding) throw new Error("Missing application action: " + node.dataset.appAction);
      return [node, ...binding];
    });
    for (const [node, type, listener] of controls) node.addEventListener(type, listener);
    bound = true;
  };
}
