  // ---------- Pan & zoom ----------
  // Each map keeps its own view (m.vb), so switching back returns to where you were.
  // A gesture can move it several times per frame; the drawing is updated once, just before the frame.
  // Dragging only slides the picture: redrawing every coastline for each step is slow on phones.
  let queued = false, drawn = {}; // drawn: the map and view last redrawn
  function applyVB() {
    if (!queued) requestAnimationFrame(() => {
      const v = cur.vb, svg = cur.svg;
      queued = false;
      if (dragging && grip && held.size === 1 && drawn.m === cur && drawn.w === v.w) {
        const s = unitsPerPx(grip.r), dpr = window.devicePixelRatio || 1;
        const px = d => Math.round(d / s * dpr) / dpr + "px"; // whole screen pixels, so it stays sharp
        svg.style.cssText = `overflow:visible;will-change:transform;transform:translate(${px(drawn.x - v.x)},${px(drawn.y - v.y)})`;
        return;
      }
      if (svg.style.transform) svg.style.cssText = "";
      svg.setAttribute("viewBox", `${v.x} ${v.y} ${v.w} ${v.h}`);
      drawn = { m: cur, x: v.x, y: v.y, w: v.w };
    });
    queued = true;
  }

  const mapRect = () => host.getBoundingClientRect(); // every map fills it
  function unitsPerPx(r = mapRect()) {
    const v = cur.vb;
    return Math.max(v.w / r.width, v.h / r.height);
  }
  function toSvg(x, y, r = mapRect()) {
    const v = cur.vb, s = unitsPerPx(r);
    return { x: v.x + v.w / 2 + (x - r.left - r.width / 2) * s, y: v.y + v.h / 2 + (y - r.top - r.height / 2) * s };
  }
  // Shows f times as much of the map, moving what is at (x, y) on screen to (tx, ty).
  function zoomAt(f, x, y, tx = x, ty = y, r = mapRect()) {
    if (!r.width || !r.height) return; // the map isn't visible
    const v = cur.vb, p = toSvg(x, y, r);
    const w = Math.min(Math.max(9000, cur.full.w * 1.5), Math.max(200, v.w * f)), h = v.h * w / v.w;
    cur.vb = { x: 0, y: 0, w, h };
    const q = toSvg(tx, ty, r);
    cur.vb.x = p.x - q.x; cur.vb.y = p.y - q.y;
    applyVB();
  }
  function zoomCenter(f) {
    const r = mapRect();
    zoomAt(f, r.left + r.width / 2, r.top + r.height / 2);
  }

  // One finger or the mouse drags; two fingers pinch to zoom (and move the map with them).
  let dragging = false, justDragged = false, lastPointer = "mouse";
  const held = new Map(); // pointerId -> { x, y }, the pointers that went down on the map
  // Where the map is held: the middle of the first two fingers, their distance (1 for a single pointer)
  // and the map's place on the page, measured once per gesture.
  let grip = null;
  const gripNow = () => {
    const [a, b = a] = [...held.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
      m: cur, r: grip ? grip.r : mapRect() };
  };
  function startDragging() {
    dragging = true; tip.hidden = true;
    host.classList.add("dragging");
  }
  function letGo() {
    justDragged = dragging; // so lifting the finger isn't a tap
    held.clear(); grip = null; dragging = false;
    if (justDragged) applyVB();
    host.classList.remove("dragging");
  }
  function wireMap(m) {
    const svg = m.svg;
    svg.addEventListener("pointermove", onHover);
    svg.addEventListener("pointerleave", () => { tip.hidden = true; });
    svg.addEventListener("wheel", e => {
      e.preventDefault();
      if (e.deltaY) zoomAt(e.deltaY > 0 ? 1.15 : 1 / 1.15, e.clientX, e.clientY);
    }, { passive: false });
    svg.addEventListener("pointerdown", e => {
      if (e.isPrimary) letGo(); // any still listed were lifted unseen (app switch, lock)
      lastPointer = e.pointerType;
      justDragged = false;
      if (e.button !== 0) return;
      held.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (held.size > 2) return;
      grip = gripNow();
      if (held.size === 2) startDragging();
    });
    svg.addEventListener("click", e => {
      if (justDragged) { justDragged = false; return; }
      const el = e.target.closest(".region, .micro");
      if (!el) return;
      const id = regionIdOf(el);
      selectRegion(id);
      // Touch screens have no hover, so a tap shows the region's name for a moment.
      if (lastPointer === "touch") {
        showTip(id, e.clientX, e.clientY - 40);
        clearTimeout(tipTimer);
        tipTimer = setTimeout(() => { tip.hidden = true; }, 2200);
      }
    });
    svg.addEventListener("keydown", e => {
      const el = e.target.closest && e.target.closest(".region, .micro");
      if (el && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); selectRegion(regionIdOf(el)); }
    });
    svg.addEventListener("focusin", e => {
      const el = e.target.closest && e.target.closest(".region, .micro");
      // Only for keyboard focus: a mouse click also focuses the shape, but shouldn't light it up.
      if (!el || !el.matches(":focus-visible")) return;
      const id = regionIdOf(el);
      outline("focus", id);
      const r = el.getBoundingClientRect();
      showTip(id, r.left + r.width / 2, r.top + r.height / 2);
    });
    svg.addEventListener("focusout", () => { outline("focus"); tip.hidden = true; });
  }
  window.addEventListener("pointermove", e => {
    const p = held.get(e.pointerId);
    if (!p) return; // not on the map
    p.x = e.clientX; p.y = e.clientY;
    if (!grip) return;
    if (grip.m !== cur) { letGo(); return; } // another map was opened meanwhile
    if (!dragging) {
      if (Math.hypot(p.x - grip.x, p.y - grip.y) <= 4) return;
      startDragging();
    }
    const g = gripNow();
    zoomAt(grip.d / g.d, grip.x, grip.y, g.x, g.y, g.r);
    grip = g;
  });
  function pointerEnd(e) {
    if (!held.delete(e.pointerId)) return;
    if (!held.size) letGo();
    // Of three fingers, the other two go on pinching. After a pinch, the last one doesn't drag.
    else grip = held.size > 1 ? gripNow() : null;
  }
  window.addEventListener("pointerup", pointerEnd);
  window.addEventListener("pointercancel", pointerEnd);
  window.addEventListener("blur", letGo);

  document.getElementById("zin").onclick = () => zoomCenter(1 / 1.4);
  document.getElementById("zout").onclick = () => zoomCenter(1.4);
  document.getElementById("zfit").onclick = () => { cur.vb = Object.assign({}, cur.home); applyVB(); };

