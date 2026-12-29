  // ---------- State ----------
  let state = { choices: {}, mode: "party", showLogos: true };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY));
    if (saved && saved.choices) state = Object.assign(state, saved);
  } catch (e) { /* storage unavailable */ }
  const persist = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) {} };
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
      const v = choices[id] || "", c = ownCode(id);
      return c && v.startsWith(c) ? "~" + v.slice(c.length) : v;
    }).join(",").replace(/,+$/, "");
  }
  function unpackPicks(text, choices) {
    text.split(",").forEach((v, i) => {
      const id = LINK_REGIONS[i];
      if (id && v) choices[id] = v[0] === "~" ? ownCode(id) + v.slice(1) : v;
    });
  }
  // deflate-raw + base64url ("1…"); "0…" is the plain list, for browsers without compression.
  const b64url = bytes => { let s = ""; bytes.forEach(b => { s += String.fromCharCode(b); }); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
  const pipeText = (data, stream) => new Response(new Blob([data]).stream().pipeThrough(stream));
  async function deflate(text) { return b64url(new Uint8Array(await pipeText(text, new CompressionStream("deflate-raw")).arrayBuffer())); }
  async function inflate(b64) {
    const bin = atob(b64.replace(/-/g, "+").replace(/_/g, "/"));
    return pipeText(Uint8Array.from(bin, c => c.charCodeAt(0)), new DecompressionStream("deflate-raw")).text();
  }
  async function hashFor() {
    const ids = Object.keys(state.choices);
    if (!ids.length) return "";
    const q = new URLSearchParams();
    if (state.continent === "na" || state.continent === "as") q.set("map", state.continent);
    if (state.regions === false) q.set("sub", "0"); // shown without regions
    const packed = packPicks(state.choices);
    if (packed) {
      let z = null;
      try { if (window.CompressionStream) z = "1" + await deflate(packed); } catch (e) {}
      const raw = "0" + packed, len = v => new URLSearchParams({ p: v }).toString().length;
      q.set("p", z && len(z) < len(raw) ? z : raw);
    }
    ids.filter(k => !LINK_INDEX.has(k)).sort().forEach(k => q.set(k, state.choices[k]));
    return "#" + q.toString();
  }
  let hashSeq = 0, currentHash = "";
  function syncHash() {
    const seq = ++hashSeq;
    hashFor().then(h => {
      if (seq !== hashSeq) return; // a newer change is on its way
      currentHash = h;
      if (h === location.hash || (!h && !location.hash)) return;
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
      return r;
    } finally { clearTimeout(t); }
  }
  // The short link for the current picks; the full link if the website can't be reached.
  async function shareLink(hash) {
    const full = `https://${SITE_URL}/${hash}`;
    try {
      const { id } = await (await api({ method: "POST", headers: { "Content-Type": "text/plain" }, body: hash.slice(1) })).json();
      return `https://${SITE_URL}/#s=${id}`;
    } catch (e) { return full; }
  }
  async function readHash(text) {
    const q = new URLSearchParams(text == null ? location.hash.slice(1) : text); // read now, before anything rewrites it
    const s = q.get("s");
    if (s && text == null) {
      try { return await readHash(await (await api({}, `?id=${encodeURIComponent(s)}`)).text()); }
      catch (e) { notice("That shared map couldn't be loaded. Check your connection, or ask for the link again."); return null; }
    }
    const choices = {}, p = q.get("p");
    if (p) {
      try { unpackPicks(p[0] === "1" ? await inflate(p.slice(1)) : p.slice(1), choices); } catch (e) { /* damaged link */ }
    }
    q.forEach((v, k) => { if (/^[A-Z]/.test(k) && v) choices[k] = v; });
    return Object.keys(choices).length ? { choices, map: CONTINENTS.includes(q.get("map")) ? q.get("map") : "eu", regions: q.get("sub") !== "0" } : null;
  }
  const sameChoices = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => a[k] === b[k]);
  // Read before anything saves (saving rewrites the address with your own picks).
  const shortLink = new URLSearchParams(location.hash.slice(1)).has("s"); // needs a download to read
  const sharedAtStart = readHash();
  // Opening someone's link: show their map (asking first if it would replace picks of your own).
  async function applyHash(h) {
    if (!h || (sameChoices(h.choices, state.choices) && h.regions === (state.regions !== false))) return false;
    const mine = Object.keys(state.choices).length;
    if (mine) {
      const n = Object.keys(h.choices).length;
      const ok = await ask(`This link has a map with ${n} pick${n === 1 ? "" : "s"}. Show it? It will replace your own ${mine} pick${mine === 1 ? "" : "s"}.`, "Show shared map", "Keep my map");
      if (!ok) { syncHash(); return false; }
    }
    state.choices = h.choices;
    state.continent = h.map;
    state.regions = h.regions;
    showRegionsBtn();
    return true;
  }

  let selected = null;

  // ---------- Helpers ----------
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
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
  function ask(msg, ok = "OK", cancel = "Cancel") {
    if (!dlg.showModal) return Promise.resolve(cancel === null ? (alert(msg), true) : confirm(msg));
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

