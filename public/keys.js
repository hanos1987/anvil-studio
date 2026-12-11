// The Keys panel: private API keys and tokens (Rodin, Meshy…). You paste a key
// in once; after that Studio only shows its name and last 4 characters, and
// never sends the value back to the browser. The PM's commands get each key as
// an environment variable by its name.
(() => {
  const A = window.AnvilStudio;
  if (!A) return;
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const box = document.createElement("div");
  box.id = "keys";
  box.className = "hidden";
  box.innerHTML = `<div class="mem-box keys-box" role="dialog" aria-label="Private keys">
    <div class="mem-head"><strong>🔑 Private keys</strong><span class="hint">Saved on this computer only (owner-only file). Values are never shown again.</span><div class="spacer"></div><button class="icon" id="keys-x" title="Close (Esc)">✕</button></div>
    <div class="keys-body">
      <div id="keys-list"></div>
      <form id="keys-add" autocomplete="off">
        <input name="name" placeholder="Name, like MESHY_API_KEY" maxlength="64" spellcheck="false" autocapitalize="characters">
        <input name="value" type="password" placeholder="Paste the key" autocomplete="new-password" spellcheck="false">
        <input name="note" placeholder="Note (optional), like Meshy text-to-3D" maxlength="200">
        <button class="btn primary">Save key</button>
      </form>
      <p class="hint">The PM sees only the names. Its commands get each key as an environment variable ($MESHY_API_KEY), and if a key ever shows up in the chat, logs or memory, Studio swaps it for its name.</p>
    </div></div>`;
  document.body.appendChild(box);

  let list = [];
  const field = (n) => $("#keys-add").elements.namedItem(n);
  const post = async (url, body) => {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!j.ok) A.toast(j.error || "That didn't work.");
    else list = j.keys;
    return j;
  };
  async function load() {
    list = (await (await fetch("api/keys")).json()).keys || [];
    render();
  }
  function render() {
    $("#keys-list").innerHTML = list.length
      ? list
          .map(
            (k) => `<div class="key-row" data-name="${esc(k.name)}">
          <code class="key-name">${esc(k.name)}</code>
          <span class="key-mask" title="${k.length} characters">${k.last4 ? `••••${esc(k.last4)}` : "••••••"}</span>
          <input class="key-note" value="${esc(k.note)}" placeholder="Note" maxlength="200">
          <span class="hint">${k.active ? new Date(k.updated).toLocaleDateString() : "not in use: the env file sets this name"}</span>
          <button class="btn" data-act="replace" title="Paste a new value">Replace</button>
          <button class="icon" data-act="del" title="Delete this key">✕</button></div>`,
          )
          .join("")
      : `<p class="hint">No keys yet. Add one below.</p>`;
  }
  const open = () => {
    box.classList.remove("hidden");
    load();
    $("#keys-add [name=name]").focus();
  };
  const close = () => box.classList.add("hidden");

  const btn = document.createElement("button");
  btn.id = "keys-open";
  btn.className = "icon";
  btn.title = "Private keys (API keys and tokens)";
  btn.textContent = "🔑";
  $("#conn")?.before(btn);
  btn.onclick = open;
  $("#keys-x").onclick = close;
  box.addEventListener("click", (e) => e.target === box && close());
  box.addEventListener("keydown", (e) => e.key === "Escape" && close());

  $("#keys-add").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    const j = await post("api/keys", { name: field("name").value, value: field("value").value, note: field("note").value });
    field("value").value = ""; // the value leaves the page either way
    if (j.ok) {
      f.reset();
      A.toast(`Saved ${j.name}.`, true);
      render();
    }
  });
  $("#keys-list").addEventListener("click", async (e) => {
    const row = e.target.closest(".key-row");
    const act = e.target.dataset.act;
    if (!row || !act) return;
    const name = row.dataset.name;
    if (act === "del") {
      if (!confirm(`Delete ${name}? Commands that use it will stop working until you add it again.`)) return;
      if ((await post("api/keys/delete", { name })).ok) render();
    }
    if (act === "replace") {
      field("name").value = name;
      field("note").value = list.find((k) => k.name === name)?.note || "";
      field("value").focus();
    }
  });
  $("#keys-list").addEventListener("change", async (e) => {
    if (!e.target.classList.contains("key-note")) return;
    const name = e.target.closest(".key-row").dataset.name;
    if ((await post("api/keys/note", { name, note: e.target.value })).ok) render();
  });
})();
