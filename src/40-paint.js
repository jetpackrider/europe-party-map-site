  // ---------- Logo placement on the map ----------
  // Finds a good spot inside the region's largest piece: the point farthest from its edges.
  function ringArea(r) {
    let a = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
    return a / 2;
  }
  // Gives up (returns -1) as soon as the point is known to be no farther than `need` from an edge.
  function signedDist(x, y, ring, need = 0) {
    let inside = false, min = Infinity;
    const enough = need > 0 ? need * need * (1 - 1e-9) : -1;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[i], [bx, by] = ring[j];
      if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
      const dx = bx - ax, dy = by - ay;
      let t = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1);
      t = Math.max(0, Math.min(1, t));
      const ex = ax + t * dx - x, ey = ay + t * dy - y;
      min = Math.min(min, ex * ex + ey * ey);
      if (min <= enough) return -1;
    }
    return (inside ? 1 : -1) * Math.sqrt(min);
  }
  function poleOf(d) {
    const rings = d.split("M").map(s => {
      const pts = [];
      s.replace(/(-?\d*\.?\d+),(-?\d*\.?\d+)/g, (_, x, y) => { pts.push([+x, +y]); });
      return pts;
    }).filter(r => r.length > 2);
    let ring = null, best = 0;
    rings.forEach(r => { const a = Math.abs(ringArea(r)); if (a > best) { best = a; ring = r; } });
    if (!ring) return null;
    const k = Math.ceil(ring.length / 400); // simplify detailed coastlines for speed
    if (k > 1) ring = ring.filter((_, i) => i % k === 0);
    // Centre of mass of the shape: where the eye sees the country's middle.
    let cx = 0, cy = 0, A = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
      A += f; cx += (ring[j][0] + ring[i][0]) * f; cy += (ring[j][1] + ring[i][1]) * f;
    }
    cx /= 3 * A; cy /= 3 * A;
    // Best spot: roomy (far from the coast/border) but pulled towards the centre of mass.
    const score = (x, y, dd) => dd - 0.45 * Math.hypot(x - cx, y - cy);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    ring.forEach(([x, y]) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); });
    let pt = { x: cx, y: cy, d: signedDist(cx, cy, ring) };
    pt.s = pt.d > 0 ? score(cx, cy, pt.d) : -Infinity;
    let step = Math.max(x1 - x0, y1 - y0) / 32;
    for (let pass = 0; pass < 4; pass++) {
      for (let x = x0; x <= x1; x += step)
        for (let y = y0; y <= y1; y += step) {
          const dd = signedDist(x, y, ring, pt.s + 0.45 * Math.hypot(x - cx, y - cy)); // must beat the best so far
          if (dd <= 0) continue;
          const s = score(x, y, dd);
          if (s > pt.s) pt = { x, y, d: dd, s };
        }
      x0 = pt.x - step; x1 = pt.x + step; y0 = pt.y - step; y1 = pt.y + step;
      step /= 4;
    }
    return { x: pt.x, y: pt.y, r: Math.max(pt.d, 1) };
  }
  function anchorFor(id, m) {
    const anchors = m.anchors;
    if (id in anchors) return anchors[id];
    const els = m.shapes[id] || [];
    const micro = els.find(el => el.tagName === "circle");
    const path = els.find(el => el.tagName === "path");
    // R = radius of the circle the logo is fitted into (grows with the country's size).
    const scale = window.MAP_LOGO_SCALE || 1;
    let a = null;
    // (Hand-placed spots are in Europe's coordinates, and still fit the whole-countries shapes.)
    const LPA = window.LABEL_POS_AS || {};
    // ("euC:DE" = only on that map, like COUNTRY_LOGO_SCALE.)
    const LP = LABEL_POS[m.key + ":" + id] || LABEL_POS[id];
    if (LP && m.continent === "eu") a = { x: LP.x, y: LP.y, R: (LP.size || 90) / 2 };
    // Asia's hand-placed spots are in the Asia map's coordinates.
    else if (LPA[id] && m.continent === "as") a = { x: LPA[id].x, y: LPA[id].y, R: (LPA[id].size || 90) / 2 };
    else if (micro) a = { x: +micro.getAttribute("cx"), y: +micro.getAttribute("cy"), R: 20 };
    else if (path) {
      const p = poleOf(path.getAttribute("d"));
      // "as:MM" = only on that map (as = Asia regions, asC = Asia countries...); then the id, then its country.
      const CLS = window.COUNTRY_LOGO_SCALE || {};
      const cs = CLS[m.key + ":" + id] || CLS[id] || CLS[(m.regions[id] || {}).group] || 1;
      // (The scale applies after the minimum size, so tiny countries grow too.)
      if (p) a = { x: p.x, y: p.y, R: Math.max(22, p.r * 0.85 * scale) * cs };
    }
    return (anchors[id] = a);
  }

  // Draws the picked party's logo for a region on the map on screen.
  function renderMapLogo(id) {
    const m = cur, mapLogos = m.mapLogos;
    if (!m.shapes[id]) return;
    if (mapLogos[id]) { mapLogos[id].remove(); delete mapLogos[id]; }
    const p = state.showLogos && findParty(id, state.choices[id]);
    if (!p) return;
    const a = anchorFor(id, m);
    if (!a) return;
    const g = document.createElementNS(NS, "g");
    g.setAttribute("class", "map-logo");
    mapLogos[id] = g;
    m.logoLayer.appendChild(g);
    mapLogoFor(p).then(logo => {
      if (mapLogos[id] !== g) return;
      const tw = (window.LOGO_TWEAKS || {})[`${p._folder}/${p.id}`] || {};
      const R = a.R * ((p.map && p.map.scale) || tw.scale || 1);
      if (logo) {
        // Largest box of the logo's shape that fits in the circle of radius R.
        const ar = logo.w / logo.h, k = 2 * R / Math.sqrt(1 + ar * ar);
        const bw = k * ar, bh = k;
        g.innerHTML = `<image href="${esc(logo.url)}" x="${a.x - bw / 2}" y="${a.y - bh / 2}" width="${bw}" height="${bh}" preserveAspectRatio="xMidYMid meet"/>`;
      } else {
        const t = shortLabel(p);
        // Long labels with a space go on two lines; the longest line fits the circle.
        const lines = t.length > 6 && t.includes(" ") ? t.split(/\s+/) : [t];
        const longest = Math.max(...lines.map(l => l.length));
        const fs = Math.min(R * (t.length <= 2 ? 1 : t.length <= 4 ? 0.62 : 0.4), (1.8 * R) / (0.62 * longest));
        const fill = state.mode === "ep" ? "#fff" : ink(p.color);
        const y0 = a.y - ((lines.length - 1) * fs * 1.05) / 2;
        g.innerHTML = `<text x="${a.x}" y="${y0}" font-size="${fs}" font-weight="800" font-family="system-ui, sans-serif" fill="${fill}" text-anchor="middle" dominant-baseline="central">${
          lines.map((l, i) => `<tspan x="${a.x}" dy="${i ? fs * 1.05 : 0}">${esc(l)}</tspan>`).join("")}</text>`;
      }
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
  // Picks on the map that's on screen (the legend and saved image count only these).
  const picksHere = () => Object.keys(state.choices).filter(id => cur.shapes[id]);
  // Regions on the map on screen that have parties to pick from, in name order.
  const pickable = () => Object.values(cur.regions).filter(r => partiesFor(r.id).length)
    .sort((a, b) => a.name.localeCompare(b.name));
  const isPicked = id => !!findParty(id, state.choices[id]);

  // Outlines (class "sel" for the selected region, "focus" for keyboard focus), drawn on top.
  function outline(cls, id) {
    Object.values(MAPS).forEach(m => {
      if (!mounted(m)) return;
      m.overlay.querySelectorAll("." + cls).forEach(el => el.remove());
      if (!id || m !== cur) return;
      (m.shapes[id] || []).forEach(el => {
        const o = document.createElementNS(NS, el.tagName);
        ["d", "cx", "cy", "r"].forEach(a => { if (el.hasAttribute(a)) o.setAttribute(a, el.getAttribute(a)); });
        o.setAttribute("class", cls);
        m.overlay.appendChild(o);
      });
    });
  }

  function renderLegend() {
    const counts = {};
    let none = 0, total = 0;
    picksHere().forEach(id => {
      const p = findParty(id, state.choices[id]);
      if (!p) return;
      total++;
      if (epsOf(p).length) epsOf(p).forEach(k => { counts[k] = (counts[k] || 0) + 1; }); else none++;
    });
    const rows = Object.keys(EP).map(k =>
      `<li class="${counts[k] ? "" : "zero"}" title="${esc(EP[k].name)}"><span class="sw" style="background:${EP[k].color}"></span>${esc(EP[k].short)}<span class="n">${counts[k] || 0}</span></li>`
    ).join("") + `<li class="${none ? "" : "zero"}"><span class="sw" style="background:${NO_EP_COLOR}"></span>No group<span class="n">${none}</span></li>`;
    document.getElementById("legend").innerHTML =
      `<h3>Your picks by EP group · ${total}</h3><ul>${rows}</ul>`;
  }

