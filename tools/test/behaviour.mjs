// node tools/test/behaviour.mjs [site] [--only=words] [--strict]
// Uses the site in real Chrome like a visitor would: mouse, touch, keyboard, links, bad connections.
//   --only    runs the tests whose name contains these words
//   --strict  tests marked "expected to fail" count as failures too
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import { call, shareApi, startStore } from "./blob-store.mjs";
import { args, launch, need, pointIn, same, serve, sleep, stateOf, VISIBLE, when } from "./browser.mjs";

const { opts, rest } = args();
const root = rest[0] || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const tests = [];
const test = (name, look, fn) => tests.push({ name, look, fn, group: "main" });
// Bugs whose fix isn't merged yet. Once it is, the test says so: then change `awaited` to `test`.
const awaited = (name, look, fn) => tests.push({ name, look, fn, group: "awaited" });

// ---------- Words for what a visitor sees and does ----------
const heading = `(document.querySelector('#sb-body h2') || {}).textContent`;
const dialogOpen = `document.getElementById('dialog').open`, dialogText = `document.getElementById('dialog-msg').textContent`;
const logos = `[...(${VISIBLE}).querySelectorAll('g.map-logo')]`;
const viewBox = `(${VISIBLE}).getAttribute('viewBox').split(' ').map(Number)`;
const title = t => `document.title === '${t} Party Map'`;
const open = (p, id) => p.click(`[data-go="${id}"]`).then(() => p.settle(`!!document.querySelector('.party')`));
const pick = (p, pid) => p.click(`.party[data-pid="${pid}"] .pick`).then(() => p.settle(`!!document.querySelector('.party.selected')`));
const choices = async p => (await p.ev(stateOf)).choices || {};
async function tapRegion(p, id) { const at = await p.ev(pointIn(id)); need(at, `${id} isn't on screen`); await p.tap(at); return at; }
const picksIn = text => { // the picks in a link, read without the site's own code
  const q = new URLSearchParams(text.replace(/^#/, "")), v = q.get("p");
  return { list: v ? (v[0] === "1" ? zlib.inflateRawSync(Buffer.from(v.slice(1), "base64url")).toString() : v.slice(1)) : "", q };
};
const EU = { choices: {}, mode: "party", showLogos: true, continent: "eu", regions: true };
const phone = { phone: true };

// ---------- Picking ----------
test("open France, pick, move with the arrow keys, clear", {}, async ({ p, site }) => {
  await p.go(site); await open(p, "FR");
  same(await p.ev(heading), "France");
  await p.ev(`document.querySelector('.sb-body').scrollTop = 1500`); await p.settle();
  const top = await p.ev(`(window.__row = [...document.querySelectorAll('.party')].find(r => r.getBoundingClientRect().top > 300), window.__i = [...document.querySelectorAll('.party')].indexOf(__row), __row.getBoundingClientRect().top)`);
  await p.ev(`__row.querySelector('.pick').focus({ preventScroll: true }); __row.querySelector('.pick').click()`); await p.settle();
  need(await p.ev(`__row.isConnected && __row.classList.contains('selected') && Math.abs(__row.getBoundingClientRect().top - ${top}) < 1 && document.activeElement.closest('.party') === __row`), "picking moved or replaced the list");
  need(await p.ev(`!!document.getElementById('clear-pick') && ${logos}.length === 1 && location.hash.startsWith('#p=')`), "the pick isn't in the heading, on the map and in the address");
  await p.ev(`__row.querySelector('.pick').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))`); await p.settle();
  need(await p.ev(`[...document.querySelectorAll('.party')].indexOf(document.querySelector('.party.selected')) === __i + 1 && document.activeElement.closest('.party').classList.contains('selected') && document.querySelectorAll('.pick[tabindex="0"]').length === 1`), "arrow down should pick the next party");
  await p.click("#clear-pick"); await p.until(`!location.hash`);
  need(await p.ev(`!document.querySelector('.party.selected') && !${logos}.length && !document.querySelector('#map .picked')`), "clear left something behind");
});
test("long lists load only the logos near the screen", {}, async ({ p, site }) => {
  await p.go(site); await open(p, "FR");
  const rows = await p.ev(`document.querySelectorAll('.party').length`), asked = site.log.filter(x => x.p.startsWith("/img/"));
  need(rows > 40 && asked.length >= 2 && asked.length <= 4 && asked.every(x => x.p.startsWith("/img/g/")), `${rows} rows, ${asked.length} logo requests`);
  same(new Set(asked.map(x => x.p)).size, asked.length, "one request per group");
  await p.ev(`document.querySelector('.sb-body').scrollTop = 3000`); await p.settle();
  await p.until(`(() => { const b = document.querySelector('.sb-body').getBoundingClientRect(); return [...document.querySelectorAll('.logo img')].filter(i => { const r = i.getBoundingClientRect(); return r.bottom > b.top && r.top < b.bottom; }).every(i => i.src && i.complete && i.naturalWidth); })()`);
  need(await p.ev(`[...document.querySelectorAll('.logo img')].some(i => !i.getAttribute('src'))`), "scrolling once loaded the whole list");
});
test("reload keeps picks, map, colours and view settings", {}, async ({ p, site }) => {
  await p.go(site); await open(p, "FR"); await pick(p, "lr");
  await p.click('[data-continent="as"]'); await p.settle(title("Asia")); await open(p, "JP");
  await p.click(".party .pick"); await p.settle(); await p.click('[data-mode="ep"]'); await p.click("#btn-logos"); await p.settle();
  const look = `[${stateOf}, location.hash, document.title, [...(${VISIBLE}).querySelectorAll('.picked')].map(e => e.id + e.style.fill).join(), document.querySelector('[data-mode].on').dataset.mode, document.getElementById('btn-logos').textContent]`;
  const before = await p.ev(look); same(before[0].choices.FR, "lr"); need(before[3].includes("JP"), "Japan isn't coloured");
  await p.reload(); await p.settle(title("Asia"));
  same(await p.ev(look), before, "after reloading");
});
test("the update date is the same day everywhere: Tuesday stays on Tuesday", {}, async ({ p, site }) => {
  await p.go(site);
  const iso = await p.ev(`document.querySelector('meta[name="data-updated"]').content`), want = new Date(iso + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  for (const timezoneId of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "Asia/Kathmandu", "America/New_York"]) {
    await p.cdp("Emulation.setTimezoneOverride", { timezoneId }); await p.reload();
    need((await p.ev(`document.querySelector('.updated').textContent`)).includes(want), `${timezoneId}: ${await p.ev(`document.querySelector('.updated').textContent`)}`);
  }
});

// ---------- Maps ----------
test("search: finds other continents without downloading their maps, and opens them", {}, async ({ p, site }) => {
  await p.go(site); await p.ev(`document.getElementById('search').focus()`); await p.until(`!!window.REGION_INDEX`); await p.settle();
  need(!site.log.some(x => /map-(na|as)/.test(x.p)), "search downloaded a map");
  await p.ev(`(s => { s.value = 'texas'; s.dispatchEvent(new Event('input')); })(document.getElementById('search'))`);
  need((await p.ev(`document.getElementById('search-list').textContent`)).includes("Texas"), "Texas not found");
  await p.ev(`document.querySelector('#search-list li').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))`);
  await p.settle(title("North America")); same(await p.ev(heading), "Texas");
});
test("Asia: open, pick, name in the title and buttons", {}, async ({ p, site }) => {
  await p.go(site); await p.click('[data-continent="as"]'); await p.settle(title("Asia")); await open(p, "IN"); await p.click(".party .pick"); await p.settle();
  need(await p.ev(`${logos}.length === 1 && document.getElementById('btn-reset').textContent === 'Reset Asia' && /in Asia/.test(document.querySelector('.sb-foot').textContent)`), "Asia isn't shown properly");
  need((await p.ev(`location.hash`)).includes("map=as"), "the link doesn't say Asia");
});
test("Regions off: whole countries with their regions' parties, kept after reloading", {}, async ({ p, site }) => {
  await p.go(site); need(await p.ev(`!!(${VISIBLE}).querySelector('[id="GB-SCT"]')`), "no Scotland to begin with");
  await p.click("#btn-regions"); await p.settle(`!(${VISIBLE}).querySelector('[id="GB-SCT"]')`);
  await open(p, "GB");
  need(await p.ev(`(l => l.has('snp') && l.has('lab') && l.size === document.querySelectorAll('.party').length)(new Set([...document.querySelectorAll('.party')].map(r => r.dataset.pid)))`), "the UK should list the SNP and Labour, each party once");
  await pick(p, "snp"); await p.reload();
  need(await p.ev(`!(${VISIBLE}).querySelector('[id="GB-SCT"]') && (${VISIBLE}).querySelector('[id="GB"]').classList.contains('picked') && document.getElementById('btn-regions').textContent === 'Regions: off' && /sub=0/.test(location.hash)`), "Regions off was lost");
});
test("Regions off: the UK has its islands and Gibraltar, Denmark the Faroes; with Regions on they are their own", {}, async ({ p, site }) => {
  const there = `['JE','GG','IM','GI','FO'].filter(id => (${VISIBLE}).querySelector('[id="' + id + '"], [data-for="' + id + '"]'))`;
  await p.go(site); same(await p.ev(there), ["JE", "GG", "IM", "GI", "FO"]);
  await p.click("#btn-regions"); await p.settle(`!(${VISIBLE}).querySelector('[id="GB-SCT"]')`); same(await p.ev(there), []);
  await open(p, "GB"); need(await p.ev(`['rj', 'gp', 'mv'].every(id => document.querySelector('.party[data-pid="' + id + '"]')) && document.querySelectorAll('.party').length > 62`), "the islands' parties aren't in the UK's list");
  await pick(p, "rj"); need(await p.ev(`!!${logos}[0] && /^United Kingdom: Reform Jersey/.test(document.querySelector('#selected-parties li').textContent)`), "a Jersey party can't be picked for the UK");
});
test("quick switching: the last continent clicked wins", {}, async ({ p, site }) => {
  site.faults = { "map-na.js": 700 }; await p.go(site);
  await p.click('[data-continent="na"]'); await p.click('[data-continent="as"]'); await p.settle(title("Asia"));
  await p.until(`!!window.MAP_SVG_NA`); await p.settle(title("Asia"));
});
for (const [what, fault] of [["slow", 400], ["failing", "drop"]]) for (const n of [2, 3]) test("Regions clicked " + n + " times quickly over a " + what + " connection: button, saved state and map agree", {}, async ({ p, site }) => {
  await p.go(site); site.faults = { "map-eu-countries.js": fault };
  for (let i = 0; i < n; i++) { await p.click("#btn-regions"); await p.frame(); }
  await when(() => site.log.some(x => x.p.includes("map-eu-countries.js")), "asking for the whole-countries map"); await p.settle(); await p.idle();
  while (await p.ev(dialogOpen)) { await p.click("#dialog-ok"); await p.settle(); await p.idle(); }
  const on = n === 2 || fault === "drop";
  same(await p.ev("[document.getElementById('btn-regions').textContent, (" + stateOf + ").regions !== false, !!(" + VISIBLE + ").querySelector('[id=\"GB-SCT\"]')]"), ["Regions: " + (on ? "on" : "off"), on, on]);
});
test("a map that won't download explains itself, and works on a retry", {}, async ({ p, site }) => {
  site.faults = { "map-na.js": "drop" }; await p.go(site); await p.click('[data-continent="na"]'); await p.until(dialogOpen);
  need((await p.ev(dialogText)).includes("North America"), "says nothing useful"); await p.click("#dialog-ok"); await p.settle(title("Europe"));
  site.faults = {}; await p.click('[data-continent="na"]'); await p.settle(title("North America"));
});
test("a missing initial Europe map can be retried without reloading", {}, async ({ p, site }) => {
  site.faults = { "map-eu.js": "drop" };
  await p.go(site, "", false); await p.until(dialogOpen); await p.click("#dialog-ok");
  site.faults = {}; await p.click('[data-continent="eu"]'); await p.settle(`!!(${VISIBLE}).querySelector('[id="FR"]')`);
  same(await p.ev(`document.querySelectorAll('#map > svg').length`), 1, "Europe drawings");
});
test("dark mode: page, sea and land change colour", { dark: true }, async ({ p, site, browser }) => {
  const colours = `[getComputedStyle(document.body).backgroundColor, getComputedStyle(document.querySelector('.map-pane')).backgroundColor, getComputedStyle((${VISIBLE}).querySelector('.region:not(.picked)')).fill].map(c => c.match(/\\d+/g).slice(0, 3).reduce((a, b) => +a + +b, 0) / 3)`;
  await p.go(site); const dark = await p.ev(colours); need(dark.every(c => c < 110), `too bright: ${dark}`);
  const q = await browser.page(); try { await q.go(site); const light = await q.ev(colours); need(light.every(c => c > 180), `light mode too dark: ${light}`); } finally { await q.close(); }
});

// ---------- Mouse and touch ----------
test("mouse: wheel zooms, dragging moves without picking, buttons zoom and reset", {}, async ({ p, site }) => {
  await p.go(site); const v0 = await p.ev(viewBox);
  await p.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: 500, y: 400, deltaX: 0, deltaY: -100 }); await p.until(`(${viewBox})[2] < ${v0[2]}`);
  await p.click("#zfit"); await p.until(`(${viewBox}).join() === '${v0.join()}'`);
  const at = await p.ev(pointIn("DE"));
  await p.mouse("mousePressed", at.x, at.y); for (const d of [20, 60, 100]) await p.mouse("mouseMoved", at.x + d, at.y + d, { button: "left", buttons: 1 }); await p.mouse("mouseReleased", at.x + 100, at.y + 100); await p.frame();
  const v1 = await p.ev(viewBox); need(v1[0] < v0[0] && v1[1] < v0[1] && v1[2] === v0[2], `dragging: ${v0} -> ${v1}`);
  same(await p.ev(heading), "Pick a country", "dragging selected something");
  await p.click("#zin"); await p.until(`(${viewBox})[2] < ${v0[2]}`); await p.click("#zout"); await p.until(`Math.abs((${viewBox})[2] - ${v0[2]}) < 1`);
  await p.click("#zfit"); await p.frame(); const de = await p.ev(pointIn("DE")); await p.mouse("mousePressed", de.x, de.y); await p.mouse("mouseReleased", de.x, de.y); await p.until(`${heading} === 'Germany'`);
});
test("touch: a tap selects and shows the name, a drag moves the map, neither does the other", phone, async ({ p, site }) => {
  await p.go(site); await tapRegion(p, "FR"); await p.until(`${heading} === 'France'`);
  need(await p.ev(`!document.getElementById('tip').hidden && document.getElementById('tip').textContent.startsWith('France')`), "no name shown");
  const v0 = await p.ev(viewBox), at = await p.ev(pointIn("DE"));
  await p.swipe(at, -50, -50);
  const v1 = await p.ev(viewBox); need(v1[0] > v0[0] && v1[1] > v0[1] && v1[2] === v0[2], `dragging: ${v0} -> ${v1}`);
  same(await p.ev(heading), "France", "dragging selected something else");
  await tapRegion(p, "DE"); await p.until(`${heading} === 'Germany'`);
});
test("touch: a pinch zooms around the fingers and doesn't select", phone, async ({ p, site }) => {
  await p.go(site); const v0 = await p.ev(viewBox), m = await p.ev(`(r => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }))(document.getElementById('map').getBoundingClientRect())`);
  const two = d => [{ x: m.x - d, y: m.y }, { x: m.x + d, y: m.y }];
  await p.touch("touchStart", two(30).slice(0, 1)); await p.touch("touchStart", two(30)); for (const d of [40, 50, 60]) await p.touch("touchMove", two(d));
  await p.touch("touchEnd", [{ id: 1, ...two(60)[1] }]); await p.touch("touchMove", [{ x: m.x - 10, y: m.y + 40 }]); await sleep(250) /* part of the gesture */; await p.touch("touchEnd", []); await p.idle();
  const v1 = await p.ev(viewBox); need(Math.abs(v0[2] / v1[2] - 2) < 0.1, `fingers twice as far apart should zoom 2x, not ${v0[2] / v1[2]}`);
  need(Math.abs((v1[0] + v1[2] / 2) - (v0[0] + v0[2] / 2)) < v0[2] * 0.05, "the middle moved away");
  same(await p.ev(heading), "Pick a country", "pinching selected something");
  await p.click("#zfit"); await p.frame(); await tapRegion(p, "FR"); await p.until(`${heading} === 'France'`);
});

// ---------- Links ----------
test("links: old style, packed, and on another map", {}, async ({ p, site }) => {
  await p.go(site, "#FR=lr&DE=cdu"); same(await choices(p), { FR: "lr", DE: "cdu" }); await p.until(`location.hash.startsWith('#p=')`);
  const packed = await p.ev(`location.hash`); need(/(^|,)cdu(,|$)/.test(picksIn(packed).list) && /(^|,)lr(,|$)/.test(picksIn(packed).list), `the link lost a pick: ${packed}`);
  await p.ev(`localStorage.clear()`); await p.go(site, packed + "&map=na"); await p.settle(title("North America")); same(await choices(p), { DE: "cdu", FR: "lr" });
});
test("links made in 2026 still open", {}, async ({ p, site }) => { // never change these: people have them
  for (const [hash, want] of [["#p=0da%2C%2C%2C%2Ccc%2C%2C%2C%2C%2Cfm", { AD: "da", AM: "cc", "AZ-NK": "fm" }], ["#map=na&p=1S0nUSUzKKdBJLE3TKSjWGUhQl5KaCwA", { AD: "da", AG: "ablp", AI: "auf", AL: "ps", "US-AK": "akdem" }]]) {
    await p.go(site, hash); same(await choices(p), want, hash); await p.ev("localStorage.clear()");
  }
});
test("links: ask before replacing your own picks, and take no for an answer", { storage: { ...EU, choices: { DE: "cdu" } } }, async ({ p, site }) => {
  await p.go(site, "#FR=ps"); await p.until(dialogOpen); await p.click("#dialog-cancel"); await p.settle();
  same(await choices(p), { DE: "cdu" }, "after No"); await p.until(`!location.hash.includes('FR=ps')`);
  await p.go(site, "#FR=ps"); await p.until(dialogOpen); await p.click("#dialog-ok"); await p.until(`(${stateOf}).choices.FR === 'ps'`); same(await choices(p), { FR: "ps" }, "after Yes");
});
test("copy link: a short link, which opens the same map for someone else", { share: true }, async ({ p, site, browser, store }) => {
  await p.go(site, "#FR=lr&US-AK=akdem&PK=pti&map=as"); await p.settle(title("Asia")); await p.until(`location.hash.includes('p=')`); await p.click("#btn-share"); await p.until(`__copied.length === 1`);
  const link = await p.ev(`__copied[0]`), id = (link.match(/^https:\/\/europepartymap\.app\/#s=([0-9A-Za-z]{8})$/) || [])[1]; need(id, `copied ${link}`);
  need(store.files.has(`s/${id}.txt`), "it wasn't saved");
  const q = await browser.page({ share: p.share });
  try { await q.go(site, "#s=" + id); await q.settle(title("Asia")); same(await choices(q), await choices(p)); same(q.errors, []); } finally { await q.close(); }
});
test("copy link while the website can't be reached: the full link", { share: () => null }, async ({ p, site }) => {
  await p.go(site, "#FR=lr"); await p.until(`location.hash.startsWith('#p=')`); await p.click("#btn-share"); await p.until(`__copied.length === 1`);
  const link = await p.ev(`__copied[0]`); need(link.startsWith("https://europepartymap.app/#p=") && picksIn(new URL(link).hash).list.endsWith("lr"), `copied ${link}`);
});
test("a short link that doesn't exist explains itself", { share: true }, async ({ p, site }) => {
  await p.go(site, "#s=AAAAAAAA", false); await p.until(dialogOpen); need(/shared map/.test(await p.ev(dialogText)), "says nothing useful"); await p.click("#dialog-ok"); await p.settle(); same(await choices(p), {});
});

// ---------- Party lists, one file per continent ----------
const lists = site => site.log.filter(x => /^\/parties/.test(x.p)).map(x => x.p.slice(9, 11));
const THREE = { DE: "cdu", GL: "ia", MX: "morena", "US-AK": "akdem", IN: "bjp", JP: "ldp" };
const go = async (p, c, name) => { await p.click(`[data-continent="${c}"]`); await p.settle(title(name)); };
const coloured = `[...(${VISIBLE}).querySelectorAll('.picked[id]')].map(e => e.id).sort().join()`;
test("picks on three continents survive reloading, picking, switching and resetting with one list loaded", { storage: { ...EU, choices: THREE } }, async ({ p, site }) => {
  await p.go(site); same(lists(site), ["eu"], "lists downloaded"); same(await choices(p), THREE); same(await p.ev(coloured), "DE,GL");
  same((await p.ev(`document.querySelector('.legend h3').textContent`)).match(/\d+/)[0], "2", "picks counted");
  await open(p, "FR"); await pick(p, "lr"); same(await choices(p), { ...THREE, FR: "lr" }, "after a pick"); await p.reload(); same(await choices(p), { ...THREE, FR: "lr" }, "after reloading");
  await p.ev(`(s => { s.focus(); s.value = 'alaska'; s.dispatchEvent(new Event('input')); })(document.getElementById('search'))`); await p.until(`/Alaska.*✓/.test(document.getElementById('search-list').textContent)`);
  await p.ev(`(s => { s.value = 'texas'; s.dispatchEvent(new Event('input')); })(document.getElementById('search'))`); need(!await p.ev(`/✓/.test(document.getElementById('search-list').textContent)`), "Texas isn't picked"); await p.ev(`document.activeElement.blur()`);
  same([...new Set(lists(site))], ["eu"], "lists downloaded by searching");
  await p.click("#btn-reset"); await p.until(dialogOpen); need(/ 3 /.test(await p.ev(dialogText)), await p.ev(dialogText)); await p.click("#dialog-ok"); const { DE, GL, ...rest } = THREE; await p.until(`!(${stateOf}).choices.DE`); same(await choices(p), rest, "after Reset Europe");
  await go(p, "as", "Asia"); same(await choices(p), rest, "in Asia"); same(await p.ev(coloured), "IN,JP"); await p.reload(); await p.settle(title("Asia")); same(await choices(p), rest, "after reloading in Asia"); need(!lists(site).includes("na"), "North America's list was downloaded");
  await go(p, "na", "North America"); same(await choices(p), rest, "in North America"); same(await p.ev(coloured), "MX,US-AK");
});
test("a region on two maps stays the same pick when the second list arrives", { storage: { ...EU, choices: { GL: "ia" } } }, async ({ p, site }) => {
  await p.go(site); await p.ev(`window.__gl = PARTIES.GL; window.__logo = ${logos}[0]`); await go(p, "na", "North America"); same(await p.ev(coloured), "GL"); await go(p, "eu", "Europe");
  need(await p.ev(`PARTIES.GL === __gl && __logo.isConnected && ${logos}[0] === __logo`), "Greenland's list or logo was replaced");
});
test("a shared pick can use North America's list while Europe's is still downloading", { storage: { ...EU, choices: { GL: "ia" } } }, async ({ p, site }) => {
  site.faults = { "logos-eu": 1500 };
  await p.go(site, "", false); await p.until(`!!document.querySelector('#map g.map-logo')`);
  await p.click('[data-continent="na"]'); await p.until(`${title("North America")} && !!${logos}[0]?.querySelector('image')`);
  need(!await p.ev("!!window.LOGOS_EU"), "Greenland waited for Europe's list");
  await p.settle();
});
test("switching to Asia and North America shows the right sidebar images and picked map logo", { height: 2000 }, async ({ p, site }) => {
  await p.go(site); await open(p, "FR"); // start using groups before either new list arrives
  for (const [c, name, id, pid] of [["as", "Asia", "JP", "ldp"], ["na", "North America", "MX", "morena"]]) {
    await go(p, c, name); await open(p, id);
    const folder = id.toLowerCase();
    const rows = await p.ev(`[...document.querySelectorAll('.party')].map(row => {
      const img = row.querySelector('.logo img');
      return [row.dataset.pid, LOGO_DATA['side/${folder}/' + row.dataset.pid], img?.complete && img.naturalWidth && img.src];
    })`);
    need(rows.length > 1, `no parties in ${id}`);
    for (const [party, file, src] of rows) {
      need(file && src && src.startsWith("data:image/"), `${id}/${party} has no decoded sidebar image`);
      const bytes = Buffer.from(await (await fetch(src)).arrayBuffer());
      const original = fs.readFileSync(path.join(root, file));
      need(bytes.equals(file.endsWith(".svg") ? Buffer.from(original.toString().replace(/\r\n/g, "\n")) : original), `wrong image for ${id}/${party}`);
    }
    await pick(p, pid);
    const [href, file] = await p.ev(`[${logos}[0]?.querySelector('image')?.getAttribute('href'), LOGO_DATA['map/${folder}/${pid}']]`);
    need(file && href === file, `wrong or missing map logo for ${id}/${pid}`);
  }
});
for (const [kind, share] of [["short", true], ["long", () => null]]) test(`a ${kind} link carries picks of continents that aren't loaded, both ways`, { share, storage: { ...EU, choices: THREE } }, async ({ p, site, browser }) => {
  await p.go(site); await p.click("#btn-share"); await p.until(`__copied.length === 1`); const hash = new URL(await p.ev(`__copied[0]`)).hash; same(hash[1] === "s", share === true, hash);
  const q = await browser.page({ share: p.share });
  try { await q.go(site, hash); same(await choices(q), THREE, "for someone else"); await go(q, "as", "Asia"); same(await q.ev(coloured), "IN,JP"); same(await choices(q), THREE, "in Asia"); same(q.errors, []); } finally { await q.close(); }
});
test("a party that no longer exists: kept until its list is there, then dropped", { storage: { ...EU, choices: { DE: "gone", GL: "gone", IN: "gone", JP: "ldp", "US-AK": "gone" } } }, async ({ p, site }) => {
  await p.go(site); await open(p, "FR"); await pick(p, "lr"); same(await choices(p), { IN: "gone", JP: "ldp", "US-AK": "gone", FR: "lr" }, "with Europe's list");
  await go(p, "as", "Asia"); same(await choices(p), { JP: "ldp", "US-AK": "gone", FR: "lr" }, "with Asia's too"); await p.until(`!/IN=/.test(location.hash)`); await go(p, "na", "North America"); same(await choices(p), { JP: "ldp", FR: "lr" }, "with all");
});
test("a link to parties that no longer exist doesn't replace your map, wherever they were", { storage: { ...EU, choices: { DE: "cdu" } } }, async ({ p, site }) => {
  for (const hash of ["#FR=gone", "#map=as&IN=gone"]) { await p.go(site, hash, false); await p.until(dialogOpen); need(/couldn't be loaded/.test(await p.ev(dialogText)), await p.ev(dialogText)); await p.click("#dialog-ok"); await p.settle(title("Europe")); same(await choices(p), { DE: "cdu" }, hash); }
});
test("dropping a stale pick while a short link is downloading leaves the link in the address", { share: async () => { await sleep(1500); return null; }, storage: { ...EU, continent: "as", choices: { IN: "gone", JP: "ldp" } } }, async ({ p, site }) => {
  await p.go(site, "#s=AbCd1234", false); await p.until(title("Asia")); await p.until(dialogOpen); await p.click("#dialog-ok"); await p.settle(); await p.idle(); same(await p.ev(`location.hash`), "#s=AbCd1234");
});
test("a party list that won't download: a message, the map you had, nothing lost, and a retry works", { storage: { ...EU, choices: THREE } }, async ({ p, site }) => {
  site.faults = { "parties-as": "drop" }; await p.go(site); await open(p, "FR"); await p.click('[data-continent="as"]'); await p.until(dialogOpen); need((await p.ev(dialogText)).includes("Asia"), "says nothing useful"); await p.click("#dialog-ok"); await p.settle(title("Europe"));
  same([await p.ev(heading), await p.ev(`document.querySelector('[data-continent].on').dataset.continent`)], ["France", "eu"]); await pick(p, "lr"); same(await choices(p), { ...THREE, FR: "lr" });
  site.faults = {}; await go(p, "as", "Asia"); same(await p.ev(coloured), "IN,JP"); await open(p, "IN"); need(await p.ev(`!!document.querySelector('.party[data-pid="bjp"].selected')`), "BJP isn't marked as the pick");
});
test("Europe's own list failing at first: tried again, and no pick is lost if it keeps failing", { storage: { ...EU, choices: THREE } }, async ({ p, site }) => {
  site.faults = { "parties-eu": "drop" }; await p.go(site, "", false); await p.until(dialogOpen); await p.click("#dialog-ok"); await p.settle(); same(await choices(p), THREE, "while it fails");
  site.faults = {}; await go(p, "eu", "Europe"); await p.until(`${coloured} === 'DE,GL'`); need(await p.ev(`document.querySelectorAll('.legend li').length > 5`), "no EP groups in the legend"); same(await choices(p), THREE);
});

// ---------- Bad connections ----------
test("logos that won't load: the map and list show letters instead, and nothing breaks", {}, async ({ p, site }) => {
  site.faults = { "/img/": "drop" }; await p.go(site); await open(p, "FR"); await pick(p, "lr");
  need(await p.ev(`${logos}.length === 1 && !!${logos}[0].querySelector('text')`), "no letters on the map");
  need(await p.ev(`!!document.querySelector('.party .logo').textContent.trim()`), "no letters in the list");
  await p.click("#btn-png"); await p.until(`__saved.length === 1`); need(!await p.ev(dialogOpen), "complained about a logo that isn't on the map");
  site.faults = {}; await p.ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`); await open(p, "FR");
  await p.until(`document.querySelector('.party .logo img')?.naturalWidth > 0`);
});
test("logo list that never arrives: letters, and picks still work", {}, async ({ p, site }) => {
  site.faults = { "logos-eu": "drop" }; await p.go(site, "", false); await p.until(`!!document.querySelector('[data-go="FR"]')`); await p.click('[data-go="FR"]'); await p.until(`!!document.querySelector('.party')`);
  await p.click(".party .pick"); await p.until(`${logos}.length === 1 && !!${logos}[0].querySelector('text')`); need(await p.ev(`!!document.querySelector('.party .logo').textContent.trim()`), "an empty square in the list");
  // Opening the continent again tries again, and then the pick gets its logo.
  site.faults = {}; await p.click('[data-continent="eu"]'); await p.settle(`!!${logos}[0].querySelector('image')`); await open(p, "FR"); need(await p.ev(`!!document.querySelector('.party .logo.has-img')`), "no logos in the list after trying again");
});
test("another continent's logo list: only downloaded there, tried again if it fails, filled in when it's late", { storage: { ...EU, choices: { IN: "bjp", MX: "morena" } } }, async ({ p, site }) => {
  const asked = () => site.log.filter(x => x.p.startsWith("/logos-")).map(x => x.p.slice(7, 9)).join(" "), drawn = tag => `${logos}.length === 1 && !!${logos}[0].querySelector('${tag}')`, inList = `!!document.querySelector('.logo.has-img')`;
  await p.go(site); same(asked(), "eu", "lists downloaded for Europe");
  // Fails: letters. Coming back tries again.
  site.faults = { "logos-as": "drop" }; await p.click('[data-continent="as"]'); await p.settle(title("Asia")); need(await p.ev(drawn("text")), "no letters without the list");
  await open(p, "IN"); need(!await p.ev(`${inList} || ${dialogOpen}`), "a logo or a message without the list");
  site.faults = {}; await p.click('[data-continent="eu"]'); await p.settle(title("Europe")); await p.click('[data-continent="as"]'); await p.settle(`${title("Asia")} && ${drawn("image")}`); await open(p, "IN"); need(await p.ev(inList), "no logos in the list after trying again");
  // Late: the pick waits without letters, and the open list's rows stay and get their logos.
  site.faults = { "logos-na": 1500 }; await p.click('[data-continent="na"]'); await p.until(title("North America")); await p.click('[data-go="MX"]'); await p.until(`!!document.querySelector('.party')`);
  need(await p.ev(`${logos}.length === 1 && !${logos}[0].firstElementChild && !${inList}`), "didn't wait for the list"); await p.ev(`window.__row = document.querySelector('.party.selected')`);
  await p.until(inList); await p.settle(drawn("image")); need(await p.ev(`__row.isConnected && __row.querySelector('.logo').classList.contains('has-img')`), "the late list replaced the rows, or left one out");
  site.faults = {}; const before = asked(); await p.click('[data-continent="as"]'); await p.settle(title("Asia")); same(asked(), before, "lists downloaded twice");
});

// ---------- Save image ----------
const saveIn = async p => { await p.click("#btn-png"); await p.until(`__saved.length && __saved[0].size`, 40000); };
const size = `(async () => { const b = await createImageBitmap(__saved[0].blob); return [__saved[0].name, b.width, b.height, __saved[0].blob.type]; })()`;
test("save image: size and name for each map", { storage: { ...EU, choices: { FR: "lr", JM: "jlp", BB: "blp", IN: "bjp" } } }, async ({ p, site }) => {
  await p.go(site); await saveIn(p); same(await p.ev(size), ["my-europe-map.png", 2520, 2145, "image/png"]);
  await p.click('[data-continent="na"]'); await p.settle(title("North America")); await p.ev(`__saved.length = 0`); await saveIn(p); same(await p.ev(size), ["my-north-america-map.png", 4933, 2440, "image/png"], "with the Caribbean inset");
  await p.click('[data-continent="as"]'); await p.settle(title("Asia")); await p.ev(`__saved.length = 0`); await saveIn(p); same(await p.ev(size), ["my-asia-map.png", 2520, 3043, "image/png"]);
});
test("save image: clicking twice makes one image, and it can be used again after", { storage: { ...EU, choices: { FR: "lr" } } }, async ({ p, site }) => {
  await p.go(site); await p.ev(`window.__made = 0; (f => { XMLSerializer.prototype.serializeToString = function (n) { __made++; return f.call(this, n); }; })(XMLSerializer.prototype.serializeToString)`);
  await p.ev(`(b => { b.click(); b.click(); b.click(); })(document.getElementById('btn-png'))`); await p.until(`__saved.length && __saved[0].size`); await p.idle();
  await p.click("#btn-png"); await p.until(`__saved.length > 1 && __saved[1].size`); await p.idle(); same(await p.ev(`[__made, __saved.length]`), [2, 2], "images made by three quick clicks and a later one");
});
test("save image: each logo file is read once, all together", {}, async ({ p, site }) => {
  // The same party in many regions, with logo files that take a while and aren't kept by the browser.
  await p.go(site, "#" + ["GB-ENG", "GB-SCT", "GB-WLS"].map(r => r + "=reform").join("&") + "&FR=lr&DE=cdu&ES=pp&PL=pis"); await p.settle();
  const n = await p.ev(`new Set(${logos}.map(g => g.querySelector('image').getAttribute('href'))).size`); need(n === 5, `${n} different logos on the map`);
  await p.cdp("Network.enable"); await p.cdp("Network.setCacheDisabled", { cacheDisabled: true }); await p.ev(`document.querySelectorAll('#map image').length`);
  // Blink keeps images already on the page in memory, so look at what the page asks for instead.
  await p.ev(`(() => { const d = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src'); window.__asked = []; window.__loaded = 0; window.__early = 0;
    Object.defineProperty(HTMLImageElement.prototype, 'src', { get: d.get, set(v) { if (/^img\\/|\\/img\\//.test(v)) { __asked.push(v); if (__loaded) __early++; this.addEventListener('load', () => __loaded++); } d.set.call(this, v); } }); })()`);
  await saveIn(p); const [asked, after] = await p.ev(`[__asked, __early]`);
  same([asked.length, new Set(asked).size], [5, 5], "logos read"); same(after, 0, "logos only asked for after another had arrived");
});
test("save image: shows the map as it was when clicked, whatever happens meanwhile", { storage: { ...EU, choices: { FR: "lr", IN: "bjp" } } }, async ({ p, site }) => {
  await p.go(site); await p.click('[data-continent="as"]'); await p.settle(title("Asia")); await p.click('[data-continent="eu"]'); await p.settle(title("Europe"));
  await saveIn(p); const want = await p.ev(`(async () => { window.__text = async b => { const h = await crypto.subtle.digest('SHA-1', await b.arrayBuffer()); return [...new Uint8Array(h)].join(); }; return [__saved[0].name, __saved[0].size]; })()`);
  await p.ev(`__saved.length = 0; window.__titles = []; (f => { CanvasRenderingContext2D.prototype.fillText = function (t, ...a) { __titles.push(t); return f.call(this, t, ...a); }; })(CanvasRenderingContext2D.prototype.fillText);
    document.getElementById('btn-png').click(); document.querySelector('[data-continent="as"]').click(); document.querySelector('[data-mode="ep"]').click();`);
  await p.until(`__saved.length && __saved[0].size`); const [name, titles, dims] = await p.ev(`(async () => [__saved[0].name, __titles, (b => [b.width, b.height])(await createImageBitmap(__saved[0].blob))])()`);
  same([name, dims, titles.includes("My Europe Party Map"), titles.includes("Coloured by party"), titles.filter(t => /  1$/.test(t)).length], [want[0], [2520, 2145], true, true, 1], "after switching to Asia and EP colours");
});
test("save image: a logo still loading is waited for", {}, async ({ p, site }) => {
  await p.go(site); await open(p, "FR"); site.faults = { "/img/": 600 };
  await p.ev(`window.__drawn = 0; (f => { XMLSerializer.prototype.serializeToString = function (n) { __drawn = n.querySelectorAll('image').length; return f.call(this, n); }; })(XMLSerializer.prototype.serializeToString);
    document.querySelector('.party[data-pid="lr"] .pick').click(); document.getElementById('btn-png').click()`);
  await p.until(`__saved.length && __saved[0].size`); same(await p.ev(`__drawn`), 1, "logos in the image");
});
test("save image: logos that can't be read are left out and mentioned", { storage: { ...EU, choices: { FR: "lr", DE: "cdu" } } }, async ({ p, site }) => {
  await p.go(site); await p.ev(`HTMLCanvasElement.prototype.toDataURL = function () { throw new DOMException('tainted', 'SecurityError'); }`); await p.click("#btn-png"); await p.until(`__saved.length === 1`); await p.until(dialogOpen);
  need((await p.ev(dialogText)).startsWith("2 logos couldn't be included"), await p.ev(dialogText));
});
test("save image: a phone that refuses a big canvas gets a smaller one", { storage: { ...EU, choices: { FR: "lr" } } }, async ({ p, site }) => {
  await p.go(site); await p.ev(`(f => { HTMLCanvasElement.prototype.toBlob = function (cb, ...a) { return this.width * this.height > 4e6 ? cb(null) : f.call(this, cb, ...a); }; })(HTMLCanvasElement.prototype.toBlob)`);
  await saveIn(p); const [, w, h] = await p.ev(size); need(w * h <= 4e6 && Math.abs(w / h - 2520 / 2145) < 0.002, `${w}x${h}`); need(!await p.ev(dialogOpen), "complained");
});
test("save image: says so when it can't be made, and can be tried again", { storage: { ...EU, choices: { FR: "lr" } } }, async ({ p, site }) => {
  await p.go(site); await p.ev(`window.__f = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function (cb) { cb(null); }`); await p.click("#btn-png"); await p.until(dialogOpen);
  need(/couldn't be made/.test(await p.ev(dialogText)), await p.ev(dialogText)); await p.click("#dialog-ok"); await p.ev(`HTMLCanvasElement.prototype.toBlob = __f`); await saveIn(p);
  await p.ev(`__saved.length = 0; window.__g = XMLSerializer.prototype.serializeToString; XMLSerializer.prototype.serializeToString = () => '<svg'`); await p.click("#btn-png"); await p.until(dialogOpen); await p.click("#dialog-ok");
  await p.ev(`XMLSerializer.prototype.serializeToString = __g`); await saveIn(p);
});

// ---------- The picks as a list ----------
test("the hidden list names every pick, on every map, also after reloading", {}, async ({ p, site }) => {
  const list = `document.getElementById('selected-parties').innerText.replace(/\\s+/g, ' ').trim()`, items = `[...document.querySelectorAll('#selected-parties li')].map(li => li.textContent)`;
  await p.go(site); same(await p.ev(list), "Selected parties: 0 No party is selected yet.");
  await p.go(site, "#map=eu&GB-SCT=snp"); await open(p, "FR"); await pick(p, "lr"); await go(p, "as", "Asia"); await open(p, "JP"); await pick(p, "ldp");
  const said = await p.ev(items); same(said.length, 3); need(/^Japan: Liberal Democratic Party/.test(said[0]) && said.some(t => /^France: The Republicans \(LR\).*European People's Party/.test(t)) && said.some(t => /^Scotland, United Kingdom: Scottish National Party/.test(t)), said.join(" | "));
  await go(p, "eu", "Europe"); await p.reload(); need(!await p.ev("!!(window.PARTIES_LOADED || {}).as"), "Asia's list was downloaded");
  same((await p.ev(items)).slice().sort(), said.slice().sort(), "after reloading"); need(/On the map on screen \(Europe\): 2 .*On other maps: 1 Japan/.test(await p.ev(list)), await p.ev(list));
  await p.click("#btn-regions"); await p.settle(); need((await p.ev(items)).some(t => /^Scotland, United Kingdom: Scottish National Party/.test(t)), "Scotland's pick is gone with Regions off");
  same(await p.ev(`(r => [r.width <= 1, r.height <= 1, document.documentElement.scrollHeight <= innerHeight])(document.getElementById('selected-parties').getBoundingClientRect())`), [true, true, true], "it can be seen");
});
test("the hidden list: a link to a continent that isn't downloaded, and clearing a pick", {}, async ({ p, site }) => {
  const items = `[...document.querySelectorAll('#selected-parties li')].map(li => li.textContent)`;
  await p.go(site, "#map=eu&JP=ldp&FR=lr"); same((await p.ev(items)).map(t => t.split(".")[0]), ["France: The Republicans (LR)", "Japan: ldp"]);
  await open(p, "FR"); await p.click("#clear-pick"); await p.settle(); same(await p.ev(items), ["Japan: ldp"]);
  await go(p, "as", "Asia"); need(/^Japan: Liberal Democratic Party/.test((await p.ev(items))[0]), "still a code in Asia");
});
// ---------- Opened from the disk ----------
test("opened as a file: map, picks, logos and image work", { share: true }, async ({ p }) => {
  await p.go(pathToFileURL(path.join(root, "index.html")).href); await open(p, "FR"); await pick(p, "lr");
  await p.until(`document.querySelector('.party .logo img')?.naturalWidth > 0`);
  need(await p.ev(`!!${logos}[0].querySelector('image')`), "no logo on the map"); await p.click('[data-continent="na"]'); await p.settle(title("North America")); await p.click('[data-continent="eu"]'); await p.settle(title("Europe"));
  await p.click("#btn-share"); await p.until(`__copied.length === 1`); need(/#s=\w{8}$/.test(await p.ev(`__copied[0]`)), "no short link");
  // (Chrome won't let a page on the disk read its own loose logo files, so the image does without and says so.)
  await p.click("#btn-png"); await p.until(`__saved.length === 1`); await p.until(dialogOpen); need(/update-logos/.test(await p.ev(dialogText)), await p.ev(dialogText));
});

// ---------- Bugs found in December 2026 (awaited: the fix isn't merged yet) ----------
test("Asia, Regions off, opened by a link: Pakistan shows its pick and its national parties", {}, async ({ p, site }) => {
  await p.go(site, "#map=as&sub=0&PK=pti"); await p.settle(title("Asia"));
  need(await p.ev(`(${VISIBLE}).querySelector('[id="PK"]').classList.contains('picked')`), "Pakistan isn't coloured"); same(await p.ev(`${logos}.length`), 1, "logos");
  const at = await p.ev(pointIn("PK")); await p.mouse("mousePressed", at.x, at.y); await p.mouse("mouseReleased", at.x, at.y); await p.settle(`${heading} === 'Pakistan'`);
  const missing = await p.ev(`(e => (e.parties || e).map(x => x.id).filter(id => !document.querySelector('.party[data-pid="' + id + '"]')))(PARTIES.PK)`); same(missing, [], "national parties not listed");
  need(await p.ev(`!!document.querySelector('.party[data-pid="pti"].selected')`), "PTI isn't marked as the pick");
});
test("a short link opened offline stays in the address", { share: () => null }, async ({ p, site }) => {
  await p.go(site, "#s=AbCd1234", false); await p.until(dialogOpen); await p.click("#dialog-ok"); await p.settle(); await p.idle(); same(await p.ev(`location.hash`), "#s=AbCd1234");
});
test("copy link straight after a pick has that pick", { share: true }, async ({ p, site, store }) => {
  await p.go(site); await open(p, "FR"); await pick(p, "ps");
  await p.ev(`document.querySelector('.party[data-pid="lr"] .pick').click(); document.getElementById('btn-share').click()`, true); await p.until(`__copied.length === 1`);
  const saved = store.files.get(`s/${(await p.ev(`__copied[0]`)).split("#s=")[1]}.txt`); need(saved, "nothing was saved"); same(picksIn(saved).list.replace(/^,+/, ""), "lr", "the pick in the link");
});
test("a link with the same picks but another map switches without asking", { storage: { ...EU, choices: { FR: "lr" } } }, async ({ p, site }) => {
  await p.go(site, "#map=na&FR=lr"); await p.settle(title("North America")); need(!await p.ev(dialogOpen), "it asked"); same(await choices(p), { FR: "lr" });
});
test("Asia fails to download with Regions off: you stay where you were", { storage: { ...EU, regions: false } }, async ({ p, site }) => {
  await p.go(site); site.faults = { "map-as-countries.js": "drop" }; await p.click('[data-continent="as"]'); await p.until(dialogOpen); await p.click("#dialog-ok"); await p.settle();
  same(await p.ev(`[document.title, document.getElementById('btn-regions').textContent, (${stateOf}).regions, !!(${VISIBLE}).querySelector('[id="GB-SCT"]'), document.querySelector('[data-continent].on').dataset.continent]`), ["Europe Party Map", "Regions: off", false, false, "eu"]);
});
test("a touch the page never sees end doesn't spoil the next tap", phone, async ({ p, site }) => {
  await p.go(site); const at = await p.ev(pointIn("DE"));
  await p.ev(`document.elementFromPoint(${at.x}, ${at.y}).dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', pointerId: 77, clientX: ${at.x}, clientY: ${at.y}, bubbles: true, button: 0 })); window.dispatchEvent(new Event('blur'))`);
  await tapRegion(p, "FR"); await p.until(`${heading} === 'France'`);
});
test("three fingers, one lifted: the map doesn't jump", phone, async ({ p, site }) => {
  await p.go(site); const m = await p.ev(`(r => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }))(document.getElementById('map').getBoundingClientRect())`);
  const f = [{ id: 0, x: m.x - 80, y: m.y - 60 }, { id: 1, x: m.x + 20, y: m.y }, { id: 2, x: m.x + 60, y: m.y + 80 }], near = d => f.map(a => ({ ...a, x: a.x + d }));
  await p.touch("touchStart", f.slice(0, 1)); await p.touch("touchStart", f.slice(0, 2)); await p.touch("touchStart", f); await p.touch("touchMove", near(1)); await p.frame(); const v0 = await p.ev(viewBox);
  await p.touch("touchEnd", near(1).slice(0, 1)); await p.touch("touchMove", near(2).slice(1)); await p.frame(); const v1 = await p.ev(viewBox); await p.touch("touchEnd", []);
  need(Math.abs(v1[2] / v0[2] - 1) < 0.05 && Math.abs(v1[0] - v0[0]) < v0[2] * 0.03 && Math.abs(v1[1] - v0[1]) < v0[2] * 0.03, `the view jumped: ${v0.map(Math.round)} -> ${v1.map(Math.round)}`);
});
test("a map logo that failed to load is tried again on the next pick", {}, async ({ p, site }) => {
  await p.go(site); await open(p, "FR"); site.faults = { "/img/": "drop" }; await pick(p, "lr"); need(await p.ev(`!!${logos}[0].querySelector('text')`), "it loaded anyway");
  site.faults = {}; await p.click("#clear-pick"); await p.settle(); await pick(p, "lr"); need(await p.ev(`!!${logos}[0].querySelector('image')`), "still letters");
});
test("two messages at once are both shown", { share: () => null }, async ({ p, site }) => {
  site.faults = { "map-as.js": "drop" }; await p.go(site, "#s=AbCd1234", false); await p.until(dialogOpen); await p.click('[data-continent="as"]');
  await when(() => site.log.some(x => x.p.includes("map-as.js")), "asking for Asia"); await p.idle();
  const seen = []; for (let i = 0; i < 2; i++) { await p.until(dialogOpen); seen.push(await p.ev(dialogText)); await p.click("#dialog-ok"); await p.idle(); }
  need(seen.some(t => /shared map/.test(t)) && seen.some(t => /Asia/.test(t)), `only saw: ${seen.join(" | ")}`);
});
test("small places are announced by name, not by code", {}, async ({ p, site }) => {
  await p.go(site); await p.click('[data-continent="as"]'); await p.settle(title("Asia"));
  const labels = await p.ev(`[...(${VISIBLE}).querySelectorAll('[tabindex="0"]')].map(e => [e.id || e.dataset.for, e.getAttribute('aria-label')])`); need(labels.length > 50, "nothing to reach with Tab");
  same(Object.fromEntries(labels).SG, "Singapore"); same(labels.filter(([id, l]) => !l || l === id), [], "announced by code");
});

// ---------- Run ----------
const started = Date.now(), browser = await launch(), store = await startStore(), { handler } = await shareApi(store);
console.log(`${browser.version}, ${root}`);
const results = { main: [0, 0], awaited: [0, 0] }; // [passed, failed]
const chosen = tests.filter(t => !opts.only || t.name.toLowerCase().includes(String(opts.only).toLowerCase()));
for (const t of chosen) { // one at a time, all in the same Chrome
  const site = await serve(root), { share, ...look } = t.look;
  let p, error = null;
  try {
    p = await browser.page({ ...look, share: share === true ? r => call(handler, r) : share });
    await t.fn({ p, site, browser, store });
    if (p.errors.length) error = `errors on the page:\n${p.errors.join("\n")}`;
    else if (p.outside.length) error = `tried to reach the internet: ${p.outside.join(", ")}`;
    else if (site.log.some(x => x.status === 404)) error = `asked for files that don't exist: ${site.log.filter(x => x.status === 404).map(x => x.p).join(", ")}`;
  } catch (e) { error = e.message; }
  if (p) await p.close().catch(() => {});
  await site.close();
  results[t.group][error ? 1 : 0]++;
  if (t.group === "main") console.log(error ? "FAIL" : "ok  ", t.name, error ? `\n       ${error}` : "");
  else console.log(error ? "wait" : "DONE", `[expected to fail] ${t.name}`, error ? `\n       ${error.split("\n")[0]}` : "  <- fixed: change awaited() to test()");
}
await browser.close(); await store.close();
const [ok, failed] = results.main, [done, waiting] = results.awaited;
console.log(`\n${failed ? `${failed} FAILED, ` : ""}${ok} passed; of those waiting for a fix, ${done} work now and ${waiting} still fail (${((Date.now() - started) / 1000).toFixed(1)} s)`);
if (!chosen.length) { console.log("no test has that name"); process.exitCode = 1; }
process.exitCode = failed || (opts.strict && waiting) || !chosen.length ? 1 : 0;
