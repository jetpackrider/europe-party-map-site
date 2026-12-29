  // ---------- Logo placement on the map ----------
  // Finds a good spot inside the region's largest piece: the point farthest from its edges.
  function poleOf(d) {
    let ring = null, best = 0;
    ringsOf(d).forEach(r => {
      let a = 0;
      for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) a += (r[j] + r[i]) * (r[j + 1] - r[i + 1]);
      if (Math.abs(a) > best) { best = Math.abs(a); ring = r; }
    });
    if (!ring) return null;
    const k = Math.ceil(ring.length / 800); // simplify detailed coastlines for speed
    if (k > 1) ring = ring.filter((_, i) => (i >> 1) % k === 0);
    // Centre of mass of the shape: where the eye sees the country's middle.
    const n = ring.length;
    let cx = 0, cy = 0, A = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
      const x = ring[i], y = ring[i + 1], f = ring[j] * y - x * ring[j + 1];
      A += f; cx += (ring[j] + x) * f; cy += (ring[j + 1] + y) * f;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    cx /= 3 * A; cy /= 3 * A;
    // Best spot: roomy (r: distance to the coast/border) but pulled towards the centre of mass.
    let pt = { x: cx, y: cy, r: 0, s: -Infinity }, near = 0;
    // Scores a spot, keeping the best. Stops at the first edge too close to beat it (the score is then an
    // upper limit), and starts at the edge that stopped the previous spot: it often stops this one too.
    const look = (x, y) => {
      const pull = 0.45 * Math.hypot(x - cx, y - cy), need = Math.max(0, pt.s + pull), enough = need * need * (1 - 1e-9);
      let inside = false, min = Infinity, i = near;
      do {
        const j = i, bx = ring[i], by = ring[i + 1];
        i = (i + 2) % n;
        const ax = ring[i], ay = ring[i + 1], dx = bx - ax, dy = by - ay;
        if ((ay > y) !== (by > y) && x < dx * (y - ay) / dy + ax) inside = !inside;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
        const ex = ax + t * dx - x, ey = ay + t * dy - y;
        min = Math.min(min, ex * ex + ey * ey);
        if (min <= enough) { near = j; return Math.sqrt(min) - pull; }
      } while (i !== near);
      const r = Math.sqrt(min), s = (inside ? r : -r) - pull;
      if (inside && s > pt.s) pt = { x, y, r, s };
      return s;
    };
    look(cx, cy);
    let step = Math.max(x1 - x0, y1 - y0) / 32;
    for (let pass = 0; pass < 4; pass++) {
      // A step changes the score by at most 1.45 times its length, so a bad spot rules out the next few.
      for (let x = x0; x <= x1; x += step)
        for (let y = y0, from = y0; y <= y1; y += step) if (y >= from) from = y + (pt.s - look(x, y)) / 1.5;
      x0 = pt.x - step; x1 = pt.x + step; y0 = pt.y - step; y1 = pt.y + step;
      step /= 4;
    }
    return { x: pt.x, y: pt.y, r: Math.max(pt.r, 1) };
  }
  function anchorFor(id, m) {
    const anchors = m.anchors;
    if (id in anchors) return anchors[id];
    const els = m.shapes[id] || [], find = tag => els.find(el => el.tagName === tag);
    const micro = find("circle"), path = find("path");
    // R = radius of the circle the logo is fitted into (grows with the country's size).
    let a = null;
    // Hand-placed spots are in Europe's or Asia's coordinates, and still fit the whole-countries shapes.
    // ("euC:DE" = only on that map, like COUNTRY_LOGO_SCALE.)
    const LP = m.continent === "eu" ? LABEL_POS[m.key + ":" + id] || LABEL_POS[id]
      : m.continent === "as" && (window.LABEL_POS_AS || {})[id];
    if (LP) a = { x: LP.x, y: LP.y, R: (LP.size || 90) / 2 };
    else if (micro) a = { x: +micro.getAttribute("cx"), y: +micro.getAttribute("cy"), R: 20 };
    else if (path) {
      const p = poleOf(path.getAttribute("d"));
      // "as:MM" = only on that map (as = Asia regions, asC = Asia countries...); then the id, then its country.
      const CLS = window.COUNTRY_LOGO_SCALE || {};
      const cs = CLS[m.key + ":" + id] || CLS[id] || CLS[(m.regions[id] || {}).group] || 1;
      // (The scale applies after the minimum size, so tiny countries grow too.)
      if (p) a = { x: p.x, y: p.y, R: Math.max(22, p.r * 0.85 * (window.MAP_LOGO_SCALE || 1)) * cs };
    }
    return (anchors[id] = a);
  }

  // Draws the picked party's logo for a region on the map on screen.
  function renderMapLogo(id) {
    const m = cur, mapLogos = m.mapLogos;
    if (!m.shapes[id]) return;
    const p = state.showLogos && findParty(id, state.choices[id]), a = p && anchorFor(id, m);
    let g = mapLogos[id];
    if (g && (!a || g.party !== p)) { g.remove(); delete mapLogos[id]; g = null; }
    if (!a) return;
    if (!g) {
      g = mapLogos[id] = document.createElementNS(NS, "g");
      g.setAttribute("class", "map-logo");
      g.party = p;
    }
    m.logoLayer.appendChild(g); // the last one drawn is on top
    mapLogoFor(p).then(logo => {
      if (mapLogos[id] !== g) return;
      const tw = (window.LOGO_TWEAKS || {})[`${p._folder}/${p.id}`] || {};
      const R = a.R * ((p.map && p.map.scale) || tw.scale || 1);
      let html;
      if (logo) {
        // Largest box of the logo's shape that fits in the circle of radius R.
        const ar = logo.w / logo.h, bh = 2 * R / Math.sqrt(1 + ar * ar), bw = bh * ar;
        html = `<image href="${esc(logo.url)}" x="${a.x - bw / 2}" y="${a.y - bh / 2}" width="${bw}" height="${bh}" preserveAspectRatio="xMidYMid meet"/>`;
      } else {
        const t = shortLabel(p);
        // Long labels with a space go on two lines; the longest line fits the circle.
        const lines = t.length > 6 && t.includes(" ") ? t.split(/\s+/) : [t];
        const longest = Math.max(...lines.map(l => l.length));
        const fs = Math.min(R * (t.length <= 2 ? 1 : t.length <= 4 ? 0.62 : 0.4), (1.8 * R) / (0.62 * longest));
        const fill = state.mode === "ep" ? "#fff" : ink(p.color);
        const y0 = a.y - ((lines.length - 1) * fs * 1.05) / 2;
        html = `<text x="${a.x}" y="${y0}" font-size="${fs}" font-weight="800" font-family="system-ui, sans-serif" fill="${fill}" text-anchor="middle" dominant-baseline="central">${
          lines.map((l, i) => `<tspan x="${a.x}" dy="${i ? fs * 1.05 : 0}">${esc(l)}</tspan>`).join("")}</text>`;
      }
      if (g.html !== html) g.innerHTML = g.html = html; // an unchanged logo stays as it is
    });
  }

  // ---------- Painting ----------
  // Only the map on screen is kept up to date; setContinent repaints a map when it's shown.
  function paint(id) {
    const c = colorFor(id);
    (cur.shapes[id] || []).forEach(el => {
      el.style.fill = c || "";
      el.classList.toggle("picked", !!c);
    });
    renderMapLogo(id);
  }
  const paintAll = () => Object.keys(cur.shapes).forEach(paint);
  const isPicked = id => !!findParty(id, state.choices[id]);
  // The same for a region of any continent (search): without its party list, a pick counts as one.
  const hasPick = id => isPicked(id) || (!!state.choices[id] && !canTell(id));
  // Picks on the map that's on screen (the legend, Reset and the saved image count only these).
  const picksHere = () => Object.keys(state.choices).filter(id => cur.shapes[id] && isPicked(id));
  // Regions on the map on screen that have parties to pick from, in name order.
  const pickable = () => Object.values(cur.regions).filter(r => partiesFor(r.id).length)
    .sort((a, b) => a.name.localeCompare(b.name));

  // Outlines (class "sel" for the selected region, "focus" for keyboard focus), drawn on top.
  function outline(cls, id) {
    host.querySelectorAll(".overlay ." + cls).forEach(el => el.remove()); // on any map
    (id && cur.shapes[id] || []).forEach(el => {
      const o = document.createElementNS(NS, el.tagName);
      ["d", "cx", "cy", "r"].forEach(a => { if (el.hasAttribute(a)) o.setAttribute(a, el.getAttribute(a)); });
      o.setAttribute("class", cls);
      cur.overlay.appendChild(o);
    });
  }

  function renderLegend() {
    listPicks();
    const counts = {}, picks = picksHere();
    let none = 0;
    picks.forEach(id => {
      const eps = epsOf(findParty(id, state.choices[id]));
      if (eps.length) eps.forEach(k => { counts[k] = (counts[k] || 0) + 1; }); else none++;
    });
    const rows = Object.keys(EP).map(k =>
      `<li class="${counts[k] ? "" : "zero"}" title="${esc(EP[k].name)}"><span class="sw" style="background:${EP[k].color}"></span>${esc(EP[k].short)}<span class="n">${counts[k] || 0}</span></li>`
    ).join("") + `<li class="${none ? "" : "zero"}"><span class="sw" style="background:${NO_EP_COLOR}"></span>No group<span class="n">${none}</span></li>`;
    document.getElementById("legend").innerHTML =
      `<h3>Your picks by EP group · ${picks.length}</h3><ul>${rows}</ul>`;
  }

