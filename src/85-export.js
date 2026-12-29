  // ---------- Save image ----------
  // An SVG drawn as an image can't fetch files, so each logo is put into it as a data URL.
  // (Redrawn as PNG rather than copied as WebP: that is known to work inside an SVG in every browser.)
  // Returns null for a logo that can't be read: a failed download, or a loose file when the page
  // is opened from disk (run update-logos.bat to embed those).
  function toDataURL(img) {
    if (!img) return null;
    try {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth || 256;
      c.height = img.naturalHeight || 256;
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL("image/png");
    } catch (e) { return null; }
  }
  // All files at the same time, then one by one into data URLs, letting the page breathe in between.
  async function readLogos(hrefs) {
    const imgs = await Promise.all(hrefs.map(src => new Promise(res => {
      const i = new Image();
      i.crossOrigin = "anonymous";
      i.onload = () => res(i);
      i.onerror = () => res(null);
      i.src = src;
    })));
    const data = new Map();
    let t = performance.now();
    for (let i = 0; i < hrefs.length; i++) {
      data.set(hrefs[i], toDataURL(imgs[i]));
      if (performance.now() - t > 40) { await new Promise(r => setTimeout(r)); t = performance.now(); }
    }
    return data;
  }
  const toImg = svg => new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error("the map couldn't be drawn as an image"));
    i.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  });
  const boxOf = el => {
    try { const b = el.getBBox(); return b.width ? { x: b.x + b.width / 2, y: b.y + b.height / 2, r: Math.hypot(b.width, b.height) / 2 } : null; } catch (e) { return null; }
  };

  let saving = false; // one at a time: a second click while an image is being made does nothing
  document.getElementById("btn-png").onclick = async () => {
    if (saving) return;
    saving = true;
    try {
      const { missing } = await saveImage();
      if (missing) notice(`${missing} logo${missing === 1 ? "" : "s"} couldn't be included in the image.` +
        (LOCAL ? " Double-click update-logos.bat in the project folder, refresh, and try again." : " Please try again in a moment."));
    } catch (e) {
      console.error(e);
      notice("The image couldn't be made. Please try again in a moment.");
    } finally { saving = false; }
  };

  // Always the whole map on screen (Europe or North America), inside a frame with a title and the EP-group tally.
  async function saveImage() {
    // Everything that can change while the logos are being read (the map on screen, the picks, the
    // colours) is taken now, before the first await: the image shows the map as it was when clicked.
    const m = cur, view = m.full, mode = state.mode;
    const fileName = { na: "my-north-america-map.png", as: "my-asia-map.png" }[m.continent] || "my-europe-map.png";
    const picks = picksHere().map(id => ({ id, p: findParty(id, state.choices[id]) })).filter(x => x.p);
    const clone = m.svg.cloneNode(true);
    clone.removeAttribute("style"); // (hidden, or slid aside by a drag)
    const W = 2400, H = Math.round(W * view.h / view.w);
    clone.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
    clone.setAttribute("width", W);
    clone.setAttribute("height", H);
    clone.querySelectorAll(".overlay").forEach(el => el.remove());
    const bg = document.createElementNS(NS, "rect");
    // Use the page's current theme colours (light or dark) for the sea, land and borders.
    const css = getComputedStyle(document.documentElement);
    const tok = n => css.getPropertyValue(n).trim();
    Object.entries({ x: view.x, y: view.y, width: view.w, height: view.h, fill: tok("--ocean") || "#dfe9f1" }).forEach(([k, v]) => bg.setAttribute(k, v));
    clone.insertBefore(bg, clone.firstChild);
    const st = document.createElementNS(NS, "style");
    st.textContent = `.region,.micro{fill:${tok("--land")};stroke:${tok("--land-border")};stroke-width:1.2}`;
    clone.insertBefore(st, bg.nextSibling);
    // Picked regions keep their colour: it is set inline on each shape, which beats the rule above.
    const panel = tok("--panel") || "#fff", ink = tok("--ink") || "#16181d", muted = tok("--muted") || "#6b7280", line = tok("--line") || "#e3e6ea";
    // The inset: only when a region lying wholly inside its area has a pick (a cut-off Hispaniola doesn't count).
    const inside = id => (m.shapes[id] || []).every(el => {
      const b = el.getBBox(), i = m.inset;
      return b.x >= i.x && b.y >= i.y && b.x + b.width <= i.x + i.w && b.y + b.height <= i.y + i.h;
    });
    const ins = m.inset && picks.some(x => inside(x.id)) ? m.inset : null;
    const live = [...m.svg.querySelectorAll("g.map-logo")], copies = [...clone.querySelectorAll("g.map-logo")];
    const boxes = live.map(boxOf);

    // A logo still on its way to the map (just picked, or the map just opened) is waited for, up to 10 seconds.
    const late = live.map((g, i) => i).filter(i => !live[i].firstElementChild);
    for (const end = Date.now() + 10000; late.some(i => live[i].isConnected && !live[i].firstElementChild) && Date.now() < end;) await new Promise(r => setTimeout(r, 50));
    late.forEach(i => { copies[i].innerHTML = live[i].innerHTML; boxes[i] = boxOf(live[i]); });

    // Each logo file is read once, however many regions show it, and all at the same time.
    const images = [...clone.querySelectorAll("image")].filter(im => !im.getAttribute("href").startsWith("data:"));
    const data = await readLogos([...new Set(images.map(im => im.getAttribute("href")))]);
    let missing = 0;
    images.forEach(im => { const d = data.get(im.getAttribute("href")); if (d) im.setAttribute("href", d); else { im.remove(); missing++; } });

    // The inset is the same drawing, zoomed to its area and as tall as the map.
    const IW = ins ? Math.round(H * ins.w / ins.h) : 0, GAP = 60;
    let insetClone = null;
    if (ins) {
      insetClone = clone.cloneNode(true);
      insetClone.setAttribute("viewBox", `${ins.x} ${ins.y} ${ins.w} ${ins.h}`);
      insetClone.setAttribute("width", IW);
      insetClone.setAttribute("height", H);
      Object.entries({ x: ins.x, y: ins.y, width: ins.w, height: ins.h }).forEach(([k, v]) => insetClone.firstChild.setAttribute(k, v));
      insetClone.querySelector("style").textContent = st.textContent.replace("stroke-width:1.2", `stroke-width:${1.5 * ins.h / H}`);
      // Logos are sized to their island, so most stay tiny even enlarged: grow each one towards
      // MIN_R (map units), but only up to just over half the distance to the nearest other logo.
      const MIN_R = 55;
      insetClone.querySelectorAll("g.map-logo").forEach((el, i) => {
        const b = boxes[i];
        if (!b || b.r >= MIN_R) return;
        let near = Infinity;
        boxes.forEach((o, j) => { if (o && j !== i) near = Math.min(near, Math.hypot(o.x - b.x, o.y - b.y)); });
        const s = Math.min(MIN_R, 0.55 * near) / b.r;
        if (s > 1) el.setAttribute("transform", `translate(${b.x} ${b.y}) scale(${s}) translate(${-b.x} ${-b.y})`);
      });
    }
    const [img, insetImg] = await Promise.all([toImg(clone), insetClone ? toImg(insetClone) : null]);

    // Frame: margin, title above, legend below; the inset (if any) right of the map.
    const M = 60, TOP = 150, BOTTOM = 230;
    const CW = W + (ins ? GAP + IW : 0); // content width
    const FW = CW + 2 * M, FH = H + TOP + BOTTOM;
    function draw(c, size) {
      c.width = Math.round(FW * size); c.height = Math.round(FH * size);
      const g = c.getContext("2d");
      if (size !== 1) g.scale(size, size);
      const font = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
      g.fillStyle = panel; g.fillRect(0, 0, FW, FH);
      g.drawImage(img, M, TOP, W, H);
      g.strokeStyle = line; g.lineWidth = 4; g.strokeRect(M - 2, TOP - 2, W + 4, H + 4);
      if (ins) {
        const ix = M + W + GAP, k = W / view.w;
        g.drawImage(insetImg, ix, TOP, IW, H);
        g.strokeRect(ix - 2, TOP - 2, IW + 4, H + 4);
        // Outline on the map of the area the inset enlarges.
        g.strokeStyle = muted; g.lineWidth = 3; g.setLineDash([12, 8]);
        g.strokeRect(M + (ins.x - view.x) * k, TOP + (ins.y - view.y) * k, ins.w * k, ins.h * k);
        g.setLineDash([]);
        g.font = `600 36px ${font}`; g.textBaseline = "middle";
        const tw = g.measureText(ins.title).width;
        g.fillStyle = panel; g.fillRect(ix, TOP, tw + 48, 70);
        g.strokeStyle = line; g.lineWidth = 4; g.strokeRect(ix - 2, TOP - 2, tw + 52, 74);
        g.fillStyle = ink; g.fillText(ins.title, ix + 24, TOP + 37);
      }
      g.fillStyle = ink; g.font = `700 64px ${font}`; g.textBaseline = "middle";
      g.fillText(`My ${m.title} Party Map`, M, TOP / 2 + 4);
      g.fillStyle = muted; g.font = `400 34px ${font}`; g.textAlign = "right";
      g.fillText(mode === "ep" ? "Coloured by European Parliament group" : "Coloured by party", M + CW, TOP / 2 + 6);
      g.textAlign = "left";
      // EP-group tally
      const counts = {}; let none = 0;
      picks.forEach(({ p }) => { if (epsOf(p).length) epsOf(p).forEach(k => { counts[k] = (counts[k] || 0) + 1; }); else none++; });
      const items = Object.keys(EP).map(k => [EP[k].short, EP[k].color, counts[k] || 0]).concat([["No group", NO_EP_COLOR, none]]);
      const colW = CW / Math.ceil(items.length / 2);
      g.font = `600 34px ${font}`;
      items.forEach(([label, color, n], i) => {
        const x = M + Math.floor(i / 2) * colW, y = TOP + H + 55 + (i % 2) * 70;
        g.globalAlpha = n ? 1 : 0.4;
        g.fillStyle = color; g.beginPath(); g.roundRect ? g.roundRect(x, y - 16, 32, 32, 6) : g.rect(x, y - 16, 32, 32); g.fill();
        g.fillStyle = ink; g.fillText(`${label}  ${n}`, x + 46, y + 2);
      });
      g.globalAlpha = 1;
      // Where the map lives, bottom right.
      g.fillStyle = muted; g.font = `500 30px ${font}`; g.textAlign = "right";
      g.fillText(SITE_URL, M + CW, FH - 34);
    }
    // A phone short of memory can refuse a canvas this big (no picture comes out): then the same image, smaller.
    let blob = null;
    for (const size of [1, 0.7, 0.5]) {
      const c = document.createElement("canvas");
      try {
        draw(c, size);
        blob = await new Promise(res => c.toBlob(res));
      } catch (e) { console.error(e); }
      c.width = c.height = 0; // gives the memory back now
      if (blob) break;
    }
    if (!blob) throw new Error("no canvas size worked");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000); // iPhones ask before downloading, and read it only then
    return { missing };
  }

