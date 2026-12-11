// The Memory panel: what the PM (or the open project lead) remembers. The cheat sheet (in its prompt every
// turn), the notes behind it, and a search over notes and old chats. Edits go
// through the same memory commands the PM uses.
(() => {
  const A = window.AnvilStudio;
  if (!A) return;
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const box = document.createElement("div");
  box.id = "mem";
  box.className = "hidden";
  box.innerHTML = `<div class="mem-box" role="dialog" aria-label="PM memory">
    <div class="mem-head"><strong id="mem-who">PM memory</strong><span id="mem-budget" class="hint"></span><div class="spacer"></div>
      <input id="mem-q" type="search" placeholder="Search notes and old chats"><button class="icon" id="mem-x" title="Close (Esc)">✕</button></div>
    <div class="mem-body">
      <div id="mem-main">
        <h4>Cheat sheet <span class="hint">The PM sees this every turn. ★ keeps a line when space runs out; rules always stay.</span></h4>
        <div id="mem-lines"></div>
        <form id="mem-add" class="mem-line add"><span></span>
          <select name="kind"><option>topic</option><option>decision</option><option>rule</option><option>todo</option></select>
          <input name="key" placeholder="Key (2-4 words)" maxlength="40"><input name="text" placeholder="What the PM should remember" maxlength="200"><button class="btn">Add</button></form>
        <h4>Notes <span class="hint">The details. The PM reads these when a topic comes up.</span> <button class="btn" id="mem-new" type="button">New note</button></h4>
        <div id="mem-notes"></div>
        <p class="hint" id="mem-chats"></p>
      </div>
      <div id="mem-view" class="hidden">
        <div class="row"><button class="btn" id="mem-back" type="button">‹ Back</button><strong id="mem-vtitle"></strong><div class="spacer"></div>
          <button class="btn primary hidden" id="mem-save" type="button">Save</button><button class="btn hidden" id="mem-del" type="button">Delete</button></div>
        <input id="mem-slug" class="hidden" placeholder="note-name">
        <textarea id="mem-text" spellcheck="true"></textarea>
        <div id="mem-results"></div>
      </div>
    </div></div>`;
  document.body.appendChild(box);

  let data = null, viewing = null;
  const open = () => {
    box.classList.remove("hidden");
    load();
  };
  const close = () => box.classList.add("hidden");
  // Whose memory: the chat that's open in the PM panel.
  const who = () => A.agent?.() || "pm";
  const q = () => `agent=${encodeURIComponent(who())}`;
  const memAct = (name, input) => A.act(name, input, { agent: who() });
  async function load() {
    data = await (await fetch(`api/memory?${q()}`)).json();
    $("#mem-who").textContent = who() === "pm" ? "Main PM memory" : `${A.agentName?.() || "Lead"} memory`;
    render();
  }
  function render() {
    if (!data) return;
    const over = data.used > data.budget;
    $("#mem-budget").textContent = `${data.used} / ${data.budget} characters${over ? " (over: only rules and ★ lines are left)" : ""}`;
    $("#mem-budget").classList.toggle("warn", over);
    $("#mem-lines").innerHTML = data.lines.length
      ? data.lines
          .map(
            (l) => `<div class="mem-line ${l.kind === "rule" ? "rule" : ""}" data-id="${l.id}">
          <button class="pin ${l.pinned ? "on" : ""}" data-act="pin" title="${l.pinned ? "Unpin" : "Pin: keep it when space runs out"}">${l.pinned ? "★" : "☆"}</button>
          <select data-f="kind">${["topic", "decision", "rule", "todo"].map((k) => `<option ${k === l.kind ? "selected" : ""}>${k}</option>`).join("")}</select>
          <input data-f="key" value="${esc(l.key)}" maxlength="40"><input data-f="text" value="${esc(l.text)}" maxlength="200" title="${esc(l.text)}">
          ${l.note ? `<button class="icon" data-note="${esc(l.note)}" title="Open note ${esc(l.note)}">📄</button>` : `<span></span>`}
          <button class="icon" data-act="del" title="Remove this line">✕</button></div>`,
          )
          .join("")
      : `<p class="hint">Nothing yet. The PM adds lines as you talk, or add one here.</p>`;
    $("#mem-notes").innerHTML = data.notes.length
      ? data.notes.map((n) => `<button class="mem-note" data-note="${esc(n.slug)}"><b>${esc(n.title)}</b><span class="hint">${esc(n.slug)} · ${new Date(n.updated).toLocaleString()}</span></button>`).join("")
      : `<p class="hint">No notes yet.</p>`;
    $("#mem-chats").textContent = data.chats ? `${data.chats} cleared chat${data.chats === 1 ? " is" : "s are"} kept and searchable, along with this one.` : "This chat is searchable too. Cleared chats are kept for search.";
  }
  function showView(title, { text = "", editable = false, slug = null, isNew = false, html = "" } = {}) {
    viewing = slug;
    $("#mem-main").classList.add("hidden");
    $("#mem-view").classList.remove("hidden");
    $("#mem-vtitle").textContent = title;
    $("#mem-text").classList.toggle("hidden", !editable && !text);
    $("#mem-text").readOnly = !editable;
    $("#mem-text").value = text;
    $("#mem-save").classList.toggle("hidden", !editable);
    $("#mem-del").classList.toggle("hidden", !editable || isNew);
    $("#mem-slug").classList.toggle("hidden", !isNew);
    $("#mem-slug").value = "";
    $("#mem-results").innerHTML = html;
    if (isNew) $("#mem-slug").focus();
  }
  function back() {
    viewing = null;
    $("#mem-view").classList.add("hidden");
    $("#mem-main").classList.remove("hidden");
    load();
  }
  async function openRef(ref, title) {
    const j = await (await fetch(`api/memory/read?${q()}&ref=${encodeURIComponent(ref)}`)).json();
    if (!j.ok) return A.toast(j.error);
    const note = /^(note:)?[a-z0-9-]+$/.test(ref) && !ref.startsWith("sheet:");
    showView(title || ref, { text: j.text, editable: note, slug: note ? ref.replace(/^note:/, "") : null });
  }

  $("#pm-mem")?.addEventListener("click", open);
  $("#mem-x").onclick = close;
  box.addEventListener("click", (e) => e.target === box && close());
  box.addEventListener("keydown", (e) => e.key === "Escape" && close());
  $("#mem-back").onclick = back;
  // Cheat-sheet edits save when you leave the field.
  $("#mem-lines").addEventListener("change", async (e) => {
    const row = e.target.closest(".mem-line");
    const f = e.target.dataset.f;
    if (!row || !f) return;
    const j = await memAct("cheat_sheet_update", { id: row.dataset.id, [f]: e.target.value });
    if (j.ok) load();
  });
  $("#mem-lines").addEventListener("click", async (e) => {
    const row = e.target.closest(".mem-line");
    const act = e.target.dataset.act;
    if (e.target.dataset.note) return openRef(e.target.dataset.note, `Note: ${e.target.dataset.note}`);
    if (!row || !act) return;
    const l = data.lines.find((x) => x.id === row.dataset.id);
    if (act === "pin") await memAct("cheat_sheet_update", { id: l.id, pin: !l.pinned });
    if (act === "del" && confirm(`Remove "${l.key}" from the cheat sheet?${l.note ? " Its note stays." : ""}`)) await memAct("cheat_sheet_update", { id: l.id, remove: true });
    load();
  });
  $("#mem-add").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const j = await memAct("cheat_sheet_update", { key: f.get("key"), text: f.get("text"), kind: f.get("kind") });
    if (j.ok) e.target.reset(), load();
  });
  $("#mem-notes").addEventListener("click", (e) => {
    const n = e.target.closest("[data-note]")?.dataset.note;
    if (n) openRef(n, `Note: ${n}`);
  });
  $("#mem-new").onclick = () => showView("New note", { editable: true, isNew: true, text: "" });
  $("#mem-save").onclick = async () => {
    const slug = viewing || $("#mem-slug").value.trim();
    if (!slug) return A.toast("Give the note a name first.");
    const j = await memAct("memory_write", { note: slug, content: $("#mem-text").value });
    if (j.ok) A.toast("Saved.", true), back();
  };
  $("#mem-del").onclick = async () => {
    if (!viewing || !confirm(`Delete the note "${viewing}"? The PM won't be able to read it any more.`)) return;
    const j = await memAct("memory_delete_note", { note: viewing });
    if (j.ok) back();
  };
  let t;
  $("#mem-q").addEventListener("input", (e) => {
    clearTimeout(t);
    const qs = e.target.value.trim();
    if (!qs) return $("#mem-vtitle").textContent.startsWith("Search:") && back();
    t = setTimeout(async () => {
      const j = await (await fetch(`api/memory/search?${q()}&q=${encodeURIComponent(qs)}`)).json();
      const html = j.ok && j.hits.length ? j.hits.map((h) => `<button class="mem-hit" data-ref="${esc(h.ref)}"><b>${esc(h.ref)}</b> <span class="hint">${esc(h.when || "")}</span><br>${esc(h.snippet)}</button>`).join("") : `<p class="hint">${esc(j.error || "Nothing matches.")}</p>`;
      showView(`Search: ${qs}`, { html });
    }, 250);
  });
  $("#mem-results").addEventListener("click", (e) => {
    const ref = e.target.closest("[data-ref]")?.dataset.ref;
    if (ref) openRef(ref.startsWith("note:") ? ref.slice(5) : ref, ref);
  });
  // The PM or the upkeep changed memory: refresh if the panel is open on the list.
  // Switching chats shows that chat's memory.
  window.addEventListener("anvil-memory", (e) => {
    if (box.classList.contains("hidden")) return;
    const d = e.detail || {};
    if (d.switched) return back();
    if ((d.agent || "pm") === who() && $("#mem-view").classList.contains("hidden")) load();
  });
})();
