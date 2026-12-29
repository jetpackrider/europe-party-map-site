  // ---------- Party lookup ----------
  // PARTIES[key] may be an array, or { parties, inherit, exclude }.
  // A region uses its own entry; if missing it falls back to its country (data-group).
  function entry(key) {
    const e = DATA[key];
    if (!e) return null;
    return Array.isArray(e) ? { parties: e } : e;
  }
  // Each continent's lists are a file of their own, made from parties.js by tools/build-parties.mjs. PARTIES
  // holds those downloaded so far; Europe's come with the page.
  const hasParties = continent => !!(window.PARTIES_LOADED || {})[continent];
  const countryOf = id => id.split("-")[0];
  const partyIds = new Set(), covered = new Set(); // the parties in those lists, and whose they are (see realPicks)
  function noteParties() {
    Object.keys(DATA).forEach(key => {
      covered.add(key).add(countryOf(key));
      entry(key).parties.forEach(p => partyIds.add(p.id));
    });
    partyCache.clear();
  }
  noteParties();
  const partiesLoading = {};
  function loadParties(continent) {
    if (hasParties(continent)) return Promise.resolve(true);
    return partiesLoading[continent] = partiesLoading[continent] || loadScript(`parties-${continent}`, `parties-${continent}.js`).then(() => {
      delete partiesLoading[continent]; // (if it failed, the next call tries again)
      if (hasParties(continent)) noteParties();
      return hasParties(continent);
    });
  }
  // Downloads what a continent's maps need besides their drawing. Resolves to whether all of it is there.
  // (Europe's file also has what every map uses, such as the EP groups. It's nearly always there already.)
  function loadData(continent) {
    loadLogos(continent); // not waited for: a map without logos is better than none
    return Promise.all([loadParties("eu"), loadParties(continent)]).then(got => got.every(Boolean));
  }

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
    r.members.forEach(mid => regionParties(mid, r).forEach(p => {
      if (!seen.has(p.id)) { seen.add(p.id); list.push(p); }
    }));
    return list;
  }
  // A region of a detailed map (looked up there, the current continent's first; if that map isn't
  // downloaded yet, `country` is the whole country it's in).
  function regionParties(id, country) {
    const sub = k => regionsOf(MAPS[k])[id];
    const r = sub(cur.continent) || sub("eu") || sub("na") || sub("as") ||
      (country && { group: country.id, map: MAPS[country.map].continent });
    const own = entry(id);
    const inherits = r && r.group !== id && (!MAPS[r.map].inherit || MAPS[r.map].inherit.has(r.group));
    const parent = inherits ? entry(r.group) : null;
    if (!own) return parent ? parent.parties : [];
    if (!own.inherit || !parent) return own.parties;
    const skip = new Set(own.parties.map(p => p.id).concat(own.exclude || []));
    return own.parties.concat(parent.parties.filter(p => !skip.has(p.id)));
  }
  const findParty = (id, pid) => (pid && partyIndex(id).byId.get(pid)) || null;

  // ---------- Logos ----------
  // There are two versions of each logo (logoData() has their files, by these names):
  //   side/<folder>/<id>  the original, for the sidebar
  //   map/<folder>/<id>   the map version (recoloured, cropped, smooth)
  // In the Desktop copy they are embedded. The site delivers sidebar files in groups.
  // Opened from the project folder, a file dropped into logos/ but not yet built still shows in the sidebar.
  const EXTS = ["svg", "png", "jpg", "webp"];
  const logoCache = new Map();
  // Each continent has its own list of logo files, logos-eu.js and so on. Europe's is the last script
  // of the page itself (id="logo-data"); the others are downloaded when their continent is first opened.
  // Resolves whether or not the list arrives. Without it there are letters instead of logos, and
  // opening the continent again tries again.
  const logosLoading = {}; // continent -> promise, unless it failed
  let logoLists = 0;       // how many have arrived
  function loadLogos(continent) {
    const inPage = continent === "eu" && document.getElementById("logo-data"), name = "LOGOS_" + continent.toUpperCase();
    return logosLoading[continent] = logosLoading[continent] || (inPage && !inPage.onload
      ? new Promise(res => { inPage.onload = inPage.onerror = res; }) // still on its way
      : loadScript(continent + "-logos", inPage ? inPage.src : `logos-${continent}.js`)
    ).then(() => {
      if (!window[name]) { delete logosLoading[continent]; return; }
      addLogos(window[name]);
      logoLists++;
      if (selected && cur.continent === continent) renderSidebar(); // (the map's logos wait for the list)
    });
  }
  // Unpacks each list independently. tools/build-logo-list.mjs explains what's in it.
  const groups = new Map(); // sidebar file -> group name
  function addLogos({ ids, tags, names, slots, other }) {
    const files = window.LOGO_DATA = window.LOGO_DATA || {};
    const add = (key, file, light, group) => {
      files[key] = file;
      if (light) LIGHT.add(key);
      if (group) groups.set(file, group);
    };
    const folders = names.split(";");
    let at = 0;
    LIGHT = LIGHT || new Set();
    ids.split(";").forEach((part, i) => {
      const [folder, list] = part.split(":"), local = folders[i].split(" ");
      for (const [, id, sign] of (list || "").matchAll(/([^,!*?.]+)(.)/g)) {
        const tag = "img/" + tags.slice(at * 5, at * 5 + 5), group = local[slots.charCodeAt(at++) - 48];
        if (sign !== ".") add(`map/${folder}/${id}`, tag + ".webp");
        add(`side/${folder}/${id}`, tag + ("*?".includes(sign) ? "s.svg" : "s.webp"), "!?".includes(sign), group);
      }
    });
    other.forEach(x => add(...x));
  }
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
  const shownLogos = new Map(), pendingGroups = new Map();
  window.addLogoGroup = data => {
    for (const [file, url] of Object.entries(data)) shownLogos.set(file, url);
  };
  async function groupedLogo(file) {
    if (file.startsWith("data:")) return file;
    if (shownLogos.has(file)) return shownLogos.get(file);
    const name = groups.get(file);
    if (!name) return LOCAL ? file : null;
    if (!pendingGroups.has(name)) pendingGroups.set(name, new Promise(resolve => {
      const script = document.createElement("script");
      script.src = "img/g/" + name + ".js";
      script.onload = script.onerror = () => {
        script.remove();
        pendingGroups.delete(name); // a failed group can be tried again on the next visit
        resolve();
      };
      document.head.appendChild(script);
    }));
    await pendingGroups.get(name);
    return shownLogos.get(file);
  }
  function sideLogo(folder, id) {
    const key = `side/${folder}/${id}`, url = logoData()[key];
    if (url) return groupedLogo(url);
    if (!LOCAL) return Promise.resolve(null);
    return cached(key, async () => {
      for (const x of EXTS) if (await loadImg(`logos/${folder}/${id}.${x}`)) return `logos/${folder}/${id}.${x}`;
      return null;
    });
  }
  // A logo drawn mostly in white (made to sit on the party colour) would vanish on the
  // sidebar's white square, so those squares get the party colour instead.
  // The lists mark those logos; a loose file is checked here.
  let LIGHT = null; // the "side/..." names of those logos, once a list has arrived
  loadLogos("eu");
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
  async function showLogo(img) {
    const url = await groupedLogo(img.dataset.src);
    if (!img.isConnected) return;
    const span = img.parentElement;
    if (!url) {
      if (span.classList.contains("ep")) {
        span.classList.remove("has-img");
        span.textContent = img.alt;
      } else span.outerHTML = logoLetters(findParty(selected, span.closest(".party").dataset.pid));
      return;
    }
    img.src = url;
    img.removeAttribute("data-src");
    if (!LIGHT && span.classList.contains("logo")) checkLight(span, url);
  }
  function checkLight(span, url) {
    isLightLogo(url).then(yes => { if (yes) span.classList.add("on-colour"); });
  }
  const logoWatcher = window.IntersectionObserver ? new IntersectionObserver(entries => entries.forEach(e => {
    if (!e.isIntersecting) return;
    logoWatcher.unobserve(e.target);
    showLogo(e.target);
  }), { rootMargin: "200px 0px", scrollMargin: "200px 0px" }) : null;
  function imgTag(file, alt) {
    const url = shownLogos.get(file) || (file.startsWith("data:") && file);
    return `<img ${url ? "src" : "data-src"}="${esc(url || file)}" alt="${esc(alt)}" decoding="async">`;
  }
  function watchLogos(root) {
    if (logoWatcher) logoWatcher.disconnect(); // rows of the previous list
    root.querySelectorAll("img[data-src]").forEach(img => { if (logoWatcher) logoWatcher.observe(img); else showLogo(img); });
  }
  async function mapLogoFor(p) {
    const key = `map/${p._folder}/${p.id}`;
    // Shared picks (Greenland) can already have a file from another list. Never cache a wait
    // for one continent's list under a key used by another.
    if (!logoData()[key]) await logosLoading[cur.continent];
    const url = logoData()[key];
    if (!url) return null;
    return cached(key, async () => {
      const img = await loadImg(url);
      if (!img) logoCache.delete(key); // no connection just now: try again next time
      return img ? { url, w: img.naturalWidth || 1, h: img.naturalHeight || 1 } : null;
    });
  }

