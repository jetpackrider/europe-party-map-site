import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dir = path.join(root, "img/g");
const TYPES = { webp: "webp", png: "png", jpg: "jpeg", jpeg: "jpeg", gif: "gif", avif: "avif" };
function dataURL(folder, file) {
  const bytes = fs.readFileSync(path.join(folder, file));
  const type = TYPES[file.split(".").pop()];
  if (type) return `data:image/${type};base64,` + bytes.toString("base64");
  if (!file.endsWith(".svg")) throw new Error("Unknown sidebar image type: " + file);
  // Use the repository's LF bytes even on a Windows checkout, as in shrink-logos.py.
  const svg = bytes.toString("utf8").replace(/\r\n/g, "\n");
  return "data:image/svg+xml," + svg.replace(/[%#?\r\n\t ]/g, encodeURIComponent);
}

// Shared files belong to their first group. The comparison tests also use this in memory with old logos.
export function logoGroups(parties, logos, source) {
  const folders = {}, seen = new Set();
  function add(folder, region, file) {
    if (!file || file.startsWith("data:") || seen.has(file)) return;
    seen.add(file);
    const lists = folders[folder] ||= {};
    (lists[region] ||= []).push(file);
  }
  const first = new Map();
  for (const [region, entry] of Object.entries(parties)) {
    for (const p of entry.parties || entry) {
      if (!first.has(p)) first.set(p, p._folder || region.split("-")[0].toLowerCase());
      const folder = first.get(p);
      add(folder, region, logos[`side/${folder}/${p.id}`]);
    }
  }
  for (const [key, file] of Object.entries(logos)) {
    if (key.startsWith("side/ep/")) add("ep", "ep", file);
  }

  const byFile = new Map(), scripts = new Map();
  for (const [folder, lists] of Object.entries(folders)) {
    // Seven rows come into view on the test phone. Start a new group at regional
    // boundaries when possible, and absorb one- and two-logo tails.
    const batches = [];
    for (const list of Object.values(lists)) {
      const last = batches.at(-1);
      if (last && (last.length < 3 || list.length < 3)) last.push(...list);
      else batches.push(list);
    }
    for (const batch of batches) while (batch.length) {
      const files = batch.splice(0, batch.length <= 9 || folder === "ep" ? batch.length : 7);
      const data = Object.fromEntries(files.map(f => [f, dataURL(source, f)]));
      const code = `window.addLogoGroup(${JSON.stringify(data)});`;
      const name = crypto.createHash("sha1").update(code).digest("hex").slice(0, 10);
      if (scripts.has(name)) throw new Error("Logo group name collision: " + name);
      scripts.set(name, code);
      files.forEach(f => byFile.set(f, name));
    }
  }
  return { byFile, scripts };
}

export function buildLogoGroups(parties, logos) {
  const { byFile, scripts } = logoGroups(parties, logos, root);
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, code] of scripts) {
    const file = path.join(dir, name + ".js");
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== code) fs.writeFileSync(file, code);
  }
  for (const f of fs.readdirSync(dir)) {
    if (/^[0-9a-f]+\.js$/.test(f) && !scripts.has(f.slice(0, -3))) fs.unlinkSync(path.join(dir, f));
  }
  return byFile;
}
