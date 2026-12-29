  // ---------- Continent switch ----------
  const contBtns = document.querySelectorAll("[data-continent]");
  const titleEl = document.getElementById("map-title");
  const resetBtn = document.getElementById("btn-reset");
  // Shows which button of a group is on, to the eye and to screen readers.
  const press = (btns, key, value) => btns.forEach(b => {
    b.classList.toggle("on", b.dataset[key] === value);
    b.setAttribute("aria-pressed", b.dataset[key] === value);
  });
  let switchSeq = 0;
  async function setContinent(continent) {
    const seq = ++switchSeq;
    if (!CONTINENTS.includes(continent)) continent = "eu";
    press(contBtns, "continent", continent);
    let m = mapFor(continent);
    const loaded = (await Promise.all([loadMap(m), loadData(continent)])).every(Boolean);
    if (seq !== switchSeq) return; // another map was chosen while this one was downloading
    if (loaded) {
      if (selected) { selected = null; outline("sel"); }
    } else {
      // Stay on the map that's on screen, with its country still open.
      notice(`The ${m.title} map${m.countries ? " without regions" : ""} couldn't be loaded. Check your connection and try again.`);
      m = cur;
      state.regions = !m.countries;
      showRegionsBtn();
      press(contBtns, "continent", m.continent);
    }
    // Turning Regions on or off keeps the view where it was.
    if (m.continent === cur.continent && m !== cur) m.vb = Object.assign({}, cur.vb);
    cur = m;
    state.continent = m.continent;
    dropStale(); // its party lists may be new
    // Picks may have changed since this map was last on screen, and a region code can mean less
    // (Italy without its regions) or more (all of Italy) on the other kind of map.
    paintAll();
    Object.values(MAPS).forEach(m => { if (mounted(m)) m.svg.style.display = m === cur ? "" : "none"; });
    titleEl.textContent = document.title = `${cur.title} Party Map`;
    host.setAttribute("aria-label", `Map of ${cur.title}`);
    resetBtn.textContent = `Reset ${cur.title}`;
    tip.hidden = true;
    applyVB();
    save();
    renderLegend();
    renderSidebar();
  }
  contBtns.forEach(b => b.addEventListener("click", () => setContinent(b.dataset.continent)));

  // ---------- Toolbar ----------
  const segBtns = document.querySelectorAll(".seg [data-mode]");
  const showMode = () => press(segBtns, "mode", state.mode);
  function setMode(m) {
    state.mode = m;
    showMode();
    persist();
    paintAll();
  }
  segBtns.forEach(b => b.addEventListener("click", () => setMode(b.dataset.mode)));

  const logosBtn = document.getElementById("btn-logos");
  function showLogosBtn() {
    logosBtn.textContent = state.showLogos ? "Logos: on" : "Logos: off";
    logosBtn.setAttribute("aria-pressed", !!state.showLogos);
  }
  function setShowLogos(on) {
    state.showLogos = on;
    showLogosBtn();
    persist();
    Object.keys(cur.shapes).forEach(renderMapLogo);
  }
  logosBtn.onclick = () => setShowLogos(!state.showLogos);

  // Regions: on shows regions (Scotland, Bavaria...) as their own areas; off shows whole countries,
  // each listing its regions' parties too.
  const regionsBtn = document.getElementById("btn-regions");
  function showRegionsBtn() {
    const on = state.regions !== false;
    regionsBtn.textContent = on ? "Regions: on" : "Regions: off";
    regionsBtn.setAttribute("aria-pressed", String(on));
  }
  regionsBtn.onclick = () => {
    state.regions = state.regions === false;
    showRegionsBtn();
    setContinent(cur.continent);
  };

  // Clears the picks on the map that's on screen.
  resetBtn.onclick = async () => {
    const ids = picksHere();
    if (!ids.length) { toast(`No picks in ${cur.title} to clear.`); return; }
    if (!(await ask(ids.length === 1 ? `Clear your pick in ${cur.title}?` : `Clear all ${ids.length} of your picks in ${cur.title}?`, "Clear picks"))) return;
    ids.forEach(id => delete state.choices[id]);
    save(); paintAll(); renderLegend(); renderSidebar();
  };

  // Copies a link to the website with the picks in it.
  let sharing = false; // (disabling the button meanwhile would drop its keyboard focus)
  document.getElementById("btn-share").onclick = async () => {
    if (!Object.keys(state.choices).length) { notice("Pick at least one party first, then copy the link to share your map."); return; }
    if (sharing) return;
    sharing = true;
    const link = shareLink();
    try {
      // Safari only lets a page copy during the click itself, so the clipboard is handed the
      // link-to-be; elsewhere copy once the link is ready.
      try {
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": link.then(u => new Blob([u], { type: "text/plain" })) })]);
      } catch (e) {
        await navigator.clipboard.writeText(await link);
      }
      toast("Link copied: anyone who opens it sees your map.");
    } catch (e) {
      notice(`Copy this link to share your map:\n\n${await link}`);
    } finally { sharing = false; }
  };

  // On narrow screens the secondary buttons live in a "⋯" menu.
  const controls = document.querySelector(".controls");
  const moreBtn = document.getElementById("btn-more");
  const setMore = open => { controls.classList.toggle("open", open); moreBtn.setAttribute("aria-expanded", open); };
  moreBtn.onclick = () => setMore(!controls.classList.contains("open"));
  // Focus goes back to "⋯", before the chosen button acts: a dialog it opens returns focus there too.
  const closeMore = () => { setMore(false); moreBtn.focus(); };
  document.getElementById("more-menu").addEventListener("click", closeMore, true);
  controls.addEventListener("keydown", e => {
    if (e.key === "Escape" && controls.classList.contains("open")) { e.stopPropagation(); closeMore(); }
  });
  controls.addEventListener("focusout", e => { if (e.relatedTarget && !controls.contains(e.relatedTarget)) setMore(false); });
  document.addEventListener("click", e => { if (!controls.contains(e.target)) setMore(false); });

  // ---------- Sidebar show/hide ----------
  const app = document.querySelector(".app");
  const panelBtn = document.getElementById("btn-panel");
  function setPanel(hidden) {
    state.panelHidden = hidden;
    app.classList.toggle("sb-hidden", hidden);
    panelBtn.textContent = hidden ? "Show panel" : "Hide panel";
    panelBtn.setAttribute("aria-expanded", String(!hidden));
    persist();
  }
  panelBtn.onclick = () => setPanel(!state.panelHidden);

