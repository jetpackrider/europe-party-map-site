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
    hitIdx = hits.length ? 0 : -1;
    drawHits();
  }
  function drawHits() {
    const open = !!search.value.trim();
    searchList.hidden = !open;
    search.setAttribute("aria-expanded", String(open));
    searchList.innerHTML = hits.length ? hits.map(({ r }, i) => {
      const sub = [r.group !== r.id ? groupName(r.group) : "", r.map !== cur.key ? MAPS[r.map].title : ""].filter(Boolean).join(" · ");
      return `<li role="option" id="hit-${i}" data-i="${i}" aria-selected="${i === hitIdx}" class="${i === hitIdx ? "on" : ""}">${esc(r.name)}${sub ? ` <small>${esc(sub)}</small>` : ""}${isPicked(r.id) ? ` <span class="ok" aria-label="picked">✓</span>` : ""}</li>`;
    }).join("") : `<li class="none">No matches</li>`;
    if (hitIdx >= 0) search.setAttribute("aria-activedescendant", `hit-${hitIdx}`); else search.removeAttribute("aria-activedescendant");
  }
  function chooseHit(i) {
    const h = hits[i];
    if (!h) return;
    search.value = "";
    hits = [];
    drawHits();
    goTo(h.r.id, h.r.map);
  }
  search.addEventListener("focus", () => {
    loadIndex().then(() => { if (search.value) runSearch(); });
  });
  search.addEventListener("input", runSearch);
  search.addEventListener("keydown", e => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!hits.length) return;
      e.preventDefault();
      hitIdx = (hitIdx + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length;
      drawHits();
    } else if (e.key === "Enter") { e.preventDefault(); chooseHit(Math.max(0, hitIdx)); }
    else if (e.key === "Escape") { e.stopPropagation(); search.value = ""; runSearch(); }
  });
  search.addEventListener("blur", () => setTimeout(() => { searchList.hidden = true; search.setAttribute("aria-expanded", "false"); }, 150));
  searchList.addEventListener("mousedown", e => {
    const li = e.target.closest("[data-i]");
    if (li) { e.preventDefault(); chooseHit(+li.dataset.i); }
  });

  // ---------- Tooltip ----------
  const tip = document.getElementById("tip");
  const regionIdOf = el => el.id || el.dataset.for;
  function showTip(id, x, y) {
    const r = regionOf(id);
    const p = findParty(id, state.choices[id]);
    const sub = r && r.group !== id ? ` <small>${esc(groupName(r.group))}</small>` : "";
    tip.innerHTML = `${esc(r ? r.name : id)}${sub}${p ? ` · <strong>${esc(p.abbr || p.name)}</strong>` : ""}`;
    tip.style.left = x + "px";
    tip.style.top = y + "px";
    tip.hidden = false;
  }
  let tipTimer = 0;
  function onHover(e) {
    if (e.pointerType === "touch") return;
    const el = e.target.closest(".region, .micro");
    if (!el || dragging) { tip.hidden = true; return; }
    showTip(regionIdOf(el), e.clientX, e.clientY);
  }

