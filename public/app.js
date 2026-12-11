// Anvil Studio client. It holds no state of its own: everything comes from
// the server over /api/events, and every control calls a registry command
// through /api/action, the same commands the PM uses.
(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  let S = null; // last state from the server
  let lastRev = -1;
  let pointer = null; // what the person last clicked, attached to the next message
  let chat = [];
  let lastMode = null;
  let busy = false;
  // Whose chat the PM panel shows: "pm" (the main PM) or a project lead's id.
  const AGENT_KEY = "anvilStudio.agent";
  let agent = localStorage.getItem(AGENT_KEY) || "pm";
  let leads = []; // [{ id, name, root, busy, waiting, model, effort, own }]
  const unread = new Set(); // chats with news the person hasn't opened
  let mainMode = null; // the main PM's mode info
  let paneSetters = {};
  let captureHandler = null; // set by scene3d.js
  const listeners = []; // other scripts (scene3d.js) and panes hook state updates here
  const frame = $("#frame");

  const MODE_LABELS = { doc: "Doc", web: "Web", image: "Image", app: "App", "3d": "3D", cad: "CAD" };
  const TOOL_LABELS = { select: "Select", interact: "Interact", text: "Text", move: "Move", rotate: "Rotate", scale: "Scale", brush: "Brush", measure: "Measure", pencil: "Pencil", eraser: "Eraser", fill: "Fill", rect_select: "▭ Select", ellipse_select: "◯ Select", lasso: "Lasso", wand: "Wand", crop: "Crop", eyedropper: "Picker", hand: "Hand" };
  // Tool icons: 24×24 line drawings in the text color.
  const ICONS = {
    select: '<path d="M6 3l13 8-6 1.6L10 19z"/>',
    interact: '<path d="M9 11V5a2 2 0 0 1 4 0v5m0-1a2 2 0 0 1 4 0v2m0-1a2 2 0 0 1 4 0v4a6 6 0 0 1-6 6h-2a6 6 0 0 1-5-3l-2.5-4a1.6 1.6 0 0 1 2.7-1.7L9 14"/>',
    move: '<path d="M12 3v18M3 12h18M12 3l-3 3m3-3 3 3m-3 15-3-3m3 3 3-3M3 12l3-3m-3 3 3 3m15-3-3-3m3 3-3 3"/>',
    rotate: '<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v4h-4"/>',
    scale: '<rect x="3" y="11" width="10" height="10" rx="1"/><path d="M13 3h8v8M21 3l-8 8"/>',
    brush: '<path d="M20 3.5 21.5 5 12 14.5 9.5 12z"/><path d="M9.5 12C6.5 12 5 14 5 16c0 1.6-1 2.6-2.5 3 3.5 1.5 8.5.5 9.5-4.5"/>',
    pencil: '<path d="M16 3.5l4.5 4.5L8 20.5H3.5V16z"/><path d="M13.5 6l4.5 4.5"/>',
    eraser: '<path d="M9 20h11"/><path d="M4.4 15.6 13.6 6.4a2 2 0 0 1 2.8 0l3.2 3.2a2 2 0 0 1 0 2.8L12 20H8.8z"/><path d="M9 11l5 5"/>',
    fill: '<path d="M4 11.5 11.5 4 19 11.5 11.5 19z"/><path d="M4 11.5h15"/><path d="M21 15.5s1.2 1.6 1.2 2.6a1.2 1.2 0 0 1-2.4 0c0-1 1.2-2.6 1.2-2.6z"/>',
    rect_select: '<rect x="4" y="5" width="16" height="14" stroke-dasharray="3 2.5"/>',
    ellipse_select: '<ellipse cx="12" cy="12" rx="8.5" ry="7" stroke-dasharray="3 2.5"/>',
    lasso: '<path d="M12 4c5 0 8.5 2.4 8.5 5.4S16.5 15 12 15 3.5 12.4 3.5 9.4 7 4 12 4z" stroke-dasharray="3 2.5"/><path d="M7.5 14c-1.5 1.5-.8 3.2 1.2 3s1.8 2 .3 3.5"/>',
    wand: '<path d="M4 20 15 9"/><path d="M15 9l2-2"/><path d="M17 2.5V5M21.5 7H19M20.2 3.8l-1.6 1.6M13 3.5l.6 1.7M20.5 11l-1.7-.6"/>',
    crop: '<path d="M6 2v16h16"/><path d="M2 6h16v16"/>',
    text: '<path d="M5 5h14M12 5v14M9 19h6"/>',
    eyedropper: '<path d="M14 4.5l5.5 5.5"/><path d="M16.8 2.7a2.2 2.2 0 0 1 3.1 0l1.4 1.4a2.2 2.2 0 0 1 0 3.1L18 10.5 13.5 6z"/><path d="M15.5 8.5 6 18l-2.5 2.5 2.5-2.5"/><path d="M6 18l-1-3"/>',
    hand: '<path d="M8 13V6a1.5 1.5 0 0 1 3 0v5m0-6.5a1.5 1.5 0 0 1 3 0V11m0-5a1.5 1.5 0 0 1 3 0v6m0-2.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-2.7l-2.8-4.5a1.5 1.5 0 0 1 2.4-1.8L8 13"/>',
    measure: '<path d="M3 17 17 3l4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2"/>',
  };
  const TOOL_KEYS = { "3d": { select: "Q", move: "W", rotate: "E", scale: "R" }, image: { move: "V", brush: "B", pencil: "N", eraser: "E", fill: "G", rect_select: "M", ellipse_select: "Shift+M", lasso: "L", wand: "W", crop: "C", text: "T", eyedropper: "I", hand: "H or hold Space" } };
  const TOOL_NAMES = { select: "Select", interact: "Interact", text: "Text", move: "Move", rotate: "Rotate", scale: "Scale", brush: "Brush", pencil: "Pencil (hard edges)", eraser: "Eraser", fill: "Paint bucket", rect_select: "Rectangle select", ellipse_select: "Ellipse select", lasso: "Lasso select", wand: "Magic wand", crop: "Crop", eyedropper: "Color picker", hand: "Hand (pan)", measure: "Measure" };
  const icon = (name) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || '<circle cx="12" cy="12" r="6"/>'}</svg>`;
  const RAIL_BREAKS = { image: ["move", "fill", "wand", "text"], "3d": ["select"] }; // a thin line after these
  function railButtons(mode, tools, current) {
    return tools
      .map((t) => {
        const key = TOOL_KEYS[mode]?.[t];
        const sep = RAIL_BREAKS[mode]?.includes(t) ? `<span class="sep"></span>` : "";
        return `<button data-tool="${t}" class="${t === current ? "on" : ""}" title="${esc(TOOL_NAMES[t] || t)}${key ? ` (${key})` : ""}" aria-label="${esc(TOOL_NAMES[t] || t)}">${icon(t)}</button>${sep}`;
      })
      .join("");
  }
  // Switch tools here at once; the PC hears about it right after.
  function pickTool(t) {
    if (S?.tools?.includes(t) && S.tool !== t) render({ ...S, tool: t });
    return act("set_tool", { tool: t });
  }
  // Panes with edits still on their way to the PC (Image mode) finish them before an undo.
  const undoWaits = [];
  const settle = async () => {
    for (const fn of undoWaits) await fn();
  };
  const PLACEHOLDERS = {
    app: ["App mode", "A live app builder: the same page tools as Web mode, plus a running app preview and its logs. Coming after Web mode settles."],
    cad: ["CAD mode", "Parametric parts on the OpenCascade kernel (CadQuery or build123d, or FreeCAD headless). STEP and IGES in and out, STL out. Click a face and ask for a fillet."],
  };

  // ---------- server calls ----------
  async function act(name, input = {}, extra = {}) {
    const r = await fetch("api/action", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, input, ...extra }) });
    const j = await r.json();
    if (!j.ok) toast(j.error);
    return j;
  }
  function toast(text, ok = false) {
    const t = $("#toast");
    t.textContent = text;
    t.className = "show" + (ok ? " ok" : "");
    clearTimeout(toast.t);
    toast.t = setTimeout(() => (t.className = ""), 3200);
  }
  const toFrame = (msg) => frame.contentWindow?.postMessage({ source: "anvil-studio", ...msg }, "*");

  // ---------- live updates ----------
  function connect() {
    const es = new EventSource("api/events");
    es.onopen = () => $("#conn").classList.add("live");
    es.onerror = () => $("#conn").classList.remove("live");
    es.addEventListener("state", (e) => render(JSON.parse(e.data)));
    // Chat events say whose chat they're for; other chats only get a dot.
    const mine = (d) => {
      const who = d.agent || "pm";
      if (who === agent) return true;
      unread.add(who);
      renderAgents();
      return false;
    };
    es.addEventListener("chat", (e) => {
      const d = JSON.parse(e.data);
      if (!mine(d)) return;
      chat.push(d.entry);
      renderChat();
    });
    es.addEventListener("chat_update", (e) => {
      const d = JSON.parse(e.data);
      if ((d.agent || "pm") !== agent) return;
      const i = chat.findIndex((c) => c.id === d.entry.id);
      if (i >= 0) chat[i] = d.entry;
      renderChat();
    });
    es.addEventListener("chat_reset", (e) => {
      const d = JSON.parse(e.data || "{}");
      if ((d.agent || "pm") !== agent) return;
      chat = [];
      renderChat();
    });
    es.addEventListener("pm_mode", (e) => {
      const d = JSON.parse(e.data);
      if ((d.agent || "pm") === "pm") mainMode = d;
      if ((d.agent || "pm") === agent) applyPmMode(d);
    });
    // Anything that changes the board tells the board (plan.js) to look again.
    const boardPing = () => window.dispatchEvent(new CustomEvent("anvil-board"));
    for (const n of ["chat", "chat_update", "pm_status", "pm_queue", "leads", "timers", "plan"]) es.addEventListener(n, boardPing);
    es.addEventListener("plan", (e) => {
      const d = JSON.parse(e.data);
      if ((d.agent || "pm") !== agent) return;
      plan = d.plan;
      renderPlan();
    });
    es.addEventListener("timers", (e) => {
      timers = JSON.parse(e.data).timers || [];
      renderTimers();
    });
    es.addEventListener("leads", (e) => {
      leads = JSON.parse(e.data).leads || [];
      if (agent !== "pm" && !leads.some((l) => l.id === agent)) switchAgent("pm");
      renderAgents();
    });
    // The PM asked to see the viewport: scene3d.js renders it and posts the pictures.
    es.addEventListener("ui_pane", (e) => {
      const { pane, open } = JSON.parse(e.data);
      paneSetters[pane]?.(open);
    });
    es.addEventListener("capture", async (e) => {
      const req = JSON.parse(e.data);
      const reply = (body) => fetch("api/capture", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: req.id, ...body }) });
      if (!captureHandler) return reply({ error: "This tab's 3D viewport didn't start (WebGL may be off in this browser)." });
      try {
        reply(await captureHandler(req));
      } catch (err) {
        reply({ error: `The viewport couldn't render: ${err.message}` });
      }
    });
    // The PM edits an image: the pixel work runs here (imageengine.js) and the result goes back.
    es.addEventListener("image_op", async (e) => {
      const req = JSON.parse(e.data);
      const reply = (body) => fetch("api/image/answer", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: req.id, ...body }) });
      if (!window.AnvilImage) return reply({ error: "This tab's image editor didn't load." });
      if (document.hidden) await new Promise((r) => setTimeout(r, 1500)); // let a visible tab answer first
      try {
        const { doc, ...args } = req.args || {};
        reply(await window.AnvilImage.apply(req.op, args, doc));
      } catch (err) {
        reply({ error: err.message || String(err) });
      }
    });
    es.addEventListener("memory", (e) => window.dispatchEvent(new CustomEvent("anvil-memory", { detail: JSON.parse(e.data || "{}") })));
    es.addEventListener("pm_status", (e) => {
      const st = JSON.parse(e.data);
      const who = st.agent || "pm";
      const l = leads.find((x) => x.id === who);
      if (l && l.busy !== st.busy) (l.busy = st.busy), renderAgents();
      if (who !== agent) return;
      busy = st.busy;
      $("#pm-status").textContent = st.text || "";
      $("#stop").classList.toggle("hidden", !busy);
      renderQueue();
      if (S) $("#doc-body").contentEditable = busy && S.mode === "doc" ? "false" : "true";
    });
  }

  // ---------- render ----------
  function render(state) {
    const first = !S;
    S = state;

    $("#modes").innerHTML = state.modes
      .map((m) => `<button data-mode="${m}" class="${m === state.mode ? "on" : ""} ${["doc", "web", "image", "3d"].includes(m) ? "" : "soon"}">${MODE_LABELS[m]}</button>`)
      .join("");
    // Image and 3D keep their tools in a rail beside the canvas; the rest use the top bar.
    const railMode = state.mode === "image" || state.mode === "3d";
    $("#tools").classList.toggle("hidden", railMode);
    if (!railMode) $("#tools").innerHTML = state.tools.map((t) => `<button data-tool="${t}" class="${t === state.tool ? "on" : ""}">${TOOL_LABELS[t] || t}</button>`).join("");
    $("#rail3d").innerHTML = state.mode === "3d" ? railButtons("3d", state.tools, state.tool) : "";
    $("#undo").disabled = !state.canUndo;
    $("#redo").disabled = !state.canRedo;
    if (agent === "pm") {
      $("#model").value = state.pm.model;
      $("#effort").value = state.pm.effort;
    }

    // Modes: Web shows the page preview, 3D the viewport, the rest a placeholder.
    const isWeb = state.mode === "web";
    const is3d = state.mode === "3d";
    const isDoc = state.mode === "doc";
    const isImage = state.mode === "image";
    $$("#center > .tabs > button").forEach((b) => {
      if (b.dataset.tab === "code") b.classList.toggle("hidden", !isWeb);
      if (b.dataset.tab === "preview") {
        b.classList.toggle("hidden", !isWeb && !is3d && !isDoc && !isImage);
        b.textContent = is3d ? "Viewport" : isDoc ? "Document" : isImage ? "Image" : "Preview";
      }
    });
    $("#devices").classList.toggle("hidden", !isWeb);
    $("#left-first").textContent = is3d ? "Scene" : isDoc ? "Outline" : isImage ? "Image" : "Page";
    $("#outline").classList.toggle("hidden", is3d);
    $("#scene-list").classList.toggle("hidden", !is3d);
    $("#export").href = isDoc ? "api/doc/export.html" : "api/export";
    $("#export").textContent = isDoc ? "Export .html" : "Export";
    $("#export").title = isDoc ? "Download the document as a web page (opens in Word too)" : "Download the page as index.html";
    $("#export-md").classList.toggle("hidden", !isDoc);
    renderDoc(state);
    if (!isWeb && !is3d && !isDoc && !isImage) {
      const [h, p] = PLACEHOLDERS[state.mode];
      $("#mode-placeholder").innerHTML = `<div class="placeholder-card"><h2>${h}</h2><p>${p}</p><p class="hint">Not built yet. Web and 3D modes come first. Switch back with the mode switch, or ask the PM.</p></div>`;
      showCenter("mode-placeholder");
    } else if (state.mode !== lastMode || !$("#mode-placeholder").classList.contains("hidden")) showCenter("preview");
    lastMode = state.mode;
    renderSceneList();

    // Outline
    if (isDoc) $("#outline").innerHTML = docOutline(state.doc);
    else if (isImage) $("#outline").innerHTML = `<p class="hint">${state.image ? `${esc(state.image.title)}, ${state.image.width}×${state.image.height}, ${state.image.layers.length} layer${state.image.layers.length === 1 ? "" : "s"}. The layers are on the right of the picture.` : "No image open."}</p>`;
    else $("#outline").innerHTML = state.outline
      .split("\n")
      .map((line) => {
        const m = line.match(/^(\s*)\[(e\d+)\]\s(.*)$/);
        if (!m) return `<div class="row hint">${esc(line)}</div>`;
        const depth = m[1].length / 2;
        return `<div class="row ${m[2] === state.selected ? "sel" : ""}" data-id="${m[2]}" style="padding-left:${4 + depth * 12}px"><span class="id">${m[2]}</span> ${esc(m[3])}</div>`;
      })
      .join("");

    // History
    $("#history").innerHTML =
      state.history
        .slice()
        .reverse()
        .map((h) => `<div class="step"><span class="by ${h.by}">${h.by === "pm" ? "PM" : "you"}</span>#${h.id} ${esc(h.label)}<div class="when">${new Date(h.at).toLocaleTimeString()}</div></div>`)
        .join("") || `<p class="hint">No steps yet. Every change you or the PM make shows up here.</p>`;

    // Selection bar
    $("#selinfo").textContent = state.selectedInfo ? `Selected: ${state.selectedInfo.path.join("  ›  ")}` : "Click anything in the page to point at it.";

    renderAssets();
    renderFlow();
    for (const fn of listeners) fn(state);

    // Preview: reload when the page content changed; keep the scroll spot.
    if (state.rev !== lastRev) {
      lastRev = state.rev;
      reloadFrame();
    } else {
      toFrame({ type: "tool", tool: state.tool });
      toFrame({ type: "select", id: state.selected });
    }
    if (first) loadCode();
  }

  let scrollKeep = 0;
  function reloadFrame() {
    try {
      scrollKeep = frame.contentWindow?.scrollY || 0;
    } catch {}
    frame.src = `preview?rev=${lastRev}`;
  }
  frame.addEventListener("load", () => {
    try {
      frame.contentWindow.scrollTo(0, scrollKeep);
    } catch {}
    if (S) {
      toFrame({ type: "tool", tool: S.tool });
      toFrame({ type: "select", id: S.selected });
    }
  });

  // ---------- preview events ----------
  window.addEventListener("message", async (e) => {
    const m = e.data || {};
    if (m.source !== "anvil-preview") return;
    if (m.type === "pick") {
      await act("web_select", { id: m.id });
      const line = (S?.outline || "").split("\n").find((l) => l.includes(`[${m.id}]`));
      pointer = { id: m.id, x: m.x, y: m.y, rect: m.rect, label: line ? line.trim() : m.id };
      renderPointer();
    }
    if (m.type === "text") await act("web_set_text", { id: m.id, text: m.text });
    if (m.type === "drop") await act("asset_place", { asset_id: m.assetId, target_id: m.id, position: "append" });
    if (m.type === "notice") toast(m.text);
  });

  function renderPointer() {
    const el = $("#pointer");
    if (!pointer) return el.classList.add("hidden");
    el.classList.remove("hidden");
    el.innerHTML = `📍 <span>${esc(pointer.label)}</span><button title="Don't attach">✕</button>`;
    el.querySelector("button").onclick = () => {
      pointer = null;
      renderPointer();
    };
  }

  // ---------- chat ----------
  function fmt(text) {
    return esc(text).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  }
  // Timers the PM set: a strip above the input, soonest first, each with ✕.
  let timers = [];
  // The open chat's plan, above the messages. Click a step's mark to tick it.
  let plan = null;
  const PLAN_KEY = "anvilStudio.planOpen";
  const MARK = { pending: "○", in_progress: "◐", done: "✓", blocked: "⛔" };
  function renderPlan() {
    const box = $("#pm-plan");
    box.classList.toggle("hidden", !plan);
    if (!plan) return (box.innerHTML = "");
    const open = localStorage.getItem(PLAN_KEY) !== "0";
    const done = plan.steps.filter((s) => s.status === "done").length;
    const now = plan.steps.find((s) => s.status === "in_progress");
    box.innerHTML = `<button class="plan-head" data-plan-toggle>${open ? "▾" : "▸"} <strong>${esc(plan.title || "Plan")}</strong> <span class="hint">${done}/${plan.steps.length} done${!open && now ? ` · now: ${esc(now.text.slice(0, 50))}` : ""}</span></button>${plan.waiting_for ? `<div class="plan-wait">Waiting for you: ${esc(plan.waiting_for)}</div>` : ""}${open ? `<ol>${plan.steps.map((s, i) => `<li class="st-${s.status}"><button data-step="${i}" title="${s.status === "done" ? "Mark not done" : "Mark done"}">${MARK[s.status]}</button> ${esc(s.text)}</li>`).join("")}</ol>` : ""}`;
  }
  $("#pm-plan").addEventListener("click", (e) => {
    if (e.target.closest("[data-plan-toggle]")) {
      localStorage.setItem(PLAN_KEY, localStorage.getItem(PLAN_KEY) === "0" ? "1" : "0");
      return renderPlan();
    }
    const b = e.target.closest("[data-step]");
    if (b && plan) {
      const s = plan.steps[+b.dataset.step];
      fetch("api/plan", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent, step: +b.dataset.step, status: s.status === "done" ? "pending" : "done" }) });
    }
  });
  function renderTimers() {
    const box = $("#pm-timers");
    const mine = timers.filter((t) => (t.target || "pm") === agent);
    box.classList.toggle("hidden", !mine.length);
    box.innerHTML = mine
      .map((t) => `<span class="timer" title="${esc(t.note)}">⏰ ${esc(new Date(t.fireAt).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }))} · ${esc(t.note.slice(0, 40))}${t.note.length > 40 ? "…" : ""} <button data-timer="${esc(t.id)}" title="Cancel this timer">✕</button></span>`)
      .join("");
  }
  $("#pm-timers").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-timer]");
    if (!b) return;
    const r = await fetch("api/timers/cancel", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: b.dataset.timer }) });
    if (!r.ok) toast("That timer is gone already.");
  });
  const SYS_FROM = { wake: "📨 Reports from the leads came in", timer: "⏰ A timer went off", checkin: "🕑 Scheduled check-in" };
  function renderChat() {
    const box = $("#chat");
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    box.innerHTML =
      chat
        .map((c) => {
          if (c.role === "lead") return `<div class="msg lead"><div class="from">📨 ${esc(c.from || "A lead")} to the PM</div>${fmt(c.text)}</div>`;
          // Turns Studio started itself (lead reports, later timers and check-ins): a small line, not a bubble.
          if (c.role === "user" && SYS_FROM[c.from]) return `<div class="msg sys">${SYS_FROM[c.from]}${c.from === "timer" ? `: ${esc(c.text.replace(/^\[[^\]]*\]\s*/, ""))}` : ""}</div>`;
          // A check-in that found nothing folds into the same small line.
          const prev = chat[chat.indexOf(c) - 1];
          if (c.role === "pm" && prev?.from === "checkin" && !c.error && !(c.actions || []).some((a) => !a.ok) && (c.text || "").length < 240 && !(c.approvals || []).length) return `<div class="msg sys">${c.text ? `↳ ${esc(c.text)}` : busy ? "↳ …" : ""}</div>`;
          if (c.role === "user") {
            const q = c.queued ? `<div class="queued-tag">Queued, runs after this turn <button class="unqueue" data-unqueue="${esc(String(c.id))}" title="Take it out of the queue">✕</button></div>` : c.dropped ? `<div class="queued-tag">${esc(c.dropped)}</div>` : "";
            return `<div class="msg user ${c.from === "pm" ? "from-pm" : ""} ${c.queued ? "queued" : ""} ${c.dropped ? "dropped" : ""}">${c.from === "pm" ? `<div class="ptr">From the main PM</div>` : ""}${c.pointer ? `<div class="ptr">📍 ${esc(c.pointer.label || c.pointer.id)}</div>\n` : ""}${fmt(c.text)}${q}</div>`;
          }
          const chips = (c.actions || []).map((a) => `<span class="chip ${a.ok ? "" : "bad"} ${a.pc ? "pc" : ""}" title="${esc(a.input)}${a.error ? "\n" + esc(a.error) : ""}">${esc(a.name)}</span>`).join("");
          const body = c.text ? fmt(c.text) : c.error || !busy ? "" : '<span class="hint">…</span>';
          const approvals = (c.approvals || []).map(renderApproval).join("");
          const looks = (c.actions || []).flatMap((a) => a.looks || []);
          const seen = looks.length ? `<div class="looks" title="What the PM saw">${looks.map((f) => `<img src="api/look/${esc(f)}" alt="What the PM saw" loading="lazy" data-mv="${esc(`api/look/${f}`)}">`).join("")}</div>` : "";
          const shown = (c.actions || []).flatMap((a) => a.media || []);
          const mediaHtml = shown.length ? `<div class="chat-media">${shown.map(chatMediaHtml).join("")}</div>` : "";
          return `<div class="msg pm">${body}${mediaHtml}${chips ? `<div class="chips">${chips}</div>` : ""}${seen}${approvals}${c.error ? `<div class="err">${esc(c.error)}</div>` : ""}<div class="model"${c.usage ? ` title="${esc(`Input ${c.usage.input} uncached, ${c.usage.cache_read} from the cache, ${c.usage.cache_write} written to the cache. Output ${c.usage.output}.${c.usage.steps ? ` ${c.usage.steps} steps.` : ""}`)}"` : ""}>${esc(c.model || "")}${c.usage ? ` · cache ${c.usage.hit}%` : ""}</div></div>`;
        })
        .join("") || emptyHint();
    if (atBottom) box.scrollTop = box.scrollHeight;
    renderQueue();
  }
  // Send stays open while it works: a new message waits its turn.
  function renderQueue() {
    const n = chat.filter((c) => c.queued).length;
    $("#send").textContent = busy ? "Queue" : "Send";
    $("#send").title = busy ? "It's working: this waits its turn, and it hears about it at its next step" : "";
    const b = $("#unqueue-all");
    b.classList.toggle("hidden", n < 2);
    b.textContent = `Clear queue (${n})`;
  }
  async function unqueue(id) {
    const r = await fetch("api/chat/unqueue", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent, ...(id == null ? {} : { id }) }) });
    if (!r.ok) toast((await r.json()).error || "Couldn't change the queue.");
  }
  $("#chat").addEventListener("click", (e) => {
    const b = e.target.closest("[data-unqueue]");
    if (b) unqueue(b.dataset.unqueue);
  });

  function emptyHint() {
    const l = leads.find((x) => x.id === agent);
    if (l?.keeper) return `<p class="hint">I'm Git Keeper. Every so often I check each project's git status and commit what has changed, once its tests pass. I never push or rewrite history. Ask me to check now, or tell me how a project is tested.</p>`;
    if (l) return `<p class="hint">I'm the lead for ${esc(l.name)}. I only work on this project, and I remember it separately from the main PM. Ask me anything about it; the main PM can hand me work too.</p>`;
    return `<p class="hint">I'm your Project Manager. Click something in the page and tell me what you want changed, or ask for a whole new page. Everything I do is a step you can undo.${leads.length ? " Each project also has its own lead: pick one above to talk to it, or ask me to." : ""}</p>`;
  }

  // ---------- whose chat: the main PM or a project lead ----------
  function renderAgents() {
    const sel = $("#pm-agent");
    const mark = (id, l) => (l?.waiting ? " ⏳" : l?.busy ? " ●" : unread.has(id) ? " •" : "");
    sel.innerHTML = `<option value="pm">Main PM${mark("pm")}</option>` + leads.map((l) => `<option value="${esc(l.id)}">${l.keeper ? "" : "Lead: "}${esc(l.name)}${mark(l.id, l)}</option>`).join("");
    sel.value = agent;
    sel.classList.toggle("hidden", !leads.length);
    $("#pm-title").classList.toggle("hidden", !!leads.length);
    const l = leads.find((x) => x.id === agent);
    $("#pm-lead").classList.toggle("hidden", !l);
    if (l?.keeper) $("#pm-lead").innerHTML = `Git Keeper: commits projects whose tests pass. <span class="hint">Never pushes.</span>`;
    else if (l) $("#pm-lead").innerHTML = `Project lead for <strong>${esc(l.name)}</strong>, locked to it.${l.team?.length ? ` Team: ${l.team.map(esc).join(", ")}.` : ""} <span class="hint">${esc(l.root)}</span>`;
  }
  async function switchAgent(id) {
    agent = id || "pm";
    localStorage.setItem(AGENT_KEY, agent);
    unread.delete(agent);
    chat = [];
    renderAgents();
    renderChat();
    try {
      const j = await (await fetch(`api/chat?agent=${encodeURIComponent(agent)}`)).json();
      if (j.error) return switchAgent("pm");
      if (j.agent !== agent) return;
      chat = j.display;
      busy = j.busy;
      $("#stop").classList.toggle("hidden", !busy);
      renderQueue();
      $("#pm-status").textContent = busy ? "Working…" : "";
      applyPmMode(j.mode);
      plan = j.plan || null;
      renderPlan();
      renderChat();
    } catch {}
    renderTimers();
    window.dispatchEvent(new CustomEvent("anvil-memory", { detail: { agent, switched: true } }));
  }
  $("#pm-agent").onchange = (e) => switchAgent(e.target.value);

  // Pictures, sounds and clips the PM put in the chat. Click one to pop it out.
  function chatMediaHtml(m) {
    const cap = m.caption ? `<figcaption>${esc(m.caption)}</figcaption>` : "";
    const key = esc(m.url);
    if (m.type === "image") return `<figure class="cm"><img src="${key}" alt="${esc(m.name)}" loading="lazy" data-mv="${key}" title="Click to open">${cap}</figure>`;
    if (m.type === "video") return `<figure class="cm cm-video" data-mv="${key}" title="Click to open"><video src="${key}#t=0.1" preload="metadata" muted playsinline></video><span class="cm-play">▶</span>${cap}</figure>`;
    // No inline <audio>: the chat redraws as the PM writes, which would cut playback off.
    return `<figure class="cm cm-audio" data-mv="${key}" title="Click to play"><div class="cm-audio-row"><span class="cm-audio-play">▶</span><span>🎵 ${esc(m.name)}</span></div>${cap}</figure>`;
  }
  // Every picture, sound and clip in the chat, in order, for the viewer's next / previous.
  function chatGallery() {
    const out = [];
    for (const c of chat) {
      if (c.role === "user") continue;
      for (const a of c.actions || []) {
        for (const m of a.media || []) out.push(m);
        for (const f of a.looks || []) out.push({ url: `api/look/${f}`, type: "image", name: "What the PM saw", caption: "" });
      }
    }
    // Shown media comes before looks inside one message, matching the layout.
    return out;
  }
  async function addToMediaPane(m) {
    const r = await fetch("api/action", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "chat_show_media", input: { items: [{ source: m.url, type: m.type }], add_to_media: true } }) });
    const j = await r.json();
    if (!j.ok) toast(j.error || "Couldn't add it");
    else toast("Added to the media pane.", true);
    return !!j.ok;
  }
  function openViewer(list, url) {
    if (!window.AnvilViewer) return window.open(url, "_blank", "noopener");
    const i = Math.max(0, list.findIndex((m) => m.url === url));
    window.AnvilViewer.open(list, i, { onAdd: addToMediaPane });
  }
  $("#chat").addEventListener("click", (e) => {
    const t = e.target.closest("[data-mv]");
    if (!t) return;
    e.preventDefault();
    openViewer(chatGallery(), t.dataset.mv);
  });

  const AP_STATE = { allowed: "Allowed", denied: "Denied", expired: "Not answered (Studio restarted)" };
  function renderApproval(a) {
    const detail = a.detail ? `<details><summary>Show ${a.tool === "Bash" ? "description" : "changes"}</summary><pre>${esc(a.detail)}</pre></details>` : "";
    const btns =
      a.state === "pending"
        ? `<div class="ap-btns"><button class="btn primary" data-ap="${esc(a.id)}" data-allow="1">Allow</button><button class="btn" data-ap="${esc(a.id)}" data-allow="0">Deny</button><button class="btn" data-ap="${esc(a.id)}" data-allow="1" data-all="1" title="Allow this and every later command without asking until you clear the chat">Allow all this session</button></div>`
        : `<div class="ap-state">${AP_STATE[a.state] || esc(a.state)}</div>`;
    return `<div class="approval ${esc(a.state)}"><div class="ap-tool">${esc(a.tool)} on this PC${a.state === "pending" ? " wants to run:" : ""}</div><pre>${esc(a.text)}</pre>${a.reason ? `<div class="ap-why">Asking because it ${esc(a.reason)}.</div>` : ""}${detail}${btns}</div>`;
  }
  $("#chat").addEventListener("click", async (e) => {
    const b = e.target.closest("button[data-ap]");
    if (!b) return;
    b.parentElement.querySelectorAll("button").forEach((x) => (x.disabled = true));
    const r = await fetch("api/chat/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: b.dataset.ap, allow: b.dataset.allow === "1", all: b.dataset.all === "1" }) });
    if (!r.ok) toast((await r.json()).error);
  });

  function applyPmMode(info) {
    if (info && agent !== "pm") {
      $("#model").value = info.model;
      $("#effort").value = info.effort;
    } else if (S) {
      $("#model").value = S.pm.model;
      $("#effort").value = S.pm.effort;
    }
    const who = agent === "pm" ? "the PM" : agent === "keeper" ? "Git Keeper" : `the ${leads.find((x) => x.id === agent)?.name || "project"} lead`;
    const full = !!info?.fullAccess;
    $("#full-access").classList.toggle("hidden", !full);
    $("#pm-access").classList.toggle("hidden", !full);
    $("#pm-workdir").textContent = (info?.workdir || "") + (info?.user ? ` as ${info.user}` : "");
    $("#pm-workdir").title = info?.workdirProblem || "";
    $("#pm-access").classList.toggle("problem", !!info?.workdirProblem);
    if (info?.workdirProblem) toast(info.workdirProblem);
    $("#allow-all").checked = !!info?.allowAll;
    const ap = info?.approval || "risky";
    $("#pm-approval").textContent = ap === "all" ? "asks before every command" : ap === "none" ? "never asks" : "asks only for risky steps";
    $("#allow-all").parentElement.classList.toggle("hidden", ap === "none");
    $("#msg").placeholder = full ? (ap === "all" ? `Ask ${who}… it can also work on this computer (you allow each command)` : `Ask ${who}… it can also work on this computer`) : `Ask ${who}… (click the page first to point at something)`;
  }
  $("#allow-all").onchange = async (e) => {
    const on = e.target.checked;
    if (on && !confirm("Let the PM run even risky steps on this PC (deletes, installs, service restarts) without asking, until you clear the chat or Studio restarts?")) {
      e.target.checked = false;
      return;
    }
    const r = await fetch("api/pm/allow-all", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on, agent }) });
    if (!r.ok) {
      toast((await r.json()).error);
      e.target.checked = !on;
    }
  };

  async function sendMsg() {
    const text = $("#msg").value.trim();
    if (!text) return;
    await flushDoc(); // so the PM reads what the person just typed
    $("#msg").value = "";
    const r = await fetch("api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, pointer, agent }) });
    if (!r.ok) {
      toast((await r.json()).error);
      $("#msg").value = text;
      return;
    }
    pointer = null;
    renderPointer();
  }
  $("#send").onclick = sendMsg;
  $("#stop").onclick = () => fetch("api/chat/stop", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent }) });
  $("#msg").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMsg();
    }
  });
  $("#pm-clear").onclick = async () => {
    if (!confirm(`Clear ${agent === "pm" ? "the PM" : "this lead's"} chat? The page and its history stay, and the chat stays searchable in memory.`)) return;
    const r = await fetch("api/chat/clear", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent }) });
    if (!r.ok) toast((await r.json()).error);
  };
  // PM panel: docked on the right, resizable, width and open/closed kept between visits.
  const PM_W_KEY = "anvilStudio.pmWidth";
  const PM_OPEN_KEY = "anvilStudio.pmOpen";
  const clampPmW = (w) => Math.round(Math.max(300, Math.min(w, Math.max(320, window.innerWidth - 420), 1000)));
  function setPmWidth(w, save = true) {
    const v = clampPmW(w);
    document.documentElement.style.setProperty("--pm-w", v + "px");
    if (save) localStorage.setItem(PM_W_KEY, String(v));
  }
  function setPmOpen(open) {
    document.body.classList.toggle("pm-closed", !open);
    $("#pm-open").classList.toggle("hidden", open);
    localStorage.setItem(PM_OPEN_KEY, open ? "1" : "0");
  }
  // Left pane (Page / History / Commands) and the media pane fold away too.
  const LEFT_KEY = "anvilStudio.leftOpen";
  const MEDIA_KEY = "anvilStudio.mediaOpen";
  function setLeftOpen(open) {
    document.body.classList.toggle("left-closed", !open);
    $("#left-toggle").classList.toggle("on", open);
    $("#left-toggle").title = open ? "Hide the left pane" : "Show the left pane (Page, History, Commands)";
    localStorage.setItem(LEFT_KEY, open ? "1" : "0");
    window.dispatchEvent(new Event("resize"));
  }
  function setMediaOpen(open) {
    document.body.classList.toggle("media-closed", !open);
    $("#media-toggle").textContent = open ? "▾" : "▸";
    $("#media-toggle").title = open ? "Fold the media pane away" : "Show the media pane";
    localStorage.setItem(MEDIA_KEY, open ? "1" : "0");
    window.dispatchEvent(new Event("resize"));
  }
  setLeftOpen(localStorage.getItem(LEFT_KEY) !== "0");
  setMediaOpen(localStorage.getItem(MEDIA_KEY) !== "0");
  $("#left-toggle").onclick = () => setLeftOpen(document.body.classList.contains("left-closed"));
  $("#left-hide").onclick = () => setLeftOpen(false);
  $("#media-toggle").onclick = () => setMediaOpen(document.body.classList.contains("media-closed"));
  paneSetters = { left: setLeftOpen, media: setMediaOpen, pm: (o) => setPmOpen(o) };

  setPmWidth(Number(localStorage.getItem(PM_W_KEY)) || 400, false);
  setPmOpen(localStorage.getItem(PM_OPEN_KEY) !== "0");
  window.addEventListener("resize", () => setPmWidth(Number(localStorage.getItem(PM_W_KEY)) || 400, false));
  $("#pm-min").onclick = () => setPmOpen(false);
  $("#pm-open").onclick = () => setPmOpen(true);
  $("#pm-resize").addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing");
    const move = (ev) => setPmWidth(window.innerWidth - ev.clientX, false);
    const up = (ev) => {
      setPmWidth(window.innerWidth - ev.clientX);
      document.body.classList.remove("resizing");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  });
  $("#pm-resize").addEventListener("dblclick", () => setPmWidth(400));

  // ---------- top bar ----------
  $("#modes").addEventListener("click", (e) => e.target.dataset.mode && act("set_mode", { mode: e.target.dataset.mode }));
  $("#tools").addEventListener("click", (e) => e.target.dataset.tool && pickTool(e.target.dataset.tool));
  $("#rail3d").addEventListener("click", (e) => {
    const t = e.target.closest("[data-tool]")?.dataset.tool;
    if (t) pickTool(t);
  });
  // 3D tool keys, like Unity: Q select, W move, E rotate, R scale (not while playing or typing).
  document.addEventListener("keydown", (e) => {
    if (S?.mode !== "3d" || e.ctrlKey || e.metaKey || e.altKey || $("#viewport").classList.contains("playing")) return;
    if (e.target.closest?.("input, textarea, select, [contenteditable='true']")) return;
    const t = { q: "select", w: "move", e: "rotate", r: "scale" }[e.key.toLowerCase()];
    if (t && S.tools.includes(t) && t !== S.tool) pickTool(t);
  });
  $("#undo").onclick = () => settle().then(() => act("undo"));
  $("#redo").onclick = () => settle().then(() => act("redo"));
  // The model picker sets the model of whoever's chat is open.
  async function setModel(change) {
    if (agent === "pm") return act("set_pm_model", change);
    const r = await fetch("api/lead/model", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent, ...change }) });
    if (!r.ok) toast((await r.json()).error);
  }
  $("#model").onchange = () => setModel({ model: $("#model").value });
  $("#effort").onchange = () => setModel({ effort: $("#effort").value });
  document.addEventListener("keydown", (e) => {
    const typing = ["TEXTAREA", "INPUT", "SELECT"].includes(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    if (typing || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z") return;
    e.preventDefault();
    settle().then(() => act(e.shiftKey ? "redo" : "undo"));
  });


  // ---------- Doc mode ----------
  // The page is a contenteditable editor. Typing autosaves through the
  // doc_save command (one history step per minute of typing). Edits from the
  // PM arrive with the state and replace the page when nothing local is
  // waiting to be saved.
  const docBody = $("#doc-body");
  const docTitle = $("#doc-title");
  let docServerHtml = null;
  let docServerTitle = null;
  let docDirty = false;
  let docTimer = null;
  let docSaving = null;
  try {
    document.execCommand("defaultParagraphSeparator", false, "p");
  } catch {}

  function setSaved(text, dirty) {
    $("#doc-saved").textContent = text;
    $("#doc-saved").classList.toggle("dirty", !!dirty);
  }
  function docChanged() {
    docDirty = true;
    setSaved("Editing…", true);
    clearTimeout(docTimer);
    docTimer = setTimeout(flushDoc, 800);
  }
  async function flushDoc() {
    clearTimeout(docTimer);
    if (docSaving) await docSaving;
    if (!docDirty) return;
    docDirty = false;
    setSaved("Saving…", true);
    const input = { html: docBody.innerHTML, title: docTitle.value.trim() || "Untitled document" };
    docSaving = act("doc_save", input).then((j) => {
      setSaved(j.ok ? "Saved" : "Not saved", !j.ok);
      if (!j.ok) docDirty = true;
    });
    await docSaving;
    docSaving = null;
  }
  docBody.addEventListener("input", docChanged);
  docTitle.addEventListener("input", docChanged);
  docTitle.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      docBody.focus();
    }
  });
  window.addEventListener("beforeunload", () => {
    if (docDirty) navigator.sendBeacon?.("api/action", new Blob([JSON.stringify({ name: "doc_save", input: { html: docBody.innerHTML, title: docTitle.value } })], { type: "application/json" }));
  });

  function renderDoc(state) {
    const d = state.doc;
    if (!d) return;
    docBody.contentEditable = busy && state.mode === "doc" ? "false" : "true";
    if (!docDirty && !docSaving && d.title !== docServerTitle && document.activeElement !== docTitle) docTitle.value = d.title;
    docServerTitle = d.title;
    if (d.html === docServerHtml) return;
    docServerHtml = d.html;
    if (docDirty || docSaving) return; // our own save is on its way and will win
    const tmp = document.createElement("div");
    tmp.innerHTML = d.html;
    const mine = [...docBody.children];
    const theirs = [...tmp.children];
    const same = mine.length === theirs.length && mine.every((el, i) => el.tagName === theirs[i].tagName && el.textContent === theirs[i].textContent);
    if (same) {
      // Our own save came back: only copy over the block ids, keep the caret.
      mine.forEach((el, i) => el.setAttribute("data-bid", theirs[i].getAttribute("data-bid")));
      return;
    }
    docBody.innerHTML = d.html;
  }

  function docOutline(d) {
    if (!d) return "";
    const tmp = document.createElement("div");
    tmp.innerHTML = d.html;
    const heads = [...tmp.children].filter((el) => /^H[1-4]$/.test(el.tagName) && el.textContent.trim());
    const rows = heads
      .map((h) => `<div class="row" data-bid="${esc(h.getAttribute("data-bid"))}" style="padding-left:${4 + (Number(h.tagName[1]) - 1) * 12}px">${esc(h.textContent.trim().slice(0, 80))}</div>`)
      .join("");
    return (rows || `<p class="hint">Headings in the document show up here.</p>`) + `<p class="hint">${d.words} words</p>`;
  }
  $("#outline").addEventListener("click", (e) => {
    const bid = e.target.closest("[data-bid]")?.dataset.bid;
    if (!bid || S?.mode !== "doc") return;
    docBody.querySelector(`[data-bid="${CSS.escape(bid)}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  // Toolbar
  const exec = (cmd, val = null) => {
    docBody.focus();
    document.execCommand(cmd, false, val);
    docChanged();
  };
  $("#doc-bar").addEventListener("mousedown", (e) => {
    if (e.target.closest("button")) e.preventDefault(); // keep the text selection
  });
  $("#doc-bar").addEventListener("click", (e) => {
    const cmd = e.target.closest("[data-cmd]")?.dataset.cmd;
    if (cmd) exec(cmd);
  });
  let savedRange = null;
  const keepRange = () => {
    const sel = getSelection();
    if (sel.rangeCount && docBody.contains(sel.anchorNode)) savedRange = sel.getRangeAt(0).cloneRange();
  };
  const restoreRange = () => {
    docBody.focus();
    if (savedRange) {
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(savedRange);
    }
  };
  $("#doc-block").addEventListener("mousedown", keepRange);
  $("#doc-block").addEventListener("change", (e) => {
    restoreRange();
    exec("formatBlock", `<${e.target.value}>`);
  });
  function addLink() {
    keepRange();
    const url = prompt("Link address (https://…)");
    if (!url) return;
    restoreRange();
    const href = /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("/") || url.startsWith("#") ? url : "https://" + url;
    if (getSelection().isCollapsed) exec("insertHTML", `<a href="${esc(href)}">${esc(url)}</a>`);
    else exec("createLink", href);
  }
  $("#doc-link").onclick = addLink;
  docBody.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      addLink();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      flushDoc();
    }
  });
  docBody.addEventListener("keyup", updateBlockSelect);
  docBody.addEventListener("mouseup", updateBlockSelect);
  function topBlock(node) {
    while (node && node.parentNode !== docBody) node = node.parentNode;
    return node && node.nodeType === 1 ? node : null;
  }
  function updateBlockSelect() {
    const sel = getSelection();
    if (!sel.rangeCount || !docBody.contains(sel.anchorNode)) return;
    keepRange();
    const block = topBlock(sel.anchorNode);
    if (!block) return;
    const tag = block.tagName.toLowerCase();
    if ([...$("#doc-block").options].some((o) => o.value === tag)) $("#doc-block").value = tag;
    // Selected text is what "this" means in the next PM message.
    const text = sel.toString().trim();
    const bid = block.getAttribute("data-bid");
    if (text && bid) {
      pointer = { kind: "doc", id: bid, text: text.slice(0, 2000), label: `${tag} ${bid}: "${text.length > 50 ? text.slice(0, 49) + "…" : text}"` };
      renderPointer();
    }
  }

  // Images from the media pane: the picker, or drag a tile onto the page.
  function imageHtml(a) {
    return `<img src="${esc(a.url)}" alt="${esc(a.name)}">`;
  }
  $("#doc-image").addEventListener("mousedown", keepRange);
  $("#doc-image").addEventListener("change", (e) => {
    const a = S?.assets.find((x) => x.id === e.target.value);
    e.target.value = "";
    if (!a) return;
    restoreRange();
    exec("insertHTML", imageHtml(a));
  });
  listeners.push((state) => {
    const imgs = state.assets.filter((a) => a.type === "image");
    $("#doc-image").innerHTML =
      `<option value="">🖼 Image…</option>` + (imgs.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join("") || `<option value="" disabled>No images in the media pane yet</option>`);
  });
  docBody.addEventListener("dragover", (e) => {
    if (!e.dataTransfer.types.includes("application/x-anvil-asset")) return;
    e.preventDefault();
    docBody.classList.add("drop");
  });
  docBody.addEventListener("dragleave", () => docBody.classList.remove("drop"));
  docBody.addEventListener("drop", (e) => {
    docBody.classList.remove("drop");
    const id = e.dataTransfer.getData("application/x-anvil-asset");
    if (!id) return;
    e.preventDefault();
    const a = S?.assets.find((x) => x.id === id);
    if (!a) return;
    if (a.type !== "image") return toast("Only images can go in the document.");
    const range = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (range) {
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
    exec("insertHTML", imageHtml(a));
  });
  // Dropped files from the computer go to the media pane, not inline as data.
  docBody.addEventListener("drop", (e) => {
    if (e.dataTransfer.files?.length && !e.defaultPrevented) {
      e.preventDefault();
      toast("Drop files on the media pane to upload them, then drag them onto the page.");
    }
  });

  // ---------- import a project ----------
  $("#import-project").onclick = async () => {
    const where = prompt("Folder on this computer (like /home/me/my-game) or a git address (https://… or git@…)");
    if (!where?.trim()) return;
    const w = where.trim();
    const input = /^(https:\/\/|git@)/i.test(w) ? { git_url: w } : { path: w };
    toast("Importing…", true);
    const j = await act("project_import", input);
    if (j.ok) toast(j.result.split("\n").slice(0, 3).join(" "), true);
  };

  // ---------- tabs ----------
  function showCenter(tab) {
    $$("#center > .pane").forEach((p) => p.classList.add("hidden"));
    const paneId =
      tab === "mode-placeholder" ? "mode-placeholder" : tab === "preview" && S?.mode === "3d" ? "tab-viewport" : tab === "preview" && S?.mode === "doc" ? "tab-doc" : tab === "preview" && S?.mode === "image" ? "tab-image" : "tab-" + tab;
    $("#" + paneId).classList.remove("hidden");
    if (paneId === "tab-viewport") window.dispatchEvent(new Event("resize"));
    $$("#center > .tabs > button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    if (tab === "code") loadCode();
    if (tab === "flow") renderFlow();
  }
  $$(".tabs").forEach((bar) =>
    bar.addEventListener("click", (e) => {
      const tab = e.target.dataset.tab;
      if (!tab) return;
      if (bar.dataset.group === "center") return showCenter(tab);
      $$("#left > .pane").forEach((p) => p.classList.add("hidden"));
      $(`#tab-${tab}`).classList.remove("hidden");
      $$("#left .tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    }),
  );
  $("#devices").addEventListener("click", (e) => {
    if (!e.target.dataset.w) return;
    frame.style.width = e.target.dataset.w;
    $$("#devices button").forEach((b) => b.classList.toggle("on", b === e.target));
  });
  $("#outline").addEventListener("click", (e) => {
    const row = e.target.closest(".row[data-id]");
    if (!row) return;
    act("web_select", { id: row.dataset.id });
    pointer = { id: row.dataset.id, label: row.textContent.trim() };
    renderPointer();
    toFrame({ type: "select", id: row.dataset.id, scroll: true });
  });

  // ---------- code ----------
  async function loadCode() {
    $("#code").value = await (await fetch("api/source")).text();
  }
  $("#code-reload").onclick = loadCode;
  $("#code-apply").onclick = async () => {
    const j = await act("web_replace_page", { html: $("#code").value });
    if (j.ok) toast("Applied as one step.", true);
  };

  // ---------- commands ----------
  fetch("api/actions")
    .then((r) => r.json())
    .then((list) => {
      let group = "";
      $("#commands").innerHTML = list
        .map((a) => {
          const head = a.group !== group ? `<div class="group">${(group = a.group)}</div>` : "";
          const args = Object.keys(a.input_schema.properties || {}).join(", ");
          return `${head}<div class="cmd"><code>${a.name}(${esc(args)})</code><div class="hint">${esc(a.description)}</div></div>`;
        })
        .join("");
    });
  fetch("api/models")
    .then((r) => r.json())
    .then((models) => {
      $("#model").innerHTML = models.map((m) => `<option value="${m.id}">${m.label}</option>`).join("");
      if (S) $("#model").value = S.pm.model;
    });
  fetch("api/leads")
    .then((r) => r.json())
    .then((j) => {
      leads = j.leads || [];
      if (agent !== "pm" && !leads.some((l) => l.id === agent)) agent = "pm";
      switchAgent(agent);
    });

  // ---------- 3D scene list ----------
  function renderSceneList() {
    if (!S?.scene) return;
    $("#scene-list").innerHTML =
      S.scene.objects
        .map((o) => `<div class="row ${o.id === S.selected3d ? "sel" : ""}" data-id="${o.id}"><span class="sw" style="background:${esc(o.color)}"></span><span class="id">${o.id}</span>${esc(o.name)}</div>`)
        .join("") || `<p class="hint">Empty scene. Add a shape from the bar above the viewport, or ask the PM to gray-box something.</p>`;
    const o = S.scene.objects.find((x) => x.id === S.selected3d);
    const line = o && (S.sceneText.split("\n").find((l) => l.startsWith(`[${o.id}]`)) || o.id);
    $("#selbar3d").textContent = o ? `Selected: ${line}` : "Click an object to point at it. Drag a .glb from the media pane to drop it in.";
  }
  $("#scene-list").addEventListener("click", (e) => {
    const row = e.target.closest(".row[data-id]");
    if (!row) return;
    act("scene_select", { id: row.dataset.id });
    const o = S.scene.objects.find((x) => x.id === row.dataset.id);
    setPointer({ kind: "3d", id: row.dataset.id, label: o ? `${o.id} "${o.name}"` : row.dataset.id });
  });
  $("#shape-bar").addEventListener("click", (e) => {
    const kind = e.target.dataset.shape;
    if (!kind) return;
    // Spread new shapes out on a grid so they don't stack, resting on the ground.
    const n = S.scene.objects.length;
    const halfH = { plane: 0, torus: 0.15, capsule: 0.8 }[kind] ?? 0.5;
    act("scene_add", { kind, position: [((n % 5) - 2) * 1.5, halfH, -Math.floor(n / 5) * 1.5] });
  });
  $("#obj-dup").onclick = () => S.selected3d && act("scene_duplicate", { id: S.selected3d });
  $("#obj-del").onclick = () => S.selected3d && act("scene_remove", { id: S.selected3d });

  // The 3D viewport (a separate module) hooks in through this.
  function setPointer(p) {
    pointer = p;
    renderPointer();
  }
  window.AnvilStudio = { switchAgent: (id) => switchAgent(id), agent: () => agent, agentName: () => (agent === "pm" ? "Main PM" : agent === "keeper" ? "Git Keeper" : `${leads.find((x) => x.id === agent)?.name || agent} lead`), act, toast, setPointer, railButtons, pickTool, beforeUndo: (fn) => undoWaits.push(fn), getState: () => S, onState: (fn) => listeners.push(fn), onCapture: (fn) => (captureHandler = fn) };

  // Backend on the backend machine: show whether it's reachable.
  fetch("api/info")
    .then((r) => r.json())
    .then((info) => {
      mainMode = info.pm;
      if (agent === "pm") applyPmMode(info.pm);
      if (!info.auth) $("#logout-form").classList.add("hidden");
      if (!info.backend) return;
      const pill = $("#backend");
      pill.classList.remove("hidden");
      const check = async () => {
        if (document.hidden) return;
        const r = await fetch("api/action", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "backend_status", input: {} }) });
        const j = await r.json();
        pill.classList.toggle("live", j.ok);
        pill.title = j.ok ? "Blender backend is up" : j.error;
      };
      check();
      setInterval(check, 60000);
    });

  // ---------- media pane ----------
  let playing = null;
  const ICON = { image: "🖼", video: "🎬", audio: "🎵", model: "🧊", other: "📄" };
  function renderAssets() {
    $("#assets").innerHTML =
      S.assets
        .map(
          (a) =>
            `<div class="asset ${a.id === playing ? "on" : ""}" draggable="true" data-id="${a.id}" title="${esc(a.name)} (${a.id})">
              <div class="thumb" style="${a.type === "image" ? `background-image:url('${esc(a.url)}')` : ""}">${a.type === "image" ? "" : ICON[a.type] || "📄"}</div>
              <div class="name">${esc(a.name)}</div>${a.type === "image" ? `<button class="act" data-editimg="${a.id}">Edit</button>` : ""}${a.type === "model" ? (/\.(glb|gltf)$/i.test(a.url) ? `<button class="act" data-add3d="${a.id}">Add to scene</button>` : `<button class="act" data-convert="${a.id}">Convert to glb</button>`) : ""}<button class="x" data-del="${a.id}" title="Remove">✕</button></div>`,
        )
        .join("") || `<span class="hint">No assets yet. Upload images, video or audio, or add a link.</span>`;
  }
  $("#assets").addEventListener("dragstart", (e) => {
    const tile = e.target.closest(".asset");
    if (!tile) return;
    e.dataTransfer.setData("application/x-anvil-asset", tile.dataset.id);
    e.dataTransfer.effectAllowed = "copy";
  });
  $("#assets").addEventListener("click", (e) => {
    if (e.target.dataset.del) return act("asset_remove", { id: e.target.dataset.del });
    if (e.target.dataset.editimg) return act("image_open", { source: e.target.dataset.editimg });
    if (e.target.dataset.add3d) return act("set_mode", { mode: "3d" }).then(() => act("scene_add_model", { asset_id: e.target.dataset.add3d }));
    if (e.target.dataset.convert) {
      toast("Converting on the backend machine…", true);
      return act("blender_convert", { asset_id: e.target.dataset.convert }).then((j) => j.ok && toast("Converted. The .glb is in the media pane.", true));
    }
    const tile = e.target.closest(".asset");
    if (!tile) return;
    const a = S.assets.find((x) => x.id === tile.dataset.id);
    playing = a.id;
    const p = $("#player");
    const pop = `<button class="icon pop" data-pop="${esc(a.id)}" title="Pop out: zoom, speed, full screen">⤢</button>`;
    if (a.type === "image") p.innerHTML = `<img src="${esc(a.url)}" alt="" data-pop="${esc(a.id)}" title="Click to open">${pop}`;
    else if (a.type === "video") p.innerHTML = `<video src="${esc(a.url)}" controls autoplay></video>${pop}`;
    else if (a.type === "audio") p.innerHTML = `<audio src="${esc(a.url)}" controls autoplay></audio>${pop}`;
    else if (a.type === "model" && /\.(glb|gltf)(\?|$)/i.test(a.url) && window.AnvilModelPreview) {
      p.innerHTML = `<div class="mp-host"></div><div class="mp-info hint">${esc(a.name)} · loading…</div><button class="icon pop" data-full title="Full screen">⤢</button>`;
      window.AnvilModelPreview.show(p.querySelector(".mp-host"), a.url)
        .then((info) => info && (p.querySelector(".mp-info").textContent = `${a.name} · ${info} · drag to turn, wheel to zoom`))
        .catch((err) => p.querySelector(".mp-info") && (p.querySelector(".mp-info").textContent = `${a.name}: couldn't load (${err.message})`));
    } else if (a.type === "model") p.innerHTML = `<span class="hint">${esc(a.name)}<br>Convert it to .glb to preview it here.</span>`;
    else p.innerHTML = `<span class="hint">${esc(a.name)}<br>No viewer for this kind yet.</span>`;
    renderAssets();
  });
  $("#player").addEventListener("click", (e) => {
    if (e.target.closest("[data-full]")) return $("#player").requestFullscreen?.();
    const id = e.target.closest("[data-pop]")?.dataset.pop;
    if (!id) return;
    $("#player").querySelector("video, audio")?.pause();
    const list = S.assets.filter((x) => ["image", "video", "audio"].includes(x.type)).map((x) => ({ url: x.url, type: x.type, name: x.name, asset: x.id }));
    const a = S.assets.find((x) => x.id === id);
    if (a) window.AnvilViewer?.open(list, Math.max(0, list.findIndex((m) => m.asset === id)), { onAdd: addToMediaPane });
  });
  async function uploadFiles(files) {
    for (const f of files) {
      const r = await fetch(`api/upload?name=${encodeURIComponent(f.name)}`, { method: "POST", body: f });
      const j = await r.json();
      if (!j.ok) toast(j.error || "Upload failed");
    }
  }
  $("#upload").onchange = (e) => uploadFiles(e.target.files);
  const media = $("#media");
  media.addEventListener("dragover", (e) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    media.classList.add("dropping");
  });
  media.addEventListener("dragleave", () => media.classList.remove("dropping"));
  media.addEventListener("drop", (e) => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    media.classList.remove("dropping");
    uploadFiles(e.dataTransfer.files);
  });
  $("#add-url").onclick = () => {
    const url = prompt("Address of an image, video or audio file (https://…)");
    if (!url) return;
    const ext = url.split("?")[0].split(".").pop().toLowerCase();
    const type = ["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(ext) ? "image" : ["mp4", "webm", "mov"].includes(ext) ? "video" : ["mp3", "wav", "ogg", "m4a"].includes(ext) ? "audio" : "other";
    act("asset_add_url", { url, type });
  };

  // ---------- flow view ----------
  let linkFrom = null;
  function renderFlow() {
    if (!S) return;
    const host = $("#flow");
    host.querySelectorAll(".box").forEach((b) => b.remove());
    for (const b of S.flow.boxes) {
      const el = document.createElement("div");
      el.className = "box" + (linkFrom === b.id ? " linking" : "");
      el.dataset.id = b.id;
      el.style.left = b.x + "px";
      el.style.top = b.y + "px";
      el.innerHTML = `<div class="kind">${esc(b.kind)} · ${b.id}</div><div class="title">${esc(b.title)}</div><div class="notes">${esc(b.notes || "")}</div><span class="port" title="Draw an arrow from here"></span><button class="del" title="Delete">✕</button>`;
      host.appendChild(el);
    }
    const pos = Object.fromEntries(S.flow.boxes.map((b) => [b.id, b]));
    $("#flow-lines").innerHTML = S.flow.links
      .filter((l) => pos[l.from] && pos[l.to])
      .map((l) => {
        const a = pos[l.from], b = pos[l.to];
        const x1 = a.x + 180, y1 = a.y + 36, x2 = b.x, y2 = b.y + 36;
        const dx = Math.max(40, Math.abs(x2 - x1) / 2);
        return `<path d="M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}"/><circle cx="${x2}" cy="${y2}" r="4" fill="#ff7a1a"/>`;
      })
      .join("");
  }
  $("#flow-add").onclick = () => {
    const title = prompt("What does this step do?");
    if (title) act("flow_add_box", { title });
  };
  let drag = null;
  $("#flow").addEventListener("mousedown", (e) => {
    const box = e.target.closest(".box");
    if (!box) return;
    const id = box.dataset.id;
    if (e.target.classList.contains("del")) return act("flow_remove_box", { id });
    if (e.target.classList.contains("port")) {
      linkFrom = linkFrom === id ? null : id;
      return renderFlow();
    }
    if (linkFrom && linkFrom !== id) {
      const from = linkFrom;
      linkFrom = null;
      return act("flow_connect", { from, to: id });
    }
    drag = { id, el: box, dx: e.clientX - box.offsetLeft, dy: e.clientY - box.offsetTop };
  });
  window.addEventListener("mousemove", (e) => {
    if (!drag) return;
    drag.el.style.left = Math.max(0, e.clientX - drag.dx) + "px";
    drag.el.style.top = Math.max(0, e.clientY - drag.dy) + "px";
  });
  window.addEventListener("mouseup", () => {
    if (!drag) return;
    const { id, el } = drag;
    drag = null;
    act("flow_update_box", { id, x: el.offsetLeft, y: el.offsetTop });
  });

  renderPointer();
  connect();
})();
