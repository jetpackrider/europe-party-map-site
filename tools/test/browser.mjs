// Shared by the tests: serves a copy of the site, and drives headless Chrome over its debugging
// protocol. No dependencies. Nothing here can reach the internet: Chrome is started unable to look
// up any address but this computer's, and every https request is answered here (see `share`).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import zlib from "node:zlib";
import { logoLists } from "../build-logo-list.mjs";
import { logoGroups } from "../build-logo-groups.mjs";

export const sleep = ms => new Promise(r => setTimeout(r, ms));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml",
  ".webp": "image/webp", ".avif": "image/avif", ".png": "image/png", ".jpg": "image/jpeg", ".txt": "text/plain; charset=utf-8" };

// ---------- Chrome ----------
// CHROME_PATH wins; then the usual places; then whatever is on the PATH.
export function findChrome() {
  if (process.env.CHROME_PATH) {
    if (fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
    throw new Error(`CHROME_PATH points to nothing: ${process.env.CHROME_PATH}`);
  }
  const e = process.env, places = {
    win32: [e.PROGRAMFILES, e["PROGRAMFILES(X86)"], e.LOCALAPPDATA].filter(Boolean).flatMap(d =>
      ["Google\\Chrome\\Application\\chrome.exe", "Chromium\\Application\\chrome.exe", "Microsoft\\Edge\\Application\\msedge.exe"].map(p => path.join(d, p))),
    darwin: ["", os.homedir()].flatMap(d => ["Google Chrome", "Chromium", "Microsoft Edge"].map(n => `${d}/Applications/${n}.app/Contents/MacOS/${n}`))
  }[process.platform] || [];
  // Chrome itself anywhere before Chromium or Edge anywhere.
  const rank = p => (/google/i.test(p) ? 0 : /chromium/i.test(p) ? 1 : 2);
  const found = places.filter(p => fs.existsSync(p)).sort((a, b) => rank(a) - rank(b))[0];
  if (found) return found;
  for (const n of ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser", "chrome", "microsoft-edge"]) {
    const r = spawnSync(process.platform === "win32" ? "where" : "which", [n], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim().split(/\r?\n/)[0];
  }
  throw new Error("Chrome wasn't found. Install it, or set CHROME_PATH to the browser's program file.");
}

export async function launch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "epm-chrome-"));
  // Without the graphics card: it is also drawing the screen of whoever is using this computer.
  // Talked to through a pipe rather than a port, because then Chrome closes itself when this program is
  // gone, however it ended (a killed program can't close anything).
  const child = spawn(findChrome(), ["--headless=new", "--disable-gpu", "--remote-debugging-pipe", `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--disable-background-networking", "--disable-component-update", "--disable-extensions", "--disable-sync",
    // A test can have two tabs, and neither may be slowed down for being in the background.
    "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
    "--force-color-profile=srgb", ...(process.getuid && process.getuid() === 0 ? ["--no-sandbox"] : []), "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const [out, back] = [child.stdio[3], child.stdio[4]];
  let gone = null;
  child.on("error", e => { gone = e.message; });
  child.on("exit", c => { gone = gone || `Chrome closed (code ${c})`; });
  // Closed whatever happens: at the end, after an error, and on Ctrl+C.
  const kill = () => { try { child.kill(); } catch {} };
  const stopped = () => process.exit(130);
  process.on("exit", kill);
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, stopped);

  let n = 0;
  const waiting = new Map(), listeners = new Map(); // listeners: session -> function
  const heard = text => {
    const d = JSON.parse(text), w = d.id && waiting.get(d.id);
    if (w) { waiting.delete(d.id); clearTimeout(w.timer); if (d.error) w.no(new Error(`${w.method}: ${d.error.message}`)); else w.yes(d.result); }
    else if (d.sessionId && listeners.has(d.sessionId)) listeners.get(d.sessionId)(d.method, d.params);
  };
  // Each message ends with a zero byte; a long one comes in pieces.
  let pieces = [];
  back.on("data", b => {
    for (let i; (i = b.indexOf(0)) >= 0; b = b.subarray(i + 1)) { pieces.push(b.subarray(0, i)); const text = Buffer.concat(pieces).toString(); pieces = []; heard(text); }
    if (b.length) pieces.push(b);
  });
  const lost = () => { waiting.forEach(w => { clearTimeout(w.timer); w.no(new Error(gone && !/^Chrome closed/.test(gone) ? `Chrome didn't start: ${gone}` : "Chrome closed")); }); waiting.clear(); };
  child.on("exit", lost); child.on("error", lost); back.on("close", lost); back.on("error", lost); out.on("error", lost);
  const send = (method, params = {}, sessionId) => new Promise((yes, no) => {
    const id = ++n;
    // An answer that never comes fails the test instead of hanging it.
    const timer = setTimeout(() => { waiting.delete(id); no(new Error(`${method}: no answer in 2 minutes: ${JSON.stringify(params).slice(0, 200)}`)); }, 120000);
    waiting.set(id, { yes, no, method, timer });
    out.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });

  return {
    version: (await send("Browser.getVersion")).product,
    page: opts => openPage(send, listeners, opts || {}),
    async close() {
      const closed = new Promise(r => child.once("exit", r));
      await Promise.race([send("Browser.close").catch(() => {}), sleep(2000)]);
      if (!gone) await Promise.race([closed, sleep(3000)]);
      kill();
      process.off("exit", kill);
      for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.off(s, stopped);
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
    }
  };
}

// ---------- A tab, with its own storage and cache ----------
// phone, dark: what to pretend to be.   storage: the site's saved state before it first loads.
// share: answers https://europepartymap.app/api/share. Any other https request is refused and noted.
async function openPage(send, listeners, { phone = false, dark = false, storage, share, width, height, timezone, reducedMotion = true } = {}) {
  const { browserContextId } = await send("Target.createBrowserContext");
  const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId, newWindow: true });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const cdp = (method, params) => send(method, params, sessionId);
  const page = { cdp, errors: [], outside: [], site: null, share };

  listeners.set(sessionId, async (method, p) => {
    if (method === "Runtime.exceptionThrown") page.errors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text);
    if (method !== "Fetch.requestPaused") return;
    const { requestId, request } = p, url = new URL(request.url);
    try {
      if (page.share && url.href.startsWith("https://europepartymap.app/api/share")) {
        const a = await page.share({ method: request.method, query: Object.fromEntries(url.searchParams), body: request.postData, type: request.headers["Content-Type"] || request.headers["content-type"] });
        if (!a) return await cdp("Fetch.failRequest", { requestId, errorReason: "InternetDisconnected" });
        return await cdp("Fetch.fulfillRequest", { requestId, responseCode: a.status, body: Buffer.from(a.body || "").toString("base64"),
          responseHeaders: Object.entries(a.headers).map(([name, value]) => ({ name, value: String(value) })) });
      }
      page.outside.push(request.url);
      await cdp("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
    } catch { /* the tab was closed meanwhile */ }
  });

  page.ev = async (expression, userGesture = false) => {
    const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture });
    if (r.exceptionDetails) throw new Error(`${r.exceptionDetails.exception?.description || r.exceptionDetails.text}\n    in: ${expression.slice(0, 200)}`);
    return r.result.value;
  };
  // Waits for something to become true, however long that takes on this computer (up to `ms`).
  page.until = async (expression, ms = 45000) => {
    const end = Date.now() + ms;
    for (;;) {
      let v; try { v = await page.ev(expression); } catch (e) { if (!/context|navigat/i.test(e.message)) throw e; }
      if (v) return v;
      if (Date.now() > end) throw new Error(`never became true (${ms} ms): ${expression.slice(0, 300)}`);
      await sleep(15);
    }
  };
  // The page has started, drawn its map and logos, and downloaded all it asked for.
  const READY = `document.readyState === 'complete' && !!window.LOGO_DATA && !!document.querySelector('.sb-foot') &&
    [...document.querySelectorAll('#map > svg')].filter(s => getComputedStyle(s).display !== 'none').length === 1 &&
    [...document.querySelectorAll('#map svg g.map-logo')].every(g => g.firstElementChild || !g.getClientRects().length)`;
  page.settle = async (also = "true") => {
    const end = Date.now() + 60000;
    for (let quiet = 0, seen = -1; quiet < 3;) {
      await page.until(`(${READY}) && (${also})`, Math.max(1, end - Date.now()));
      await page.frame();
      const s = page.site, now = s ? s.log.length : 0;
      quiet = (!s || !s.busy()) && now === seen ? quiet + 1 : 0;
      seen = now;
      if (Date.now() > end) throw new Error("the page never settled");
      if (quiet < 3) await sleep(20);
    }
  };
  page.frame = () => page.ev(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
  // When the page has nothing left to do (before saying that something did NOT happen).
  // (Not requestIdleCallback: after simulated mouse moves, Chrome may never call it.)
  page.idle = () => page.ev(`(async () => { const rest = () => scheduler.postTask(() => {}, { priority: 'background' });
    for (let i = 0; i < 3; i++) { await rest(); await new Promise(r => requestAnimationFrame(r)); } await rest(); return true; })()`);
  // settle: false, or what else must be true once the page is ready. A page that isn't ready in time
  // is opened again, up to 3 times, unless it reported an error: then waiting won't help.
  page.go = async (site, hash = "", settle = "true") => {
    page.site = typeof site === "string" ? null : site;
    const seen = page.site ? page.site.log.length : 0;
    for (let time = 1; ; time++) {
      // (By way of a blank page: a new #hash alone wouldn't load the page again.)
      await cdp("Page.navigate", { url: "about:blank" });
      const r = await cdp("Page.navigate", { url: (page.site ? page.site.url : site) + hash });
      if (r.errorText) throw new Error(`couldn't open the page: ${r.errorText}`);
      if (!settle) return;
      try { return await page.settle(settle); } catch (e) {
        if (page.errors.length) throw new Error(`errors on the page:\n${page.errors.join("\n")}`);
        if (time === 3 || !/never/.test(e.message)) throw e;
        console.log(`     (the page wasn't ready in time, opening it again: ${e.message.slice(0, 80)})`);
        if (page.site) page.site.log.length = seen;
      }
    }
  };
  page.reload = async () => {
    await page.ev(`window.__before = true`);
    await cdp("Page.reload");
    await page.until(`!window.__before`);
    await page.settle();
  };
  page.click = (sel, userGesture = true) => page.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('nothing to click: ' + ${JSON.stringify(sel)}); e.click(); })()`, userGesture);
  // (touchEnd takes the fingers that are lifted; none means all of them.)
  page.touch = (type, points) => cdp("Input.dispatchTouchEvent", { type, touchPoints: points.map((p, id) => ({ id, ...p })) });
  page.tap = async p => { await page.touch("touchStart", [p]); await page.touch("touchEnd", []); await page.frame(); };
  // Holds still before letting go: after a flick, Chrome (like a phone) ignores the next tap.
  page.swipe = async (from, dx, dy) => {
    await page.touch("touchStart", [from]);
    for (const k of [0.2, 0.6, 1]) { await page.touch("touchMove", [{ x: from.x + dx * k, y: from.y + dy * k }]); await page.frame(); }
    await sleep(250); // (part of the gesture, not waiting for the page)
    await page.touch("touchMove", [{ x: from.x + dx, y: from.y + dy + 0.5 }]); await page.touch("touchEnd", []); await page.idle();
  };
  page.mouse = (type, x, y, more = {}) => cdp("Input.dispatchMouseEvent", { type, x, y, ...(type === "mouseMoved" ? {} : { button: "left", clickCount: 1 }), ...more });
  page.shot = async file => fs.writeFileSync(file, Buffer.from((await cdp("Page.captureScreenshot")).data, "base64"));
  page.close = async () => { listeners.delete(sessionId); await send("Target.closeTarget", { targetId }).catch(() => {}); await send("Target.disposeBrowserContext", { browserContextId }).catch(() => {}); };

  await Promise.all([cdp("Page.enable"), cdp("Runtime.enable"), cdp("Fetch.enable", { patterns: [{ urlPattern: "https://*" }] }), cdp("Emulation.setFocusEmulationEnabled", { enabled: true }),
    cdp("Emulation.setDeviceMetricsOverride", phone ? { width: 390, height: 844, deviceScaleFactor: 3, mobile: true } : { width: width || 1440, height: height || 900, deviceScaleFactor: 1, mobile: false }),
    // (No animations, so a colour that is read is never halfway to another.)
    cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }, ...(reducedMotion ? [{ name: "prefers-reduced-motion", value: "reduce" }] : [])] }),
    phone && cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }),
    timezone && cdp("Emulation.setTimezoneOverride", { timezoneId: timezone }),
    cdp("Page.addScriptToEvaluateOnNewDocument", { source: IN_PAGE })]);
  // Only where nothing is saved yet, so reloading keeps what the test did.
  if (storage) await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `try { if (!localStorage.length) localStorage.setItem('europe-party-map:v1', ${JSON.stringify(JSON.stringify(storage))}); } catch (e) {}` });
  return page;
}

// Runs in every page before its own scripts: catches what would leave the page (a saved image, the
// clipboard), so the tests can look at it and the computer running them is left alone.
const IN_PAGE = `(() => {
  window.__saved = []; window.__copied = [];
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.download) return click.call(this);
    const f = { name: this.download };
    __saved.push(f);
    f.ready = fetch(this.href).then(r => r.blob()).then(b => { f.blob = b; f.size = b.size; });
  };
  const clip = { write: async items => { __copied.push(await (await items[0].getType('text/plain')).text()); }, writeText: async t => { __copied.push(t); } };
  try { Object.defineProperty(Navigator.prototype, 'clipboard', { get: () => clip, configurable: true }); } catch (e) {}
})()`;

// ---------- The site, served like Vercel does ----------
// The headers vercel.json gives an address. For the patterns used there, Vercel's own conversion
// (@vercel/routing-utils) comes down to: the whole path must match, taken as a regular expression.
export function headersFor(config, p, query) {
  const out = {};
  for (const { source, has = [], headers } of config.headers || []) {
    if (/[:*?+]\w|\{/.test(source)) throw new Error(`headersFor doesn't know patterns like ${source}`);
    if (!new RegExp(`^${source}$`).test(p)) continue;
    if (!has.every(c => { if (c.type !== "query" || c.value !== undefined) throw new Error("headersFor only knows \"has a query key\""); return query.has(c.key); })) continue;
    headers.forEach(h => { out[h.key.toLowerCase()] = h.value; });
  }
  return out;
}
// logos: another copy of the site to take the logos from. (It may be so old that it has only logo-data.js:
// the lists the page asks for are made from that.)
const define = files => { const c = { window: {} }; vm.createContext(c); files.forEach(f => vm.runInContext(fs.readFileSync(f, "utf8"), c)); return c.window; };
// log: what was asked for.   faults: { "part of a path": milliseconds to wait, "drop", or { status } }
const packed = new Map();
export async function serve(root, { brotli = false, logos = root } = {}) {
  let busy = 0, config = {}, rebuilt;
  try { config = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8")); } catch {}
  const site = { root, log: [], faults: {}, busy: () => busy, url: "", close: () => { server.closeAllConnections(); return new Promise(r => server.close(r)); } };
  const server = http.createServer(async (q, a) => {
    busy++;
    let counted = true;
    const done = () => { if (counted) { counted = false; busy--; } };
    a.on("close", done);
    let p;
    try { p = decodeURIComponent(q.url.split("?")[0]); } catch { a.writeHead(400); return a.end(); }
    if (p === "/") p = "/index.html";
    const entry = { p, url: q.url, bytes: 0, status: 0 };
    site.log.push(entry);
    for (const k in site.faults) if (p.includes(k)) {
      const f = site.faults[k];
      if (f === "drop") return a.destroy();
      if (f.status) { entry.status = f.status; a.writeHead(f.status); return a.end(); }
      await sleep(f);
    }
    const from = /^\/(img\/|logo-data\.js$)/.test(p) ? logos : root, file = path.join(from, p), ext = path.extname(file);
    let body;
    try {
      if (!file.startsWith(path.join(from, path.sep))) throw 0;
      if (logos !== root && /^\/(logos-\w+|img\/g\/\w+)\.js$/.test(p)) {
        if (!rebuilt) {
          const w = define([path.join(root, "parties.js"), path.join(root, "regions.js"), path.join(logos, "logo-data.js")]);
          const { byFile, scripts } = logoGroups(w.PARTIES, w.LOGO_DATA, logos);
          rebuilt = logoLists(w, byFile).files;
          for (const [name, code] of scripts) rebuilt[`img/g/${name}.js`] = code;
        }
        body = Buffer.from(rebuilt[p.slice(1)]);
      } else body = fs.readFileSync(file);
    } catch { entry.status = 404; a.writeHead(404); return a.end(); }
    const h = { "Content-Type": TYPES[ext] || "application/octet-stream",
      "Cache-Control": headersFor(config, p, new URL(q.url, site.url).searchParams)["cache-control"] || "public, max-age=0, must-revalidate" };
    if (brotli && [".html", ".js", ".css", ".svg"].includes(ext)) {
      const key = file + body.length;
      if (!packed.has(key)) packed.set(key, zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } }));
      body = packed.get(key); h["Content-Encoding"] = "br";
    }
    h["Content-Length"] = entry.bytes = body.length;
    entry.status = 200;
    a.writeHead(200, h); a.end(body);
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  site.url = `http://127.0.0.1:${server.address().port}/`;
  return site;
}

// ---------- Small helpers ----------
// The map on screen.
export const VISIBLE = `[...document.querySelectorAll('#map > svg')].find(s => getComputedStyle(s).display !== 'none')`;
// The point on screen that is deepest inside a region's own shape. (Chrome moves a tap near an edge
// to a neighbour that looks easier to hit.)
export const pointIn = id => `(() => { let best = null; for (const el of document.querySelectorAll('#map svg [id="${id}"], #map svg [data-for="${id}"]')) { const r = el.getBoundingClientRect(); if (!r.width) continue;
  const N = 24, on = []; for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) { const x = r.left + r.width * i / N, y = r.top + r.height * j / N; on.push({ x, y, hit: document.elementFromPoint(x, y) === el }); }
  const off = on.filter(p => !p.hit); for (const p of on) if (p.hit) { const d = Math.min(1e6, ...off.map(o => Math.hypot(o.x - p.x, o.y - p.y))); if (!best || d > best.d) best = { x: p.x, y: p.y, d }; } }
  return best && { x: best.x, y: best.y }; })()`;
export const stateOf = `JSON.parse(localStorage['europe-party-map:v1'] || '{}')`;
export const need = (cond, msg) => { if (!cond) throw new Error(msg); };
export const same = (got, want, what = "value") => { const [g, w] = [got, want].map(v => JSON.stringify(v)); if (g !== w) throw new Error(`${what}: expected ${w}, got ${g}`); };
// Waits for something here rather than in the page, such as a request reaching the server.
export async function when(fn, what, ms = 45000) {
  for (const end = Date.now() + ms; !fn();) { if (Date.now() > end) throw new Error(`never happened: ${what}`); await sleep(15); }
}

// Command line: positional folders and --name=value options.
export function args(list = process.argv.slice(2)) {
  const opts = {}, rest = [];
  list.forEach(a => { const m = a.match(/^--([\w-]+)(?:=(.*))?$/); if (m) opts[m[1]] = m[2] === undefined ? true : m[2]; else rest.push(path.resolve(a)); });
  return { opts, rest };
}
