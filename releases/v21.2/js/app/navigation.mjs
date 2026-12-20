export function createNavigation({ isOperationActive, setCrudOperationMessage,
  closeTrackDetailPage, closeTrackDetailSubpage, syncMapLayout, syncDirectoryView }) {
  const offsets = new Map();
  let current;
  let savedYear;
  const activeYear = () => document.querySelector('#activity-years [aria-pressed="true"]')?.value;
  history.scrollRestoration = "manual";
  function showPage(page) {
        if (isOperationActive()) { setCrudOperationMessage("Please wait for the current Visit Record save to finish before navigating."); return; }
    if (current === "activities") savedYear = activeYear();
    if (current) offsets.set(current, window.scrollY);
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

    current = page;
    document.querySelector("main.container > header").hidden = page !== "records";
    document.querySelector("main.container > footer").hidden = page === "profile";
    const selector = page === "records" ? ".records-page:not(.activities-page)" : "." + page + "-page";
    document.querySelectorAll(".page-panel").forEach(panel => {
      panel.classList.toggle("active-page", panel.matches(selector));
    });
    document.querySelectorAll(".nav-button").forEach(button => {
      const active = button.dataset.page === page;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });

    if (page === "directory") syncDirectoryView();
    else syncMapLayout();

    if (page === "activities") {
      if (savedYear !== activeYear()) offsets.delete(page);
      document.getElementById("visit-history-section").dispatchEvent(new Event("activities-show"));
    }
    if(page==="profile") document.querySelector(".profile-page").dispatchEvent(new Event("profile-show"));
    window.scrollTo(0, offsets.get(page) ?? 0);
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
