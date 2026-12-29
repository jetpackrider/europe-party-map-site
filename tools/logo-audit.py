#!/usr/bin/env python
"""Checks that every party's logo can be seen everywhere the site shows it.

    python tools/logo-audit.py --out DIR            score every logo, write DIR/report.json and report.txt
    python tools/logo-audit.py --out DIR --sheets   also draw labelled contact sheets of ALL parties
    python tools/logo-audit.py --out DIR --pairs    before/after sheets of the logos in tools/logo-fixes.json
    python tools/logo-audit.py --apply              put the fixes in tools/logo-fixes.json back into
                                                    logo-data.js (run after regenerating that file)

Needs Python 3 with Pillow and numpy, Node (to read the site's data files), and Chrome (to draw SVGs).
Chrome's place can be given in the CHROME environment variable. DIR should be outside the repo.
Scores and drawn SVGs are kept in DIR, so a second run only looks at what is new. Use an empty DIR after
changing how logos are scored.

Backgrounds checked, as the page paints them (src/20-parties.js, 40-paint.js, 50-sidebar.js):
  side   sidebar logo in its 52 px square: white, or the party colour if listed in LOGO_LIGHT
  map    map logo on the party's colour
  ep     the same map logo on the colour of the party's first EP group, or grey if it has none
  badge  EP group logos on white
Parties without a logo get a text label, whose colour against its background is checked instead.

How a logo is scored: wherever the logo has an outline or a colour change of its own (seen by laying it on
white and on black), is that edge still there on the real background? `lost` is the share that isn't.
`worst` is the same for the worst part of the logo (a 5 x 5 grid), so a name that vanishes next to a
visible symbol is caught. `contrast` is the WCAG contrast of the logo's best-standing-out fifth.
A flag means "look at this", not "this is broken": a white plate on white also counts as lost.
"""
import argparse, base64, hashlib, io, json, os, re, subprocess, sys, tempfile
from pathlib import Path

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")  # small pictures: more threads only heat the PC
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
FIXES = ROOT / "tools" / "logo-fixes.json"
CHROME = os.environ.get("CHROME", r"C:\Program Files\Google\Chrome\Application\chrome.exe")
NO_EP = "#9aa0a6"
SIDE_PX = 38   # 52 px square minus border and padding
MAP_DIAG = 48  # diagonal of a middling logo on the map, in CSS px
DPR = 2


# ---------- The site's data ----------
def load_site():
    js = r"""
      const fs=require("fs"),vm=require("vm"),w={},c={window:w};vm.createContext(c);
      for(const f of ["parties.js","logo-data.js","regions.js"])vm.runInContext(fs.readFileSync(f,"utf8"),c);
      const names={};for(const m of Object.values(w.REGION_INDEX))for(const r of m)names[r[0]]=names[r[0]]||r[1];
      Object.assign(names,w.COUNTRY_NAMES);
      const out=new Map();
      for(const k in w.PARTIES){const e=w.PARTIES[k],f=k.split("-")[0].toLowerCase();
        for(const p of (Array.isArray(e)?e:e.parties)){p._folder=p._folder||f;const id=p._folder+"/"+p.id;
          if(!out.has(id))out.set(id,{key:id,name:p.name,abbr:p.abbr,ep:p.ep,color:p.color,colors:[],regions:[]});
          const o=out.get(id);o.regions.push(k);if(!o.colors.includes(p.color))o.colors.push(p.color);}}
      process.stdout.write(JSON.stringify({parties:[...out.values()],names,ep:w.EP_GROUPS,data:w.LOGO_DATA,light:w.LOGO_LIGHT}));
    """
    return json.loads(subprocess.run(["node", "-e", js], cwd=ROOT, capture_output=True, check=True).stdout.decode("utf8"))


def eps_of(p, site):
    e = p["ep"]
    return [k for k in (e if isinstance(e, list) else [e] if e else []) if k in site["ep"]]


def rgb(h):
    h = h.lstrip("#")
    if len(h) == 3: h = "".join(c + c for c in h)
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def label_ink(h):  # ink() in src/30-state.js
    r, g, b = (v / 255 for v in rgb(h))
    return "#111111" if 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6 else "#ffffff"


def short_label(p):
    return p["abbr"] or "".join(w[0] for w in p["name"].split())[:3]


# ---------- Pictures ----------
def draw_svgs(files, cache, size=400):
    """SVGs drawn by Chrome, `size` px on the longest side, clear background."""
    def png(f): return cache / (Path(f).stem + ("" if size == 400 else f"-{size}") + ".png")
    todo = [f for f in files if not png(f).exists()]
    cols = max(1, 2000 // size)
    for at in range(0, len(todo), cols * cols):
        part = todo[at:at + cols * cols]
        cells = "".join(f'<img src="{(ROOT / f).as_uri()}">' for f in part)
        page = cache / "_page.html"
        page.write_text(f"<style>*{{margin:0;padding:0}}body{{width:{size * cols}px;font-size:0}}img{{width:{size}px;height:{size}px;object-fit:contain}}</style>{cells}", "utf8")
        shot = cache / "_page.png"
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as prof:
            # One browser at a time; run() waits for it, and ends it if it hangs.
            subprocess.run([CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars", f"--user-data-dir={prof}", "--default-background-color=00000000",
                            "--virtual-time-budget=8000", f"--window-size={size * cols},{size * cols}", f"--screenshot={shot}", page.as_uri()],
                           check=True, capture_output=True, timeout=300)
        im = Image.open(shot).convert("RGBA")
        for i, f in enumerate(part):
            x, y = i % cols * size, i // cols * size
            im.crop((x, y, x + size, y + size)).save(png(f))


class Pictures:
    def __init__(self, cache):
        self.cache, self.mem = cache, {}
        cache.mkdir(parents=True, exist_ok=True)

    def get(self, f):
        if f not in self.mem:
            p = ROOT / f
            if p.suffix == ".svg":
                draw_svgs([f], self.cache)
                p = self.cache / (p.stem + ".png")
            im = Image.open(p)
            im.load()
            self.mem[f] = im.convert("RGBA")
        return self.mem[f]

    def large(self, f):
        """For cutting a part out of a sidebar logo: SVGs are drawn bigger, so the part stays sharp."""
        if not f.endswith(".svg"): return self.get(f)
        draw_svgs([f], self.cache, 1600)
        return Image.open(self.cache / (Path(f).stem + "-1600.png")).convert("RGBA")


def shrink(im, w, h):
    """Resize without dark or light fringes from see-through pixels."""
    a = np.asarray(im, dtype=np.float32) / 255
    a = np.dstack([a[..., :3] * a[..., 3:], a[..., 3]])
    chans = [np.asarray(Image.fromarray(a[..., i]).resize((max(1, w), max(1, h)), Image.LANCZOS if w < im.width else Image.BICUBIC)) for i in range(4)]
    return np.clip(np.dstack(chans), 0, 1)  # premultiplied


def fit_side(im, k):
    s = SIDE_PX * k / max(im.size)
    return round(im.width * s), round(im.height * s)


def fit_map(im, diag):
    s = diag / (im.width ** 2 + im.height ** 2) ** .5
    return round(im.width * s), round(im.height * s)


def over(pre, bg):
    return pre[..., :3] + (1 - pre[..., 3:]) * (np.array(rgb(bg), dtype=np.float32) / 255)


# ---------- Scoring ----------
def linear(c):
    return np.where(c <= .04045, c / 12.92, ((np.clip(c, 0, 1) + .055) / 1.055) ** 2.4)


def oklab(c):
    m1 = np.array([[.4122214708, .5363325363, .0514459929], [.2119034982, .6806995451, .1073969566], [.0883024619, .2817188376, .6299787005]])
    m2 = np.array([[.2104542553, .793617785, -.0040720468], [1.9779984951, -2.428592205, .4505937099], [.0259040371, .7827717662, -.808675766]])
    return np.cbrt(np.clip(linear(c) @ m1.T, 0, None)) @ m2.T * 100  # 0..100, so 2 is just noticeable, 10 clear


def luminance(c):
    return linear(c) @ np.array([.2126, .7152, .0722])


def ratio(a, b):
    return (np.maximum(a, b) + .05) / (np.minimum(a, b) + .05)


def text_contrast(a, b):
    return float(ratio(luminance(np.array(rgb(a)) / 255), luminance(np.array(rgb(b)) / 255)))


def edges(img, d=2):
    out = np.zeros(img.shape[:2], dtype=np.float32)
    dx = np.linalg.norm(img[:, d:] - img[:, :-d], axis=2)
    dy = np.linalg.norm(img[d:] - img[:-d], axis=2)
    out[:, d // 2:-(d - d // 2)] = dx
    out[d // 2:-(d - d // 2)] = np.maximum(out[d // 2:-(d - d // 2)], dy)
    return out


def score(pre, bg):
    ys, xs = np.nonzero(pre[..., 3] > .1)
    fills = 0
    if len(ys):
        fills = max(np.ptp(ys) + 1, np.ptp(xs) + 1) / max(pre.shape[:2])
        pre = pre[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    alpha = pre[..., 3]
    res = {"fills": round(float(fills), 2), "cover": round(float(alpha.mean()), 3)}
    pre = np.pad(pre, ((3, 3), (3, 3), (0, 0)))
    if alpha.max() < .2: return {**res, "lost": 1, "worst": 1, "contrast": 1, "stand": 0}
    seen = over(pre, bg)
    lab, base = oklab(seen), oklab(np.array(rgb(bg)) / 255)
    real = edges(lab)
    own = np.maximum(edges(oklab(over(pre, "#ffffff"))), edges(oklab(over(pre, "#000000"))))
    # The straight rim of a picture that fills its frame isn't a detail worth seeing.
    h, w = own.shape
    rim = np.zeros((h, w), bool); rim[:6] = rim[-6:] = rim[:, :6] = rim[:, -6:] = True
    solid = alpha.mean() > .9
    m = (own > 22) & ~(rim & solid)
    ink = pre[..., 3] > .5
    diff = np.linalg.norm(lab - base, axis=2)
    res["stand"] = round(float((diff[ink] > 12).mean()) if ink.any() else 0, 3)
    c = ratio(luminance(seen), luminance(np.array(rgb(bg)) / 255))
    vals = np.sort(c[ink]) if ink.any() else np.array([1.])
    res["contrast"] = round(float(vals[int(len(vals) * .8):].mean()), 2)
    if not m.any(): return {**res, "lost": 0, "worst": 0}
    gone = m & (real < np.minimum(11, own * .5))
    res["lost"] = round(float(gone.sum() / m.sum()), 3)
    worst, n = 0, 5
    for i in range(n):
        for j in range(n):
            s = np.s_[h * i // n:h * (i + 1) // n, w * j // n:w * (j + 1) // n]
            if m[s].sum() > max(12, m.sum() * .02): worst = max(worst, float(gone[s].sum() / m[s].sum()))
    res["worst"] = round(worst, 3)
    return res


def flags(where, s):
    f = []
    if s["lost"] > .3 or (s["worst"] > .6 and s["lost"] > .1): f.append("part vanishes")
    if s["contrast"] < (1.5 if where == "ep" else 1.7): f.append("faint")
    if s["cover"] < .04: f.append("nearly empty")
    if s["fills"] < .7: f.append("small in its frame")
    if max(s["size"]) < 48: f.append("tiny file")
    if max(s["size"]) / min(s["size"]) > 9: f.append("very long")
    return f


def places(p, site):
    """Everywhere a party's logo is shown: (where, file or None, background)."""
    side, mp = site["data"].get("side/" + p["key"]), site["data"].get("map/" + p["key"])
    eps = eps_of(p, site)
    out = []
    for c in p["colors"]:
        out.append(("side", side, c if not side or "side/" + p["key"] in site["lightset"] else "#ffffff"))
        out.append(("map", mp, c))
    out.append(("ep", mp, site["ep"][eps[0]]["color"] if eps else NO_EP))
    return out


def audit(site, pics, out):
    svgs = sorted({f for f in site["data"].values() if f.endswith(".svg")})
    draw_svgs(svgs, pics.cache)
    store = out / "scores.json"
    old = json.loads(store.read_text("utf8")) if store.exists() else {}

    def scored(f, where, bg):
        k = f"{f} {'map' if where == 'ep' else where} {bg}"
        if k not in old:
            im = pics.get(f)
            size = fit_map(im, MAP_DIAG * DPR) if where in ("map", "ep") else fit_side(im, DPR)
            old[k] = {**score(shrink(im, *size), bg), "size": list(im.size)}
        return old[k]

    rows = []
    for p in site["parties"]:
        for where, f, bg in places(p, site):
            row = {"key": p["key"], "where": where, "bg": bg, "file": f}
            if not f:
                ink = "#ffffff" if where == "ep" else label_ink(bg)
                row.update(label=short_label(p), contrast=round(text_contrast(ink, bg), 2))
                row["flags"] = ["faint label"] if row["contrast"] < 2.5 else []
            else:
                try:
                    row.update(scored(f, where, bg))
                    row["flags"] = flags(where, row)
                except Exception as e:
                    row["flags"] = [f"broken: {e}"]
            rows.append(row)
    for k, f in site["data"].items():
        if k.startswith("side/ep/"):
            row = {"key": k[5:], "where": "badge", "bg": "#ffffff", "file": f, **scored(f, "side", "#ffffff")}
            row["flags"] = flags("side", row)
            rows.append(row)
    store.write_text(json.dumps(old), "utf8")
    bad = [r for r in rows if r["flags"]]
    (out / "report.json").write_text(json.dumps(rows, indent=0), "utf8")
    lines = [f'{r["key"]:22} {r["where"]:5} {r["bg"]} lost {r.get("lost", "-"):<6} worst {r.get("worst", "-"):<6} contrast {r["contrast"] if "contrast" in r else "-":<6} {", ".join(r["flags"])}' for r in bad]
    summary = (f'{len(site["parties"])} parties, {len(set(site["data"].values()))} logo files, {len(rows)} logo-on-background checks, '
               f'{len(bad)} flagged ({len({r["key"] for r in bad})} parties)')
    (out / "report.txt").write_text(summary + "\n" + "\n".join(lines) + "\n", "utf8")
    print(summary)
    return rows


# ---------- Contact sheets ----------
def font(size, bold=False):
    try: return ImageFont.truetype("segoeuib.ttf" if bold else "segoeui.ttf", size)
    except OSError: return ImageFont.load_default(size)


def tile(pics, where, f, bg, label, T):
    base = Image.new("RGB", (T, T), bg)
    if not f:
        d = ImageDraw.Draw(base)
        d.text((T / 2, T / 2), label, font=font(max(12, min(40, int(1.5 * T / max(2, len(label))))), True), fill="#ffffff" if where == "ep" else label_ink(bg), anchor="mm")
        return base
    im = pics.get(f)
    w, h = fit_side(im, T / 46) if where == "side" else fit_map(im, T * .98)
    a = shrink(im, w, h)
    x, y = (T - a.shape[1]) // 2, (T - a.shape[0]) // 2
    arr = np.asarray(base).astype(np.float32) / 255
    s = np.s_[y:y + a.shape[0], x:x + a.shape[1]]
    arr[s] = a[..., :3] + (1 - a[..., 3:]) * arr[s]
    return Image.fromarray((np.clip(arr, 0, 1) * 255 + .5).astype(np.uint8))


def sheets(cells, out, name, T=104, cols=5, rows=12):
    """cells: (caption, [(pics, where, file, bg, label), ...])"""
    out.mkdir(parents=True, exist_ok=True)
    n = max(len(c[1]) for c in cells)
    W, H = n * (T + 2) + 10, T + 20
    made = []
    for at in range(0, len(cells), cols * rows):
        part = cells[at:at + cols * rows]
        im = Image.new("RGB", (cols * W, -(-len(part) // cols) * H), "#d8d8d8")
        d = ImageDraw.Draw(im)
        for i, (cap, tiles) in enumerate(part):
            x, y = i % cols * W + 4, i // cols * H + 2
            d.text((x, y - 1), cap, font=font(12, True), fill="#000")
            for j, t in enumerate(tiles): im.paste(tile(*t, T), (x + j * (T + 2), y + 15))
        f = out / f"{name}-{at // (cols * rows) + 1:02}.png"
        im.save(f)
        made.append(f)
    return made


def caption(p, site):
    return f'{p["key"]} · {site["names"].get(p["regions"][0], p["regions"][0])[:14]} · {"/".join(eps_of(p, site)) or "-"}'


# ---------- Fixes ----------
# tools/logo-fixes.json lists every correction. "light" entries add a sidebar logo to LOGO_LIGHT (or take it
# out); "map" and "side" entries point a logo at a corrected copy. Each copy is made from the picture it
# replaces by a short recipe, so it can be made again if the file is gone. A picture is recognised by its
# name or, if it was only re-compressed, by its look; if the owner has since put in a different logo the
# fix is skipped and reported.
#   recolour  {pick, region, to, clear}   chosen parts get the colour `to`, or go see-through
#   under     {shape, box, to}            a disc/box/the enclosed holes behind the logo get the colour `to`
#   ramp      {region, light, from, to}   darkest..lightest within `light` become the colours from..to
#   side      {crop}                      start from (that part of) the party's sidebar logo instead
#   cut       {crop, pick, region}        what is picked in (that part of) the sidebar logo goes see-through
# pick: {hue: [from, to] degrees, chroma: [lo, hi], light: [lo, hi]} in OKLCH, 0..100. Left out = everything.
# region: {box: [x, y, w, h]} or {ring: [inner, outer]}, as fractions. Left out = the whole picture.
ALIKE = 3


def look(im):
    a = shrink(im, 16, 16)
    return f"{im.width}x{im.height}:" + base64.b64encode((a * 255 + .5).astype(np.uint8).tobytes()).decode()


def unlike(a, b):
    """How different two looks are, in colour levels (0..255). Below ALIKE it is the same logo."""
    (sa, da), (sb, db) = a.split(":"), b.split(":")
    (wa, ha), (wb, hb) = (map(int, s.split("x")) for s in (sa, sb))
    if abs(wa / ha - wb / hb) > .02 * wa / ha: return 255
    x, y = (np.frombuffer(base64.b64decode(d), np.uint8).astype(int) for d in (da, db))
    return np.abs(x - y).mean()


def ramp(x, lo, hi): return np.clip((x - lo) / max(hi - lo, 1e-6), 0, 1)


def band(x, lo, hi, soft): return ramp(x, lo - soft, lo) * (1 - ramp(x, hi, hi + soft))


def picked(px, pick):
    lab = oklab(px)
    m = np.ones(px.shape[:2])
    if "light" in pick: m = m * band(lab[..., 0], *pick["light"], 3)
    if "chroma" in pick: m = m * band(np.hypot(lab[..., 1], lab[..., 2]), *pick["chroma"], 2)
    if "hue" in pick:
        a, b = pick["hue"]
        h = (np.degrees(np.arctan2(lab[..., 2], lab[..., 1])) - a) % 360
        m = m * (h <= (b - a) % 360)
    return m


def region(size, r):
    h, w = size
    y, x = (np.mgrid[0:h, 0:w] + .5) / np.array([h, w]).reshape(2, 1, 1)
    if not r: return np.ones(size)
    if "ring" in r:
        d = np.hypot((x - .5) * 2, (y - .5) * 2)
        return ((d >= r["ring"][0]) & (d <= r["ring"][1])).astype(float)
    bx, by, bw, bh = r["box"]
    return ((x >= bx) & (x <= bx + bw) & (y >= by) & (y <= by + bh)).astype(float)


def enclosed(alpha):
    """1 where a see-through pixel can't be reached from outside, and under the ink."""
    pad = Image.fromarray((np.pad(alpha, 1) > .5).astype(np.uint8) * 255).copy()
    ImageDraw.floodfill(pad, (0, 0), 128)
    return (np.asarray(pad)[1:-1, 1:-1] != 128).astype(float)


def cropped(im, crop, size):
    x, y, w, h = crop
    box = (x * im.width, y * im.height, (x + w) * im.width, (y + h) * im.height)
    pre = im.convert("RGBA").convert("RGBa").resize(size, Image.LANCZOS if box[2] - box[0] > size[0] else Image.BICUBIC, box=box).convert("RGBA")
    return np.asarray(pre).astype(np.float64) / 255


def corrected(im, recipe, side=None):
    a = np.asarray(im.convert("RGBA")).astype(np.float64) / 255
    px, al = a[..., :3], a[..., 3]
    for st in recipe:
        where = region(al.shape, st.get("region"))
        to = np.array(rgb(st["to"])) / 255 if "to" in st else None
        if st["op"] == "recolour":
            m = where * picked(px, st.get("pick", {}))
            if to is None: al = al * (1 - m)
            else: px = px + m[..., None] * (to - px)
        elif st["op"] == "side":
            a = cropped(side, st["crop"], im.size)
            px, al = a[..., :3], a[..., 3]
        elif st["op"] == "cut":
            a = cropped(side, st["crop"], im.size)
            al = al * (1 - where * a[..., 3] * picked(a[..., :3], st["pick"]))
        elif st["op"] == "ramp":
            t = ramp(oklab(px)[..., 0], *st["light"])[..., None]
            m = (where * picked(px, st.get("pick", {})))[..., None]
            src = np.array(rgb(st["from"])) / 255
            px = px * (1 - m) + m * (src + t * (to - src))
        elif st["op"] == "under":
            h, w = al.shape
            if st["shape"] == "enclosed": m = enclosed(al)
            else:
                k = 8
                bx, by, bw, bh = st["box"]
                big = Image.new("L", (w * k, h * k))
                draw = ImageDraw.Draw(big)
                (draw.ellipse if st["shape"] == "disc" else draw.rectangle)([bx * w * k, by * h * k, (bx + bw) * w * k - 1, (by + bh) * h * k - 1], fill=255)
                m = np.asarray(big.resize((w, h), Image.BOX)) / 255
            m = m * where
            out = al + m * (1 - al)
            px = (px * al[..., None] + to * (m * (1 - al))[..., None]) / np.maximum(out, 1e-6)[..., None]
            al = out
        else: raise ValueError(st["op"])
    return Image.fromarray((np.clip(np.dstack([px, al]), 0, 1) * 255 + .5).astype(np.uint8), "RGBA")


def save_logo(im):
    """As WebP, named after its own contents like every other logo file."""
    best = None
    for opt in ({"lossless": True}, {"quality": 90, "alpha_quality": 100}):
        b = io.BytesIO()
        im.save(b, "WEBP", method=6, **opt)
        if best is None or len(b.getvalue()) < len(best): best = b.getvalue()
    f = f"img/{hashlib.sha1(best).hexdigest()[:12]}.webp"
    if not (ROOT / f).exists(): (ROOT / f).write_bytes(best)
    return f


def write_data(data, light):
    p = ROOT / "logo-data.js"
    text = p.read_bytes().decode("utf8")
    for name, value in (("LOGO_DATA", data), ("LOGO_LIGHT", light)):
        start = text.index(f"window.{name} = ") + len(f"window.{name} = ")
        _, n = json.JSONDecoder().raw_decode(text[start:])
        text = text[:start] + json.dumps(value, separators=(",", ":"), ensure_ascii=False) + text[start + n:]
    p.write_bytes(text.encode("utf8"))


def apply_fixes(cache):
    site, pics = load_site(), Pictures(cache)
    data, light = site["data"], set(site["light"])
    fixes = json.loads(FIXES.read_text("utf8"))
    done = already = 0
    problems = []

    def distance(key, name, seen):
        return 0 if data[key] == name else unlike(look(pics.get(data[key])), seen)

    for x in fixes["images"]:
        k = x["key"]
        if k not in data: problems.append(f"{k}: no longer has a logo"); continue
        if data[k] == x.get("new"): already += 1; continue
        if "old" in x:
            old, new = distance(k, x["old"], x["oldLook"]), distance(k, x["new"], x["newLook"])
            if min(old, new) >= ALIKE:
                problems.append(f"{k}: the logo has changed since it was corrected, so it was left as it is"); continue
            if new < old: already += 1; continue
        if "new" not in x or not (ROOT / x["new"]).exists():
            src = pics.get(data[k])
            side = data.get(k.replace("map/", "side/", 1))
            x["old"], x["oldLook"] = data[k], look(src)
            x["new"] = save_logo(corrected(src, x["recipe"], side and pics.large(side)))
            x["newLook"] = look(pics.get(x["new"]))
        data[k] = x["new"]
        done += 1
    for x in fixes["light"]:
        k = x["key"]
        if k not in data: problems.append(f"{k}: no longer has a logo"); continue
        x.setdefault("file", data[k])
        x.setdefault("look", look(pics.get(data[k])))
        if distance(k, x["file"], x["look"]) >= ALIKE:
            problems.append(f"{k}: the logo has changed, so its background was left as it is"); continue
        if (k in light) == x["onColour"]: already += 1; continue
        (light.add if x["onColour"] else light.discard)(k)
        done += 1
    write_data(data, sorted(light))
    FIXES.write_text(json.dumps(fixes, indent=1, ensure_ascii=False) + "\n", "utf8", newline="\n")
    print(f"{done} fixes applied, {already} already in place")
    for p in problems: print("CHECK", p)


def pair_sheets(site, pics, out):
    fixes = json.loads(FIXES.read_text("utf8"))
    P = {p["key"]: p for p in site["parties"]}
    old = {x["key"]: x["old"] for x in fixes["images"]}
    turned = {x["key"]: not x["onColour"] for x in fixes["light"]}
    cells = []
    for id in sorted({k.split("/", 1)[1] for k in [*old, *turned]}):
        p = P[id]
        after = places(p, site)[-3:]
        before = []
        for where, f, bg in after:
            key = ("side/" if where == "side" else "map/") + id
            if where == "side" and key in turned: bg = p["color"] if turned[key] else "#ffffff"
            before.append((where, old.get(key, f), bg))
        # Before on the left, after on the right.
        cells.append((caption(p, site) + "   BEFORE | AFTER", [(pics, w, f, bg, "") for w, f, bg in before + after]))
    return sheets(cells, out / "pairs", "fixed", T=128, cols=2, rows=11)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", help="folder for the reports, sheets and drawn SVGs")
    ap.add_argument("--sheets", action="store_true")
    ap.add_argument("--pairs", action="store_true")
    ap.add_argument("--apply", action="store_true")
    a = ap.parse_args()
    if not a.out and not a.apply: ap.error("--out DIR or --apply is needed")
    out = Path(a.out or tempfile.mkdtemp(prefix="logo-audit-"))
    out.mkdir(parents=True, exist_ok=True)
    if a.apply: apply_fixes(out / "svg-cache")
    if not a.out: return
    site = load_site()
    site["lightset"] = set(site["light"])
    pics = Pictures(out / "svg-cache")
    audit(site, pics, out)
    if a.sheets:
        ps = sorted(site["parties"], key=lambda p: p["key"].split("/"))
        cells = [(caption(p, site), [(pics, w, f, bg, short_label(p)) for w, f, bg in places(p, site)][-3:]) for p in ps]
        print(len(sheets(cells, out / "sheets", "all")), "sheets")
        badges = [(k[8:], [(pics, "side", f, "#ffffff", "")]) for k, f in site["data"].items() if k.startswith("side/ep/")]
        sheets(badges, out / "sheets", "ep-badges", T=140, cols=8, rows=1)
    if a.pairs: print(len(pair_sheets(site, pics, out)), "before/after sheets")


if __name__ == "__main__":
    main()
