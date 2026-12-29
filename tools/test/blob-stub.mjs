// The part of @vercel/blob that api/share.js uses, for tests on a computer without the package.
// Behaves like 2.8.2, including its retries and that only an AbortError stops them.
export class BlobError extends Error {}
export class BlobNotFoundError extends BlobError {}

async function ask(query, init) {
  const tries = 1 + parseInt(process.env.VERCEL_BLOB_RETRIES || "10", 10);
  for (let i = 0; ; i++) {
    let error;
    try {
      const r = await fetch(`${process.env.VERCEL_BLOB_API_URL}/?${new URLSearchParams(query)}`, init);
      if (r.ok) return r.json();
      const { error: e = {} } = await r.json();
      if (e.code === "not_found") throw new BlobNotFoundError("Vercel Blob: The requested blob does not exist");
      error = new BlobError(`Vercel Blob: ${e.message}`);
      if (e.code !== "service_unavailable") throw error;
    } catch (e) {
      if (e === error || e instanceof BlobNotFoundError) throw e;
      if (e.name === "AbortError") throw new BlobError("Vercel Blob: The request was aborted.");
      error = e;
    }
    if (i + 1 >= tries) throw error;
    await new Promise(r => setTimeout(r, 1000 * 2 ** i));
  }
}
export const head = (url, { abortSignal } = {}) => ask({ url }, { signal: abortSignal });
export const put = (pathname, body, o) => ask({ pathname }, { method: "PUT", body, signal: o.abortSignal, headers: {
  "x-allow-overwrite": o.allowOverwrite ? "1" : "0", "x-add-random-suffix": o.addRandomSuffix ? "1" : "0", "x-content-type": o.contentType } });
