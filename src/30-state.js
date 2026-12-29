  // ---------- State ----------
  // Storage and links can hold anything: only picks of parties that (still) exist are kept.
  // For a region whose party list isn't downloaded yet there is no telling, so its pick is kept (and saved,
  // and shared) as it is, as long as it looks like one. setContinent looks again once the list is there.
  const canTell = id => covered.has(id) || covered.has(countryOf(id)) || CONTINENTS.every(hasParties);
  const looksReal = (id, pid) => /^[A-Z][A-Z0-9-]{0,9}$/.test(id) && /^[\w\u00C0-\u024F-]{1,40}$/.test(pid); // (as in api/share.js)
  function realPicks(from) {
    const picks = {};
    Object.keys(from).forEach(id => {
      const pid = from[id];
      if (/^[A-Z]/.test(id) && typeof pid === "string" && (partyIds.has(pid) || (!canTell(id) && looksReal(id, pid)))) picks[id] = pid;
    });
    return picks;
  }
  function loadState() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(STORE_KEY)); } catch (e) { /* storage unavailable */ }
    if (!saved || !saved.choices) saved = { choices: {} };
    return Object.assign({}, saved, {
      choices: realPicks(saved.choices),
      mode: saved.mode === "ep" ? "ep" : "party",
      showLogos: saved.showLogos !== false,
      continent: CONTINENTS.includes(saved.continent) ? saved.continent : "eu",
      regions: saved.regions !== false,
      panelHidden: saved.panelHidden === true
    });
  }
  const state = loadState();
  let stored = JSON.stringify(state); // nothing is written until something changes
  function persist() {
    const now = JSON.stringify(state);
    if (now === stored) return;
    try { localStorage.setItem(STORE_KEY, now); stored = now; } catch (e) {}
  }
  // Leaves out picks that turn out not to exist. That isn't you changing your map (see mapAtOpen).
  function dropStale() {
    const untouched = mapAtOpen === linkState();
    state.choices = realPicks(state.choices);
    if (untouched) mapAtOpen = linkState();
  }
  const save = () => { persist(); syncHash(); }; // for changes that are part of the link

  // ---------- Shareable links ----------
  // The address always holds the current picks, so it can be shared as is: #p=<picks>, plus map=na.
  // <picks> lists the party picked in each region of LINK_REGIONS, in that order, comma-separated
  // ("~" stands for the region's own code at the start of an id: US-AK "akdem" -> "~dem"),
  // then compressed. Picks in a region missing from the list are added as REGION=party.
  // Older links (#FR=lr&DE=cdu...) still open.
  // NEVER reorder or remove entries: that would change old links. New regions go at the end.
  const LINK_REGIONS = ("AD AG AI AL AM AT AW AX AZ AZ-NK BA BA-SRP BB BE-BRU BE-DG BE-VLG BE-WAL BG BL BM BQ-BO BQ-SA BQ-SE BS BY BZ " +
    "CA CA-AB CA-BC CA-MB CA-NB CA-NL CA-NS CA-NT CA-NU CA-ON CA-PE CA-QC CA-SK CA-YT CH CR CU CW CY CY-N CZ DE DE-BY DK DM DO EE " +
    "ES ES-CN ES-CT ES-GA ES-NC ES-PV FI FO FR GB-ENG GB-NIR GB-SCT GB-WLS GD GE GE-AB GE-SO GG GI GL GP GR GT HN HR HT HU IE IM IS IT " +
    "JE JM KN KN-N KY KZ LC LI LT LU LV MC MD MD-TR ME MF MK MQ MS MT MX NI NL NO PA PL PM PR PT RO RS RU SE SI SK SM SV SX TC TR TT " +
    "TT-TOB UA US US-AK US-AL US-AR US-AZ US-CA US-CO US-CT US-DC US-DE US-FL US-GA US-HI US-IA US-ID US-IL US-IN US-KS US-KY US-LA " +
    "US-MA US-MD US-ME US-MI US-MN US-MO US-MS US-MT US-NC US-ND US-NE US-NH US-NJ US-NM US-NV US-NY US-OH US-OK US-OR US-PA US-RI " +
    "US-SC US-SD US-TN US-TX US-UT US-VA US-VT US-WA US-WI US-WV US-WY VA VC VG VI XK " +
    "ES-AN FR-20R IT-23 IT-BZ IT-TN BE GB BQ").split(" ");
  const LINK_INDEX = new Set(LINK_REGIONS);
  const ownCode = id => (id.includes("-") ? id.split("-").pop().toLowerCase() : null);
  function packPicks(choices) {
    return LINK_REGIONS.map(id => {
      const v = choices[id], c = v && ownCode(id);
      return c && v.startsWith(c) ? "~" + v.slice(c.length) : v || "";
    }).join(",").replace(/,+$/, "");
  }
  function unpackPicks(text, choices) {
    text.split(",", LINK_REGIONS.length).forEach((v, i) => {
      const id = LINK_REGIONS[i];
      if (v) choices[id] = v[0] === "~" ? ownCode(id) + v.slice(1) : v;
    });
  }
  // deflate-raw + base64url ("1…"); "0…" is the plain list, for browsers without compression.
  const pipe = (data, stream) => new Blob([data]).stream().pipeThrough(stream);
  async function deflate(text) {
    const bytes = new Uint8Array(await new Response(pipe(text, new CompressionStream("deflate-raw"))).arrayBuffer());
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  const LINK_MAX = 20000; // a pick in every region is about 5,000; a few KB can unpack to many MB
  async function inflate(b64) {
    const bytes = Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
    const parts = pipe(bytes, new DecompressionStream("deflate-raw")).pipeThrough(new TextDecoderStream()).getReader();
    for (let text = ""; ;) {
      const { done, value } = await parts.read();
      if (done) return text;
      text += value;
      if (text.length > LINK_MAX) { parts.cancel(); throw new Error("too long"); }
    }
  }
  async function zip(packed) {
    const raw = "0" + packed;
    try {
      const z = "1" + await deflate(packed);
      if (z.length + 2 < new URLSearchParams({ p: raw }).toString().length) return z;
    } catch (e) { /* no compression in this browser */ }
    return raw;
  }
  let zipped = { of: "", p: "" }; // the last list compressed, and what came out
  async function hashFor() {
    const choices = state.choices, ids = Object.keys(choices);
    if (!ids.length) return "";
    const q = new URLSearchParams(), packed = packPicks(choices);
    if (state.continent !== "eu") q.set("map", state.continent);
    if (state.regions === false) q.set("sub", "0"); // shown without regions
    if (packed) q.set("p", ""); // its place; filled in below
    ids.filter(k => !LINK_INDEX.has(k)).sort().forEach(k => q.set(k, choices[k]));
    if (packed) {
      if (zipped.of !== packed) zipped = { of: packed, p: zip(packed) };
      q.set("p", await zipped.p);
    }
    return "#" + q;
  }
  let hashSeq = 0, currentHash = "";
  let mapAtOpen = ""; // your map when the link in the address was opened: see openLink
  const linkState = () => JSON.stringify([state.choices, state.continent, state.regions]);
  function syncHash() {
    if (mapAtOpen === linkState()) return;
    mapAtOpen = "";
    const seq = ++hashSeq;
    hashFor().then(h => {
      if (seq !== hashSeq) return; // a newer change is on its way
      currentHash = h;
      if (h === location.hash) return;
      try { history.replaceState(null, "", location.href.split("#")[0] + h); } catch (e) {}
    });
  }
  // Short links (#s=<id>) are saved on the website: /api/share keeps each shared map's picks.
  const SHARE_API = location.protocol === "https:" && location.hostname === SITE_URL ? "/api/share" : `https://${SITE_URL}/api/share`;
  async function api(opts, query = "") {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 6000);
    try {
      const r = await fetch(SHARE_API + query, Object.assign({ signal: ctl.signal }, opts));
      if (!r.ok) throw new Error(r.status);
      return await r.text(); // (the time limit covers this too)
    } finally { clearTimeout(t); }
  }
  // The short link for the current picks; the full link if the website can't be reached.
  // (Not made from currentHash: right after a pick, that is still the one before.)
  let shared = {}; // the last short link made
  async function shareLink() {
    const hash = await hashFor(), site = `https://${SITE_URL}/`;
    try {
      if (shared.hash !== hash) {
        const { id } = JSON.parse(await api({ method: "POST", headers: { "Content-Type": "text/plain" }, body: hash.slice(1) }));
        shared = { hash, link: `${site}#s=${id}` };
      }
      return shared.link;
    } catch (e) { return site + hash; }
  }
  function linkParams(text) {
    if (text.length > LINK_MAX) throw new Error("too long");
    return new URLSearchParams(text);
  }
  // The map in the address, or null (and a notice, if it looks like a link).
  async function readHash() {
    const seq = linkSeq, found = {};
    let q, s, p;
    try {
      q = linkParams(location.hash.slice(1)); // read now, before anything rewrites it
      s = q.get("s");
      if (s) q = linkParams(await api({}, `?id=${encodeURIComponent(s)}`));
      p = q.get("p");
      if (p && p[0] === "1") {
        const text = await inflate(p.slice(1));
        zipped = { of: text, p }; // if you keep this map, its link is ready
        unpackPicks(text, found);
      } else if (p) unpackPicks(p.slice(1), found);
    } catch (e) { s = s || "damaged"; }
    if (q) q.forEach((v, k) => { if (/^[A-Z]/.test(k) && v) found[k] = v; });
    if (Object.keys(found).length) {
      const map = CONTINENTS.includes(q.get("map")) ? q.get("map") : "eu", regions = q.get("sub") !== "0";
      // With the lists of the map it shows, a link whose parties are all gone is known to be of no use.
      if (!Object.keys(state.choices).length) loadMap(MAPS[regions ? map : map + "C"]); // shown next: no need to wait for the lists
      await loadData(map);
      const choices = realPicks(found);
      if (Object.keys(choices).length) return { choices, map, regions };
    }
    if (seq === linkSeq && (s || p || Object.keys(found).length)) notice("That shared map couldn't be loaded. Check your connection, or ask for the link again.");
    return null;
  }
  const sameChoices = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => a[k] === b[k]);
  // Opening someone's link: show their map (asking first if it would replace picks of your own).
  let asking = false;
  async function applyHash(h) {
    const seq = linkSeq;
    if (!h) return false;
    if (!sameChoices(h.choices, state.choices)) {
      await dlgTurn;
      if (seq !== linkSeq) return false;
      const mine = Object.keys(state.choices).length, n = Object.keys(h.choices).length;
      if (mine) {
        asking = true;
        const ok = await ask(`This link has a map with ${n} pick${n === 1 ? "" : "s"}. Show it? It will replace your own ${mine} pick${mine === 1 ? "" : "s"}.`, "Show shared map", "Keep my map");
        asking = false;
        if (!ok || seq !== linkSeq) return false;
      }
    } else if (h.map === state.continent && h.regions === state.regions) return false;
    state.choices = h.choices;
    state.continent = h.map;
    state.regions = h.regions;
    showRegionsBtn();
    return true;
  }
  // Runs at startup and when the address changes. Until the link is dealt with the address is left
  // alone, unless you change your map. Only the newest link counts, even if an older one is still
  // downloading or being asked about.
  let linkSeq = 0;
  async function openLink(start) {
    const seq = ++linkSeq, short = /[#&]s=/.test(location.hash);
    hashSeq++;
    mapAtOpen = linkState();
    if (asking) dlg.close();
    const link = readHash();
    // Your own map doesn't wait for a link that has to be downloaded or asked about.
    if (start && (short || Object.keys(state.choices).length)) { start = false; await setContinent(state.continent); }
    const h = await link, show = seq === linkSeq && await applyHash(h);
    // (A short link that couldn't be read stays in the address, so reloading tries it again.)
    if (seq === linkSeq && (h || !short)) mapAtOpen = "";
    if (show || start) await setContinent(state.continent);
    else syncHash();
  }

  let selected = null;

  // ---------- Helpers ----------
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ESC[c]);
  function ink(hex) {
    const h = (hex || "#888").replace("#", "");
    const f = h.length === 3 ? h.split("").map(c => c + c).join("") : h;
    const [r, g, b] = [0, 2, 4].map(i => parseInt(f.substr(i, 2), 16) / 255);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return lum > 0.6 ? "#111" : "#fff";
  }
  const shortLabel = p => p.abbr || p.name.split(/\s+/).map(w => w[0]).join("").slice(0, 3);
  const epsOf = p => (Array.isArray(p.ep) ? p.ep : p.ep ? [p.ep] : []).filter(k => EP[k]);
  function colorFor(id) {
    const p = findParty(id, state.choices[id]);
    if (!p) return null;
    if (state.mode === "ep") return epsOf(p).length ? EP[epsOf(p)[0]].color : NO_EP_COLOR;
    return p.color;
  }
  const fold = s => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

  // In-page replacements for confirm() and alert(). ask() resolves true for the main button.
  const dlg = document.getElementById("dialog");
  const dlgMsg = document.getElementById("dialog-msg");
  const dlgOk = document.getElementById("dialog-ok");
  const dlgCancel = document.getElementById("dialog-cancel");
  let dlgTurn = Promise.resolve(); // one dialog at a time: the next waits for its turn
  function ask(msg, ok = "OK", cancel = "Cancel") {
    const show = () => {
      if (!dlg.showModal) return cancel === null ? (alert(msg), true) : confirm(msg);
      return new Promise(res => {
        dlgMsg.textContent = msg;
        dlgOk.textContent = ok;
        dlgCancel.hidden = cancel === null;
        dlgCancel.textContent = cancel || "";
        dlg.returnValue = "";
        dlg.addEventListener("close", () => res(dlg.returnValue === "ok"), { once: true });
        dlg.showModal();
        dlgOk.focus();
      });
    };
    return dlgTurn = dlgTurn.then(show, show);
  }
  const notice = msg => ask(msg, "OK", null);
  const toastEl = document.getElementById("toast");
  let toastTimer = 0;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("on"), 2600);
  }

