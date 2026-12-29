// node compare.mjs <oldRoot> <newRoot>   Same picks in both versions -> same map? Then drives the new one.
import http from "node:http"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { spawn } from "node:child_process";
const [oldRoot, newRoot] = process.argv.slice(2).map(p => path.resolve(p));
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".webp": "image/webp", ".avif": "image/avif", ".png": "image/png" };
const sleep = ms => new Promise(r => setTimeout(r, ms));
let slow = {}; // path substring -> delay ms
const serve = root => new Promise(r => { const s = http.createServer(async (q, a) => {
  let p = decodeURIComponent(q.url.split("?")[0]); if (p === "/") p = "/index.html"; const f = path.join(root, p);
  for (const k in slow) if (p.includes(k)) { if (slow[k] < 0) return a.destroy(); await sleep(slow[k]); }
  if (!fs.existsSync(f)) { a.writeHead(404); return a.end(); }
  a.writeHead(200, { "Content-Type": TYPES[path.extname(f)] || "application/octet-stream" }); a.end(fs.readFileSync(f)); }); s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${s.address().port}/`)); });
const urls = [await serve(oldRoot), await serve(newRoot)];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "epm-cmp-"));
const ch = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
let port; for (let i = 0; i < 100 && !port; i++) { await sleep(100); try { port = fs.readFileSync(path.join(dir, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch {} }
const tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === "page");
const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let n = 0; const wait = new Map(), errors = [];
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) { wait.get(d.id)(d); wait.delete(d.id); } else if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text); };
const cdp = (method, params = {}) => new Promise(r => { const id = ++n; wait.set(id, r); ws.send(JSON.stringify({ id, method, params })); }).then(d => { if (d.error) throw new Error(d.error.message); return d.result; });
const ev = async e => { const r = await cdp("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value; };
await cdp("Page.enable"); await cdp("Runtime.enable"); await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
const go = async (u, ms = 900) => { await cdp("Page.navigate", { url: "about:blank" }); await cdp("Page.navigate", { url: u }); await sleep(ms); };
const server_done = () => {}; process.on('exit', () => ch.kill()); let bad = 0; const ok = (name, c, extra = "") => { console.log(c ? "ok  " : "FAIL", name, extra); if (!c) bad++; };

const DUMP = `(() => { const svg=[...document.querySelectorAll('#map svg')].find(s=>s.style.display!=='none');
  const shapes={}; svg.querySelectorAll('.region,.micro').forEach(e=>{const k=e.id||e.dataset.for; shapes[k]=(shapes[k]||'')+'|'+e.style.fill+(e.classList.contains('picked')?'*':'')});
  const g=[...svg.lastElementChild.children].map(e=>{const c=e.firstElementChild; if(!c) return 'empty'; return [c.tagName,c.tagName==='image'?'':c.textContent,...['x','y','width','height','font-size','fill'].map(a=>c.getAttribute(a)&&(+c.getAttribute(a)?(+c.getAttribute(a)).toFixed(3):c.getAttribute(a)))].join(',')}).sort();
  return {title:document.title,shapes,g,legend:document.getElementById('legend').textContent,foot:document.querySelector('.sb-foot').textContent.replace(/\\s+/g,' ')}; })()`;
// Picks: party number k of each region (or its country), for every region of a detailed + countries map.
const picks = k => ev(`(async () => { const add=s=>new Promise(r=>{const e=document.createElement('script');e.src=s;e.onload=r;document.head.append(e)});
  for (const f of ['map-svg-countries.js','na-map-svg.js','na-map-svg-countries.js','asia-map-svg.js','asia-map-svg-countries.js']) await add(f);
  const c={}; for (const g of ['MAP_SVG','MAP_SVG_COUNTRIES','MAP_SVG_NA','MAP_SVG_NA_COUNTRIES','MAP_SVG_ASIA','MAP_SVG_ASIA_COUNTRIES']) { const d=document.createElement('div'); d.innerHTML=window[g];
    d.querySelectorAll('path.region').forEach(p=>{ const e=PARTIES[p.id]||PARTIES[p.dataset.group]; const l=e&&(e.parties||e); if(l&&l.length) c[p.id]=l[${k}%l.length].id; }); }
  return c; })()`);
for (const k of process.argv[4] ? [] : [0, 3]) {
  await go(urls[0]); const choices = await picks(k);
  for (const continent of ["eu", "na", "as"]) for (const regions of [true, false]) for (const mode of ["party", "ep"]) {
    const out = [];
    for (const u of urls) {
      await go(u, 300);
      await ev(`localStorage.setItem('europe-party-map:v1', ${JSON.stringify(JSON.stringify({ choices, mode, showLogos: true, continent, regions }))})`);
      await go(u, 2500); out.push(JSON.stringify(await ev(DUMP)));
    }
    const a = JSON.parse(out[0]), diff = out[0] === out[1] ? "" : (() => { const b = JSON.parse(out[1]); return JSON.stringify([a.title, b.title, a.g.length, b.g.length, a.g.filter(x => !b.g.includes(x)).slice(0, 4), b.g.filter(x => !a.g.includes(x)).slice(0, 4), Object.keys(a.shapes).filter(x => a.shapes[x] !== b.shapes[x]).slice(0, 5), a.legend === b.legend, a.foot, b.foot]); })();
    ok(`same map  picks#${k} ${continent} regions=${regions} ${mode}`, !diff, diff || `${Object.keys(a.shapes).length} regions, ${a.g.length} logos`);
  }
}

// ---- behaviour of the new version ----
const U = urls[1], clear = async () => { await go(U, 200); await ev(`localStorage.clear()`); };
const click = s => ev(`document.querySelector(${JSON.stringify(s)}).click()`);
const title = () => ev(`document.title`), h2 = () => ev(`document.querySelector('#sb-body h2').textContent`);
await clear(); await go(U);
await click('[data-go="FR"]'); await sleep(500);
ok("open France", await h2() === "France");
ok("only nearby logos downloaded", await ev(`document.querySelectorAll('.logo img[src]').length < 20 && document.querySelectorAll('.logo img[data-src]').length > 40`));
await ev(`document.querySelector('.sb-body').scrollTop = 3000`); await sleep(500);
ok("scrolling loads more", await ev(`(() => { const b=document.querySelector('.sb-body').getBoundingClientRect(); return [...document.querySelectorAll('.logo img')].filter(i=>{const r=i.getBoundingClientRect();return r.bottom>b.top&&r.top<b.bottom}).every(i=>i.src&&i.complete&&i.naturalWidth)})()`));
const before = await ev(`(window.__row=[...document.querySelectorAll('.party')].find(r=>r.getBoundingClientRect().top>300), window.__i=[...document.querySelectorAll('.party')].indexOf(__row), document.querySelector('.sb-body').scrollTop)`);
await ev(`__row.querySelector('.pick').focus({preventScroll:true}); __row.querySelector('.pick').click()`); await sleep(400);
ok("pick keeps rows and scroll", await ev(`__row.isConnected && __row.classList.contains('selected') && document.querySelector('.sb-body').scrollTop === ${before} && document.activeElement.closest('.party') === __row`));
console.log('   ', await ev(`JSON.stringify([__row.isConnected, __row.classList.contains('selected'), document.querySelector('.sb-body').scrollTop, ${before}, document.activeElement.className, __i])`)); ok("pick shown in heading + map + link", await ev(`!!document.getElementById('clear-pick') && document.querySelectorAll('g.map-logo image, g.map-logo text').length === 1 && location.hash.startsWith('#p=')`));
await ev(`__row.querySelector('.pick').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))`); await sleep(200);
ok("arrow key moves pick", await ev(`[...document.querySelectorAll('.party')].indexOf(document.querySelector('.party.selected')) === __i+1 && document.activeElement.closest('.party').classList.contains('selected') && document.querySelectorAll('.pick[tabindex="0"]').length === 1`));
await click('#clear-pick'); await sleep(200);
ok("clear removes pick", await ev(`!document.querySelector('.party.selected') && !document.querySelector('g.map-logo') && !location.hash && !document.querySelector('#map .picked')`));
await ev(`document.getElementById('search').focus()`); await sleep(400);
ok("search doesn't fetch maps", await ev(`!window.MAP_SVG_NA && !window.MAP_SVG_ASIA && !!window.REGION_INDEX`));
await ev(`(s=>{s.value='texas';s.dispatchEvent(new Event('input'))})(document.getElementById('search'))`);
ok("search finds other continents", (await ev(`document.getElementById('search-list').textContent`)).includes("Texas"));
await ev(`document.querySelector('#search-list li').dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}))`); await sleep(1500);
ok("search opens Texas", await title() === "North America Party Map" && await h2() === "Texas", await title());
ok("region index matches the drawings", await ev(`(async()=>{const add=s=>new Promise(r=>{const e=document.createElement('script');e.src=s;e.onload=r;document.head.append(e)});
  for (const f of ['map-svg-countries.js','na-map-svg.js','na-map-svg-countries.js','asia-map-svg.js','asia-map-svg-countries.js']) await add(f);
  return Object.entries({eu:'MAP_SVG',na:'MAP_SVG_NA',as:'MAP_SVG_ASIA',euC:'MAP_SVG_COUNTRIES',naC:'MAP_SVG_NA_COUNTRIES',asC:'MAP_SVG_ASIA_COUNTRIES'}).every(([k,g])=>{const d=document.createElement('div');d.innerHTML=window[g];const m={};d.querySelectorAll('path.region').forEach(p=>m[p.id]=[p.id,p.dataset.name,p.dataset.group,p.dataset.members||''].join('|'));
   return JSON.stringify(Object.values(m).sort())===JSON.stringify(REGION_INDEX[k].map(([i,n,g,x])=>[i,n,g||i,x||''].join('|')).sort())})})()`));
// quick switching: the last choice wins even if an earlier download finishes later
await clear(); slow = { "na-map-svg.js": 1500 }; await go(U);
await click('[data-continent="na"]'); await sleep(100); await click('[data-continent="as"]'); await sleep(2500);
ok("last continent clicked wins", await title() === "Asia Party Map", await title());
await clear(); slow = { "na-map-svg.js": -1 }; await go(U); await click('[data-continent="na"]'); await sleep(600);
ok("failed map download explains itself", await ev(`document.getElementById('dialog').open`)); await click('#dialog-ok'); slow = {};
await click('[data-continent="na"]'); await sleep(900);
ok("and works on retry", await title() === "North America Party Map");
// shared links: old style, packed, on another map
await clear(); await go(U + "#FR=lr&DE=cdu", 1500);
ok("old-style link", await ev(`JSON.stringify(JSON.parse(localStorage['europe-party-map:v1']).choices)`) === '{"FR":"lr","DE":"cdu"}');
const packed = await ev(`location.hash`);
await clear(); await go(U + packed + "&map=na", 1500);
ok("packed link, other map", await title() === "North America Party Map" && await ev(`JSON.parse(localStorage['europe-party-map:v1']).choices.DE`) === "cdu", packed);
await go(U + "#FR=ps", 1500);
ok("link asks before replacing", await ev(`document.getElementById('dialog').open`)); await click('#dialog-ok'); await sleep(900);
ok("then shows it", await title() === "Europe Party Map" && await ev(`document.querySelectorAll('#map svg:not([style*="none"]) .picked').length`) > 0);
// wheel + image export
await ev(`document.querySelector('#map svg').dispatchEvent(new WheelEvent('wheel',{deltaY:-100,clientX:500,clientY:400,bubbles:true,cancelable:true}))`); const vb0 = await ev(`document.querySelector('#map svg').getAttribute('viewBox')`); await sleep(200);
ok("wheel zoom draws", await ev(`document.querySelector('#map svg').getAttribute('viewBox')`) !== "650 300 4550 3900", vb0);
ok("save image", await ev(`new Promise(r=>{const o=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){HTMLAnchorElement.prototype.click=o;r(this.download==='my-europe-map.png')};document.getElementById('btn-png').click();setTimeout(()=>r(false),15000)})`));
ok("no page errors", !errors.length, errors.join("\n"));
console.log(bad ? `\n${bad} FAILED` : "\nall passed");
server_done(); ws.close(); ch.kill(); await sleep(400); try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
process.exit(0);
