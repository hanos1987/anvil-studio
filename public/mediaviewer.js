// Pop-out media viewer: pictures with zoom and pan, audio and video with full
// playback controls. window.AnvilViewer.open(items, index), where each item is
// { url, type: "image" | "video" | "audio", name, caption, asset }.
(() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const fmtTime = (t) => {
    if (!Number.isFinite(t)) return "0:00";
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60);
    return (h ? `${h}:${String(m).padStart(2, "0")}` : `${m}`) + `:${String(s).padStart(2, "0")}`;
  };
  const VOL_KEY = "anvilStudio.viewerVolume";

  const root = document.createElement("div");
  root.id = "mv";
  root.className = "hidden";
  root.innerHTML = `
    <div class="mv-top">
      <span class="mv-count"></span>
      <span class="mv-name"></span>
      <span class="spacer"></span>
      <span class="mv-zoomctl">
        <button class="icon" data-k="out" title="Zoom out (−)">−</button>
        <span class="mv-zoom" title="Zoom">100%</span>
        <button class="icon" data-k="in" title="Zoom in (+)">+</button>
        <button class="btn" data-k="fit" title="Fit to window (0)">Fit</button>
        <button class="btn" data-k="one" title="Actual size (1)">1:1</button>
        <button class="icon" data-k="rot" title="Rotate (R)">⟳</button>
      </span>
      <a class="btn mv-dl" download title="Download">Download</a>
      <button class="btn" data-k="add" title="Add to the media pane">+ Media pane</button>
      <a class="btn mv-tab" target="_blank" rel="noopener" title="Open in a new tab">↗</a>
      <button class="icon" data-k="full" title="Full screen (F)">⛶</button>
      <button class="icon" data-k="close" title="Close (Esc)">✕</button>
    </div>
    <div class="mv-stage"><div class="mv-holder"></div>
      <button class="mv-nav mv-prev" data-k="prev" title="Previous (Page Up)">‹</button>
      <button class="mv-nav mv-next" data-k="next" title="Next (Page Down)">›</button>
    </div>
    <div class="mv-caption"></div>
    <div class="mv-bar hidden">
      <button class="icon mv-play" data-k="play" title="Play / pause (Space)">▶</button>
      <span class="mv-time">0:00</span>
      <input class="mv-seek" type="range" min="0" max="1000" value="0" title="Seek (← →)">
      <span class="mv-dur">0:00</span>
      <button class="icon mv-mute" data-k="mute" title="Mute (M)">🔊</button>
      <input class="mv-vol" type="range" min="0" max="1" step="0.01" title="Volume (↑ ↓)">
      <select class="mv-speed" title="Speed ([ ])">${[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3].map((r) => `<option value="${r}"${r === 1 ? " selected" : ""}>${r}×</option>`).join("")}</select>
      <label class="mv-loop" title="Loop (L)"><input type="checkbox"> Loop</label>
      <button class="icon" data-k="back" title="Back one frame (,)">⏮</button>
      <button class="icon" data-k="fwd" title="Forward one frame (.)">⏭</button>
    </div>`;
  document.addEventListener("DOMContentLoaded", () => document.body.appendChild(root));
  if (document.body) document.body.appendChild(root);

  const $ = (s) => root.querySelector(s);
  const stage = $(".mv-stage");
  const holder = $(".mv-holder");
  let items = [], index = 0, el = null, media = null;
  let z = 1, fitZ = 1, x = 0, y = 0, rot = 0, natW = 0, natH = 0;
  let onAdd = null;

  function apply() {
    if (!el || el.tagName === "AUDIO") return;
    el.style.transform = `translate(${x}px, ${y}px) rotate(${rot}deg) scale(${z})`;
    $(".mv-zoom").textContent = Math.round(z * 100) + "%";
  }
  function measureFit() {
    const r = stage.getBoundingClientRect();
    const sideways = rot % 180 !== 0;
    const w = sideways ? natH : natW, h = sideways ? natW : natH;
    fitZ = w && h ? Math.min(1, (r.width - 24) / w, (r.height - 24) / h) : 1;
  }
  function fit() {
    measureFit();
    z = fitZ; x = 0; y = 0;
    apply();
  }
  function zoomAt(factor, cx, cy) {
    const nz = Math.max(0.05, Math.min(32, z * factor));
    const r = stage.getBoundingClientRect();
    const px = (cx ?? r.left + r.width / 2) - (r.left + r.width / 2);
    const py = (cy ?? r.top + r.height / 2) - (r.top + r.height / 2);
    x = px - ((px - x) * nz) / z;
    y = py - ((py - y) * nz) / z;
    z = nz;
    apply();
  }

  function show(i) {
    if (!items.length) return;
    index = (i + items.length) % items.length;
    const it = items[index];
    if (media) media.pause?.();
    holder.innerHTML = "";
    z = 1; x = 0; y = 0; rot = 0; natW = natH = 0;
    const kind = it.type;
    root.dataset.kind = kind;
    if (kind === "image") {
      el = new Image();
      el.alt = it.name || "";
      el.onload = () => { natW = el.naturalWidth; natH = el.naturalHeight; el.style.width = natW + "px"; el.style.height = natH + "px"; fit(); };
      el.src = it.url;
      media = null;
    } else if (kind === "video") {
      el = document.createElement("video");
      el.src = it.url;
      el.playsInline = true;
      el.onloadedmetadata = () => { natW = el.videoWidth; natH = el.videoHeight; el.style.width = natW + "px"; el.style.height = natH + "px"; fit(); syncBar(); };
      media = el;
    } else {
      el = document.createElement("audio");
      el.src = it.url;
      el.onloadedmetadata = syncBar;
      media = el;
      holder.insertAdjacentHTML("beforeend", `<div class="mv-audio-card">🎵<div>${esc(it.name || "Audio")}</div></div>`);
    }
    el.className = "mv-media";
    el.draggable = false;
    holder.appendChild(el);
    if (media) {
      media.volume = Number(localStorage.getItem(VOL_KEY) ?? 1);
      media.playbackRate = Number($(".mv-speed").value) || 1;
      media.loop = $(".mv-loop input").checked;
      for (const ev of ["timeupdate", "play", "pause", "volumechange", "durationchange", "ended", "ratechange"]) media.addEventListener(ev, syncBar);
      media.play().catch(() => {});
    }
    $(".mv-bar").classList.toggle("hidden", !media);
    $(".mv-zoomctl").classList.toggle("hidden", kind === "audio");
    $(".mv-count").textContent = items.length > 1 ? `${index + 1} / ${items.length}` : "";
    $(".mv-name").textContent = it.name || "";
    $(".mv-caption").textContent = it.caption || "";
    $(".mv-caption").classList.toggle("hidden", !it.caption);
    $(".mv-dl").href = it.url;
    $(".mv-dl").setAttribute("download", it.name || "");
    $(".mv-tab").href = it.url;
    const addBtn = root.querySelector('[data-k="add"]');
    addBtn.classList.toggle("hidden", !!it.asset || !onAdd);
    addBtn.disabled = false;
    addBtn.textContent = "+ Media pane";
    root.querySelectorAll(".mv-nav").forEach((b) => b.classList.toggle("hidden", items.length < 2));
    apply();
  }

  let seeking = false;
  function syncBar() {
    if (!media) return;
    $(".mv-play").textContent = media.paused ? "▶" : "⏸";
    $(".mv-time").textContent = fmtTime(media.currentTime);
    $(".mv-dur").textContent = fmtTime(media.duration);
    if (!seeking && Number.isFinite(media.duration) && media.duration > 0) $(".mv-seek").value = String(Math.round((media.currentTime / media.duration) * 1000));
    $(".mv-vol").value = String(media.muted ? 0 : media.volume);
    $(".mv-mute").textContent = media.muted || media.volume === 0 ? "🔇" : "🔊";
    $(".mv-speed").value = String(media.playbackRate);
  }
  const seekBy = (s) => media && (media.currentTime = Math.max(0, Math.min((media.duration || 0) - 0.01, media.currentTime + s)));
  const togglePlay = () => media && (media.paused ? media.play().catch(() => {}) : media.pause());
  function setSpeed(step) {
    const sel = $(".mv-speed");
    const i = Math.max(0, Math.min(sel.options.length - 1, sel.selectedIndex + step));
    sel.selectedIndex = i;
    if (media) media.playbackRate = Number(sel.value);
  }

  function open(list, i = 0, opts = {}) {
    items = (list || []).filter((m) => m && m.url && ["image", "video", "audio"].includes(m.type));
    if (!items.length) return;
    onAdd = opts.onAdd || null;
    root.classList.remove("hidden");
    document.body.classList.add("mv-open");
    show(Math.max(0, Math.min(items.length - 1, i)));
  }
  function close() {
    if (media) media.pause();
    holder.innerHTML = "";
    el = media = null;
    root.classList.add("hidden");
    document.body.classList.remove("mv-open");
    if (document.fullscreenElement === root) document.exitFullscreen().catch(() => {});
  }

  root.addEventListener("click", async (e) => {
    const k = e.target.closest("[data-k]")?.dataset.k;
    if (!k) return;
    if (k === "close") close();
    else if (k === "prev") show(index - 1);
    else if (k === "next") show(index + 1);
    else if (k === "in") zoomAt(1.25);
    else if (k === "out") zoomAt(0.8);
    else if (k === "fit") fit();
    else if (k === "one") { z = 1; x = 0; y = 0; apply(); }
    else if (k === "rot") { rot = (rot + 90) % 360; fit(); }
    else if (k === "full") document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen?.().catch(() => {});
    else if (k === "play") togglePlay();
    else if (k === "mute" && media) { media.muted = !media.muted; if (!media.muted && media.volume === 0) media.volume = 1; }
    else if (k === "back" && media) { media.pause(); seekBy(-1 / 30); }
    else if (k === "fwd" && media) { media.pause(); seekBy(1 / 30); }
    else if (k === "add" && onAdd) {
      const b = e.target.closest("button");
      b.disabled = true;
      const ok = await onAdd(items[index]).catch(() => false);
      b.textContent = ok ? "Added ✓" : "+ Media pane";
      if (!ok) b.disabled = false;
      else items[index].asset = items[index].asset || true;
    }
  });
  $(".mv-seek").addEventListener("input", (e) => {
    seeking = true;
    if (media && Number.isFinite(media.duration)) media.currentTime = (Number(e.target.value) / 1000) * media.duration;
  });
  $(".mv-seek").addEventListener("change", () => (seeking = false));
  $(".mv-vol").addEventListener("input", (e) => {
    if (!media) return;
    media.volume = Number(e.target.value);
    media.muted = media.volume === 0;
    localStorage.setItem(VOL_KEY, String(media.volume));
  });
  $(".mv-speed").addEventListener("change", (e) => media && (media.playbackRate = Number(e.target.value)));
  $(".mv-loop input").addEventListener("change", (e) => media && (media.loop = e.target.checked));

  // Zoom with the wheel at the pointer; drag to pan; double-click toggles fit / 1:1.
  stage.addEventListener("wheel", (e) => {
    if (!el || root.dataset.kind === "audio") return;
    e.preventDefault();
    zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
  }, { passive: false });
  let drag = null;
  stage.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".mv-nav") || root.dataset.kind === "audio") return;
    drag = { sx: e.clientX, sy: e.clientY, x, y, moved: false };
    stage.setPointerCapture(e.pointerId);
    stage.classList.add("dragging");
  });
  stage.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    x = drag.x + dx; y = drag.y + dy;
    apply();
  });
  const endDrag = () => {
    if (drag && !drag.moved && root.dataset.kind === "video") togglePlay();
    drag = null;
    stage.classList.remove("dragging");
  };
  stage.addEventListener("pointerup", endDrag);
  stage.addEventListener("pointercancel", () => { drag = null; stage.classList.remove("dragging"); });
  stage.addEventListener("dblclick", (e) => {
    if (root.dataset.kind === "audio") return;
    if (Math.abs(z - fitZ) < 0.01) { zoomAt(1 / z, e.clientX, e.clientY); } else fit();
  });
  window.addEventListener("resize", () => !root.classList.contains("hidden") && Math.abs(z - fitZ) < 0.01 && fit());

  document.addEventListener("keydown", (e) => {
    if (root.classList.contains("hidden") || e.target.closest?.("input[type=text], textarea, select")) return;
    const k = e.key;
    const kind = root.dataset.kind;
    let used = true;
    if (k === "Escape") close();
    else if (k === "PageDown") show(index + 1);
    else if (k === "PageUp") show(index - 1);
    else if (k === "ArrowRight") kind === "image" ? show(index + 1) : seekBy(e.shiftKey ? 30 : 5);
    else if (k === "ArrowLeft") kind === "image" ? show(index - 1) : seekBy(e.shiftKey ? -30 : -5);
    else if (k === " " || k === "k") kind === "image" ? show(index + 1) : togglePlay();
    else if (k === "+" || k === "=") zoomAt(1.25);
    else if (k === "-" || k === "_") zoomAt(0.8);
    else if (k === "0") fit();
    else if (k === "1") { z = 1; x = 0; y = 0; apply(); }
    else if (k === "r" || k === "R") { rot = (rot + 90) % 360; fit(); }
    else if (k === "f" || k === "F") root.querySelector('[data-k="full"]').click();
    else if ((k === "m" || k === "M") && media) media.muted = !media.muted;
    else if ((k === "l" || k === "L") && media) { const c = $(".mv-loop input"); c.checked = !c.checked; media.loop = c.checked; }
    else if (k === "ArrowUp" && media) { media.volume = Math.min(1, media.volume + 0.05); localStorage.setItem(VOL_KEY, String(media.volume)); }
    else if (k === "ArrowDown" && media) { media.volume = Math.max(0, media.volume - 0.05); localStorage.setItem(VOL_KEY, String(media.volume)); }
    else if (k === "[") setSpeed(-1);
    else if (k === "]") setSpeed(1);
    else if (k === "," && media) { media.pause(); seekBy(-1 / 30); }
    else if (k === "." && media) { media.pause(); seekBy(1 / 30); }
    else used = false;
    if (used) { e.preventDefault(); e.stopPropagation(); }
  }, true);

  window.AnvilViewer = { open, close };
})();
