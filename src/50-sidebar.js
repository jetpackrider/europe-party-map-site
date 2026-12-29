  // ---------- Sidebar ----------
  const sidebar = document.getElementById("sb-body");
  const updatedMeta = document.querySelector('meta[name="data-updated"]');
  const UPDATED = updatedMeta && updatedMeta.content
    ? new Date(updatedMeta.content + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : "";
  const POPULAR = { eu: ["DE", "FR", "GB", "IT", "ES", "PL", "UA", "NL"], na: ["US", "CA", "MX", "CU"],
    as: ["IN", "JP", "KR", "TW", "ID", "PH", "PK", "BD"] };

  // The logo goes straight into the row when its address is known (always, once logo-data.js
  // has loaded), so nothing is swapped in later; watchLogos downloads it when it's scrolled to.
  function logoHTML(p) {
    const key = `side/${p._folder}/${p.id}`, url = logoData()[key];
    if (url) return `<span class="logo has-img${LIGHT && LIGHT.has(key) ? " on-colour" : ""}">${imgTag(url, "")}</span>`;
    const t = shortLabel(p);
    const size = t.length <= 2 ? 19 : t.length <= 4 ? 14 : t.length <= 6 ? 11 : 9;
    return `<span class="logo" style="color:${ink(p.color)};font-size:${size}px">${esc(t)}</span>`;
  }
  function epHTML(p) {
    return epsOf(p).map(k => { const g = EP[k], url = logoData()[`side/ep/${epSlug(k)}`];
      return url
        ? `<span class="ep has-img" data-ep="${esc(k)}" style="--ec:${g.color}" title="${esc(g.name)}">${imgTag(url, g.short)}</span>`
        : `<span class="ep" data-ep="${esc(k)}" style="--ec:${g.color};color:${ink(g.color)}" title="${esc(g.name)}">${esc(g.short)}</span>`; }).join("");
  }
  function footHTML() {
    const all = pickable(), done = all.filter(r => isPicked(r.id)).length;
    const pct = all.length ? Math.round(100 * done / all.length) : 0;
    return `<div class="sb-foot">
        <div class="progress"><span><strong>${done}</strong> of ${all.length} ${cur.countries ? "countries" : "regions"} picked in ${esc(cur.title)}</span>
          ${done < all.length ? `<button type="button" id="next-unpicked">Next unpicked &rarr;</button>` : ""}</div>
        <div class="bar" aria-hidden="true"><i style="width:${pct}%"></i></div>
        ${UPDATED ? `<div class="updated">Party lists last updated ${esc(UPDATED)}. Party names link to Wikipedia.</div>` : ""}
      </div>`;
  }

  const pickHTML = (chosen, list) => chosen
    ? `<div class="sb-pick"><span class="dot" style="background:${chosen.color}"></span>Your pick: <strong>${esc(chosen.abbr || chosen.name)}</strong><button type="button" id="clear-pick">Clear</button></div>`
    : `<div class="sb-pick">${list.length ? "No pick yet: choose a party below." : ""}</div>`;

  // After a pick in the region already listed: only its rows' state, the heading and the count change.
  function refreshPick(focusPid) {
    const rows = [...sidebar.querySelectorAll(".party")];
    if (!rows.length) { renderSidebar(focusPid); return; }
    const list = partiesFor(selected), chosen = findParty(selected, state.choices[selected]);
    const focusable = chosen ? chosen.id : list[0].id;
    rows.forEach(row => {
      const on = !!chosen && row.dataset.pid === chosen.id, btn = row.querySelector(".pick");
      row.classList.toggle("selected", on);
      btn.setAttribute("aria-checked", String(on));
      btn.tabIndex = row.dataset.pid === focusable ? 0 : -1;
      if (row.dataset.pid === focusPid && document.activeElement !== btn) btn.focus();
    });
    sidebar.querySelector(".sb-pick").outerHTML = pickHTML(chosen, list);
    sidebar.querySelector(".sb-foot").outerHTML = footHTML();
  }

  function renderSidebar(focusPid) {
    if (!selected) {
      const pop = POPULAR[cur.continent].filter(id => cur.regions[id] && partiesFor(id).length);
      sidebar.innerHTML = `
        <div class="empty intro">
          <h2>Pick a country</h2>
          <ol class="how">
            <li><strong>Choose a country</strong> on the map, or find it with the search box above.</li>
            <li><strong>Pick the party</strong> you prefer. The country takes its colour and logo.</li>
            <li><strong>Share your map</strong> with Copy link, or download it with Save image.</li>
          </ol>
          ${pop.length ? `<h3>Start with</h3><div class="chips">${pop.map(id =>
            `<button type="button" class="chip" data-go="${esc(id)}">${esc(cur.regions[id].name)}${isPicked(id) ? " ✓" : ""}</button>`).join("")}</div>` : ""}
          <p class="hint">${TOUCH ? "Drag to move the map, pinch to zoom." : "Drag to move the map, scroll to zoom. Tab moves between countries."}</p>
        </div>${footHTML()}`;
      return;
    }
    const r = regionOf(selected) || { name: selected, group: selected };
    const kicker = r.group !== selected ? groupName(r.group) : "";
    const list = partiesFor(selected);
    const chosen = findParty(selected, state.choices[selected]);

    const pick = pickHTML(chosen, list);

    // A radio group: one party per region. The Wikipedia link sits beside the radio, not inside it.
    const focusable = chosen ? chosen.id : list.length && list[0].id;
    // A party with no Wikipedia article links to the country's list of political parties.
    const LISTS = window.PARTY_LISTS || {};
    const wikiOf = p => p.wiki || LISTS[selected] || LISTS[r.group] || LISTS[(p._folder || "").toUpperCase()] || null;
    const body = list.length
      ? `<div class="party-list" role="radiogroup" aria-label="Parties in ${esc(r.name)}">${list.map(p => `
          <div class="party${chosen && chosen.id === p.id ? " selected" : ""}" data-pid="${esc(p.id)}" style="--pc:${p.color}">
            <button type="button" class="pick" role="radio" aria-checked="${chosen && chosen.id === p.id}" tabindex="${p.id === focusable ? 0 : -1}">
              ${logoHTML(p)}
              <span class="ptext"><span class="pname">${esc(p.name)}</span>${p.abbr ? `<span class="pabbr">${esc(p.abbr)}</span>` : ""}</span>
            </button>
            ${wikiOf(p) ? `<a class="wiki" href="${esc(wikiURL(wikiOf(p)))}" target="_blank" rel="noopener" title="${esc(p.name)} on Wikipedia" aria-label="${esc(p.name)} on Wikipedia">W</a>` : ""}
            ${epHTML(p)}
          </div>`).join("")}</div>`
      : `<div class="empty"><p>No parties are listed for <strong>${esc(r.name)}</strong> yet.</p>${LOCAL
          ? `<p>Add them in <code>parties.js</code> under the key <code>"${esc(selected)}"</code>${r.group !== selected ? ` (region) or <code>"${esc(r.group)}"</code> (whole country)` : ""}.</p>` : ""}</div>`;

    sidebar.innerHTML = `<div class="sb-head"><div class="sb-kicker">${esc(kicker)}</div><h2>${esc(r.name)}</h2>${pick}</div>${body}${footHTML()}`;
    watchLogos(sidebar);
    if (focusPid) { const b = sidebar.querySelector(`.party[data-pid="${CSS.escape(focusPid)}"] .pick`); if (b) b.focus(); }

    // Logos not in logo-data.js (loose files in the project folder), and the white-logo check
    // when the build hasn't done it, are filled in once found.
    sidebar.querySelectorAll(".party").forEach(btn => {
      const p = findParty(selected, btn.dataset.pid);
      if (!p) return;
      const span = btn.querySelector(".logo");
      if (span.classList.contains("has-img")) {
        if (!LIGHT) isLightLogo(logoData()[`side/${p._folder}/${p.id}`]).then(light => { if (light) span.classList.add("on-colour"); });
      } else partyLogo(p).then(url => {
        if (!url) return;
        span.className = "logo has-img";
        span.removeAttribute("style");
        span.innerHTML = `<img src="${esc(url)}" alt="">`;
        isLightLogo(url).then(light => { if (light) span.classList.add("on-colour"); });
      });
      btn.querySelectorAll(".ep:not(.has-img)").forEach(epEl => {
        const k = epEl.dataset.ep;
        epLogo(k).then(url => {
          if (!url) return;
          epEl.classList.add("has-img");
          epEl.innerHTML = `<img src="${esc(url)}" alt="${esc(EP[k].short)}">`;
        });
      });
    });
  }

  sidebar.addEventListener("click", e => {
    if (e.target.closest("#clear-pick")) { setChoice(selected, null); return; }
    if (e.target.closest("#next-unpicked")) { nextUnpicked(); return; }
    const go = e.target.closest("[data-go]");
    if (go) { goTo(go.dataset.go); return; }
    if (e.target.closest(".wiki")) return; // opens Wikipedia in a new tab, doesn't pick
    const btn = e.target.closest(".party");
    if (!btn) return;
    const pid = btn.dataset.pid;
    // Clicking your pick again clears it.
    setChoice(selected, state.choices[selected] === pid ? null : pid, e.target.closest(".pick") ? pid : null);
  });
  // Pressing the mouse on a party starts loading its map logo a moment before the click picks it.
  // (Not on touch screens: there it's as likely the start of a scroll.)
  sidebar.addEventListener("pointerdown", e => {
    if (e.pointerType !== "mouse" || e.button !== 0 || !state.showLogos || e.target.closest(".wiki")) return;
    const row = e.target.closest(".party"), p = row && findParty(selected, row.dataset.pid);
    if (p) mapLogoFor(p);
  });
  // Arrow keys move through the radio group, picking as they go.
  sidebar.addEventListener("keydown", e => {
    const row = e.target.closest(".pick") && e.target.closest(".party");
    if (!row) return;
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const rows = [...sidebar.querySelectorAll(".party")];
    const next = rows[(rows.indexOf(row) + step + rows.length) % rows.length];
    setChoice(selected, next.dataset.pid, next.dataset.pid);
  });

  function setChoice(id, pid, focusPid) {
    if (pid) state.choices[id] = pid; else delete state.choices[id];
    save();
    paint(id);
    renderLegend();
    refreshPick(focusPid || (!pid && document.activeElement && document.activeElement.id === "clear-pick" ? (partiesFor(id)[0] || {}).id : null));
  }

  function selectRegion(id) {
    if (selected === id) { selected = null; outline("sel"); renderSidebar(); return; } // clicking it again unselects
    selected = id;
    outline("sel", id);
    renderSidebar();
    // Work out where its logo will sit now (slow for detailed coastlines), not when a party is picked.
    const m = cur;
    setTimeout(() => anchorFor(id, m), 30);
  }
  // Moves the view so a region is comfortably on screen (used by search and "next unpicked").
  function showRegion(id) {
    const els = cur.shapes[id];
    if (!els) return;
    let b = null;
    els.forEach(el => {
      try {
        const r = el.getBBox();
        b = b ? { x: Math.min(b.x, r.x), y: Math.min(b.y, r.y), x1: Math.max(b.x1, r.x + r.width), y1: Math.max(b.y1, r.y + r.height) }
          : { x: r.x, y: r.y, x1: r.x + r.width, y1: r.y + r.height };
      } catch (e) {}
    });
    if (!b) return;
    const v = cur.vb, cx = (b.x + b.x1) / 2, cy = (b.y + b.y1) / 2;
    const fits = b.x > v.x && b.y > v.y && b.x1 < v.x + v.w && b.y1 < v.y + v.h && (b.x1 - b.x) > v.w / 40;
    if (fits) return;
    const w = Math.min(cur.home.w, Math.max(700, (b.x1 - b.x) * 2.5, (b.y1 - b.y) * 2.5 * v.w / v.h));
    const h = w * v.h / v.w;
    cur.vb = { x: cx - w / 2, y: cy - h / 2, w, h };
    applyVB();
  }
  // Opens a region from anywhere (search, the "Start with" chips), switching continent if needed.
  async function goTo(id, key) {
    const m = key ? MAPS[key] : cur.regions[id] ? cur :
      CONTINENTS.map(mapFor).find(x => regionsOf(x)[id]) || mapFor("na");
    if (m !== cur) await setContinent(m.continent);
    if (!cur.regions[id]) return;
    if (selected !== id) selectRegion(id);
    showRegion(id);
  }
  function nextUnpicked() {
    const list = pickable().filter(r => !isPicked(r.id));
    if (!list.length) return;
    const curName = selected && regionOf(selected) ? regionOf(selected).name : "";
    const next = list.find(r => r.name.localeCompare(curName) > 0) || list[0];
    goTo(next.id);
  }

