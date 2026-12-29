// Short share links (deployed as /api/share by tools/build-site.mjs).
//   POST /api/share   body: the link's picks (what follows "#" in a full link, e.g. "p=1pZJ..&map=na")
//                     -> { id }, so the short link is https://europe-party-map.vercel.app/#s=<id>
//   GET  /api/share?id=<id>  -> the picks, as text
// Each map is saved once in the Vercel Blob store "party-map-links" (s/<id>.txt). The id comes
// from the picks themselves, so the same map always gets the same link and nothing is overwritten.
import crypto from "node:crypto";
import { put, head, BlobNotFoundError } from "@vercel/blob";

const MAX = 8000;
const ID = /^[0-9A-Za-z]{8,12}$/;
const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

// Only what the site writes into links: map=na, sub=0, p=<packed picks>, REGION=party.
function valid(text) {
  if (typeof text !== "string" || !text || text.length > MAX) return false;
  const q = new URLSearchParams(text);
  let n = 0;
  for (const [k, v] of q) {
    n++;
    if (k === "map") { if (v !== "na" && v !== "eu" && v !== "as") return false; }
    else if (k === "sub") { if (v !== "0") return false; } // shown without regions
    else if (k === "p") { if (!/^[01][\w,~.%\-À-ɏ]*$/.test(v)) return false; }
    else if (!/^[A-Z][A-Z0-9-]{0,9}$/.test(k) || !/^[\wÀ-ɏ-]{1,40}$/.test(v)) return false;
  }
  return n > 0;
}
function idFor(text, len) {
  let x = BigInt("0x" + crypto.createHash("sha256").update(text).digest("hex")), s = "";
  while (s.length < len) { s += B62[Number(x % 62n)]; x /= 62n; }
  return s;
}
// The saved picks, or null if there are none. Throws if the store can't be reached, so an outage
// isn't mistaken for a link that doesn't exist.
async function load(id) {
  let b;
  try { b = await head(`s/${id}.txt`); }
  catch (e) { if (e instanceof BlobNotFoundError) return null; throw e; }
  const r = await fetch(b.url);
  if (!r.ok) throw new Error(`blob read failed: ${r.status}`);
  return r.text();
}

export default async function handler(req, res) {
  try { return await handle(req, res); }
  catch (e) {
    console.error(e);
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).send("try again");
  }
}

async function handle(req, res) {
  // The Desktop copy (opened from disk) calls this too.
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();

  if (req.method === "GET") {
    const id = String(req.query.id || "");
    if (!ID.test(id)) return res.status(400).send("bad id");
    const text = await load(id);
    if (text == null) return res.status(404).send("not found");
    // A link's picks never change, so browsers and Vercel's CDN can keep the answer.
    res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, immutable");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    return res.status(200).send(text);
  }

  if (req.method === "POST") {
    const text = typeof req.body === "string" ? req.body.trim() : "";
    if (!valid(text)) return res.status(400).json({ error: "not a map" });
    // 8 characters; in the (astronomically unlikely) case of a clash, a longer id.
    for (const len of [8, 10, 12]) {
      const id = idFor(text, len);
      const have = await load(id);
      if (have === text) return res.status(200).json({ id });
      if (have != null) continue;
      try {
        await put(`s/${id}.txt`, text, { access: "public", addRandomSuffix: false, contentType: "text/plain; charset=utf-8" });
      } catch (e) {
        if (await load(id) !== text) throw e; // fine if the same map was saved by someone else just now
      }
      return res.status(200).json({ id });
    }
    return res.status(500).json({ error: "no id" });
  }
  res.status(405).send("method not allowed");
}
