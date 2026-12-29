  // ---------- Party lookup ----------
  // PARTIES[key] may be an array, or { parties, inherit, exclude }.
  // A region uses its own entry; if missing it falls back to its country (data-group).
  function entry(key) {
    const e = DATA[key];
    if (!e) return null;
    return Array.isArray(e) ? { parties: e } : e;
  }
  // Each party's default logo folder comes from the key it was first listed under: "ES-CT" -> "es".
  Object.keys(DATA).forEach(key => {
    const e = entry(key);
    const folder = key.split("-")[0].toLowerCase();
    (e ? e.parties : []).forEach(p => { if (!p._folder) p._folder = folder; });
  });

  function partyIndex(id) {
    const key = cur.key + "|" + id;
    let e = partyCache.get(key);
    if (!e) {
      const list = listParties(id);
      partyCache.set(key, e = { list, byId: new Map(list.map(p => [p.id, p])) });
    }
    return e;
  }
  const partiesFor = id => partyIndex(id).list;
  function listParties(id) {
    const r = regionOf(id);
    if (!r || !r.members) return regionParties(id);
    // A whole country (Regions: off): its own parties, then each region's, each party once.
    const list = [], seen = new Set();
    r.members.forEach(mid => regionParties(mid).forEach(p => {
      if (!seen.has(p.id)) { seen.add(p.id); list.push(p); }
    }));
    return list;
  }
  // A region of a detailed map (looked up there, the current continent's first).
  function regionParties(id) {
    const sub = k => regionsOf(MAPS[k])[id];
    const r = sub(cur.continent) || sub("eu") || sub("na") || sub("as") || null;
    const own = entry(id);
    const inherits = r && r.group !== id && (!MAPS[r.map].inherit || MAPS[r.map].inherit.has(r.group));
    const parent = inherits ? entry(r.group) : null;
    if (!own) return parent ? parent.parties : [];
    let list = own.parties.slice();
    if (own.inherit && parent) {
      const skip = new Set(own.exclude || []);
      parent.parties.forEach(p => {
        if (!skip.has(p.id) && !list.some(x => x.id === p.id)) list.push(p);
      });
    }
    return list;
  }
  const findParty = (id, pid) => (pid && partyIndex(id).byId.get(pid)) || null;

  // ---------- Logos ----------
  // logo-data.js holds two versions of each logo:
  //   side/<folder>/<id>  the original, for the sidebar
  //   map/<folder>/<id>   the map version (recoloured, cropped, smooth)
  // In the Desktop copy they are embedded; on the website each one is a link to its own file.
  // Opened from the project folder, a file dropped into logos/ but not yet built still shows in the sidebar.
  const EXTS = ["svg", "png", "jpg", "webp"];
  const logoCache = new Map();
  const loadImg = src => new Promise(res => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => res(null);
    i.src = src;
  });
  function cached(key, fn) {
    if (!logoCache.has(key)) logoCache.set(key, fn());
    return logoCache.get(key);
  }
  function sideLogo(folder, id) {
    const key = `side/${folder}/${id}`;
    return cached(key, async () => {
      if (logoData()[key]) return logoData()[key];
      if (LOCAL) for (const x of EXTS) if (await loadImg(`logos/${folder}/${id}.${x}`)) return `logos/${folder}/${id}.${x}`;
      return null;
    });
  }
  // A logo drawn mostly in white (made to sit on the party colour) would vanish on the
  // sidebar's white square, so those squares get the party colour instead.
  // The build lists those logos (LOGO_LIGHT); otherwise each one is checked here.
  const lightSet = () => window.LOGO_LIGHT ? new Set(window.LOGO_LIGHT) : null;
  let LIGHT = lightSet();
  function isLightLogo(url) {
    return cached(`light/${url}`, async () => {
      const img = await loadImg(url);
      if (!img) return false;
      try {
        const c = document.createElement("canvas");
        c.width = c.height = 48;
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0, 48, 48);
        const d = g.getImageData(0, 0, 48, 48).data;
        let ink = 0, light = 0, clear = 0;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 128) { clear++; continue; }
          ink++;
          if (d[i] > 225 && d[i + 1] > 225 && d[i + 2] > 225) light++;
        }
        return clear > 48 * 48 * 0.05 && ink > 0 && light / ink > 0.6;
      } catch (e) { return false; }
    });
  }
  // "Title" links to English Wikipedia; "nl:Title" to another language's Wikipedia.
  function wikiURL(w) {
    const m = w.match(/^([a-z]{2,3}(?:-[a-z]+)?):(.+)$/);
    const lang = m ? m[1] : "en", title = m ? m[2] : w;
    return `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;
  }
  const epSlug = k => k.toLowerCase().replace(/&/g, "").replace(/[\/\s]+/g, "-");
  const partyLogo = p => sideLogo(p._folder, p.id);
  const epLogo = k => (EP[k] ? sideLogo("ep", epSlug(k)) : Promise.resolve(null));
  // Sidebar logos are only downloaded once their row is on screen or about to be. (The browser's own
  // loading="lazy" reaches 1250-2500 px ahead, which on a phone is most of a long list.)
  const shownLogos = new Set(); // already downloaded: drawn straight away
  const showLogo = img => { img.src = img.dataset.src; shownLogos.add(img.dataset.src); img.removeAttribute("data-src"); };
  const logoWatcher = window.IntersectionObserver ? new IntersectionObserver(entries => entries.forEach(e => {
    if (!e.isIntersecting) return;
    logoWatcher.unobserve(e.target);
    showLogo(e.target);
  }), { rootMargin: "200px 0px", scrollMargin: "200px 0px" }) : null;
  const imgTag = (url, alt) =>
    `<img ${shownLogos.has(url) || url.startsWith("data:") ? "src" : "data-src"}="${esc(url)}" alt="${esc(alt)}" decoding="async">`;
  function watchLogos(root) {
    if (logoWatcher) logoWatcher.disconnect(); // rows of the previous list
    root.querySelectorAll("img[data-src]").forEach(img => { if (logoWatcher) logoWatcher.observe(img); else showLogo(img); });
  }
  function mapLogoFor(p) {
    const key = `map/${p._folder}/${p.id}`;
    return cached(key, async () => {
      const url = logoData()[key];
      if (!url) return null;
      const img = await loadImg(url);
      return img ? { url, w: img.naturalWidth || 1, h: img.naturalHeight || 1 } : null;
    });
  }

