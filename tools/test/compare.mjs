// node tools/test/compare.mjs <oldSite> [newSite] [--tolerance=0.5] [--images[=folder]] [--maps-only] [--only=words]
// Same picks in two copies of the site -> same map? Then runs the behaviour tests on the new one.
//   --tolerance  how far (in map units) a logo may sit from its old place, or differ in size; 0 by default
//   --images     also saves both maps as images and compares every pixel (writes the PNGs to the folder)
//                (with the old site's logos in both, so that a logo improved on purpose isn't a difference)
//   --maps-only  leaves out the behaviour tests
//   --only       just the comparisons whose name contains these words, e.g. --only="same image picks#0 eu"
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { args, launch, need, same, serve, VISIBLE } from "./browser.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const { opts, rest } = args();
if (!rest.length) { console.error("Which copy of the old site? node tools/test/compare.mjs <oldSite> [newSite]"); process.exit(2); }
const roots = [rest[0], rest[1] || path.join(here, "..", "..")];
const tolerance = Number(opts.tolerance || 0);
need(tolerance >= 0, "--tolerance must be a number");
for (const r of roots) need(fs.existsSync(path.join(r, "index.html")), `no site in ${r}`);

// Everything drawn: each shape's colour, each logo's place, and the counts beside the map.
const DUMP = `(() => { const svg = ${VISIBLE};
  const shapes = {}; svg.querySelectorAll('.region,.micro').forEach(e => { const k = e.id || e.dataset.for, c = getComputedStyle(e); shapes[k] = (shapes[k] || '') + '|' + c.fill + ' ' + c.stroke + (e.classList.contains('picked') ? '*' : ''); });
  const logos = [...svg.querySelectorAll('g.map-logo')].map(e => { const c = e.firstElementChild; if (!c) return { kind: 'empty', n: [] };
    return { kind: c.tagName + ' ' + (c.tagName === 'image' ? '' : c.textContent + ' ' + c.getAttribute('fill')), n: ['x', 'y', 'width', 'height', 'font-size'].map(a => +c.getAttribute(a) || 0) }; });
  return { title: document.title, viewBox: svg.getAttribute('viewBox'), shapes, logos, legend: document.getElementById('legend').textContent, foot: document.querySelector('.sb-foot').textContent.replace(/\\s+/g, ' ') }; })()`;
// Pairs every old logo with the nearest new one of the same kind.
function logoDiff(a, b) {
  const left = [...b], far = [];
  let worst = 0;
  a.forEach(l => {
    let best = -1, d = Infinity;
    left.forEach((m, i) => { if (m.kind !== l.kind) return; const e = Math.max(...l.n.map((v, j) => Math.abs(v - m.n[j]))); if (e < d) { d = e; best = i; } });
    if (best < 0) { far.push(`${l.kind} at ${l.n.slice(0, 2)}: gone`); return; }
    left.splice(best, 1); worst = Math.max(worst, d);
    if (d > tolerance + 1e-6) far.push(`${l.kind.trim()} at ${l.n.slice(0, 2).map(v => v.toFixed(1))}: off by ${d.toFixed(3)}`);
  });
  left.forEach(m => far.push(`${m.kind} at ${m.n.slice(0, 2)}: new`));
  return { far, worst };
}
function difference(a, b) {
  const out = [];
  for (const k of ["title", "viewBox", "legend", "foot"]) if (a[k] !== b[k]) out.push(`${k}: "${a[k]}" -> "${b[k]}"`);
  const ids = new Set([...Object.keys(a.shapes), ...Object.keys(b.shapes)]), off = [...ids].filter(i => a.shapes[i] !== b.shapes[i]);
  if (off.length) out.push(`${off.length} regions differ, e.g. ${off.slice(0, 3).map(i => `${i} ${a.shapes[i]} -> ${b.shapes[i]}`).join("; ")}`);
  const l = logoDiff(a.logos, b.logos);
  if (l.far.length) out.push(`${l.far.length} logos differ, e.g. ${l.far.slice(0, 4).join("; ")}`);
  return { out, worst: l.worst };
}

// The one difference there should be: with Regions off, Asia now shows the pick in Pakistan, which the
// original left blank by mistake. Exactly that and nothing else: Pakistan goes from plain to picked, with
// one more logo, and one more pick is counted.
function onlyPakistan(a, b) {
  const picked = d => /\*$/.test(d.shapes.PK), total = d => +d.legend.match(/· (\d+)/)[1];
  need(!picked(a) && picked(b), `Pakistan should go from plain to picked: ${a.shapes.PK} -> ${b.shapes.PK}`);
  same([b.logos.length, total(b)], [a.logos.length + 1, total(a) + 1], "logos and picks counted");
  const l = logoDiff(a.logos, b.logos); same(l.far.length, 1, `logos that differ (${l.far.slice(0, 4).join("; ")})`); need(/: new$/.test(l.far[0]), l.far[0]);
  const rest = d => ({ ...d, shapes: { ...d.shapes, PK: "" }, logos: [], legend: "", foot: "" });
  return difference(rest(a), rest(b)).out;
}
const PAKISTAN = /^PK(-|$)/, withoutPakistan = c => Object.fromEntries(Object.entries(c).filter(([id]) => !PAKISTAN.test(id)));

const started = Date.now(), browser = await launch(), sites = [await serve(roots[0]), await serve(roots[1])], imageSites = [sites[0], await serve(roots[1], { logos: roots[0] })];
let bad = 0, compared = 0;
const report = (good, name, extra = "") => { compared++; console.log(good ? "ok  " : "FAIL", name, extra); if (!good) bad++; };
const wanted = name => !opts.only || name.replace(/ +/g, " ").includes(opts.only);

// Picks: party number k of each region (or its country), for every region of every map.
const chooser = await browser.page();
await chooser.go(sites[0]);
await chooser.ev(`(async () => { for (const f of ['map-svg-countries.js','na-map-svg.js','na-map-svg-countries.js','asia-map-svg.js','asia-map-svg-countries.js','parties-na.js','parties-as.js'])
  await new Promise(r => { const e = document.createElement('script'); e.src = f; e.onload = e.onerror = r; document.head.append(e); }); })()`);
const picks = k => chooser.ev(`(() => { const c = {};
  for (const g of ['MAP_SVG','MAP_SVG_COUNTRIES','MAP_SVG_NA','MAP_SVG_NA_COUNTRIES','MAP_SVG_ASIA','MAP_SVG_ASIA_COUNTRIES']) { const d = document.createElement('div'); d.innerHTML = window[g];
    d.querySelectorAll('path.region').forEach(p => { const e = PARTIES[p.id] || PARTIES[p.dataset.group], l = e && (e.parties || e); if (l && l.length) c[p.id] = l[${k} % l.length].id; }); }
  return c; })()`);
const TITLE = { eu: "Europe", na: "North America", as: "Asia" };
const shown = continent => `document.title === '${TITLE[continent]} Party Map' && document.querySelectorAll('#map .picked').length > 0`;
const jobs = [];
for (const k of [0, 3]) {
  const choices = await picks(k);
  need(Object.keys(choices).length > 200, "too few picks to compare anything");
  for (const continent of ["eu", "na", "as"]) for (const regions of [true, false]) for (const mode of ["party", "ep"]) for (const pk of continent === "as" && !regions ? ["without Pakistan", "with Pakistan"] : [""])
    jobs.push(async () => {
      const dark = !!k, name = `picks#${k} ${continent} regions=${regions} ${mode}${dark ? " dark" : ""} ${pk}`;
      if (!wanted(`same map ${name}`)) return;
      try {
        const seen = [];
        for (const site of sites) {
          const page = await browser.page({ dark, storage: { choices: pk === "without Pakistan" ? withoutPakistan(choices) : choices, mode, showLogos: true, continent, regions } });
          try {
            await page.go(site, "", shown(continent));
            // Looked at until it stays the same, so a slow computer isn't taken for a difference.
            let d = null, before;
            for (const end = Date.now() + 60000; !d || JSON.stringify(d) !== before;) { need(Date.now() < end, "the map never stopped changing"); before = JSON.stringify(d); await page.idle(); d = await page.ev(DUMP); }
            need(!page.errors.length, `page errors: ${page.errors.join("; ")}`);
            seen.push(d);
          } finally { await page.close(); }
        }
        if (pk === "with Pakistan") { const out = onlyPakistan(...seen); return report(!out.length, `same map   ${name}`, out.length ? `\n       ${out.join("\n       ")}` : "only Pakistan's pick is new, as intended"); }
        const { out, worst } = difference(...seen);
        report(!out.length, `same map   ${name}`, out.length ? `\n       ${out.join("\n       ")}` : `${Object.keys(seen[0].shapes).length} regions, ${seen[0].logos.length} logos${worst ? `, furthest ${worst.toFixed(4)}` : ""}`);
      } catch (e) { report(false, `same map   ${name}`, e.message); }
    });
  // The saved image, once per map (and in both themes and colour modes along the way).
  if (opts.images) for (const [continent, regions] of [["eu", true], ["na", true], ["as", true], ["eu", false], ["na", false], ["as", false]]) jobs.push(async () => {
    const dark = !!k, mode = k ? "ep" : "party", name = `picks#${k} ${continent} regions=${regions} ${mode}${dark ? " dark" : ""}`;
    if (!wanted(`same image ${name}`)) return;
    try {
      // Chrome doesn't always smooth the edge of a shape the same way twice (the same page differs from
      // itself by about 0.01% of its pixels), so up to 5 tries may be needed for two equal pictures.
      const seen = [[], []];
      let d = null, tries = 0;
      while (tries < 5 && !(d && d.same && !d.changed)) {
        tries++;
        for (const i of [0, 1]) seen[i].push(await savedImage(imageSites[i], { dark, storage: { choices: continent === "as" && !regions ? withoutPakistan(choices) : choices, mode, showLogos: true, continent, regions } }));
        for (const a of seen[0]) for (const b of seen[1]) if (a === seen[0][tries - 1] || b === seen[1][tries - 1]) {
          const e = await comparePNG([a, b]);
          if (!d || !e.same || e.changed < d.changed) d = e;
        }
        if (!d.same) break;
      }
      const [a, b] = seen.map(s => s[0]);
      if (typeof opts.images === "string") { fs.mkdirSync(opts.images, { recursive: true }); [a, b].forEach((s, i) => fs.writeFileSync(path.join(opts.images, `${continent}${regions ? "" : "-countries"}-${mode}-${i ? "new" : "old"}.png`), Buffer.from(s.png.split(",")[1], "base64"))); }
      report(a.name === b.name && d.same && !d.changed, `same image ${name}`,
        `${a.name} ${d.size}, ${d.changed} of ${d.pixels} pixels differ${d.changed ? ` (most by ${d.most} of 255, within ${d.where})` : ""}, ${tries} ${tries === 1 ? "try" : "tries"}, ${a.ms} ms -> ${b.ms} ms`);
    } catch (e) { report(false, `same image ${name}`, e.message); }
  });
}
async function savedImage(site, look) {
  const page = await browser.page(look);
  try {
    await page.go(site, "", shown(look.storage.continent));
    // (Timed inside the page, from the click to the finished file.)
    return await page.ev(`(async () => { const t = performance.now(); document.getElementById('btn-png').click();
      while (!__saved.length) { if (performance.now() - t > 100000) throw new Error('no image after 100 seconds'); await new Promise(r => setTimeout(r, 5)); }
      const ms = Math.round(performance.now() - t), f = __saved[0]; await f.ready;
      return { ms, name: f.name, png: await new Promise(r => { const d = new FileReader(); d.onload = () => r(d.result); d.readAsDataURL(f.blob); }) }; })()`);
  } finally { await page.close(); }
}
// Lets Chrome read both images and count the pixels that differ.
async function comparePNG(two) {
  const page = await browser.page();
  try {
    return await page.ev(`(async (a, b) => { const read = async s => { const i = new Image(); i.src = s; await i.decode(); const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(i, 0, 0); return g.getImageData(0, 0, c.width, c.height); };
      const x = await read(a), y = await read(b), size = x.width + 'x' + x.height;
      if (x.width !== y.width || x.height !== y.height) return { same: false, size: size + ' -> ' + y.width + 'x' + y.height, changed: -1, pixels: 0, most: 0 };
      const p = new Uint32Array(x.data.buffer), q = new Uint32Array(y.data.buffer); let changed = 0, most = 0, x0 = 1e9, y0 = 1e9, x1 = 0, y1 = 0;
      for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) { changed++; const u = i % x.width, v = i / x.width | 0; x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v); for (let j = 0; j < 4; j++) most = Math.max(most, Math.abs(x.data[i * 4 + j] - y.data[i * 4 + j])); }
      return { same: true, size, changed, pixels: p.length, most, where: [x0, y0, x1, y1].join(',') }; })(${JSON.stringify(two[0].png)}, ${JSON.stringify(two[1].png)})`);
  } finally { await page.close(); }
}
for (const job of jobs) await job(); // one at a time
await chooser.close();
await browser.close();
for (const s of new Set([...sites, ...imageSites])) await s.close();
if (!compared) { bad++; console.log("no comparison has that name"); }
console.log(`${bad ? `\n${bad} of ${compared} comparisons FAILED` : `\nall ${compared} comparisons match`} (${((Date.now() - started) / 1000).toFixed(1)} s)`);

if (!opts["maps-only"]) {
  const r = spawnSync(process.execPath, [path.join(here, "behaviour.mjs"), roots[1]], { stdio: "inherit" });
  if (r.status !== 0) bad++;
}
process.exitCode = bad ? 1 : 0;
