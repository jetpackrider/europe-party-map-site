  // ---------- Sidebar ----------
  const sidebar = document.getElementById("sb-body");
  const updatedMeta = document.querySelector('meta[name="data-updated"]');
  // "2026-12-15" -> "15 December 2026" (the browser's own date formatting takes 20 ms on a phone to start up)
  const [year, month, day] = (updatedMeta ? updatedMeta.content : "").split("-");
  const UPDATED = day ? `${+day} ${"January February March April May June July August September October November December".split(" ")[month - 1]} ${year}` : "";
  const POPULAR = { eu: ["DE", "FR", "GB", "IT", "ES", "PL", "UA", "NL"], na: ["US", "CA", "MX", "CU"],
    as: ["IN", "JP", "KR", "TW", "ID", "PH", "PK", "BD"] };

  // The logo goes straight into the row when its address is known (always, once the logo
  // list has loaded), so nothing is swapped in later; watchLogos downloads it when it's scrolled to.
  function logoHTML(p) {
    const key = `side/${p._folder}/${p.id}`, url = logoData()[key];
    if (url) return `<span class="logo has-img${LIGHT && LIGHT.has(key) ? " on-colour" : ""}">${imgTag(url, "")}</span>`;
    return logoLetters(p);
  }
  function logoLetters(p) {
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
    const all = Object.values(cur.regions).filter(r => partiesFor(r.id).length), done = all.filter(r => isPicked(r.id)).length;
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

  let listed = ""; // the region whose parties are in the sidebar, as "<map>|<region>"
  let listedWith = 0; // how many logo lists had arrived when its logos were filled in
  const rowOf = pid => sidebar.querySelector(`.party[data-pid="${CSS.escape(pid)}"]`);

  // After a pick in the region already listed: only the two rows, the heading and the count change.
  function refreshPick(focusPid) {
    if (listed !== cur.key + "|" + selected) { renderSidebar(focusPid); return; }
    const list = partiesFor(selected), chosen = findParty(selected, state.choices[selected]);
    const was = sidebar.querySelector(".party.selected"), now = chosen && rowOf(chosen.id);
    if (was !== now) [was, now].forEach(row => {
      if (!row) return;
      row.classList.toggle("selected", row === now);
      row.querySelector(".pick").setAttribute("aria-checked", row === now);
    });
    // Tab reaches the pick; without one, the row last focused.
    const stop = sidebar.querySelector('.pick[tabindex="0"]'), row = now || (focusPid && rowOf(focusPid));
    const btn = row ? row.querySelector(".pick") : stop;
    stop.tabIndex = -1;
    btn.tabIndex = 0;
    // (Clear, clicked with the mouse, leaves the list where it is.)
    if (focusPid) btn.focus({ preventScroll: !!sidebar.querySelector("#clear-pick:focus:not(:focus-visible)") });
    sidebar.querySelector(".sb-pick").outerHTML = pickHTML(chosen, list);
    sidebar.querySelector(".sb-foot").outerHTML = footHTML();
  }

  function introHTML() {
    const pop = POPULAR[cur.continent].filter(id => cur.regions[id] && partiesFor(id).length);
    return `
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
  }

  function listHTML() {
    const r = regionOf(selected) || { name: selected, group: selected };
    const list = partiesFor(selected), chosen = findParty(selected, state.choices[selected]);
    // A party with no Wikipedia article links to the country's list of political parties.
    const LISTS = window.PARTY_LISTS || {}, general = LISTS[selected] || LISTS[r.group];
    // A radio group: one party per region. The Wikipedia link sits beside the radio, not inside it.
    const body = list.length
      ? `<div class="party-list" role="radiogroup" aria-label="Parties in ${esc(r.name)}">${list.map(p => {
          const on = p === chosen, name = esc(p.name), wiki = p.wiki || general || LISTS[p._folder.toUpperCase()];
          return `<div class="party${on ? " selected" : ""}" data-pid="${esc(p.id)}" style="--pc:${p.color}">` +
            `<button type="button" class="pick" role="radio" aria-checked="${on}" tabindex="${p === (chosen || list[0]) ? 0 : -1}">${logoHTML(p)}` +
            `<span class="ptext"><span class="pname">${name}</span>${p.abbr ? `<span class="pabbr">${esc(p.abbr)}</span>` : ""}</span></button>` +
            (wiki ? `<a class="wiki" href="${esc(wikiURL(wiki))}" target="_blank" rel="noopener" title="${name} on Wikipedia" aria-label="${name} on Wikipedia">W</a>` : "") +
            epHTML(p) + "</div>"; }).join("")}</div>`
      : `<div class="empty"><p>No parties are listed for <strong>${esc(r.name)}</strong> yet.</p>${LOCAL
          ? `<p>Add them in <code>parties.js</code> under the key <code>"${esc(selected)}"</code>${r.group !== selected ? ` (region) or <code>"${esc(r.group)}"</code> (whole country)` : ""}, then run <code>node tools/prepare.mjs</code>.</p>` : ""}</div>`;
    return `<div class="sb-head"><div class="sb-kicker">${r.group !== selected ? esc(groupName(r.group)) : ""}</div><h2>${esc(r.name)}</h2>${pickHTML(chosen, list)}</div>${body}${footHTML()}`;
  }

  function renderSidebar(focusPid) {
    const key = selected ? cur.key + "|" + selected : "";
    if (key && key === listed) {
      // Already listed (the picks were reset, or the logo list has just arrived): its rows stay, and
      // so do the scroll position, the focus and a press that's half way through.
      if (listedWith !== logoLists) {
        listedWith = logoLists;
        eachRow((row, p) => {
          row.querySelector(".logo").outerHTML = logoHTML(p);
          row.querySelectorAll(".ep").forEach(el => el.remove());
          row.insertAdjacentHTML("beforeend", epHTML(p));
        });
        logosIn();
      }
      refreshPick(focusPid);
      return;
    }
    // A new list starts at its top (on a phone, where the page itself scrolls, with its heading in
    // view), and keyboard focus that was in the old one moves to it.
    const keyboard = sidebar.querySelector(":focus-visible"), above = sidebar.getBoundingClientRect().top < 0;
    if (sidebar.scrollTop) sidebar.scrollTop = 0;
    sidebar.innerHTML = selected ? listHTML() : introHTML();
    listed = sidebar.querySelector(".party") ? key : "";
    listedWith = logoLists;
    if (listed) logosIn();
    if (above) sidebar.scrollIntoView();
    const row = focusPid && rowOf(focusPid);
    const to = row ? row.querySelector(".pick") : keyboard && (sidebar.querySelector('.pick[tabindex="0"]') || sidebar.querySelector("button"));
    if (to) to.focus();
  }

  const eachRow = fn => sidebar.querySelectorAll(".party").forEach(row => fn(row, findParty(selected, row.dataset.pid)));
  function logosIn() {
    watchLogos(sidebar);
    // Logos not in the list (loose files in the project folder), and the white-logo check
    // when the build hasn't done it, are filled in once found.
    if (LOCAL || !LIGHT) eachRow((row, p) => {
      const span = row.querySelector(".logo");
      if (span.classList.contains("has-img")) {
        const img = span.querySelector("img[src]");
        if (!LIGHT && img) checkLight(span, img.src);
      }
      else if (LOCAL) partyLogo(p).then(url => {
        if (!url) return;
        span.className = "logo has-img";
        span.removeAttribute("style");
        span.innerHTML = `<img src="${esc(url)}" alt="">`;
        checkLight(span, url);
      });
      if (LOCAL) row.querySelectorAll(".ep:not(.has-img)").forEach(el => epLogo(el.dataset.ep).then(url => {
        if (!url) return;
        el.classList.add("has-img");
        el.innerHTML = `<img src="${esc(url)}" alt="${esc(EP[el.dataset.ep].short)}">`;
      }));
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
  // Arrow keys move through the radio group, picking as they go (with Alt or Ctrl they're the browser's).
  sidebar.addEventListener("keydown", e => {
    const row = e.target.closest(".pick") && e.target.closest(".party");
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!row || !step || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const next = step > 0 ? row.nextElementSibling || row.parentNode.firstElementChild : row.previousElementSibling || row.parentNode.lastElementChild;
    setChoice(selected, next.dataset.pid, next.dataset.pid);
  });

  function setChoice(id, pid, focusPid) {
    // The Clear button goes away with the pick, so its focus moves to the party just cleared.
    if (!pid && document.activeElement && document.activeElement.id === "clear-pick") focusPid = state.choices[id];
    if (pid) state.choices[id] = pid; else delete state.choices[id];
    save();
    paint(id);
    renderLegend();
    refreshPick(focusPid);
  }

  function selectRegion(id) {
    selected = selected === id ? null : id; // clicking it again unselects
    outline("sel", selected);
    renderSidebar();
    // Work out where its logo will sit now (slow for detailed coastlines), not when a party is picked.
    const m = cur;
    if (selected) setTimeout(() => anchorFor(id, m), 30);
  }
  // Moves the view so a region is comfortably on screen (used by search and "next unpicked").
  function showRegion(id) {
    const b = (cur.shapes[id] || []).map(el => el.getBBox());
    if (!b.length) return;
    const x = Math.min(...b.map(r => r.x)), x1 = Math.max(...b.map(r => r.x + r.width));
    const y = Math.min(...b.map(r => r.y)), y1 = Math.max(...b.map(r => r.y + r.height));
    const v = cur.vb, cx = (x + x1) / 2, cy = (y + y1) / 2;
    const fits = x > v.x && y > v.y && x1 < v.x + v.w && y1 < v.y + v.h && x1 - x > v.w / 40;
    if (fits) return;
    const w = Math.min(cur.home.w, Math.max(700, (x1 - x) * 2.5, (y1 - y) * 2.5 * v.w / v.h));
    const h = w * v.h / v.w;
    cur.vb = { x: cx - w / 2, y: cy - h / 2, w, h };
    applyVB();
  }
  // Opens a region from anywhere (search, the "Start with" chips), switching continent if needed.
  async function goTo(id, key) {
    const m = key ? MAPS[key] : cur.regions[id] ? cur :
      CONTINENTS.map(mapFor).find(x => regionsOf(x)[id]) || mapFor("na");
    if (m !== cur) await setContinent(m.continent);
    if (cur.continent !== m.continent || !cur.regions[id]) return; // it couldn't be loaded, or another was chosen meanwhile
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

