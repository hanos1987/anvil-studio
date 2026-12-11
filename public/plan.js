// The task board (📋): every chat's plan in one place, with what's waiting on
// the person highlighted (an Allow click, a question the PM or a lead asked,
// or what its plan says it needs), plus queued messages, timers and the
// ideas pinned in the main PM's memory. Click a card to open that chat.
(() => {
  const A = window.AnvilStudio;
  if (!A) return;
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const box = document.createElement("div");
  box.id = "board";
  box.className = "hidden";
  box.innerHTML = `<div class="mem-box" role="dialog" aria-label="Task board">
    <div class="mem-head"><strong>📋 Task board</strong><span class="hint" id="board-sum"></span><div class="spacer"></div><button class="icon" id="board-x" title="Close (Esc)">✕</button></div>
    <div class="board-body" id="board-body"></div></div>`;
  document.body.appendChild(box);

  const MARK = { pending: "○", in_progress: "◐", done: "✓", blocked: "⛔" };
  const mins = (s) => (s < 90 ? `${s}s` : `${Math.round(s / 60)} min`);
  const needs = (a) => a.approvals.length || a.asked || a.plan?.waiting_for;

  function card(a) {
    const open = (a.plan?.steps || []).filter((s) => s.status !== "done");
    const done = (a.plan?.steps || []).length - open.length;
    const state = a.approvals.length ? "⏳ waiting for your Allow" : a.busy ? `● working ${mins(a.busy_for_seconds)}` : "idle";
    const wait = [
      ...a.approvals.map((t) => `Allow? ${t}`),
      ...(a.plan?.waiting_for ? [a.plan.waiting_for] : []),
      ...(a.asked && !a.plan?.waiting_for ? [`Asked: ${a.asked}`] : []),
    ];
    return `<div class="board-card ${needs(a) ? "needs-you" : ""}" data-agent="${esc(a.id)}" title="Open this chat">
      <div class="who"><strong>${esc(a.name)}</strong><span class="hint">${esc(state)}</span></div>
      ${wait.map((w) => `<div class="board-wait">${esc(w)}</div>`).join("")}
      ${a.plan ? `<div><strong>${esc(a.plan.title || "Plan")}</strong> <span class="hint">${done}/${a.plan.steps.length} done</span></div><ul>${open.map((s) => `<li class="st-${s.status}">${MARK[s.status]} ${esc(s.text)}</li>`).join("")}</ul>` : `<div class="hint">No plan.</div>`}
      ${a.queued.length ? `<div class="q">Queued: ${a.queued.map(esc).join(" · ")}</div>` : ""}
    </div>`;
  }

  async function load() {
    let b;
    try {
      b = await (await fetch("api/board")).json();
    } catch {
      return;
    }
    const agents = [...b.agents].sort((x, y) => !!needs(y) - !!needs(x));
    const waiting = agents.filter(needs).length;
    const openSteps = agents.reduce((n, a) => n + (a.plan?.steps || []).filter((s) => s.status !== "done").length, 0);
    $("#board-sum").textContent = `${waiting ? `${waiting} waiting on you · ` : ""}${openSteps} open step${openSteps === 1 ? "" : "s"}`;
    const nameOf = (id) => b.agents.find((a) => a.id === id)?.name || id;
    $("#board-body").innerHTML = `
      <div class="board-section"><h4>Work</h4><div class="board-cards">${agents.map(card).join("")}</div></div>
      ${b.timers.length ? `<div class="board-section"><h4>⏰ Timers</h4><ul class="board-list">${b.timers.map((t) => `<li>${esc(new Date(t.fireAt).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }))} · ${esc(nameOf(t.target))}: ${esc(t.note)}</li>`).join("")}</ul></div>` : ""}
      ${b.pins.length ? `<div class="board-section"><h4>★ Pinned ideas</h4><ul class="board-list">${b.pins.map((p) => `<li><strong>${esc(p.key)}</strong>: ${esc(p.text)}</li>`).join("")}</ul></div>` : ""}`;
  }

  let t = null;
  window.addEventListener("anvil-board", () => {
    if (box.classList.contains("hidden") || t) return;
    t = setTimeout(() => ((t = null), load()), 400);
  });
  const show = () => {
    box.classList.remove("hidden");
    load();
  };
  const hide = () => box.classList.add("hidden");
  $("#board-open").onclick = show;
  $("#board-x").onclick = hide;
  box.addEventListener("click", (e) => {
    if (e.target === box) return hide();
    const c = e.target.closest("[data-agent]");
    if (c) {
      A.switchAgent(c.dataset.agent);
      hide();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !box.classList.contains("hidden")) hide();
  });
  // A busy chat's "working N min" keeps counting while the board is open.
  setInterval(() => !box.classList.contains("hidden") && load(), 15000);
})();
