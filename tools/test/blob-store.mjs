// A stand-in for Vercel Blob on this computer, and a way to call api/share.js like Vercel does.
// The API runs with the real @vercel/blob package when it's installed (npm install; or --package=<folder
// holding node_modules>), otherwise with the few lines in blob-stub.mjs. Both talk only to this store.
import fs from "node:fs";
import http from "node:http";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, "..", "..");

// files: path -> text.   calls: "HEAD s/x.txt", "PUT ..." (asked of the store), "READ ..." (the file's own address).
// trouble: what is wrong with it: "down" (errors), "hang" (never answers), "drop" (hangs up), "nofile" (addresses don't open).
// beforePut: runs just before a file is saved, to slip in someone else's save.
export async function startStore() {
  const store = { files: new Map(), calls: [], trouble: null, beforePut: null };
  const server = http.createServer(async (q, a) => {
    const u = new URL(q.url, store.url), json = (code, o) => { a.writeHead(code, { "Content-Type": "application/json" }); a.end(JSON.stringify(o)); };
    const info = p => ({ url: `${store.url}/file/${p}`, downloadUrl: `${store.url}/file/${p}?download=1`, pathname: p, size: Buffer.byteLength(store.files.get(p) || ""), contentType: "text/plain; charset=utf-8", contentDisposition: "inline", cacheControl: "public", uploadedAt: new Date().toISOString(), etag: '"x"' });
    if (u.pathname.startsWith("/file/")) {
      const p = u.pathname.slice(6);
      store.calls.push(`READ ${p}`);
      if (store.trouble === "nofile") { a.writeHead(500); return a.end(); }
      a.writeHead(store.files.has(p) ? 200 : 404, { "Content-Type": "text/plain; charset=utf-8" });
      return a.end(store.files.get(p) || "");
    }
    const p = u.searchParams.get("url") || u.searchParams.get("pathname");
    store.calls.push(`${q.method === "PUT" ? "PUT" : "HEAD"} ${p}`);
    if (store.trouble === "hang") return;
    if (store.trouble === "drop") return q.destroy();
    if (store.trouble === "down") return json(503, { error: { code: "service_unavailable", message: "down" } });
    if (q.method === "GET") return store.files.has(p) ? json(200, info(p)) : json(404, { error: { code: "not_found", message: "The requested blob does not exist" } });
    if (q.method !== "PUT") return json(405, { error: { code: "bad_request" } });
    let body = ""; q.setEncoding("utf8"); for await (const c of q) body += c;
    if (store.beforePut) store.beforePut(p, body);
    if (store.files.has(p) && q.headers["x-allow-overwrite"] !== "1") return json(400, { error: { code: "bad_request", message: "This blob already exists" } });
    if (q.headers["x-add-random-suffix"] !== "0") return json(400, { error: { code: "bad_request", message: "test: the name must be kept" } });
    store.files.set(p, body);
    json(200, info(p));
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  store.url = `http://127.0.0.1:${server.address().port}`;
  store.close = () => { server.closeAllConnections(); return new Promise(r => server.close(r)); };
  return store;
}

// The handler in api/share.js, wired to the store.
export async function shareApi(store, folder, file = path.join(root, "api", "share.js")) {
  process.env.VERCEL_BLOB_API_URL = store.url;
  process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_teststore_notasecret";
  for (const k of ["VERCEL_OIDC_TOKEN", "BLOB_STORE_ID"]) delete process.env[k]; // never anyone's real store
  let real = null;
  for (const d of [folder, root].filter(Boolean)) {
    const p = path.join(path.resolve(d), "node_modules", "@vercel", "blob");
    if (fs.existsSync(p)) { real = p; break; }
  }
  if (folder && !real) throw new Error(`no node_modules/@vercel/blob in ${folder}`);
  const pkg = real && JSON.parse(fs.readFileSync(path.join(real, "package.json"), "utf8"));
  const target = pathToFileURL(real ? path.join(real, pkg.exports["."].import) : path.join(here, "blob-stub.mjs")).href;
  if (!module.registerHooks) throw new Error("these tests need Node 22.15 or newer");
  module.registerHooks({ resolve: (name, ctx, next) => (name === "@vercel/blob" ? { url: target, shortCircuit: true } : next(name, ctx)) });
  const { default: handler } = await import(pathToFileURL(path.resolve(file)).href);
  return { handler, using: real ? `@vercel/blob ${pkg.version}` : "blob-stub.mjs (the package isn't installed)", version: pkg && pkg.version };
}

// Calls the handler with the helpers Vercel's Node.js runtime adds to a request and a reply.
// (https://vercel.com/docs/functions/runtimes/node-js: body is read by type, and throws on broken JSON.)
export async function call(handler, { method = "GET", query = {}, body, type }) {
  const reply = { status: 200, headers: {}, body: "", sent: 0 };
  const req = { method, query, headers: { "content-type": type }, get body() {
    if (body === undefined || !type) return undefined;
    if (/^application\/json/.test(type)) { try { return JSON.parse(body); } catch { throw Object.assign(new Error("Invalid JSON"), { statusCode: 400 }); } }
    if (/^text\/plain/.test(type)) return String(body);
    if (/^application\/octet-stream/.test(type)) return Buffer.from(body);
    if (/^application\/x-www-form-urlencoded/.test(type)) return Object.fromEntries(new URLSearchParams(body));
    return undefined;
  } };
  const res = {
    setHeader(k, v) { if (reply.sent) throw new Error("headers already sent"); reply.headers[k.toLowerCase()] = v; return res; },
    status(c) { reply.status = c; return res; },
    send(b) { return res.end(b); },
    json(o) { res.setHeader("Content-Type", "application/json; charset=utf-8"); return res.end(JSON.stringify(o)); },
    end(b = "") { if (reply.sent++) throw new Error("replied twice"); reply.body = String(b); return res; }
  };
  await handler(req, res);
  if (!reply.sent) throw new Error("no reply was sent");
  return reply;
}
