(function () {
  "use strict";

  const DATA = window.PARTIES || {};
  const EP = window.EP_GROUPS || {};
  // logo-data.js loads after this file (so the map can draw first); read it when needed.
  const logoData = () => window.LOGO_DATA || {};
  const LABEL_POS = window.LABEL_POS || {};
  const NAMES = Object.assign({
    GB: "United Kingdom", BE: "Belgium", US: "United States", "US-T": "United States", CA: "Canada",
    FR: "France", NL: "Netherlands", DK: "Denmark", KN: "Saint Kitts and Nevis", TT: "Trinidad and Tobago", FED: "Federal level"
  }, window.COUNTRY_NAMES || {});
  const NO_EP_COLOR = "#9aa0a6";
  const SITE_URL = "europepartymap.app";
  const STORE_KEY = "europe-party-map:v1";
  const NS = "http://www.w3.org/2000/svg";
  // Opened from disk (the project folder or the Desktop copy) rather than the website.
  const LOCAL = location.protocol === "file:";
  const TOUCH = window.matchMedia && matchMedia("(pointer: coarse)").matches;

  // ---------- Maps ----------
  // Two continents, each its own SVG. A region id that appears in both (Greenland, "GL")
  // is the same region: one pick colours it on both maps.
  // Each continent also has a whole-countries map (Regions: off), where a country lists its own
  // parties and all of its regions'. Every drawing but Europe's detailed one is only downloaded
  // when it's first needed (the file named in its <meta>, else `file`).
  const EU_HOME = { x: 650, y: 300, w: 4550, h: 3900 }; // mainland Europe + Iceland
  // Save image adds this area, enlarged, beside the map: the islands are too small to read otherwise.
  const NA_INSET = { title: "Eastern Caribbean", x: 7480, y: 6880, w: 2490, h: 2180 };
  const MAPS = {
    eu: { key: "eu", continent: "eu", title: "Europe", src: window.MAP_SVG, home: Object.assign({}, EU_HOME) },
    na: { key: "na", continent: "na", title: "North America", src: window.MAP_SVG_NA,
      meta: "na-map", file: "na-map-svg.js", global: "MAP_SVG_NA", inset: NA_INSET,
      // No region falls back to its group's parties here: "US" and "CA" hold the federal parties
      // (not every state's), and Bermuda, Aruba... shouldn't get their European country's parties.
      inherit: new Set() },
    euC: { key: "euC", continent: "eu", countries: true, title: "Europe", home: Object.assign({}, EU_HOME),
      meta: "eu-countries-map", file: "map-svg-countries.js", global: "MAP_SVG_COUNTRIES" },
    naC: { key: "naC", continent: "na", countries: true, title: "North America", inset: NA_INSET,
      meta: "na-countries-map", file: "na-map-svg-countries.js", global: "MAP_SVG_NA_COUNTRIES" },
    // Asia: regions without their own entry fall back to their country's parties (Kerala -> India).
    as: { key: "as", continent: "as", title: "Asia", meta: "asia-map", file: "asia-map-svg.js", global: "MAP_SVG_ASIA" },
    asC: { key: "asC", continent: "as", countries: true, title: "Asia",
      meta: "asia-countries-map", file: "asia-map-svg-countries.js", global: "MAP_SVG_ASIA_COUNTRIES" }
  };
  const CONTINENTS = ["eu", "na", "as"];
  const host = document.getElementById("map");
  const partyCache = new Map(); // "<map>|<region>" -> { list, byId }; emptied when a map is added

  function mountMap(m) {
    partyCache.clear();
    const tmp = document.createElement("div");
    tmp.innerHTML = m.src || "<svg></svg>";
    const svg = m.svg = tmp.querySelector("svg");
    host.appendChild(svg);
    // The whole map (used for Save image): Europe uses its drawing area; North America is
    // fitted to its shapes, so every country is inside the frame.
    const [x, y, w, h] = (svg.getAttribute("viewBox") || "0 0 1000 1000").split(/[\s,]+/).map(Number);
    m.full = { x, y, w, h };
    svg.removeAttribute("width");
    svg.removeAttribute("height");
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    svg.querySelectorAll("title").forEach(t => t.remove()); // we use our own tooltip

    m.regions = {}; // id -> { id, name, group, map }
    m.shapes = {};  // id -> [svg elements]
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    svg.querySelectorAll("path.region").forEach(p => {
      if (!m.regions[p.id]) {
        // The first shape of each region can be reached with Tab (Enter picks it).
        p.setAttribute("tabindex", "0");
        p.setAttribute("role", "button");
        const g = p.dataset.group;
        p.setAttribute("aria-label", p.dataset.name + (g && g !== p.id && NAMES[g] ? `, ${NAMES[g]}` : ""));
      }
      // members: on a whole-countries map, the detailed map's regions this country covers.
      m.regions[p.id] = { id: p.id, name: p.dataset.name, group: p.dataset.group, map: m.key,
        members: p.dataset.members ? p.dataset.members.split(" ") : null };
      (m.shapes[p.id] = m.shapes[p.id] || []).push(p);
      if (m.continent !== "eu") p.getAttribute("d").replace(/(-?\d*\.?\d+),(-?\d*\.?\d+)/g, (_, a, b) => {
        x0 = Math.min(x0, +a); x1 = Math.max(x1, +a); y0 = Math.min(y0, +b); y1 = Math.max(y1, +b);
      });
    });
    svg.querySelectorAll("circle.micro").forEach(c => {
      // Tab reaches a small place at its dot (the visible part), not at its tiny outline.
      const id = c.dataset.for;
      if (!svg.querySelector(`circle.micro[data-for="${id}"][tabindex]`)) {
        (m.shapes[id] || []).forEach(p => p.removeAttribute("tabindex"));
        c.setAttribute("tabindex", "0");
        c.setAttribute("role", "button");
        const t = c.querySelector("title"), name = NAMES[id] || (t && t.textContent) || id;
        c.setAttribute("aria-label", name);
      }
      (m.shapes[c.dataset.for] = m.shapes[c.dataset.for] || []).push(c);
    });
    if (m.continent !== "eu" && x1 > x0) {
      const pad = Math.max(x1 - x0, y1 - y0) * 0.02;
      m.full = { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
    }
    if (!m.home) m.home = Object.assign({}, m.full);
    m.vb = Object.assign({}, m.home);

    // Outlines of the selected / keyboard-focused region, drawn above every shape.
    m.overlay = document.createElementNS(NS, "g");
    m.overlay.setAttribute("class", "overlay");
    m.overlay.setAttribute("pointer-events", "none");
    svg.appendChild(m.overlay);
    m.logoLayer = document.createElementNS(NS, "g");
    m.logoLayer.setAttribute("pointer-events", "none");
    svg.appendChild(m.logoLayer);
    m.anchors = {};
    m.mapLogos = {};
    wireMap(m);
  }
  const mounted = m => !!m.svg;
  mountMap(MAPS.eu);
  if (MAPS.na.src) mountMap(MAPS.na);
  let cur = MAPS.eu; // the map on screen
  // A map's regions, from its drawing or (before that is downloaded) from regions.js.
  const regionsOf = m => m.regions || m.index || {};
  const regionOf = id => (cur.regions && cur.regions[id]) ||
    ["eu", "na", "as", "euC", "naC", "asC"].map(k => regionsOf(MAPS[k])[id]).find(Boolean) || null;
  // The map a continent is shown with: detailed, or whole countries when Regions is off.
  const mapFor = continent => MAPS[state.regions === false ? continent + "C" : continent];

  const loading = {};
  function loadMap(m) {
    if (mounted(m)) return Promise.resolve(true);
    return loading[m.key] = loading[m.key] || loadScript(m.meta, m.file).then(() => {
      m.src = window[m.global];
      if (!m.src) { delete loading[m.key]; return false; }
      mountMap(m);
      m.svg.style.display = "none"; // setContinent colours and shows it
      return true;
    });
  }
  // Resolves whether or not the file arrives; callers check for what it defines.
  function loadScript(metaName, file) {
    return new Promise(res => {
      const meta = document.querySelector(`meta[name="${metaName}"]`);
      const s = document.createElement("script");
      s.src = (meta && meta.dataset.src) || file;
      s.onload = res;
      s.onerror = () => { s.remove(); res(); };
      document.head.appendChild(s);
    });
  }
  // Search covers every continent. regions.js lists all their region names in a few KB, so the
  // drawings themselves (100+ KB each) are only downloaded when one is opened.
  let indexLoading = null;
  function loadIndex() {
    return indexLoading = indexLoading || loadScript("region-index", "regions.js").then(() => {
      const all = window.REGION_INDEX;
      if (!all) { indexLoading = null; return Promise.all(CONTINENTS.map(c => loadMap(mapFor(c)))); }
      Object.keys(all).forEach(key => {
        const m = MAPS[key];
        if (!m) return;
        m.index = {};
        all[key].forEach(([id, name, group, members]) => {
          m.index[id] = { id, name, group: group || id, map: key, members: members ? members.split(" ") : null };
        });
      });
      partyCache.clear();
    });
  }

  const groupName = g => NAMES[g] || (regionOf(g) && regionOf(g).name) || g;

