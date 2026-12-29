  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && selected && !dlg.open) { selected = null; outline("sel"); renderSidebar(); }
  });

  // When logo-data.js arrives (just after this file), fill in the logos.
  function logosArrived() {
    logoCache.clear();
    LIGHT = lightSet();
    Object.keys(state.choices).forEach(renderMapLogo);
    if (selected) renderSidebar();
  }
  const ldScript = document.getElementById("logo-data");
  if (ldScript && !window.LOGO_DATA) ldScript.addEventListener("load", logosArrived);

  window.addEventListener("hashchange", async () => {
    if (await applyHash(await readHash())) await setContinent(state.continent);
  });

  // ---------- Init ----------
  (async () => {
    logosBtn.textContent = state.showLogos ? "Logos: on" : "Logos: off";
    showRegionsBtn();
    setPanel(!!state.panelHidden);
    state.mode = state.mode === "ep" ? "ep" : "party";
    showMode();
    // A full link with nothing of your own to replace: go straight to its map.
    if (!shortLink && !Object.keys(state.choices).length) await applyHash(await sharedAtStart);
    await setContinent(state.continent || "eu");
    if (await applyHash(await sharedAtStart)) await setContinent(state.continent);
  })();
})();
