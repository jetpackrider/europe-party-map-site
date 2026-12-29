  // ---------- Pan & zoom ----------
  // Each map keeps its own view (m.vb), so switching back returns to where you were.
  // A gesture can move it several times per frame; the drawing is updated once, just before the frame.
  const moved = new Set();
  function applyVB() {
    if (!moved.size) requestAnimationFrame(() => {
      moved.forEach(m => { const v = m.vb; m.svg.setAttribute("viewBox", `${v.x} ${v.y} ${v.w} ${v.h}`); });
      moved.clear();
    });
    moved.add(cur);
  }

  function unitsPerPx(r = cur.svg.getBoundingClientRect()) {
    const v = cur.vb;
    return Math.max(v.w / r.width, v.h / r.height);
  }
  function toSvg(cx, cy) {
    const r = cur.svg.getBoundingClientRect(), v = cur.vb;
    const s = unitsPerPx(r);
    const ox = r.left + (r.width - v.w / s) / 2;
    const oy = r.top + (r.height - v.h / s) / 2;
    return { x: v.x + (cx - ox) * s, y: v.y + (cy - oy) * s };
  }
  function zoomAt(f, cx, cy) {
    const p = toSvg(cx, cy), v = cur.vb;
    const nw = Math.min(Math.max(9000, cur.full.w * 1.5), Math.max(200, v.w * f));
    f = nw / v.w;
    cur.vb = { x: p.x - (p.x - v.x) * f, y: p.y - (p.y - v.y) * f, w: v.w * f, h: v.h * f };
    applyVB();
  }
  function zoomCenter(f) {
    const r = cur.svg.getBoundingClientRect();
    zoomAt(f, r.left + r.width / 2, r.top + r.height / 2);
  }

  // One finger or the mouse drags; two fingers pinch to zoom (and move the map with them).
  let drag = null, dragging = false, justDragged = false, pinch = null, lastPointer = "mouse";
  const touches = new Map(); // pointerId -> { x, y }
  const pinchOf = () => {
    const [a, b] = [...touches.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  function wireMap(m) {
    const svg = m.svg;
    svg.addEventListener("pointermove", onHover);
    svg.addEventListener("pointerleave", () => { tip.hidden = true; });
    svg.addEventListener("wheel", e => {
      e.preventDefault();
      zoomAt(e.deltaY > 0 ? 1.15 : 1 / 1.15, e.clientX, e.clientY);
    }, { passive: false });
    svg.addEventListener("pointerdown", e => {
      lastPointer = e.pointerType;
      justDragged = false;
      if (e.pointerType === "touch") touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) {
        drag = null; pinch = pinchOf(); dragging = true;
        host.classList.add("dragging"); tip.hidden = true;
        return;
      }
      if (e.button !== 0 || touches.size > 2) return;
      drag = { x: e.clientX, y: e.clientY, vx: cur.vb.x, vy: cur.vb.y, s: unitsPerPx() };
      dragging = false;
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
    if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && touches.size >= 2) {
      const p = pinchOf();
      zoomAt(pinch.d / p.d, p.x, p.y);
      const s = unitsPerPx();
      cur.vb.x -= (p.x - pinch.x) * s; cur.vb.y -= (p.y - pinch.y) * s;
      applyVB();
      pinch = p;
      return;
    }
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!dragging && Math.hypot(dx, dy) > 4) { dragging = true; host.classList.add("dragging"); tip.hidden = true; }
    if (dragging) { cur.vb.x = drag.vx - dx * drag.s; cur.vb.y = drag.vy - dy * drag.s; applyVB(); }
  });
  function pointerEnd(e) {
    touches.delete(e.pointerId);
    if (pinch) {
      // After a pinch, the finger still down doesn't start a drag, and lifting it isn't a tap.
      if (touches.size < 2) { pinch = null; drag = null; }
      justDragged = true;
      if (!touches.size) { dragging = false; host.classList.remove("dragging"); }
      return;
    }
    justDragged = dragging || justDragged && touches.size > 0;
    drag = null; dragging = false;
    host.classList.remove("dragging");
  }
  window.addEventListener("pointerup", pointerEnd);
  window.addEventListener("pointercancel", pointerEnd);

  document.getElementById("zin").onclick = () => zoomCenter(1 / 1.4);
  document.getElementById("zout").onclick = () => zoomCenter(1.4);
  document.getElementById("zfit").onclick = () => { cur.vb = Object.assign({}, cur.home); applyVB(); };

