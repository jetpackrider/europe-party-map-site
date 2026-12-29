  // ---------- Search ----------
  const search = document.getElementById("search");
  const searchList = document.getElementById("search-list");
  let hits = [], hitIdx = -1;
  function runSearch() {
    const q = fold(search.value.trim());
    hits = [];
    if (q) {
      const seen = new Set();
      [cur, ...CONTINENTS.map(mapFor)].forEach(m => {
        Object.values(regionsOf(m)).forEach(r => {
          if (seen.has(r.id)) return;
          const name = fold(r.name), grp = r.group !== r.id ? fold(groupName(r.group)) : "";
          const rank = name.startsWith(q) ? 0 : name.includes(q) ? 1 : grp.startsWith(q) ? 2 : -1;
          if (rank < 0) return;
          seen.add(r.id);
          hits.push({ r, rank });
        });
      });
      // Whole countries before their regions, then by name.
      const sub = r => (r.group && r.group !== r.id ? 1 : 0);
      hits.sort((a, b) => a.rank - b.rank || sub(a.r) - sub(b.r) || a.r.name.localeCompare(b.r.name));
      hits = hits.slice(0, 8);
    }
    drawHits();
  }
  function drawHits() {
    // (The region index can arrive after you've left the box: then the list stays closed.)
    const open = !!search.value.trim() && document.activeElement === search;
    showHits(open);
    searchList.innerHTML = hits.length ? hits.map(({ r }, i) => {
      const sub = [r.group !== r.id ? groupName(r.group) : "", r.map !== cur.key ? MAPS[r.map].title : ""].filter(Boolean).join(" · ");
      return `<li role="option" id="hit-${i}" data-i="${i}">${esc(r.name)}${sub ? ` <small>${esc(sub)}</small>` : ""}${isPicked(r.id) ? ` <span class="ok" aria-label="picked">✓</span>` : ""}</li>`;
    }).join("") : `<li class="none" role="option" aria-disabled="true">No matches</li>`;
    aimAt(hits.length ? 0 : -1);
  }
  function showHits(open) {
    searchList.hidden = !open;
    search.setAttribute("aria-expanded", open);
  }
  // Highlights a result: the one Enter opens.
  function aimAt(i) {
    hitIdx = i;
    hits.forEach((_, j) => {
      const li = searchList.children[j];
      li.className = j === i ? "on" : "";
      li.setAttribute("aria-selected", j === i);
    });
    if (i >= 0) search.setAttribute("aria-activedescendant", `hit-${i}`); else search.removeAttribute("aria-activedescendant");
  }
  function chooseHit(i) {
    const h = hits[i];
    if (!h) return;
    search.value = "";
    hits = [];
    drawHits();
    if (TOUCH) search.blur(); // puts the on-screen keyboard away: it would cover the parties
    goTo(h.r.id, h.r.map);
  }
  search.addEventListener("focus", () => {
    loadIndex().then(() => { if (search.value) runSearch(); });
  });
  search.addEventListener("input", runSearch);
  search.addEventListener("keydown", e => {
    if (e.isComposing) return; // the keys belong to an input method (Japanese, Chinese...)
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && hits.length) { e.preventDefault(); aimAt((hitIdx + step + hits.length) % hits.length); }
    else if (e.key === "Enter") { e.preventDefault(); chooseHit(hitIdx); }
    // In an empty box, Escape closes the country as it does everywhere else.
    else if (e.key === "Escape" && search.value) { e.stopPropagation(); search.value = ""; runSearch(); }
  });
  search.addEventListener("blur", () => showHits(false));
  // Pressing the mouse opens a result (and keeps the focus in the box); screen readers only send a click.
  ["mousedown", "click"].forEach(type => searchList.addEventListener(type, e => {
    e.preventDefault();
    const li = e.target.closest("[data-i]");
    if (li && !e.button) chooseHit(+li.dataset.i);
  }));

  // ---------- Tooltip ----------
  const tip = document.getElementById("tip");
  const regionIdOf = el => el.id || el.dataset.for;
  let tipHTML = "", tipW = 0, tipH = 0;
  function showTip(id, x, y) {
    const r = regionOf(id);
    const p = findParty(id, state.choices[id]);
    const sub = r && r.group !== id ? ` <small>${esc(groupName(r.group))}</small>` : "";
    const html = `${esc(r ? r.name : id)}${sub}${p ? ` · <strong>${esc(p.abbr || p.name)}</strong>` : ""}`;
    tip.hidden = false;
    // Within a region the label only moves: nothing to lay out.
    if (html !== tipHTML) {
      tip.innerHTML = tipHTML = html;
      tipW = tip.offsetWidth; tipH = tip.offsetHeight;
    }
    // Just below and right of the pointer, but inside the window.
    const at = (v, size, max) => Math.max(8, Math.min(v + 12, max - size - 8));
    tip.style.transform = `translate(${at(x, tipW, innerWidth)}px,${at(y, tipH, innerHeight)}px)`;
  }
  let tipTimer = 0;
  function onHover(e) {
    if (e.pointerType === "touch") return;
    const el = !dragging && e.target.closest(".region, .micro");
    if (el) showTip(regionIdOf(el), e.clientX, e.clientY); else tip.hidden = true;
  }

