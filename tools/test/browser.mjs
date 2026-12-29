// Shared by the tests: serves a copy of the site, and drives headless Chrome over its debugging
// protocol. No dependencies. Nothing here can reach the internet: Chrome is started unable to look
// up any address but this computer's, and every https request is answered here (see `share`).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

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
  const child = spawn(findChrome(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--disable-background-networking", "--disable-component-update", "--disable-extensions", "--disable-sync",
    // Several tabs work at once, so none may be slowed down for being in the background.
    "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
    "--force-color-profile=srgb", ...(process.getuid && process.getuid() === 0 ? ["--no-sandbox"] : []), "about:blank"], { stdio: "ignore" });
  let gone = null;
  child.on("error", e => { gone = e.message; });
  child.on("exit", c => { gone = gone || `Chrome closed (code ${c})`; });
  const kill = () => { try { child.kill(); } catch {} };
  process.on("exit", kill);

  let address;
  for (let i = 0; i < 600 && !address; i++) {
    if (gone) throw new Error(`Chrome didn't start: ${gone}`);
    try { const [port, p] = fs.readFileSync(path.join(dir, "DevToolsActivePort"), "utf8").split("\n"); if (p) address = `ws://127.0.0.1:${port}${p.trim()}`; } catch {}
    if (!address) await sleep(50);
  }
  if (!address) { kill(); throw new Error("Chrome didn't start within 30 seconds"); }
  const ws = new WebSocket(address);
  await new Promise((yes, no) => { ws.onopen = yes; ws.onerror = () => no(new Error("couldn't connect to Chrome")); });

  let n = 0;
  const waiting = new Map(), listeners = new Map(); // listeners: session -> function
  ws.onmessage = m => {
    const d = JSON.parse(m.data), w = d.id && waiting.get(d.id);
    if (w) { waiting.delete(d.id); clearTimeout(w.timer); if (d.error) w.no(new Error(`${w.method}: ${d.error.message}`)); else w.yes(d.result); }
    else if (d.sessionId && listeners.has(d.sessionId)) listeners.get(d.sessionId)(d.method, d.params);
  };
  ws.onclose = () => { waiting.forEach(w => { clearTimeout(w.timer); w.no(new Error("Chrome closed")); }); waiting.clear(); };
  const send = (method, params = {}, sessionId) => new Promise((yes, no) => {
    const id = ++n;
    // An answer that never comes fails the test instead of hanging it.
    const timer = setTimeout(() => { waiting.delete(id); no(new Error(`${method}: no answer in 45 seconds`)); }, 45000);
    waiting.set(id, { yes, no, method, timer });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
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
  page.until = async (expression, ms = 15000) => {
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
    const end = Date.now() + 20000;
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
  page.go = async (site, hash = "", settle = true) => {
    page.site = typeof site === "string" ? null : site;
    // (By way of a blank page: a new #hash alone wouldn't load the page again.)
    await cdp("Page.navigate", { url: "about:blank" });
    const r = await cdp("Page.navigate", { url: (page.site ? page.site.url : site) + hash });
    if (r.errorText) throw new Error(`couldn't open the page: ${r.errorText}`);
    if (settle) await page.settle();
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
    for (const k of [0.2, 0.6, 1]) { await page.touch("touchMove", [{ x: from.x + dx * k, y: from.y + dy * k }]); await sleep(30); }
    await sleep(250); await page.touch("touchMove", [{ x: from.x + dx, y: from.y + dy + 0.5 }]); await page.touch("touchEnd", []); await sleep(100); await page.frame();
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
// log: what was asked for.   faults: { "part of a path": milliseconds to wait, "drop", or { status } }
const packed = new Map();
export async function serve(root, { brotli = false } = {}) {
  let busy = 0, config = {};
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
    const file = path.join(root, p), ext = path.extname(file);
    let body;
    try { if (!file.startsWith(root + path.sep)) throw 0; body = fs.readFileSync(file); } catch { entry.status = 404; a.writeHead(404); return a.end(); }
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

// Runs jobs a few at a time, in order of starting.
export async function pool(jobs, size) {
  const left = [...jobs];
  await Promise.all(Array.from({ length: Math.min(size, left.length) }, async () => { while (left.length) await left.shift()(); }));
}
export const WORKERS = Math.max(1, Number(process.env.TEST_WORKERS) || Math.min(6, Math.floor(os.cpus().length / 2) || 1));

// Command line: positional folders and --name=value options.
export function args(list = process.argv.slice(2)) {
  const opts = {}, rest = [];
  list.forEach(a => { const m = a.match(/^--([\w-]+)(?:=(.*))?$/); if (m) opts[m[1]] = m[2] === undefined ? true : m[2]; else rest.push(path.resolve(a)); });
  return { opts, rest };
}
