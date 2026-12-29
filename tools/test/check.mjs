// node tools/test/check.mjs      Quick checks of the site's files: no browser, no old copy, no internet.
// Runs in every deploy, after prepare. Doesn't take prepare's word for anything: it works it out again.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { CONTINENTS, keysByContinent } from "../continents.mjs";
import { MERGED, mergeRegions } from "../merge-regions.mjs";
import { headersFor, need, same } from "./browser.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// (Text files may have Windows line endings on a Windows computer; the deploy has none.)
const read = f => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n");
const exists = f => fs.existsSync(path.join(root, f));
const sha1 = d => crypto.createHash("sha1").update(d).digest("hex").slice(0, 12);
const globals = (...files) => { const c = { window: {} }; vm.createContext(c); files.forEach(f => vm.runInContext(read(f), c, { filename: f })); return c.window; };
let bad = 0;
function check(name, fn) { try { const said = fn(); console.log("ok  ", name, said || ""); } catch (e) { bad++; console.log("FAIL", name, "\n      ", e.message); } }
const list = (l, what) => need(!l.length, `${l.length} ${what}: ${l.slice(0, 8).join(", ")}`);

const html = read("index.html"), src = fs.readdirSync(path.join(root, "src")).filter(f => f.endsWith(".js")).sort(), vercel = JSON.parse(read("vercel.json")), pkg = JSON.parse(read("package.json"));
const { LOGO_DATA, LOGO_LIGHT } = globals("logo-data.js"), { PARTIES, EP_GROUPS } = globals("parties.js"), INDEX = globals("regions.js").REGION_INDEX;
const MAPS = {
  eu: ["map-eu.js", "MAP_SVG", "map-svg.js"], na: ["map-na.js", "MAP_SVG_NA", "na-map-svg.js"], as: ["map-as.js", "MAP_SVG_ASIA", "asia-map-svg.js"],
  euC: ["map-eu-countries.js", "MAP_SVG_COUNTRIES", "map-svg-countries.js"], naC: ["map-na-countries.js", "MAP_SVG_NA_COUNTRIES", "na-map-svg-countries.js"],
  asC: ["map-as-countries.js", "MAP_SVG_ASIA_COUNTRIES", "asia-map-svg-countries.js"]
};

check("app.js is src/ put together, and has no syntax errors", () => {
  const app = read("app.js"), lines = app.split("\n"); let at = 1, left = 0; // (line 0 says that it's generated)
  for (const f of src) read("src/" + f).replace(/\n$/, "").split("\n").forEach((l, i) => {
    if (l === lines[at]) at++;
    else { need(/^\s*\/\//.test(l), `src/${f}:${i + 1} isn't in app.js, or not in this order. Run: node tools/prepare.mjs`); left++; }
  });
  same(lines.slice(at), [""], "app.js has more than src/");
  new vm.Script(app, { filename: "app.js" });
  return `${src.length} files, ${left} comment lines left out`;
});
check("every script and style in index.html exists and carries the stamp of its contents", () => {
  const refs = [...html.matchAll(/(?:src|href)="([^":]+\.(?:js|css))(\?v=(\w+))?"/g)];
  need(refs.length >= 11, `only ${refs.length} found`);
  for (const [, f, , v] of refs) { need(exists(f), `${f} doesn't exist`); need(v, `${f} has no stamp`); same(v, sha1(read(f)), `stamp of ${f}`); }
  for (const [, f] of html.matchAll(/(?:src|href)="([^":?]+)"/g)) need(exists(f), `${f} doesn't exist`);
  return `${refs.length} stamps`;
});
check("maps are found by the page", () => {
  const app = read("app.js"); // meta names and files must match between the page and the code
  for (const [, meta, file] of app.matchAll(/meta: "([\w-]+)"[^}]*?file: "([\w.-]+)"/g)) need(html.includes(`name="${meta}" data-src="${file}?v=`), `no <meta name="${meta}"> for ${file}`);
});
check("compact maps restore every path and all other SVG markup exactly", () => {
  let paths = 0;
  for (const [key, [file, name, source]] of Object.entries(MAPS)) {
    const svg = mergeRegions(key, globals(source)[name]);
    // Identical strings include every d exactly as ringsOf and the browser read it.
    need(globals(file)[name] === svg, `${file} differs from ${source}`);
    paths += svg.match(/<path\b/g).length;
  }
  return `${paths} paths`;
});
check("merged places: all their outlines are in the country's, and no party id means two parties", () => {
  const said = [], at = (svg, id, a) => ((svg.match(new RegExp(`<path\\b[^>]*\\sid="${id}"[^>]*>`)) || [""])[0].match(new RegExp(`\\s${a}="([^"]*)"`)) || [])[1];
  for (const [key, merges] of Object.entries(MERGED)) for (const { into, places, parties } of merges) {
    const [file, name, source] = MAPS[key], before = globals(source)[name], after = globals(file)[name], drawn = places.filter(id => at(before, id, "d"));
    same(at(after, into, "d"), [into, ...drawn].map(id => at(before, id, "d")).join(""), `outline of ${into}`);
    list(places.filter(id => new RegExp(`="${id}"`).test(after)), `still on ${key} by themselves`);
    const names = new Map(); // (A country's own regions share party objects, or list the same party twice.)
    for (const k of at(before, into, "data-members").split(" ")) for (const p of (PARTIES[k] || {}).parties || PARTIES[k] || []) names.set(p.id, p.name);
    if (parties) for (const k of drawn) for (const p of (PARTIES[k] || {}).parties || PARTIES[k] || []) { need(!names.has(p.id) || names.get(p.id) === p.name, `${k}/${p.id} is also ${names.get(p.id)} in ${into}`); names.set(p.id, p.name); }
    said.push(`${into} + ${drawn.join(" ")}`);
  }
  return said.join(", ");
});
check("regions.js lists exactly the regions drawn on each map", () => {
  let n = 0;
  for (const [key, [file, name]] of Object.entries(MAPS)) {
    const want = {}, at = (tag, a) => ((tag.match(new RegExp(`\\s${a}="([^"]*)"`)) || [])[1] || "").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    for (const [tag] of globals(file)[name].matchAll(/<path\b[^>]*>/g)) if (/\bregion\b/.test(at(tag, "class"))) want[at(tag, "id")] = [at(tag, "data-name"), at(tag, "data-group") || at(tag, "id"), at(tag, "data-members")].join("|");
    const got = Object.fromEntries(INDEX[key].map(([id, nm, group, members]) => [id, [nm, group || id, members || ""].join("|")]));
    same(Object.keys(got).sort(), Object.keys(want).sort(), key); for (const id in want) same(got[id], want[id], `${key} ${id}`); n += Object.keys(want).length;
  }
  return `${n} regions`;
});
check("parties: usable ids, a name and a colour, no id twice in a list", () => {
  let n = 0; const seen = new Set();
  for (const [key, e] of Object.entries(PARTIES)) {
    need(/^[A-Z][A-Z0-9-]{0,9}$/.test(key), `region ${key} can't be put in a link`);
    const ids = new Set();
    for (const p of e.parties || e) {
      n++; seen.add(key); const who = `${key}/${p.id}`;
      need(/^[\w\u00C0-\u024F-]{1,40}$/.test(p.id), `${who}: this id can't be shared (see api/share.js)`); need(!ids.has(p.id), `${who} is listed twice`); ids.add(p.id);
      need(p.name, `${who} has no name`); need(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(p.color), `${who} has the colour ${p.color}`);
      for (const k of [].concat(p.ep || [])) need(EP_GROUPS[k], `${who} is in the unknown group ${k}`);
    }
  }
  need(n > 1500, `only ${n} parties`); return `${n} parties in ${seen.size} regions`;
});
// Party lists by continent (tools/build-parties.mjs). The page always has Europe's, then adds the others in any order.
const listsOf = e => e.parties || e, FILES = { eu: "parties-eu.js", na: "parties-na.js", as: "parties-as.js" }, LOADED = [["eu"], ["eu", "na"], ["eu", "as"], ["eu", "na", "as"], ["eu", "as", "na"], ["na", "as", "eu"]];
const offered = (P, key) => { const l = []; for (const [id, , group, members] of [...INDEX[key], ...INDEX[key + "C"]]) for (const k of new Set([id, group || id, ...(members || "").split(" ")])) if (P[k]) l.push([id, k]); return l; };
check("parties-eu.js, -na.js and -as.js together hold exactly what parties.js does", () => {
  const want = globals("parties.js"), first = new Map(), plain = v => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
  for (const k in want.PARTIES) for (const p of listsOf(want.PARTIES[k])) if (!first.has(p)) { first.set(p, k); p._folder = p._folder || k.split("-")[0].toLowerCase(); for (const f of ["abbr", "ep", "wiki"]) p[f] = p[f] || null; }
  for (const order of LOADED) {
    const got = globals(...order.map(c => FILES[c])), P = got.PARTIES, said = order.join("+");
    for (const c of order) for (const [, k] of offered(want.PARTIES, c)) need(P[k], `${said}: no ${k}`);
    for (const k in P) same(plain(P[k]), plain(want.PARTIES[k]), `${said}: ${k}`);
    // The same party object in two lists stays one object, and no other two become one.
    const twin = new Map(); for (const k in P) listsOf(P[k]).forEach((p, i) => { const o = listsOf(want.PARTIES[k])[i]; if (!twin.has(o)) twin.set(o, p); need(twin.get(o) === p, `${said}: ${k}/${p.id} isn't the object it is in another list`); });
    same(new Set(twin.values()).size, twin.size, `${said}: party objects`);
    for (const c of order) for (const [id, k] of offered(want.PARTIES, c)) for (const l of [id, id.split("-")[0], k, ...listsOf(P[k]).map(p => p._folder.toUpperCase())]) same(got.PARTY_LISTS[l], want.PARTY_LISTS[l], `${said}: PARTY_LISTS.${l}`);
    if (order.length === 3) { same(Object.keys(P).sort(), Object.keys(want.PARTIES).sort(), "lists"); for (const g in want) if (g !== "PARTIES") same(plain(got[g]), plain(want[g]), `${said}: ${g}`); }
    else for (const g in want) if (!["PARTIES", "PARTY_LISTS", ...(order.includes("as") ? [] : ["LABEL_POS_AS"])].includes(g)) same(plain(got[g]), plain(want[g]), `${said}: ${g}`);
  }
  for (const f of Object.values(FILES)) need(html.includes(`data-src="${f}?v=`), `no <meta> for ${f}`);
  return `${first.size} parties`;
});
check("picks: whatever lists are loaded, every pick there can be is kept; with all of them, only those", () => {
  const code = read("app.js").match(/  const canTell = [\s\S]*?\n    return picks;\n  }\n/)[0]; let n = 0;
  for (const order of [[], ...LOADED]) {
    const P = order.length ? globals(...order.map(c => FILES[c])).PARTIES : {}, countryOf = id => id.split("-")[0];
    const realPicks = vm.runInNewContext(`${code}; realPicks`, { CONTINENTS: ["eu", "na", "as"], hasParties: c => order.includes(c), countryOf, covered: new Set(Object.keys(P).flatMap(k => [k, countryOf(k)])), partyIds: new Set(Object.values(P).flatMap(e => listsOf(e).map(p => p.id))) });
    for (const c of ["eu", "na", "as"]) for (const [id, k] of offered(PARTIES, c)) for (const p of listsOf(PARTIES[k])) { n++; need(realPicks({ [id]: p.id })[id] === p.id, `with ${order.join("+") || "nothing"} loaded, ${id}=${p.id} is lost`); }
    if (order.length) same(Object.keys(realPicks({ FR: "gone", GL: "gone", RU: "gone" })), [], `with ${order.join("+")} loaded, picks that don't exist`);
    if (order.length === 3) same(Object.keys(realPicks({ IN: "gone", US: "gone", "US-AK": "gone", HK: "gone", ZZ: "gone" })), [], "with everything loaded, picks that don't exist");
  }
  return `${n} tried`;
});
check("logos: every one listed exists, and changed ones changed name (they are cached for a year)", () => {
  const files = [...new Set(Object.values(LOGO_DATA))].filter(f => !f.startsWith("data:")); need(files.length > 1000, `only ${files.length}`);
  list(files.filter(f => !exists(f)), "missing");
  list((LOGO_LIGHT || []).filter(k => !LOGO_DATA[k]), "white logos that aren't listed");
  const names = new Set(fs.readdirSync(path.join(root, "img"))); // (Windows forgives img/A.webp for img/a.webp, the website doesn't.)
  list(files.filter(f => f.startsWith("img/") && !names.has(f.slice(4))), "with the wrong capitals");
  // Names made of 12 hex digits promise to be the hash of the contents. (Some SVGs were named when they
  // still had Windows line endings; one had a mix of both.)
  list(files.filter(f => /\/[0-9a-f]{12}\.\w+$/.test(f)).filter(f => f !== "img/3e50b9bf4301.svg" && !(f.endsWith(".svg") ? [read(f), read(f).replace(/\n/g, "\r\n")] : [fs.readFileSync(path.join(root, f))]).some(d => sha1(d) === path.basename(f).split(".")[0])), "changed without a new name");
  return `${files.length} files`;
});
const lookup = new Map(); // read the actual groups independently of the page's lists
check("sidebar groups: names, coverage and original image bytes", () => {
  const files = new Set(Object.entries(LOGO_DATA).filter(([k, f]) => k.startsWith("side/") && !f.startsWith("data:")).map(([, f]) => f));
  const names = fs.readdirSync(path.join(root, "img/g"));
  for (const name of names) {
    const code = read("img/g/" + name);
    same(name, sha1(code).slice(0, 10) + ".js", "group name " + name);
    const addLogoGroup = data => {
      for (const [file, url] of Object.entries(data)) {
        need(files.has(file) && !lookup.has(file), "unexpected or duplicate " + file);
        lookup.set(file, name.slice(0, -3));
        const svg = file.endsWith(".svg"), prefix = svg ? "data:image/svg+xml," : url.match(/^data:image\/(\w+);base64,|$/)[0];
        need(prefix && url.startsWith(prefix) && (svg || prefix.includes("/" + file.split(".").pop().replace("jpg", "jpeg") + ";")), "wrong type for " + file);
        const body = url.slice(prefix.length);
        const bytes = svg ? Buffer.from(decodeURIComponent(body)) : Buffer.from(body, "base64");
        const source = svg ? Buffer.from(read(file)) : fs.readFileSync(path.join(root, file));
        need(bytes.equals(source), file + " changed in " + name);
      }
    };
    vm.runInNewContext(code, { window: { addLogoGroup } });
  }
  list([...files].filter(f => !lookup.has(f)), "missing from groups");
  const ep = Object.entries(LOGO_DATA).filter(([k, f]) => k.startsWith("side/ep/") && files.has(f));
  if (ep.length) same(new Set(ep.map(([, f]) => lookup.get(f))).size, 1, "EP groups");
  return `${lookup.size} logos in ${names.length} groups`;
});
check("logo lists: unpacked by the page itself, each continent has exactly its parties' logos of logo-data.js", () => {
  const unpack = read("app.js").match(/\n  function addLogos\([\s\S]*?\n  \}\n/)[0], white = new Set(LOGO_LIGHT), folder = new Map(), said = [], partiesOf = k => PARTIES[k].parties || PARTIES[k];
  for (const k in PARTIES) for (const p of partiesOf(k)) if (!folder.has(p)) folder.set(p, p._folder || k.split("-")[0].toLowerCase());
  const ep = Object.keys(LOGO_DATA).filter(k => k.startsWith("side/ep/")), byContinent = keysByContinent(PARTIES, INDEX); need(ep.length, "no EP group logos");
  for (const c of CONTINENTS) {
    const file = `logos-${c}.js`, page = { window: globals(file) }, want = {}; vm.createContext(page);
    need(new RegExp(c === "eu" ? `<script defer src="${file}\\?v=\\w+" id="logo-data">` : `<meta name="${c}-logos" data-src="${file}\\?v=`).test(html), `${file} isn't in index.html`);
    const got = vm.runInContext(`let LIGHT = null; const groups = new Map(); ${unpack}; addLogos(window.LOGOS_${c.toUpperCase()}); ({ files: window.LOGO_DATA, light: [...LIGHT], groups })`, page);
    for (const k of [...ep, ...byContinent[c].flatMap(partiesOf).flatMap(p => ["map", "side"].map(kind => `${kind}/${folder.get(p)}/${p.id}`))]) if (LOGO_DATA[k]) want[k] = LOGO_DATA[k];
    const keys = Object.keys(want).sort(); same(Object.keys(got.files).sort(), keys, `${file}: the logos in it`);
    list(keys.filter(k => got.files[k] !== want[k]), `logos in ${file} with another file name`); same(got.light.sort(), keys.filter(k => white.has(k)), `${file}: the white logos`);
    for (const k of keys) if (k.startsWith("side/")) {
      const f = got.files[k];
      if (!f.startsWith("data:")) need(lookup.has(f), `${file}: ${k} missing from all groups`);
      same(got.groups.get(f), lookup.get(f), `${file}: group for ${k} (${f})`);
    }
    said.push(`${c} ${keys.length}`);
  }
  return said.join(", ");
});
check("links: LINK_REGIONS only ever grew at the end", () => {
  const regions = vm.runInNewContext(read("app.js").match(/const LINK_REGIONS = (\([\s\S]*?\)\.split\(" "\));/)[1]);
  need(regions.length >= 192, `${regions.length} regions`); same(sha1(regions.slice(0, 192).join(" ")), "fe73a1f5620f", "the first 192 were changed, which breaks every link ever shared");
  same(new Set(regions).size, regions.length, "regions listed twice"); return `${regions.length} regions`;
});
check("the update date is a real day, and the same day everywhere", () => {
  const [, d] = html.match(/name="data-updated" content="([^"]*)"/), t = new Date(d + "T12:00:00Z");
  need(/^\d{4}-\d\d-\d\d$/.test(d) && t.toISOString().startsWith(d), `not a date: ${d}`);
  return t.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
});
check("caching: kept for good only when the address changes with the contents", () => {
  const cc = (p, q = "") => headersFor(vercel, p, new URLSearchParams(q))["cache-control"] || "", forever = c => /immutable/.test(c) && /max-age=31536000/.test(c);
  for (const [, u] of html.matchAll(/(?:src|href)="([^":]+\?v=\w+)"/g)) need(forever(cc("/" + u.split("?")[0], u.split("?")[1])), `${u} isn't cached`);
  need(forever(cc("/img/0123456789ab.webp")), "logos aren't cached");
  for (const f of ["/", "/index.html", "/favicon.svg", "/apple-touch-icon.png", "/og.png", "/robots.txt", "/api/share", ...fs.readdirSync(root).filter(f => /\.(js|css)$/.test(f)).map(f => "/" + f)]) need(!/immutable/.test(cc(f)), `${f} without a stamp would be kept for good`);
  for (const f of ["/", "/index.html", "/api/share"]) same(cc(f, "v=1&id=AAAAAAAA"), "", f);
  // Two kinds of name come from the contents: a hash, and the short tags of tools/shrink-logos.py. What a tag
  // stands for (its map logo + its sidebar logo) is in logo-shrink.json, so there the contents are looked at too.
  const { tags } = JSON.parse(read("tools/logo-shrink.json")), files = fs.readdirSync(path.join(root, "img"), { recursive: true }).map(String).filter(f => /\.\w+$/.test(f) && !/[0-9a-f]{8,}/.test(f));
  const tagOf = f => f.match(/^([0-9a-z]{5})(s?)\.\w+$/) || [], known = f => Object.hasOwn(tags, tagOf(f)[1]);
  const sha256 = f => crypto.createHash("sha256").update(f.endsWith(".svg") ? read("img/" + f) : fs.readFileSync(path.join(root, "img", f))).digest("hex").slice(0, 16);
  list(files.filter(f => !known(f)), "files in img/ are cached for good but have no hash in their name");
  list(files.filter(f => sha256(f) !== tags[tagOf(f)[1]].split("+")[tagOf(f)[2] ? 1 : 0]), "files in img/ changed without a new name");
});
check("deploying leaves out build files, and nothing the site needs", () => {
  const rules = read(".vercelignore").split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("#"));
  rules.forEach(r => need(/^\/[\w.-]+$/.test(r) || /^\/img\/\?{5}s\.(webp|svg)$/.test(r), `unknown ignore rule: ${r}`));
  list(Object.entries(LOGO_DATA).filter(([k, f]) => k.startsWith("map/") && /^img\/.{5}s\.(webp|svg)$/.test(f)), "map files matching sidebar exclusions");
  const out = new Set(rules.map(r => r.slice(1))), served = ["index.html", "vercel.json", "package.json", "api", "img", "robots.txt", "og.png", ...[...html.matchAll(/(?:src|href)="([\w-]+\.\w+)/g)].map(m => m[1])];
  list(served.filter(f => out.has(f)), "needed files left out"); for (const f of ["src", "tools"]) need(out.has(f), `${f}/ would be published`);
  list(fs.readdirSync(root).filter(f => !out.has(f) && !served.includes(f) && !/^(\.git|\.vercelignore|\.vercel|node_modules|package-lock\.json)$/.test(f)), "files would be published but aren't used");
});
check("package.json: nothing in it runs on Vercel, and versions are exact", () => {
  // tools/ isn't uploaded, so a script Vercel or npm runs by itself would break the deploy.
  list(Object.keys(pkg.scripts || {}).filter(s => /^(build|vercel-build|now-build|prepare|prepublish|(pre|post)?install|postprepare|preprepare)$/.test(s)), "scripts would run while deploying");
  Object.entries(pkg.dependencies).forEach(([n, v]) => need(/^\d+\.\d+\.\d+$/.test(v), `${n}: ${v}`));
});
console.log(bad ? `\n${bad} FAILED` : "\nall passed");
process.exitCode = bad ? 1 : 0;
