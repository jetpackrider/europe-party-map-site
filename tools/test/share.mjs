// node tools/test/share.mjs [--package=<folder holding node_modules>] [--api=<another share.js>]
// Tests api/share.js against a store on this computer (see blob-store.mjs). No browser, no internet.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { call, shareApi, startStore } from "./blob-store.mjs";
import { args, need, same } from "./browser.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { opts } = args();
const store = await startStore(), { handler, using, version } = await shareApi(store, opts.package, opts.api);
console.log(`using ${using}`);
if (opts.package) same(version, JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).dependencies["@vercel/blob"], "package version");

const post = (body, type = "text/plain;charset=UTF-8") => call(handler, { method: "POST", body, type });
const get = id => call(handler, { query: { id } });
const reset = () => { store.files.clear(); store.calls.length = 0; store.trouble = null; store.beforePut = null; };
const quiet = async fn => { const log = console.error, said = []; console.error = (...a) => said.push(a); try { return [await fn(), said]; } finally { console.error = log; } };
let bad = 0, count = 0;
async function test(name, fn) {
  reset(); count++;
  try { await fn(); console.log("ok  ", name); } catch (e) { bad++; console.log("FAIL", name, "\n      ", e.message); }
}

// ---------- The site's own links, made the way src/30-state.js makes them ----------
const globals = f => { const c = { window: {} }; vm.createContext(c); vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), c); return c.window; };
const { PARTIES } = globals("parties.js"), INDEX = globals("regions.js").REGION_INDEX;
const LINK_REGIONS = vm.runInNewContext(fs.readFileSync(path.join(root, "src", "30-state.js"), "utf8").match(/const LINK_REGIONS = (\([\s\S]*?\)\.split\(" "\));/)[1]);
const own = id => (id.includes("-") ? id.split("-").pop().toLowerCase() : null);
function encode(choices, { map, sub, raw } = {}) {
  const q = new URLSearchParams();
  if (map) q.set("map", map);
  if (sub) q.set("sub", "0");
  const list = LINK_REGIONS.map(id => { const v = choices[id] || "", c = own(id); return c && v.startsWith(c) ? "~" + v.slice(c.length) : v; }).join(",").replace(/,+$/, "");
  if (list) q.set("p", raw ? "0" + list : "1" + zlib.deflateRawSync(list).toString("base64url"));
  Object.keys(choices).filter(k => !LINK_REGIONS.includes(k)).sort().forEach(k => q.set(k, choices[k]));
  return q.toString();
}
// Every party each region can offer, on any map.
const offers = new Map(), rows = Object.values(INDEX).flat();
rows.forEach(([id, , group, members]) => {
  const l = offers.get(id) || new Set();
  [id, group || id, ...(members ? members.split(" ") : [])].forEach(k => { const e = PARTIES[k]; (e ? e.parties || e : []).forEach(p => l.add(p.id)); });
  offers.set(id, l);
});

await test("ids, paths and stored text are what they always were", async () => {
  // Worked out by the first version of the API; a change here would break or double every link.
  const known = [["FR=lr&DE=cdu", "jGdDG6BS"], ["p=0lr", "MW84QNYb"]];
  for (const [text, id] of known) {
    const r = await post(text);
    same([r.status, r.body], [200, JSON.stringify({ id })], text);
    same(store.files.get(`s/${id}.txt`), text, "stored text");
  }
});
await test("a saved map opens again, and may be kept forever", async () => {
  const text = encode({ FR: "lr", "US-AK": "akdem", "ES-AN": "x" }, { map: "na" });
  const { id } = JSON.parse((await post(text)).body), r = await get(id);
  same([r.status, r.body], [200, text]);
  need(/immutable/.test(r.headers["cache-control"]) && /s-maxage=31536000/.test(r.headers["cache-control"]), "should be cached for good");
  same(r.headers["access-control-allow-origin"], "*");
});
await test("every party in every region can be shared, compressed or not", async () => {
  const most = Math.max(...[...offers.values()].map(s => s.size));
  need(offers.size > 250 && most > 20, "the party lists didn't load");
  let longest = 0;
  for (let k = 0; k < most; k++) for (const raw of [true, false]) {
    const c = {}; offers.forEach((s, id) => { const l = [...s]; if (l.length) c[id] = l[k % l.length]; });
    const text = encode(c, { map: "as", sub: true, raw });
    longest = Math.max(longest, text.length);
    const r = await post(text); same(r.status, 200, `party number ${k}, raw=${raw}`);
  }
  need(longest < 6000, `the fullest map takes ${longest} characters: too close to the limit of 8000`);
});
await test("each party alone in each region", async () => {
  let n = 0;
  for (const [id, s] of offers) for (const p of s) { const t = encode({ [id]: p }); const r = await post(t); if (r.status !== 200) throw new Error(`${id}=${p} refused (${t})`); n++; }
  need(n > 2000, `only ${n} parties tried`);
});
await test("links in the old style, or with letters and signs written out", async () => {
  for (const t of ["FR=lr&DE=cdu", "DK=ø", "DK=%C3%B8&FO=e", "p=0,,~dem", "p=0%2C%2C%7Edem", "map=eu&FR=lr", "sub=0&map=na&US=dem", " FR=lr\n"]) same((await post(t)).status, 200, t);
});
await test("garbage is refused without asking the store", async () => {
  const z = s => "p=1" + zlib.deflateRawSync(s).toString("base64url");
  const junk = ["", " ", "&", "=", "?", "map=na", "sub=0", "map=na&sub=0", "map=mars&FR=lr", "sub=1&FR=lr", "p=", "p=0", "p=1", "p=2abc", "p=1!!!!", "p=1AAAAAAAA", "p=0<script>", "fr=lr", "FR=", "FR=a b", "FR=<b>",
    "FR=" + "a".repeat(41), "ABCDEFGHIJKL=x", "FR=lr&FR=ps", "p=0lr&p=0ps", "__proto__=x", "constructor=x", "FR=lr&x=1", "FR=lr\u0000", "FR=lr&http://spam.example=1", "p=0" + "a".repeat(8000), "\u{1F984}", "%", "%zz=%zz", "FR=%F0%9F",
    z("buy pills at https://spam.example"), z("<script>alert(1)</script>"), z("lr\u0000"), z("a".repeat(9000)), z("a".repeat(5e6)), "p=1" + Buffer.from("hello there, not deflate").toString("base64url")];
  for (const t of junk) { const r = await post(t); same(r.status, 400, JSON.stringify(t.slice(0, 60))); same(r.headers["cache-control"], "no-store"); }
  for (const [b, type] of [["{", "application/json"], ['{"a":1}', "application/json"], ["null", "application/json"], ["FR=lr", "application/x-www-form-urlencoded"], ["FR=lr", "application/octet-stream"], ["FR=lr", null], [undefined, "text/plain"], ["FR=lr", "nonsense"]])
    same((await post(b, type)).status, 400, `${type}: ${b}`);
  same(store.calls, [], "calls to the store");
});
await test("bad ids are refused without asking the store", async () => {
  for (const id of [undefined, "", "short", "9letters9", "elevenchars", "x".repeat(13), "../../etc", "abcd efg", "abcdefg\n", "abcdefgé", ["aaaaaaaa", "bbbbbbbb"], ["aaaaaaaa"], { a: 1 }]) same((await get(id)).status, 400, JSON.stringify(id));
  same(store.calls, []);
});
await test("ten thousand random messages at 3am: every one gets a calm yes or no", async () => {
  let x = 20261215; const rnd = n => { x = Math.imul(x, 48271) >>> 1; return (x >>> 7) % n; }; // the same every time
  const bits = ["p=1", "p=0", "&", "&", "=", "map=", "na", "%", "%2C", "\0", "é", "\u{1F511}", "FR=lr", "FR", "~", ",", "+", "#", "A".repeat(50), "{", "\"", "\\", "\n", "1", "<", "'", ";--", "../"];
  const t = Date.now(), seen = {};
  for (let i = 0; i < 10000; i++) {
    const text = Array.from({ length: 1 + rnd(8) }, () => bits[rnd(bits.length)]).join("");
    const r = await post(text); seen[r.status] = (seen[r.status] || 0) + 1;
    need(r.status === 200 || r.status === 400, r.status + " for " + JSON.stringify(text));
  }
  need(seen[200] > 10 && seen[400] > 9000, "expected mostly refusals: " + JSON.stringify(seen));
  for (const text of store.files.values()) for (const [k, v] of new URLSearchParams(text))
    need(/^(map|sub|p|[A-Z][A-Z0-9-]*)$/.test(k) && !/[<>"'\\\s#{\0]/.test(v), "stored " + JSON.stringify(text));
  need(Date.now() - t < 30000, "took " + (Date.now() - t) + " ms");
});
await test("no more calls to the store than needed", async () => {
  const { id } = JSON.parse((await post("FR=lr")).body), f = `s/${id}.txt`;
  same(store.calls.splice(0), [`HEAD ${f}`, `PUT ${f}`], "a new map");
  await post("FR=lr"); same(store.calls.splice(0), [`HEAD ${f}`, `READ ${f}`], "the same map again");
  await get(id); same(store.calls.splice(0), [`HEAD ${f}`, `READ ${f}`], "opening it");
  await get("AAAAAAAA"); same(store.calls.splice(0), ["HEAD s/AAAAAAAA.txt"], "opening a link that never was");
});
await test("a link that doesn't exist: not found, and not remembered", async () => {
  const r = await get("AAAAAAAA"); same([r.status, r.headers["cache-control"]], [404, "no-store"]);
});
await test("the same map saved twice at the same moment", async () => {
  store.beforePut = (p, b) => store.files.set(p, b);
  const r = await post("FR=lr"); same(r.status, 200);
  store.beforePut = null;
  const all = await Promise.all(Array.from({ length: 20 }, () => post("DE=cdu")));
  same([...new Set(all.map(r => r.status + r.body))].length, 1, "different answers");
  same(all[0].status, 200);
});
await test("two different maps with the same id: the second gets a longer one", async () => {
  const { id } = JSON.parse((await post("FR=lr")).body);
  store.files.set(`s/${id}.txt`, "FR=ps");
  const r = await post("FR=lr"), other = JSON.parse(r.body).id;
  same([r.status, other.length, store.files.get(`s/${id}.txt`), store.files.get(`s/${other}.txt`)], [200, 10, "FR=ps", "FR=lr"]);
  same((await get(other)).body, "FR=lr");
  reset(); store.beforePut = p => { if (p === `s/${id}.txt`) store.files.set(p, "FR=ps"); }; // and when that happens in the same moment
  same(JSON.parse((await post("FR=lr")).body).id.length, 10);
});
// The page gives up after 6 seconds, so any answer has to come sooner.
for (const trouble of ["down", "hang", "drop"]) await test(`store ${trouble}: "try again" within 6 seconds, for saving and opening`, async () => {
  store.trouble = trouble;
  const t = Date.now(), [rs] = await quiet(() => Promise.all([post("FR=lr"), get("AAAAAAAA")]));
  for (const r of rs) same([r.status, r.headers["cache-control"], r.headers["access-control-allow-origin"]], [503, "no-store", "*"]);
  need(Date.now() - t < 5900, `took ${Date.now() - t} ms`);
  store.trouble = null; same((await post("FR=lr")).status, 200, "and works again after");
});
await test("a saved map whose file can't be read is an outage, not a missing link", async () => {
  const { id } = JSON.parse((await post("FR=lr")).body); store.trouble = "nofile";
  const [r] = await quiet(() => get(id)); same(r.status, 503);
});
await test("other methods", async () => {
  same((await call(handler, { method: "OPTIONS" })).status, 204);
  for (const method of ["PUT", "DELETE", "PATCH", "HEAD"]) { const r = await call(handler, { method }); same([r.status, r.headers.allow], [405, "GET, POST, OPTIONS"], method); }
  same(store.calls, []);
});
console.log(bad ? `\n${bad} of ${count} FAILED` : `\nall ${count} passed`);
await store.close();
process.exit(bad ? 1 : 0); // (a retry of an abandoned request may still be waiting)
