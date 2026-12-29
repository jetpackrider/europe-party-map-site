// node measure.mjs <siteRoot> [screenshotPrefix]
// Serves the folder like Vercel does (brotli for text) and counts what headless Chrome downloads.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn } from "node:child_process";

const root = path.resolve(process.argv[2]), shot = process.argv[3];
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".webp": "image/webp", ".avif": "image/avif", ".png": "image/png" };
const sleep = ms => new Promise(r => setTimeout(r, ms));
let log = [];
const brCache = new Map();
const server = http.createServer((q, s) => {
  let p = decodeURIComponent(q.url.split("?")[0]);
  if (p === "/") p = "/index.html";
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f)) { log.push({ p, bytes: 0, status: 404 }); s.writeHead(404); return s.end(); }
  const ext = path.extname(f);
  let body = fs.readFileSync(f);
  const h = { "Content-Type": TYPES[ext] || "application/octet-stream", "Cache-Control": ext === ".html" ? "public, max-age=0, must-revalidate" : "public, max-age=31536000, immutable" };
  if ([".html", ".js", ".css", ".svg"].includes(ext)) {
    if (!brCache.has(f)) brCache.set(f, zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } }));
    body = brCache.get(f); h["Content-Encoding"] = "br";
  }
  h["Content-Length"] = body.length;
  log.push({ p, bytes: body.length, status: 200 });
  s.writeHead(200, h); s.end(body);
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/`;

const sum = l => `${String(l.length).padStart(4)} requests ${(l.reduce((a, x) => a + x.bytes, 0) / 1024).toFixed(0).padStart(6)} KB  (img: ${l.filter(x => x.p.startsWith("/img/")).length}, ${(l.filter(x => x.p.startsWith("/img/")).reduce((a, x) => a + x.bytes, 0) / 1024).toFixed(0)} KB)${l.some(x => x.status !== 200) ? " 404s: " + l.filter(x => x.status !== 200).map(x => x.p).join(" ") : ""}`;

async function session(mobile, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "epm-chrome-"));
  const ch = spawn(CHROME, ["--headless=new", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
  let port; for (let i = 0; i < 100 && !port; i++) { await sleep(100); try { port = fs.readFileSync(path.join(dir, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch {} }
  const tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === "page");
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let n = 0; const wait = new Map(), errors = [];
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id) { wait.get(d.id)(d); wait.delete(d.id); }
    else if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  };
  const cdp = (method, params = {}) => new Promise(r => { const id = ++n; wait.set(id, r); ws.send(JSON.stringify({ id, method, params })); }).then(d => { if (d.error) throw new Error(method + ": " + d.error.message); return d.result; });
  const ev = async e => { const r = await cdp("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value; };
  await cdp("Page.enable"); await cdp("Runtime.enable");
  await cdp("Emulation.setDeviceMetricsOverride", mobile ? { width: 390, height: 844, deviceScaleFactor: 3, mobile: true } : { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  if (mobile) await cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  const settle = async () => { let k = -1; while (k !== log.length) { k = log.length; await sleep(700); } };
  const snap = async name => { if (shot) fs.writeFileSync(`${shot}-${name}.png`, Buffer.from((await cdp("Page.captureScreenshot")).data, "base64")); };
  try { await fn({ cdp, ev, settle, snap }); } finally {
    if (errors.length) console.log("  PAGE ERRORS:", errors.join("\n"));
    ws.close(); ch.kill(); await sleep(400); try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}
// A point that hits the region's own shape on screen.
const pointIn = id => `(() => { const els=[...document.querySelectorAll('#map svg [id="${id}"], #map svg [data-for="${id}"]')].filter(e=>e.getBoundingClientRect().width);
  for (const el of els) { const r=el.getBoundingClientRect(); for (let i=1;i<20;i++) for (let j=1;j<20;j++) { const x=r.left+r.width*i/20,y=r.top+r.height*j/20; const h=document.elementFromPoint(x,y); if (h===el) return {x,y}; } } return null; })()`;
const COUNTRIES = ["DE", "FR", "ES", "PL", "IT"];

await session(true, async ({ cdp, ev, settle, snap }) => {
  log = []; await cdp("Page.navigate", { url: base }); await settle();
  console.log("PHONE first load      ", sum(log));
  console.log(log.map(x => `    ${(x.bytes / 1024).toFixed(1).padStart(7)} KB ${x.p}`).join("\n"));
  const all = log; await snap("phone-load");
  for (const c of COUNTRIES) {
    log = [];
    const p = await ev(pointIn(c));
    if (!p) { console.log("  no point for", c); continue; }
    await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
    await cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settle();
    const opened = log.length;
    await ev(`(document.querySelector('#sb-body .party .pick')||{click(){}}).click()`); await settle();
    console.log(`  open+pick ${c} (${opened} on open)`, sum(log)); all.push(...log);
  }
  await snap("phone-picked");
  console.log("PHONE visit total     ", sum(all));
  log = []; await ev(`document.getElementById('search').focus()`); await settle();
  console.log("PHONE focus search    ", sum(log));
  log = []; await cdp("Page.reload"); await settle();
  console.log("PHONE repeat visit    ", sum(log));
});
await session(false, async ({ cdp, ev, settle, snap }) => {
  log = []; await cdp("Page.navigate", { url: base }); await settle();
  console.log("DESKTOP first load    ", sum(log)); await snap("desktop-load");
  log = [];
  for (let row = 0; row < 6; row++) for (let i = 0; i <= 60; i++) {
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 60 + i * 15, y: 200 + row * 110 }); await sleep(8);
  }
  await settle();
  console.log("DESKTOP mouse sweep   ", sum(log));
});
server.close();
process.exit(0);
