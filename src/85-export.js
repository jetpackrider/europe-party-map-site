  // ---------- Save image ----------
  // Turns any non-embedded logo into a data URL so it survives being drawn as an image.
  // Fails (returns null) for loose files when the page is opened from disk; run update-logos.bat to embed them.
  function toDataURL(src) {
    return new Promise(res => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const c = document.createElement("canvas");
          c.width = img.naturalWidth || 256;
          c.height = img.naturalHeight || 256;
          c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
          res(c.toDataURL("image/png"));
        } catch (e) { res(null); }
      };
      img.onerror = () => res(null);
      img.src = src;
    });
  }

  // Always the whole map on screen (Europe or North America), inside a frame with a title and the EP-group tally.
  document.getElementById("btn-png").onclick = async () => {
    const view = cur.full;
    const clone = cur.svg.cloneNode(true);
    clone.style.display = "";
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

    let missing = 0;
    for (const im of clone.querySelectorAll("image")) {
      const href = im.getAttribute("href");
      if (href.startsWith("data:")) continue;
      const data = await toDataURL(href);
      if (data) im.setAttribute("href", data); else { im.remove(); missing++; }
    }

    // The inset: the same drawing, zoomed to its area and as tall as the map.
    // Only when a region lying wholly inside its area has a pick (a cut-off Hispaniola doesn't count).
    const inside = id => (cur.shapes[id] || []).every(el => {
      const b = el.getBBox(), i = cur.inset;
      return b.x >= i.x && b.y >= i.y && b.x + b.width <= i.x + i.w && b.y + b.height <= i.y + i.h;
    });
    const ins = cur.inset && picksHere().some(id => findParty(id, state.choices[id]) && inside(id)) ? cur.inset : null;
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
      const boxes = [...cur.svg.querySelectorAll("g.map-logo")].map(el => {
        try { const b = el.getBBox(); return b.width ? { x: b.x + b.width / 2, y: b.y + b.height / 2, r: Math.hypot(b.width, b.height) / 2 } : null; } catch (e) { return null; }
      });
      insetClone.querySelectorAll("g.map-logo").forEach((el, i) => {
        const b = boxes[i];
        if (!b || b.r >= MIN_R) return;
        let near = Infinity;
        boxes.forEach((o, j) => { if (o && j !== i) near = Math.min(near, Math.hypot(o.x - b.x, o.y - b.y)); });
        const s = Math.min(MIN_R, 0.55 * near) / b.r;
        if (s > 1) el.setAttribute("transform", `translate(${b.x} ${b.y}) scale(${s}) translate(${-b.x} ${-b.y})`);
      });
    }
    const toImg = svg => new Promise(res => {
      const i = new Image();
      i.onload = () => res(i);
      i.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
    });
    const [img, insetImg] = await Promise.all([toImg(clone), insetClone ? toImg(insetClone) : null]);
    {
      // Frame: margin, title above, legend below; the inset (if any) right of the map.
      const M = 60, TOP = 150, BOTTOM = 230;
      const CW = W + (ins ? GAP + IW : 0); // content width
      const c = document.createElement("canvas");
      c.width = CW + 2 * M; c.height = H + TOP + BOTTOM;
      const g = c.getContext("2d");
      const panel = tok("--panel") || "#fff", ink = tok("--ink") || "#16181d", muted = tok("--muted") || "#6b7280", line = tok("--line") || "#e3e6ea";
      const font = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
      g.fillStyle = panel; g.fillRect(0, 0, c.width, c.height);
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
      g.fillText(`My ${cur.title} Party Map`, M, TOP / 2 + 4);
      g.fillStyle = muted; g.font = `400 34px ${font}`; g.textAlign = "right";
      g.fillText(state.mode === "ep" ? "Coloured by European Parliament group" : "Coloured by party", M + CW, TOP / 2 + 6);
      g.textAlign = "left";
      // EP-group tally
      const counts = {}; let none = 0;
      picksHere().forEach(id => {
        const p = findParty(id, state.choices[id]);
        if (!p) return;
        if (epsOf(p).length) epsOf(p).forEach(k => { counts[k] = (counts[k] || 0) + 1; }); else none++;
      });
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
      g.fillText(SITE_URL, M + CW, c.height - 34);
      g.textAlign = "left";
      c.toBlob(b => {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(b);
        a.download = { na: "my-north-america-map.png", as: "my-asia-map.png" }[cur.continent] || "my-europe-map.png";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      });
      if (missing) notice(`${missing} logo${missing === 1 ? "" : "s"} couldn't be included in the image.` +
        (LOCAL ? " Double-click update-logos.bat in the project folder, refresh, and try again." : " Please try again in a moment."));
    }
  };

