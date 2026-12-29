"""Makes the logo files in img/ as small as they can be while looking the same. Run after logos change:

    python tools/shrink-logos.py            (then: node tools/prepare.mjs)
    python tools/shrink-logos.py --dry-run  says what it would do, writes nothing

Needs Python 3.10+ with pillow and numpy; SVG logos also need playwright and Chrome (left alone without).

What it does, for every logo listed in logo-data.js that it hasn't done before:
  * sidebar logos are scaled down to the size they are shown at on a 3x phone screen; map logos keep
    their size (they can be zoomed). Nothing is ever scaled up, and proportions stay the same.
  * each one is saved several ways: as WebP with only as many colours as it needs (best for most logos)
    and as ordinary lossy WebP (best for photos and gradients). The smallest that passes check() wins.
    If nothing beats the file already there, that file stays.
  * SVGs are tidied; a heavy one becomes a WebP when that is a good deal smaller to download.
Then it renames the files, updates logo-data.js and deletes files in img/ that nothing uses any more.

File names: img/<tag>.webp is a party's map logo and img/<tag>s.webp (or .svg) its sidebar logo. The tag
comes from the contents of both, so a changed logo always gets a new name (img/ is cached for a year).

tools/logo-shrink.json remembers what has been done: files already shrunk are skipped, and an original
that comes back (logo-data.js was built again) is swapped for its small version without redoing it.
Keep it in git. To redo everything with other settings: restore the original img/ and logo-data.js,
delete it, and run this again.
"""
import argparse, base64, hashlib, io, json, os, re, sys, zlib
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

for v in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ[v] = "1"
if os.name == "nt":
    import ctypes
    if not ctypes.windll.kernel32.SetPriorityClass(ctypes.c_void_p(-1), 0x40):
        raise ctypes.WinError()  # IDLE_PRIORITY_CLASS
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
IMG, DATA, MEMORY = ROOT / "img", ROOT / "logo-data.js", ROOT / "tools" / "logo-shrink.json"

# ---- settings ----
# Longest side in pixels. Sidebar: 52 px box - borders and padding = 38 px of logo, x3 = 114.
# EP badge: 44 px - padding = 34 px, x3 = 102 (114 leaves a little room). Map: as delivered (400).
MAX = {"side": 114, "ep": 114, "map": 400}
# Largest allowed difference from the original, in levels out of 255: over the whole logo, and in its
# worst 8x8 px block. Measured on black and on white, which covers every background in between.
# Last: how much of a smooth area (a gradient, a photo's sky) may show steps, as a share of it.
LIMIT = {"side": (3.0, 6.0, .02), "ep": (3.0, 6.0, .02), "map": (2.5, 7.0, .01)}
STEP = 3.5  # levels; a jump smaller than this between neighbouring 4x4 px blocks isn't seen as a step
COLOURS = [2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 16, 20, 24, 28, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256]
QUALITIES = [60, 65, 70, 75, 80, 85, 90, 95]
RASTER_WIN = 0.7  # an SVG becomes a WebP only if that is under this share of its compressed size


# ---- comparing ----
def on_black_and_white(rgba):
    """The colour of every pixel on black (3 numbers) and on white (3 numbers)."""
    a = rgba[..., 3:].astype(np.float32)
    p = rgba[..., :3] * (a / 255)
    return np.concatenate([p, p + 255 - a], -1).astype(np.float32)

def blocks(x, n):
    h, w = x.shape[0] // n * n, x.shape[1] // n * n
    return x[:h, :w].reshape(h // n, n, w // n, n, -1)

def steps(a, b):
    """Share of the smooth parts of a where b has a visible step that a doesn't (banding)."""
    if min(a.shape[:2]) < 8: return 0.0
    a4 = blocks(a, 4)
    smooth = (a4.max((1, 3)) - a4.min((1, 3))).max(-1) < 14
    off = blocks(b - a, 4).mean((1, 3))
    seen = 0
    for axis in (0, 1):
        both = (smooth[1:] & smooth[:-1]) if axis == 0 else (smooth[:, 1:] & smooth[:, :-1])
        seen += (both & (np.abs(np.diff(off, axis=axis)).max(-1) > STEP)).sum()
    # (At least 200 blocks, so a speck of smooth area doesn't decide for the whole logo.)
    return float(seen / max(200 if a.shape[0] * a.shape[1] > 40000 else 50, smooth.sum()))

def difference(a, b):
    """(overall, worst 8x8 block, steps) between two on_black_and_white pictures of the same size."""
    step = steps(a, b)
    d = (a - b) ** 2
    d = np.maximum(d[..., :3].mean(-1), d[..., 3:].mean(-1))
    h, w = d.shape
    d8 = np.pad(d, ((0, -h % 8), (0, -w % 8))).reshape(-(-h // 8), 8, -(-w // 8), 8).mean((1, 3))
    return float(np.sqrt(d.mean())), float(np.sqrt(d8.max())), step

def check(diff, kind):
    return all(d <= most for d, most in zip(diff, LIMIT[kind]))


# ---- fewer colours ----
class Palette:
    """Picks the best n colours (with their own transparency) for a logo: k-means on on_black_and_white,
    so soft edges stay clean on any background."""
    def __init__(self, rgba):
        self.shape = rgba.shape[:2]
        self.f = on_black_and_white(rgba).reshape(-1, 6)
        q = np.concatenate([self.f[:, :3], 255 + self.f[:, :1] - self.f[:, 3:4]], 1)
        q = (q / 4).round().astype(np.int64)
        _, self.group, n = np.unique(q @ [1, 128, 16384, 2097152], return_inverse=True, return_counts=True)
        self.x = np.stack([np.bincount(self.group, self.f[:, i]) for i in range(6)], 1).astype(np.float32) / n[:, None].astype(np.float32)
        self.w = n ** .75  # small details count for more than their area

    def colours(self, n):
        x, w = self.x, self.w
        c = [x[np.argmax(w)]]
        far = ((x - c[0]) ** 2).sum(1)
        while len(c) < n:
            j = np.argmax(far * np.sqrt(w))
            if far[j] < 1: break
            c.append(x[j])
            far = np.minimum(far, ((x - x[j]) ** 2).sum(1))
        c, x2 = np.array(c), (x ** 2).sum(1)[:, None]
        for _ in range(16):
            near = np.argmin(x2 - 2 * x @ c.T + (c ** 2).sum(1), 1)
            total = np.bincount(near, w, len(c))
            used = total > 0
            new = c.copy()
            new[used] = (np.stack([np.bincount(near, w * x[:, i], len(c)) for i in range(6)], 1)[used] / total[used, None])
            moved = np.abs(new - c).max()
            c = new
            if moved < .05: break
        a = np.clip((255 + c[:, :3] - c[:, 3:]).mean(1), 0, 255)
        a = np.where(a > 252, 255, np.where(a < 3, 0, a.round()))
        rgb = np.where(a[:, None] > 0, c[:, :3] * 255 / np.maximum(a, 1)[:, None], 0)
        rgb = np.where(rgb > 252, 255, np.where(rgb < 3, 0, rgb))  # white is white, not 253
        return np.unique(np.concatenate([np.clip(rgb, 0, 255), a[:, None]], 1).round().astype(np.uint8), axis=0)

    def picture(self, n):
        c = self.colours(n)
        g = on_black_and_white(c)
        # (Grouped pixels are at most 2 levels apart, so the group's nearest colour is the pixel's.)
        near = np.argmin((self.x ** 2).sum(1)[:, None] - 2 * self.x @ g.T + (g ** 2).sum(1), 1)
        return c[near[self.group]].reshape(*self.shape, 4)


def save(im, **options):
    out = io.BytesIO()
    im.save(out, "WEBP", method=6, **options)
    return out.getvalue()

def smallest(options, passes):
    """The first of the options (cheapest first) that passes, by halving; None if the last one doesn't."""
    lo, hi, best = 0, len(options) - 1, None
    while lo <= hi:
        mid = (lo + hi) // 2
        r = passes(options[mid])
        if r is not None: best, hi = r, mid - 1
        else: lo = mid + 1
    return best

def shrink_bitmap(im, kind):
    """(bytes, how, difference) for the smallest good version of a picture."""
    im = im.convert("RGBA")
    if max(im.size) > MAX[kind]:
        s = MAX[kind] / max(im.size)
        # (Pillow weighs colours by their opacity when scaling, so edges don't pick up a halo.)
        im = im.resize(tuple(max(1, round(v * s)) for v in im.size), Image.Resampling.LANCZOS)
    rgba = np.asarray(im)
    if rgba[..., 3].min() == 255: im = im.convert("RGB")
    want, found = on_black_and_white(rgba), []

    pal = Palette(rgba)
    def few(n):
        pic = pal.picture(n)
        d = difference(want, on_black_and_white(pic))
        return (pic, f"{n} colours", d) if check(d, kind) else None
    r = smallest(COLOURS, few)
    if r:
        pic = Image.fromarray(r[0])
        if r[0][..., 3].min() == 255: pic = pic.convert("RGB")
        found.append((save(pic, lossless=True, quality=100), r[1], r[2]))
    else:
        found.append((save(im, lossless=True, quality=100), "lossless", (0.0, 0.0, 0.0)))

    for aq in ((100, 80) if im.mode == "RGBA" else (100,)):
        def lossy(q):
            b = save(im, quality=q, alpha_quality=aq)
            d = difference(want, on_black_and_white(np.asarray(Image.open(io.BytesIO(b)).convert("RGBA"))))
            return (b, f"quality {q}" + (f", edges {aq}" if aq < 100 else ""), d) if check(d, kind) else None
        r = smallest(QUALITIES, lossy)
        if r: found.append(r)
    return min(found, key=lambda f: len(f[0]))


# ---- SVG ----
EDITOR = re.compile(r"\{(?!http://www\.w3\.org/(?:2000/svg|1999/xlink|XML/1998/namespace)\})[^}]*\}")
SVG, XLINK = "{http://www.w3.org/2000/svg}", "{http://www.w3.org/1999/xlink}"

def tidy_svg(text, digits):
    """The same drawing without editor leftovers, comments, spare spaces and extra decimals."""
    import xml.etree.ElementTree as ET
    ET.register_namespace("", SVG[1:-1])
    ET.register_namespace("xlink", XLINK[1:-1])
    root = ET.fromstring(text)
    everything = "".join(root.itertext()) + " ".join(v for e in root.iter() for v in e.attrib.values())
    refs = set(re.findall(r"#([^\s\"')]+)", everything))
    scripted = any(e.tag in (SVG + "style", SVG + "animate", SVG + "script") for e in root.iter())
    number = re.compile(r"-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")
    def short(m, extra=0):
        s = f"{float(m.group()):.{digits + extra}f}"
        if "." in s: s = s.rstrip("0").rstrip(".")
        return {"-0": "0", "": "0"}.get(s, re.sub(r"^(-?)0\.", r"\1.", s))
    def path(d):
        out = []
        for cmd, args in re.findall(r"([a-zA-Z])([^a-zA-Z]*(?:[eE][-+]?\d+[^a-zA-Z]*)*)", d):
            if cmd in "aA":  # flags may be run together with the next number: leave arcs' numbers alone
                out.append(cmd + re.sub(r"[\s,]+", " ", args).strip())
                continue
            row = ""
            for m in number.finditer(args):
                s = short(m)
                row += s if not row or s[0] == "-" or (s[0] == "." and "." in row.rsplit(" ")[-1].rsplit("-")[-1]) else " " + s
            out.append(cmd + row)
        return "".join(out)
    def visit(e):
        for k in list(e.attrib):
            if EDITOR.match(k) or k == "{http://www.w3.org/XML/1998/namespace}space" and not e.tag.startswith(SVG + "t"): del e.attrib[k]
            elif k == "id" and e.attrib[k] not in refs and not scripted: del e.attrib[k]
            elif k == "d": e.attrib[k] = path(e.attrib[k])
            elif k == "points": e.attrib[k] = " ".join(short(m) for m in number.finditer(e.attrib[k]))
            elif k in ("transform", "gradientTransform", "patternTransform"):
                e.attrib[k] = re.sub(r"\s*,\s*|\s+", " ", number.sub(lambda m: short(m, 3), e.attrib[k])).strip()
            elif k in ("x", "y", "x1", "x2", "y1", "y2", "cx", "cy", "r", "rx", "ry", "fx", "fy", "stroke-width", "width", "height") and e is not root and number.fullmatch(e.attrib[k]):
                e.attrib[k] = number.sub(short, e.attrib[k])
            elif k == "style":
                keep = [re.sub(r"\s*:\s*", ":", p.strip(), count=1) for p in e.attrib[k].split(";") if p.strip() and not re.match(r"\s*-(inkscape|adobe)", p)]
                if keep: e.attrib[k] = ";".join(keep)
                else: del e.attrib[k]
        for c in list(e):
            if not isinstance(c.tag, str) or EDITOR.match(c.tag) or c.tag in (SVG + "metadata", SVG + "title", SVG + "desc"):
                e.remove(c)
                continue
            visit(c)
            if c.tag in (SVG + "g", SVG + "defs") and not len(c) and not c.get("id"): e.remove(c)
        if e.tag not in (SVG + "text", SVG + "tspan", SVG + "textPath"):
            if e.tag not in (SVG + "style", SVG + "script") and e.text and not e.text.strip(): e.text = None
            for c in e:
                if c.tail and not c.tail.strip(): c.tail = None
    visit(root)
    return ET.tostring(root, encoding="unicode").replace(" />", "/>")

class Browser:
    """Chrome, to see what an SVG really looks like."""
    def __init__(self):
        from playwright.sync_api import sync_playwright
        self.pw = sync_playwright().start()
        self.chrome = self.pw.chromium.launch(channel="chrome", headless=True, args=["--disable-gpu", "--disable-background-networking"])
        self.page = self.chrome.new_page()
    def draw(self, svg, size):
        png = self.page.evaluate("""async ([src, size]) => {
            const i = new Image(); i.src = src; await i.decode();
            const nw = i.naturalWidth || size, nh = i.naturalHeight || size, s = size / Math.max(nw, nh);
            const c = document.createElement("canvas");
            c.width = Math.max(1, Math.round(nw * s)); c.height = Math.max(1, Math.round(nh * s));
            c.getContext("2d").drawImage(i, 0, 0, c.width, c.height);
            return c.toDataURL().split(",")[1]; }""", ["data:image/svg+xml;base64," + base64.b64encode(svg).decode(), size])
        return Image.open(io.BytesIO(base64.b64decode(png))).convert("RGBA")
    def close(self):
        self.chrome.close(); self.pw.stop()

def shrink_svg(data, kind, browser):
    big = browser.draw(data, MAX[kind] * 4)
    want, found = on_black_and_white(np.asarray(big)), None
    for digits in (0, 1, 2, 3, 4):
        try:
            tidy = tidy_svg(data.decode("utf-8-sig"), digits).encode()
            got = browser.draw(tidy, MAX[kind] * 4)
        except Exception: continue
        # Compared at four times the size it's shown at, so this is strict.
        d = difference(want, on_black_and_white(np.asarray(got))) if got.size == big.size else (99, 99, 1)
        if d[0] <= 1 and d[1] <= 8: found = (tidy, f"tidied, {digits} decimals", d); break
    if not found or len(found[0]) >= len(data) or sent(found[0], "svg") >= sent(data, "svg"): found = (data, "kept", (0.0, 0.0, 0.0))
    # Scaled down from the large drawing: smoother edges than drawing it small.
    flat = shrink_bitmap(big, kind)
    return (flat[0], "drawn, " + flat[1], flat[2]) if len(flat[0]) < RASTER_WIN * sent(found[0], "svg") else found


# ---- the site's files ----
def contents(f):
    b = f.read_bytes()
    return b.replace(b"\r\n", b"\n") if f.suffix == ".svg" else b  # (git changes line ends on Windows)
def digest(b): return hashlib.sha256(b).hexdigest()[:16]
def sent(b, ext): return len(zlib.compress(b, 9)) if ext == "svg" else len(b)  # about what is downloaded
def kind_of(key): return "map" if key.startswith("map/") else "ep" if key.startswith("side/ep/") else "side"
def ext_of(b): return "webp" if b[8:12] == b"WEBP" else "png" if b[:4] == b"\x89PNG" else "jpg" if b[:2] == b"\xff\xd8" else "avif" if b[4:12] == b"ftypavif" else "svg"

def job(a):
    if (ROOT / "scratchpad/stop.txt").exists(): raise SystemExit("Stopped")
    kind, data = a
    if kind not in MAX: raise ValueError(kind)
    out = shrink_bitmap(Image.open(io.BytesIO(data)), kind)
    return out if len(out[0]) < len(data) else (data, "kept", (0.0, 0.0, 0.0))

def main():
    args = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    args.add_argument("--dry-run", action="store_true")
    args.add_argument("--report", help="write a JSON list of what was done to each logo")
    args.add_argument("--workers", type=int, default=4)
    args.add_argument("--resume", action="store_true", help="reuse the partial log from --report with unchanged inputs")
    args = args.parse_args()
    if args.resume and not args.report: args.error("--resume needs --report")

    text = DATA.read_text("utf8")
    found = re.search(r"window\.LOGO_DATA\s*=\s*(\{.*?\})\s*;", text, re.S)
    logos = json.loads(found.group(1))
    memory = json.loads(MEMORY.read_text("utf8")) if MEMORY.exists() else {"done": {}, "tags": {}}
    done, tags = memory["done"], memory["tags"]  # "kind:<original>" -> <small one>;  tag -> what it stands for
    finished = {f"{k.split(':')[0]}:{v}" for k, v in done.items()}

    have = {}  # contents by digest: every file in img/ now
    for f in IMG.iterdir():
        if not f.is_file(): continue  # img/g/ holds generated sidebar groups
        b = contents(f); have[digest(b)] = b
    now = {}   # key -> digest of its file
    for key, file in logos.items():
        if not file.startswith("img/"): continue  # embedded, or somewhere else: not ours
        now[key] = digest(contents(ROOT / file))

    todo = {}
    for key, d in now.items():
        k = f"{kind_of(key)}:{d}"
        if k not in finished and done.get(k) not in have: todo.setdefault(k, key)
    print(f"{len(now)} logos, {len(todo)} files to shrink")
    before = sum(len(b) for b in have.values())
    report, svgs = [], {k: v for k, v in todo.items() if ext_of(have[k.split(":")[1]]) == "svg"}
    def finish(k, r, record=True):
        old, (b, how, diff) = have[k.split(":")[1]], r
        d = digest(b); have[d] = b; done[k] = d
        report.append({"key": todo[k], "from": now[todo[k]], "to": d, "before": len(old), "after": len(b),
            "sent_before": sent(old, ext_of(old)), "sent_after": sent(b, ext_of(b)), "how": how, "diff": [round(x, 3) for x in diff]})
        if record and args.report and not args.dry_run:
            with Path(args.report + ".partial").open("a", encoding="utf8") as log:
                print(json.dumps([k, how, diff, base64.b64encode(b).decode()]), file=log)
    if args.resume:
        with Path(args.report + ".partial").open(encoding="utf8") as log:
            for line in log:
                k, how, diff, data = json.loads(line)
                finish(k, (base64.b64decode(data), how, diff), record=False)
                svgs.pop(k, None)
        print(f"Resumed {len(report)} results", flush=True)
    elif args.report and not args.dry_run:
        Path(args.report + ".partial").write_text("", encoding="utf8")
    rest = [k for k in todo if k not in svgs and done.get(k) not in have]
    if rest:
        with ProcessPoolExecutor(max_workers=args.workers) as pool:
            for i, (k, r) in enumerate(zip(rest, pool.map(job, [(k.split(":")[0], have[k.split(":")[1]]) for k in rest], chunksize=4))):
                finish(k, r)
                if i % 250 == 249: print(f"  {i + 1} of {len(rest)}", flush=True)
    if svgs:
        try: browser = Browser()
        except Exception as e: browser = None; print(f"SVG logos left alone (needs playwright and Chrome): {e}")
        if browser:
            for k in svgs:
                if (ROOT / "scratchpad/stop.txt").exists() or not browser.chrome.is_connected():
                    raise SystemExit("Stopped")
                try: finish(k, shrink_svg(have[k.split(":")[1]], k.split(":")[0], browser))
                except Exception as e: print(f"  {svgs[k]} left alone: {e}")
            browser.close()

    # ---- names: one tag per party, for its map and sidebar logo together ----
    final = {key: done.get(f"{kind_of(key)}:{d}", d) for key, d in now.items()}
    owner = {v: t for t, v in tags.items()}
    files, renamed = {}, {}
    for party in dict.fromkeys(k.split("/", 1)[1] for k in final):
        pair = f"{final.get('map/' + party, '')}+{final.get('side/' + party, '')}"
        if pair not in owner:
            salt = 0
            while True:  # a tag once used for other logos is never used again: browsers may still have those
                n, tag = int(hashlib.sha256(f"{pair}{salt or ''}".encode()).hexdigest(), 16), ""
                for _ in range(5): n, r = divmod(n, 36); tag += "0123456789abcdefghijklmnopqrstuvwxyz"[r]
                if tag not in tags: break
                salt += 1
            tags[tag] = pair; owner[pair] = tag
        for prefix, mark in (("map/", ""), ("side/", "s")):
            if prefix + party in final:
                b = have[final[prefix + party]]
                name = f"img/{owner[pair]}{mark}.{ext_of(b)}"
                files[name] = b; renamed[prefix + party] = name
    logos = {k: renamed.get(k, v) for k, v in logos.items()}

    after = sum(len(b) for b in files.values())
    print(f"img/: {before / 1e6:.2f} MB -> {after / 1e6:.2f} MB in {len(files)} files")
    if args.report: Path(args.report).write_text(json.dumps(report, indent=0), "utf8")
    if args.dry_run: return
    if (ROOT / "scratchpad/stop.txt").exists(): raise SystemExit("Stopped")
    for name, b in files.items():
        f = ROOT / name
        if not f.exists() or contents(f) != b: f.write_bytes(b)
    new = text[:found.start(1)] + json.dumps(logos, ensure_ascii=False, separators=(",", ":")) + text[found.end(1):]
    if new != text: DATA.write_text(new, "utf8", newline="\n")
    lines = lambda d: "{\n" + ",\n".join(f'"{k}":"{v}"' for k, v in sorted(d.items())) + "\n}"
    MEMORY.write_text(f'{{"done":{lines(done)},"tags":{lines(tags)}}}\n', "utf8", newline="\n")
    # Files nothing mentions any more. Looks in every text file of the site, not only logo-data.js.
    mentioned = "".join(f.read_text("utf8", errors="ignore") for d in (ROOT, ROOT / "src", ROOT / "api", ROOT / "tools") if d.exists()
        for f in d.iterdir() if f.suffix in (".html", ".js", ".mjs", ".css", ".json", ".py") and f != MEMORY)
    gone = [f for f in IMG.iterdir() if f.is_file() and f"img/{f.name}" not in files and f.name not in mentioned]
    for f in gone: f.unlink()
    print(f"removed {len(gone)} files no longer used")

if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf8")
    main()
