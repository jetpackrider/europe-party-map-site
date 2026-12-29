  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && selected && !dlg.open) { selected = null; outline("sel"); renderSidebar(); }
  });

  // When logo-data.js arrives (just after this file), fill in the sidebar's logos. (The map's wait for it.)
  logosReady.then(() => {
    LIGHT = lightSet();
    if (selected) renderSidebar();
  });

  window.addEventListener("hashchange", () => openLink());

  // ---------- Init ----------
  logosBtn.textContent = state.showLogos ? "Logos: on" : "Logos: off";
  logosBtn.setAttribute("aria-pressed", state.showLogos);
  showRegionsBtn();
  setPanel(state.panelHidden);
  showMode();
  openLink(true); // draws the map
})();
