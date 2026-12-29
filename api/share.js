// Short share links: /api/share on the website, called by src/30-state.js.
//   POST /api/share   body: the link's picks (what follows "#" in a full link, e.g. "p=1pZJ..&map=na")
//                     -> { id }, so the short link is https://europepartymap.app/#s=<id>
//   GET  /api/share?id=<id>  -> the picks, as text
// Each map is saved once in the Vercel Blob store "party-map-links" (s/<id>.txt). The id comes
// from the picks themselves, so the same map always gets the same link and nothing is overwritten.
// Tested by tools/test/share.mjs. There is no limit here on how often someone may call this: that is
// a rate limit rule in the Vercel dashboard (Firewall), on path /api/share.
import crypto from "node:crypto";
import zlib from "node:zlib";
import { put, head, BlobNotFoundError } from "@vercel/blob";

// A pick in every region there is, with the longest party ids, takes about 3100 characters uncompressed.
const MAX = 8000;
const ID = /^(?:[0-9A-Za-z]{8}|[0-9A-Za-z]{10}|[0-9A-Za-z]{12})$/; // the lengths POST gives out
const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const LIST = /^[\w,~.%\-À-ɏ]+$/; // party ids of LINK_REGIONS, in order

// The page stops waiting after 6 seconds. Left alone, the blob package retries a failing store ten
// times, waiting twice as long each time (many minutes in all), so an outage would never be reported.
const TIME = 5000;
process.env.VERCEL_BLOB_RETRIES ||= "1";

// "1…" is the list compressed, "0…" the list itself.
function validPicks(p) {
  if (p[0] === "0") return LIST.test(p.slice(1));
  if (!/^1[\w-]+$/.test(p)) return false;
  try { return LIST.test(zlib.inflateRawSync(Buffer.from(p.slice(1), "base64url"), { maxOutputLength: MAX }).toString()); }
  catch { return false; } // not compressed data, or far too much of it
}
// Only what the site writes into links: map=na, sub=0, p=<packed picks>, REGION=party.
function valid(text) {
  if (typeof text !== "string" || !text || text.length > MAX) return false;
  const seen = new Set();
  let picks = 0;
  for (const [k, v] of new URLSearchParams(text)) {
    if (seen.has(k)) return false;
    seen.add(k);
    if (k === "map") { if (v !== "na" && v !== "eu" && v !== "as") return false; }
    else if (k === "sub") { if (v !== "0") return false; } // shown without regions
    else if (k === "p") { if (!validPicks(v)) return false; picks++; }
    else if (/^[A-Z][A-Z0-9-]{0,9}$/.test(k) && /^[\wÀ-ɏ-]{1,40}$/.test(v)) picks++;
    else return false;
  }
  return picks > 0;
}
function idFor(text, len) {
  let x = BigInt("0x" + crypto.createHash("sha256").update(text).digest("hex")), s = "";
  while (s.length < len) { s += B62[Number(x % 62n)]; x /= 62n; }
  return s;
}
// The saved picks, or null if there are none. Throws if the store can't be reached, so an outage
// isn't mistaken for a link that doesn't exist.
// (head asks the store itself; reading the file's address straight away would be one request fewer,
// but that goes through a cache, which could remember "not found" for a map saved a moment later.)
async function load(id, abortSignal) {
  let b;
  try { b = await head(`s/${id}.txt`, { abortSignal }); }
  catch (e) { if (e instanceof BlobNotFoundError) return null; throw e; }
  const r = await fetch(b.url, { signal: abortSignal });
  if (!r.ok) throw new Error(`blob read failed: ${r.status}`);
  return r.text();
}

export default async function handler(req, res) {
  // The Desktop copy (opened from disk) calls this too.
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", "no-store"); // only a map that was found may be kept
  // One clock for the whole request. (The package doesn't stop waiting between retries when it's
  // told to abort, so the answer doesn't wait for it either.)
  const stop = new AbortController();
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => { no(new Error("the blob store took too long")); stop.abort(); }, TIME); });
  let send;
  try { send = await Promise.race([answer(req, stop.signal), late]); }
  catch (e) {
    console.error(e);
    send = r => r.status(503).send("try again");
  } finally { clearTimeout(timer); }
  return send(res);
}

// Works out the reply and returns a function that sends it.
async function answer(req, signal) {
  if (req.method === "OPTIONS") return res => res.status(204).end();

  if (req.method === "GET") {
    const id = req.query.id;
    if (typeof id !== "string" || !ID.test(id)) return res => res.status(400).send("bad id");
    const text = await load(id, signal);
    if (text == null) return res => res.status(404).send("not found");
    return res => {
      // A link's picks never change, so browsers and Vercel's CDN can keep the answer.
      res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, immutable");
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      return res.status(200).send(text);
    };
  }

  if (req.method === "POST") {
    let body;
    try { body = req.body; } catch { /* sent as JSON, but isn't: reading it throws */ }
    const text = typeof body === "string" ? body.trim() : "";
    if (!valid(text)) return res => res.status(400).json({ error: "not a map" });
    // 8 characters; in the (astronomically unlikely) case of a clash, a longer id.
    for (const len of [8, 10, 12]) {
      const id = idFor(text, len);
      let have = await load(id, signal);
      if (have == null) {
        try {
          await put(`s/${id}.txt`, text, { access: "public", addRandomSuffix: false, allowOverwrite: false, contentType: "text/plain; charset=utf-8", abortSignal: signal });
          have = text;
        } catch (e) {
          have = await load(id, signal); // fine if the same map was saved by someone else just now
          if (have == null) throw e;
        }
      }
      if (have === text) return res => res.status(200).json({ id });
    }
    return res => res.status(500).json({ error: "no id" });
  }
  return res => { res.setHeader("Allow", "GET, POST, OPTIONS"); return res.status(405).send("method not allowed"); };
}
