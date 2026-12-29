// node tools/test/measure.mjs [site] [screenshotPrefix] [--no-budget]
// Counts what Chrome downloads during a visit (text compressed like Vercel does), and fails when it's
// more than the budgets below allow. --no-budget only prints the numbers (to look at an old copy).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { args, launch, pointIn, serve, sleep } from "./browser.mjs";

const { opts, rest } = args();
const root = rest[0] || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".."), shot = rest[1];
// The most a visit may take: [requests, KB]. A little above what it took in December 2026, given behind.
const BUDGET = {
  "first load": [9, 260],           // 8, 237
  "five countries": [60, 550],      // 48, 450: opening and picking in each
  "focus search": [1, 10],          // 1, 4
  "repeat visit": [1, 5],           // 1, 1: only index.html is asked for again
  "mouse sweep": [0, 0],            // moving the mouse must never download anything
  "mouse over an open list": [0, 0]
};
let bad = 0;
const kb = l => l.reduce((a, x) => a + x.bytes, 0) / 1024, imgs = l => l.filter(x => x.p.startsWith("/img/"));
const line = (name, l) => console.log(name.padEnd(34), `${String(l.length).padStart(4)} requests ${kb(l).toFixed(0).padStart(6)} KB  (logos: ${imgs(l).length}, ${kb(imgs(l)).toFixed(0)} KB)`);
function judge(where, name, l) {
  line(`${where} ${name}`, l);
  const [n, size] = BUDGET[name], wrong = l.filter(x => x.status !== 200), over = l.length > n || kb(l) > size;
  if (wrong.length) { bad++; console.log("  FAIL failed requests:", wrong.map(x => `${x.status} ${x.p}`).join(" ")); }
  if (over && !opts["no-budget"]) { bad++; console.log(`  FAIL more than ${n} requests or ${size} KB. First ones: ${l.slice(0, 8).map(x => x.p).join(" ")}`); }
}

const browser = await launch(), site = await serve(root, { brotli: true });
const take = () => site.log.splice(0);
const snap = async (p, name) => { if (shot) await p.shot(`${shot}-${name}.png`); };
async function visit(phone, fn) {
  const p = await browser.page({ phone });
  try { take(); await fn(p, phone ? "PHONE  " : "DESKTOP"); } catch (e) { bad++; console.log("  FAIL", e.message); }
  if (p.errors.length) { bad++; console.log("  FAIL errors on the page:", p.errors.join("\n")); }
  if (p.outside.length) { bad++; console.log("  FAIL tried to reach the internet:", p.outside.join(" ")); }
  await p.close();
}

await visit(true, async (p, who) => {
  await p.go(site); const first = take(); judge(who, "first load", first);
  console.log(first.map(x => `    ${(x.bytes / 1024).toFixed(1).padStart(7)} KB ${x.p}`).join("\n"));
  await snap(p, "phone-load");
  const all = [];
  for (const id of ["DE", "FR", "ES", "PL", "IT"]) {
    const at = await p.ev(pointIn(id)); if (!at) throw new Error(`${id} isn't on screen`);
    await p.tap(at); await p.until(`!!document.querySelector('.party')`); await p.settle(); const opened = take();
    await p.click(".party .pick"); await p.settle(); const l = [...opened, ...take()];
    line(`  open and pick ${id} (${opened.length} on open)`, l); all.push(...l);
  }
  judge(who, "five countries", all); await snap(p, "phone-picked");
  line(`${who} whole visit`, [...first, ...all]);
  await p.ev(`document.getElementById('search').focus()`);
  if (!opts["no-budget"]) await p.until(`!!window.REGION_INDEX`); // (older copies have none)
  await p.settle(); await p.idle(); await p.settle(); judge(who, "focus search", take());
  await p.reload(); judge(who, "repeat visit", take());
});
await visit(false, async (p, who) => {
  await p.go(site); judge(who, "first load", take()); await snap(p, "desktop-load");
  for (let row = 0; row < 6; row++) for (let i = 0; i <= 60; i++) await p.mouse("mouseMoved", 60 + i * 15, 200 + row * 110);
  for (const id of ["DE", "FR", "ES", "PL", "SE"]) { const at = await p.ev(pointIn(id)); await p.mouse("mouseMoved", at.x, at.y); await p.until(`!document.getElementById('tip').hidden`); await sleep(250); } // and stopping to look
  await p.idle(); await p.settle(); judge(who, "mouse sweep", take());
  await p.click('[data-go="FR"]'); await p.until(`!!document.querySelector('.party')`); await p.settle(); take();
  const box = await p.ev(`(r => ({ x: r.left + r.width / 2, top: r.top, bottom: Math.min(r.bottom, innerHeight) }))(document.querySelector('.party-list').getBoundingClientRect())`);
  for (let y = box.top + 5; y < box.bottom - 5; y += 12) await p.mouse("mouseMoved", box.x, y);
  await p.idle(); await p.settle(); judge(who, "mouse over an open list", take());
});
await browser.close(); await site.close();
console.log(bad ? `\n${bad} problems` : opts["no-budget"] ? "" : "\nwithin budget");
process.exitCode = bad ? 1 : 0;
